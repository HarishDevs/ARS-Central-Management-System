import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { loadHistory } from "@/lib/db/repositories/analytics-more.repository";
import { loadSla, loadTrend } from "@/lib/db/repositories/analytics.repository";
import { approvalCountsByDepartment, type ApprovalDepartmentCounts } from "@/lib/db/repositories/analytics-approvals.repository";
import { taskBacklogAt, taskCountsByDepartment, taskWorkload, type TaskDepartmentCounts, type WorkloadRow } from "@/lib/db/repositories/analytics-tasks.repository";
import { taskTrend } from "@/lib/db/repositories/analytics-center.repository";
import { infoTrend } from "@/lib/db/repositories/analytics-information.repository";
import { actionAgeingCounts, meetingFiguresBy } from "@/lib/db/repositories/analytics-meetings.repository";
import { peopleOfDepartments } from "@/lib/db/repositories/meeting-analytics.repository";
import { isManagementMember } from "@/lib/db/repositories/meetings.repository";
import { getHomeLayout } from "@/lib/db/repositories/home.repository";
import { hasModule, parseModuleSet, type ModuleCode } from "@/server/modules/modules";
import { departmentAlerts, type Alert } from "@/server/analytics/center";
import { teamIdsOf, type Viewer } from "@/server/analytics/scope";
import { indiaToday } from "@/server/analytics/periods";
import { analyticsContext, istEnd, istStart, type AnalyticsContext } from "@/server/analytics/core/context";
import { pageInfo, type PageInfo } from "@/server/analytics/core/paging";
import { MODULE_SINCE } from "@/server/analytics/dictionary";
import { collectOverdue } from "@/server/reports/overdue/collect";
import type { OverdueItem } from "@/server/reports/overdue/model";
import { approvalContext, loadOverview as loadApprovalOverview, type ApprovalContext, type ApprovalOverview } from "@/server/analytics/modules/approvals/data";
import { loadOverview as loadTaskOverview, taskBoardContext, type TaskBoardContext, type TaskOverview } from "@/server/analytics/modules/tasks/data";
import { infoBoardContext, loadOverview as loadInfoOverview, type InfoBoardContext, type InfoOverview } from "@/server/analytics/modules/information/data";
import { loadOverview as loadMeetingOverview, meetingBoardContext, type MeetingBoardContext, type MeetingOverview } from "@/server/analytics/modules/meetings/data";
import { loadOverview as loadTicketOverview, ticketBoardContext, type OverviewData as TicketOverview, type TicketBoardContext } from "@/server/analytics/modules/tickets/data";
import { attentionRow, countAttention, filterAttention, sortAttention, withoutDelegateCopies, type AttentionRow } from "@/server/analytics/modules/executive/rules";
import { canSaveExecutiveLayout, departmentsShown, EXECUTIVE_QUERY_SPEC, executiveLayoutOf, monthHasHistory, monthsEnding, type AttentionModule, type ExecutiveQuery, type ExecutiveWidget } from "@/server/analytics/modules/executive/spec";

// v1.104.0 (D-569..D-574; owner's Analytics brief §7 "01 Executive
// Intelligence", Stage 1 audit §8 "v1.104.0"): what the Executive module loads,
// page by page. Executive works out NO figure of its own: every number is the
// module's own loader (Approval, Task, Information, Meeting and Ticket
// Analytics) called with the same scope, period and comparison, so an
// Executive figure always equals the module figure and opens the module's
// register with the same filters (tests/integration/v1104-executive.int.test.ts
// proves it). Modules stay apart (no blended total, audit Q4). The department
// figures are the module registers' own view conditions counted by department;
// Management Attention is the v1.100 overdue collector with a scope wrapper.
type Query = Record<string, string | undefined>;

export interface ExecutiveAccess {
  approval: boolean;
  task: boolean;
  project: boolean;
  information: boolean;
  meeting: boolean;
  ticket: boolean;
}

export interface ExecutiveContext extends AnalyticsContext<ExecutiveQuery> {
  viewer: Viewer;
  access: ExecutiveAccess;
  // The module-wide address every module page and register gets (scope, period, comparison).
  global: Query;
  management: boolean; // in the Management group
}

