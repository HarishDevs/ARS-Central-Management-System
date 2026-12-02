import "server-only";
import type { Cell, Column } from "@/server/reports/catalogue";
import type { ModuleExporter } from "@/server/analytics/core/export";
import { exportRowLimit } from "@/server/analytics/core/row-limit";
import { executiveContext, loadAttention, loadDepartmentRows } from "@/server/analytics/modules/executive/data";
import { ATTENTION_MODULE_LABEL, DELAY_BAND_LABEL } from "@/server/analytics/modules/executive/spec";

// v1.104.0 (D-569, D-572): CSV or Excel of the Department performance table or
// the Management Attention register, through the shared export gate
// (server/analytics/core/export.ts: Can export, 20 a minute, the scope
// re-resolved on the server, 5,000 rows, ANALYTICS_EXPORTED audit entry).
// The rows are the page's own loaders with the address on screen.
const iso = (value: Date | null) => (value ? value.toISOString() : null);
const PRIORITY: Record<string, string> = { LOW: "Low", NORMAL: "Normal", MEDIUM: "Medium", HIGH: "High", URGENT: "Urgent", CRITICAL: "Critical" };

export const executiveExporter: ModuleExporter = {
  kinds: ["departments", "attention"],
  allowed: () => true, // Executive is open to everyone with Analytics (the old Overview board); each part follows the viewer's modules
  heading: "ARS CMS executive analytics export",
  build: async (viewer, raw, kind) => {
    const context = await executiveContext(viewer, raw);
    let columns: Column[];
    let rows: Cell[][];
    let total: number;
    let title: string;
    let periodBound = true;
    if (kind === "attention") {
      const data = await loadAttention(context, exportRowLimit(), 1);
      total = data.shown;
      periodBound = false;
      const { module, delay } = context.query;
      title = `Management attention${module ? `: ${ATTENTION_MODULE_LABEL[module]}` : ""}${delay ? ` (${DELAY_BAND_LABEL[delay]})` : ""}`;
      columns = [
        { key: "module", label: "Module", kind: "text" },
        { key: "record", label: "Record", kind: "text" },
        { key: "title", label: "Title", kind: "text" },
        { key: "department", label: "Owner's department", kind: "text" },
        { key: "owner", label: "Owner", kind: "text" },
        { key: "priority", label: "Priority", kind: "text" },
        { key: "ageing", label: "Ageing (days)", kind: "number" },
        { key: "due", label: "Due", kind: "datetime" },
        { key: "delay", label: "Delay (days overdue)", kind: "number" },
        { key: "status", label: "Status", kind: "text" },
        { key: "link", label: "Open in ARS CMS", kind: "text" },
      ];
      rows = data.rows.map((row) => [ATTENTION_MODULE_LABEL[row.module], row.ref, row.title, row.department ?? "No department", row.delegateFor ? `${row.owner} (delegate for ${row.delegateFor})` : row.owner, row.priority ? (PRIORITY[row.priority] ?? row.priority) : "", row.ageDays, row.dueIsDay ? row.dueAt.toISOString().slice(0, 10) : iso(row.dueAt), row.delayDays, row.status, row.path]);
    } else {
      const departments = (await loadDepartmentRows(context)) ?? [];
      total = departments.length;
      title = "Department performance";
      columns = [
        { key: "department", label: "Department", kind: "text" },
        { key: "raised", label: "Requests raised", kind: "number" },
        { key: "decided", label: "Requests completed (decided)", kind: "number" },
        { key: "r_open", label: "Requests open now", kind: "number" },
        { key: "r_overdue", label: "Requests with an overdue step now", kind: "number" },
        { key: "r_rate", label: "Request completion rate", kind: "percent" },
        { key: "created", label: "Tasks created", kind: "number" },
        { key: "completed", label: "Tasks completed", kind: "number" },
        { key: "t_open", label: "Tasks open now", kind: "number" },
        { key: "t_overdue", label: "Tasks overdue now", kind: "number" },
        { key: "t_rate", label: "Task completion rate", kind: "percent" },
      ];
      rows = departments.slice(0, exportRowLimit()).map((row) => [
        row.name,
        row.requests?.raised ?? null,
        row.requests?.decided ?? null,
        row.requests?.open ?? null,
        row.requests?.overdue ?? null,
        row.requests?.completionRate ?? null,
        row.tasks?.created ?? null,
        row.tasks?.completed ?? null,
        row.tasks?.open ?? null,
        row.tasks?.overdue ?? null,
        row.tasks?.completionRate ?? null,
      ]);
    }
    return {
      title,
      columns,
      rows,
      truncated: total > exportRowLimit(),
      scopeLabel: context.scope.label,
      scopeKind: context.scope.kind,
      periodLabel: periodBound ? `${context.period.from} to ${context.period.to} (India time); open and overdue: now` : "Now (overdue today; the period doesn't apply)",
      period: { from: context.period.from, to: context.period.to },
      fileBase: `executive-analytics-${kind}`,
      auditKey: `analytics:executive:${kind}`,
      auditExtra: kind === "attention" ? { module: context.query.module ?? undefined } : undefined,
    };
  },
};
