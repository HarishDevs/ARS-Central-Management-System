import "server-only";
import type { Cell, Column } from "@/server/reports/catalogue";
import type { ModuleExporter } from "@/server/analytics/core/export";
import { exportRowLimit } from "@/server/analytics/core/row-limit";
import { loadEvents, loadIssueRegister, qualityContext } from "@/server/analytics/modules/quality/data";
import { EVENT_LABEL, SEVERITY_LABEL, STATUS_FILTER_LABEL, STATUS_LABEL } from "@/server/analytics/modules/quality/spec";
import { QUALITY_CHECK_LABEL } from "@/server/analytics/modules/quality/labels";

// v1.106.0 (D-604, D-608): CSV or Excel of the Issue Register or the Quality
// History events, through the shared export gate (server/analytics/core/export.ts:
// Can export, 20 a minute, 5,000 rows, ANALYTICS_EXPORTED audit entry). Only
// people who may open Data Quality get rows (the loaders answer nothing to
// anyone else); the rows are the page's own loaders with the address on screen.
const iso = (value: Date | null) => (value ? value.toISOString() : null);

export const qualityExporter: ModuleExporter = {
  kinds: ["issues", "history"],
  allowed: (user) => user.roles.includes("IT_ADMIN") || user.roles.includes("SUPER_ADMIN"),
  heading: "ARS CMS data quality export",
  build: async (viewer, raw, kind) => {
    const context = await qualityContext(viewer, raw);
    let columns: Column[];
    let rows: Cell[][];
    let total: number;
    let title: string;
    if (kind === "history") {
      const data = await loadEvents(context, exportRowLimit(), 1);
      total = data.page.total;
      title = `Data quality history${context.query.event ? `: ${EVENT_LABEL[context.query.event]}` : ""}`;
      columns = [
        { key: "at", label: "When", kind: "datetime" },
        { key: "issue", label: "Issue", kind: "text" },
        { key: "check", label: "Check", kind: "text" },
        { key: "record", label: "Record", kind: "text" },
        { key: "event", label: "Event", kind: "text" },
        { key: "by", label: "By", kind: "text" },
        { key: "from", label: "From status", kind: "text" },
        { key: "to", label: "To status", kind: "text" },
        { key: "assignee", label: "Assigned to", kind: "text" },
        { key: "note", label: "Note", kind: "text" },
      ];
      rows = data.rows.map((row) => [iso(row.at), `DQ-${row.issueId}`, row.check ? (QUALITY_CHECK_LABEL[row.check] ?? row.check) : "", row.ref ?? "", EVENT_LABEL[row.type] ?? row.type, row.actor ?? "Check run", row.fromStatus ?? "", row.toStatus ?? "", row.assignee ?? "", row.note ?? ""]);
    } else {
      const data = await loadIssueRegister(context, exportRowLimit(), 1);
      total = data.page.total;
      title = `Data quality issues: ${STATUS_FILTER_LABEL[context.query.status]}`;
      columns = [
        { key: "id", label: "Issue", kind: "text" },
        { key: "check", label: "Check", kind: "text" },
        { key: "module", label: "Module", kind: "text" },
        { key: "record", label: "Record", kind: "text" },
        { key: "title", label: "Title", kind: "text" },
        { key: "department", label: "Department", kind: "text" },
        { key: "severity", label: "Severity", kind: "text" },
        { key: "detected", label: "Detected", kind: "datetime" },
        { key: "assignee", label: "Assigned to", kind: "text" },
        { key: "status", label: "Status", kind: "text" },
        { key: "resolved", label: "Resolution date", kind: "datetime" },
        { key: "verified", label: "Verified", kind: "datetime" },
        { key: "reopened", label: "Times reopened", kind: "number" },
        { key: "link", label: "Open in ARS CMS", kind: "text" },
      ];
      rows = data.rows.map((row) => [`DQ-${row.id}`, QUALITY_CHECK_LABEL[row.check] ?? row.check, row.module, row.ref, row.title ?? "", row.department ?? "No department", SEVERITY_LABEL[row.severity], iso(row.detectedAt), row.assignee ?? "", STATUS_LABEL[row.status], iso(row.fixedAt), iso(row.verifiedAt), row.reopenCount, row.path]);
    }
    const datesApply = kind === "history" || context.query.dview !== "now";
    return {
      title,
      columns,
      rows,
      truncated: total > exportRowLimit(),
      scopeLabel: "Whole organisation",
      scopeKind: context.scope.kind,
      periodLabel: datesApply ? `${context.period.from} to ${context.period.to} (India time)` : "Now (the period doesn't apply)",
      period: { from: context.period.from, to: context.period.to },
      fileBase: `data-quality-${kind}`,
      auditKey: `analytics:quality:${kind}`,
      auditExtra: { status: context.query.status, check: context.query.check ?? undefined },
    };
  },
};
