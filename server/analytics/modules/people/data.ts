import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import type { AnalyticsFilter } from "@/lib/db/repositories/analytics.repository";
import { peopleScopeSql } from "@/lib/db/repositories/analytics-center.repository";
import { approvalCountsBy, loadApproverPerformance } from "@/lib/db/repositories/analytics-approvals.repository";
import { taskCountsBy, type TaskFilter } from "@/lib/db/repositories/analytics-tasks.repository";
import { ackByEmployee, infoPublishedBySender, type InfoFilter } from "@/lib/db/repositories/analytics-information.repository";
import { ownerRegister, type MeetingFilter } from "@/lib/db/repositories/analytics-meetings.repository";
import { openTicketsInScope } from "@/lib/db/repositories/ticket-analytics.repository";
import { assigneeLoad } from "@/server/tickets/analytics-board";
import { ticketScopeFor } from "@/server/tickets/analytics-scope";
import { meetingScopeFor } from "@/server/analytics/modules/meetings/scope";
import { executiveAccess, type ExecutiveAccess } from "@/server/analytics/modules/executive/data";
import type { Viewer } from "@/server/analytics/scope";
import { analyticsContext, istEnd, istStart, type AnalyticsContext } from "@/server/analytics/core/context";
import type { PageInfo } from "@/server/analytics/core/paging";
import { agingBuckets } from "@/server/analytics/center";
import { getSettingValue } from "@/server/settings/values";
import {
  activeInPeriod,
  bandOf,
  completionRate,
  concentration,
  emptyFigures,
  groupPeople,
  hasAnyFigure,
  hasOpenWork,
  pageOf,
  rankValue,
  searchGroups,
  sortGroups,
  WORKLOAD_BANDS,
  type GroupRow,
  type PersonFigures,
  type PersonRow,
} from "@/server/analytics/modules/people/rules";
import { departmentsShown, LEGACY_PEOPLE_SORT, PEOPLE_QUERY_SPEC, PEOPLE_SORTS, type PeopleGroup, type PeopleQuery, type WorkloadRank } from "@/server/analytics/modules/people/spec";

// v1.105.0 (D-578..D-581; owner's Analytics brief §7 "07 People & Departments",
// Stage 1 audit §3 07): what People & Departments loads. People works out NO
// figure of its own. For the people in the viewer's scope (My team = the whole
// reporting line, D-538; My department(s) = their people; Whole organisation =
// everyone), each column is the module's own count for that person, from the
// module's own grouped query on the module's own register conditions:
//  - requests raised / open / overdue: the Request Register by raiser (approvalCountsBy);
//  - approval decisions / steps waiting / overdue / average decision time: Approver
//    Performance (loadApproverPerformance) in the same scope;
//  - tasks assigned (created) / completed / open / overdue / on time: the Task
//    Register by assignee (taskCountsBy; the Super Admin bin never counts);
//  - information published: the Information Register by sender (infoPublishedBySender);
//    acknowledgements: Acknowledgement Performance by recipient (ackByEmployee);
//  - meeting actions open / overdue: Meeting Analytics' action owners (ownerRegister);
//  - tickets open / overdue assigned: Ticket Analytics' assignees (assigneeLoad).
// A module the viewer doesn't have is left out (no zeros pretending). A
// department, HOD or reporting-manager figure is the sum of its people's
// (current department, Q3 / D-578: no history of moves is stored). Nothing is
// combined across modules. tests/integration/v1105-people-sla.int.test.ts
// proves each figure equals the module's own.
type Query = Record<string, string | undefined>;
type Row = RowDataPacket & Record<string, unknown>;
const num = (value: unknown) => Number(value ?? 0);
const str = (value: unknown) => (value === null || value === undefined ? null : String(value));
const ALL_ROWS = 100_000;

export interface PeopleContext extends AnalyticsContext<PeopleQuery> {
  viewer: Viewer;
  access: ExecutiveAccess;
  global: Query; // scope, period, comparison, department: every link keeps them
  departmentsAllowed: boolean; // Department Performance (My department(s) / Whole organisation)
}

