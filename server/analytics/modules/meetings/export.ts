import "server-only";
import type { Cell, Column } from "@/server/reports/catalogue";
import { hasModule } from "@/server/modules/modules";
import type { ModuleCode } from "@/types/auth";
import type { ModuleExporter } from "@/server/analytics/core/export";
import { exportRowLimit } from "@/server/analytics/core/row-limit";
import { FOLLOW_UP_LABEL, STATUS_LABEL } from "@/server/meetings/rules";
import { loadActionRegister, loadMeetingRegister, loadOwners, meetingBoardContext } from "@/server/analytics/modules/meetings/data";
import { ACTION_PERIOD_VIEWS, ACTION_VIEW_LABEL, MEETING_PERIOD_VIEWS, MEETING_TICK_LABEL, MEETING_VIEW_LABEL } from "@/server/analytics/modules/meetings/spec";

// v1.103.0 (D-562): CSV or Excel of the Meeting Register, the action items and
// the action owners, with exactly the scope, period, filters, search and sort
// on screen, through the shared export handler (server/analytics/core/export.ts:
// Can export, 20 a minute, the scope re-resolved on the server, 5,000 rows,
// audit entry).
const iso = (value: Date | null) => (value ? value.toISOString() : null);

export const meetingExporter: ModuleExporter = {
  kinds: ["register", "actions", "owners"],
  allowed: (user) => hasModule({ roles: user.roles, modules: user.modules as readonly ModuleCode[] }, "MEETING"),
  heading: "ARS CMS meeting analytics export",
  build: async (viewer, raw, kind) => {
    const context = await meetingBoardContext(viewer, raw);
    const { query } = context;
    let columns: Column[];
    let rows: Cell[][];
    let total: number;
    let title: string;
    let periodBound = true;
    let view: string;
    if (kind === "owners") {
      const page = await loadOwners(context, exportRowLimit(), 1);
      total = page.page.total;
      view = "owners";
      periodBound = false;
      title = "Meeting action items by responsible person (now)";
      columns = [
        { key: "name", label: "Person", kind: "text" },
        { key: "department", label: "Department", kind: "text" },
        { key: "open", label: "Open (not done)", kind: "number" },
        { key: "overdue", label: "Overdue", kind: "number" },
        { key: "to_confirm", label: "Done, waiting for confirmation", kind: "number" },
      ];
      rows = page.rows.map((row) => [row.name, row.department ?? "No department", row.open, row.overdue, row.toConfirm]);
    } else if (kind === "actions") {
      const page = await loadActionRegister(context, query.actionView, exportRowLimit(), 1);
      total = page.page.total;
      view = query.actionView;
      periodBound = ACTION_PERIOD_VIEWS.includes(query.actionView);
      title = `Meeting action items: ${ACTION_VIEW_LABEL[query.actionView]}`;
      columns = [
        { key: "meeting", label: "Meeting", kind: "text" },
        { key: "action", label: "Action item", kind: "text" },
        { key: "owner", label: "Responsible", kind: "text" },
        { key: "department", label: "Responsible's department", kind: "text" },
        { key: "due", label: "Due", kind: "datetime" },
        { key: "state", label: "State", kind: "text" },
        { key: "overdue", label: "Overdue by (days)", kind: "number" },
      ];
      rows = page.rows.map((row) => [row.meetingNo, row.title, row.owner, row.department ?? "No department", iso(row.dueAt), FOLLOW_UP_LABEL[row.state], row.overdueDays]);
    } else {
      const page = await loadMeetingRegister(context, query.view, exportRowLimit(), 1);
      total = page.page.total;
      view = query.view;
      periodBound = MEETING_PERIOD_VIEWS.includes(query.view);
      title = `Meeting register: ${MEETING_VIEW_LABEL[query.view]}${query.tick ? ` · ${MEETING_TICK_LABEL[query.tick]}` : ""}`;
      columns = [
        { key: "number", label: "Meeting", kind: "text" },
        { key: "title", label: "Title", kind: "text" },
        { key: "type", label: "Type", kind: "text" },
        { key: "coordinator", label: "Coordinator", kind: "text" },
        { key: "department", label: "Organising department", kind: "text" },
        { key: "scheduled", label: "Scheduled", kind: "datetime" },
        { key: "start", label: "Started", kind: "datetime" },
        { key: "end", label: "Ended", kind: "datetime" },
        { key: "duration", label: "Length (minutes)", kind: "number" },
        { key: "extension", label: "Extended by (minutes)", kind: "number" },
        { key: "attendance", label: "Attendance", kind: "percent" },
        { key: "status", label: "MOM status", kind: "text" },
        { key: "mom_hours", label: "MOM approval (hours)", kind: "hours" },
        { key: "actions", label: "Action items", kind: "number" },
        { key: "overdue", label: "Overdue action items", kind: "number" },
      ];
      rows = page.rows.map((row) => [row.meetingNo, row.title, row.type, row.coordinator, row.department ?? "No department", iso(row.scheduledStart), iso(row.actualStart), iso(row.actualEnd), row.durationMinutes, row.extensionMinutes, row.attendance, STATUS_LABEL[row.status], row.momHours, row.actions, row.actionsOverdue]);
    }
    return {
      title,
      columns,
      rows,
      truncated: total > exportRowLimit(),
      scopeLabel: context.meetingScope.all ? `${context.scope.label} (every meeting)` : context.scope.label,
      scopeKind: context.scope.kind,
      periodLabel: periodBound ? `${context.period.from} to ${context.period.to} (India time, by scheduled start)` : "Now (the period doesn't apply)",
      period: { from: context.period.from, to: context.period.to },
      fileBase: `meeting-analytics-${kind}`,
      auditKey: `analytics:meetings:${kind}`,
      auditExtra: { view, everything: context.meetingScope.all },
    };
  },
};
