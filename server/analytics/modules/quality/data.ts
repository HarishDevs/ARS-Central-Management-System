import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { likeEscape } from "@/server/search/filters";
import { qualityChecks, type QualityCheck } from "@/lib/db/repositories/analytics-center.repository";
import type { Viewer } from "@/server/analytics/scope";
import { bucketKey, buckets, grainFor, indiaToday, type Grain, type Period } from "@/server/analytics/periods";
import { analyticsContext, istEnd, istStart, type AnalyticsContext } from "@/server/analytics/core/context";
import { loadPagedRegister, type RegisterPage } from "@/server/analytics/core/register";
import { monthsEnding } from "@/server/analytics/modules/executive/spec";
import { lastDetection } from "@/server/analytics/modules/quality/detect";
import { qualityAssignees } from "@/server/analytics/modules/quality/service";
import {
  canAct,
  canUseQuality,
  CHECK_SEVERITY,
  ISSUE_ACTIONS,
  isCheckKey,
  QUALITY_QUERY_SPEC,
  recordPath,
  SEVERITIES,
  statusesOf,
  type IssueAction,
  type IssueEvent,
  type IssueSort,
  type IssueStatus,
  type QualityQuery,
  type Severity,
} from "@/server/analytics/modules/quality/spec";

// v1.106.0 (D-604..D-609; owner's Analytics brief §7 "10 Data Quality
// Management"): what the Data Quality module loads, page by page. The live
// counts are the 14 checks themselves (qualityChecks, unchanged); everything
// else reads the issue register (dq_issues, dq_issue_events, migration M1)
// that the detection run keeps in line with those checks. Data Quality is an
// organisation-wide board (the IT team's, as before, D-607): the scope is
// always Whole organisation and the loaders answer nothing to anyone else.
type Query = Record<string, string | undefined>;
type Row = RowDataPacket & Record<string, unknown>;
const num = (value: unknown) => Number(value ?? 0);
const date = (value: unknown) => (value === null || value === undefined ? null : new Date(value as string | Date));

async function rowsOf(sql: string, params: unknown[]): Promise<Row[]> {
  const [rows] = await getDbPool().query<Row[]>(sql, params);
  return rows;
}

export interface QualityContext extends AnalyticsContext<QualityQuery> {
  viewer: Viewer;
  allowed: boolean;
  global: Query;
}

export async function qualityContext(viewer: Viewer, raw: Query, now = new Date()): Promise<QualityContext> {
  const base = await analyticsContext<QualityQuery>(viewer, { ...raw, scope: "ORGANISATION" }, QUALITY_QUERY_SPEC, now);
  const allowed = canUseQuality(base.scopes.map((scope) => scope.kind)) && base.scope.kind === "ORGANISATION";
  const global: Query = {
    period: base.period.key,
    from: base.period.key === "custom" ? base.period.from : undefined,
    to: base.period.key === "custom" ? base.period.to : undefined,
    compare: base.compare === "LAST_YEAR" ? "LAST_YEAR" : undefined,
  };
  return { ...base, viewer, allowed, global };
}

// ---- The issue filter (register, drill-downs, export) ---------------------------------------
const JOINS = "FROM dq_issues d LEFT JOIN users au ON au.id = d.assigned_to LEFT JOIN departments dp ON dp.id = d.department_id";
const SORT_SQL: Record<IssueSort, string> = {
  id: "d.id",
  check: "d.check_key",
  module: "d.module",
  record: "d.entity_ref",
  department: "dp.name",
  severity: "FIELD(d.severity, 'CRITICAL', 'HIGH', 'MEDIUM', 'LOW')",
  detected: "d.detected_at",
  assignee: "au.name",
  status: "FIELD(d.status, 'OPEN', 'REOPENED', 'FIXED', 'VERIFIED')",
  resolved: "d.fixed_at",
};

