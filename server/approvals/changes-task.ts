import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { lockRequest, nextRequestNumber } from "@/lib/db/repositories/approvals.repository";
import { appendTaskEvent, findTask, insertTask, updateTask, type TaskRecord } from "@/lib/db/repositories/tasks.repository";
import { addFollower, generalTypeVersion } from "@/lib/db/repositories/work.repository";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { loadWorkingCalendar } from "@/lib/db/repositories/calendar.repository";
import { getSettingValue, getNumberSetting } from "@/server/settings/values";
import { logError } from "@/lib/logging/logger";
import { plainTextAnywhere } from "@/lib/richtext/text";
import { appBaseUrl } from "@/lib/http/app-url";
import { requestPriorityFromJson } from "@/server/approvals/priority";
import { parsePriority } from "@/server/work/import-rules";
import type { TaskPriority } from "@/server/modules/settings";
import { defaultRespondByLocal, parseIndiaLocal, respondByFromDay, respondByText } from "@/server/approvals/respond-by";
import { sentBackRespondBy, SENT_BACK_DAYS_DEFAULT } from "@/server/reports/overdue/model";
import { indiaDate } from "@/server/workflows/calendar";
import type { EngineEvent, InstanceState } from "@/server/engine/types";

// v1.127.0 (D-765, owner 27 Dec 2026: "when an approval is asked for changes
// from the approver it should create a task to that particular requestor ...
// the task should work 2 ways"). When an approver sends a request back for
// changes, the requester gets one ordinary task in Task Management, "Make
// changes: <REQ> <title>", assigned by the approver, due by the respond-by
// date and time (D-766), with the request's priority. The request stays the
// source of truth: the task follows it.
// - Resubmitted (on the request page or from the task's "Changes requested"
//   panel, both through resubmitRequest): the task is Done, "Closed: changes
//   resubmitted on <REQ>".
// - Withdrawn, cancelled, deleted, or moved out of "changes required" by Super
//   Admin by any route (force status, roll back, undo the decision, …): the task
//   is cancelled with a note saying why. Nothing leaves it stale.
// - A new respond-by (Super Admin → Control) moves the task's due date.
// Runs in the same transaction as every change to the request (mutate and the
// request bin), after the work-step mirror. One task per send-back (request,
// round, when asked), made once: never again for the same send-back, even if
// the task was deleted. A requester's own recall (they asked themselves) makes none.
export const CHANGES_TASK_KEY = "__approvalChanges";
export interface ChangesTaskLink {
  requestId: number;
  round: number;
  at: string; // changesRequested.at: which send-back
}

export function changesTaskLink(formData: unknown): ChangesTaskLink | null {
  const value = formData && typeof formData === "object" ? (formData as Record<string, unknown>)[CHANGES_TASK_KEY] : null;
  if (!value || typeof value !== "object") return null;
  const link = value as Record<string, unknown>;
  return typeof link.requestId === "number" && typeof link.round === "number" && typeof link.at === "string" ? { requestId: link.requestId, round: link.round, at: link.at } : null;
}

const OPEN_TASK = ["OPEN", "IN_PROGRESS", "BLOCKED"];
export const CHANGES_TASK_SETTING = "general.changes_task";

// The Super Admin switch (on by default). Task Management switched off: no new task.
export async function changesTaskEnabled(): Promise<boolean> {
  const [own, tasks] = await Promise.all([getSettingValue(CHANGES_TASK_SETTING).catch(() => "ON"), getSettingValue("features.tasks").catch(() => "ON")]);
  return own !== "OFF" && tasks === "ON";
}

async function sentBackDays(): Promise<number> {
  return (await getNumberSetting("general.overdue_report_sent_back_days").catch(() => SENT_BACK_DAYS_DEFAULT)) || SENT_BACK_DAYS_DEFAULT;
}

// The default respond-by for a send-back now (the dialog's prefill, and the
// value used where no date can be given): India "YYYY-MM-DDTHH:mm".
export async function defaultRespondBy(now = new Date(), db: Queryable = getDbPool()): Promise<string> {
  const calendar = await loadWorkingCalendar(db, indiaDate(now));
  return defaultRespondByLocal(now, await sentBackDays(), calendar);
}

// The respond-by of a request waiting for changes: the approver's choice, or
// (sent back before v1.127.0) the overdue report's respond-by day at 6:00 pm.
export async function respondByOf(changes: NonNullable<InstanceState["changesRequested"]>, db: Queryable = getDbPool()): Promise<Date> {
  if (changes.respondBy) return new Date(changes.respondBy);
  const at = new Date(changes.at);
  const calendar = await loadWorkingCalendar(db, indiaDate(at));
  return parseIndiaLocal(respondByFromDay(sentBackRespondBy(at, await sentBackDays(), calendar)))!;
}

