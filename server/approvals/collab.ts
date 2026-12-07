import { ARCHIVED_MESSAGE, isArchived } from "@/lib/db/repositories/archive.repository";
import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { afterResponse } from "@/lib/http/after-response";
import { getDbPool } from "@/lib/db/client";
import { checkChosenApprover } from "@/server/approvals/approver-check";
import { loadCoverFacts } from "@/lib/db/repositories/approvers.repository";
import { needsCover } from "@/server/approvals/needs-cover";
import { moveTasksOutOfAway } from "@/server/work/service";
import { findRequest, isParticipant } from "@/lib/db/repositories/approvals.repository";
import {
  commentAudience,
  endDelegation,
  findDelegation,
  hasOverlappingDelegation,
  indiaToday,
  insertComment,
  insertDelegation,
  markDelegationLogged,
} from "@/lib/db/repositories/collab.repository";
import { findUserById, findUserByLoginId } from "@/lib/db/repositories/users.repository";
import { parseMentions } from "@/server/approvals/mentions";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { notify } from "@/server/notifications/notify";
import { requestLink } from "@/server/approvals/messages";
import { logError } from "@/lib/logging/logger";
import type { Actor, Result } from "@/server/approvals/service";
import { appBaseUrl } from "@/lib/http/app-url";
import { cleanLongText } from "@/lib/richtext/field";
import { mentionSource, previewText } from "@/lib/richtext/text";
import { notificationEmail } from "@/lib/richtext/email";

const isAdmin = (actor: Actor) => actor.roles.includes("IT_ADMIN") || actor.roles.includes("SUPER_ADMIN");
const baseUrl = () => appBaseUrl();

// ---- comments (F-15, D-061) -------------------------------------------------------
// #9: who a comment mentions and who of them may see the request. Someone
// who can't see it is never told (and the writer is told they weren't).
async function resolveMentions(text: string, request: { id: number; requesterId: number }, actorId: number): Promise<{ visible: number[]; notVisible: string[] }> {
  const visible: number[] = [];
  const notVisible: string[] = [];
  for (const loginId of parseMentions(text)) {
    const user = await findUserByLoginId(loginId);
    if (!user || !user.active || user.isBreakGlass) {
      notVisible.push(loginId);
      continue;
    }
    if (user.id === actorId) continue;
    const sees = user.id === request.requesterId || isAdmin({ id: user.id, roles: user.roles }) || (await isParticipant(request.id, user.id));
    if (sees) {
      if (!visible.includes(user.id)) visible.push(user.id);
    } else notVisible.push(loginId);
  }
  return { visible, notVisible };
}

