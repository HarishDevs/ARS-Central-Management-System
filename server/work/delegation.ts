import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { insertOutbox } from "@/lib/db/repositories/outbox.repository";
import { nextRequestNumber } from "@/lib/db/repositories/approvals.repository";
import { appendTaskEvent, findTask, insertTask, personFacts, updateTask, type TaskRecord } from "@/lib/db/repositories/tasks.repository";
import * as repo from "@/lib/db/repositories/work.repository";
import { versionWithType } from "@/lib/db/repositories/module-types.repository";
import { afterResponse } from "@/lib/http/after-response";
import { deliverOutbox } from "@/server/approvals/service";
import { workMirrorLink } from "@/server/approvals/work-mirror";
import { changesTaskLink } from "@/server/approvals/changes-task";
import { taskMessages } from "@/server/modules/messages";
import { mayCreate, parseTaskSettings } from "@/server/modules/settings";
import { allowedTaskActions, mayAssignTo, OPEN_STATUSES } from "@/server/modules/task-rules";
import type { TaskActor } from "@/server/modules/tasks";
import type { NotifyInput } from "@/server/notifications/notify";
import { checkHoliday, holidayMessage, type HolidayHit } from "@/server/work/holidays";
import { holidayContext } from "@/server/work/holiday-store";
import { indiaDay, positionBetween } from "@/server/work/rules";
import { isAdminRoles, rightsOn, taskViewerFor, workViewer } from "@/server/work/task-access";
import { dueFromDay, type WorkResult } from "@/server/work/service";
import {
  delegateRefusal,
  delegationRefusal,
  delegationShapeProblem,
  delegationText,
  MAX_SUBTASK_DEPTH,
  refusalMessage,
  subtaskKey,
  type DelegateFacts,
  type DelegationMode,
} from "@/server/work/delegation-rules";

// v1.97.0 (D-491..D-500, owner 30 Nov 2026: "if a task is assigned to a person
// that assignee should be able to create subtask against that task and assign
// to others and the assignee can delegate the task to single or multiple
// people"). Delegate a task:
//   SUBTASKS ("Subtask per person", owner's answer): one subtask per person
//     under the task, same title, description and priority, each with its own
//     due date; the delegator stays the task's assignee and completes it when
//     the subtasks are done.
//   HANDOVER (one person): the assignee changes to them; the previous
//     assignee stays as a collaborator ("Stays as follower", owner's answer);
//     the creator keeps all their rights.
// Every check runs here on the server; the change is one transaction under a
// row lock on the task, with a one-time key so a double click or a retry
// never delegates twice.
export interface DelegateInput {
  taskId: number;
  mode: string;
  people: { userId: number; dueDay: string }[];
  note: string;
  key: string;
  holidayOk?: boolean;
}
export type DelegateOutcome = { mode: DelegationMode; subtaskIds: number[]; repeated?: boolean };

const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });
const holidayFail = (hit: HolidayHit): { ok: false; message: string; holiday: HolidayHit } => ({ ok: false, message: holidayMessage(hit), holiday: hit });
const NOT_FOUND = "Not found.";
const CHANGED = "Someone changed this task while you were looking. Reload and try again.";
const info = (task: Pick<TaskRecord, "id" | "taskNo" | "title" | "dueAt">) => ({ id: task.id, taskNo: task.taskNo, title: task.title, dueAt: task.dueAt });

async function send(ids: number[]) {
  if (ids.length) await afterResponse("delegation messages", () => deliverOutbox(ids));
}

