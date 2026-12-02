import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { likeEscape } from "@/server/search/filters";
import { APPROVAL_SLA_JOINS, APPROVAL_SLA_ROWS, APPROVAL_SLA_STATE, where, type AnalyticsFilter } from "@/lib/db/repositories/analytics.repository";
import { taskScope } from "@/lib/db/repositories/analytics-center.repository";
import { LIVE_TASKS, viewCondition as taskViewCondition } from "@/lib/db/repositories/analytics-tasks.repository";
import { TICKET_DUE_AT, TICKET_FINISHED_AT, TICKET_FROM, TICKET_HAS_DUE, ticketScopeCondition, TIMELINESS_SQL, type TicketAnalyticsScope } from "@/lib/db/repositories/ticket-analytics.repository";
import { meetingScopeSql, type MeetingAnalyticsScope } from "@/lib/db/repositories/meeting-analytics.repository";
import { APPROACHING_SHARE } from "@/server/analytics/semantics";
import type { Period } from "@/server/analytics/periods";
import { indiaToday } from "@/server/analytics/periods";
import type { Viewer } from "@/server/analytics/scope";
import { analyticsContext, istEnd, istStart, type AnalyticsContext } from "@/server/analytics/core/context";
import { pageInfo, type PageInfo } from "@/server/analytics/core/paging";
import { ticketScopeFor } from "@/server/tickets/analytics-scope";
import { meetingScopeFor } from "@/server/analytics/modules/meetings/scope";
import { executiveAccess, trendWindow, type ExecutiveAccess } from "@/server/analytics/modules/executive/data";
import { MODULE_SINCE } from "@/server/analytics/dictionary";
import { monthHasHistory } from "@/server/analytics/modules/executive/spec";
import { emptyCounts, SLA_APPROACHING_HOURS, severitySql, type StateCounts } from "@/server/analytics/modules/sla/rules";
import { SLA_MODULE_KEYS, SLA_QUERY_SPEC, SLA_SORTS, SLA_STATES, SLA_VIEW_STATES, type Severity, type SlaModule, type SlaQuery, type SlaSort, type SlaState, type SlaView } from "@/server/analytics/modules/sla/spec";

// v1.105.0 (D-582..D-586; owner's Analytics brief §7 "08 SLA & Compliance",
// Stage 1 audit §3 08): what SLA & Compliance loads. Every record is read with
// its MODULE'S OWN scope and rules (no second definition):
//  - approvals: Approval Analytics' response-time rows and states (loadSla's
//    APPROVAL_SLA_STATE / APPROVAL_SLA_ROWS, where() level "task"): steps
//    decided in the period, and steps pending now; working-hours due times;
//  - tasks: the Task Register's "completed" and "open" views (taskScope by the
//    assignee, the Super Admin bin left out), with a due date;
//  - tickets: Ticket Analytics' scope, bin rule and timeliness twin
//    (TIMELINESS_SQL) over tickets raised in the period, with a due;
//  - meetings: the meeting's MOM due time against the MOM submission, for
//    meetings in the Meeting Analytics scope scheduled in the period (new in
//    v1.105; Information has no deadline at all: "Not available").
// The four are one UNION (one row per record: module, reference, responsible
// person and their department today, due, done, state); every figure, chart
// and the Breach Register read that one set, so a number and its list agree,
// and each module's counts equal the module's own (tests/integration/v1105-*).
// Filters (module, department, person, priority, severity, search) only narrow.
type Query = Record<string, string | undefined>;
type Row = RowDataPacket & Record<string, unknown>;
type Sql = { sql: string; params: unknown[] };
const num = (value: unknown) => Number(value ?? 0);
const orNull = (value: unknown) => (value === null || value === undefined ? null : Number(value));
const str = (value: unknown) => (value === null || value === undefined ? null : String(value));
const dateOrNull = (value: unknown) => (value instanceof Date ? value : value ? new Date(String(value)) : null);