export function issueCondition(query: Pick<QualityQuery, "check" | "module" | "severity" | "status" | "dview" | "departmentId" | "assigneeId" | "q">, period: Pick<Period, "from" | "to">): { sql: string; params: unknown[] } {
  const parts: string[] = ["d.status IN (?)"];
  const params: unknown[] = [statusesOf(query.status)];
  if (query.check) {
    parts.push("d.check_key = ?");
    params.push(query.check);
  }
  if (query.module) {
    parts.push("d.module = ?");
    params.push(query.module);
  }
  if (query.severity) {
    parts.push("d.severity = ?");
    params.push(query.severity);
  }
  if (query.departmentId === 0) parts.push("d.department_id IS NULL");
  else if (query.departmentId !== null) {
    parts.push("d.department_id = ?");
    params.push(query.departmentId);
  }
  if (query.assigneeId === 0) parts.push("d.assigned_to IS NULL");
  else if (query.assigneeId !== null) {
    parts.push("d.assigned_to = ?");
    params.push(query.assigneeId);
  }
  if (query.dview !== "now") {
    const column = query.dview === "detected" ? "d.detected_at" : query.dview === "fixed" ? "d.fixed_at" : "d.verified_at";
    parts.push(`${column} >= ? AND ${column} < ?`);
    params.push(istStart(period.from), istEnd(period.to));
  }
  if (query.q) {
    const like = likeEscape(query.q);
    parts.push("(d.entity_ref LIKE ? OR d.entity_title LIKE ? OR au.name LIKE ? OR dp.name LIKE ? OR CAST(d.id AS CHAR) = ?)");
    params.push(like, like, like, like, query.q.replace(/^DQ-?/i, ""));
  }
  return { sql: parts.join(" AND "), params };
}

export interface IssueRow {
  id: number;
  check: string;
  module: string;
  entity: string;
  entityId: number;
  ref: string;
  title: string | null;
  path: string;
  department: string | null;
  departmentId: number | null;
  severity: Severity;
  status: IssueStatus;
  assignee: string | null;
  assigneeId: number | null;
  detectedAt: Date;
  lastSeenAt: Date;
  fixedAt: Date | null;
  fixedBy: string | null;
  fixedById: number | null;
  verifiedAt: Date | null;
  verifiedBy: string | null;
  reopenCount: number;
  version: number;
}

const ISSUE_COLUMNS = `d.id, d.check_key, d.module, d.entity_type, d.entity_id, d.entity_ref, d.entity_title, d.department_id, dp.name AS department, d.severity, d.status, d.assigned_to, au.name AS assignee,
  d.detected_at, d.last_seen_at, d.fixed_at, d.fixed_by, (SELECT fu.name FROM users fu WHERE fu.id = d.fixed_by) AS fixed_by_name, d.verified_at, (SELECT vu.name FROM users vu WHERE vu.id = d.verified_by) AS verified_by_name, d.reopen_count, d.row_version`;

const issueOf = (row: Row): IssueRow => ({
  id: num(row.id),
  check: String(row.check_key),
  module: String(row.module),
  entity: String(row.entity_type),
  entityId: num(row.entity_id),
  ref: String(row.entity_ref),
  title: row.entity_title === null ? null : String(row.entity_title),
  path: recordPath(String(row.entity_type), num(row.entity_id)),
  department: row.department === null ? null : String(row.department),
  departmentId: row.department_id === null ? null : num(row.department_id),
  severity: row.severity as Severity,
  status: row.status as IssueStatus,
  assignee: row.assignee === null ? null : String(row.assignee),
  assigneeId: row.assigned_to === null ? null : num(row.assigned_to),
  detectedAt: date(row.detected_at)!,
  lastSeenAt: date(row.last_seen_at)!,
  fixedAt: date(row.fixed_at),
  fixedBy: row.fixed_by_name === null ? null : String(row.fixed_by_name),
  fixedById: row.fixed_by === null ? null : num(row.fixed_by),
  verifiedAt: date(row.verified_at),
  verifiedBy: row.verified_by_name === null ? null : String(row.verified_by_name),
  reopenCount: num(row.reopen_count),
  version: num(row.row_version),
});

export async function loadIssueRegister(context: QualityContext, size: number = context.query.size, page: number = context.query.page): Promise<RegisterPage<IssueRow>> {
  if (!context.allowed) return { rows: [], page: { page: 1, pages: 1, offset: 0, first: 0, last: 0, total: 0 } };
  const { query, period } = context;
  const c = issueCondition(query, period);
  const order = query.sort ? `${SORT_SQL[query.sort]} ${query.dir === "desc" ? "DESC" : "ASC"}, d.id DESC` : "FIELD(d.severity, 'CRITICAL', 'HIGH', 'MEDIUM', 'LOW'), d.detected_at DESC, d.id DESC";
  return loadPagedRegister(async (offset, limit) => {
    const [count, rows] = await Promise.all([rowsOf(`SELECT COUNT(*) AS n ${JOINS} WHERE ${c.sql}`, c.params), rowsOf(`SELECT ${ISSUE_COLUMNS} ${JOINS} WHERE ${c.sql} ORDER BY ${order} LIMIT ? OFFSET ?`, [...c.params, limit, offset])]);
    return { total: num(count[0]?.n), rows: rows.map(issueOf) };
  }, page, size);
}