// Subtasks already made with this key (a repeat of the same delegation).
async function madeWithKey(actorId: number, keys: readonly string[], db: Queryable): Promise<number[]> {
  const [rows] = await db.query<RowDataPacket[]>("SELECT id FROM tasks WHERE created_by = ? AND submission_key IN (?) ORDER BY id", [actorId, keys]);
  return rows.map((row) => Number(row.id));
}
// A hand-over already done with this key.
async function handedOverWithKey(taskId: number, key: string, db: Queryable): Promise<boolean> {
  const [rows] = await db.query<RowDataPacket[]>("SELECT 1 FROM task_events WHERE task_id = ? AND event_type = 'REASSIGN' AND JSON_UNQUOTE(JSON_EXTRACT(payload_json, '$.key')) = ? LIMIT 1", [taskId, key]);
  return rows.length > 0;
}
// People who already have an open delegated subtask of this task (D-498: never two).
async function openDelegatedTo(taskId: number, db: Queryable): Promise<number[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    "SELECT assignee_id FROM tasks WHERE parent_task_id = ? AND delegation_kind = 'SUBTASK' AND deleted_at IS NULL AND status IN ('OPEN', 'IN_PROGRESS', 'BLOCKED')",
    [taskId],
  );
  return rows.map((row) => Number(row.assignee_id));
}

