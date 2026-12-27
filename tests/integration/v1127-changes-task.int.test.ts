import { beforeAll, describe, expect, it, vi } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { clearSetting, upsertSetting } from "@/lib/db/repositories/settings.repository";
import { findTask, listTaskEvents } from "@/lib/db/repositories/tasks.repository";
import { createWorkflow, decideTask, overrideRequest, publishVersion, recallRequest, resubmitRequest, submitRequest, withdrawRequest, type Actor } from "@/server/approvals/service";
import { parseIndiaLocal, toIndiaLocal } from "@/server/approvals/respond-by";
import { createUser, pendingTaskKey } from "./helpers";

// v1.127.0 (D-765..D-770), on real MySQL: an approver's send-back makes one
// "Make changes" task for the requester (assigned by the approver, due by the
// respond-by date and time, the request's priority, linked to the request and
// the round); the respond-by is required, in the future, kept with the decision
// (approval_tasks.respond_by_at) and defaulted (and marked) where none could be
// given; one message (no separate task message); resubmitting closes the task as
// Done, any other way out of "changes required" cancels it with a note (withdraw,
// Super Admin force / undo, delete); Super Admin moves the respond-by and the
// task follows; nobody finishes, cancels, re-dates or deletes it by hand; a
// recall makes none; the switch; the backfill is once only; the overdue report
// lists the send-back once (not again under Tasks); the request page's view.
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

const { syncChangesTask, backfillChangesTasks, CHANGES_TASK_KEY } = await import("@/server/approvals/changes-task");
const { actOnTask, loadTaskFor } = await import("@/server/modules/tasks");
const work = await import("@/server/work/service");
const { loadRequestView } = await import("@/server/approvals/view");
const { deleteRequest } = await import("@/server/approvals/delete");
const { collectSentBack, collectOverdue } = await import("@/server/reports/overdue/collect");
const { withTransaction } = await import("@/lib/db/transaction");

const db = () => getDbPool();
const tag = Date.now().toString(36).toUpperCase();
const p = {} as Record<"admin" | "approver" | "requester" | "other", Actor>;
let workflowId = 0;
const ALL = ["APPROVAL", "TASK", "PROJECT", "INFORMATION", "MEETING", "TICKET"] as never;
const taskActor = (who: Actor) => ({ id: who.id, name: `T${who.id}`, roles: who.roles as string[], modules: ALL, sessionId: "v1127", ipAddress: null });
// A respond-by a few days ahead, India "YYYY-MM-DDTHH:mm".
const ahead = (days: number, time = "17:30") => `${toIndiaLocal(new Date(Date.now() + days * 86_400_000)).slice(0, 10)}T${time}`;

async function raise(title: string, priority = "Critical"): Promise<number> {
  const result = await submitRequest({ workflowId, title, fields: { note: "x", priority }, allowDuplicate: true }, p.requester);
  if (!result.ok) throw new Error(result.message);
  return result.value.requestId;
}
async function sendBack(requestId: number, respondBy?: string): Promise<void> {
  const result = await decideTask({ requestId, taskKey: await pendingTaskKey(requestId, p.approver.id), decision: "REQUEST_CHANGES", comment: "Attach the second quote", ...(respondBy === undefined ? {} : { respondBy }) }, p.approver);
  if (!result.ok) throw new Error(result.message);
}
async function changesTasks(requestId: number) {
  const [rows] = await db().query<RowDataPacket[]>(
    `SELECT id, task_no, title, status, assignee_id, assigned_by, created_by, due_at, priority, related_request_id, deleted_at, form_data_json FROM tasks
     WHERE related_request_id = ? AND JSON_EXTRACT(form_data_json, '$.${CHANGES_TASK_KEY}') IS NOT NULL ORDER BY id`,
    [requestId],
  );
  return rows;
}
async function outbox(requestId: number, eventType: string) {
  const [rows] = await db().query<RowDataPacket[]>("SELECT payload_json FROM notification_outbox WHERE request_id = ? AND JSON_UNQUOTE(JSON_EXTRACT(payload_json, '$.eventType')) = ?", [requestId, eventType]);
  return rows.map((row) => (typeof row.payload_json === "string" ? JSON.parse(row.payload_json) : row.payload_json) as { userId: number; message: string; email?: { text: string } });
}

