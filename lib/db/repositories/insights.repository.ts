import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { likeOf } from "@/server/records/filters";

// Management dashboard (F-70, D-069). Read-only aggregates.
// v1.107.0 (D-612; audit bug 10): the Summary on the shared period engine. Each
// window is a UTC range [from, to) worked out from the shared India-time period;
// a window left out keeps the old rolling window exactly (approved and decisions
// by person: the last 30 days; average to full approval and time per level: the
// last 90 days; months: the last six), so a plain call is unchanged. The filters
// (approval type, -1 = custom approvals; the raiser's department today) narrow
// every figure. Deleted requests (Super Admin bin) never count.
export interface Insights {
  totals: { open: number; overdue: number; approved30: number; avgHoursToApprove90: number | null };
  openByStep: { workflowId: number; workflow: string; level: string; requests: number }[];
  speedByLevel: { workflowId: number; workflow: string; level: string; decisions: number; avgHours: number; maxHours: number }[];
  overdue: { requestId: number; requestNo: string; title: string; level: string; approver: string; hoursOverdue: number }[];
  byPerson: { userId: number; name: string; approved: number; rejected: number; changes: number; avgHours: number }[];
  byMonth: { month: string; raised: number; approved: number; rejected: number; withdrawn: number; open: number }[];
}

export type InsightsRange = { from: Date; to: Date };
export interface InsightsOptions {
  approved?: InsightsRange; // "Approved" (closing date)
  average?: InsightsRange; // average time to full approval (closing date)
  levels?: InsightsRange; // time to decide per level (decision date)
  decisions?: InsightsRange; // decisions by person (decision date)
  months?: InsightsRange; // requests by month (submission date)
  workflowId?: number | null; // -1 = custom approvals
  departmentId?: number | null; // the raiser's department today
}

const n = (value: unknown) => Number(value ?? 0);
const OPEN = "r.status IN ('IN_PROGRESS', 'ON_HOLD', 'CHANGES_REQUIRED')";
// The one overdue rule of this page (KPI = register): a pending step of a request in progress, past its due time.
export const OVERDUE_TASK = "t.status = 'PENDING' AND r.status = 'IN_PROGRESS' AND t.due_at < CURRENT_TIMESTAMP";
export const INSIGHTS_JOINS = `JOIN workflow_versions v ON v.id = r.workflow_version_id JOIN workflow_definitions w ON w.id = v.workflow_id JOIN users rq ON rq.id = r.requester_id`;

// The filters on r / w / rq (deleted requests never count).
export function insightsFilterSql(options: Pick<InsightsOptions, "workflowId" | "departmentId">): { sql: string; params: unknown[] } {
  const parts = ["r.deleted_at IS NULL"];
  const params: unknown[] = [];
  if (options.workflowId === -1) parts.push("w.kind = 'CUSTOM'");
  else if (options.workflowId) {
    parts.push("w.id = ?");
    params.push(options.workflowId);
  }
  if (options.departmentId) {
    parts.push("rq.department_id = ?");
    params.push(options.departmentId);
  }
  return { sql: parts.join(" AND "), params };
}

// A window on a column: the range given, or the old rolling window.
function windowSql(column: string, range: InsightsRange | undefined, days: number): { sql: string; params: unknown[] } {
  return range ? { sql: `${column} >= ? AND ${column} < ?`, params: [range.from, range.to] } : { sql: `${column} >= DATE_SUB(CURRENT_TIMESTAMP, INTERVAL ${days} DAY)`, params: [] };
}