export async function delegateTask(input: DelegateInput, actor: TaskActor): Promise<WorkResult<DelegateOutcome>> {
  const note = (input.note ?? "").trim();
  const shape = delegationShapeProblem({ mode: input.mode, people: input.people, note, key: input.key });
  if (shape) return fail(shape);
  const mode = input.mode as DelegationMode;
  const key = input.key.toLowerCase();

  const task = await findTask(input.taskId);
  if (!task || task.deletedAt) return fail(NOT_FOUND);
  const viewer = await workViewer(actor);
  const rights = await rightsOn(task, viewer);
  if (!rights.view) return fail(NOT_FOUND);

  // A repeat of a delegation that already happened answers as before (D-498).
  const keys = input.people.map((person) => subtaskKey(key, person.userId));
  if (mode === "SUBTASKS") {
    const made = await madeWithKey(actor.id, keys, getDbPool());
    if (made.length) return { ok: true, value: { mode, subtaskIds: made, repeated: true }, message: "Already delegated." };
  } else if (await handedOverWithKey(task.id, key, getDbPool())) return { ok: true, value: { mode, subtaskIds: [], repeated: true }, message: "Already handed over." };

  // Who may delegate, and how (D-495).
  const ctx = await versionWithType(task.typeVersionId);
  if (!ctx) return fail(NOT_FOUND);
  const taskSettings = parseTaskSettings(ctx.version.settings);
  const isAssignee = task.assigneeId === actor.id;
  const canReassign = !isAssignee && mode === "HANDOVER" ? allowedTaskActions(task, await taskViewerFor(task, actor), taskSettings).has("REASSIGN") : false;
  const refusal = delegationRefusal(mode, {
    isAssignee,
    canEdit: rights.edit,
    canReassign,
    allowReassign: taskSettings.allowReassign,
    commenter: Boolean(rights.commenter),
    open: OPEN_STATUSES.includes(task.status),
    archived: Boolean(task.archivedAt),
  });
  if (refusal) return fail(refusal);
  if (mode === "HANDOVER") {
    // A request's work step and a ticket's task are handed over where they come from (D-269, v1.55.0).
    if (workMirrorLink(task.formData)) return fail(`This task is a work step of ${task.relatedRequestNo ?? "a request"}: hand it over on the request.`);
    if (task.ticketId) return fail("This task carries out a ticket: its coordinator reassigns it on the ticket.");
    // v1.127.0 (D-765): only the requester can resubmit, so their "Make changes" task stays theirs.
    if (changesTaskLink(task.formData)) return fail(`This task is for the person who raised ${task.relatedRequestNo ?? "the request"}: only they can resubmit it.`);
  } else if (task.depth + 1 > MAX_SUBTASK_DEPTH) return fail(`Subtasks go at most ${MAX_SUBTASK_DEPTH} levels deep, so this task can't get subtasks. Hand it over instead, or delegate its parent task.`);

  // Subtasks are General tasks, like every other subtask (quickAddTask); a hand-over keeps the task's own type.
  let typeVersionId = task.typeVersionId;
  let settings = taskSettings;
  const me = await personFacts(actor.id);
  if (!me) return fail(NOT_FOUND);
  if (mode === "SUBTASKS") {
    const general = await repo.generalTypeVersion();
    if (!general) return fail("The General task type is switched off. Ask IT to switch it on in Admin → Task types.");
    const generalCtx = await versionWithType(general.versionId);
    settings = parseTaskSettings(generalCtx?.version.settings);
    if (!mayCreate(settings.access, { id: actor.id, departmentId: me.departmentId })) return fail("You can't create tasks of the General type, so you can't delegate as subtasks.");
    typeVersionId = general.versionId;
  }

  // The people (D-496): active, not break-glass, assignable by this person under the type's rules.
  const ids = input.people.map((person) => person.userId);
  const [flags] = await getDbPool().query<RowDataPacket[]>("SELECT id, is_break_glass FROM users WHERE id IN (?)", [ids]);
  const breakGlass = new Set(flags.filter((row) => Number(row.is_break_glass) === 1).map((row) => Number(row.id)));
  const admin = isAdminRoles(actor.roles);
  const already = mode === "SUBTASKS" ? await openDelegatedTo(task.id, getDbPool()) : [];
  const people: (DelegateFacts & { departmentId: number | null; dueAt: Date; dueDay: string })[] = [];
  const refused: { name: string; reason: string }[] = [];
  const parentDue = task.dueAt ? indiaDay(task.dueAt) : new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  for (const item of input.people) {
    const facts = await personFacts(item.userId);
    const person: DelegateFacts | null = facts
      ? {
          id: facts.id,
          name: facts.name,
          active: facts.active,
          breakGlass: breakGlass.has(facts.id),
          assignable: mayAssignTo(settings, { creatorId: actor.id, creatorDepartmentId: me.departmentId, creatorTeamIds: viewer.teamIds, candidate: facts }, admin),
        }
      : null;
    const reason = delegateRefusal(mode, person, { actorId: actor.id, assigneeId: task.assigneeId, openDelegatedTo: already });
    if (reason || !person || !facts) {
      refused.push({ name: facts?.name ?? `person ${item.userId}`, reason: reason ?? "not found" });
      continue;
    }
    // D-499: each subtask has its own due date (the task's by default); a hand-over keeps the task's.
    const dueDay = mode === "SUBTASKS" && item.dueDay ? item.dueDay : "";
    const dueAt = dueDay ? dueFromDay(dueDay) : (task.dueAt ?? dueFromDay(parentDue));
    if (!dueAt) return fail(`Choose a valid due date for ${person.name}.`);
    people.push({ ...person, departmentId: facts.departmentId, dueAt, dueDay });
  }
  if (refused.length) return fail(refusalMessage(refused));
  // D-217: a due date on a holiday comes back to the person to keep or move.
  for (const person of people) {
    if (!person.dueDay || person.dueDay.slice(0, 10) === parentDue) continue;
    const { settings: holidays, calendar } = await holidayContext(undefined, person.departmentId, person.id);
    const hit = checkHoliday(person.dueDay.slice(0, 10), "due", calendar, holidays, Boolean(input.holidayOk));
    if (hit) return holidayFail(hit);
  }

  const names = people.map((person) => person.name);
  const story = delegationText(mode, actor.name, names);
  const outcome = await withTransaction(async (connection): Promise<{ error: string } | { value: DelegateOutcome; outbox?: number[] }> => {
    const fresh = await findTask(task.id, connection, true);
    if (!fresh || fresh.deletedAt) return { error: NOT_FOUND };
    // The same key again while the first one ran: answer as before.
    if (mode === "SUBTASKS") {
      const made = await madeWithKey(actor.id, keys, connection);
      if (made.length) return { value: { mode, subtaskIds: made, repeated: true } };
    } else if (await handedOverWithKey(fresh.id, key, connection)) return { value: { mode, subtaskIds: [], repeated: true } };
    if (fresh.assigneeId !== task.assigneeId || fresh.status !== task.status || fresh.rowVersion !== task.rowVersion || fresh.archivedAt) return { error: CHANGED };
    const messages: NotifyInput[] = [];
    const tell = new Set<number>([fresh.createdBy, fresh.assignedBy, fresh.assigneeId]);
    tell.delete(actor.id);
    for (const person of people) tell.delete(person.id);

    if (mode === "SUBTASKS") {
      const taken = await openDelegatedTo(fresh.id, connection);
      const twice = people.filter((person) => taken.includes(person.id));
      if (twice.length) return { error: refusalMessage(twice.map((person) => ({ name: person.name, reason: "already has an open delegated subtask of this task" }))) };
      const subtaskIds: number[] = [];
      for (const [index, person] of people.entries()) {
        const taskNo = await nextRequestNumber("TSK", connection);
        const id = await insertTask(
          { taskNo, typeVersionId, title: fresh.title, description: fresh.description, priority: fresh.priority, createdBy: actor.id, assigneeId: person.id, dueAt: person.dueAt, startsOn: null, formData: {}, relatedRequestId: null, submissionKey: keys[input.people.findIndex((item) => item.userId === person.id)] ?? keys[index]! },
          connection,
        );
        const top = await repo.lastSubtaskPosition(fresh.id, connection);
        await repo.setTaskTree(id, { parentTaskId: fresh.id, rootTaskId: fresh.rootTaskId ?? fresh.id, depth: fresh.depth + 1, position: positionBetween(top, null) }, connection);
        await connection.query("UPDATE tasks SET delegated_by = ?, delegation_kind = 'SUBTASK', delegated_at = UTC_TIMESTAMP() WHERE id = ?", [actor.id, id]);
        await appendTaskEvent(id, { actorId: actor.id, type: "CREATED", to: "OPEN", body: note ? `Delegated by ${actor.name}: ${note}` : `Delegated by ${actor.name}`, payload: { assigneeId: person.id, dueAt: person.dueAt.toISOString(), priority: fresh.priority, parentId: fresh.id, delegatedBy: actor.id } }, connection);
        await repo.addFollower(id, actor.id, "CREATOR", actor.id, connection);
        await repo.addFollower(id, person.id, "ASSIGNEE", actor.id, connection);
        await recordAudit({ actorUserId: actor.id, action: "TASK_CREATED", entityType: "TASK", entityId: id, sessionId: actor.sessionId, ipAddress: actor.ipAddress ?? null, metadata: { taskNo, parentId: fresh.id, delegated: true } }, connection);
        messages.push(taskMessages.assigned({ id, taskNo, title: fresh.title, dueAt: person.dueAt }, person.id, actor.name));
        subtaskIds.push(id);
      }
      await appendTaskEvent(fresh.id, { actorId: actor.id, type: "DELEGATED", from: fresh.status, to: fresh.status, body: note ? `${story}: ${note}` : story, payload: { mode, to: people.map((person) => person.id), subtaskIds, key } }, connection);
      await recordAudit({ actorUserId: actor.id, action: "TASK_DELEGATED", entityType: "TASK", entityId: fresh.id, sessionId: actor.sessionId, ipAddress: actor.ipAddress ?? null, metadata: { taskNo: fresh.taskNo, mode, to: people.map((person) => person.id), subtaskIds } }, connection);
      for (const to of tell) messages.push(taskMessages.updated(info(fresh), to, `delegated to ${names.join(", ")} (one subtask each)`));
      return { value: { mode, subtaskIds }, outbox: await insertOutbox(null, messages, connection) };
    }

    // HANDOVER: the assignee changes. Handed over by its assignee, the task
    // keeps who assigned it (so the delegator becomes a collaborator only);
    // handed over by the creator or IT, it is a reassignment (assigned_by = them).
    const person = people[0]!;
    const byAssignee = fresh.assigneeId === actor.id;
    const changed = await updateTask(fresh.id, fresh.rowVersion, { assignee_id: person.id, assigned_by: byAssignee ? fresh.assignedBy : actor.id, assigned_at: new Date() }, connection);
    if (!changed) return { error: CHANGED };
    await connection.query("UPDATE tasks SET delegated_by = ?, delegation_kind = 'HANDOVER', delegated_at = UTC_TIMESTAMP() WHERE id = ?", [fresh.assigneeId, fresh.id]);
    await repo.addFollower(fresh.id, person.id, "ASSIGNEE", actor.id, connection);
    // "Stays as follower" (owner): the previous assignee keeps seeing it, comments and is told how it goes.
    await repo.addFollower(fresh.id, fresh.assigneeId, "MANUAL", actor.id, connection);
    await repo.clearPlacements(fresh.id, connection);
    await appendTaskEvent(fresh.id, { actorId: actor.id, type: "REASSIGN", from: fresh.status, to: fresh.status, body: note ? `${story}: ${note}` : story, payload: { from: fresh.assigneeId, to: person.id, delegated: true, key } }, connection);
    await recordAudit({ actorUserId: actor.id, action: "TASK_DELEGATED", entityType: "TASK", entityId: fresh.id, sessionId: actor.sessionId, ipAddress: actor.ipAddress ?? null, metadata: { taskNo: fresh.taskNo, mode, from: fresh.assigneeId, to: person.id } }, connection);
    messages.push(taskMessages.assigned(info(fresh), person.id, actor.name));
    for (const to of tell) messages.push(taskMessages.updated(info(fresh), to, `delegated to ${person.name}`));
    return { value: { mode, subtaskIds: [] }, outbox: await insertOutbox(null, messages, connection) };
  });
  if ("error" in outcome) return fail(outcome.error);
  if (outcome.outbox) await send(outcome.outbox);
  const value = outcome.value;
  if (value.repeated) return { ok: true, value, message: mode === "SUBTASKS" ? "Already delegated." : "Already handed over." };
  return { ok: true, value, message: mode === "SUBTASKS" ? `Delegated: ${value.subtaskIds.length} ${value.subtaskIds.length === 1 ? "subtask" : "subtasks"} made, one for each person. You keep the task.` : `Handed over to ${names[0]}. You follow it as a collaborator.` };
}

