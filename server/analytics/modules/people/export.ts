import "server-only";
import type { Cell, Column } from "@/server/reports/catalogue";
import type { ModuleExporter } from "@/server/analytics/core/export";
import { exportRowLimit } from "@/server/analytics/core/row-limit";
import { loadPeopleRows, peopleContext, registerOf } from "@/server/analytics/modules/people/data";
import { ackRate, avgDecisionHours, completionRate, onTimeRate, type GroupRow } from "@/server/analytics/modules/people/rules";
import { PEOPLE_GROUP_LABEL, type PeopleGroup } from "@/server/analytics/modules/people/spec";

// v1.105.0 (D-578, D-581; TD-075 for employees / departments): CSV or Excel of
// Employee Performance, Department Performance or the Employee Register (with
// its Group By), through the shared export gate (server/analytics/core/export.ts:
// Can export, 20 a minute, the scope re-resolved on the server, 5,000 rows,
// ANALYTICS_EXPORTED audit entry). The rows are the page's own loaders with the
// address on screen (search, sort, department). The old /api/analytics/export
// ?kind=employees|departments links redirect here.
const PEOPLE_COLUMNS: Column[] = [
  { key: "raised", label: "Requests raised", kind: "number" },
  { key: "raised_open", label: "Requests open now", kind: "number" },
  { key: "raised_overdue", label: "Requests with an overdue step now", kind: "number" },
  { key: "decisions", label: "Approval decisions", kind: "number" },
  { key: "avg_decision", label: "Average decision hours (calendar)", kind: "number" },
  { key: "waiting", label: "Approval steps waiting now", kind: "number" },
  { key: "approvals_overdue", label: "Approval steps overdue now", kind: "number" },
  { key: "tasks_assigned", label: "Tasks assigned (created in the period)", kind: "number" },
  { key: "tasks_completed", label: "Tasks completed", kind: "number" },
  { key: "tasks_completed_before", label: "Tasks completed (comparison period)", kind: "number" },
  { key: "tasks_open", label: "Tasks open now", kind: "number" },
  { key: "tasks_overdue", label: "Tasks overdue now", kind: "number" },
  { key: "on_time", label: "Tasks on time %", kind: "percent" },
  { key: "completion", label: "Task completion rate %", kind: "percent" },
  { key: "info", label: "Information published", kind: "number" },
  { key: "ack_rate", label: "Acknowledgement rate %", kind: "percent" },
  { key: "acks_pending", label: "Acknowledgements pending", kind: "number" },
  { key: "actions_open", label: "Meeting actions open now", kind: "number" },
  { key: "actions_overdue", label: "Meeting actions overdue now", kind: "number" },
  { key: "tickets_open", label: "Tickets assigned, open now", kind: "number" },
  { key: "tickets_overdue", label: "Tickets assigned, overdue now", kind: "number" },
];
const figureCells = (row: GroupRow): Cell[] => {
  const f = row.figures;
  return [f.raised, f.raisedOpen, f.raisedOverdue, f.decisions, avgDecisionHours(f), f.waiting, f.approvalsOverdue, f.tasksAssigned, f.tasksCompleted, f.tasksCompletedBefore, f.tasksOpen, f.tasksOverdue, onTimeRate(f), completionRate(f), f.infoPublished, ackRate(f), f.acksPending, f.actionsOpen, f.actionsOverdue, f.ticketsOpen, f.ticketsOverdue];
};

export const peopleExporter: ModuleExporter = {
  kinds: ["employees", "departments", "register"],
  allowed: () => true, // the rows are the people in the viewer's own scope (re-resolved on the server)
  heading: "ARS CMS people analytics export",
  build: async (viewer, raw, kind) => {
    const context = await peopleContext(viewer, raw);
    const rows = await loadPeopleRows(context);
    const group: PeopleGroup = kind === "departments" ? "department" : kind === "employees" ? "employee" : context.query.group;
    // Department figures follow the old Department board's rule: My department(s) and Whole organisation only.
    const shown = kind === "departments" && !context.departmentsAllowed ? [] : rows;
    const register = registerOf(shown, group, { ...context.query, page: 1, size: exportRowLimit() });
    const lead: Column[] =
      group === "employee"
        ? [
            { key: "person", label: "Person", kind: "text" },
            { key: "login", label: "User ID", kind: "text" },
            { key: "department", label: "Department (now)", kind: "text" },
            { key: "designation", label: "Designation", kind: "text" },
            { key: "manager", label: "Reporting manager", kind: "text" },
          ]
        : [
            { key: "group", label: PEOPLE_GROUP_LABEL[group], kind: "text" },
            { key: "people", label: "People (active)", kind: "number" },
          ];
    const loginOf = new Map(rows.map((row) => [row.id, row.loginId]));
    return {
      title: kind === "departments" ? "Department performance" : kind === "employees" ? "Employee performance" : `Employee register, grouped by ${PEOPLE_GROUP_LABEL[group].toLowerCase()}`,
      columns: [...lead, ...PEOPLE_COLUMNS],
      rows: register.rows.map((row) => [...(group === "employee" ? [row.active ? row.label : `${row.label} (inactive)`, loginOf.get(row.id ?? 0) ?? "", row.department ?? "No department", row.designation ?? "", row.manager ?? ""] : [row.label, row.people]), ...figureCells(row)]),
      truncated: register.page.total > exportRowLimit(),
      scopeLabel: context.scope.label,
      scopeKind: context.scope.kind,
      periodLabel: `${context.period.from} to ${context.period.to} (India time); "now" columns: today`,
      period: { from: context.period.from, to: context.period.to },
      fileBase: `people-analytics-${kind}`,
      auditKey: `analytics:people:${kind}`,
      auditExtra: { group },
    };
  },
};