export async function addComment(requestId: number, body: string, actor: Actor): Promise<Result<{ id: number; notVisible: string[] }>> {
  // v1.114.0: a formatted comment is sanitised; 2,000 counts the words, not the formatting.
  const checked = cleanLongText(body, { maxText: 2000 });
  if (!checked.ok) return { ok: false, code: "TOO_LONG", message: "Keep it under 2,000 characters." };
  const text = checked.value;
  if (text.length < 1) return { ok: false, code: "EMPTY", message: "Write a comment first." };
  const request = await findRequest(requestId);
  const allowed = request && (request.requesterId === actor.id || isAdmin(actor) || (await isParticipant(requestId, actor.id)));
  if (!request || !allowed) return { ok: false, code: "NOT_FOUND", message: "Not found." };
  if (await isArchived("REQUEST", requestId)) return { ok: false, code: "ARCHIVED", message: ARCHIVED_MESSAGE }; // v1.94.0 (D-456)

  const id = await insertComment(requestId, actor.id, text);
  const mentions = await resolveMentions(mentionSource(text), request, actor.id);
  await recordAudit({ actorUserId: actor.id, action: "REQUEST_COMMENTED", entityType: "REQUEST", entityId: requestId, metadata: { commentId: id, mentioned: mentions.visible } });
  // v1.50.2: everyone on the request is told just after the answer (one email
  // each could keep the person waiting past the page's time limit).
  await afterResponse("comment messages", async () => {
  try {
    const author = (await findUserById(actor.id))?.name ?? "Someone";
    const link = requestLink(baseUrl(), requestId);
    // Each person hears once: a mention replaces the plain "new comment".
    // Mentions go to the inbox and email (no WhatsApp template for them yet).
    for (const userId of mentions.visible) {
      await notify({
        eventType: "REQUEST_MENTION",
        userId,
        title: "You were mentioned",
        message: `${author} mentioned you on ${request.requestNo}: ${previewText(text, 140)}`,
        deepLink: link,
        email: { subject: `${author} mentioned you on ${request.requestNo}`, ...notificationEmail({ before: `${author} mentioned you in a comment on ${request.requestNo} · ${request.title}:`, after: link }, text, baseUrl()) },
        whatsappVariables: null,
      });
    }
    const audience = (await commentAudience(requestId)).filter((userId) => userId !== actor.id && !mentions.visible.includes(userId));
    for (const userId of audience) {
      await notify({
        eventType: "REQUEST_COMMENT",
        userId,
        title: "New comment",
        message: `${author} on ${request.requestNo}: ${previewText(text, 140)}`,
        deepLink: link,
        email: { subject: `New comment on ${request.requestNo}`, ...notificationEmail({ before: `${author} commented on ${request.requestNo} · ${request.title}:`, after: link }, text, baseUrl()) },
        whatsappVariables: { request_no: request.requestNo, title: request.title, link, author },
      });
    }
  } catch (error) {
    logError("addComment: notify failed", error, { requestId });
  }
  });
  return { ok: true, value: { id, notVisible: mentions.notVisible } };
}

// ---- delegation (F-30, D-062) ---------------------------------------------------------
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 90;
// v1.85.3 (owner, 23 Nov 2026: "allow past dates for everyone, up to 30 days back"):
// an out-of-office may start up to 30 days before today, so leave already
// taken can be recorded. A wholly past one is a record only (see createDelegation).
export const BACK_DAYS = 30;
export function earliestDelegationDay(today: string): string {
  return new Date(Date.parse(`${today}T00:00:00Z`) - BACK_DAYS * 86_400_000).toISOString().slice(0, 10);
}

// Pure checks (unit-tested).
export function checkDelegationInput(input: { userId: number; delegateId: number | null; startsOn: string; endsOn: string }, today: string): string | null {
  if (input.delegateId !== null && input.userId === input.delegateId) return "You can't be your own delegate.";
  if (!DATE.test(input.startsOn) || !DATE.test(input.endsOn)) return "Choose both dates.";
  if (input.endsOn < input.startsOn) return "The end date is before the start date.";
  if (input.startsOn < earliestDelegationDay(today)) return `The start date can be at most ${BACK_DAYS} days ago.`;
  const days = (Date.parse(`${input.endsOn}T00:00:00Z`) - Date.parse(`${input.startsOn}T00:00:00Z`)) / 86_400_000 + 1;
  if (days > MAX_DAYS) return `Keep it to ${MAX_DAYS} days or fewer.`;
  return null;
}

// v1.111.0 (D-648): the delegate is needed only when the person being set
// away is an approver (needs-cover.ts). Decided for that person, not for the
// one setting it (IT can set one for someone else).
export async function delegateRequiredFor(userId: number): Promise<boolean> {
  return needsCover(await loadCoverFacts(userId));
}

export const NEEDS_DELEGATE_MESSAGE = "Choose who approves while away: approvers need someone to cover their approvals.";