// ---- Quality Overview ------------------------------------------------------------------------
export interface CheckRow extends QualityCheck {
  severity: Severity;
  openIssues: number; // Open + Reopened issues of this check (= count right after a detection run)
  fixedIssues: number;
  verifiedIssues: number;
}
export interface QualityOverview {
  checks: CheckRow[];
  totals: { registered: number; open: number; fixed: number; verified: number; reopenedNow: number; unassigned: number };
  openBySeverity: Record<Severity, number>;
  openByModule: { module: string; open: number }[];
  openByDepartment: { id: number; name: string; open: number }[];
  period: { detected: number; fixed: number; verified: number };
  previous: { detected: number; fixed: number; verified: number };
  trend: { grain: Grain; keys: string[]; detected: number[]; fixed: number[] };
  lastRun: Awaited<ReturnType<typeof lastDetection>>;
}

async function periodCounts(from: Date, to: Date): Promise<{ detected: number; fixed: number; verified: number }> {
  const [row] = await rowsOf("SELECT SUM(detected_at >= ? AND detected_at < ?) AS detected, SUM(fixed_at >= ? AND fixed_at < ?) AS fixed, SUM(verified_at >= ? AND verified_at < ?) AS verified FROM dq_issues", [from, to, from, to, from, to]);
  return { detected: num(row?.detected), fixed: num(row?.fixed), verified: num(row?.verified) };
}

const IST_DAY = (column: string) => `DATE_FORMAT(DATE_ADD(${column}, INTERVAL 330 MINUTE), '%Y-%m-%d')`;

export async function loadQualityOverview(context: QualityContext): Promise<QualityOverview | null> {
  if (!context.allowed) return null;
  const { period, previous, now } = context;
  const today = indiaToday(now);
  const from = istStart(period.from);
  const to = istEnd(period.to);
  const grain = grainFor(period);
  const [checks, perCheck, totals, bySeverity, byModule, byDepartment, current, before, detectedDays, fixedDays, lastRun] = await Promise.all([
    qualityChecks({ kind: "ORGANISATION", label: "Whole organisation" }, context.viewer, today),
    rowsOf("SELECT check_key, SUM(status IN ('OPEN', 'REOPENED')) AS open_n, SUM(status = 'FIXED') AS fixed_n, SUM(status = 'VERIFIED') AS verified_n FROM dq_issues GROUP BY check_key", []),
    rowsOf("SELECT COUNT(*) AS registered, SUM(status IN ('OPEN', 'REOPENED')) AS open_n, SUM(status = 'FIXED') AS fixed_n, SUM(status = 'VERIFIED') AS verified_n, SUM(status = 'REOPENED') AS reopened_n, SUM(status IN ('OPEN', 'REOPENED') AND assigned_to IS NULL) AS unassigned FROM dq_issues", []),
    rowsOf("SELECT severity, COUNT(*) AS n FROM dq_issues WHERE status IN ('OPEN', 'REOPENED') GROUP BY severity", []),
    rowsOf("SELECT module, COUNT(*) AS n FROM dq_issues WHERE status IN ('OPEN', 'REOPENED') GROUP BY module ORDER BY n DESC, module", []),
    rowsOf("SELECT COALESCE(d.department_id, 0) AS id, COALESCE(dp.name, 'No department') AS name, COUNT(*) AS n FROM dq_issues d LEFT JOIN departments dp ON dp.id = d.department_id WHERE d.status IN ('OPEN', 'REOPENED') GROUP BY id, name ORDER BY n DESC, name", []),
    periodCounts(from, to),
    periodCounts(istStart(previous.from), istEnd(previous.to)),
    rowsOf(`SELECT ${IST_DAY("detected_at")} AS day, COUNT(*) AS n FROM dq_issues WHERE detected_at >= ? AND detected_at < ? GROUP BY day`, [from, to]),
    rowsOf(`SELECT ${IST_DAY("fixed_at")} AS day, COUNT(*) AS n FROM dq_issues WHERE fixed_at >= ? AND fixed_at < ? GROUP BY day`, [from, to]),
    lastDetection(),
  ]);
  const byCheck = new Map(perCheck.map((row) => [String(row.check_key), row]));
  const keys = buckets(period, grain);
  const fold = (rows: Row[]) => {
    const out = new Map<string, number>();
    for (const row of rows) {
      const key = bucketKey(String(row.day), grain);
      out.set(key, (out.get(key) ?? 0) + num(row.n));
    }
    return keys.map((key) => out.get(key) ?? 0);
  };
  const t = totals[0];
  return {
    checks: checks.map((check) => {
      const row = byCheck.get(check.key);
      return { ...check, severity: isCheckKey(check.key) ? CHECK_SEVERITY[check.key] : "MEDIUM", openIssues: num(row?.open_n), fixedIssues: num(row?.fixed_n), verifiedIssues: num(row?.verified_n) };
    }),
    totals: { registered: num(t?.registered), open: num(t?.open_n), fixed: num(t?.fixed_n), verified: num(t?.verified_n), reopenedNow: num(t?.reopened_n), unassigned: num(t?.unassigned) },
    openBySeverity: Object.fromEntries(SEVERITIES.map((severity) => [severity, num(bySeverity.find((row) => row.severity === severity)?.n)])) as Record<Severity, number>,
    openByModule: byModule.map((row) => ({ module: String(row.module), open: num(row.n) })),
    openByDepartment: byDepartment.map((row) => ({ id: num(row.id), name: String(row.name), open: num(row.n) })),
    period: current,
    previous: before,
    trend: { grain, keys, detected: fold(detectedDays), fixed: fold(fixedDays) },
    lastRun,
  };
}

