import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { likeEscape } from "@/server/search/filters";
import { where, type AnalyticsFilter } from "@/lib/db/repositories/analytics.repository";
import { drillCondition, type DrillKind } from "@/lib/db/repositories/analytics-more.repository";
import type { Scope, Viewer } from "@/server/analytics/scope";
import { median } from "@/server/analytics/semantics";
import { decisionBand, DECISION_BANDS, type DecisionBandKey } from "@/server/analytics/modules/approvals/rules";
import type { ApprovalRegisterSort, ApprovalView } from "@/server/analytics/modules/approvals/spec";

// v1.102.0 (D-544, D-545; owner's Analytics brief §7 "02 Approval Analytics",
// Stage 1 audit §3 02): the SQL the new Approval Analytics tabs add on top of
// analytics.repository.ts / analytics-more.repository.ts (whose loaders the
// Overview, Response Times and Where Requests Wait tabs keep using unchanged).
// Every query goes through the same where() (scope from the viewer's own
// scopes, deleted requests never counted, the board's filters only narrow).
type Row = RowDataPacket & Record<string, unknown>;
const n = (value: unknown) => Number(value ?? 0);
const orNull = (value: unknown) => (value === null || value === undefined ? null : Number(value));
const round1 = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);
const INDIA_DATE = (column: string) => `DATE(DATE_ADD(${column}, INTERVAL 330 MINUTE))`;
const JOINS = `FROM approval_requests r
  JOIN workflow_versions v ON v.id = r.workflow_version_id
  JOIN workflow_definitions w ON w.id = v.workflow_id
  JOIN users rq ON rq.id = r.requester_id`;
const TASK_JOINS = `FROM approval_tasks t JOIN approval_requests r ON r.id = t.request_id
  JOIN workflow_versions v ON v.id = r.workflow_version_id JOIN workflow_definitions w ON w.id = v.workflow_id JOIN users rq ON rq.id = r.requester_id`;
const DECIDED = "t.task_type = 'APPROVAL' AND t.status IN ('APPROVED', 'REJECTED', 'CHANGES_REQUESTED') AND t.decided_at IS NOT NULL";
const ROW_LIMIT = 20000;

async function rowsOf(sql: string, params: unknown[], db: Queryable = getDbPool()): Promise<Row[]> {
  const [rows] = await db.query<Row[]>(sql, params);
  return rows;
}

// ---- Register views -----------------------------------------------------------------
// The existing drill-down kinds (B01) plus three the new KPIs need:
//  - decided: approved or rejected, closed in the period (turnaround figures);
//  - reworked: decided in the period and sent back at least once (rework rate);
//  - all: every request in the scope and filters, whenever raised.
export function viewCondition(view: ApprovalView, scope: Scope, viewer: Viewer, filter: AnalyticsFilter): { sql: string; params: unknown[] } {
  const w = where(scope, viewer, filter);
  const period = [filter.period.from, filter.period.to];
  const decidedIn = `${w.sql} AND r.status IN ('APPROVED', 'REJECTED') AND r.closed_at IS NOT NULL AND ${INDIA_DATE("r.closed_at")} BETWEEN ? AND ?`;
  switch (view) {
    case "decided":
      return { sql: decidedIn, params: [...w.params, ...period] };
    case "reworked":
      return { sql: `${decidedIn} AND (r.round > 1 OR EXISTS (SELECT 1 FROM approval_tasks x WHERE x.request_id = r.id AND x.status = 'CHANGES_REQUESTED'))`, params: [...w.params, ...period] };
    case "all":
      return w;
    // v1.113.0 (D-656): the pending approvals matrix (Approval Management): in progress or on hold now.
    case "pending_all":
      return { sql: `${w.sql} AND r.status IN ('IN_PROGRESS', 'ON_HOLD')`, params: w.params };
    default:
      return drillCondition(view as DrillKind, scope, viewer, filter);
  }
}

export interface ApprovalRegisterRow {
  id: number;
  requestNo: string;
  title: string;
  workflowName: string;
  requesterName: string;
  departmentName: string | null;
  status: string;
  submittedAt: Date;
  closedAt: Date | null;
  currentStep: string | null; // the pending steps (several when parallel)
  currentApprovers: string | null;
  stepDueAt: Date | null; // the earliest due time of the pending tasks ("Current step due")
  ageHours: number; // open: now − raised; closed: closed − raised
}

