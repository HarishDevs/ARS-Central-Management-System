import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { qualityCheckRecords } from "@/lib/db/repositories/analytics-center.repository";
import { availableScopes, type Viewer } from "@/server/analytics/scope";
import { indiaToday } from "@/server/analytics/periods";
import { organisationChecks, runQualityDetection, type DetectionResult } from "@/server/analytics/modules/quality/detect";
import { canAct, canUseQuality, cleanNote, ISSUE_ACTIONS, QUALITY_ROLES, type IssueAction, type IssueStatus } from "@/server/analytics/modules/quality/spec";

// v1.106.0 (D-607, D-608; owner's brief §7 "10 Data Quality" P3 "assign,
// reassign, comment, mark fixed, verify, reopen"): the issue actions. Every
// action is checked here, on the server, whatever the browser sent:
//  1. the person may use the Data Quality board (Whole organisation view, as
//     the old board; never wider, D-607);
//  2. the issue exists and the move is allowed from its status, read on the
//     row locked for the change (SELECT … FOR UPDATE);
//  3. the version the page showed is still the current one (row_version), so
//     two people acting at once can't overwrite each other (comments excepted);
//  4. assignees are people who may use the board (active IT team / Super Admin);
//  5. "Mark fixed" and "Verify" re-run the issue's own check for that one record
//     first: a record still found can't be marked fixed or verified;
//  6. the person who marked an issue fixed doesn't verify it (a second pair of eyes);
//  7. reopening and comments need a note.
// Each action writes one append-only event and one audit entry in the same
// transaction.
export interface ActionInput {
  issueId: unknown;
  action: unknown;
  version?: unknown;
  assigneeId?: unknown;
  note?: unknown;
}
export type ActionResult = { ok: true; message: string; version: number } | { ok: false; message: string; conflict?: boolean };

const AUDIT: Record<IssueAction, string> = { assign: "DQ_ISSUE_ASSIGNED", comment: "DQ_ISSUE_COMMENTED", fix: "DQ_ISSUE_FIXED", verify: "DQ_ISSUE_VERIFIED", reopen: "DQ_ISSUE_REOPENED" };

export async function mayUseQuality(viewer: Viewer): Promise<boolean> {
  return canUseQuality((await availableScopes(viewer)).map((scope) => scope.kind));
}

const whole = (value: unknown): number | null => {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d{1,12}$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(n) && n >= 0 ? n : null;
};

// The people an issue can be assigned to (D-607): active, not the break-glass
// account, with the IT Admin or Super Admin role.
export async function qualityAssignees(): Promise<{ id: number; name: string }[]> {
  const [rows] = await getDbPool().query<(RowDataPacket & { id: number; name: string })[]>(
    `SELECT DISTINCT u.id, u.name FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles ro ON ro.id = ur.role_id
     WHERE u.active = TRUE AND u.is_break_glass = FALSE AND ro.code IN (?) ORDER BY u.name, u.id`,
    [QUALITY_ROLES],
  );
  return rows.map((row) => ({ id: Number(row.id), name: String(row.name) }));
}

// Is the issue's record still found by its check right now?
export async function stillFound(checkKey: string, entityKey: string, now = new Date()): Promise<boolean> {
  const check = organisationChecks(indiaToday(now)).find((item) => item.key === checkKey);
  if (!check) return false;
  return (await qualityCheckRecords(check, entityKey)).length > 0;
}