// ---- Assignment & Tracking -------------------------------------------------------------------
export interface IssueEventRow {
  id: number;
  issueId: number;
  at: Date;
  type: IssueEvent;
  actor: string | null; // null = the check run
  fromStatus: string | null;
  toStatus: string | null;
  assignee: string | null;
  note: string | null;
  check?: string;
  ref?: string;
  path?: string;
}

export interface TrackingData {
  issue: IssueRow | null;
  events: IssueEventRow[];
  actions: IssueAction[]; // allowed now (the server checks again)
  assignees: { id: number; name: string }[];
  mine: IssueRow[];
  unassigned: IssueRow[];
  awaitingVerification: IssueRow[];
  workload: { id: number; name: string; open: number; fixed: number }[];
}

export async function loadIssue(issueId: number): Promise<IssueRow | null> {
  const rows = await rowsOf(`SELECT ${ISSUE_COLUMNS} ${JOINS} WHERE d.id = ?`, [issueId]);
  return rows[0] ? issueOf(rows[0]) : null;
}

export async function loadIssueEvents(issueId: number): Promise<IssueEventRow[]> {
  const rows = await rowsOf("SELECT e.id, e.issue_id, e.created_at, e.event_type, e.from_status, e.to_status, e.note, au.name AS actor, asg.name AS assignee FROM dq_issue_events e LEFT JOIN users au ON au.id = e.actor_id LEFT JOIN users asg ON asg.id = e.assigned_to WHERE e.issue_id = ? ORDER BY e.id DESC LIMIT 200", [issueId]);
  return rows.map(eventOf);
}

const eventOf = (row: Row): IssueEventRow => ({
  id: num(row.id),
  issueId: num(row.issue_id),
  at: date(row.created_at)!,
  type: String(row.event_type) as IssueEvent,
  actor: row.actor === null || row.actor === undefined ? null : String(row.actor),
  fromStatus: row.from_status === null || row.from_status === undefined ? null : String(row.from_status),
  toStatus: row.to_status === null || row.to_status === undefined ? null : String(row.to_status),
  assignee: row.assignee === null || row.assignee === undefined ? null : String(row.assignee),
  note: row.note === null || row.note === undefined ? null : String(row.note),
  check: row.check_key === undefined ? undefined : String(row.check_key),
  ref: row.entity_ref === undefined ? undefined : String(row.entity_ref),
  path: row.entity_type === undefined ? undefined : recordPath(String(row.entity_type), num(row.entity_id)),
});

