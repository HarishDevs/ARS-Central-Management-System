import "server-only";
import type { Cell, Column } from "@/server/reports/catalogue";
import { hasModule } from "@/server/modules/modules";
import type { ModuleCode } from "@/types/auth";
import type { ModuleExporter } from "@/server/analytics/core/export";
import { exportRowLimit } from "@/server/analytics/core/row-limit";
import { approvalContext, loadApprovers, loadRegister } from "@/server/analytics/modules/approvals/data";
import { loadSteps } from "@/lib/db/repositories/analytics.repository";
import { APPROVAL_VIEW_LABEL, PERIOD_VIEWS } from "@/server/analytics/modules/approvals/spec";
import { STATUS_FILTER_LABEL } from "@/server/analytics/query";

// v1.102.0 (D-549): CSV or Excel of an Approval Analytics table, with exactly
// the scope, period and filters of the page, through the shared export handler
// (server/analytics/core/export.ts: area, feature, module, Can export, 20 a
// minute, scope re-resolved on the server, 5,000 rows, ANALYTICS_EXPORTED).
const iso = (value: Date | null) => (value ? value.toISOString() : null);
const days = (hours: number) => Math.floor(hours / 24);

export const approvalExporter: ModuleExporter = {
  kinds: ["register", "approvers", "steps"],
  allowed: (user) => hasModule({ roles: user.roles, modules: user.modules as readonly ModuleCode[] }, "APPROVAL"),
  heading: "ARS CMS approval analytics export",
  build: async (viewer, raw, kind) => {
    const context = await approvalContext(viewer, raw);
    let columns: Column[] = [];
    let rows: Cell[][] = [];
    let truncated = false;
    let title = "";
    let periodBound = true;
    if (kind === "register") {
      const view = context.query.view;
      const page = await loadRegister(context, view, exportRowLimit(), 1);
      truncated = page.page.total > exportRowLimit();
      periodBound = PERIOD_VIEWS.includes(view);
      title = `Request register: ${APPROVAL_VIEW_LABEL[view]}`;
      columns = [
        { key: "request", label: "Request", kind: "text" },
        { key: "title", label: "Title", kind: "text" },
        { key: "type", label: "Approval type", kind: "text" },
        { key: "raiser", label: "Raised by", kind: "text" },
        { key: "department", label: "Raiser's department", kind: "text" },
        { key: "raised", label: "Raised", kind: "datetime" },
        { key: "status", label: "Status", kind: "text" },
        { key: "approver", label: "Current approver", kind: "text" },
        { key: "step", label: "Current step", kind: "text" },
        { key: "ageing", label: "Ageing (days)", kind: "number" },
        { key: "due", label: "Current step due", kind: "datetime" },
        { key: "closed", label: "Closed", kind: "datetime" },
      ];
      rows = page.rows.map((row) => [row.requestNo, row.title, row.workflowName, row.requesterName, row.departmentName ?? "No department", iso(row.submittedAt), STATUS_FILTER_LABEL[row.status as keyof typeof STATUS_FILTER_LABEL] ?? row.status, row.currentApprovers, row.currentStep, days(row.ageHours), iso(row.stepDueAt), iso(row.closedAt)]);
    } else if (kind === "approvers") {
      const data = await loadApprovers(context);
      truncated = data.performance.truncated;
      title = "Approver performance";
      columns = [
        { key: "approver", label: "Approver", kind: "text" },
        { key: "department", label: "Department", kind: "text" },
        ...["Decisions", "Approved", "Rejected", "Sent back", "Pending now", "Overdue now"].map((label) => ({ key: label, label, kind: "number" as const })),
        { key: "avg", label: "Average decision time (hours, calendar)", kind: "hours" },
        { key: "median", label: "Median decision time (hours, calendar)", kind: "hours" },
        { key: "sla", label: "Decided in time %", kind: "percent" },
      ];
      rows = data.performance.rows.map((row) => [row.name, row.department ?? "No department", row.decisions, row.approved, row.rejected, row.sentBack, row.pending, row.overdue, row.avgHours, row.medianHours, row.onTimeRate]);
    } else {
      const steps = context.scope.kind === "MINE" ? [] : await loadSteps(context.scope, viewer, context.filter);
      title = "Approval steps";
      columns = [
        { key: "type", label: "Approval type", kind: "text" },
        { key: "step", label: "Step", kind: "text" },
        { key: "pending", label: "Outstanding now", kind: "number" },
        { key: "decisions", label: "Decisions in the period", kind: "number" },
        { key: "avg", label: "Average time at the step (hours, calendar)", kind: "hours" },
        { key: "sla", label: "Decided in time %", kind: "percent" },
      ];
      rows = steps.map((row) => [row.workflow, row.step, row.pending, row.decisions, row.avgDecisionHours === null ? null : Math.round(row.avgDecisionHours * 10) / 10, row.onTimePercent]);
    }
    return {
      title,
      columns,
      rows,
      truncated,
      scopeLabel: context.scope.label,
      scopeKind: context.scope.kind,
      periodLabel: periodBound ? `${context.period.from} to ${context.period.to} (India time)` : "Now (the period doesn't apply)",
      period: { from: context.period.from, to: context.period.to },
      fileBase: `approval-analytics-${kind}`,
      auditKey: `analytics:approvals:${kind}`,
      auditExtra: kind === "register" ? { view: context.query.view } : undefined,
    };
  },
};
