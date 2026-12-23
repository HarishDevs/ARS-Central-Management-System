import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { findRequest, listTimeline } from "@/lib/db/repositories/approvals.repository";
import { createWorkflow, decideTask, overrideRequest, publishVersion, submitRequest, type Actor } from "@/server/approvals/service";
import { rollbackImpact } from "@/server/approvals/rollback-impact";
import { addComment } from "@/server/work/service";
import { overrideRequestItem, type ControlActor } from "@/server/superadmin/control/service";
import type { TaskActor } from "@/server/modules/tasks";
import type { BuilderSpec } from "@/server/workflows/builder";
import { createDepartment, createUser, pendingTaskKey, requestRow } from "./helpers";

// v1.121.0 (D-714..D-718): Super Admin "Roll back to step" and "Undo last
// decision", called directly (governance §4.1): only the Super Admin, never on
// their own request, stale pages refused, append-only events, audit rows, the
// right people told, work tasks carried over / kept / cancelled, nothing done twice.
const tag = Date.now().toString(36).toUpperCase();
const q = async <T>(sql: string, params: unknown[] = []) => (await getDbPool().query<(RowDataPacket & T)[]>(sql, params))[0];
let n = 0;
const step = (id: string, label: string, userId: number, type?: "WORK") => ({ kind: "STEP" as const, step: { id, label, approvers: { kind: "PEOPLE" as const, userIds: [userId] }, rule: "ALL" as const, ...(type ? { type } : {}) } });

const who = {} as Record<"sa" | "sa2" | "it" | "raiser" | "a1" | "a2" | "a3" | "worker", ControlActor & TaskActor & Actor>;

async function publishedWorkflow(builder: BuilderSpec): Promise<number> {
  const created = await createWorkflow({ code: `V1121_${tag}_${++n}`, name: `V1121 ${n}`, kind: "PREDEFINED", requestPrefix: "RBK", builder, form: [] }, who.it);
  if (!created.ok) throw new Error(created.message);
  const published = await publishVersion(created.value.versionId, who.it);
  if (!published.ok) throw new Error(published.message);
  return created.value.workflowId;
}
async function raise(workflowId: number, by: Actor = who.raiser): Promise<number> {
  const raised = await submitRequest({ workflowId, title: `Rollback ${++n}`, fields: {}, allowDuplicate: true }, by);
  if (!raised.ok) throw new Error(raised.message);
  return raised.value.requestId;
}
const approve = async (requestId: number, actor: Actor, decision: "APPROVE" | "REJECT" = "APPROVE") => {
  const result = await decideTask({ requestId, taskKey: await pendingTaskKey(requestId, actor.id), decision, ...(decision === "REJECT" ? { comment: "Not now" } : {}) }, actor);
  if (!result.ok) throw new Error(result.message);
};
const pending = async (requestId: number) => (await q<{ approver_id: number }>("SELECT approver_id FROM approval_tasks WHERE request_id = ? AND status = 'PENDING' ORDER BY id", [requestId])).map((row) => row.approver_id);
const outboxSince = async (requestId: number, after: number) =>
  (await q<{ payload_json: string | { userId: number; eventType: string } }>("SELECT payload_json FROM notification_outbox WHERE request_id = ? AND id > ? ORDER BY id", [requestId, after])).map((row) => {
    const payload = typeof row.payload_json === "string" ? JSON.parse(row.payload_json) : row.payload_json;
    return [payload.userId as number, payload.eventType as string] as const;
  });
const lastOutbox = async () => Number((await q<{ n: number | null }>("SELECT MAX(id) AS n FROM notification_outbox"))[0]!.n ?? 0);
const mirrors = async (requestId: number) =>
  q<{ id: number; status: string; assignee_id: number; step: string | null; link: string | null }>(
    "SELECT id, status, assignee_id, JSON_UNQUOTE(JSON_EXTRACT(form_data_json, '$.__approvalWork.taskKey')) AS step, JSON_UNQUOTE(JSON_EXTRACT(form_data_json, '$.__approvalLink.key')) AS link FROM tasks WHERE related_request_id = ? ORDER BY id",
    [requestId],
  );

let threeSteps = 0;
let withWork = 0;

