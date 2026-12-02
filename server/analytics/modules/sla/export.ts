import "server-only";
import type { Cell, Column } from "@/server/reports/catalogue";
import type { ModuleExporter } from "@/server/analytics/core/export";
import { exportRowLimit } from "@/server/analytics/core/row-limit";
import { loadBreachRegister, loadSlaCounts, slaContext } from "@/server/analytics/modules/sla/data";
import { breaches, compliance, durationText, recordPath, SLA_DATE_BASIS, SLA_TIME_BASIS, TIME_BASIS_TEXT } from "@/server/analytics/modules/sla/rules";
import { priorityLabel, SEVERITY_LABEL, SLA_MODULE_LABEL, SLA_STATE_LABEL, SLA_VIEW_LABEL, type SlaModule } from "@/server/analytics/modules/sla/spec";

// v1.105.0 (D-582, D-586): CSV or Excel of the Breach Register (its view,
// filters, search and sort) or the Module Compliance table, through the shared
// export gate (Can export, 20 a minute, scope re-resolved on the server, 5,000
// rows, ANALYTICS_EXPORTED audit entry).
const iso = (value: Date | null) => (value ? value.toISOString() : null);

export const slaExporter: ModuleExporter = {
  kinds: ["breaches", "compliance"],
  allowed: () => true, // each module's rows follow the viewer's modules and scope
  heading: "ARS CMS SLA & compliance export",
  build: async (viewer, raw, kind) => {
    const context = await slaContext(viewer, raw);
    let columns: Column[];
    let rows: Cell[][];
    let total: number;
    let title: string;
    if (kind === "breaches") {
      const data = await loadBreachRegister(context, exportRowLimit(), 1);
      total = data.page.total;
      title = `Breach register: ${SLA_VIEW_LABEL[context.query.view]}${context.query.module ? ` (${SLA_MODULE_LABEL[context.query.module]})` : ""}`;
      columns = [
        { key: "ref", label: "Reference", kind: "text" },
        { key: "module", label: "Module", kind: "text" },
        { key: "record", label: "Record", kind: "text" },
        { key: "department", label: "Department (responsible person's, now)", kind: "text" },
        { key: "person", label: "Responsible person", kind: "text" },
        { key: "priority", label: "Priority", kind: "text" },
        { key: "due", label: "Due", kind: "datetime" },
        { key: "done", label: "Actual completion", kind: "datetime" },
        { key: "breach_hours", label: "Breach duration (hours, calendar)", kind: "number" },
        { key: "breach", label: "Breach duration", kind: "text" },
        { key: "severity", label: "Severity", kind: "text" },
        { key: "state", label: "SLA state", kind: "text" },
        { key: "status", label: "Record status", kind: "text" },
        { key: "basis", label: "SLA time basis", kind: "text" },
        { key: "link", label: "Open in ARS CMS", kind: "text" },
      ];
      rows = data.rows.map((row) => [
        row.ref,
        SLA_MODULE_LABEL[row.module],
        row.title,
        row.department ?? "No department",
        row.person ?? "Not assigned",
        priorityLabel(row.module, row.priority),
        iso(row.dueAt),
        iso(row.doneAt),
        row.breachMinutes === null ? null : Math.round((row.breachMinutes / 60) * 10) / 10,
        durationText(row.breachMinutes),
        row.severity ? SEVERITY_LABEL[row.severity] : "",
        SLA_STATE_LABEL[row.state],
        row.recordStatus,
        TIME_BASIS_TEXT[SLA_TIME_BASIS[row.module]],
        recordPath(row.module, row.linkId),
      ]);
    } else {
      const counts = await loadSlaCounts(context);
      const modules = Object.keys(counts) as SlaModule[];
      total = modules.length;
      title = "Module compliance";
      columns = [
        { key: "module", label: "Module", kind: "text" },
        { key: "within", label: "Met (done by the due time)", kind: "number" },
        { key: "late", label: "Done late", kind: "number" },
        { key: "rate", label: "Compliance %", kind: "percent" },
        { key: "overdue", label: "Open, past due now", kind: "number" },
        { key: "approaching", label: "Approaching the due time", kind: "number" },
        { key: "on_track", label: "Open, within time", kind: "number" },
        { key: "paused", label: "Paused (on hold)", kind: "number" },
        { key: "breaches", label: "Breaches", kind: "number" },
        { key: "basis", label: "SLA time basis", kind: "text" },
        { key: "date", label: "Period basis", kind: "text" },
      ];
      rows = modules.map((module) => {
        const c = counts[module]!.counts;
        return [SLA_MODULE_LABEL[module], c.WITHIN, c.LATE, compliance(c.WITHIN, c.LATE), c.OVERDUE, c.APPROACHING, c.ON_TRACK, c.PAUSED, breaches(c), TIME_BASIS_TEXT[SLA_TIME_BASIS[module]], SLA_DATE_BASIS[module]];
      });
      rows.push(["Information", "Not available: information has no acknowledgement deadline", null, null, null, null, null, null, null, "—", "—"]);
    }
    return {
      title,
      columns,
      rows,
      truncated: total > exportRowLimit(),
      scopeLabel: context.scope.label,
      scopeKind: context.scope.kind,
      periodLabel: `${context.period.from} to ${context.period.to} (India time); open records: now`,
      period: { from: context.period.from, to: context.period.to },
      fileBase: `sla-analytics-${kind}`,
      auditKey: `analytics:sla:${kind}`,
      auditExtra: { view: kind === "breaches" ? context.query.view : undefined, module: context.query.module ?? undefined },
    };
  },
};
