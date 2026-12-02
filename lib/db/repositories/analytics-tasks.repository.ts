import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { likeEscape } from "@/server/search/filters";
import { taskScope, type ExtraCondition } from "@/lib/db/repositories/analytics-center.repository";
import { averageOf, rate } from "@/server/analytics/center";
import { bucketKey, buckets, grainFor, type Grain, type Period } from "@/server/analytics/periods";
import type { Scope, Viewer } from "@/server/analytics/scope";
import type { TaskPriorityKey, TaskStatusKey, TaskTimely, TaskView, TaskRegisterSort, TaskWorkloadSort } from "@/server/analytics/modules/tasks/spec";

// v1.102.0 (D-547; owner's Analytics brief §7 "03 Task Analytics"): the SQL
// of the Task Analytics module that the Analytics Center's taskBoard /
// taskTrend don't already give: the server-paged Task Register, the
// server-paged Workload matrix, the delivery history (every due-date change,
// blocked time from the status changes, the on-time / late trend), the
// distinct tasks reopened, and the filter choices. Every query is limited to
// the viewer's scope (taskScope: the assignee, D-538 My team = every level
// below; MINE = assigned to or created by the person), narrowed by the
// board's filters (taskFilterCondition), and never counts a task in the Super
// Admin bin (tasks.deleted_at). Times are UTC in the database; the period's
// India days arrive as UTC instants [from, to).
type Row = RowDataPacket & Record<string, unknown>;
// v1.105.0: exported, so SLA & Compliance reads the same tasks (the Super Admin bin never counts).
export const LIVE_TASKS = "(SELECT * FROM tasks WHERE deleted_at IS NULL)";
const OPEN_TASK = "t.status IN ('OPEN', 'IN_PROGRESS', 'BLOCKED')";
const INDIA_DAY = (column: string) => `DATE(DATE_ADD(${column}, INTERVAL 330 MINUTE))`;
const num = (value: unknown) => Number(value ?? 0);
const orNull = (value: unknown) => (value === null || value === undefined ? null : Number(value));
const round1 = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);

async function query(sql: string, params: unknown[]): Promise<Row[]> {
  const [rows] = await getDbPool().query<Row[]>(sql, params);
  return rows;
}

export interface TaskFilter {
  priority: TaskPriorityKey | null;
  typeId: number | null;
  departmentId: number | null; // 0 = the assignee has no department
  assigneeId: number | null;
}

// The board-wide filters as one condition on t (task) and ta (assignee).
export function taskFilterCondition(filter: TaskFilter): ExtraCondition {
  const parts: string[] = [];
  const params: unknown[] = [];
  if (filter.priority) {
    parts.push("t.priority = ?");
    params.push(filter.priority);
  }
  if (filter.typeId) {
    parts.push("t.type_version_id IN (SELECT ftv.id FROM module_type_versions ftv WHERE ftv.type_id = ?)");
    params.push(filter.typeId);
  }
  if (filter.departmentId === 0) parts.push("ta.department_id IS NULL");
  else if (filter.departmentId) {
    parts.push("ta.department_id = ?");
    params.push(filter.departmentId);
  }
  if (filter.assigneeId) {
    parts.push("t.assignee_id = ?");
    params.push(filter.assigneeId);
  }
  return { sql: parts.join(" AND "), params };
}

function scoped(scope: Scope, viewer: Viewer, extra: ExtraCondition): { join: string; sql: string; params: unknown[] } {
  const s = taskScope(scope, viewer);
  return extra.sql ? { join: s.join, sql: `(${s.sql}) AND (${extra.sql})`, params: [...s.params, ...extra.params] } : s;
}