// The pending work of a request, worked out once per row (open requests only).
const PENDING = "t2.request_id = r.id AND t2.status = 'PENDING' AND r.status IN ('IN_PROGRESS', 'ON_HOLD')";
const STEP = `(SELECT GROUP_CONCAT(DISTINCT t2.node_label ORDER BY t2.node_label SEPARATOR ', ') FROM approval_tasks t2 WHERE ${PENDING})`;
const APPROVERS = `(SELECT GROUP_CONCAT(DISTINCT u2.name ORDER BY u2.name SEPARATOR ', ') FROM approval_tasks t2 JOIN users u2 ON u2.id = t2.approver_id WHERE ${PENDING})`;
const STEP_DUE = `(SELECT MIN(t2.due_at) FROM approval_tasks t2 WHERE ${PENDING})`;
const AGE = "TIMESTAMPDIFF(MINUTE, r.submitted_at, COALESCE(r.closed_at, UTC_TIMESTAMP())) / 60";

const REGISTER_SORT: Record<ApprovalRegisterSort, string> = {
  request: "r.request_no",
  title: "r.title",
  type: "w.name",
  raiser: "rq.name",
  department: "d.name",
  raised: "r.submitted_at",
  status: "r.status",
  approver: "current_approvers",
  step: "current_step",
  ageing: "age_hours",
  due: "step_due_at",
  closed: "r.closed_at",
};

export interface ApprovalRegisterOptions {
  view: ApprovalView;
  q: string;
  sort: ApprovalRegisterSort | null;
  dir: "asc" | "desc";
  offset: number;
  limit: number;
}

export async function approvalRegister(scope: Scope, viewer: Viewer, filter: AnalyticsFilter, options: ApprovalRegisterOptions, db: Queryable = getDbPool()): Promise<{ rows: ApprovalRegisterRow[]; total: number }> {
  const condition = viewCondition(options.view, scope, viewer, filter);
  const parts = ["r.deleted_at IS NULL", condition.sql];
  const params = [...condition.params];
  if (options.q) {
    parts.push("(r.request_no LIKE ? OR r.title LIKE ? OR rq.name LIKE ?)");
    params.push(likeEscape(options.q), likeEscape(options.q), likeEscape(options.q));
  }
  const from = `${JOINS} LEFT JOIN departments d ON d.id = rq.department_id WHERE ${parts.join(" AND ")}`;
  const dir = options.dir === "desc" ? "DESC" : "ASC";
  // Default: the newest first. The request id breaks ties, so pages never overlap.
  const order = options.sort ? `${REGISTER_SORT[options.sort]} ${dir}, r.id ${dir}` : "r.submitted_at DESC, r.id DESC";
  const [[count], rows] = await Promise.all([
    rowsOf(`SELECT COUNT(*) AS n ${from}`, params, db),
    rowsOf(
      `SELECT r.id, r.request_no, r.title, w.name AS workflow_name, rq.name AS requester_name, d.name AS department_name, r.status, r.submitted_at, r.closed_at,
              ${STEP} AS current_step, ${APPROVERS} AS current_approvers, ${STEP_DUE} AS step_due_at, ${AGE} AS age_hours
       ${from} ORDER BY ${order} LIMIT ? OFFSET ?`,
      [...params, options.limit, options.offset],
      db,
    ),
  ]);
  return {
    total: n(count?.n),
    rows: rows.map((row) => ({
      id: n(row.id),
      requestNo: String(row.request_no),
      title: String(row.title),
      workflowName: String(row.workflow_name),
      requesterName: String(row.requester_name),
      departmentName: row.department_name === null || row.department_name === undefined ? null : String(row.department_name),
      status: String(row.status),
      submittedAt: row.submitted_at as Date,
      closedAt: (row.closed_at as Date | null) ?? null,
      currentStep: (row.current_step as string | null) ?? null,
      currentApprovers: (row.current_approvers as string | null) ?? null,
      stepDueAt: (row.step_due_at as Date | null) ?? null,
      ageHours: Math.max(0, n(row.age_hours)),
    })),
  };
}