export interface ChangesTaskCreated {
  id: number;
  taskNo: string;
}

interface SyncContext {
  actorId: number | null;
  events: readonly EngineEvent[];
}

type LinkRow = RowDataPacket & { id: number; status: string; deleted_at: Date | null; due_at: Date | null; link_round: number | null; link_at: string | null };

export async function syncChangesTask(requestId: number, db: Queryable, ctx: SyncContext): Promise<ChangesTaskCreated | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT r.id, r.request_no, r.title, r.requester_id, r.status, r.round, r.state_json, r.deleted_at, r.form_data_json, v.form_json
     FROM approval_requests r JOIN workflow_versions v ON v.id = r.workflow_version_id WHERE r.id = ?`,
    [requestId],
  );
  const request = rows[0];
  if (!request) return null;
  const state = (typeof request.state_json === "string" ? JSON.parse(request.state_json) : request.state_json) as InstanceState;
  const requesterId = Number(request.requester_id);
  const requestNo = String(request.request_no);
  const changes = state.changesRequested;
  const needs = request.status === "CHANGES_REQUIRED" && !request.deleted_at && changes !== undefined && changes.by !== requesterId;
  const respondBy = needs ? await respondByOf(changes!, db) : null;
  // D-766: the respond-by is kept with the decision (the approval task that asked, in this round).
  if (needs && changes!.respondBy) {
    await db.query(
      `UPDATE approval_tasks SET respond_by_at = ? WHERE request_id = ? AND round = ? AND node_id = ? AND decided_by = ? AND status = 'CHANGES_REQUESTED'
         AND (respond_by_at IS NULL OR respond_by_at <> ?) ORDER BY id DESC LIMIT 1`,
      [respondBy, requestId, Number(request.round), changes!.nodeId, changes!.by, respondBy],
    );
  }
  const [linked] = await db.query<LinkRow[]>(
    `SELECT id, status, deleted_at, due_at,
            JSON_EXTRACT(form_data_json, '$.${CHANGES_TASK_KEY}.round') AS link_round,
            JSON_UNQUOTE(JSON_EXTRACT(form_data_json, '$.${CHANGES_TASK_KEY}.at')) AS link_at
     FROM tasks WHERE related_request_id = ? AND JSON_EXTRACT(form_data_json, '$.${CHANGES_TASK_KEY}') IS NOT NULL ORDER BY id`,
    [requestId],
  );
  const open = linked.filter((row) => !row.deleted_at && OPEN_TASK.includes(String(row.status)));
  if (needs) {
    const round = Number(request.round);
    const same = (row: LinkRow) => Number(row.link_round) === round && row.link_at === changes!.at;
    for (const row of open) {
      // An open task of this send-back: its due follows the respond-by (Super Admin may move it).
      if (same(row)) {
        if ((row.due_at?.getTime() ?? null) !== respondBy!.getTime()) {
          await underTaskLock(row.id, requestId, db, async (task) => {
            if (!(await updateTask(task.id, task.rowVersion, { due_at: respondBy }, db))) return false;
            await appendTaskEvent(task.id, { actorId: ctx.actorId, type: "EDIT", from: task.status, to: task.status, body: `The respond-by on ${requestNo} is now ${respondByText(respondBy!)}`, payload: { dueAt: respondBy!.toISOString(), requestId } }, db);
            return true;
          });
        }
        continue;
      }
      // An open task of an earlier send-back (the request was sent back again
      // without being resubmitted, e.g. after a Super Admin undo): it now stands
      // for this send-back; no second task.
      await underTaskLock(row.id, requestId, db, async (task) => {
        const formData = { ...(task.formData ?? {}), [CHANGES_TASK_KEY]: { requestId, round, at: changes!.at } };
        if (!(await updateTask(task.id, task.rowVersion, { form_data_json: formData, due_at: respondBy }, db))) return false;
        await appendTaskEvent(task.id, { actorId: changes!.by, type: "EDIT", from: task.status, to: task.status, body: `${requestNo} was sent back again: ${plainTextAnywhere(changes!.comment).slice(0, 500)}. Respond by ${respondByText(respondBy!)}.`, payload: { requestId, round, at: changes!.at } }, db);
        return true;
      });
    }
    if (open.length) return null;
    // Made once per send-back (a task deleted, cancelled or done isn't made again).
    if (linked.some(same)) return null;
    if (!(await changesTaskEnabled())) return null;
    const general = await generalTypeVersion(db);
    if (!general) return null;
    return createTask({ requestId, requestNo, title: String(request.title), requesterId, round, changes: changes!, respondBy: respondBy!, priority: priorityOf(request.form_json, request.form_data_json), labelOf: await stepLabel(requestId, changes!.nodeId, db) }, general.versionId, db);
  }
  for (const row of open) await closeTask(row.id, requestId, requestNo, String(request.status), Boolean(request.deleted_at), requesterId, ctx, db);
  return null;
}

function priorityOf(form: unknown, formData: unknown): TaskPriority {
  const priority = requestPriorityFromJson(form, formData);
  return (priority && parsePriority(priority.label.split(",")[0] ?? "")) || "NORMAL";
}

async function stepLabel(requestId: number, nodeId: string, db: Queryable): Promise<string> {
  const [rows] = await db.query<RowDataPacket[]>("SELECT node_label FROM approval_tasks WHERE request_id = ? AND node_id = ? ORDER BY id DESC LIMIT 1", [requestId, nodeId]);
  return rows[0] ? String(rows[0].node_label) : nodeId;
}

async function createTask(
  input: { requestId: number; requestNo: string; title: string; requesterId: number; round: number; changes: NonNullable<InstanceState["changesRequested"]>; respondBy: Date; priority: TaskPriority; labelOf: string },
  typeVersionId: number,
  db: Queryable,
): Promise<ChangesTaskCreated> {
  const [people] = await db.query<RowDataPacket[]>("SELECT name FROM users WHERE id = ?", [input.changes.by]);
  const approverName = people[0] ? String(people[0].name) : "The approver";
  const link = `${appBaseUrl().replace(/\/$/, "")}/users/requests/${input.requestId}`;
  const taskNo = await nextRequestNumber("TSK", db);
  const description = [
    `${approverName} asked for changes at "${input.labelOf}" on ${input.requestNo}.`,
    `What to change: ${plainTextAnywhere(input.changes.comment).slice(0, 2000)}`,
    `Respond by: ${respondByText(input.respondBy)}${input.changes.respondByDefault ? " (the default: no date could be chosen where it was sent back)" : ""}.`,
    `Make the changes in "Changes requested" below and press Resubmit for approval, or open the request: ${link}. This task closes when the request is resubmitted.`,
  ].join("\n\n");
  const id = await insertTask(
    {
      taskNo,
      typeVersionId,
      title: `Make changes: ${input.requestNo} ${input.title}`.slice(0, 200),
      description,
      priority: input.priority,
      createdBy: input.changes.by,
      assigneeId: input.requesterId,
      dueAt: input.respondBy,
      startsOn: null,
      formData: { [CHANGES_TASK_KEY]: { requestId: input.requestId, round: input.round, at: input.changes.at } },
      relatedRequestId: input.requestId,
      submissionKey: null,
    },
    db,
  );
  await addFollower(id, input.requesterId, "ASSIGNEE", input.changes.by, db);
  await appendTaskEvent(id, { actorId: input.changes.by, type: "CREATED", to: "OPEN", body: `From ${input.requestNo}: changes asked at "${input.labelOf}"`, payload: { assigneeId: input.requesterId, requestId: input.requestId, round: input.round } }, db);
  await recordAudit({ actorUserId: input.changes.by, action: "CHANGES_TASK_CREATED", entityType: "TASK", entityId: id, metadata: { taskNo, requestId: input.requestId, requestNo: input.requestNo, round: input.round, respondBy: input.respondBy.toISOString() } }, db);
  return { id, taskNo };
}

// Why the task closes, and how (Done only when the requester resubmitted).
export function closingNote(input: { requestNo: string; status: string; deleted: boolean; requesterId: number; events: readonly EngineEvent[] }): { done: boolean; note: string } {
  const { requestNo, events } = input;
  const override = events.find((event): event is Extract<EngineEvent, { type: "SUPER_ADMIN_OVERRIDE" }> => event.type === "SUPER_ADMIN_OVERRIDE");
  const withdrawn = events.find((event): event is Extract<EngineEvent, { type: "WITHDRAWN" }> => event.type === "WITHDRAWN");
  if (input.deleted || events.some((event) => event.type === "DELETED")) return { done: false, note: `Cancelled: ${requestNo} was deleted` };
  if (events.some((event) => event.type === "RESUBMITTED") && !override) return { done: true, note: `Closed: changes resubmitted on ${requestNo}` };
  if (override) return { done: false, note: `Cancelled: Super Admin ${override.summary} on ${requestNo} (${override.reason}). No changes are needed from you now.`.slice(0, 1000) };
  if (withdrawn) return { done: false, note: withdrawn.actorId === input.requesterId ? `Cancelled: ${requestNo} was withdrawn` : `Cancelled: ${requestNo} was cancelled` };
  const word: Record<string, string> = { APPROVED: "approved", REJECTED: "rejected", CANCELLED: "cancelled", IN_PROGRESS: "back with the approvers", ON_HOLD: "on hold" };
  return { done: false, note: `Cancelled: ${requestNo} is no longer waiting for your changes (it is ${word[input.status] ?? input.status.toLowerCase()})` };
}

async function closeTask(taskId: number, requestId: number, requestNo: string, status: string, deleted: boolean, requesterId: number, ctx: SyncContext, db: Queryable): Promise<void> {
  const { done, note } = closingNote({ requestNo, status, deleted, requesterId, events: ctx.events });
  await underTaskLock(taskId, requestId, db, async (task) => {
    const now = new Date();
    const changes = done ? { status: "COMPLETED", completed_by: requesterId, completed_at: now, completion_note: note } : { status: "CANCELLED", cancelled_by: ctx.actorId, cancelled_at: now };
    if (!(await updateTask(task.id, task.rowVersion, changes, db))) return false;
    await appendTaskEvent(task.id, { actorId: ctx.actorId, type: done ? "COMPLETE" : "CANCEL", from: task.status, to: done ? "COMPLETED" : "CANCELLED", body: note, payload: { requestId } }, db);
    await recordAudit({ actorUserId: ctx.actorId, action: done ? "CHANGES_TASK_DONE" : "CHANGES_TASK_CANCELLED", entityType: "TASK", entityId: task.id, metadata: { taskNo: task.taskNo, requestId, requestNo, note } }, db);
    return true;
  });
}

// Lock, re-read, write with the row version (D-347); at most 3 tries, then
// logged and left: a task that can't be brought in line never undoes the request's change.
async function underTaskLock(taskId: number, requestId: number, db: Queryable, apply: (task: TaskRecord) => Promise<boolean>): Promise<void> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const task = await findTask(taskId, db, true);
    if (!task || task.deletedAt || !OPEN_TASK.includes(task.status)) return;
    if (await apply(task)) return;
  }
  logError("changes-task: task changed under the lock three times; left as it is", new Error("row_version mismatch"), { taskId, requestId });
}

// The request page's line ("Task TSK-… created for the requester") and the task page's panel.
export interface ChangesTaskInfo {
  id: number;
  taskNo: string;
  status: string;
  open: boolean;
}
export async function latestChangesTask(requestId: number, db: Queryable = getDbPool()): Promise<ChangesTaskInfo | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, task_no, status FROM tasks WHERE related_request_id = ? AND deleted_at IS NULL AND JSON_EXTRACT(form_data_json, '$.${CHANGES_TASK_KEY}') IS NOT NULL ORDER BY id DESC LIMIT 1`,
    [requestId],
  );
  const row = rows[0];
  return row ? { id: Number(row.id), taskNo: String(row.task_no), status: String(row.status), open: OPEN_TASK.includes(String(row.status)) } : null;
}