// The tasks of a register list. Each matches the figure that opens it exactly
// (taskBoard's own conditions), so a number and its list always agree.
export function viewCondition(view: TaskView, from: Date, to: Date): ExtraCondition {
  switch (view) {
    case "created":
      return { sql: "t.created_at >= ? AND t.created_at < ?", params: [from, to] };
    case "completed":
      return { sql: "t.status = 'COMPLETED' AND t.completed_at >= ? AND t.completed_at < ?", params: [from, to] };
    case "cancelled":
      return { sql: "t.created_at >= ? AND t.created_at < ? AND t.status = 'CANCELLED'", params: [from, to] };
    case "reopened":
      return { sql: "EXISTS (SELECT 1 FROM task_events re WHERE re.task_id = t.id AND re.event_type = 'REOPEN' AND re.created_at >= ? AND re.created_at < ?)", params: [from, to] };
    case "open":
      return { sql: OPEN_TASK, params: [] };
    case "overdue":
      return { sql: `${OPEN_TASK} AND t.due_at < UTC_TIMESTAMP()`, params: [] };
    case "due_today":
      return { sql: `${OPEN_TASK} AND ${INDIA_DAY("t.due_at")} = ${INDIA_DAY("UTC_TIMESTAMP()")}`, params: [] };
    case "due_week":
      return { sql: `${OPEN_TASK} AND t.due_at >= UTC_TIMESTAMP() AND t.due_at < DATE_ADD(UTC_TIMESTAMP(), INTERVAL 7 DAY)`, params: [] };
    case "blocked":
      return { sql: "t.status = 'BLOCKED'", params: [] };
    case "no_due":
      return { sql: `${OPEN_TASK} AND t.due_at IS NULL`, params: [] };
    case "all":
      return { sql: "TRUE", params: [] };
  }
}

// ---- Task Register (server-side pages) -------------------------------------------
export interface TaskRegisterRow {
  id: number;
  taskNo: string;
  title: string;
  project: string | null;
  projectCount: number;
  assignee: string;
  department: string | null;
  priority: string;
  status: string;
  createdAt: Date;
  dueAt: Date | null;
  completedAt: Date | null;
  ageHours: number;
  overdueHours: number | null;
}

// Ageing: from created to completed / cancelled, or to now while open. Overdue
// duration: open and past due → now − due; completed late → completed − due.
const END_AT = "CASE WHEN t.status = 'COMPLETED' AND t.completed_at IS NOT NULL THEN t.completed_at WHEN t.status = 'CANCELLED' AND t.cancelled_at IS NOT NULL THEN t.cancelled_at ELSE UTC_TIMESTAMP() END";
const AGE = `TIMESTAMPDIFF(MINUTE, t.created_at, ${END_AT}) / 60`;
const OVERDUE = `CASE WHEN t.due_at IS NULL THEN NULL WHEN ${OPEN_TASK} AND t.due_at < UTC_TIMESTAMP() THEN TIMESTAMPDIFF(MINUTE, t.due_at, UTC_TIMESTAMP()) / 60 WHEN t.status = 'COMPLETED' AND t.completed_at > t.due_at THEN TIMESTAMPDIFF(MINUTE, t.due_at, t.completed_at) / 60 ELSE NULL END`;
const PROJECT = "(SELECT p.name FROM task_projects tp JOIN projects p ON p.id = tp.project_id WHERE tp.task_id = t.id AND p.deleted_at IS NULL ORDER BY tp.added_at, tp.project_id LIMIT 1)";
const PROJECT_COUNT = "(SELECT COUNT(*) FROM task_projects tp2 JOIN projects p2 ON p2.id = tp2.project_id WHERE tp2.task_id = t.id AND p2.deleted_at IS NULL)";
const REGISTER_SORT: Record<TaskRegisterSort, string> = {
  number: "t.task_no",
  title: "t.title",
  project: "project",
  assignee: "ta.name",
  department: "d.name",
  priority: "FIELD(t.priority, 'LOW', 'NORMAL', 'HIGH', 'URGENT')",
  status: "FIELD(t.status, 'OPEN', 'IN_PROGRESS', 'BLOCKED', 'COMPLETED', 'CANCELLED')",
  created: "t.created_at",
  due: "t.due_at",
  completed: "t.completed_at",
  ageing: "age_hours",
  overdue: "overdue_hours",
};

export interface RegisterOptions {
  view: TaskView;
  from: Date;
  to: Date;
  filter: TaskFilter;
  status: TaskStatusKey | null;
  timely: TaskTimely | null;
  q: string;
  sort: TaskRegisterSort | null;
  dir: "asc" | "desc";
  offset: number;
  limit: number;
}