// ---- Overview: the period's cohort and the Funnel -------------------------------------
// Of the requests raised in the period: how many, how many withdrawn, how many
// decided (approved or rejected) and approved by now. Completion rate = decided ÷
// (raised − withdrawn): the same rule as the Executive "Approval completion".
export interface Cohort {
  raised: number;
  withdrawn: number;
  decided: number;
  approved: number;
  open: number;
  completionRate: number | null;
}
export async function loadCohort(scope: Scope, viewer: Viewer, filter: AnalyticsFilter, period = filter.period, db: Queryable = getDbPool()): Promise<Cohort> {
  const w = where(scope, viewer, filter);
  const [row] = await rowsOf(
    `SELECT COUNT(*) AS raised, SUM(r.status = 'CANCELLED') AS withdrawn, SUM(r.status IN ('APPROVED', 'REJECTED')) AS decided, SUM(r.status = 'APPROVED') AS approved,
            SUM(r.status IN ('IN_PROGRESS', 'ON_HOLD', 'CHANGES_REQUIRED')) AS open_n
     ${JOINS} WHERE ${w.sql} AND ${INDIA_DATE("r.submitted_at")} BETWEEN ? AND ?`,
    [...w.params, period.from, period.to],
    db,
  );
  const raised = n(row?.raised);
  const withdrawn = n(row?.withdrawn);
  const decided = n(row?.decided);
  return { raised, withdrawn, decided, approved: n(row?.approved), open: n(row?.open_n), completionRate: raised - withdrawn > 0 ? Math.round((decided / (raised - withdrawn)) * 1000) / 10 : null };
}

// ---- Response Times --------------------------------------------------------------------
// Approval decisions (approve, reject, send back) made in the period: the
// calendar hours from the task reaching the approver to the decision.
export interface DecisionTimes {
  count: number;
  medianHours: number | null;
  bands: Record<DecisionBandKey, number>;
}
export async function loadDecisionTimes(scope: Scope, viewer: Viewer, filter: AnalyticsFilter, period = filter.period, db: Queryable = getDbPool()): Promise<DecisionTimes> {
  const t = where(scope, viewer, filter, "task");
  const rows = await rowsOf(
    `SELECT TIMESTAMPDIFF(MINUTE, t.created_at, t.decided_at) AS minutes ${TASK_JOINS} WHERE ${t.sql} AND ${DECIDED} AND ${INDIA_DATE("t.decided_at")} BETWEEN ? AND ? LIMIT ${ROW_LIMIT}`,
    [...t.params, period.from, period.to],
    db,
  );
  const minutes = rows.map((row) => Math.max(0, n(row.minutes)));
  const bands = Object.fromEntries(DECISION_BANDS.map((band) => [band.key, 0])) as Record<DecisionBandKey, number>;
  for (const value of minutes) bands[decisionBand(value / 60)] += 1;
  const mid = median(minutes);
  return { count: minutes.length, medianHours: mid === null ? null : round1(mid / 60), bands };
}

// Time on hold (D-550): every hold or question that ended in the period, from
// the request's history (RESUMED / INFO_ANSWERED carry when the hold began).
// Holds recorded without that time (before it was stored) are not counted.
export interface HoldTimes {
  holds: number;
  avgHours: number | null;
  totalHours: number;
}
export async function loadHoldTimes(scope: Scope, viewer: Viewer, filter: AnalyticsFilter, period = filter.period, db: Queryable = getDbPool()): Promise<HoldTimes> {
  const w = where(scope, viewer, filter);
  const [row] = await rowsOf(
    `SELECT COUNT(*) AS holds, AVG(h.minutes) / 60 AS avg_hours, SUM(h.minutes) / 60 AS total_hours FROM (
       SELECT TIMESTAMPDIFF(MINUTE, STR_TO_DATE(LEFT(JSON_UNQUOTE(JSON_EXTRACT(e.payload_json, '$.heldSince')), 19), '%Y-%m-%dT%H:%i:%s'), e.created_at) AS minutes
       FROM approval_events e JOIN approval_requests r ON r.id = e.request_id
       JOIN workflow_versions v ON v.id = r.workflow_version_id JOIN workflow_definitions w ON w.id = v.workflow_id JOIN users rq ON rq.id = r.requester_id
       WHERE ${w.sql} AND e.event_type IN ('RESUMED', 'INFO_ANSWERED') AND JSON_EXTRACT(e.payload_json, '$.heldSince') IS NOT NULL
         AND ${INDIA_DATE("e.created_at")} BETWEEN ? AND ?) h WHERE h.minutes IS NOT NULL AND h.minutes >= 0`,
    [...w.params, period.from, period.to],
    db,
  );
  return { holds: n(row?.holds), avgHours: round1(orNull(row?.avg_hours)), totalHours: round1(orNull(row?.total_hours)) ?? 0 };
}