async function query(sql: string, params: unknown[]): Promise<Row[]> {
  const [rows] = await getDbPool().query<Row[]>(sql, params);
  return rows;
}

export interface SlaContext extends AnalyticsContext<SlaQuery> {
  viewer: Viewer;
  access: ExecutiveAccess;
  modules: SlaModule[]; // the modules with SLA rules this viewer has
  ticketScope: TicketAnalyticsScope | null;
  meetingScope: MeetingAnalyticsScope | null;
  global: Query;
}

export async function slaContext(viewer: Viewer, raw: Query, now = new Date()): Promise<SlaContext> {
  const base = await analyticsContext<SlaQuery>(viewer, raw, SLA_QUERY_SPEC, now);
  const access = await executiveAccess(viewer, base.scope.kind);
  const modules = SLA_MODULE_KEYS.filter((key) => (key === "approvals" ? access.approval : key === "tasks" ? access.task : key === "tickets" ? access.ticket : access.meeting));
  const [ticketScope, meetingScope] = await Promise.all([access.ticket ? ticketScopeFor(base.scope, viewer) : null, access.meeting ? meetingScopeFor(base.scope, viewer, false) : null]);
  const global: Query = {
    scope: base.scope.kind,
    period: base.period.key,
    from: base.period.key === "custom" ? base.period.from : undefined,
    to: base.period.key === "custom" ? base.period.to : undefined,
    compare: base.compare === "LAST_YEAR" ? "LAST_YEAR" : undefined,
  };
  return { ...base, viewer, access, modules, ticketScope, meetingScope, global };
}

// ---- The one set of records ---------------------------------------------------------------
const APPROACHING = `DATE_ADD(UTC_TIMESTAMP(), INTERVAL ${SLA_APPROACHING_HOURS} HOUR)`;

function approvalPart(context: SlaContext, period: Pick<Period, "from" | "to">): Sql {
  const filter: AnalyticsFilter = { period: period as Period, workflowId: null, departmentId: null };
  const w = where(context.scope, context.viewer, filter, "task");
  // loadSla's states, renamed: decided within / after the due time, breached, approaching, within (open), paused.
  const state = `ELT(FIELD(${APPROVAL_SLA_STATE}, 'COMPLETED_WITHIN', 'COMPLETED_AFTER', 'BREACHED', 'APPROACHING', 'WITHIN', 'PAUSED'), 'WITHIN', 'LATE', 'OVERDUE', 'APPROACHING', 'ON_TRACK', 'PAUSED')`;
  return {
    sql: `SELECT 'approvals' AS module, t.id AS record_id, r.id AS link_id, r.request_no AS ref, CONCAT(r.title, ' (', t.node_label, ')') AS title,
            t.approver_id AS person_id, ap.name AS person_name, COALESCE(ap.department_id, 0) AS dept_id, apd.name AS dept_name, CAST(NULL AS CHAR(20)) AS priority,
            t.due_at AS due_at, CASE WHEN t.status <> 'PENDING' THEN t.decided_at END AS done_at, ${state} AS state, r.status AS record_status, t.decided_at AS basis_at
          ${APPROVAL_SLA_JOINS} LEFT JOIN users ap ON ap.id = t.approver_id LEFT JOIN departments apd ON apd.id = ap.department_id
          WHERE ${w.sql} AND ${APPROVAL_SLA_ROWS} AND t.due_at IS NOT NULL`,
    params: [APPROACHING_SHARE, ...w.params, period.from, period.to],
  };
}