function registerWhere(scope: Scope, viewer: Viewer, options: Omit<RegisterOptions, "sort" | "dir" | "offset" | "limit">) {
  const s = scoped(scope, viewer, taskFilterCondition(options.filter));
  const view = viewCondition(options.view, options.from, options.to);
  const parts = [s.sql, view.sql];
  const params = [...s.params, ...view.params];
  if (options.status) {
    parts.push("t.status = ?");
    params.push(options.status);
  }
  if (options.timely === "on_time") parts.push("t.status = 'COMPLETED' AND t.due_at IS NOT NULL AND t.completed_at <= t.due_at");
  if (options.timely === "late") parts.push("t.status = 'COMPLETED' AND t.due_at IS NOT NULL AND t.completed_at > t.due_at");
  if (options.q) {
    parts.push("(t.task_no LIKE ? OR t.title LIKE ? OR ta.name LIKE ?)");
    params.push(likeEscape(options.q), likeEscape(options.q), likeEscape(options.q));
  }
  return { join: s.join, sql: parts.join(" AND "), params };
}

export async function taskRegister(scope: Scope, viewer: Viewer, options: RegisterOptions): Promise<{ rows: TaskRegisterRow[]; total: number }> {
  const w = registerWhere(scope, viewer, options);
  const from = `FROM ${LIVE_TASKS} t ${w.join} LEFT JOIN departments d ON d.id = ta.department_id WHERE ${w.sql}`;
  const dir = options.dir === "desc" ? "DESC" : "ASC";
  // Default: the newest first. A stable tie-break (the task id) keeps pages from overlapping.
  const order = options.sort ? `${REGISTER_SORT[options.sort]} ${dir}, t.id ${dir}` : "t.created_at DESC, t.id DESC";
  const [[count], rows] = await Promise.all([
    query(`SELECT COUNT(*) AS n ${from}`, w.params),
    query(
      `SELECT t.id, t.task_no, t.title, t.priority, t.status, t.created_at, t.due_at, t.completed_at, ta.name AS assignee, d.name AS department,
              ${PROJECT} AS project, ${PROJECT_COUNT} AS project_count, ${AGE} AS age_hours, ${OVERDUE} AS overdue_hours
       ${from} ORDER BY ${order} LIMIT ? OFFSET ?`,
      [...w.params, options.limit, options.offset],
    ),
  ]);
  return {
    total: num(count?.n),
    rows: rows.map((row) => ({
      id: num(row.id),
      taskNo: String(row.task_no),
      title: String(row.title),
      project: row.project === null || row.project === undefined ? null : String(row.project),
      projectCount: num(row.project_count),
      assignee: String(row.assignee),
      department: row.department === null || row.department === undefined ? null : String(row.department),
      priority: String(row.priority),
      status: String(row.status),
      createdAt: row.created_at as Date,
      dueAt: (row.due_at as Date | null) ?? null,
      completedAt: (row.completed_at as Date | null) ?? null,
      ageHours: Math.max(0, num(row.age_hours)),
      overdueHours: orNull(row.overdue_hours),
    })),
  };
}

// ---- Workload matrix (server-side pages) ------------------------------------------
export interface WorkloadRow {
  id: number;
  name: string;
  department: string | null;
  assigned: number; // open now + completed in the period
  completed: number;
  open: number;
  overdue: number;
  dueToday: number;
  blocked: number;
  completionRate: number | null; // completed ÷ (completed + open)
}

const WORKLOAD_SORT: Record<TaskWorkloadSort, string> = {
  name: "name",
  department: "department",
  assigned: "(open_now + completed)",
  completed: "completed",
  open: "open_now",
  overdue: "overdue",
  due_today: "due_today",
  blocked: "blocked",
  rate: "completed / NULLIF(open_now + completed, 0)",
};