async function modulesOf(userId: number): Promise<ModuleCode[]> {
  const [rows] = await getDbPool().query<(RowDataPacket & { module_access: string | null })[]>("SELECT module_access FROM users WHERE id = ?", [userId]);
  return parseModuleSet(rows[0]?.module_access ?? null);
}

// The modules the viewer has (the Super Admin has every one). "My tasks"
// (D-262) is about the person's tasks only: the other modules aren't shown.
export async function executiveAccess(viewer: Viewer, scopeKind: string): Promise<ExecutiveAccess> {
  const person = { roles: viewer.roles, modules: await modulesOf(viewer.id) };
  const on = (code: ModuleCode) => hasModule(person, code);
  if (scopeKind === "TASKS") return { approval: false, task: on("TASK"), project: on("TASK") && on("PROJECT"), information: false, meeting: false, ticket: false };
  return { approval: on("APPROVAL"), task: on("TASK"), project: on("TASK") && on("PROJECT"), information: on("INFORMATION"), meeting: on("MEETING"), ticket: on("TICKET") };
}

export async function executiveContext(viewer: Viewer, raw: Query, now = new Date()): Promise<ExecutiveContext> {
  const base = await analyticsContext<ExecutiveQuery>(viewer, raw, EXECUTIVE_QUERY_SPEC, now);
  const [access, management] = await Promise.all([executiveAccess(viewer, base.scope.kind), isManagementMember(viewer.id).catch(() => false)]);
  const global: Query = {
    scope: base.scope.kind,
    period: base.period.key,
    from: base.period.key === "custom" ? base.period.from : undefined,
    to: base.period.key === "custom" ? base.period.to : undefined,
    compare: base.compare === "LAST_YEAR" ? "LAST_YEAR" : undefined,
  };
  return { ...base, viewer, access, global, management };
}

// ---- The module contexts (the same scope, period and comparison) ----------------------------
export interface ModuleContexts {
  approvals: ApprovalContext | null;
  tasks: TaskBoardContext | null;
  information: InfoBoardContext | null;
  meetings: MeetingBoardContext | null;
  tickets: TicketBoardContext | null;
}
export async function moduleContexts(context: ExecutiveContext, raw: Query = context.global): Promise<ModuleContexts> {
  const { viewer, access, now } = context;
  const [approvals, tasks, information, meetings, tickets] = await Promise.all([
    access.approval ? approvalContext(viewer, raw, now) : null,
    access.task ? taskBoardContext(viewer, raw, now) : null,
    access.information ? infoBoardContext(viewer, raw, now) : null,
    access.meeting ? meetingBoardContext(viewer, raw, now) : null,
    access.ticket ? ticketBoardContext(viewer, raw, now) : null,
  ]);
  return { approvals, tasks, information, meetings, tickets };
}

// ---- Executive Overview ---------------------------------------------------------------------
export interface ExecutiveOverview {
  approvals: { overview: ApprovalOverview; breached: number } | null;
  tasks: TaskOverview | null;
  information: InfoOverview | null;
  meetings: { overview: MeetingOverview; actionsOpen: number; actionsOverdue: number } | null;
  tickets: TicketOverview | null;
  departments: DepartmentRow[] | null;
  alerts: Alert[];
  monthly: MonthlySeries;
}

