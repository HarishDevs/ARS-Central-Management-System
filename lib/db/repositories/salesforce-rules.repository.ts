import "server-only";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";

// v1.130.0 (D-824, D-825): Salesforce rules: the record ↔ task links (one
// task per record per rule) and each rule's check state. Raw SQL; the
// services decide who may do what.
type Row = RowDataPacket & Record<string, unknown>;
const num = (value: unknown) => Number(value);
const maybeNum = (value: unknown) => (value === null || value === undefined ? null : Number(value));
const str = (value: unknown) => (value === null || value === undefined ? null : String(value));
const date = (value: unknown) => (value instanceof Date ? value : value ? new Date(String(value)) : null);
export const CLAIM_STALE_MINUTES = 10;

// ---- links -----------------------------------------------------------------------------------
export interface RuleLink {
  id: number;
  automationId: number;
  object: string;
  recordId: string;
  taskId: number | null;
  recordStamp: string | null;
  assigneeMatched: boolean;
  createdAt: Date;
}
const toLink = (row: Row): RuleLink => ({
  id: num(row.id),
  automationId: num(row.automation_id),
  object: String(row.sf_object),
  recordId: String(row.record_id),
  taskId: maybeNum(row.task_id),
  recordStamp: str(row.record_stamp),
  assigneeMatched: Boolean(row.assignee_matched),
  createdAt: date(row.created_at) ?? new Date(0),
});

// Claim a record for this rule. True only for the one caller that may make
// its task: the first insert, or the retake of a claim whose task was never
// made and that is older than 10 minutes (the process that held it died).
export async function claimRecord(automationId: number, object: string, recordId: string, stamp: string | null, db: Queryable = getDbPool()): Promise<boolean> {
  const [inserted] = await db.query<ResultSetHeader>("INSERT IGNORE INTO salesforce_rule_links (automation_id, sf_object, record_id, record_stamp) VALUES (?, ?, ?, ?)", [automationId, object, recordId, stamp]);
  if (inserted.affectedRows === 1) return true;
  const [retaken] = await db.query<ResultSetHeader>(
    `UPDATE salesforce_rule_links SET claimed_at = UTC_TIMESTAMP(3), record_stamp = ? WHERE automation_id = ? AND record_id = ? AND task_id IS NULL AND claimed_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL ${CLAIM_STALE_MINUTES} MINUTE)`,
    [stamp, automationId, recordId],
  );
  return retaken.affectedRows === 1;
}
export async function setLinkTask(automationId: number, recordId: string, taskId: number, assigneeMatched: boolean, db: Queryable = getDbPool()): Promise<void> {
  await db.query("UPDATE salesforce_rule_links SET task_id = ?, assignee_matched = ? WHERE automation_id = ? AND record_id = ?", [taskId, assigneeMatched, automationId, recordId]);
}
// The task couldn't be made: let a later check try again.
export async function releaseClaim(automationId: number, recordId: string, db: Queryable = getDbPool()): Promise<void> {
  await db.query("DELETE FROM salesforce_rule_links WHERE automation_id = ? AND record_id = ? AND task_id IS NULL", [automationId, recordId]);
}
export async function findLink(automationId: number, recordId: string, db: Queryable = getDbPool()): Promise<RuleLink | null> {
  const [rows] = await db.query<Row[]>("SELECT * FROM salesforce_rule_links WHERE automation_id = ? AND record_id = ?", [automationId, recordId]);
  return rows[0] ? toLink(rows[0]) : null;
}
// A linked record seen again with a newer change time: true once per change (a comment, if the rule wants one).
export async function markSeen(linkId: number, stamp: string, db: Queryable = getDbPool()): Promise<boolean> {
  const [result] = await db.query<ResultSetHeader>("UPDATE salesforce_rule_links SET record_stamp = ? WHERE id = ? AND task_id IS NOT NULL AND (record_stamp IS NULL OR record_stamp < ?)", [stamp, linkId, stamp]);
  return result.affectedRows === 1;
}
export async function linkForTask(taskId: number, db: Queryable = getDbPool()): Promise<RuleLink | null> {
  const [rows] = await db.query<Row[]>("SELECT * FROM salesforce_rule_links WHERE task_id = ? ORDER BY id LIMIT 1", [taskId]);
  return rows[0] ? toLink(rows[0]) : null;
}
export async function countLinks(automationId: number, db: Queryable = getDbPool()): Promise<number> {
  const [rows] = await db.query<Row[]>("SELECT COUNT(*) AS n FROM salesforce_rule_links WHERE automation_id = ? AND task_id IS NOT NULL", [automationId]);
  return num(rows[0]?.n ?? 0);
}