export async function loadInsights(options: InsightsOptions = {}, db: Queryable = getDbPool()): Promise<Insights> {
  const f = insightsFilterSql(options);
  const approved = windowSql("r.closed_at", options.approved, 30);
  const average = windowSql("r.closed_at", options.average, 90);
  const levels = windowSql("t.decided_at", options.levels, 90);
  const decisions = windowSql("t.decided_at", options.decisions, 30);
  const months = options.months ? { sql: "r.submitted_at >= ? AND r.submitted_at < ?", params: [options.months.from, options.months.to] } : { sql: "r.submitted_at >= DATE_SUB(DATE_FORMAT(CURRENT_DATE, '%Y-%m-01'), INTERVAL 5 MONTH)", params: [] };
  const [[totals]] = await db.query<RowDataPacket[]>(
    `SELECT
       (SELECT COUNT(*) FROM approval_requests r ${INSIGHTS_JOINS} WHERE ${f.sql} AND ${OPEN}) AS open_count,
       (SELECT COUNT(*) FROM approval_tasks t JOIN approval_requests r ON r.id = t.request_id ${INSIGHTS_JOINS} WHERE ${f.sql} AND ${OVERDUE_TASK}) AS overdue_count,
       (SELECT COUNT(*) FROM approval_requests r ${INSIGHTS_JOINS} WHERE ${f.sql} AND r.status = 'APPROVED' AND ${approved.sql}) AS approved_30,
       (SELECT AVG(TIMESTAMPDIFF(MINUTE, r.submitted_at, r.closed_at)) / 60 FROM approval_requests r ${INSIGHTS_JOINS}
         WHERE ${f.sql} AND r.status = 'APPROVED' AND ${average.sql}) AS avg_hours`,
    [...f.params, ...f.params, ...f.params, ...approved.params, ...f.params, ...average.params],
  );
  const [openByStep] = await db.query<RowDataPacket[]>(
    `SELECT w.id AS workflow_id, w.name AS workflow, t.node_label AS level, COUNT(DISTINCT t.request_id) AS requests
     FROM approval_tasks t
     JOIN approval_requests r ON r.id = t.request_id ${INSIGHTS_JOINS}
     WHERE ${f.sql} AND t.status = 'PENDING' AND r.status IN ('IN_PROGRESS', 'ON_HOLD')
     GROUP BY w.id, w.name, t.node_label ORDER BY requests DESC, w.name LIMIT 500`,
    f.params,
  );
  const [speed] = await db.query<RowDataPacket[]>(
    `SELECT w.id AS workflow_id, w.name AS workflow, t.node_label AS level, COUNT(*) AS decisions,
            AVG(TIMESTAMPDIFF(MINUTE, t.created_at, t.decided_at)) / 60 AS avg_hours,
            MAX(TIMESTAMPDIFF(MINUTE, t.created_at, t.decided_at)) / 60 AS max_hours
     FROM approval_tasks t
     JOIN approval_requests r ON r.id = t.request_id ${INSIGHTS_JOINS}
     WHERE ${f.sql} AND t.decided_at IS NOT NULL AND t.status IN ('APPROVED', 'REJECTED', 'CHANGES_REQUESTED') AND ${levels.sql}
     GROUP BY w.id, w.name, t.node_label ORDER BY avg_hours DESC LIMIT 500`,
    [...f.params, ...levels.params],
  );
  const overdue = await overdueApprovals(options, { q: "", sort: null, dir: "asc", offset: 0, limit: 100 }, db);
  const [byPerson] = await db.query<RowDataPacket[]>(
    `SELECT u.id, u.name,
            SUM(t.status = 'APPROVED') AS approved, SUM(t.status = 'REJECTED') AS rejected, SUM(t.status = 'CHANGES_REQUESTED') AS changes,
            AVG(TIMESTAMPDIFF(MINUTE, t.created_at, t.decided_at)) / 60 AS avg_hours
     FROM approval_tasks t JOIN approval_requests r ON r.id = t.request_id ${INSIGHTS_JOINS} JOIN users u ON u.id = t.decided_by
     WHERE ${f.sql} AND ${decisions.sql} AND t.status IN ('APPROVED', 'REJECTED', 'CHANGES_REQUESTED') AND t.task_type = 'APPROVAL'
     GROUP BY u.id, u.name ORDER BY approved + rejected + changes DESC LIMIT 500`,
    [...f.params, ...decisions.params],
  );
  const [byMonth] = await db.query<RowDataPacket[]>(
    `SELECT DATE_FORMAT(${options.months ? "DATE_ADD(r.submitted_at, INTERVAL 330 MINUTE)" : "r.submitted_at"}, '%Y-%m') AS month, COUNT(*) AS raised,
            SUM(r.status = 'APPROVED') AS approved, SUM(r.status = 'REJECTED') AS rejected, SUM(r.status = 'CANCELLED') AS withdrawn,
            SUM(${OPEN}) AS open_count
     FROM approval_requests r ${INSIGHTS_JOINS}
     WHERE ${f.sql} AND ${months.sql}
     GROUP BY month ORDER BY month DESC`,
    [...f.params, ...months.params],
  );
  return {
    totals: { open: n(totals?.open_count), overdue: n(totals?.overdue_count), approved30: n(totals?.approved_30), avgHoursToApprove90: totals?.avg_hours === null || totals?.avg_hours === undefined ? null : n(totals?.avg_hours) },
    openByStep: openByStep.map((row) => ({ workflowId: n(row.workflow_id), workflow: row.workflow, level: row.level, requests: n(row.requests) })),
    speedByLevel: speed.map((row) => ({ workflowId: n(row.workflow_id), workflow: row.workflow, level: row.level, decisions: n(row.decisions), avgHours: n(row.avg_hours), maxHours: n(row.max_hours) })),
    overdue: overdue.rows,
    byPerson: byPerson.map((row) => ({ userId: n(row.id), name: row.name, approved: n(row.approved), rejected: n(row.rejected), changes: n(row.changes), avgHours: n(row.avg_hours) })),
    byMonth: byMonth.map((row) => ({ month: row.month, raised: n(row.raised), approved: n(row.approved), rejected: n(row.rejected), withdrawn: n(row.withdrawn), open: n(row.open_count) })),
  };
}