export async function loadExecutiveOverview(context: ExecutiveContext, today: string = indiaToday(context.now)): Promise<ExecutiveOverview> {
  const contexts = await moduleContexts(context);
  const [approvals, tasks, information, meetings, tickets, departments, monthly] = await Promise.all([
    contexts.approvals ? Promise.all([loadApprovalOverview(contexts.approvals), loadSla(contexts.approvals.scope, contexts.approvals.viewer, contexts.approvals.filter)]).then(([overview, sla]) => ({ overview, breached: sla.BREACHED })) : null,
    contexts.tasks ? loadTaskOverview(contexts.tasks) : null,
    contexts.information ? loadInfoOverview(contexts.information) : null,
    contexts.meetings
      ? Promise.all([loadMeetingOverview(contexts.meetings), actionAgeingCounts(contexts.meetings.meetingScope, contexts.meetings.filter)]).then(([overview, ageing]) => ({
          overview,
          actionsOpen: ageing.not_due + ageing.overdue_7 + ageing.overdue_30 + ageing.overdue_over30,
          actionsOverdue: ageing.overdue_7 + ageing.overdue_30 + ageing.overdue_over30,
        }))
      : null,
    contexts.tickets ? loadTicketOverview(contexts.tickets) : null,
    loadDepartmentRows(context, contexts),
    loadMonthly(context, today, false),
  ]);
  // Departments requiring attention: the Analytics Center's rule (open work at
  // least twice the department median, and 10 or more), on the rows shown.
  const alerts = departments ? departmentAlerts(departments.map((row) => ({ name: row.name, open: (row.requests?.open ?? 0) + (row.tasks?.open ?? 0) }))) : [];
  return { approvals, tasks, information, meetings, tickets, departments, alerts, monthly };
}

// ---- Departments (Overview table, Department Comparison, Trends widget) ------------------------
export interface DepartmentRow {
  id: number; // 0 = no department
  name: string;
  requests: ApprovalDepartmentCounts | null;
  requestsBefore: ApprovalDepartmentCounts | null;
  tasks: TaskDepartmentCounts | null;
  tasksBefore: TaskDepartmentCounts | null;
}

export async function loadDepartmentRows(context: ExecutiveContext, given?: ModuleContexts): Promise<DepartmentRow[] | null> {
  if (!departmentsShown(context.scope.kind)) return null;
  const contexts = given ?? (await moduleContexts(context));
  const a = contexts.approvals;
  const t = contexts.tasks;
  const [requests, requestsBefore, tasks, tasksBefore] = await Promise.all([
    a ? approvalCountsByDepartment(a.scope, a.viewer, a.filter) : null,
    a ? approvalCountsByDepartment(a.scope, a.viewer, { ...a.filter, period: a.previous }) : null,
    t ? taskCountsByDepartment(t.scope, t.viewer, t.from, t.to, t.filter) : null,
    t ? taskCountsByDepartment(t.scope, t.viewer, istStart(t.previous.from), istEnd(t.previous.to), t.filter) : null,
  ]);
  // The departments shown: every active one (Whole organisation) or the HOD's own,
  // plus any other department that has records in the scope (e.g. made inactive).
  const ids = new Set<number>();
  for (const map of [requests, requestsBefore, tasks, tasksBefore]) for (const id of map?.keys() ?? []) ids.add(id);
  const db = getDbPool();
  const scoped = context.scope.kind === "DEPARTMENT" ? (context.scope.departmentIds ?? []) : null;
  const [listed] = await db.query<(RowDataPacket & { id: number; name: string })[]>(scoped ? "SELECT id, name FROM departments WHERE id IN (?)" : "SELECT id, name FROM departments WHERE active = TRUE", scoped ? [scoped.length ? scoped : [0]] : []);
  const names = new Map(listed.map((row) => [Number(row.id), String(row.name)]));
  for (const id of names.keys()) ids.add(id);
  const missing = [...ids].filter((id) => id > 0 && !names.has(id));
  if (missing.length) {
    const [extra] = await db.query<(RowDataPacket & { id: number; name: string })[]>("SELECT id, name FROM departments WHERE id IN (?)", [missing]);
    for (const row of extra) names.set(Number(row.id), String(row.name));
  }
  return [...ids]
    .map((id) => ({ id, name: id === 0 ? "No department" : (names.get(id) ?? `Department ${id}`), requests: requests ? (requests.get(id) ?? emptyRequests()) : null, requestsBefore: requestsBefore ? (requestsBefore.get(id) ?? emptyRequests()) : null, tasks: tasks ? (tasks.get(id) ?? emptyTasks()) : null, tasksBefore: tasksBefore ? (tasksBefore.get(id) ?? emptyTasks()) : null }))
    .filter((row) => row.id !== 0 || hasAny(row))
    .sort((left, right) => (left.id === 0 ? 1 : right.id === 0 ? -1 : left.name.localeCompare(right.name)));
}
const emptyRequests = (): ApprovalDepartmentCounts => ({ raised: 0, withdrawn: 0, cohortDecided: 0, decided: 0, open: 0, overdue: 0, completionRate: null });
const emptyTasks = (): TaskDepartmentCounts => ({ created: 0, cohortDone: 0, cohortCancelled: 0, completed: 0, open: 0, overdue: 0, completionRate: null, onTime: 0, late: 0 });
const hasAny = (row: DepartmentRow) => [row.requests, row.requestsBefore].some((item) => item && (item.raised || item.open || item.decided)) || [row.tasks, row.tasksBefore].some((item) => item && (item.created || item.open || item.completed));