// D-768 (owner: "give requests already in CHANGES_REQUIRED their task, once and
// idempotently"): run by the job runner (like the work-step backfill, QA-WF-09),
// only while the switch is on. Each request is locked and synced as on any
// change; a send-back that already has (or had) its task is left alone. At most
// 100 per run. Its due date is the request's existing respond-by (D-766).
export async function backfillChangesTasks(): Promise<{ requests: number; created: number }> {
  if (!(await changesTaskEnabled())) return { requests: 0, created: 0 };
  const [rows] = await getDbPool().query<RowDataPacket[]>(
    `SELECT r.id FROM approval_requests r
     WHERE r.status = 'CHANGES_REQUIRED' AND r.deleted_at IS NULL AND r.archived_at IS NULL
       AND JSON_EXTRACT(r.state_json, '$.changesRequested.by') <> r.requester_id
       AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.related_request_id = r.id
                         AND JSON_EXTRACT(t.form_data_json, '$.${CHANGES_TASK_KEY}.round') = r.round
                         AND JSON_UNQUOTE(JSON_EXTRACT(t.form_data_json, '$.${CHANGES_TASK_KEY}.at')) = JSON_UNQUOTE(JSON_EXTRACT(r.state_json, '$.changesRequested.at')))
     ORDER BY r.id LIMIT 100`,
  );
  let created = 0;
  for (const row of rows) {
    const made = await withTransaction(async (connection) => {
      await lockRequest(Number(row.id), connection);
      return syncChangesTask(Number(row.id), connection, { actorId: null, events: [] });
    });
    if (made) created += 1;
  }
  return { requests: rows.length, created };
}