export async function peopleContext(viewer: Viewer, raw: Query, now = new Date()): Promise<PeopleContext> {
  // An old Employee-board sort value (?sort=pending …) still sorts the same column.
  const legacy = raw.sort && !(PEOPLE_SORTS as readonly string[]).includes(raw.sort) ? LEGACY_PEOPLE_SORT[raw.sort] : undefined;
  const address = legacy ? { ...raw, sort: legacy.sort, dir: raw.dir ?? legacy.dir } : raw;
  const base = await analyticsContext<PeopleQuery>(viewer, address, PEOPLE_QUERY_SPEC, now);
  const access = await executiveAccess(viewer, base.scope.kind);
  const global: Query = {
    scope: base.scope.kind,
    period: base.period.key,
    from: base.period.key === "custom" ? base.period.from : undefined,
    to: base.period.key === "custom" ? base.period.to : undefined,
    compare: base.compare === "LAST_YEAR" ? "LAST_YEAR" : undefined,
    dept: base.query.departmentId === null ? undefined : String(base.query.departmentId),
  };
  return { ...base, viewer, access, global, departmentsAllowed: departmentsShown(base.scope.kind) };
}

// ---- The people in scope, with each module's figures ----------------------------------------
async function peopleInScope(context: PeopleContext): Promise<Row[]> {
  const s = peopleScopeSql(context.scope, context.viewer, "u");
  const dept = context.query.departmentId;
  const narrow = dept === null ? { sql: "", params: [] as unknown[] } : dept === 0 ? { sql: " AND u.department_id IS NULL", params: [] } : { sql: " AND u.department_id = ?", params: [dept] };
  const [rows] = await getDbPool().query<Row[]>(
    `SELECT u.id, u.name, u.login_id, u.active, u.is_break_glass, COALESCE(u.department_id, 0) AS department_id, d.name AS department, dg.name AS designation,
            u.reporting_manager_id AS manager_id, m.name AS manager, d.hod_user_id AS hod_id, h.name AS hod
     FROM users u LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN designations dg ON dg.id = u.designation_id
       LEFT JOIN users m ON m.id = u.reporting_manager_id LEFT JOIN users h ON h.id = d.hod_user_id
     WHERE (${s.sql})${narrow.sql}`,
    [...s.params, ...narrow.params],
  );
  return rows;
}

const NO_TASK_FILTER: TaskFilter = { priority: null, typeId: null, departmentId: null, assigneeId: null };
const NO_INFO_FILTER: InfoFilter = { typeId: null, senderId: null, departmentId: null, ackRequired: null };
const NO_MEETING_FILTER: MeetingFilter = { typeId: null, departmentId: null, coordinatorId: null };

