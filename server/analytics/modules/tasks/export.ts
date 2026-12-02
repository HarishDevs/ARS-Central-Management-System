import "server-only";
import type { Cell, Column } from "@/server/reports/catalogue";
import { hasModule } from "@/server/modules/modules";
import type { ModuleCode } from "@/types/auth";
import type { ModuleExporter } from "@/server/analytics/core/export";
import { exportRowLimit } from "@/server/analytics/core/row-limit";
import { loadRegister, loadWorkloadMatrix, taskBoardContext } from "@/server/analytics/modules/tasks/data";
import { daysOf, PERIOD_VIEWS, TASK_VIEW_LABEL } from "@/server/analytics/modules/tasks/spec";

// v1.102.0 (D-547): CSV or Excel of the Task Register or the Workload matrix,
// with exactly the scope, period, filters, search and sort on screen, through
// the shared export handler (server/analytics/core/export.ts: Can export,
// 20 a minute, the scope re-resolved on the server, 5,000 rows, audit entry).
const iso = (value: Date | null) => (value ? value.toISOString() : null);
const STATUS: Record<string, string> = { OPEN: "Not started", IN_PROGRESS: "In progress", BLOCKED: "Blocked", COMPLETED: "Completed", CANCELLED: "Cancelled" };
const PRIORITY: Record<string, string> = { LOW: "Low", NORMAL: "Normal", HIGH: "High", URGENT: "Urgent" };

export const taskExporter: ModuleExporter = {
  kinds: ["register", "workload"],
  allowed: (user) => hasModule({ roles: user.roles, modules: user.modules as readonly ModuleCode[] }, "TASK"),
  heading: "ARS CMS task analytics export",
  build: async (viewer, raw, kind) => {
    const context = await taskBoardContext(viewer, raw);
    let columns: Column[];
    let rows: Cell[][];
    let total: number;
    let title: string;
    let periodBound = true;
    if (kind === "workload") {
      const page = await loadWorkloadMatrix(context, exportRowLimit(), 1);
      total = page.page.total;
      title = "Task workload by assignee";
      columns = [
        { key: "employee", label: "Employee", kind: "text" },
        { key: "department", label: "Department", kind: "text" },
        { key: "assigned", label: "Assigned (open now + completed in the period)", kind: "number" },
        { key: "completed", label: "Completed in the period", kind: "number" },
        { key: "open", label: "Open now", kind: "number" },
        { key: "overdue", label: "Overdue now", kind: "number" },
        { key: "due_today", label: "Due today", kind: "number" },
        { key: "blocked", label: "Blocked now", kind: "number" },
        { key: "rate", label: "Completion rate", kind: "percent" },
      ];
      rows = page.rows.map((row) => [row.name, row.department ?? "No department", row.assigned, row.completed, row.open, row.overdue, row.dueToday, row.blocked, row.completionRate]);
    } else {
      const view = context.query.view;
      periodBound = PERIOD_VIEWS.includes(view);
      const page = await loadRegister(context, view, exportRowLimit(), 1);
      total = page.page.total;
      title = `Task register: ${TASK_VIEW_LABEL[view]}`;
      columns = [
        { key: "number", label: "Task", kind: "text" },
        { key: "title", label: "Title", kind: "text" },
        { key: "project", label: "Project", kind: "text" },
        { key: "assignee", label: "Assignee", kind: "text" },
        { key: "department", label: "Assignee's department", kind: "text" },
        { key: "priority", label: "Priority", kind: "text" },
        { key: "status", label: "Status", kind: "text" },
        { key: "created", label: "Created", kind: "datetime" },
        { key: "due", label: "Due", kind: "datetime" },
        { key: "completed", label: "Completed", kind: "datetime" },
        { key: "ageing", label: "Ageing (days)", kind: "number" },
        { key: "overdue", label: "Overdue by (days)", kind: "number" },
      ];
      rows = page.rows.map((row) => [row.taskNo, row.title, row.project ? `${row.project}${row.projectCount > 1 ? ` (+${row.projectCount - 1})` : ""}` : "", row.assignee, row.department ?? "No department", PRIORITY[row.priority] ?? row.priority, STATUS[row.status] ?? row.status, iso(row.createdAt), iso(row.dueAt), iso(row.completedAt), daysOf(row.ageHours), daysOf(row.overdueHours)]);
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
      fileBase: `task-analytics-${kind}`,
      auditKey: `analytics:tasks:${kind}`,
      auditExtra: { view: kind === "register" ? context.query.view : undefined },
    };
  },
};