export async function loadTracking(context: QualityContext): Promise<TrackingData | null> {
  if (!context.allowed) return null;
  const me = context.viewer.id;
  const list = (where: string, params: unknown[], order = "FIELD(d.severity, 'CRITICAL', 'HIGH', 'MEDIUM', 'LOW'), d.detected_at, d.id") => rowsOf(`SELECT ${ISSUE_COLUMNS} ${JOINS} WHERE ${where} ORDER BY ${order} LIMIT 10`, params).then((rows) => rows.map(issueOf));
  const [issue, events, assignees, mine, unassigned, awaiting, workload] = await Promise.all([
    context.query.issue ? loadIssue(context.query.issue) : Promise.resolve(null),
    context.query.issue ? loadIssueEvents(context.query.issue) : Promise.resolve([]),
    qualityAssignees(),
    list("d.assigned_to = ? AND d.status IN ('OPEN', 'REOPENED')", [me]),
    list("d.assigned_to IS NULL AND d.status IN ('OPEN', 'REOPENED')", []),
    list("d.status = 'FIXED' AND (d.fixed_by IS NULL OR d.fixed_by <> ?)", [me], "d.fixed_at"),
    rowsOf("SELECT au.id, au.name, SUM(d.status IN ('OPEN', 'REOPENED')) AS open_n, SUM(d.status = 'FIXED') AS fixed_n FROM dq_issues d JOIN users au ON au.id = d.assigned_to WHERE d.status <> 'VERIFIED' GROUP BY au.id, au.name ORDER BY open_n DESC, au.name", []),
  ]);
  const actions = issue ? ISSUE_ACTIONS.filter((action) => canAct(action, issue.status) && !(action === "verify" && issue.fixedById === me)) : [];
  return { issue, events, actions, assignees, mine, unassigned, awaitingVerification: awaiting, workload: workload.map((row) => ({ id: num(row.id), name: String(row.name), open: num(row.open_n), fixed: num(row.fixed_n) })) };
}

// ---- Quality History -------------------------------------------------------------------------
export interface HistoryData {
  events: RegisterPage<IssueEventRow>;
  activity: { name: string; assigned: number; commented: number; fixed: number; verified: number; reopened: number }[];
  recurring: IssueRow[];
  recurringChecks: { check: string; reopened: number; issues: number }[];
  departments: { id: number; name: string; detected: number; fixed: number; open: number }[];
  months: { months: string[]; detected: (number | null)[]; fixed: (number | null)[]; verified: (number | null)[]; since: string | null };
}

export async function loadEvents(context: QualityContext, size: number = context.query.size, page: number = context.query.page): Promise<RegisterPage<IssueEventRow>> {
  if (!context.allowed) return { rows: [], page: { page: 1, pages: 1, offset: 0, first: 0, last: 0, total: 0 } };
  const { query, period } = context;
  const parts = ["e.created_at >= ? AND e.created_at < ?"];
  const params: unknown[] = [istStart(period.from), istEnd(period.to)];
  if (query.event) {
    parts.push("e.event_type = ?");
    params.push(query.event);
  }
  if (query.check) {
    parts.push("d.check_key = ?");
    params.push(query.check);
  }
  if (query.module) {
    parts.push("d.module = ?");
    params.push(query.module);
  }
  if (query.severity) {
    parts.push("d.severity = ?");
    params.push(query.severity);
  }
  if (query.departmentId === 0) parts.push("d.department_id IS NULL");
  else if (query.departmentId !== null) {
    parts.push("d.department_id = ?");
    params.push(query.departmentId);
  }
  if (query.q) {
    const like = likeEscape(query.q);
    parts.push("(d.entity_ref LIKE ? OR e.note LIKE ? OR au.name LIKE ?)");
    params.push(like, like, like);
  }
  const from = "FROM dq_issue_events e JOIN dq_issues d ON d.id = e.issue_id LEFT JOIN users au ON au.id = e.actor_id LEFT JOIN users asg ON asg.id = e.assigned_to";
  const where = parts.join(" AND ");
  const dir = query.dir === "asc" ? "ASC" : "DESC";
  return loadPagedRegister(async (offset, limit) => {
    const [count, rows] = await Promise.all([
      rowsOf(`SELECT COUNT(*) AS n ${from} WHERE ${where}`, params),
      rowsOf(`SELECT e.id, e.issue_id, e.created_at, e.event_type, e.from_status, e.to_status, e.note, au.name AS actor, asg.name AS assignee, d.check_key, d.entity_ref, d.entity_type, d.entity_id ${from} WHERE ${where} ORDER BY e.id ${dir} LIMIT ? OFFSET ?`, [...params, limit, offset]),
    ]);
    return { total: num(count[0]?.n), rows: rows.map(eventOf) };
  }, page, size);
}

