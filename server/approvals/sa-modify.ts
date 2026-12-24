import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { insertAttachment } from "@/lib/db/repositories/attachments.repository";
import { checkCount } from "@/server/attachments/files";
import { uploadRoot, type PreparedFile } from "@/server/attachments/service";
import { endOfIndiaDay } from "@/server/tickets/status-summary";

// v1.125.0 (D-747..D-751): the database side of Super Admin's request changes
// that aren't the route itself: due dates, the requester, files, watchers and
// hidden comments. Each runs inside the override's transaction, after the
// request row is locked and its state version checked (overrideRequest), and
// checks again what the page showed. A ServiceError-like refusal is thrown as
// SaRefusal so the whole change rolls back.
// The collaborators limit (MAX_COLLABORATORS in collaborators.ts, which imports the
// approvals service; not imported here to keep the module graph without a cycle).
const MAX_COLLABORATORS = 20;

export class SaRefusal extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SaRefusal";
  }
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const indiaToday = (now: Date) => new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);

// A due date Super Admin may set: a real day, today or later (India), within a year.
export function checkDueDay(day: string, now: Date = new Date()): string | null {
  if (!ISO_DAY.test(day) || !endOfIndiaDay(day) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) return "Choose a date.";
  const today = indiaToday(now);
  if (day < today) return "Choose today or a later date.";
  const limit = indiaToday(new Date(now.getTime() + 366 * 86_400_000));
  if (day > limit) return "Choose a date within a year.";
  return null;
}

// The waiting step's open approvals are due at the end of that day (India);
// escalation follows from the new due time and reminders start again.
export async function setStepDue(requestId: number, taskKeys: readonly string[], day: string, db: Queryable): Promise<void> {
  // 23:59:59 India; a DATETIME column would round .999 up to the next day.
  const end = endOfIndiaDay(day);
  const due = end ? new Date(Math.floor(end.getTime() / 1000) * 1000) : null;
  if (!due || taskKeys.length === 0) throw new SaRefusal("INVALID_ACTION", "Choose a date.");
  const [rows] = await db.query<(RowDataPacket & { id: number })[]>("SELECT id FROM approval_tasks WHERE request_id = ? AND task_key IN (?) AND status = 'PENDING'", [requestId, taskKeys]);
  if (rows.length === 0) throw new SaRefusal("CONFLICT", "That step is no longer waiting. Reload the page.");
  const ids = rows.map((row) => row.id);
  await db.query<ResultSetHeader>("UPDATE approval_tasks SET due_at = ?, escalate_at = NULL WHERE id IN (?)", [due, ids]);
  await db.query<ResultSetHeader>("DELETE FROM task_reminders WHERE task_id IN (?)", [ids]);
}

// The earliest due time of these open approvals (for the before / after).
export async function stepDue(requestId: number, taskKeys: readonly string[], db: Queryable = getDbPool()): Promise<Date | null> {
  if (taskKeys.length === 0) return null;
  const [rows] = await db.query<(RowDataPacket & { due_at: Date | null })[]>("SELECT MIN(due_at) AS due_at FROM approval_tasks WHERE request_id = ? AND task_key IN (?) AND status = 'PENDING'", [requestId, taskKeys]);
  return rows[0]?.due_at ?? null;
}

export async function changeRequester(requestId: number, fromId: number, toId: number, db: Queryable): Promise<void> {
  const [result] = await db.query<ResultSetHeader>("UPDATE approval_requests SET requester_id = ? WHERE id = ? AND requester_id = ?", [toId, requestId, fromId]);
  if (result.affectedRows !== 1) throw new SaRefusal("CONFLICT", "Someone else just changed this request. Reload and try again.");
  // The new requester follows it as its owner, not as a watcher.
  await db.query<ResultSetHeader>("UPDATE request_collaborators SET removed_at = CURRENT_TIMESTAMP, removed_by = NULL WHERE request_id = ? AND user_id = ? AND removed_at IS NULL", [requestId, toId]);
}

export interface HashedFile extends PreparedFile {
  sha256: string;
}
export const hashFiles = (files: readonly PreparedFile[]): HashedFile[] => files.map((file) => ({ ...file, sha256: createHash("sha256").update(file.bytes).digest("hex") }));

// Files Super Admin adds: general attachments (no form field), checked like any
// upload (type, size, 20 a request), never stored twice. `written` collects the
// paths so the caller removes them if the change rolls back.
export async function storeFiles(requestId: number, round: number, files: readonly HashedFile[], actorId: number, db: Queryable, written: string[]): Promise<string[]> {
  const [existing] = await db.query<(RowDataPacket & { sha256: string })[]>("SELECT sha256 FROM request_attachments WHERE request_id = ? AND deleted_at IS NULL", [requestId]);
  const known = new Set(existing.map((row) => row.sha256));
  const fresh = files.filter((file) => !known.has(file.sha256) && known.add(file.sha256));
  if (fresh.length === 0) throw new SaRefusal("NO_CHANGE", "Those files are already on the request.");
  const tooMany = checkCount(existing.length, fresh.length);
  if (tooMany) throw new SaRefusal("TOO_MANY", tooMany);
  const root = uploadRoot();
  const now = new Date();
  const folder = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  await mkdir(path.join(root, folder), { recursive: true });
  for (const file of fresh) {
    const storedPath = `${folder}/${randomBytes(16).toString("hex")}`;
    await writeFile(path.join(root, storedPath), file.bytes, { flag: "wx" });
    written.push(path.join(root, storedPath));
    await insertAttachment({ requestId, uploadedBy: actorId, round, fieldKey: null, name: file.name, storedPath, contentType: file.contentType, sizeBytes: file.bytes.length, sha256: file.sha256 }, db);
  }
  return fresh.map((file) => file.name);
}