export async function taskWorkload(
  scope: Scope,
  viewer: Viewer,
  options: { from: Date; to: Date; filter: TaskFilter; q: string; sort: TaskWorkloadSort | null; dir: "asc" | "desc"; offset: number; limit: number },
): Promise<{ rows: WorkloadRow[]; total: number }> {
  const s = scoped(scope, viewer, taskFilterCondition(options.filter));
  const search = options.q ? { sql: " AND (ta.name LIKE ? OR ta.login_id LIKE ?)", params: [likeEscape(options.q), likeEscape(options.q)] } : { sql: "", params: [] };
  const grouped = `SELECT ta.id, ta.name AS name, d.name AS department,
       SUM(${OPEN_TASK}) AS open_now,
       SUM(t.status = 'COMPLETED' AND t.completed_at >= ? AND t.completed_at < ?) AS completed,
       SUM(${OPEN_TASK} AND t.due_at < UTC_TIMESTAMP()) AS overdue,
       SUM(${OPEN_TASK} AND ${INDIA_DAY("t.due_at")} = ${INDIA_DAY("UTC_TIMESTAMP()")}) AS due_today,
       SUM(t.status = 'BLOCKED') AS blocked
     FROM ${LIVE_TASKS} t ${s.join} LEFT JOIN departments d ON d.id = ta.department_id
     WHERE ${s.sql}${search.sql}
     GROUP BY ta.id, ta.name, d.name HAVING open_now > 0 OR completed > 0`;
  const params = [options.from, options.to, ...s.params, ...search.params];
  const dir = options.dir === "desc" ? "DESC" : "ASC";
  const order = options.sort ? `${WORKLOAD_SORT[options.sort]} ${dir}, id ${dir}` : "overdue DESC, open_now DESC, id ASC";
  const [[count], rows] = await Promise.all([query(`SELECT COUNT(*) AS n FROM (${grouped}) x`, params), query(`SELECT * FROM (${grouped}) x ORDER BY ${order} LIMIT ? OFFSET ?`, [...params, options.limit, options.offset])]);
  return {
    total: num(count?.n),
    rows: rows.map((row) => {
      const open = num(row.open_now);
      const completed = num(row.completed);
      return { id: num(row.id), name: String(row.name), department: row.department === null || row.department === undefined ? null : String(row.department), assigned: open + completed, completed, open, overdue: num(row.overdue), dueToday: num(row.due_today), blocked: num(row.blocked), completionRate: rate(completed, open + completed) };
    }),
  };
}

// ---- Delivery history ---------------------------------------------------------------
export interface DeliveryHistory {
  dueChanges: number; // every edit that changed a due date, in the period
  blockedIntervals: number; // BLOCKED spells that ended in the period
  blockedAvgHours: number | null;
  blockedTotalHours: number | null;
  trend: { grain: Grain; points: { key: string; onTime: number; late: number }[] };
}

export async function taskDeliveryHistory(scope: Scope, viewer: Viewer, period: Period, from: Date, to: Date, filter: TaskFilter): Promise<DeliveryHistory> {
  const s = scoped(scope, viewer, taskFilterCondition(filter));
  const grain = grainFor(period);
  const [changes, spells, daily] = await Promise.all([
    query(
      `SELECT COUNT(*) AS n FROM task_events e JOIN ${LIVE_TASKS} t ON t.id = e.task_id ${s.join}
       WHERE ${s.sql} AND e.event_type = 'EDIT' AND JSON_EXTRACT(e.payload_json, '$.dueChanged') = TRUE AND e.created_at >= ? AND e.created_at < ?`,
      [...s.params, from, to],
    ),
    // A blocked spell: from the status change into BLOCKED to the change out of it
    // (both recorded as task events with from / to status), ending in the period.
    query(
      `SELECT TIMESTAMPDIFF(SECOND, (SELECT MAX(b.created_at) FROM task_events b WHERE b.task_id = e.task_id AND b.to_status = 'BLOCKED' AND (b.from_status IS NULL OR b.from_status <> 'BLOCKED') AND b.created_at <= e.created_at), e.created_at) / 3600 AS hours
       FROM task_events e JOIN ${LIVE_TASKS} t ON t.id = e.task_id ${s.join}
       WHERE ${s.sql} AND e.from_status = 'BLOCKED' AND (e.to_status IS NULL OR e.to_status <> 'BLOCKED') AND e.created_at >= ? AND e.created_at < ? LIMIT 20000`,
      [...s.params, from, to],
    ),
    query(
      `SELECT DATE_FORMAT(${INDIA_DAY("t.completed_at")}, '%Y-%m-%d') AS day, SUM(t.completed_at <= t.due_at) AS on_time, SUM(t.completed_at > t.due_at) AS late
       FROM ${LIVE_TASKS} t ${s.join} WHERE ${s.sql} AND t.status = 'COMPLETED' AND t.due_at IS NOT NULL AND t.completed_at >= ? AND t.completed_at < ? GROUP BY day`,
      [...s.params, from, to],
    ),
  ]);
  const hours = spells.map((row) => orNull(row.hours)).filter((value): value is number => value !== null && value >= 0);
  const points = new Map(buckets(period, grain).map((key) => [key, { key, onTime: 0, late: 0 }]));
  for (const row of daily) {
    const point = points.get(bucketKey(String(row.day), grain));
    if (point) {
      point.onTime += num(row.on_time);
      point.late += num(row.late);
    }
  }
  return {
    dueChanges: num(changes[0]?.n),
    blockedIntervals: hours.length,
    blockedAvgHours: round1(averageOf(hours)),
    blockedTotalHours: hours.length ? round1(hours.reduce((sum, value) => sum + value, 0)) : null,
    trend: { grain, points: [...points.values()] },
  };
}