beforeAll(async () => {
  const department = await createDepartment(null);
  const make = async (key: keyof typeof who, roles: string[], approver = true) => {
    const name = `V1121 ${key} ${tag}`;
    const id = await createUser({ name, roles: roles as never, departmentId: department, approver });
    who[key] = { id, name, roles: roles as never, sessionId: "v1121", ipAddress: null };
  };
  await make("sa", ["USER", "IT_ADMIN", "SUPER_ADMIN"]);
  await make("sa2", ["USER", "IT_ADMIN", "SUPER_ADMIN"]);
  await make("it", ["USER", "IT_ADMIN"]);
  await make("raiser", ["USER"], false);
  await make("a1", ["USER"]);
  await make("a2", ["USER"]);
  await make("a3", ["USER"]);
  await make("worker", ["USER"]);
  threeSteps = await publishedWorkflow({ stages: [step("s1", "HOD", who.a1.id), step("s2", "Finance", who.a2.id), step("s3", "MD", who.a3.id)] });
  withWork = await publishedWorkflow({ stages: [step("s1", "HOD", who.a1.id), step("w", "Raise the PO", who.worker.id, "WORK"), step("s3", "MD", who.a3.id)] });
});

afterAll(async () => {
  await getDbPool().end();
});

describe("only the Super Admin (direct calls)", () => {
  it("refuses Admin (IT), an approver and the requester; the request is unchanged", async () => {
    const id = await raise(threeSteps);
    await approve(id, who.a1);
    const before = await requestRow(id);
    for (const actor of [who.it, who.a1, who.a2, who.raiser]) {
      for (const input of [{ action: "ROLLBACK_TO_STEP" as const, nodeId: "step_s1" }, { action: "UNDO_DECISION" as const }]) {
        expect(await overrideRequestItem(id, { ...input, reason: "Because I can" }, actor)).toMatchObject({ ok: false, message: "Not found." });
        expect(await overrideRequest(id, { ...input, reason: "Because I can" }, actor)).toMatchObject({ ok: false, code: "NOT_FOUND" });
      }
    }
    expect(await requestRow(id)).toMatchObject({ status: before.status, round: before.round, state_version: before.state_version });
  });

  it("never on the Super Admin's own request; reason 5–500; stale page refused", async () => {
    const own = await raise(threeSteps, who.sa);
    await approve(own, who.a1);
    expect(await overrideRequestItem(own, { action: "ROLLBACK_TO_STEP", nodeId: "step_s1", reason: "My own request" }, who.sa)).toMatchObject({ ok: false });
    expect(await overrideRequestItem(own, { action: "UNDO_DECISION", reason: "My own request" }, who.sa)).toMatchObject({ ok: false });
    expect(await pending(own)).toEqual([who.a2.id]);
    const id = await raise(threeSteps);
    await approve(id, who.a1);
    expect(await overrideRequestItem(id, { action: "UNDO_DECISION", reason: "no" }, who.sa)).toMatchObject({ ok: false });
    expect(await overrideRequestItem(id, { action: "UNDO_DECISION", reason: "x".repeat(501) }, who.sa)).toMatchObject({ ok: false });
    const version = (await findRequest(id))!.stateVersion;
    await approve(id, who.a2);
    expect(await overrideRequestItem(id, { action: "ROLLBACK_TO_STEP", nodeId: "step_s1", reason: "From an old page", expectedStateVersion: version }, who.sa)).toMatchObject({ ok: false, message: expect.stringContaining("Someone else just changed") });
    expect(await pending(id)).toEqual([who.a3.id]);
    // A step not reached yet can't be chosen.
    const fresh = await raise(threeSteps);
    expect(await overrideRequestItem(fresh, { action: "ROLLBACK_TO_STEP", nodeId: "step_s3", reason: "Not reached yet" }, who.sa)).toMatchObject({ ok: false });
  });
});