beforeAll(async () => {
  const actor = async (name: string, roles: Actor["roles"] = ["USER"]) => ({ id: await createUser({ name, roles: [...roles] as never }), roles });
  p.admin = await actor(`CT Admin ${tag}`, ["USER", "IT_ADMIN", "SUPER_ADMIN"]);
  p.approver = await actor(`CT Approver ${tag}`);
  p.requester = await actor(`CT Requester ${tag}`);
  p.other = await actor(`CT Other ${tag}`);
  const created = await createWorkflow(
    {
      code: `CT_${tag}`,
      name: `V1127 changes task ${tag}`,
      kind: "PREDEFINED",
      requestPrefix: "CT",
      form: [
        { key: "note", label: "Note", type: "TEXT", required: false },
        { key: "priority", label: "Priority", type: "CHOICE", required: false, options: ["Critical", "Normal"] },
      ],
      definition: {
        nodes: [
          { id: "start", kind: "START", label: "Start" },
          { id: "fin", kind: "APPROVAL", label: "Finance check", approvers: [{ type: "USER", userId: p.approver.id }], completion: { type: "ALL" } },
          { id: "end", kind: "END", label: "End" },
        ],
        edges: [
          { id: "e1", from: "start", to: "fin" },
          { id: "e2", from: "fin", to: "end" },
        ],
      },
    },
    p.admin,
  );
  if (!created.ok) throw new Error(created.message);
  await publishVersion(created.value.versionId, p.admin);
  workflowId = created.value.workflowId;
});

describe("send back → one task for the requester", () => {
  let id = 0;
  const respondBy = ahead(3);
  beforeAll(async () => {
    id = await raise("CT laptop");
    await sendBack(id, respondBy);
  });
  it("Make changes: assigned to the requester by the approver, due by the respond-by, the request's priority, linked to the request and round", async () => {
    const rows = await changesTasks(id);
    expect(rows).toHaveLength(1);
    const task = rows[0]!;
    const [request] = await db().query<RowDataPacket[]>("SELECT request_no FROM approval_requests WHERE id = ?", [id]);
    expect(task.title).toBe(`Make changes: ${request[0]!.request_no} CT laptop`);
    expect(task).toMatchObject({ status: "OPEN", assignee_id: p.requester.id, assigned_by: p.approver.id, created_by: p.approver.id, priority: "URGENT", related_request_id: id });
    expect((task.due_at as Date).toISOString()).toBe(parseIndiaLocal(respondBy)!.toISOString());
    const link = (typeof task.form_data_json === "string" ? JSON.parse(task.form_data_json) : task.form_data_json)[CHANGES_TASK_KEY];
    expect(link).toMatchObject({ requestId: id, round: 1 });
    const full = await findTask(Number(task.id));
    expect(full!.description).toContain("Attach the second quote");
    expect(full!.description).toContain("Respond by:");
  });
  it("the respond-by is kept with the decision (approval_tasks.respond_by_at) and on the request's state", async () => {
    const [rows] = await db().query<RowDataPacket[]>("SELECT respond_by_at FROM approval_tasks WHERE request_id = ? AND status = 'CHANGES_REQUESTED'", [id]);
    expect((rows[0]!.respond_by_at as Date).toISOString()).toBe(parseIndiaLocal(respondBy)!.toISOString());
  });
  it("one message to the requester with the respond-by and the task link; no separate task message", async () => {
    const [task] = await changesTasks(id);
    const messages = await outbox(id, "CHANGES_REQUESTED");
    expect(messages).toHaveLength(1);
    expect(messages[0]!.userId).toBe(p.requester.id);
    expect(messages[0]!.message).toContain(`/users/tasks/${task!.id}`);
    expect(messages[0]!.email!.text).toContain("Respond by:");
    expect(await outbox(id, "TASK_ASSIGNED")).toHaveLength(0);
  });
  it("the request page's view: the respond-by and the task", async () => {
    const view = await loadRequestView(id, p.approver);
    expect(view!.changesRespondBy).toBe(parseIndiaLocal(respondBy)!.toISOString());
    expect(view!.changesTask).toMatchObject({ open: true });
  });
  it("the requester and the approver open it; someone else doesn't", async () => {
    const [task] = await changesTasks(id);
    expect(await loadTaskFor(Number(task!.id), taskActor(p.requester))).not.toBeNull();
    expect(await loadTaskFor(Number(task!.id), taskActor(p.approver))).not.toBeNull();
    expect(await loadTaskFor(Number(task!.id), taskActor(p.other))).toBeNull();
  });
  it("nobody finishes, cancels, re-dates or deletes it by hand; a comment is fine", async () => {
    const taskId = Number((await changesTasks(id))[0]!.id);
    const act = (action: "COMPLETE" | "CANCEL" | "COMMENT", who: Actor, reason = "") => actOnTask({ taskId, action, rowVersion: null, reason, assigneeId: null, files: [] }, taskActor(who));
    expect(await act("COMPLETE", p.requester)).toMatchObject({ ok: false, message: expect.stringContaining("closes when you resubmit") });
    expect(await act("CANCEL", p.approver, "No need")).toMatchObject({ ok: false });
    expect((await work.setTaskFields(taskId, { dueDay: ahead(9).slice(0, 10) }, taskActor(p.approver))).ok).toBe(false);
    expect((await work.setTaskFields(taskId, { assigneeId: p.other.id }, taskActor(p.approver))).ok).toBe(false);
    expect((await work.toggleComplete(taskId, taskActor(p.requester))).ok).toBe(false);
    expect((await work.deleteTask(taskId, taskActor(p.approver))).ok).toBe(false);
    expect((await act("COMMENT", p.requester, "Uploading it today")).ok).toBe(true);
    expect((await findTask(taskId))!.status).toBe("OPEN");
  });
  it("resubmitted → Done, \"Closed: changes resubmitted\"; sent back again → a new task for round 2", async () => {
    const result = await resubmitRequest({ requestId: id, fields: { note: "second quote attached", priority: "Critical" } }, p.requester);
    expect(result.ok).toBe(true);
    const [first] = await changesTasks(id);
    expect(first!.status).toBe("COMPLETED");
    const events = await listTaskEvents(Number(first!.id));
    expect(events.some((event) => event.eventType === "COMPLETE" && /Closed: changes resubmitted on CT-/.test(event.body ?? ""))).toBe(true);
    await sendBack(id, ahead(4));
    const rows = await changesTasks(id);
    expect(rows.map((row) => row.status)).toEqual(["COMPLETED", "OPEN"]);
    expect((typeof rows[1]!.form_data_json === "string" ? JSON.parse(rows[1]!.form_data_json) : rows[1]!.form_data_json)[CHANGES_TASK_KEY].round).toBe(2);
    // The sync again (any later change) makes nothing new.
    await withTransaction((connection) => syncChangesTask(id, connection, { actorId: null, events: [] }));
    expect(await changesTasks(id)).toHaveLength(2);
  });
});