// Distinct tasks reopened in the period (taskBoard counts the reopen events).
export async function tasksReopened(scope: Scope, viewer: Viewer, from: Date, to: Date, filter: TaskFilter): Promise<number> {
  const s = scoped(scope, viewer, taskFilterCondition(filter));
  const [row] = await query(`SELECT COUNT(DISTINCT e.task_id) AS n FROM task_events e JOIN ${LIVE_TASKS} t ON t.id = e.task_id ${s.join} WHERE ${s.sql} AND e.event_type = 'REOPEN' AND e.created_at >= ? AND e.created_at < ?`, [...s.params, from, to]);
  return num(row?.n);
}

// ---- Filter choices: only what appears on tasks in the viewer's scope ----------------
export interface TaskFilterChoices {
  types: { id: number; name: string }[];
  departments: { id: number; name: string }[];
  assignees: { id: number; name: string }[];
}

export async function taskFilterChoices(scope: Scope, viewer: Viewer): Promise<TaskFilterChoices> {
  const s = taskScope(scope, viewer);
  const base = `FROM ${LIVE_TASKS} t ${s.join}`;
  const [types, departments, assignees] = await Promise.all([
    query(`SELECT DISTINCT mt.id, mt.name ${base} JOIN module_type_versions v ON v.id = t.type_version_id JOIN module_types mt ON mt.id = v.type_id WHERE ${s.sql} ORDER BY mt.name LIMIT 200`, s.params),
    query(`SELECT DISTINCT d.id, d.name ${base} JOIN departments d ON d.id = ta.department_id WHERE ${s.sql} ORDER BY d.name LIMIT 200`, s.params),
    query(`SELECT DISTINCT ta.id, ta.name ${base} WHERE ${s.sql} ORDER BY ta.name LIMIT 500`, s.params),
  ]);
  const pick = (rows: Row[]) => rows.map((row) => ({ id: num(row.id), name: String(row.name) }));
  return { types: pick(types), departments: pick(departments), assignees: pick(assignees) };
}