function taskPart(context: SlaContext, from: Date, to: Date): Sql {
  const s = taskScope(context.scope, context.viewer);
  const completed = taskViewCondition("completed", from, to);
  const open = taskViewCondition("open", from, to);
  return {
    sql: `SELECT 'tasks' AS module, t.id AS record_id, t.id AS link_id, t.task_no AS ref, t.title AS title,
            t.assignee_id AS person_id, ta.name AS person_name, COALESCE(ta.department_id, 0) AS dept_id, td.name AS dept_name, t.priority AS priority,
            t.due_at AS due_at, CASE WHEN t.status = 'COMPLETED' THEN t.completed_at END AS done_at,
            CASE WHEN t.status = 'COMPLETED' THEN IF(t.completed_at <= t.due_at, 'WITHIN', 'LATE') WHEN t.due_at < UTC_TIMESTAMP() THEN 'OVERDUE' WHEN t.due_at < ${APPROACHING} THEN 'APPROACHING' ELSE 'ON_TRACK' END AS state,
            t.status AS record_status, CASE WHEN t.status = 'COMPLETED' THEN t.completed_at END AS basis_at
          FROM ${LIVE_TASKS} t ${s.join} LEFT JOIN departments td ON td.id = ta.department_id
          WHERE (${s.sql}) AND t.due_at IS NOT NULL AND ((${completed.sql}) OR (${open.sql}))`,
    params: [...s.params, ...completed.params, ...open.params],
  };
}

const marks = (sql: string) => (sql.match(/\?/g) ?? []).length;
function ticketPart(context: SlaContext, from: Date, to: Date): Sql {
  const scope = ticketScopeCondition(context.ticketScope!);
  const now = context.now;
  const overdue = TIMELINESS_SQL.OVERDUE;
  return {
    sql: `SELECT 'tickets' AS module, k.id AS record_id, k.id AS link_id, k.ticket_no AS ref, k.title AS title,
            k.assignee_id AS person_id, a.name AS person_name, COALESCE(a.department_id, 0) AS dept_id, ad.name AS dept_name, k.priority AS priority,
            ${TICKET_DUE_AT} AS due_at, ${TICKET_FINISHED_AT} AS done_at,
            CASE WHEN ${TIMELINESS_SQL.ON_TIME} THEN 'WITHIN' WHEN ${TIMELINESS_SQL.DELAY} THEN 'LATE' WHEN ${overdue} THEN 'OVERDUE' WHEN ${TICKET_DUE_AT} < DATE_ADD(?, INTERVAL ${SLA_APPROACHING_HOURS} HOUR) THEN 'APPROACHING' ELSE 'ON_TRACK' END AS state,
            k.status AS record_status, k.submitted_at AS basis_at
          ${TICKET_FROM()} LEFT JOIN departments ad ON ad.id = a.department_id
          WHERE ${scope.sql} AND ${TICKET_HAS_DUE} AND k.submitted_at >= ? AND k.submitted_at < ?`,
    params: [...Array.from({ length: marks(overdue) }, () => now), now, ...scope.params, from, to],
  };
}

function meetingPart(context: SlaContext, from: Date, to: Date): Sql {
  const s = meetingScopeSql(context.meetingScope!);
  return {
    sql: `SELECT 'meetings' AS module, m.id AS record_id, m.id AS link_id, m.meeting_no AS ref, m.title AS title,
            m.coordinator_id AS person_id, mc.name AS person_name, COALESCE(mc.department_id, 0) AS dept_id, mcd.name AS dept_name, CAST(NULL AS CHAR(20)) AS priority,
            m.mom_due_at AS due_at, m.mom_submitted_at AS done_at,
            CASE WHEN m.mom_submitted_at IS NOT NULL THEN IF(m.mom_submitted_at <= m.mom_due_at, 'WITHIN', 'LATE') WHEN m.mom_due_at < UTC_TIMESTAMP() THEN 'OVERDUE' WHEN m.mom_due_at < ${APPROACHING} THEN 'APPROACHING' ELSE 'ON_TRACK' END AS state,
            m.status AS record_status, m.scheduled_start AS basis_at
          FROM meetings m LEFT JOIN users mc ON mc.id = m.coordinator_id LEFT JOIN departments mcd ON mcd.id = mc.department_id
          WHERE (${s.sql}) AND m.status <> 'CANCELLED' AND m.mom_due_at IS NOT NULL AND m.scheduled_start >= ? AND m.scheduled_start < ?`,
    params: [...s.params, from, to],
  };
}