export async function loadPeopleRows(context: PeopleContext): Promise<PersonRow[]> {
  const { scope, viewer, period, previous, access, now } = context;
  const from = istStart(period.from);
  const to = istEnd(period.to);
  const filter: AnalyticsFilter = { period, workflowId: null, departmentId: null };
  const before: AnalyticsFilter = { ...filter, period: previous };
  const buckets = agingBuckets(await getSettingValue("analytics.aging_days").catch(() => null));
  const [people, raised, raisedBefore, approvers, tasks, tasksBefore, published, acks, owners, tickets] = await Promise.all([
    peopleInScope(context),
    access.approval ? approvalCountsBy(scope, viewer, filter, "raiser") : null,
    access.approval ? approvalCountsBy(scope, viewer, before, "raiser") : null,
    access.approval ? loadApproverPerformance(scope, viewer, filter) : null,
    access.task ? taskCountsBy(scope, viewer, from, to, NO_TASK_FILTER, "assignee") : null,
    access.task ? taskCountsBy(scope, viewer, istStart(previous.from), istEnd(previous.to), NO_TASK_FILTER, "assignee") : null,
    access.information ? infoPublishedBySender(scope, viewer, from, to, NO_INFO_FILTER) : null,
    access.information
      ? ackByEmployee(scope, viewer, { from, to, filter: NO_INFO_FILTER, recipient: { basis: "received", infoId: null, recipientDepartmentId: null, recipientId: null, age: null, buckets }, q: "", sort: null, dir: "asc", offset: 0, limit: ALL_ROWS })
      : null,
    access.meeting ? meetingScopeFor(scope, viewer, false).then((meetingScope) => ownerRegister(meetingScope, { filter: NO_MEETING_FILTER, q: "", sort: null, dir: "asc", offset: 0, limit: ALL_ROWS })) : null,
    access.ticket ? ticketScopeFor(scope, viewer).then((ticketScope) => openTicketsInScope(ticketScope)).then((open) => assigneeLoad(open, now)) : null,
  ]);
  const approverOf = new Map((approvers?.rows ?? []).map((row) => [row.id, row]));
  const ackOf = new Map((acks?.rows ?? []).map((row) => [row.id ?? 0, row]));
  const ownerOf = new Map((owners?.rows ?? []).map((row) => [row.id, row]));
  const ticketOf = new Map((tickets ?? []).filter((row) => row.id !== null).map((row) => [row.id!, row]));
  const out: PersonRow[] = [];
  for (const person of people) {
    const id = num(person.id);
    const f: PersonFigures = emptyFigures();
    const r = raised?.get(id);
    if (r) Object.assign(f, { raised: r.raised, raisedOpen: r.open, raisedOverdue: r.overdue });
    f.raisedBefore = raisedBefore?.get(id)?.raised ?? 0;
    const a = approverOf.get(id);
    if (a) Object.assign(f, { decisions: a.decisions, decisionMinutes: a.avgHours === null ? 0 : a.avgHours * 60 * a.decisions, waiting: a.pending, approvalsOverdue: a.overdue });
    const t = tasks?.get(id);
    if (t) Object.assign(f, { tasksAssigned: t.created, cohortDone: t.cohortDone, cohortCancelled: t.cohortCancelled, tasksCompleted: t.completed, tasksOpen: t.open, tasksOverdue: t.overdue, tasksOnTime: t.onTime, tasksLate: t.late });
    f.tasksCompletedBefore = tasksBefore?.get(id)?.completed ?? 0;
    f.infoPublished = published?.get(id) ?? 0;
    const k = ackOf.get(id);
    if (k) Object.assign(f, { ackEligible: k.eligible, acked: k.acknowledged, acksPending: k.pending });
    const o = ownerOf.get(id);
    if (o) Object.assign(f, { actionsOpen: o.open, actionsOverdue: o.overdue });
    const ticket = ticketOf.get(id);
    if (ticket) Object.assign(f, { ticketsOpen: ticket.open, ticketsOverdue: ticket.overdue });
    const active = Boolean(Number(person.active)) && !Number(person.is_break_glass);
    // Active people always; an inactive person (or the break-glass account) only with figures, so every total adds up.
    if (!active && !hasAnyFigure(f)) continue;
    out.push({
      id,
      name: String(person.name),
      loginId: String(person.login_id),
      active,
      departmentId: num(person.department_id),
      department: str(person.department),
      designation: str(person.designation),
      managerId: person.manager_id === null ? null : num(person.manager_id),
      manager: str(person.manager),
      hodId: person.hod_id === null ? null : num(person.hod_id),
      hod: str(person.hod),
      figures: f,
    });
  }
  return out;
}

// ---- Workforce Overview -----------------------------------------------------------------------
export interface WorkforceOverview {
  totals: PersonFigures; // every person's figures added up, module by module
  headcount: number; // active accounts in the scope
  activeInPeriod: number;
  withOpenWork: number;
  avgOpenTasks: number | null; // open tasks ÷ headcount
  departments: GroupRow[]; // by current department
  bands: { key: string; label: string; people: number }[];
  topOnTime: GroupRow[]; // ranked by on-time rate, ≥ MIN_RANK_VOLUME tasks with a due date
  people: number;
}
export async function loadWorkforce(context: PeopleContext, rows?: PersonRow[]): Promise<WorkforceOverview> {
  const people = rows ?? (await loadPeopleRows(context));
  const totals = emptyFigures();
  for (const row of people) for (const key of Object.keys(totals) as (keyof PersonFigures)[]) totals[key] += row.figures[key];
  const active = people.filter((row) => row.active);
  const headcount = active.length;
  const bands = WORKLOAD_BANDS.map((band) => ({ key: band.key, label: band.label, people: active.filter((row) => bandOf(row.figures.tasksOpen) === band.key).length }));
  const employees = groupPeople(people, "employee");
  const topOnTime = sortGroups(
    employees.filter((row) => row.figures.tasksOnTime + row.figures.tasksLate >= 5),
    "on_time",
    "desc",
  ).slice(0, 10);
  return {
    totals,
    headcount,
    activeInPeriod: people.filter((row) => activeInPeriod(row.figures)).length,
    withOpenWork: people.filter((row) => hasOpenWork(row.figures)).length,
    avgOpenTasks: headcount ? Math.round((totals.tasksOpen / headcount) * 10) / 10 : null,
    departments: groupPeople(people, "department"),
    bands,
    topOnTime,
    people: people.length,
  };
}