// One department's people (Department Comparison, "expand"): Task Analytics'
// own workload matrix with its department filter, the ten with the most open tasks.
export async function loadDepartmentPeople(context: ExecutiveContext, departmentId: number): Promise<WorkloadRow[]> {
  if (!departmentsShown(context.scope.kind) || !context.access.task) return [];
  if (context.scope.kind === "DEPARTMENT" && departmentId !== 0 && !(context.scope.departmentIds ?? []).includes(departmentId)) return [];
  const t = await taskBoardContext(context.viewer, context.global, context.now);
  const page = await taskWorkload(t.scope, t.viewer, { from: t.from, to: t.to, filter: { ...t.filter, departmentId }, q: "", sort: "open", dir: "desc", offset: 0, limit: 25 });
  return page.rows;
}

// ---- Management Attention (the v1.100 overdue collector, scoped) -------------------------------
const MODULE_NEEDS: Record<AttentionModule, keyof ExecutiveAccess> = { APPROVALS: "approval", TASKS: "task", PROJECTS: "project", TICKETS: "ticket", MEETINGS: "meeting" };

// Whose overdue work the viewer sees: the record's owner (approver, assignee,
// Coordinator / Meeting Owner, point owner) must be in their scope.
// Whole organisation: everyone. My department(s): the people of the departments
// they head. My team: the whole reporting line below them (D-538). Otherwise:
// their own.
export async function attentionOwners(context: ExecutiveContext): Promise<number[] | null> {
  const { scope, viewer } = context;
  switch (scope.kind) {
    case "ORGANISATION":
      return null;
    case "DEPARTMENT":
      return peopleOfDepartments(scope.departmentIds ?? []);
    case "TEAM":
      return teamIdsOf(scope, viewer);
    default:
      return [viewer.id];
  }
}

export interface AttentionData {
  rows: AttentionRow[]; // this page
  page: PageInfo;
  all: ReturnType<typeof countAttention>; // every record in scope (the cards)
  shown: number; // records after the module / delay / search filters
}

export async function attentionRows(context: ExecutiveContext): Promise<AttentionRow[]> {
  const owners = await attentionOwners(context);
  const collected = owners && owners.length === 0 ? [] : await collectOverdue(context.now, owners, undefined, { sentBack: false });
  // v1.113.0 (D-662, TD-126): the overdue report's Sent Back for Changes items stay out of Management Attention (its five modules unchanged).
  const allowed = withoutDelegateCopies(collected.filter((item): item is OverdueItem & { module: AttentionModule } => item.module !== "SENT_BACK" && context.access[MODULE_NEEDS[item.module as AttentionModule]]));
  const visible = await withoutHiddenMeetings(context, allowed);
  const ids = [...new Set(visible.flatMap((item) => item.ownerIds))];
  const people = new Map<number, { name: string; department: string | null }>();
  if (ids.length) {
    const [rows] = await getDbPool().query<(RowDataPacket & { id: number; name: string; department: string | null })[]>("SELECT u.id, u.name, d.name AS department FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id IN (?)", [ids]);
    for (const row of rows) people.set(Number(row.id), { name: String(row.name), department: row.department ? String(row.department) : null });
  }
  return visible.map((item) => attentionRow(item, context.now, people));
}

