import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { where, type AnalyticsFilter } from "@/lib/db/repositories/analytics.repository";
import { priorityLabelSql } from "@/server/approvals/priority";
import { TREND_EVENTS, trendDays, trendStateOfStatus, type MatrixCount, type TrendRequest } from "@/server/approvals/pending-matrix";
import type { Scope, Viewer } from "@/server/analytics/scope";

// v1.113.0 (D-655..D-657): the SQL behind the pending approvals matrix and its
// daily trend on Approval Management. Both go through the Approval Analytics
// where() (the viewer's scope; deleted requests never counted), and the
// priority is priorityLabelSql: the very conditions the Request Register uses
// for view=pending_all with ?department= and ?priority=, so a cell's number
// and the list it opens always agree (integration-tested).
type Row = RowDataPacket & Record<string, unknown>;
const JOINS = `FROM approval_requests r
  JOIN workflow_versions v ON v.id = r.workflow_version_id
  JOIN workflow_definitions w ON w.id = v.workflow_id
  JOIN users rq ON rq.id = r.requester_id
  LEFT JOIN departments d ON d.id = rq.department_id`;
export const PENDING_STATUSES = "('IN_PROGRESS', 'ON_HOLD')";
export const TREND_LIMIT = 20_000;

// No narrowing filters: the matrix counts the whole scope.
const allOf = (day: string): AnalyticsFilter => ({ period: { key: "custom", label: "", from: day, to: day }, workflowId: null, departmentId: null });

export async function pendingMatrixCounts(scope: Scope, viewer: Viewer, db: Queryable = getDbPool()): Promise<MatrixCount[]> {
  const w = where(scope, viewer, allOf("2000-01-01"));
  const label = priorityLabelSql(viewer);
  const [rows] = await db.query<Row[]>(
    `SELECT rq.department_id AS department_id, d.name AS department_name, ${label.sql} AS priority, COUNT(*) AS n
     ${JOINS} WHERE ${w.sql} AND r.status IN ${PENDING_STATUSES}
     GROUP BY rq.department_id, d.name, priority`,
    [...label.params, ...w.params],
  );
  return rows.map((row) => ({
    departmentId: row.department_id === null || row.department_id === undefined ? null : Number(row.department_id),
    departmentName: row.department_name === null || row.department_name === undefined ? null : String(row.department_name),
    priority: row.priority === null || row.priority === undefined ? null : String(row.priority),
    count: Number(row.n ?? 0),
  }));
}

// The scope's requests that could have been pending on any of the last `days`
// India days (raised by now; still open, sent back, or closed on or after the
// window's first day), with their status events. Bounded (TREND_LIMIT).
export async function pendingTrendRequests(scope: Scope, viewer: Viewer, now: Date, days = 30, db: Queryable = getDbPool()): Promise<{ requests: TrendRequest[]; truncated: boolean }> {
  const first = trendDays(now, days)[0]!;
  const w = where(scope, viewer, allOf(first));
  const label = priorityLabelSql(viewer);
  // The window starts at India midnight of its first day (18:30 UTC the day before).
  const start = new Date(Date.parse(`${first}T00:00:00Z`) - 330 * 60_000);
  const [rows] = await db.query<Row[]>(
    `SELECT r.id, r.submitted_at, r.status, r.closed_at, ${label.sql} AS priority
     ${JOINS} WHERE ${w.sql} AND r.submitted_at <= ? AND (r.closed_at IS NULL OR r.closed_at >= ?)
     ORDER BY r.id LIMIT ${TREND_LIMIT + 1}`,
    [...label.params, ...w.params, now, start],
  );
  const truncated = rows.length > TREND_LIMIT;
  const requests = new Map<number, TrendRequest>();
  for (const row of rows.slice(0, TREND_LIMIT)) {
    requests.set(Number(row.id), { id: Number(row.id), submittedAt: row.submitted_at as Date, priority: row.priority === null || row.priority === undefined ? null : String(row.priority), events: [], current: trendStateOfStatus(String(row.status)), closedAt: (row.closed_at as Date | null) ?? null });
  }
  const ids = [...requests.keys()];
  const types = Object.keys(TREND_EVENTS);
  for (let index = 0; index < ids.length; index += 2000) {
    const chunk = ids.slice(index, index + 2000);
    const [events] = await db.query<Row[]>("SELECT request_id, event_type, created_at FROM approval_events WHERE request_id IN (?) AND event_type IN (?) AND created_at <= ? ORDER BY request_id, id", [chunk, types, now]);
    for (const event of events) requests.get(Number(event.request_id))?.events.push({ type: String(event.event_type), at: event.created_at as Date });
  }
  return { requests: [...requests.values()], truncated };
}