export async function performIssueAction(viewer: Viewer, input: ActionInput, sessionId: string | null = null, now = new Date()): Promise<ActionResult> {
  if (!(await mayUseQuality(viewer))) return { ok: false, message: "Not found." };
  const action = ISSUE_ACTIONS.find((item) => item === input.action);
  const issueId = whole(input.issueId);
  if (!action || !issueId) return { ok: false, message: "Choose an issue and an action." };
  const note = cleanNote(input.note);
  if ((action === "comment" || action === "reopen") && !note) return { ok: false, message: action === "comment" ? "Write the comment first." : "Say why it is reopened." };
  const version = whole(input.version);
  let assignee: number | null = null;
  if (action === "assign") {
    const wanted = whole(input.assigneeId);
    if (wanted === null) return { ok: false, message: "Choose who to assign it to." };
    if (wanted > 0) {
      if (!(await qualityAssignees()).some((person) => person.id === wanted)) return { ok: false, message: "Issues can be assigned only to active IT team members (the people who can open Data Quality)." };
      assignee = wanted;
    }
  }
  // The live re-check runs before the transaction (read-only).
  const [[peek]] = await getDbPool().query<RowDataPacket[]>("SELECT check_key, entity_key FROM dq_issues WHERE id = ?", [issueId]);
  if (!peek) return { ok: false, message: "That issue doesn't exist." };
  const found = action === "fix" || action === "verify" ? await stillFound(String(peek.check_key), String(peek.entity_key), now) : false;

  return withTransaction(async (connection): Promise<ActionResult> => {
    const [[row]] = await connection.query<RowDataPacket[]>("SELECT id, status, assigned_to, fixed_by, row_version, entity_ref, check_key FROM dq_issues WHERE id = ? FOR UPDATE", [issueId]);
    if (!row) return { ok: false, message: "That issue doesn't exist." };
    const status = row.status as IssueStatus;
    const current = Number(row.row_version);
    if (action !== "comment" && version !== null && version !== current) return { ok: false, conflict: true, message: "Someone changed this issue a moment ago. Reload to see the latest, then try again." };
    if (!canAct(action, status)) return { ok: false, message: `That can't be done to an issue that is ${status.toLowerCase()}.` };
    let event: string;
    let to: IssueStatus = status;
    let next = current;
    switch (action) {
      case "assign": {
        const before = row.assigned_to === null ? null : Number(row.assigned_to);
        if (before === assignee) return { ok: false, message: assignee ? "It is already assigned to that person." : "It isn't assigned to anyone." };
        await connection.query("UPDATE dq_issues SET assigned_to = ?, row_version = row_version + 1 WHERE id = ?", [assignee, issueId]);
        event = "ASSIGNED";
        next += 1;
        break;
      }
      case "comment":
        event = "COMMENTED";
        break;
      case "fix":
        if (found) return { ok: false, message: "The check still finds this record. Fix it at the source first (see Where to fix), then mark it fixed." };
        await connection.query("UPDATE dq_issues SET status = 'FIXED', fixed_at = ?, fixed_by = ?, row_version = row_version + 1 WHERE id = ?", [now, viewer.id, issueId]);
        event = "FIXED";
        to = "FIXED";
        next += 1;
        break;
      case "verify":
        if (found) return { ok: false, message: "The check finds this record again, so it can't be verified. Reopen it instead." };
        if (row.fixed_by !== null && Number(row.fixed_by) === viewer.id) return { ok: false, message: "You marked this issue fixed: someone else in the IT team verifies it." };
        await connection.query("UPDATE dq_issues SET status = 'VERIFIED', verified_at = ?, verified_by = ?, row_version = row_version + 1 WHERE id = ?", [now, viewer.id, issueId]);
        event = "VERIFIED";
        to = "VERIFIED";
        next += 1;
        break;
      case "reopen":
        await connection.query("UPDATE dq_issues SET status = 'REOPENED', reopen_count = reopen_count + 1, fixed_at = NULL, fixed_by = NULL, verified_at = NULL, verified_by = NULL, row_version = row_version + 1 WHERE id = ?", [issueId]);
        event = "REOPENED";
        to = "REOPENED";
        next += 1;
        break;
    }
    await connection.query("INSERT INTO dq_issue_events (issue_id, actor_id, event_type, from_status, to_status, assigned_to, note) VALUES (?, ?, ?, ?, ?, ?, ?)", [issueId, viewer.id, event, status, to, action === "assign" ? assignee : null, note || null]);
    await recordAudit({ actorUserId: viewer.id, action: AUDIT[action], entityType: "DQ_ISSUE", entityId: issueId, sessionId, metadata: { check: String(row.check_key), record: String(row.entity_ref), from: status, to, ...(action === "assign" ? { assignee } : {}) } }, connection);
    const done: Record<IssueAction, string> = { assign: assignee ? "Assigned." : "Unassigned.", comment: "Comment added.", fix: "Marked fixed. Someone else in the IT team verifies it.", verify: "Verified.", reopen: "Reopened." };
    return { ok: true, message: done[action], version: next };
  });
}

// "Run checks now" (IT, from the page): the same detection run as the daily job.
export async function runChecksNow(viewer: Viewer, sessionId: string | null = null): Promise<{ ok: boolean; message: string; result?: DetectionResult }> {
  if (!(await mayUseQuality(viewer))) return { ok: false, message: "Not found." };
  const result = await runQualityDetection({ trigger: "MANUAL", actorId: viewer.id });
  if (!result.ran) return { ok: false, message: "The checks are running already. Reload in a minute." };
  await recordAudit({ actorUserId: viewer.id, action: "DQ_CHECKS_RUN", entityType: "DQ_ISSUE", entityId: "detection", sessionId, metadata: { found: result.found, created: result.created, reopened: result.reopened, autoFixed: result.autoFixed } });
  return { ok: true, message: `Checks run: ${result.found} record${result.found === 1 ? "" : "s"} found; ${result.created} new issue${result.created === 1 ? "" : "s"}, ${result.reopened} reopened, ${result.autoFixed} no longer found.`, result };
}