// Management-only meetings stay hidden from people who aren't on them (the
// meeting rule, meetingScopeSql), unless the viewer is IT or the Management group.
async function withoutHiddenMeetings(context: ExecutiveContext, items: OverdueItem[]): Promise<OverdueItem[]> {
  const admin = context.viewer.roles.includes("IT_ADMIN") || context.viewer.roles.includes("SUPER_ADMIN");
  if (admin || context.management) return items;
  const meetingIds = [...new Set(items.map((item) => item.meetingId).filter((id): id is number => typeof id === "number"))];
  if (!meetingIds.length) return items;
  const me = context.viewer.id;
  const [hidden] = await getDbPool().query<(RowDataPacket & { id: number })[]>(
    `SELECT m.id FROM meetings m WHERE m.id IN (?) AND m.confidentiality <> 'GENERAL'
       AND NOT (m.owner_id = ? OR m.coordinator_id = ? OR m.created_by = ? OR EXISTS (SELECT 1 FROM meeting_participants cp WHERE cp.meeting_id = m.id AND cp.user_id = ?))`,
    [meetingIds, me, me, me, me],
  );
  const drop = new Set(hidden.map((row) => Number(row.id)));
  return items.filter((item) => item.meetingId === undefined || !drop.has(item.meetingId));
}

export async function loadAttention(context: ExecutiveContext, size: number = context.query.size, page: number = context.query.page): Promise<AttentionData> {
  const rows = await attentionRows(context);
  const { query } = context;
  const filtered = sortAttention(filterAttention(rows, { module: query.module, delay: query.delay, q: query.q }), query.sort, query.dir);
  const info = pageInfo(filtered.length, page, size);
  return { rows: filtered.slice(info.offset, info.offset + size), page: info, all: countAttention(rows), shown: filtered.length };
}

// ---- Executive Trends -----------------------------------------------------------------------------
export interface MonthPoint {
  month: string; // YYYY-MM
  value: number | null; // null: before the module's first record (not enough history)
}
export interface ModuleSeries {
  key: "approvals" | "tasks" | "information" | "meetings" | "tickets";
  label: string;
  created: MonthPoint[]; // raised / created / published / scheduled
  completed: MonthPoint[] | null; // decided / completed / held; null when the module has no completion
}
export interface ExecutiveTrends {
  months: string[];
  window: { from: string; to: string };
  series: ModuleSeries[];
  backlog: { requests: MonthPoint[] | null; tasks: MonthPoint[] | null };
  departments: DepartmentRow[] | null;
  layout: ExecutiveWidget[];
  layoutVersion: number;
  canSave: boolean;
}

// The twelve India months ending with the period's last month (or this month,
// when the period runs into the future): a custom period the module loaders
// read exactly as they read their own address.
export function trendWindow(periodTo: string, today: string): { from: string; to: string; months: string[] } {
  const end = periodTo > today ? today : periodTo;
  const months = monthsEnding(end);
  const [year, month] = (months[months.length - 1] ?? end.slice(0, 7)).split("-").map(Number) as [number, number];
  const lastDay = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  return { from: `${months[0]}-01`, to: lastDay > today ? today : lastDay, months };
}

const pointsOf = (months: string[], values: Map<string, number>, since: string): MonthPoint[] => months.map((month) => ({ month, value: monthHasHistory(month, since) ? (values.get(month) ?? 0) : null }));

export interface MonthlySeries {
  months: string[];
  window: { from: string; to: string };
  series: ModuleSeries[];
  backlog: { requests: MonthPoint[] | null; tasks: MonthPoint[] | null };
}