export async function loadQualityHistory(context: QualityContext): Promise<HistoryData | null> {
  if (!context.allowed) return null;
  const { period, now } = context;
  const from = istStart(period.from);
  const to = istEnd(period.to);
  const months = monthsEnding(indiaToday(now), 12);
  const monthStart = istStart(`${months[0]}-01`);
  const MONTH = (column: string) => `DATE_FORMAT(DATE_ADD(${column}, INTERVAL 330 MINUTE), '%Y-%m')`;
  const [events, activity, recurring, recurringChecks, departments, detected, fixed, verified, first] = await Promise.all([
    loadEvents(context),
    rowsOf(
      `SELECT au.name, SUM(e.event_type = 'ASSIGNED') AS assigned, SUM(e.event_type = 'COMMENTED') AS commented, SUM(e.event_type = 'FIXED') AS fixed, SUM(e.event_type = 'VERIFIED') AS verified, SUM(e.event_type = 'REOPENED') AS reopened
       FROM dq_issue_events e JOIN users au ON au.id = e.actor_id WHERE e.created_at >= ? AND e.created_at < ? GROUP BY au.id, au.name ORDER BY COUNT(*) DESC, au.name LIMIT 50`,
      [from, to],
    ),
    rowsOf(`SELECT ${ISSUE_COLUMNS} ${JOINS} WHERE d.reopen_count > 0 ORDER BY d.reopen_count DESC, d.detected_at LIMIT 20`, []),
    rowsOf("SELECT check_key, SUM(reopen_count) AS reopened, COUNT(*) AS issues FROM dq_issues GROUP BY check_key HAVING reopened > 0 ORDER BY reopened DESC", []),
    rowsOf(
      `SELECT COALESCE(d.department_id, 0) AS id, COALESCE(dp.name, 'No department') AS name, SUM(d.detected_at >= ? AND d.detected_at < ?) AS detected, SUM(d.fixed_at >= ? AND d.fixed_at < ?) AS fixed, SUM(d.status IN ('OPEN', 'REOPENED')) AS open_n
       FROM dq_issues d LEFT JOIN departments dp ON dp.id = d.department_id GROUP BY id, name HAVING detected > 0 OR fixed > 0 OR open_n > 0 ORDER BY open_n DESC, name`,
      [from, to, from, to],
    ),
    rowsOf(`SELECT ${MONTH("detected_at")} AS m, COUNT(*) AS n FROM dq_issues WHERE detected_at >= ? GROUP BY m`, [monthStart]),
    rowsOf(`SELECT ${MONTH("fixed_at")} AS m, COUNT(*) AS n FROM dq_issues WHERE fixed_at >= ? GROUP BY m`, [monthStart]),
    rowsOf(`SELECT ${MONTH("verified_at")} AS m, COUNT(*) AS n FROM dq_issues WHERE verified_at >= ? GROUP BY m`, [monthStart]),
    rowsOf("SELECT DATE_FORMAT(MIN(run_day), '%Y-%m-%d') AS first FROM dq_detection_runs WHERE finished_at IS NOT NULL", []),
  ]);
  // History starts with the first check run (migration M1): earlier months have no data (not 0).
  const since = first[0]?.first ? String(first[0].first) : null;
  const series = (rows: Row[]) => {
    const map = new Map(rows.map((row) => [String(row.m), num(row.n)]));
    return months.map((month) => (since && month >= since.slice(0, 7) ? (map.get(month) ?? 0) : null));
  };
  return {
    events,
    activity: activity.map((row) => ({ name: String(row.name), assigned: num(row.assigned), commented: num(row.commented), fixed: num(row.fixed), verified: num(row.verified), reopened: num(row.reopened) })),
    recurring: recurring.map(issueOf),
    recurringChecks: recurringChecks.map((row) => ({ check: String(row.check_key), reopened: num(row.reopened), issues: num(row.issues) })),
    departments: departments.map((row) => ({ id: num(row.id), name: String(row.name), detected: num(row.detected), fixed: num(row.fixed), open: num(row.open_n) })),
    months: { months, detected: series(detected), fixed: series(fixed), verified: series(verified), since },
  };
}

// Choice lists for the filter bar.
export async function qualityChoices(): Promise<{ departments: { id: number; name: string }[]; assignees: { id: number; name: string }[] }> {
  const [departments, assignees] = await Promise.all([rowsOf("SELECT id, name FROM departments WHERE active = TRUE ORDER BY name", []), qualityAssignees()]);
  return { departments: departments.map((row) => ({ id: num(row.id), name: String(row.name) })), assignees };
}