describe("the respond-by is required where it can be given", () => {
  it("in the past or empty: refused, nothing changes", async () => {
    const id = await raise("CT refused");
    const key = await pendingTaskKey(id, p.approver.id);
    const past = await decideTask({ requestId: id, taskKey: key, decision: "REQUEST_CHANGES", comment: "Fix it", respondBy: "2020-01-01T10:00" }, p.approver);
    expect(past).toMatchObject({ ok: false, fieldErrors: { respondBy: expect.stringContaining("future") } });
    const empty = await decideTask({ requestId: id, taskKey: key, decision: "REQUEST_CHANGES", comment: "Fix it", respondBy: "" }, p.approver);
    expect(empty).toMatchObject({ ok: false, fieldErrors: { respondBy: expect.any(String) } });
    expect(await changesTasks(id)).toHaveLength(0);
  });
  it("a channel that can't give one: the default (marked), and the task is due then", async () => {
    const id = await raise("CT default");
    await sendBack(id);
    const [row] = await db().query<RowDataPacket[]>("SELECT state_json FROM approval_requests WHERE id = ?", [id]);
    const state = typeof row[0]!.state_json === "string" ? JSON.parse(row[0]!.state_json) : row[0]!.state_json;
    expect(state.changesRequested.respondByDefault).toBe(true);
    expect(toIndiaLocal(new Date(state.changesRequested.respondBy)).slice(11)).toBe("18:00");
    const [task] = await changesTasks(id);
    expect((task!.due_at as Date).toISOString()).toBe(state.changesRequested.respondBy);
    const view = await loadRequestView(id, p.requester);
    expect(view!.timeline.some((line) => line.text.includes("the default: no date could be chosen there"))).toBe(true);
  });
});

describe("every other way out cancels it, with a note", () => {
  const note = async (id: number) => {
    const [task] = await changesTasks(id);
    const events = await listTaskEvents(Number(task!.id));
    return { status: task!.status as string, body: events.find((event) => event.eventType === "CANCEL")?.body ?? "" };
  };
  it("withdrawn by the requester", async () => {
    const id = await raise("CT withdrawn");
    await sendBack(id, ahead(2));
    expect((await withdrawRequest({ requestId: id, reason: "Not needed" }, p.requester)).ok).toBe(true);
    expect(await note(id)).toMatchObject({ status: "CANCELLED", body: expect.stringMatching(/^Cancelled: CT-.* was withdrawn$/) });
  });
  it("Super Admin forces the status", async () => {
    const id = await raise("CT forced");
    await sendBack(id, ahead(2));
    expect((await overrideRequest(id, { action: "FORCE_STATUS", status: "APPROVED", reason: "Agreed on the phone" }, p.admin)).ok).toBe(true);
    expect(await note(id)).toMatchObject({ status: "CANCELLED", body: expect.stringContaining("Super Admin set the status to Approved") });
  });
  it("Super Admin undoes the send-back; asked again later → the next task", async () => {
    const id = await raise("CT undone");
    await sendBack(id, ahead(2));
    expect((await overrideRequest(id, { action: "UNDO_DECISION", reason: "Sent back by mistake" }, p.admin)).ok).toBe(true);
    expect(await note(id)).toMatchObject({ status: "CANCELLED", body: expect.stringContaining("Super Admin undid") });
    await sendBack(id, ahead(5));
    expect((await changesTasks(id)).map((row) => row.status)).toEqual(["CANCELLED", "OPEN"]);
  });
  it("deleted (Super Admin bin)", async () => {
    const id = await raise("CT deleted");
    await sendBack(id, ahead(2));
    expect((await deleteRequest({ requestId: id, reason: "Raised twice" }, p.admin)).ok).toBe(true);
    expect(await note(id)).toMatchObject({ status: "CANCELLED", body: expect.stringContaining("was deleted") });
  });
});