// The records of the period (India days) for the modules asked for (default: all the viewer has).
export function slaUnion(context: SlaContext, period: Pick<Period, "from" | "to"> = context.period, only: SlaModule | null = context.query.module): Sql | null {
  const from = istStart(period.from);
  const to = istEnd(period.to);
  const parts: Sql[] = [];
  for (const mod of context.modules) {
    if (only && mod !== only) continue;
    if (mod === "approvals") parts.push(approvalPart(context, period));
    if (mod === "tasks") parts.push(taskPart(context, from, to));
    if (mod === "tickets" && context.ticketScope) parts.push(ticketPart(context, from, to));
    if (mod === "meetings" && context.meetingScope) parts.push(meetingPart(context, from, to));
  }
  if (!parts.length) return null;
  return { sql: parts.map((part) => `(${part.sql})`).join(" UNION ALL "), params: parts.flatMap((part) => part.params) };
}

const BREACH = "CASE WHEN x.state = 'LATE' THEN TIMESTAMPDIFF(MINUTE, x.due_at, x.done_at) WHEN x.state = 'OVERDUE' THEN TIMESTAMPDIFF(MINUTE, x.due_at, UTC_TIMESTAMP()) END";
// Every row with its breach minutes and severity (y), ready for the outer filters.
function enriched(union: Sql): Sql {
  return { sql: `(SELECT x.*, ${BREACH} AS breach_min, ${severitySql(BREACH)} AS severity FROM (${union.sql}) x) y`, params: union.params };
}

export interface SlaNarrowing {
  states?: readonly SlaState[] | null;
  severity?: Severity | null;
  departmentId?: number | null;
  personId?: number | null;
  priority?: string | null;
  q?: string;
}
// The narrowing filters of the address (the view and severity only where asked).
export const narrowingOf = (context: SlaContext, withList = false): SlaNarrowing => ({
  departmentId: context.query.departmentId,
  personId: context.query.personId,
  priority: context.query.priority,
  ...(withList ? { states: SLA_VIEW_STATES[context.query.view], severity: context.query.severity, q: context.query.q } : {}),
});

function narrowSql(narrowing: SlaNarrowing): Sql {
  const parts: string[] = ["TRUE"];
  const params: unknown[] = [];
  if (narrowing.states && narrowing.states.length < SLA_STATES.length) {
    parts.push("y.state IN (?)");
    params.push(narrowing.states);
  }
  if (narrowing.severity) {
    parts.push("y.severity = ?");
    params.push(narrowing.severity);
  }
  if (narrowing.departmentId !== null && narrowing.departmentId !== undefined) {
    parts.push("y.dept_id = ?");
    params.push(narrowing.departmentId);
  }
  if (narrowing.personId) {
    parts.push("y.person_id = ?");
    params.push(narrowing.personId);
  }
  if (narrowing.priority) {
    parts.push("y.priority = ?");
    params.push(narrowing.priority);
  }
  if (narrowing.q) {
    parts.push("(y.ref LIKE ? OR y.title LIKE ? OR y.person_name LIKE ?)");
    params.push(likeEscape(narrowing.q), likeEscape(narrowing.q), likeEscape(narrowing.q));
  }
  return { sql: parts.join(" AND "), params };
}

// ---- Counts --------------------------------------------------------------------------------
export interface ModuleSla {
  counts: StateCounts;
  breachMinutes: number; // summed over LATE + OVERDUE (for the average)
  severity: Record<Severity, number>;
}
export const emptyModuleSla = (): ModuleSla => ({ counts: emptyCounts(), breachMinutes: 0, severity: { high: 0, medium: 0, low: 0 } });