// Twelve months per module, each from the module's own trend loader with the
// twelve months as its period (Overview's monthly chart and Executive Trends).
// The backlog (Trends only) adds the request history and the task month ends.
export async function loadMonthly(context: ExecutiveContext, today: string, withBacklog = true): Promise<MonthlySeries> {
  const window = trendWindow(context.period.to, today);
  const raw: Query = { scope: context.scope.kind, period: "custom", from: window.from, to: window.to };
  const contexts = await moduleContexts(context, raw);
  const months = window.months;
  const monthEnds = months.map((month) => {
    const [year, m] = month.split("-").map(Number) as [number, number];
    const end = istStart(new Date(Date.UTC(year, m, 1)).toISOString().slice(0, 10));
    return end.getTime() > context.now.getTime() ? context.now : end;
  });
  const a = contexts.approvals;
  const t = contexts.tasks;
  const i = contexts.information;
  const m = contexts.meetings;
  const k = contexts.tickets;
  const [approvalTrend, approvalHistory, taskSeries, taskBacklog, infoSeries, meetingMonths, ticketOverview] = await Promise.all([
    a ? loadTrend(a.scope, a.viewer, a.filter) : null,
    a && withBacklog ? loadHistory(a.scope, a.viewer, a.filter) : null,
    t ? taskTrend(t.scope, t.viewer, t.period, undefined) : null,
    t && withBacklog ? taskBacklogAt(t.scope, t.viewer, monthEnds, t.filter) : null,
    i ? infoTrend(i.scope, i.viewer, i.period, i.from, i.to, i.filter) : null,
    m ? meetingFiguresBy(m.meetingScope, m.filter, m.from, m.to, "month") : null,
    k ? loadTicketOverview(k) : null,
  ]);
  const series: ModuleSeries[] = [];
  const map = (rows: readonly { key: string; value: number }[]) => new Map(rows.map((row) => [row.key, row.value]));
  if (approvalTrend) {
    series.push({
      key: "approvals",
      label: "Requests",
      created: pointsOf(months, map(approvalTrend.points.map((point) => ({ key: point.key, value: point.raised }))), MODULE_SINCE.approvals),
      completed: pointsOf(months, map(approvalTrend.points.map((point) => ({ key: point.key, value: point.approved + point.rejected }))), MODULE_SINCE.approvals),
    });
  }
  if (taskSeries) {
    series.push({
      key: "tasks",
      label: "Tasks",
      created: pointsOf(months, map(taskSeries.labels.map((key, index) => ({ key, value: taskSeries.created[index] ?? 0 }))), MODULE_SINCE.tasks),
      completed: pointsOf(months, map(taskSeries.labels.map((key, index) => ({ key, value: taskSeries.completed[index] ?? 0 }))), MODULE_SINCE.tasks),
    });
  }
  if (infoSeries) series.push({ key: "information", label: "Information", created: pointsOf(months, map(infoSeries.points.map((point) => ({ key: point.key, value: point.published }))), MODULE_SINCE.information), completed: null });
  if (meetingMonths) {
    series.push({
      key: "meetings",
      label: "Meetings",
      created: pointsOf(months, map(meetingMonths.map((row) => ({ key: row.key, value: row.figures.scheduled }))), MODULE_SINCE.meetings),
      completed: pointsOf(months, map(meetingMonths.map((row) => ({ key: row.key, value: row.figures.held }))), MODULE_SINCE.meetings),
    });
  }
  if (ticketOverview) {
    series.push({
      key: "tickets",
      label: "Tickets",
      created: pointsOf(months, map(ticketOverview.months.map((row) => ({ key: row.month, value: row.raised }))), MODULE_SINCE.tickets),
      completed: pointsOf(months, map(ticketOverview.months.map((row) => ({ key: row.month, value: row.completed }))), MODULE_SINCE.tickets),
    });
  }
  return {
    months,
    window: { from: window.from, to: window.to },
    series,
    backlog: {
      requests: approvalHistory ? pointsOf(months, map(approvalHistory.points.map((point) => ({ key: point.key, value: point.backlog }))), MODULE_SINCE.approvals) : null,
      tasks: taskBacklog ? pointsOf(months, new Map(months.map((month, index) => [month, taskBacklog[index] ?? 0])), MODULE_SINCE.tasks) : null,
    },
  };
}

export async function loadExecutiveTrends(context: ExecutiveContext, today: string): Promise<ExecutiveTrends> {
  const [monthly, departments, stored] = await Promise.all([loadMonthly(context, today), loadDepartmentRows(context), getHomeLayout(context.viewer.id, "executive")]);
  const scopes = context.scopes.map((item) => item.kind);
  const teamHasReports = context.scopes.find((item) => item.kind === "TEAM")?.hasReports;
  return {
    ...monthly,
    departments,
    layout: executiveLayoutOf(stored?.widgets ?? null),
    layoutVersion: stored?.version ?? 0,
    canSave: canSaveExecutiveLayout({ scopes, teamHasReports, management: context.management }),
  };
}