// ---- Registers (Employee Performance, Employee Register) -----------------------------------------
export interface PeopleRegister {
  rows: GroupRow[];
  page: PageInfo;
  all: GroupRow[]; // every row after search (totals)
}
export function registerOf(rows: readonly PersonRow[], group: PeopleGroup, query: Pick<PeopleQuery, "q" | "sort" | "dir" | "page" | "size">): PeopleRegister {
  const grouped = searchGroups(groupPeople(rows, group), query.q);
  const sorted = sortGroups(grouped, query.sort, query.sort ? query.dir : "asc");
  const { rows: pageRows, page } = pageOf(sorted, query.page, query.size);
  return { rows: pageRows, page, all: sorted };
}
export async function loadPeopleRegister(context: PeopleContext, group: PeopleGroup = context.query.group, size = context.query.size, page = context.query.page): Promise<PeopleRegister> {
  return registerOf(await loadPeopleRows(context), group, { ...context.query, size, page });
}

// ---- Department Performance ----------------------------------------------------------------------
export async function loadDepartments(context: PeopleContext, rows?: PersonRow[]): Promise<GroupRow[] | null> {
  if (!context.departmentsAllowed) return null;
  return groupPeople(rows ?? (await loadPeopleRows(context)), "department");
}

// ---- Workload Distribution -----------------------------------------------------------------------
export interface WorkloadDistribution {
  departments: GroupRow[];
  ranking: GroupRow[]; // the 15 with the most of the chosen count
  rank: WorkloadRank;
  concentration: ReturnType<typeof concentration>;
  overdue: { label: string; value: number; module: string }[];
  bands: { key: string; label: string; people: number }[];
}
export async function loadWorkload(context: PeopleContext, rows?: PersonRow[]): Promise<WorkloadDistribution> {
  const people = rows ?? (await loadPeopleRows(context));
  const employees = groupPeople(people, "employee");
  const rank = context.query.rank;
  const ranking = employees
    .filter((row) => rankValue(row.figures, rank) > 0)
    .sort((a, b) => rankValue(b.figures, rank) - rankValue(a.figures, rank) || a.label.localeCompare(b.label, "en-IN"))
    .slice(0, 15);
  const totals = emptyFigures();
  for (const row of people) for (const key of Object.keys(totals) as (keyof PersonFigures)[]) totals[key] += row.figures[key];
  const { access } = context;
  const overdue = [
    access.task ? { label: "Overdue tasks", value: totals.tasksOverdue, module: "tasks" } : null,
    access.approval ? { label: "Approval steps overdue", value: totals.approvalsOverdue, module: "approvals" } : null,
    access.meeting ? { label: "Meeting actions overdue", value: totals.actionsOverdue, module: "meetings" } : null,
    access.ticket ? { label: "Tickets overdue (assigned)", value: totals.ticketsOverdue, module: "tickets" } : null,
  ].filter((item): item is { label: string; value: number; module: string } => item !== null);
  const active = people.filter((row) => row.active);
  return {
    departments: groupPeople(people, "department"),
    ranking,
    rank,
    concentration: concentration(people.map((row) => rankValue(row.figures, rank))),
    overdue,
    bands: WORKLOAD_BANDS.map((band) => ({ key: band.key, label: band.label, people: active.filter((row) => bandOf(row.figures.tasksOpen) === band.key).length })),
  };
}

export { completionRate };

// The departments in the scope (the department filter's choices).
export async function departmentChoices(context: PeopleContext): Promise<{ id: number; name: string }[]> {
  const s = peopleScopeSql(context.scope, context.viewer, "u");
  const [rows] = await getDbPool().query<Row[]>(`SELECT DISTINCT d.id, d.name FROM users u JOIN departments d ON d.id = u.department_id WHERE (${s.sql}) ORDER BY d.name LIMIT 300`, s.params);
  return rows.map((row) => ({ id: num(row.id), name: String(row.name) }));
}