export async function loadSlaCounts(context: SlaContext, period: Pick<Period, "from" | "to"> = context.period, narrowing: SlaNarrowing = narrowingOf(context)): Promise<Partial<Record<SlaModule, ModuleSla>>> {
  const union = slaUnion(context, period);
  const out: Partial<Record<SlaModule, ModuleSla>> = {};
  for (const mod of context.modules) if (!context.query.module || context.query.module === mod) out[mod] = emptyModuleSla();
  if (!union) return out;
  const y = enriched(union);
  const n = narrowSql(narrowing);
  const rows = await query(
    `SELECT y.module, y.state, COUNT(*) AS n, SUM(COALESCE(y.breach_min, 0)) AS breach, SUM(y.severity = 'high') AS high, SUM(y.severity = 'medium') AS medium, SUM(y.severity = 'low') AS low
     FROM ${y.sql} WHERE ${n.sql} GROUP BY y.module, y.state`,
    [...y.params, ...n.params],
  );
  for (const row of rows) {
    const mod = String(row.module) as SlaModule;
    const entry = (out[mod] ??= emptyModuleSla());
    entry.counts[String(row.state) as SlaState] = num(row.n);
    entry.breachMinutes += num(row.breach);
    entry.severity.high += num(row.high);
    entry.severity.medium += num(row.medium);
    entry.severity.low += num(row.low);
  }
  return out;
}

// ---- Comparisons (department, employee, module, priority) ------------------------------------
export interface SlaGroupRow {
  key: string;
  id: number | null;
  module: SlaModule | null; // priority groups belong to a module
  label: string;
  counts: StateCounts;
  breachMinutes: number;
}
const GROUP_SQL = {
  department: { key: "y.dept_id", label: "COALESCE(y.dept_name, 'No department')", module: "NULL" },
  employee: { key: "COALESCE(y.person_id, 0)", label: "COALESCE(y.person_name, 'Not assigned')", module: "NULL" },
  module: { key: "0", label: "y.module", module: "y.module" },
  priority: { key: "0", label: "COALESCE(y.priority, '')", module: "y.module" },
} as const;

export async function loadSlaGroups(context: SlaContext, by: keyof typeof GROUP_SQL, narrowing: SlaNarrowing = narrowingOf(context), period: Pick<Period, "from" | "to"> = context.period): Promise<SlaGroupRow[]> {
  const union = slaUnion(context, period);
  if (!union) return [];
  const g = GROUP_SQL[by];
  const y = enriched(union);
  const n = narrowSql(narrowing);
  const rows = await query(
    `SELECT ${g.key} AS gid, ${g.label} AS glabel, ${g.module} AS gmodule, y.state, COUNT(*) AS n, SUM(COALESCE(y.breach_min, 0)) AS breach
     FROM ${y.sql} WHERE ${n.sql}${by === "priority" ? " AND y.priority IS NOT NULL" : ""} GROUP BY gid, glabel, gmodule, y.state`,
    [...y.params, ...n.params],
  );
  const map = new Map<string, SlaGroupRow>();
  for (const row of rows) {
    const mod = row.gmodule ? (String(row.gmodule) as SlaModule) : null;
    const key = `${mod ?? ""}:${row.gid}:${row.glabel}`;
    const entry = map.get(key) ?? { key, id: by === "department" || by === "employee" ? num(row.gid) : null, module: mod, label: String(row.glabel), counts: emptyCounts(), breachMinutes: 0 };
    entry.counts[String(row.state) as SlaState] += num(row.n);
    entry.breachMinutes += num(row.breach);
    map.set(key, entry);
  }
  return [...map.values()];
}

