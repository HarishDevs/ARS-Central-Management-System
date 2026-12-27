import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { PENDING_FOR, SENT_BACK_WHERE } from "@/lib/db/repositories/approvals.repository";
import { priorityLabelSql } from "@/server/approvals/priority";
import { DESK_PENDING_SQL, deskHoldSql } from "@/server/approvals/desk";
import { formDueDay } from "@/server/approvals/form-due";

// v1.115.0 (D-676): the person's "Waiting at my end" rows, one per request and
// kind. Pending and Hold read Waiting for me's own rows (PENDING_FOR: their
// steps and those they cover today; never their own request unless a work
// step) with the Waiting for me filters show=waiting / show=myhold, so a
// number and the list it opens agree. Changes requested reads the Sent back
// for changes list's WHERE. Priority is priorityLabelSql (as the lists'
// ?priority=); the department is the requester's today. Bounded per kind.
type Row = RowDataPacket & Record<string, unknown>;
export const DESK_LIMIT = 5000;

export interface DeskRow {
  kind: "pending" | "hold" | "changes";
  requestId: number;
  departmentId: number | null;
  departmentName: string | null;
  priority: string | null;
  stepDueAt: Date | null; // the earliest due time of the person's pending steps on it
  formDueDay: string | null; // the request's own Due date field
  sentBackAt: Date | null; // changes: when it was sent back
  respondByAt: Date | null; // changes (v1.127.0, D-766): the respond-by the approver chose (null: sent back before v1.127.0)
}

const toRow = (kind: DeskRow["kind"], row: Row): DeskRow => ({
  kind,
  requestId: Number(row.request_id),
  departmentId: row.department_id === null || row.department_id === undefined ? null : Number(row.department_id),
  departmentName: row.department_name === null || row.department_name === undefined ? null : String(row.department_name),
  priority: row.priority === null || row.priority === undefined ? null : String(row.priority),
  stepDueAt: (row.step_due as Date | null) ?? null,
  formDueDay: kind === "changes" ? null : formDueDay(row.form_json, row.form_data_json),
  sentBackAt: (row.sent_at as Date | null) ?? null,
  respondByAt: (row.respond_by as Date | null) ?? null,
});

export async function deskRows(viewer: { id: number; roles?: readonly string[] }, db: Queryable = getDbPool()): Promise<{ rows: DeskRow[]; truncated: boolean }> {
  const label = priorityLabelSql(viewer);
  const me = viewer.id;
  const select = `SELECT r.id AS request_id, ANY_VALUE(u.department_id) AS department_id, ANY_VALUE((SELECT dq.name FROM departments dq WHERE dq.id = u.department_id)) AS department_name,
       ANY_VALUE(${label.sql}) AS priority, MIN(t.due_at) AS step_due, ANY_VALUE(v.form_json) AS form_json, ANY_VALUE(r.form_data_json) AS form_data_json`;
  const hold = deskHoldSql(me);
  const [[pending], [held], [changes]] = await Promise.all([
    db.query<Row[]>(`${select} ${PENDING_FOR} AND ${DESK_PENDING_SQL} GROUP BY r.id ORDER BY r.id LIMIT ${DESK_LIMIT + 1}`, [...label.params, me, me, me]),
    db.query<Row[]>(`${select} ${PENDING_FOR} AND ${hold.sql} GROUP BY r.id ORDER BY r.id LIMIT ${DESK_LIMIT + 1}`, [...label.params, me, me, me, ...hold.params]),
    db.query<Row[]>(
      `SELECT r.id AS request_id, ANY_VALUE(u.department_id) AS department_id, ANY_VALUE((SELECT dq.name FROM departments dq WHERE dq.id = u.department_id)) AS department_name,
              ANY_VALUE(${label.sql}) AS priority, MAX(t.decided_at) AS sent_at, MAX(t.respond_by_at) AS respond_by
       FROM approval_tasks t
       JOIN approval_requests r ON r.id = t.request_id
       JOIN users u ON u.id = r.requester_id
       WHERE ${SENT_BACK_WHERE}
       GROUP BY r.id ORDER BY r.id LIMIT ${DESK_LIMIT + 1}`,
      [...label.params, me, me],
    ),
  ]);
  const truncated = [pending, held, changes].some((rows) => rows.length > DESK_LIMIT);
  return {
    rows: [...pending.slice(0, DESK_LIMIT).map((row) => toRow("pending", row)), ...held.slice(0, DESK_LIMIT).map((row) => toRow("hold", row)), ...changes.slice(0, DESK_LIMIT).map((row) => toRow("changes", row))],
    truncated,
  };
}