// ---- state -----------------------------------------------------------------------------------
export interface RuleState {
  automationId: number;
  object: string | null;
  definitionHash: string | null;
  sinceAt: string | null;
  cursorStamp: string | null;
  cursorId: string | null;
  checkedAt: Date | null;
  nextAt: Date | null;
  failures: number;
  backoffUntil: Date | null;
  lastError: string | null;
  lastOkAt: Date | null;
  lastFound: number;
  lastCreated: number;
}
const toState = (row: Row): RuleState => ({
  automationId: num(row.automation_id),
  object: str(row.sf_object),
  definitionHash: str(row.definition_hash),
  sinceAt: str(row.since_at),
  cursorStamp: str(row.cursor_stamp),
  cursorId: str(row.cursor_id),
  checkedAt: date(row.checked_at),
  nextAt: date(row.next_at),
  failures: num(row.failures),
  backoffUntil: date(row.backoff_until),
  lastError: str(row.last_error),
  lastOkAt: date(row.last_ok_at),
  lastFound: num(row.last_found),
  lastCreated: num(row.last_created),
});
export async function findState(automationId: number, db: Queryable = getDbPool()): Promise<RuleState | null> {
  const [rows] = await db.query<Row[]>("SELECT * FROM salesforce_rule_state WHERE automation_id = ?", [automationId]);
  return rows[0] ? toState(rows[0]) : null;
}
// On publish: a new object or new conditions start the cursor again (and a
// new object starts only-new again); the same definition keeps its place.
// next_at uses the app's clock (as leaseCheck compares with it), never the database's: the two can differ by a few milliseconds.
export async function preparePublished(automationId: number, object: string, hash: string, sinceIso: string, db: Queryable): Promise<void> {
  const due = new Date(Date.now() - 1000);
  const current = await findState(automationId, db);
  if (!current) {
    await db.query("INSERT INTO salesforce_rule_state (automation_id, sf_object, definition_hash, since_at, next_at) VALUES (?, ?, ?, ?, ?)", [automationId, object, hash, sinceIso, due]);
    return;
  }
  if (current.object === object && current.definitionHash === hash) {
    await db.query("UPDATE salesforce_rule_state SET next_at = ?, failures = 0, backoff_until = NULL WHERE automation_id = ?", [due, automationId]);
    return;
  }
  const since = current.object === object ? (current.sinceAt ?? sinceIso) : sinceIso;
  await db.query(
    "UPDATE salesforce_rule_state SET sf_object = ?, definition_hash = ?, since_at = ?, cursor_stamp = NULL, cursor_id = NULL, next_at = ?, failures = 0, backoff_until = NULL, last_error = NULL WHERE automation_id = ?",
    [object, hash, since, due, automationId],
  );
}
// Take the rule for one check: due, not backing off, and no other check running.
export async function leaseCheck(automationId: number, now: Date, leaseMs: number, db: Queryable = getDbPool()): Promise<boolean> {
  const [result] = await db.query<ResultSetHeader>(
    `UPDATE salesforce_rule_state SET lease_until = ?
     WHERE automation_id = ? AND (lease_until IS NULL OR lease_until < ?) AND (next_at IS NULL OR next_at <= ?) AND (backoff_until IS NULL OR backoff_until <= ?)`,
    [new Date(now.getTime() + leaseMs), automationId, now, now, now],
  );
  return result.affectedRows === 1;
}
export async function saveCursor(automationId: number, stamp: string, id: string, db: Queryable = getDbPool()): Promise<void> {
  await db.query("UPDATE salesforce_rule_state SET cursor_stamp = ?, cursor_id = ? WHERE automation_id = ?", [stamp, id, automationId]);
}
export async function finishCheck(automationId: number, outcome: { ok: true; found: number; created: number; nextAt: Date } | { ok: false; error: string; nextAt: Date; backoffUntil: Date }, db: Queryable = getDbPool()): Promise<void> {
  if (outcome.ok) {
    await db.query(
      "UPDATE salesforce_rule_state SET checked_at = UTC_TIMESTAMP(3), last_ok_at = UTC_TIMESTAMP(3), next_at = ?, lease_until = NULL, failures = 0, backoff_until = NULL, last_error = NULL, last_found = ?, last_created = ? WHERE automation_id = ?",
      [outcome.nextAt, outcome.found, outcome.created, automationId],
    );
    return;
  }
  await db.query("UPDATE salesforce_rule_state SET checked_at = UTC_TIMESTAMP(3), next_at = ?, lease_until = NULL, failures = failures + 1, backoff_until = ?, last_error = ? WHERE automation_id = ?", [
    outcome.nextAt,
    outcome.backoffUntil,
    outcome.error.slice(0, 500),
    automationId,
  ]);
}
// "Check now" from the builder: due at the next job-runner pass.
export async function checkSoon(automationId: number, db: Queryable = getDbPool()): Promise<void> {
  await db.query("UPDATE salesforce_rule_state SET next_at = ?, backoff_until = NULL WHERE automation_id = ?", [new Date(Date.now() - 1000), automationId]);
}