describe("Super Admin moves the respond-by; the task follows", () => {
  it("SET_RESPOND_BY: the request, the decision row and the task's due; in the past refused", async () => {
    const id = await raise("CT moved");
    await sendBack(id, ahead(2));
    const later = ahead(6, "11:00");
    expect((await overrideRequest(id, { action: "SET_RESPOND_BY", respondBy: later, reason: "Supplier on leave" }, p.admin)).ok).toBe(true);
    const [task] = await changesTasks(id);
    expect((task!.due_at as Date).toISOString()).toBe(parseIndiaLocal(later)!.toISOString());
    const [rows] = await db().query<RowDataPacket[]>("SELECT respond_by_at FROM approval_tasks WHERE request_id = ? AND status = 'CHANGES_REQUESTED'", [id]);
    expect((rows[0]!.respond_by_at as Date).toISOString()).toBe(parseIndiaLocal(later)!.toISOString());
    expect(await overrideRequest(id, { action: "SET_RESPOND_BY", respondBy: "2020-01-01T10:00", reason: "Typo test here" }, p.admin)).toMatchObject({ ok: false });
    expect(await overrideRequest(id, { action: "SET_RESPOND_BY", respondBy: later, reason: "Not Super Admin" }, p.approver)).toMatchObject({ ok: false, code: "NOT_FOUND" });
  });
});

describe("no task", () => {
  it("for a requester's own recall", async () => {
    const id = await raise("CT recalled");
    expect((await recallRequest({ requestId: id, reason: "Fix a typo" }, p.requester)).ok).toBe(true);
    expect(await changesTasks(id)).toHaveLength(0);
  });
  it("with the switch off; the backfill (switch on) gives it once, due by its respond-by", async () => {
    await upsertSetting({ key: "general.changes_task", group: "GENERAL", valueType: "STRING", encrypted: false, storedValue: "OFF", updatedBy: p.admin.id });
    let id = 0;
    let legacy = 0;
    try {
      id = await raise("CT switched off");
      await sendBack(id, ahead(3));
      expect(await changesTasks(id)).toHaveLength(0);
      // A request sent back before v1.127.0 (no respond-by on it): its day at 6:00 pm.
      legacy = await raise("CT legacy");
      await sendBack(legacy, ahead(3));
      await db().query("UPDATE approval_requests SET state_json = JSON_REMOVE(state_json, '$.changesRequested.respondBy') WHERE id = ?", [legacy]);
      expect(await backfillChangesTasks()).toEqual({ requests: 0, created: 0 });
    } finally {
      await clearSetting("general.changes_task", p.admin.id);
    }
    const first = await backfillChangesTasks();
    expect(first.created).toBeGreaterThanOrEqual(2);
    expect(await changesTasks(id)).toHaveLength(1);
    const [old] = await changesTasks(legacy);
    expect(toIndiaLocal(old!.due_at as Date).slice(11)).toBe("18:00");
    expect((await backfillChangesTasks()).created).toBe(0);
  });
});

describe("the overdue report lists the send-back once", () => {
  it("under Sent Back from the respond-by moment; never again under Tasks", async () => {
    const id = await raise("CT overdue");
    await sendBack(id, ahead(1, "10:00"));
    const due = parseIndiaLocal(ahead(1, "10:00"))!;
    expect((await collectSentBack(new Date(due.getTime() - 60_000), [p.requester.id])).some((item) => item.key === `SENT_BACK:${id}`)).toBe(false);
    const after = new Date(due.getTime() + 60_000);
    const listed = (await collectSentBack(after, [p.requester.id])).find((item) => item.key === `SENT_BACK:${id}`);
    expect(listed).toMatchObject({ dueIsDay: false });
    expect(listed!.dueAt.toISOString()).toBe(due.toISOString());
    const [task] = await changesTasks(id);
    const all = await collectOverdue(after, [p.requester.id]);
    expect(all.some((item) => item.key === `TASK:${task!.id}`)).toBe(false);
  });
});