export async function createDelegation(
  input: { userId: number; delegateId: number | null; startsOn: string; endsOn: string; reason?: string },
  actor: Actor,
): Promise<Result<{ id: number; movedTasks: number; movedTo: string; past: boolean; delegateName: string | null }>> {
  if (input.userId !== actor.id && !isAdmin(actor)) return { ok: false, code: "FORBIDDEN", message: "You can only set your own out-of-office." };
  // D-648: checked on the server too, and first (as the form did before): an
  // approver can't go away with nobody covering.
  if (input.delegateId === null && (await delegateRequiredFor(input.userId))) return { ok: false, code: "NEEDS_DELEGATE", message: NEEDS_DELEGATE_MESSAGE };
  const problem = checkDelegationInput(input, await indiaToday());
  if (problem) return { ok: false, code: "INVALID", message: problem };
  const [person, delegate] = await Promise.all([findUserById(input.userId), input.delegateId === null ? Promise.resolve(null) : findUserById(input.delegateId)]);
  if (!person) return { ok: false, code: "INVALID", message: "This person no longer exists." };
  if (input.delegateId !== null) {
    if (!delegate || !delegate.active || delegate.isBreakGlass) return { ok: false, code: "INVALID", message: "Choose an active person as the delegate." };
    // D-085: the delegate approves for you, so they must be an approver.
    const notApprover = await checkChosenApprover(input.delegateId);
    if (notApprover) return { ok: false, code: "NOT_APPROVER", message: notApprover };
  }
  // The person's row is locked while checking and saving, so two requests at
  // once can't both pass the overlap check (audit gap: overlap was code-only).
  const id = await withTransaction(async (db) => {
    await db.query("SELECT id FROM users WHERE id = ? FOR UPDATE", [input.userId]);
    if (await hasOverlappingDelegation(input.userId, input.startsOn, input.endsOn, db)) return null;
    return insertDelegation({ ...input, reason: input.reason?.trim().slice(0, 200) || null, createdBy: actor.id }, db);
  });
  if (id === null) return { ok: false, code: "OVERLAP", message: "These dates overlap an existing out-of-office. End that one first." };
  const delegateName = delegate?.name ?? null;
  const today = await indiaToday();
  const past = input.endsOn < today;
  await recordAudit({ actorUserId: actor.id, action: "DELEGATION_CREATED", entityType: "USER", entityId: input.userId, metadata: { delegationId: id, delegateId: input.delegateId, startsOn: input.startsOn, endsOn: input.endsOn, past } });
  if (past) {
    // v1.85.3: wholly in the past, a record of leave already taken. Nobody
    // covers now, so the date job's start and end messages are marked done
    // and the person alone is told it was recorded; no task moves.
    await markDelegationLogged(id);
    await tellRecorded(person.id, delegateName, input.startsOn, input.endsOn);
    return { ok: true, value: { id, movedTasks: 0, movedTo: "", past: true, delegateName } };
  }
  await tellBoth(person.id, person.name, delegate?.id ?? null, delegateName, `from ${input.startsOn} to ${input.endsOn}`, true);
  // v1.54.5 (owner): the person's tasks due while away move to the day after.
  // v1.85.3: only the days from today on; tasks due on days already gone
  // (overdue) keep their dates.
  const fromDay = input.startsOn < today ? today : input.startsOn;
  const moved = await moveTasksOutOfAway(input.userId, fromDay, input.endsOn, actor.id).catch((error: unknown) => {
    logError("moving tasks out of the out-of-office dates failed", error);
    return { moved: 0, to: "" };
  });
  return { ok: true, value: { id, movedTasks: moved.moved, movedTo: moved.to, past: false, delegateName } };
}

export async function stopDelegation(id: number, actor: Actor): Promise<Result<null>> {
  const delegation = await findDelegation(id);
  if (!delegation || (delegation.userId !== actor.id && !isAdmin(actor))) return { ok: false, code: "NOT_FOUND", message: "Not found." };
  if (!(await endDelegation(id, actor.id))) return { ok: false, code: "ALREADY_ENDED", message: "This out-of-office has already ended." };
  await recordAudit({ actorUserId: actor.id, action: "DELEGATION_ENDED", entityType: "USER", entityId: delegation.userId, metadata: { delegationId: id } });
  await tellBoth(delegation.userId, delegation.userName, delegation.delegateId, delegation.delegateName, "", false);
  return { ok: true, value: null };
}