export async function dropWritten(written: readonly string[]): Promise<void> {
  await Promise.all(written.map((file) => unlink(file).catch(() => undefined)));
}

export async function findLiveAttachment(requestId: number, attachmentId: number, db: Queryable = getDbPool()): Promise<{ id: number; name: string; sha256: string; uploadedBy: number } | null> {
  const [rows] = await db.query<(RowDataPacket & { id: number; original_name: string; sha256: string; uploaded_by: number })[]>(
    "SELECT id, original_name, sha256, uploaded_by FROM request_attachments WHERE id = ? AND request_id = ? AND deleted_at IS NULL",
    [attachmentId, requestId],
  );
  return rows[0] ? { id: rows[0].id, name: rows[0].original_name, sha256: rows[0].sha256, uploadedBy: rows[0].uploaded_by } : null;
}

// Soft: hidden everywhere as a deleted file is, kept in storage and on record with who, when and why.
export async function removeFile(requestId: number, attachmentId: number, actorId: number, reason: string, db: Queryable): Promise<void> {
  const [result] = await db.query<ResultSetHeader>(
    "UPDATE request_attachments SET deleted_at = UTC_TIMESTAMP(), deleted_by = ?, delete_reason = ? WHERE id = ? AND request_id = ? AND deleted_at IS NULL",
    [actorId, reason, attachmentId, requestId],
  );
  if (result.affectedRows !== 1) throw new SaRefusal("CONFLICT", "That file was already removed. Reload the page.");
}

export async function activeWatcherIds(requestId: number, db: Queryable = getDbPool()): Promise<number[]> {
  const [rows] = await db.query<(RowDataPacket & { user_id: number })[]>("SELECT user_id FROM request_collaborators WHERE request_id = ? AND removed_at IS NULL", [requestId]);
  return rows.map((row) => row.user_id);
}

export async function addWatchers(requestId: number, userIds: readonly number[], actorId: number, db: Queryable): Promise<number[]> {
  const current = new Set(await activeWatcherIds(requestId, db));
  const fresh = [...new Set(userIds)].filter((id) => !current.has(id));
  if (fresh.length === 0) throw new SaRefusal("NO_CHANGE", "They already follow this request.");
  if (current.size + fresh.length > MAX_COLLABORATORS) throw new SaRefusal("TOO_MANY", `A request can have at most ${MAX_COLLABORATORS} collaborators.`);
  for (const id of fresh) {
    await db.query<ResultSetHeader>(
      `INSERT INTO request_collaborators (request_id, user_id, added_by) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE added_by = VALUES(added_by), added_at = CURRENT_TIMESTAMP, removed_by = NULL, removed_at = NULL`,
      [requestId, id, actorId],
    );
  }
  return fresh;
}

export async function removeWatcher(requestId: number, userId: number, actorId: number, db: Queryable): Promise<void> {
  const [result] = await db.query<ResultSetHeader>("UPDATE request_collaborators SET removed_at = CURRENT_TIMESTAMP, removed_by = ? WHERE request_id = ? AND user_id = ? AND removed_at IS NULL", [actorId, requestId, userId]);
  if (result.affectedRows !== 1) throw new SaRefusal("CONFLICT", "That person no longer follows this request. Reload the page.");
}

export async function findVisibleComment(requestId: number, commentId: number, db: Queryable = getDbPool()): Promise<{ id: number; authorId: number } | null> {
  const [rows] = await db.query<(RowDataPacket & { id: number; author_id: number })[]>(
    "SELECT id, author_id FROM request_comments WHERE id = ? AND request_id = ? AND deleted_at IS NULL AND hidden_at IS NULL",
    [commentId, requestId],
  );
  return rows[0] ? { id: rows[0].id, authorId: rows[0].author_id } : null;
}

// Never deleted: hidden, with who, when and why (the text and its versions stay).
export async function hideComment(requestId: number, commentId: number, actorId: number, reason: string, db: Queryable): Promise<void> {
  const [result] = await db.query<ResultSetHeader>(
    "UPDATE request_comments SET hidden_at = UTC_TIMESTAMP(), hidden_by = ?, hidden_reason = ? WHERE id = ? AND request_id = ? AND hidden_at IS NULL AND deleted_at IS NULL",
    [actorId, reason, commentId, requestId],
  );
  if (result.affectedRows !== 1) throw new SaRefusal("CONFLICT", "That comment was already hidden or deleted. Reload the page.");
}

// A step's tasks carry its name in the lists (Waiting for me, reports): renamed with it.
export async function renameStepTasks(requestId: number, nodeId: string, label: string, db: Queryable): Promise<void> {
  await db.query<ResultSetHeader>("UPDATE approval_tasks SET node_label = ? WHERE request_id = ? AND node_id = ?", [label.slice(0, 200), requestId, nodeId]);
}