// What the task page needs to offer Delegate (the same rules; the server checks again).
// `rights`: the person's rights on the task (rightsOn), already worked out by the caller.
export async function delegationChoices(task: TaskRecord, actor: { id: number; roles: readonly string[] }, rights: { view: boolean; edit: boolean; commenter?: boolean }): Promise<{ subtasks: boolean; handover: boolean }> {
  if (task.deletedAt) return { subtasks: false, handover: false };
  const ctx = await versionWithType(task.typeVersionId);
  if (!ctx || !rights.view) return { subtasks: false, handover: false };
  const settings = parseTaskSettings(ctx.version.settings);
  const isAssignee = task.assigneeId === actor.id;
  const base = { isAssignee, canEdit: rights.edit, allowReassign: settings.allowReassign, commenter: Boolean(rights.commenter), open: OPEN_STATUSES.includes(task.status), archived: Boolean(task.archivedAt) };
  const canReassign = !isAssignee && allowedTaskActions(task, await taskViewerFor(task, actor), settings).has("REASSIGN");
  return {
    subtasks: !delegationRefusal("SUBTASKS", { ...base, canReassign }) && task.depth + 1 <= MAX_SUBTASK_DEPTH,
    handover: !delegationRefusal("HANDOVER", { ...base, canReassign }) && !workMirrorLink(task.formData) && !changesTaskLink(task.formData) && !task.ticketId,
  };
}