// v1.7.0 (A7): when cover ends (early or by date), both are told how many
// approvals are back with the person. Tasks always stayed theirs (a
// delegate acts for them), so nothing moves; queues follow the dates.
// v1.111.0 (D-648): with no delegate (not an approver) only the person is
// told, in words without a cover person.
export async function tellBoth(userId: number, userName: string, delegateId: number | null, delegateName: string | null, when: string, started: boolean): Promise<void> {
  try {
    const title = started ? "Out-of-office set" : "Out-of-office ended";
    const waiting = started ? 0 : await pendingFor(userId);
    const back = waiting ? ` ${waiting} approval${waiting === 1 ? " is" : "s are"} waiting for you in Waiting for me.` : "";
    if (delegateId === null || delegateName === null) {
      const text = started ? `You're out of office ${when}. Your Work tasks due on those days move to the next working day.` : `Your out-of-office has ended.${back}`;
      await notify({ eventType: started ? "DELEGATION_STARTED" : "DELEGATION_ENDED", userId, title, message: text, email: { subject: title, text }, whatsappVariables: null });
      return;
    }
    await notify({
      eventType: started ? "DELEGATION_STARTED" : "DELEGATION_ENDED",
      userId,
      title,
      message: started ? `${delegateName} can approve for you ${when}.` : `${delegateName} can no longer approve for you.${back}`,
      email: { subject: title, text: started ? `${delegateName} can approve on your behalf ${when}.` : `${delegateName} can no longer approve on your behalf.${back}` },
      whatsappVariables: null,
    });
    await notify({
      eventType: started ? "DELEGATION_STARTED" : "DELEGATION_ENDED",
      userId: delegateId,
      title: started ? `You're covering for ${userName}` : `No longer covering for ${userName}`,
      message: started ? `You can approve for ${userName} ${when}. Their approvals appear in Waiting for me.` : `You no longer approve for ${userName}.${waiting ? ` Their ${waiting} pending approval${waiting === 1 ? " has" : "s have"} gone back to them.` : ""}`,
      email: {
        subject: started ? `You're covering for ${userName}` : `No longer covering for ${userName}`,
        text: started ? `${userName} named you as their delegate ${when}. Their pending approvals appear in "Waiting for me".` : `You no longer approve on behalf of ${userName}.`,
      },
      whatsappVariables: null,
    });
  } catch (error) {
    logError("delegation: notify failed", error);
  }
}

// v1.85.3: a back-dated out-of-office that is already over.
async function tellRecorded(userId: number, delegateName: string | null, startsOn: string, endsOn: string): Promise<void> {
  try {
    const title = "Out-of-office recorded";
    const text = `Your out-of-office from ${startsOn} to ${endsOn}${delegateName ? ` (cover: ${delegateName})` : ""} is recorded. Those dates are over, so nothing changes now.`;
    await notify({ eventType: "DELEGATION_STARTED", userId, title, message: text, email: { subject: title, text }, whatsappVariables: null });
  } catch (error) {
    logError("delegation: notify failed", error);
  }
}

async function pendingFor(userId: number): Promise<number> {
  const [rows] = await getDbPool().query<(RowDataPacket & { total: number })[]>(
    `SELECT COUNT(*) AS total FROM approval_tasks t JOIN approval_requests r ON r.id = t.request_id
     WHERE t.approver_id = ? AND t.status = 'PENDING' AND r.status IN ('IN_PROGRESS', 'ON_HOLD') AND r.deleted_at IS NULL`,
    [userId],
  );
  return Number(rows[0]?.total ?? 0);
}