describe("roll back to step 2 of 3", () => {
  it("an approved request: new round, Finance and MD asked again, HOD kept; events, audit, messages; re-approval runs once", async () => {
    const id = await raise(threeSteps);
    await approve(id, who.a1);
    await approve(id, who.a2);
    await approve(id, who.a3);
    expect(await requestRow(id)).toMatchObject({ status: "APPROVED" });
    const impact = await rollbackImpact(id);
    expect(impact.approvedNoticeSent).toBe(true);
    const mark = await lastOutbox();
    const version = (await findRequest(id))!.stateVersion;
    expect(await overrideRequestItem(id, { action: "ROLLBACK_TO_STEP", nodeId: "step_s2", reason: "Approved by mistake", expectedStateVersion: version }, who.sa)).toMatchObject({ ok: true });
    const row = await requestRow(id);
    expect(row).toMatchObject({ status: "IN_PROGRESS", round: 2, closed_at: null });
    expect(await pending(id)).toEqual([who.a2.id]);
    const [validity] = await q<{ valid_until: Date | null }>("SELECT valid_until FROM approval_requests WHERE id = ?", [id]);
    expect(validity!.valid_until).toBeNull();
    // Nothing deleted: the old decisions stay as they were.
    const decided = await q<{ approver_id: number; status: string }>("SELECT approver_id, status FROM approval_tasks WHERE request_id = ? AND status = 'APPROVED' ORDER BY id", [id]);
    expect(decided.map((task) => task.approver_id)).toEqual([who.a1.id, who.a2.id, who.a3.id]);
    // Append-only events: the override, then ROLLED_BACK.
    const types = (await listTimeline(id)).map((event) => event.eventType);
    expect(types.slice(types.indexOf("SUPER_ADMIN_OVERRIDE"))).toEqual(expect.arrayContaining(["SUPER_ADMIN_OVERRIDE", "ROLLED_BACK", "TASK_CREATED"]));
    const audit = await q<{ action: string }>("SELECT action FROM audit_logs WHERE entity_type = 'REQUEST' AND entity_id = ? AND action IN ('REQUEST_ROLLED_BACK', 'REQUEST_SUPER_ADMIN_OVERRIDE')", [String(id)]);
    expect(audit.map((entry) => entry.action).sort()).toEqual(["REQUEST_ROLLED_BACK", "REQUEST_SUPER_ADMIN_OVERRIDE"]);
    // Requester told; Finance asked again (one message); MD told the decision no longer counts; HOD not told.
    const sent = await outboxSince(id, mark);
    expect(sent).toEqual(expect.arrayContaining([
      [who.raiser.id, "REQUEST_ROLLED_BACK"],
      [who.a2.id, "APPROVAL_NEEDED"],
      [who.a3.id, "APPROVAL_ROLLED_BACK"],
    ]));
    expect(sent.filter(([userId]) => userId === who.a2.id)).toHaveLength(1);
    expect(sent.some(([userId]) => userId === who.a1.id)).toBe(false);
    expect(sent.some(([, type]) => type === "REQUEST_DETAILS_CHANGED")).toBe(false);
    // Approve again: approved once more, MD asked, one more approved notice.
    await approve(id, who.a2);
    expect(await pending(id)).toEqual([who.a3.id]);
    const before = await lastOutbox();
    await approve(id, who.a3);
    expect(await requestRow(id)).toMatchObject({ status: "APPROVED", round: 2 });
    expect((await outboxSince(id, before)).filter(([, type]) => type === "REQUEST_APPROVED")).toHaveLength(1);
    expect((await listTimeline(id)).filter((event) => event.eventType === "INSTANCE_APPROVED")).toHaveLength(2);
  });

  it("a request in progress: the waiting approval is withdrawn and its approver told", async () => {
    const id = await raise(threeSteps);
    await approve(id, who.a1);
    await approve(id, who.a2);
    const mark = await lastOutbox();
    expect(await overrideRequestItem(id, { action: "ROLLBACK_TO_STEP", nodeId: "step_s1", reason: "HOD must see the new quote" }, who.sa)).toMatchObject({ ok: true });
    expect(await pending(id)).toEqual([who.a1.id]);
    const [md] = await q<{ status: string }>("SELECT status FROM approval_tasks WHERE request_id = ? AND approver_id = ? ORDER BY id DESC LIMIT 1", [id, who.a3.id]);
    expect(md!.status).toBe("CANCELLED");
    const sent = await outboxSince(id, mark);
    expect(sent).toEqual(expect.arrayContaining([[who.a3.id, "APPROVAL_ROLLED_BACK"], [who.a2.id, "APPROVAL_ROLLED_BACK"], [who.a1.id, "APPROVAL_NEEDED"]]));
  });

  it("a rejected and a cancelled request can be rolled back too", async () => {
    const rejected = await raise(threeSteps);
    await approve(rejected, who.a1);
    await approve(rejected, who.a2, "REJECT");
    expect(await overrideRequestItem(rejected, { action: "ROLLBACK_TO_STEP", nodeId: "step_s2", reason: "Rejected on old figures" }, who.sa)).toMatchObject({ ok: true });
    expect(await requestRow(rejected)).toMatchObject({ status: "IN_PROGRESS", round: 2 });
    expect(await pending(rejected)).toEqual([who.a2.id]);
    const cancelled = await raise(threeSteps);
    await approve(cancelled, who.a1);
    expect(await overrideRequestItem(cancelled, { action: "FORCE_STATUS", status: "CANCELLED", reason: "Cancelled to test" }, who.sa)).toMatchObject({ ok: true });
    expect(await overrideRequestItem(cancelled, { action: "UNDO_DECISION", reason: "Undo after cancel" }, who.sa)).toMatchObject({ ok: false });
    expect(await overrideRequestItem(cancelled, { action: "ROLLBACK_TO_STEP", nodeId: "step_s1", reason: "Cancelled by mistake" }, who.sa)).toMatchObject({ ok: true });
    expect(await pending(cancelled)).toEqual([who.a1.id]);
  });
});