// ---- Monthly (SLA Trends) --------------------------------------------------------------------
export interface SlaMonth {
  month: string;
  within: number | null; // null: before the module's first record (not enough history)
  late: number | null;
}
export interface SlaMonthly {
  months: string[];
  window: { from: string; to: string };
  series: Partial<Record<SlaModule, SlaMonth[]>>;
}
const SINCE: Record<SlaModule, string> = { approvals: MODULE_SINCE.approvals, tasks: MODULE_SINCE.tasks, tickets: MODULE_SINCE.tickets, meetings: MODULE_SINCE.meetings };

// Twelve India months ending with the period's last month (Executive Trends' window): the
// records DONE in each month (met or late), by each module's own period date.
export async function loadSlaMonthly(context: SlaContext, narrowing: SlaNarrowing = narrowingOf(context)): Promise<SlaMonthly> {
  const window = trendWindow(context.period.to, indiaToday(context.now));
  const union = slaUnion(context, window);
  const series: Partial<Record<SlaModule, SlaMonth[]>> = {};
  const counts = new Map<string, { within: number; late: number }>();
  if (union) {
    const y = enriched(union);
    const n = narrowSql(narrowing);
    const rows = await query(
      `SELECT y.module, DATE_FORMAT(DATE_ADD(y.basis_at, INTERVAL 330 MINUTE), '%Y-%m') AS month, SUM(y.state = 'WITHIN') AS within_n, SUM(y.state = 'LATE') AS late_n
       FROM ${y.sql} WHERE ${n.sql} AND y.state IN ('WITHIN', 'LATE') GROUP BY y.module, month`,
      [...y.params, ...n.params],
    );
    for (const row of rows) counts.set(`${row.module}:${row.month}`, { within: num(row.within_n), late: num(row.late_n) });
  }
  for (const mod of context.modules) {
    if (context.query.module && context.query.module !== mod) continue;
    series[mod] = window.months.map((month) => {
      if (!monthHasHistory(month, SINCE[mod])) return { month, within: null, late: null };
      const found = counts.get(`${mod}:${month}`);
      return { month, within: found?.within ?? 0, late: found?.late ?? 0 };
    });
  }
  return { months: window.months, window: { from: window.from, to: window.to }, series };
}

// ---- Breach Register (server-side pages) ------------------------------------------------------
export interface SlaRow {
  module: SlaModule;
  recordId: number;
  linkId: number;
  ref: string;
  title: string;
  personId: number | null;
  person: string | null;
  departmentId: number;
  department: string | null;
  priority: string | null;
  dueAt: Date | null;
  doneAt: Date | null;
  state: SlaState;
  recordStatus: string;
  breachMinutes: number | null;
  severity: Severity | null;
}
const SORT_SQL: Record<SlaSort, string> = {
  ref: "y.ref",
  module: "y.module",
  title: "y.title",
  department: "y.dept_name",
  person: "y.person_name",
  priority: "y.priority",
  due: "y.due_at",
  done: "y.done_at",
  breach: "y.breach_min",
  severity: "FIELD(y.severity, 'low', 'medium', 'high')",
  state: `FIELD(y.state, ${SLA_STATES.map((state) => `'${state}'`).join(", ")})`,
};
export const isSlaSort = (value: string | null): value is SlaSort => (SLA_SORTS as readonly string[]).includes(value ?? "");