// Decision times by the raiser's department (team, department and organisation scopes).
export interface DepartmentResponse {
  id: number | null;
  name: string;
  decisions: number;
  avgHours: number | null;
  onTimeRate: number | null;
  timed: number;
}
export async function loadDepartmentResponse(scope: Scope, viewer: Viewer, filter: AnalyticsFilter, db: Queryable = getDbPool()): Promise<DepartmentResponse[]> {
  const t = where(scope, viewer, filter, "task");
  const rows = await rowsOf(
    `SELECT d.id, COALESCE(d.name, 'No department') AS name, COUNT(*) AS decisions, AVG(TIMESTAMPDIFF(MINUTE, t.created_at, t.decided_at)) / 60 AS avg_hours,
            SUM(t.due_at IS NOT NULL AND t.decided_at <= t.due_at) AS on_time, SUM(t.due_at IS NOT NULL) AS timed
     ${TASK_JOINS} LEFT JOIN departments d ON d.id = rq.department_id
     WHERE ${t.sql} AND ${DECIDED} AND ${INDIA_DATE("t.decided_at")} BETWEEN ? AND ?
     GROUP BY d.id, d.name ORDER BY decisions DESC LIMIT 40`,
    [...t.params, filter.period.from, filter.period.to],
    db,
  );
  return rows.map((row) => ({ id: orNull(row.id), name: String(row.name), decisions: n(row.decisions), avgHours: round1(orNull(row.avg_hours)), timed: n(row.timed), onTimeRate: n(row.timed) > 0 ? Math.round((n(row.on_time) / n(row.timed)) * 1000) / 10 : null }));
}

// ---- Approver Performance --------------------------------------------------------------
// One row per approver with a decision in the period or a task waiting now.
// Decisions count by decision date; pending and overdue are now (requests in
// progress); times are calendar hours; SLA compliance is decided by the due
// time ÷ decisions on steps with a response time (working hours).
export interface ApproverRow {
  id: number;
  name: string;
  department: string | null;
  decisions: number;
  approved: number;
  rejected: number;
  sentBack: number;
  pending: number;
  overdue: number;
  avgHours: number | null;
  medianHours: number | null;
  onTimeRate: number | null;
  timed: number;
}
export const APPROVER_ROW_LIMIT = 500;

export async function loadApproverPerformance(scope: Scope, viewer: Viewer, filter: AnalyticsFilter, db: Queryable = getDbPool()): Promise<{ rows: ApproverRow[]; truncated: boolean }> {
  if (scope.kind === "MINE" || scope.kind === "TASKS") return { rows: [], truncated: false };
  const t = where(scope, viewer, filter, "task");
  const period = [filter.period.from, filter.period.to];
  const inPeriod = `t.decided_at IS NOT NULL AND ${INDIA_DATE("t.decided_at")} BETWEEN ? AND ?`;
  const [rows, times] = await Promise.all([
    rowsOf(
      `SELECT u.id, u.name, ud.name AS department,
              SUM(${DECIDED} AND ${inPeriod}) AS decisions,
              SUM(t.task_type = 'APPROVAL' AND t.status = 'APPROVED' AND ${inPeriod}) AS approved,
              SUM(t.task_type = 'APPROVAL' AND t.status = 'REJECTED' AND ${inPeriod}) AS rejected,
              SUM(t.task_type = 'APPROVAL' AND t.status = 'CHANGES_REQUESTED' AND ${inPeriod}) AS sent_back,
              SUM(t.task_type = 'APPROVAL' AND t.status = 'PENDING' AND r.status = 'IN_PROGRESS') AS pending,
              SUM(t.task_type = 'APPROVAL' AND t.status = 'PENDING' AND r.status = 'IN_PROGRESS' AND t.due_at < CURRENT_TIMESTAMP) AS overdue,
              AVG(CASE WHEN ${DECIDED} AND ${inPeriod} THEN TIMESTAMPDIFF(MINUTE, t.created_at, t.decided_at) / 60 END) AS avg_hours,
              SUM(${DECIDED} AND ${inPeriod} AND t.due_at IS NOT NULL AND t.decided_at <= t.due_at) AS on_time,
              SUM(${DECIDED} AND ${inPeriod} AND t.due_at IS NOT NULL) AS timed
       ${TASK_JOINS} JOIN users u ON u.id = t.approver_id LEFT JOIN departments ud ON ud.id = u.department_id
       WHERE ${t.sql}
       GROUP BY u.id, u.name, ud.name HAVING decisions > 0 OR pending > 0
       ORDER BY decisions DESC, pending DESC, u.id LIMIT ${APPROVER_ROW_LIMIT + 1}`,
      [...period, ...period, ...period, ...period, ...period, ...period, ...period, ...t.params],
      db,
    ),
    rowsOf(`SELECT t.approver_id AS id, TIMESTAMPDIFF(MINUTE, t.created_at, t.decided_at) AS minutes ${TASK_JOINS} WHERE ${t.sql} AND ${DECIDED} AND ${inPeriod} LIMIT ${ROW_LIMIT}`, [...t.params, ...period], db),
  ]);
  const byApprover = new Map<number, number[]>();
  for (const row of times) {
    const list = byApprover.get(n(row.id)) ?? [];
    list.push(Math.max(0, n(row.minutes)));
    byApprover.set(n(row.id), list);
  }
  return {
    truncated: rows.length > APPROVER_ROW_LIMIT,
    rows: rows.slice(0, APPROVER_ROW_LIMIT).map((row) => {
      const mid = median(byApprover.get(n(row.id)) ?? []);
      return {
        id: n(row.id),
        name: String(row.name),
        department: (row.department as string | null) ?? null,
        decisions: n(row.decisions),
        approved: n(row.approved),
        rejected: n(row.rejected),
        sentBack: n(row.sent_back),
        pending: n(row.pending),
        overdue: n(row.overdue),
        avgHours: round1(orNull(row.avg_hours)),
        medianHours: mid === null ? null : round1(mid / 60),
        timed: n(row.timed),
        onTimeRate: n(row.timed) > 0 ? Math.round((n(row.on_time) / n(row.timed)) * 1000) / 10 : null,
      };
    }),
  };
}