// ---- By department (v1.104.0, D-571: Executive Intelligence) ---------------------------------
// The Task Register's own view conditions (viewCondition) in the viewer's scope
// with the board filters, counted by the assignee's department (0 = none), so
// a department's figure on the Executive pages is exactly the register total
// of that view with the department filter. `created` carries taskBoard's
// completion cohort (completed and cancelled among the tasks created).
export interface TaskDepartmentCounts {
  created: number;
  cohortDone: number;
  cohortCancelled: number;
  completed: number;
  open: number;
  overdue: number;
  completionRate: number | null; // taskBoard's rule: cohort completed ÷ (created − cohort cancelled)
  // v1.105.0 (D-579): the register's timely split of "completed" (view completed + timely on_time / late).
  onTime: number;
  late: number;
}
// v1.105.0 (D-579, People & Departments): the same counts by the assignee
// (person) as well as by the assignee's department today, so a person's or a
// department's figure is exactly the Task Register total with that assignee /
// department filter. One query per view (the register's viewCondition), the
// Super Admin bin never counted.
export type TaskCountGroup = "department" | "assignee";
export async function taskCountsBy(scope: Scope, viewer: Viewer, from: Date, to: Date, filter: TaskFilter, group: TaskCountGroup): Promise<Map<number, TaskDepartmentCounts>> {
  const s = scoped(scope, viewer, taskFilterCondition(filter));
  const key = group === "assignee" ? "t.assignee_id" : "COALESCE(ta.department_id, 0)";
  const by = async (view: TaskView, extra = "") => {
    const v = viewCondition(view, from, to);
    return query(`SELECT ${key} AS k, COUNT(*) AS n${extra} FROM ${LIVE_TASKS} t ${s.join} WHERE ${s.sql} AND ${v.sql} GROUP BY k`, [...s.params, ...v.params]);
  };
  const [created, completed, open, overdue] = await Promise.all([
    by("created", ", SUM(t.status = 'COMPLETED') AS done, SUM(t.status = 'CANCELLED') AS cancelled"),
    // The register's timely conditions (registerWhere): completed with a due date, by it or after it.
    by("completed", ", SUM(t.due_at IS NOT NULL AND t.completed_at <= t.due_at) AS on_time, SUM(t.due_at IS NOT NULL AND t.completed_at > t.due_at) AS late"),
    by("open"),
    by("overdue"),
  ]);
  const out = new Map<number, TaskDepartmentCounts>();
  const get = (id: number) => {
    let row = out.get(id);
    if (!row) {
      row = { created: 0, cohortDone: 0, cohortCancelled: 0, completed: 0, open: 0, overdue: 0, completionRate: null, onTime: 0, late: 0 };
      out.set(id, row);
    }
    return row;
  };
  for (const row of created) Object.assign(get(num(row.k)), { created: num(row.n), cohortDone: num(row.done), cohortCancelled: num(row.cancelled) });
  for (const row of completed) Object.assign(get(num(row.k)), { completed: num(row.n), onTime: num(row.on_time), late: num(row.late) });
  for (const row of open) get(num(row.k)).open = num(row.n);
  for (const row of overdue) get(num(row.k)).overdue = num(row.n);
  for (const row of out.values()) row.completionRate = rate(row.cohortDone, row.created - row.cohortCancelled);
  return out;
}
export async function taskCountsByDepartment(scope: Scope, viewer: Viewer, from: Date, to: Date, filter: TaskFilter): Promise<Map<number, TaskDepartmentCounts>> {
  return taskCountsBy(scope, viewer, from, to, filter, "department");
}

// ---- Backlog at each month end (v1.104.0, D-573: Executive Trends) ----------------------------
// Open at the end of month M = created before the end, and neither completed
// nor cancelled by then. Partial (TD-092): a reopened task counts as closed
// from its first completion (only the latest completed_at is stored), and a
// task's status history before v1.90 isn't stored. Same scope and filters as
// the Task Register; the Super Admin bin is never counted. A task completed or
// cancelled without its time recorded counts as closed (its closing time is unknown).
export async function taskBacklogAt(scope: Scope, viewer: Viewer, ends: readonly Date[], filter: TaskFilter): Promise<number[]> {
  if (!ends.length) return [];
  const s = scoped(scope, viewer, taskFilterCondition(filter));
  const columns = ends.map((_, index) => `SUM(t.created_at < ? AND NOT (t.status = 'COMPLETED' AND (t.completed_at IS NULL OR t.completed_at < ?)) AND NOT (t.status = 'CANCELLED' AND (t.cancelled_at IS NULL OR t.cancelled_at < ?))) AS m${index}`);
  const params = ends.flatMap((end) => [end, end, end]);
  const [row] = await query(`SELECT ${columns.join(", ")} FROM ${LIVE_TASKS} t ${s.join} WHERE ${s.sql}`, [...params, ...s.params]);
  return ends.map((_, index) => num(row?.[`m${index}`]));
}
