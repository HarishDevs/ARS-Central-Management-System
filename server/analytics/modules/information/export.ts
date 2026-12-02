import "server-only";
import type { Cell, Column } from "@/server/reports/catalogue";
import { hasModule } from "@/server/modules/modules";
import type { ModuleCode } from "@/types/auth";
import type { ModuleExporter } from "@/server/analytics/core/export";
import { exportRowLimit } from "@/server/analytics/core/row-limit";
import { infoBoardContext, loadDeliveryRegister, loadEmployeeRanking, loadItemRegister, loadRecipientRegister } from "@/server/analytics/modules/information/data";
import { INFO_DVIEW_LABEL, INFO_PERIOD_VIEWS, INFO_RECIPIENT_PERIOD_VIEWS, INFO_RVIEW_LABEL, INFO_STATE_TEXT, INFO_VIEW_LABEL } from "@/server/analytics/modules/information/spec";

// v1.103.0 (D-558): CSV or Excel of the Information Register (records), the
// recipient lists (acknowledgements, the pending-acknowledgement register, the
// employee-wise drill of one record), the delivery list and the employee
// ranking, with exactly the scope, period, filters, search and sort on screen,
// through the shared export handler (server/analytics/core/export.ts: Can
// export, 20 a minute, the scope re-resolved on the server, 5,000 rows, audit
// entry). Hidden titles and names stay hidden in the file (D-560).
const iso = (value: Date | null) => (value ? value.toISOString() : null);
const HIDDEN = "Not shown (outside your scope)";

export const informationExporter: ModuleExporter = {
  kinds: ["register", "recipients", "deliveries", "employees"],
  allowed: (user) => hasModule({ roles: user.roles, modules: user.modules as readonly ModuleCode[] }, "INFORMATION"),
  heading: "ARS CMS information analytics export",
  build: async (viewer, raw, kind) => {
    const context = await infoBoardContext(viewer, raw);
    const { query } = context;
    let columns: Column[];
    let rows: Cell[][];
    let total: number;
    let title: string;
    let periodBound = true;
    let view: string;
    if (kind === "recipients") {
      const page = await loadRecipientRegister(context, query.rview, exportRowLimit(), 1);
      total = page.page.total;
      view = query.rview;
      periodBound = INFO_RECIPIENT_PERIOD_VIEWS.includes(query.rview);
      title = `Information recipients: ${INFO_RVIEW_LABEL[query.rview]}${query.basis === "received" ? " (people in the scope)" : " (records the scope sent)"}`;
      columns = [
        { key: "number", label: "Information", kind: "text" },
        { key: "title", label: "Title", kind: "text" },
        { key: "person", label: "Recipient", kind: "text" },
        { key: "department", label: "Recipient's department", kind: "text" },
        { key: "published", label: "Published", kind: "datetime" },
        { key: "read", label: "Opened in ARS", kind: "datetime" },
        { key: "acknowledged", label: "Acknowledged", kind: "datetime" },
        { key: "waiting", label: "Waiting (days)", kind: "number" },
      ];
      rows = page.rows.map((row) => [row.infoNo, row.title ?? "", row.person ?? HIDDEN, row.departmentMasked ? HIDDEN : (row.department ?? "No department"), iso(row.publishedAt), iso(row.readAt), iso(row.acknowledgedAt), row.ageHours === null ? null : Math.floor(row.ageHours / 24)]);
    } else if (kind === "deliveries") {
      const page = await loadDeliveryRegister(context, query.dview, exportRowLimit(), 1);
      total = page.page.total;
      view = query.dview;
      title = `Information notices: ${INFO_DVIEW_LABEL[query.dview]}${query.channel ? ` (${query.channel === "EMAIL" ? "email" : "WhatsApp"})` : ""}`;
      columns = [
        { key: "number", label: "Information", kind: "text" },
        { key: "person", label: "Recipient", kind: "text" },
        { key: "channel", label: "Channel", kind: "text" },
        { key: "status", label: "Status", kind: "text" },
        { key: "failure", label: "Failure reason", kind: "text" },
        { key: "created", label: "Made", kind: "datetime" },
        { key: "sent", label: "Sent", kind: "datetime" },
      ];
      rows = page.rows.map((row) => [row.infoNo, row.person ?? HIDDEN, row.channel === "EMAIL" ? "Email" : "WhatsApp", row.channel === "EMAIL" && row.status === "SENT" ? "Sent (delivery confirmation not available for email)" : row.status, row.failureCode ?? "", iso(row.createdAt), iso(row.sentAt)]);
    } else if (kind === "employees") {
      const page = await loadEmployeeRanking(context, exportRowLimit(), 1);
      total = page.page.total;
      view = "employees";
      title = "Acknowledgement by employee";
      columns = [
        { key: "name", label: "Employee", kind: "text" },
        { key: "department", label: "Department", kind: "text" },
        { key: "eligible", label: "Asked to acknowledge", kind: "number" },
        { key: "acked", label: "Acknowledged", kind: "number" },
        { key: "pending", label: "Not yet", kind: "number" },
        { key: "rate", label: "Acknowledgement rate", kind: "percent" },
        { key: "hours", label: "Average hours to acknowledge", kind: "hours" },
      ];
      rows = page.rows.map((row) => [row.name, row.department ?? "No department", row.eligible, row.acknowledged, row.pending, row.ackRate, row.avgHours]);
    } else {
      const page = await loadItemRegister(context, query.view, exportRowLimit(), 1);
      total = page.page.total;
      view = query.view;
      periodBound = INFO_PERIOD_VIEWS.includes(query.view);
      title = `Information register: ${INFO_VIEW_LABEL[query.view]}${query.state ? ` · ${INFO_STATE_TEXT[query.state]}` : ""}`;
      columns = [
        { key: "number", label: "Information", kind: "text" },
        { key: "title", label: "Title", kind: "text" },
        { key: "type", label: "Type", kind: "text" },
        { key: "sender", label: "Sender", kind: "text" },
        { key: "published", label: "Published", kind: "datetime" },
        { key: "recipients", label: "Recipients", kind: "number" },
        { key: "acked", label: "Acknowledged", kind: "number" },
        { key: "pending", label: "Not yet acknowledged", kind: "number" },
        { key: "rate", label: "Acknowledgement rate", kind: "percent" },
        { key: "state", label: "Lifecycle", kind: "text" },
        { key: "expires", label: "Expires", kind: "date" },
      ];
      rows = page.rows.map((row) => [row.infoNo, row.title ?? "", row.type, row.sender, iso(row.publishedAt), row.recipients, row.acknowledged, row.pending, row.ackRate, INFO_STATE_TEXT[row.state] ?? row.state, row.expiresOn]);
    }
    return {
      title,
      columns,
      rows,
      truncated: total > exportRowLimit(),
      scopeLabel: context.scope.label,
      scopeKind: context.scope.kind,
      periodLabel: periodBound ? `${context.period.from} to ${context.period.to} (India time)` : "Now (the period doesn't apply)",
      period: { from: context.period.from, to: context.period.to },
      fileBase: `information-analytics-${kind}`,
      auditKey: `analytics:information:${kind}`,
      auditExtra: { view },
    };
  },
};