// ---- By department (v1.104.0, D-571: Executive Intelligence) ---------------------------------
// The Request Register's own view conditions (viewCondition), counted by the
// raiser's department in one query per view, so a department's figure on the
// Executive pages is exactly the register total of that view with the
// department filter (requests count by the raiser's department, as on the
// Approval Analytics pages). `raised` also carries the cohort of loadCohort
// (withdrawn, decided) for the completion rate. 0 = the raiser has no department.
export interface ApprovalDepartmentCounts {
  raised: number;
  withdrawn: number; // of those raised in the period
  cohortDecided: number; // of those raised in the period, approved or rejected now
  decided: number; // approved or rejected in the period (view decided)
  open: number;
  overdue: number;
  completionRate: number | null; // loadCohort's rule: decided ÷ (raised − withdrawn)
}
export async function approvalCountsByDepartment(scope: Scope, viewer: Viewer, filter: AnalyticsFilter, db: Queryable = getDbPool()): Promise<Map<number, ApprovalDepartmentCounts>> {
  return approvalCountsBy(scope, viewer, filter, "department", db);
}
// v1.105.0 (D-579, People & Departments): the same counts by the raiser (person),
// so a person's "requests raised / open / overdue" is exactly the Request
// Register total with the raiser filter (`raiser`, analytics.repository where()).
export type ApprovalCountGroup = "department" | "raiser";
export async function approvalCountsBy(scope: Scope, viewer: Viewer, filter: AnalyticsFilter, group: ApprovalCountGroup, db: Queryable = getDbPool()): Promise<Map<number, ApprovalDepartmentCounts>> {
  const key = group === "raiser" ? "r.requester_id" : "COALESCE(rq.department_id, 0)";
  const by = async (view: ApprovalView, extra = "") => {
    const c = viewCondition(view, scope, viewer, filter);
    return rowsOf(`SELECT ${key} AS dept, COUNT(*) AS n${extra} ${JOINS} WHERE r.deleted_at IS NULL AND ${c.sql} GROUP BY dept`, c.params, db);
  };
  const [raised, decided, open, overdue] = await Promise.all([
    by("raised", ", SUM(r.status = 'CANCELLED') AS withdrawn, SUM(r.status IN ('APPROVED', 'REJECTED')) AS cohort_decided"),
    by("decided"),
    by("open"),
    by("overdue"),
  ]);
  const out = new Map<number, ApprovalDepartmentCounts>();
  const get = (dept: number) => {
    let row = out.get(dept);
    if (!row) {
      row = { raised: 0, withdrawn: 0, cohortDecided: 0, decided: 0, open: 0, overdue: 0, completionRate: null };
      out.set(dept, row);
    }
    return row;
  };
  for (const row of raised) Object.assign(get(n(row.dept)), { raised: n(row.n), withdrawn: n(row.withdrawn), cohortDecided: n(row.cohort_decided) });
  for (const row of decided) get(n(row.dept)).decided = n(row.n);
  for (const row of open) get(n(row.dept)).open = n(row.n);
  for (const row of overdue) get(n(row.dept)).overdue = n(row.n);
  for (const row of out.values()) row.completionRate = row.raised - row.withdrawn > 0 ? Math.round((row.cohortDecided / (row.raised - row.withdrawn)) * 1000) / 10 : null;
  return out;
}