export async function slaRegister(context: SlaContext, options: { view: SlaView; narrowing: SlaNarrowing; sort: SlaSort | null; dir: "asc" | "desc"; offset: number; limit: number }): Promise<{ rows: SlaRow[]; total: number }> {
  const union = slaUnion(context);
  if (!union) return { rows: [], total: 0 };
  const y = enriched(union);
  const n = narrowSql({ ...options.narrowing, states: SLA_VIEW_STATES[options.view] });
  const dir = options.dir === "desc" ? "DESC" : "ASC";
  // Default: the longest breach first, then the earliest due. Module + record id keep pages stable.
  const order = options.sort ? `${SORT_SQL[options.sort]} ${dir}, y.module ${dir}, y.record_id ${dir}` : "y.breach_min IS NULL, y.breach_min DESC, y.due_at ASC, y.module ASC, y.record_id ASC";
  const [[count], rows] = await Promise.all([
    query(`SELECT COUNT(*) AS n FROM ${y.sql} WHERE ${n.sql}`, [...y.params, ...n.params]),
    query(`SELECT y.* FROM ${y.sql} WHERE ${n.sql} ORDER BY ${order} LIMIT ? OFFSET ?`, [...y.params, ...n.params, options.limit, options.offset]),
  ]);
  return {
    total: num(count?.n),
    rows: rows.map((row) => ({
      module: String(row.module) as SlaModule,
      recordId: num(row.record_id),
      linkId: num(row.link_id),
      ref: String(row.ref),
      title: String(row.title ?? ""),
      personId: orNull(row.person_id),
      person: str(row.person_name),
      departmentId: num(row.dept_id),
      department: str(row.dept_name),
      priority: str(row.priority),
      dueAt: dateOrNull(row.due_at),
      doneAt: dateOrNull(row.done_at),
      state: String(row.state) as SlaState,
      recordStatus: String(row.record_status ?? ""),
      breachMinutes: orNull(row.breach_min),
      severity: (str(row.severity) as Severity | null) ?? null,
    })),
  };
}

export interface SlaRegisterPage {
  rows: SlaRow[];
  page: PageInfo;
}
export async function loadBreachRegister(context: SlaContext, size: number = context.query.size, page: number = context.query.page): Promise<SlaRegisterPage> {
  const { query: q } = context;
  const base = { view: q.view, narrowing: narrowingOf(context, true), sort: isSlaSort(q.sort) ? q.sort : null, dir: q.dir };
  let result = await slaRegister(context, { ...base, offset: (page - 1) * size, limit: size });
  let info = pageInfo(result.total, page, size);
  if (result.total > 0 && result.rows.length === 0 && info.page !== page) {
    result = await slaRegister(context, { ...base, offset: info.offset, limit: size });
    info = pageInfo(result.total, info.page, size);
  }
  return { rows: result.rows, page: info };
}

// ---- Filter choices: only the departments and people that appear in the scope's records --------
export interface SlaChoices {
  departments: { id: number; name: string }[];
  people: { id: number; name: string }[];
}
export async function loadSlaChoices(context: SlaContext): Promise<SlaChoices> {
  const union = slaUnion(context, context.period, null);
  if (!union) return { departments: [], people: [] };
  const [departments, people] = await Promise.all([
    query(`SELECT DISTINCT x.dept_id AS id, COALESCE(x.dept_name, 'No department') AS name FROM (${union.sql}) x ORDER BY name LIMIT 300`, union.params),
    query(`SELECT DISTINCT x.person_id AS id, x.person_name AS name FROM (${union.sql}) x WHERE x.person_id IS NOT NULL ORDER BY name LIMIT 1000`, union.params),
  ]);
  return { departments: departments.map((row) => ({ id: num(row.id), name: String(row.name) })), people: people.map((row) => ({ id: num(row.id), name: String(row.name) })) };
}

// ---- Page loaders ------------------------------------------------------------------------------
export interface SlaOverview {
  now: Partial<Record<SlaModule, ModuleSla>>;
  before: Partial<Record<SlaModule, ModuleSla>>;
  departments: SlaGroupRow[];
}
export async function loadSlaOverview(context: SlaContext): Promise<SlaOverview> {
  const [now, before, departments] = await Promise.all([loadSlaCounts(context), loadSlaCounts(context, context.previous), loadSlaGroups(context, "department")]);
  return { now, before, departments };
}

export async function loadSlaTrends(context: SlaContext): Promise<{ monthly: SlaMonthly; groups: SlaGroupRow[] }> {
  const [monthly, groups] = await Promise.all([loadSlaMonthly(context), loadSlaGroups(context, context.query.compare)]);
  return { monthly, groups };
}
