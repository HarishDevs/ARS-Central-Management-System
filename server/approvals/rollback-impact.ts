import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { WORK_LINK_KEY, WORK_MIRROR_KEY } from "@/server/approvals/work-mirror";

// v1.121.0 (D-716): what a request has already set off, listed in the Super
// Admin's Roll back / Undo confirm box. A rollback undoes none of it, and a
// re-approval repeats none of it (work tasks are carried over or kept; the
// automation sends are keyed per stage; the rest are separate records).
export interface RollbackImpact {
  workTasks: { taskNo: string; title: string; status: string; assignee: string | null; kind: "STEP" | "BACKGROUND" | "KEPT" }[];
  amendments: { requestNo: string; status: string }[];
  followUps: { requestNo: string; status: string }[];
  validUntil: Date | null;
  approvedNoticeSent: boolean;
  automationSends: number;
}

export async function rollbackImpact(requestId: number, db: Queryable = getDbPool()): Promise<RollbackImpact> {
  const [tasks] = await db.query<RowDataPacket[]>(
    `SELECT t.task_no, t.title, t.status, u.name AS assignee,
            JSON_EXTRACT(t.form_data_json, '$.${WORK_MIRROR_KEY}') IS NOT NULL AS is_step,
            JSON_UNQUOTE(JSON_EXTRACT(t.form_data_json, '$.${WORK_LINK_KEY}.key')) AS link_key
     FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id
     WHERE t.related_request_id = ? AND t.deleted_at IS NULL
       AND (JSON_EXTRACT(t.form_data_json, '$.${WORK_MIRROR_KEY}') IS NOT NULL OR JSON_EXTRACT(t.form_data_json, '$.${WORK_LINK_KEY}') IS NOT NULL)
     ORDER BY t.id`,
    [requestId],
  );
  const [amendments] = await db.query<RowDataPacket[]>(
    `SELECT r.request_no, r.status FROM request_amendments a JOIN approval_requests r ON r.id = a.amendment_id WHERE a.original_id = ? AND r.deleted_at IS NULL ORDER BY r.id`,
    [requestId],
  );
  const [followUps] = await db.query<RowDataPacket[]>(
    `SELECT r.request_no, r.status FROM request_links l JOIN approval_requests r ON r.id = l.to_request_id WHERE l.from_request_id = ? AND l.kind = 'FOLLOW_UP' AND r.deleted_at IS NULL ORDER BY r.id`,
    [requestId],
  );
  const [request] = await db.query<RowDataPacket[]>("SELECT valid_until FROM approval_requests WHERE id = ?", [requestId]);
  const [approved] = await db.query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM approval_events WHERE request_id = ? AND event_type = 'INSTANCE_APPROVED'", [requestId]);
  const [sends] = await db.query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM notification_rule_sends WHERE record_kind = 'REQUEST' AND record_id = ?", [requestId]);
  return {
    workTasks: tasks.map((row) => ({
      taskNo: String(row.task_no),
      title: String(row.title),
      status: String(row.status),
      assignee: row.assignee ? String(row.assignee) : null,
      kind: Number(row.is_step) ? "STEP" : String(row.link_key ?? "").startsWith("rb:") ? "KEPT" : "BACKGROUND",
    })),
    amendments: amendments.map((row) => ({ requestNo: String(row.request_no), status: String(row.status) })),
    followUps: followUps.map((row) => ({ requestNo: String(row.request_no), status: String(row.status) })),
    validUntil: (request[0]?.valid_until as Date | null) ?? null,
    approvedNoticeSent: Number(approved[0]?.n ?? 0) > 0,
    automationSends: Number(sends[0]?.n ?? 0),
  };
}