describe("undo last decision", () => {
  it("in progress: the approver decides again; the next step's approval is withdrawn; events, audit, messages", async () => {
    const id = await raise(threeSteps);
    await approve(id, who.a1);
    expect(await pending(id)).toEqual([who.a2.id]);
    const mark = await lastOutbox();
    expect(await overrideRequestItem(id, { action: "UNDO_DECISION", reason: "Wrong request approved" }, who.sa)).toMatchObject({ ok: true });
    expect(await pending(id)).toEqual([who.a1.id]);
    expect(await requestRow(id)).toMatchObject({ status: "IN_PROGRESS", round: 1 });
    const statuses = await q<{ approver_id: number; status: string }>("SELECT approver_id, status FROM approval_tasks WHERE request_id = ? ORDER BY id", [id]);
    expect(statuses.map((task) => [task.approver_id, task.status])).toEqual([[who.a1.id, "CANCELLED"], [who.a2.id, "CANCELLED"], [who.a1.id, "PENDING"]]);
    expect((await listTimeline(id)).some((event) => event.eventType === "DECISION_UNDONE")).toBe(true);
    const [audit] = await q<{ n: number }>("SELECT COUNT(*) AS n FROM audit_logs WHERE entity_type = 'REQUEST' AND entity_id = ? AND action = 'REQUEST_DECISION_UNDONE'", [String(id)]);
    expect(Number(audit!.n)).toBe(1);
    const sent = await outboxSince(id, mark);
    expect(sent).toEqual(expect.arrayContaining([[who.raiser.id, "REQUEST_ROLLED_BACK"], [who.a1.id, "APPROVAL_NEEDED"], [who.a2.id, "APPROVAL_ROLLED_BACK"]]));
    expect(sent.filter(([userId]) => userId === who.a1.id)).toHaveLength(1);
    // Nothing left to undo in this round, so a second undo is refused.
    expect(await overrideRequestItem(id, { action: "UNDO_DECISION", reason: "Undo again" }, who.sa)).toMatchObject({ ok: false });
    // The approver decides again; it moves on once.
    await approve(id, who.a1);
    expect(await pending(id)).toEqual([who.a2.id]);
  });

  it("the final approval: back in progress, the approval date cleared, MD asked again", async () => {
    const id = await raise(threeSteps);
    await approve(id, who.a1);
    await approve(id, who.a2);
    await approve(id, who.a3);
    expect(await overrideRequestItem(id, { action: "UNDO_DECISION", reason: "MD approved the wrong one" }, who.sa2)).toMatchObject({ ok: true });
    expect(await requestRow(id)).toMatchObject({ status: "IN_PROGRESS", closed_at: null });
    expect(await pending(id)).toEqual([who.a3.id]);
  });

  it("refuses an undo when the page showed another decision (stale page)", async () => {
    const id = await raise(threeSteps);
    await approve(id, who.a1);
    const shown = (await q<{ task_key: string }>("SELECT task_key FROM approval_tasks WHERE request_id = ? AND status = 'APPROVED'", [id]))[0]!.task_key;
    await approve(id, who.a2);
    expect(await overrideRequestItem(id, { action: "UNDO_DECISION", taskKey: shown, reason: "Undo HOD" }, who.sa)).toMatchObject({ ok: false });
    expect(await pending(id)).toEqual([who.a3.id]);
  });
});

