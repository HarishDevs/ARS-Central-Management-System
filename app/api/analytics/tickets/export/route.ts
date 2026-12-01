import type { NextRequest } from "next/server";
import { requireApiArea } from "@/server/authorization/guards";
import { canExport, featureOn } from "@/server/settings/features";
import { hasModule } from "@/server/modules/modules";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { toCsv } from "@/server/import/csv";
import { CONTENT_TYPE, exportReport, fileName, type ExportFormat } from "@/server/reports/export";
import type { Cell, Column } from "@/server/reports/catalogue";
import { overLimit, tooManyResponse } from "@/server/security/limits";
import { apiError } from "@/lib/http/api-response";
import { logError } from "@/lib/logging/logger";
import { TICKET_PRIORITY_LABEL } from "@/server/modules/settings";
import { statusText } from "@/server/tickets/rules";
import { ticketBoardContext, effectiveGroup, loadPerformance, loadRegister, loadStatus, loadLive } from "@/server/tickets/analytics-data";
import { ANALYSE_LABEL, GROUP_LABEL, REGISTER_VIEW_LABEL, ageingDays, durationText, ratingText } from "@/server/tickets/analytics-board";

// v1.99.0 (D-515, owner's Ticket Analytics brief §4–§6): CSV or Excel of a
// Ticket board table, with the same scope, period and filters as the page.
// The scope is resolved on the server from the scopes this person has (a
// hand-edited link can't widen it), the filters are validated, the Can export
// permission and the export rate limit apply, and every download is audited.
// At most 5,000 rows (the report cap); the file says when it was cut.
const KINDS = ["register", "overdue", "performance", "status", "assignees"] as const;
const MAX = 5000;
const iso = (value: Date | null) => (value ? value.toISOString() : null);

export async function GET(request: NextRequest) {
  const raw = Object.fromEntries(request.nextUrl.searchParams) as Record<string, string | undefined>;
  let session;
  try {
    session = await requireApiArea("users", { change: false, page: "users.analytics" });
  } catch {
    return apiError("NOT_FOUND", "Not found.", 404);
  }
  const kind = KINDS.find((item) => item === raw.kind);
  const format: ExportFormat = raw.format === "xlsx" ? "xlsx" : "csv";
  if (!kind || !(await featureOn("analytics", session.user)) || !hasModule(session.user, "TICKET")) return apiError("NOT_FOUND", "Not found.", 404);
  if (!(await canExport(session.user))) return apiError("FORBIDDEN", "Downloads are limited to people with the Can export permission. Ask IT.", 403);
  if (await overLimit(`report-export:${session.user.id}`, 20)) return tooManyResponse("Too many downloads. Wait a minute and try again.");
  try {
    const viewer = { id: session.user.id, roles: session.user.roles };
    const context = await ticketBoardContext(viewer, raw);
    let columns: Column[] = [];
    let rows: Cell[][] = [];
    let truncated = false;
    let title = "";
    if (kind === "register" || kind === "overdue") {
      const view = kind === "overdue" ? "overdue" : context.query.view;
      const page = await loadRegister({ ...context, query: { ...context.query, page: 1 } }, view, MAX);
      truncated = page.page.total > MAX;
      title = `Ticket register: ${REGISTER_VIEW_LABEL[view]}`;
      columns = [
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
      rows = page.rows.map((row) => [row.ticketNo, row.title, row.categoryName, row.typeName, TICKET_PRIORITY_LABEL[row.priority], row.requesterName, row.departmentName ?? "No department", row.assigneeName ?? "Not assigned", statusText(row.status, row.closeKind), iso(row.submittedAt), iso(row.dueAt), iso(row.finishedAt), iso(row.closedAt), ageingDays(row.submittedAt, context.now)]);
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
    const now = new Date();
    const periodLabel = kind === "assignees" || kind === "overdue" ? "Now (the period doesn't apply)" : `${context.period.from} to ${context.period.to} (India time)`;
    const meta = { title, scopeLabel: context.scope.label, periodLabel, generatedAt: now, generatedBy: session.user.name };
    const result = { columns, rows, truncated };
    const file = await exportReport(format, result, meta);
    const body =
      typeof file === "string"
        ? `${toCsv(["ARS CMS ticket analytics export"], [[title], [`Scope: ${context.scope.label}`], [`Period: ${periodLabel}`], [`Generated: ${now.toISOString()} by ${session.user.name}`], ...(truncated ? [[`Only the first ${MAX} rows; narrow the filters for the rest.`]] : []), ["Definitions: Analytics → How these are worked out."]])}\r\n${file.replace(/^﻿/, "")}`
        : file;
    await recordAudit({ actorUserId: session.user.id, action: "ANALYTICS_EXPORTED", entityType: "REPORT", entityId: `analytics:tickets:${kind}`, sessionId: session.sessionId, metadata: { scope: context.scope.kind, from: context.period.from, to: context.period.to, rows: rows.length, format, group: kind === "status" || kind === "performance" ? effectiveGroup(context.query, kind) : undefined } });
    return new Response(typeof body === "string" ? body : Buffer.from(body), {
      status: 200,
      headers: {
        "Content-Type": CONTENT_TYPE[format],
        "Content-Disposition": `attachment; filename="${fileName(`ticket-analytics-${kind}`, format, now)}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    logError("ticket analytics export failed", error);
    return apiError("SYSTEM_ERROR", "The export failed. Try again, or tell IT the reference below.", 500);
  }
}
