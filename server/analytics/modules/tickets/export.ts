import "server-only";
import type { Cell, Column } from "@/server/reports/catalogue";
import { hasModule } from "@/server/modules/modules";
import { TICKET_PRIORITY_LABEL } from "@/server/modules/settings";
import { statusText } from "@/server/tickets/rules";
import type { ModuleCode } from "@/types/auth";
import type { RegisterRow } from "@/lib/db/repositories/ticket-analytics.repository";
import { EXPORT_MAX_ROWS, type ModuleExporter } from "@/server/analytics/core/export";
import { effectiveGroup, loadLive, loadPerformance, loadRegister, loadStatus, ticketBoardContext } from "@/server/analytics/modules/tickets/data";
import { ANALYSE_LABEL, GROUP_LABEL, REGISTER_VIEW_LABEL, ageingDays, durationText, ratingText } from "@/server/tickets/analytics-board";

// v1.99.0 (D-515, owner's Ticket Analytics brief §4–§6) → v1.101.0 (D-541): CSV
// or Excel of a Ticket Analytics table, with the same scope, period and filters
// as the page, through the shared export handler (server/analytics/core/export.ts).
// The kinds, columns, rows, titles and audit entry are v1.99.0's, unchanged.
const iso = (value: Date | null) => (value ? value.toISOString() : null);

// The Ticket register's file columns and rows: the synchronous download and
// the background report (server/reports/analytics-reports.ts, D-566) share them.
export const TICKET_REGISTER_COLUMNS: Column[] = [
  { key: "number", label: "Ticket number", kind: "text" },
  { key: "title", label: "Title", kind: "text" },
  { key: "category", label: "Category", kind: "text" },
  { key: "form", label: "Ticket form", kind: "text" },
  { key: "priority", label: "Priority", kind: "text" },
  { key: "requester", label: "Requester", kind: "text" },
  { key: "department", label: "Requester's department", kind: "text" },
  { key: "assignee", label: "Assignee", kind: "text" },
  { key: "status", label: "Status", kind: "text" },
  { key: "raised", label: "Raised", kind: "datetime" },
  { key: "target", label: "Target date", kind: "datetime" },
  { key: "completed", label: "Completed by IT", kind: "datetime" },
  { key: "closed", label: "Closed", kind: "datetime" },
  { key: "ageing", label: "Ageing (days)", kind: "number" },
];
export const ticketRegisterCells = (row: RegisterRow, now: Date): Cell[] => [row.ticketNo, row.title, row.categoryName, row.typeName, TICKET_PRIORITY_LABEL[row.priority], row.requesterName, row.departmentName ?? "No department", row.assigneeName ?? "Not assigned", statusText(row.status, row.closeKind), iso(row.submittedAt), iso(row.dueAt), iso(row.finishedAt), iso(row.closedAt), ageingDays(row.submittedAt, now)];

export const ticketExporter: ModuleExporter = {
  kinds: ["register", "overdue", "performance", "status", "assignees"],
  allowed: (user) => hasModule({ roles: user.roles, modules: user.modules as readonly ModuleCode[] }, "TICKET"),
  heading: "ARS CMS ticket analytics export",
  build: async (viewer, raw, kind) => {
    const context = await ticketBoardContext(viewer, raw);
    let columns: Column[] = [];
    let rows: Cell[][] = [];
    let truncated = false;
    let title = "";
    if (kind === "register" || kind === "overdue") {
      const view = kind === "overdue" ? "overdue" : context.query.view;
      const page = await loadRegister({ ...context, query: { ...context.query, page: 1 } }, view, EXPORT_MAX_ROWS);
      truncated = page.page.total > EXPORT_MAX_ROWS;
      title = `Ticket register: ${REGISTER_VIEW_LABEL[view]}`;
      columns = TICKET_REGISTER_COLUMNS;
      rows = page.rows.map((row) => ticketRegisterCells(row, context.now));
    } else if (kind === "performance") {
      const data = await loadPerformance(context);
      title = `Performance analysis by ${ANALYSE_LABEL[data.group].toLowerCase()}`;
      columns = [
        { key: "group", label: ANALYSE_LABEL[data.group], kind: "text" },
        ...["Raised", "Open", "Completed by IT", "Closed", "Auto closed", "Reopened"].map((label) => ({ key: label, label, kind: "number" as const })),
        { key: "first", label: "First response (average, calendar time)", kind: "text" },
        { key: "resolution", label: "Resolution (average, calendar time)", kind: "text" },
        { key: "rating", label: "Rating", kind: "text" },
        { key: "rated", label: "Ratings received", kind: "number" },
      ];
      rows = [...data.rows, data.total].map((row) => [row.group.label, row.raised, row.open, row.completed, row.closed, row.autoClosed, row.reopened, durationText(row.firstResponse), durationText(row.resolution), ratingText(row.rating), row.rated]);
    } else if (kind === "status") {
      const data = await loadStatus(context);
      title = `Status by ${GROUP_LABEL[data.group].toLowerCase()}`;
      columns = [
        { key: "group", label: GROUP_LABEL[data.group], kind: "text" },
        ...["Total", "On time", "Delay", "Overdue", "Not due"].map((label) => ({ key: label, label, kind: "number" as const })),
        { key: "rate", label: "On-time %", kind: "percent" },
      ];
      rows = [...data.rows, data.total].map((row) => [row.group.label, row.total, row.onTime, row.delay, row.overdue, row.notDue, row.onTimeRate]);
    } else {
      const data = await loadLive({ ...context, query: { ...context.query, page: 1 } });
      title = "Assignees (now)";
      columns = [
        { key: "assignee", label: "Assignee", kind: "text" },
        { key: "open", label: "Open", kind: "number" },
        { key: "overdue", label: "Overdue", kind: "number" },
        { key: "awaiting", label: "Awaiting confirmation", kind: "number" },
      ];
      rows = data.assignees.map((row) => [row.name, row.open, row.overdue, row.awaiting]);
    }
    return {
      title,
      columns,
      rows,
      truncated,
      scopeLabel: context.scope.label,
      scopeKind: context.scope.kind,
      periodLabel: kind === "assignees" || kind === "overdue" ? "Now (the period doesn't apply)" : `${context.period.from} to ${context.period.to} (India time)`,
      period: { from: context.period.from, to: context.period.to },
      fileBase: `ticket-analytics-${kind}`,
      auditKey: `analytics:tickets:${kind}`,
      auditExtra: { group: kind === "status" || kind === "performance" ? effectiveGroup(context.query, kind) : undefined },
    };
  },
};