// v1.107.0 (D-614): the overdue approvals as a server-paged register (search,
// sort, page), on the same rule as the "Overdue approvals" figure, so the
// figure equals the register's total. Each row opens its request.
const OVERDUE_SORT: Record<string, string> = { request: "r.request_no", title: "r.title", level: "t.node_label", approver: "u.name", overdue: "t.due_at" };
export async function overdueApprovals(
  options: Pick<InsightsOptions, "workflowId" | "departmentId">,
  list: { q: string; sort: string | null; dir: "asc" | "desc"; offset: number; limit: number },
  db: Queryable = getDbPool(),
): Promise<{ rows: Insights["overdue"]; total: number }> {
  const f = insightsFilterSql(options);
  const search = list.q ? { sql: " AND (r.request_no LIKE ? OR r.title LIKE ? OR u.name LIKE ? OR t.node_label LIKE ?)", params: Array(4).fill(likeOf(list.q)) } : { sql: "", params: [] as unknown[] };
  const from = `FROM approval_tasks t JOIN approval_requests r ON r.id = t.request_id ${INSIGHTS_JOINS} JOIN users u ON u.id = t.approver_id WHERE ${f.sql} AND ${OVERDUE_TASK}${search.sql}`;
  // "Overdue by" descending = the earliest due first; every order ends on the task id (stable across pages).
  const column = list.sort ? OVERDUE_SORT[list.sort] : undefined;
  const order = column ? `${column} ${(list.sort === "overdue" ? list.dir === "asc" : list.dir === "desc") ? "DESC" : "ASC"}, t.id` : "t.due_at, t.id";
  const [[count]] = await db.query<RowDataPacket[]>(`SELECT COUNT(*) AS total ${from}`, [...f.params, ...search.params]);
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT r.id AS request_id, r.request_no, r.title, t.node_label AS level, u.name AS approver, TIMESTAMPDIFF(MINUTE, t.due_at, CURRENT_TIMESTAMP) / 60 AS hours_overdue
     ${from} ORDER BY ${order} LIMIT ? OFFSET ?`,
    [...f.params, ...search.params, list.limit, list.offset],
  );
  return {
    total: n(count?.total),
    rows: rows.map((row) => ({ requestId: row.request_id, requestNo: row.request_no, title: row.title, level: row.level, approver: row.approver, hoursOverdue: n(row.hours_overdue) })),
  };
}

// Live counts for the admin home cards (S9-13; moved here from the page, audit D-03).
export async function adminHomeCounts(): Promise<Record<string, number>> {
  const [rows] = await getDbPool().query<(RowDataPacket & Record<string, number>)[]>(
    `SELECT
       (SELECT COUNT(*) FROM workflow_definitions d JOIN workflow_versions v ON v.workflow_id = d.id AND v.status = 'PUBLISHED'
         WHERE d.kind = 'PREDEFINED' AND d.active = TRUE) AS live_types,
       (SELECT COUNT(DISTINCT d.id) FROM workflow_definitions d JOIN workflow_versions v ON v.workflow_id = d.id AND v.status = 'DRAFT'
         WHERE d.kind = 'PREDEFINED') AS drafts,
       (SELECT COUNT(*) FROM users WHERE active = TRUE AND is_break_glass = FALSE) AS users,
       (SELECT COUNT(*) FROM approver_groups WHERE active = TRUE) AS groups_n,
       (SELECT COUNT(*) FROM departments WHERE active = TRUE) AS departments,
       (SELECT COUNT(*) FROM holidays WHERE holiday_on >= CURRENT_DATE) AS holidays,
       (SELECT COUNT(*) FROM approval_requests WHERE status IN ('IN_PROGRESS','ON_HOLD','CHANGES_REQUIRED') AND deleted_at IS NULL) AS open_requests`,
  );
  return rows[0] ?? {};
}