describe("work tasks (D-716): carried over, kept if work started, cancelled if untouched", () => {
  it("rollback to the work step while it is open carries its task over: no second task", async () => {
    const id = await raise(withWork);
    await approve(id, who.a1);
    const [first] = await mirrors(id);
    expect(first).toMatchObject({ status: "OPEN", assignee_id: who.worker.id });
    expect(await overrideRequestItem(id, { action: "ROLLBACK_TO_STEP", nodeId: "step_w", reason: "Raise it again" }, who.sa)).toMatchObject({ ok: true });
    const after = await mirrors(id);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: first!.id, status: "OPEN", step: await pendingTaskKey(id, who.worker.id) });
    const [note] = await q<{ n: number }>("SELECT COUNT(*) AS n FROM task_events WHERE task_id = ? AND event_type = 'REQUEST_ROLLED_BACK'", [first!.id]);
    expect(Number(note!.n)).toBe(1);
    // Doing the work now moves the request on.
    await approve(id, who.worker);
    expect(await pending(id)).toEqual([who.a3.id]);
  });

  it("rollback before the work step: an untouched task is cancelled; one with work on it is kept, unlinked", async () => {
    const untouched = await raise(withWork);
    await approve(untouched, who.a1);
    expect(await overrideRequestItem(untouched, { action: "ROLLBACK_TO_STEP", nodeId: "step_s1", reason: "Start again" }, who.sa)).toMatchObject({ ok: true });
    expect((await mirrors(untouched)).map((task) => task.status)).toEqual(["CANCELLED"]);

    const touched = await raise(withWork);
    await approve(touched, who.a1);
    const [task] = await mirrors(touched);
    expect((await addComment(task!.id, "Started on the PO", null, who.worker)).ok).toBe(true);
    expect(await overrideRequestItem(touched, { action: "UNDO_DECISION", reason: "HOD approved too early" }, who.sa)).toMatchObject({ ok: true });
    const kept = await mirrors(touched);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ status: "OPEN", step: null, link: expect.stringMatching(/^rb:/) });
    // HOD approves again: one new work task for the step (the kept one no longer decides it).
    await approve(touched, who.a1);
    const now = await mirrors(touched);
    expect(now.filter((row) => row.step !== null)).toHaveLength(1);
    expect((await rollbackImpact(touched)).workTasks.map((entry) => entry.kind).sort()).toEqual(["KEPT", "STEP"]);
  });

  it("a done work task stays done with a note when its step is rolled back; the step is asked again", async () => {
    const id = await raise(withWork);
    await approve(id, who.a1);
    await approve(id, who.worker);
    const [done] = await mirrors(id);
    expect(done!.status).toBe("COMPLETED");
    expect(await overrideRequestItem(id, { action: "UNDO_DECISION", reason: "Work was not finished" }, who.sa)).toMatchObject({ ok: true });
    const after = await mirrors(id);
    expect(after[0]).toMatchObject({ id: done!.id, status: "COMPLETED" });
    const [note] = await q<{ n: number }>("SELECT COUNT(*) AS n FROM task_events WHERE task_id = ? AND event_type = 'REQUEST_ROLLED_BACK'", [done!.id]);
    expect(Number(note!.n)).toBe(1);
    expect(after.filter((row) => row.status === "OPEN")).toHaveLength(1);
    expect(await pending(id)).toEqual([who.worker.id]);
  });
});
