import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { findRequest, findWorkflowVersion, listTimeline } from "@/lib/db/repositories/approvals.repository";
import { insertComment, listComments } from "@/lib/db/repositories/collab.repository";
import { listAttachments } from "@/lib/db/repositories/attachments.repository";
import { createWorkflow, decideTask, overrideRequest, publishVersion, submitRequest, type Actor } from "@/server/approvals/service";
import { overrideRequestItem, type ControlActor, type RequestOverride } from "@/server/superadmin/control/service";
import { changeComment, commentVersions } from "@/server/comments/change";
import { loadRequestView } from "@/server/approvals/view";
import type { BuilderSpec } from "@/server/workflows/builder";
import { createDepartment, createUser, pendingTaskKey, requestRow } from "./helpers";

// v1.125.0 (D-743..D-752): the rest of Super Admin's changes to one request,
// called directly (governance §4.1): only the Super Admin, never on their own
// request, reason 5–500, stale pages refused, the approval type's version
// untouched (route changes go to the request's own copy), append-only events
// with SUPER_ADMIN_OVERRIDE first, audit, the right people told, nothing deleted.
const tag = Date.now().toString(36).toUpperCase();
const q = async <T>(sql: string, params: unknown[] = []) => (await getDbPool().query<(RowDataPacket & T)[]>(sql, params))[0];
let n = 0;
const step = (id: string, label: string, userIds: number[], rule: "ALL" | "ANY_ONE" = "ALL") => ({ kind: "STEP" as const, step: { id, label, approvers: { kind: "PEOPLE" as const, userIds }, rule } });

const who = {} as Record<"sa" | "sa2" | "it" | "raiser" | "other" | "a1" | "a2" | "a2b" | "a3" | "watcher", ControlActor & Actor>;

async function publishedWorkflow(builder: BuilderSpec): Promise<{ workflowId: number; versionId: number }> {
  const created = await createWorkflow({ code: `V1125_${tag}_${++n}`, name: `V1125 ${n}`, kind: "PREDEFINED", requestPrefix: "SAM", builder, form: [] }, who.it);
  if (!created.ok) throw new Error(created.message);
  const published = await publishVersion(created.value.versionId, who.it);
  if (!published.ok) throw new Error(published.message);
  return created.value;
}
async function raise(workflowId: number, by: Actor = who.raiser): Promise<number> {
  const raised = await submitRequest({ workflowId, title: `SA modify ${++n}`, fields: {}, allowDuplicate: true }, by);
  if (!raised.ok) throw new Error(raised.message);
  return raised.value.requestId;
}
const approve = async (requestId: number, actor: Actor, decision: "APPROVE" | "REJECT" = "APPROVE") => {
  const result = await decideTask({ requestId, taskKey: await pendingTaskKey(requestId, actor.id), decision, ...(decision === "REJECT" ? { comment: "Not now" } : {}) }, actor);
  if (!result.ok) throw new Error(result.message);
};
const pending = async (requestId: number) => (await q<{ approver_id: number }>("SELECT approver_id FROM approval_tasks WHERE request_id = ? AND status = 'PENDING' ORDER BY approver_id", [requestId])).map((row) => row.approver_id);
const outboxSince = async (requestId: number, after: number) =>
  (await q<{ payload_json: string | { userId: number; eventType: string; title: string } }>("SELECT payload_json FROM notification_outbox WHERE request_id = ? AND id > ? ORDER BY id", [requestId, after])).map((row) => {
    const payload = typeof row.payload_json === "string" ? JSON.parse(row.payload_json) : row.payload_json;
    return [payload.userId as number, payload.title as string] as const;
  });
const lastOutbox = async () => Number((await q<{ n: number | null }>("SELECT MAX(id) AS n FROM notification_outbox"))[0]!.n ?? 0);
const change = (id: number, input: RequestOverride, extra: { reason?: string; expectedStateVersion?: number } = {}, actor: ControlActor = who.sa) => overrideRequestItem(id, { reason: "Owner asked for this change", ...input, ...extra } as never, actor);
const audits = async (id: number) => (await q<{ metadata_json: string | Record<string, unknown> }>("SELECT metadata_json FROM audit_logs WHERE action = 'REQUEST_SUPER_ADMIN_OVERRIDE' AND entity_id = ? ORDER BY id", [id])).map((row) => (typeof row.metadata_json === "string" ? JSON.parse(row.metadata_json) : row.metadata_json) as Record<string, unknown>);
const pdf = (name: string, body: string) => ({ name, contentType: "application/pdf", bytes: Buffer.from(`%PDF-1.4\n${body}\n%%EOF`) });

let three = { workflowId: 0, versionId: 0 };

beforeAll(async () => {
  const department = await createDepartment(null);
  const make = async (key: keyof typeof who, roles: string[], approver = true) => {
    const name = `V1125 ${key} ${tag}`;
    const id = await createUser({ name, roles: roles as never, departmentId: department, approver });
    who[key] = { id, name, roles: roles as never, sessionId: "v1125", ipAddress: null };
  };
  await make("sa", ["USER", "IT_ADMIN", "SUPER_ADMIN"]);
  await make("sa2", ["USER", "IT_ADMIN", "SUPER_ADMIN"]);
  await make("it", ["USER", "IT_ADMIN"]);
  await make("raiser", ["USER"], false);
  await make("other", ["USER"], false);
  await make("a1", ["USER"]);
  await make("a2", ["USER"]);
  await make("a2b", ["USER"]);
  await make("a3", ["USER"]);
  await make("watcher", ["USER"], false);
  three = await publishedWorkflow({ stages: [step("s1", "HOD", [who.a1.id]), step("s2", "Finance", [who.a2.id, who.a2b.id]), step("s3", "MD", [who.a3.id])] });
});

afterAll(async () => {
  await getDbPool().end();
});

describe("only the Super Admin, never on their own request (direct calls)", () => {
  it("refuses IT, an approver and the requester for every new action; a short reason; the Super Admin's own request", async () => {
    const id = await raise(three.workflowId);
    const before = await requestRow(id);
    const inputs: RequestOverride[] = [
      { action: "REMOVE_STEP", nodeId: "step_s3" },
      { action: "RENAME_STEP", nodeId: "step_s3", label: "Plant head" },
      { action: "CHANGE_RULE", nodeId: "step_s2", completion: "ANY_ONE" },
      { action: "MOVE_STEP", nodeId: "step_s3", direction: "EARLIER" },
      { action: "REMOVE_APPROVER", nodeId: "step_s2", userId: who.a2b.id },
      { action: "SET_STEP_DUE", nodeId: "step_s1", dueOn: "2099-01-01" },
      { action: "CHANGE_REQUESTER", userId: who.other.id },
      { action: "HOLD" },
      { action: "ADD_WATCHER", userIds: [who.watcher.id] },
      { action: "ADD_ATTACHMENT", files: [pdf("x.pdf", "x")] },
    ];
    for (const input of inputs) {
      for (const actor of [who.it, who.a1, who.raiser]) {
        expect(await change(id, input, {}, actor)).toMatchObject({ ok: false, message: "Not found." });
        expect(await overrideRequest(id, { ...input, reason: "Because I can" } as never, actor)).toMatchObject({ ok: false, code: "NOT_FOUND" });
      }
      expect(await change(id, input, { reason: "abc" })).toMatchObject({ ok: false });
    }
    expect(await requestRow(id)).toEqual(before);
    const own = await raise(three.workflowId, who.sa);
    expect(await change(own, { action: "HOLD" })).toMatchObject({ ok: false, message: expect.stringContaining("yourself") });
    expect(await change(own, { action: "HOLD" }, {}, who.sa2)).toMatchObject({ ok: true });
  });

  it("a stale page is refused and nothing changes", async () => {
    const id = await raise(three.workflowId);
    const version = (await findRequest(id))!.stateVersion;
    await approve(id, who.a1);
    expect(await change(id, { action: "REMOVE_STEP", nodeId: "step_s3" }, { expectedStateVersion: version })).toMatchObject({ ok: false, message: expect.stringContaining("Reload") });
    expect((await findRequest(id))!.workflowVersionId).toBe(three.versionId);
  });
});

describe("Steps (D-743..D-745)", () => {
  it("remove the waiting step: a route copy without it, the type untouched, approvals withdrawn, the request moves on, people told", async () => {
    const id = await raise(three.workflowId);
    await approve(id, who.a1);
    await approve(id, who.a2);
    const mark = await lastOutbox();
    expect(await change(id, { action: "REMOVE_STEP", nodeId: "step_s2" })).toMatchObject({ ok: true });
    const request = (await findRequest(id))!;
    expect(request.workflowVersionId).not.toBe(three.versionId);
    const copy = (await findWorkflowVersion(request.workflowVersionId))!;
    expect(copy.definition.nodes.some((node) => node.id === "step_s2")).toBe(false);
    expect((await findWorkflowVersion(three.versionId))!.definition.nodes.some((node) => node.id === "step_s2")).toBe(true);
    expect(await pending(id)).toEqual([who.a3.id]);
    // a2's approval is kept on record, set aside.
    expect(request.state.tasks.find((task) => task.approverId === who.a2.id)).toMatchObject({ status: "CANCELLED", rolledBack: { kind: "UNDO", was: "APPROVED" } });
    const events = (await listTimeline(id)).map((row) => row.payload.type);
    expect(events).toEqual(expect.arrayContaining(["SUPER_ADMIN_OVERRIDE", "STEP_REMOVED", "TASK_CREATED"]));
    expect(events.indexOf("SUPER_ADMIN_OVERRIDE")).toBeLessThan(events.indexOf("STEP_REMOVED"));
    const told = await outboxSince(id, mark);
    expect(told).toEqual(expect.arrayContaining([[who.raiser.id, "Changed by Super Admin"], [who.a2b.id, "Changed by Super Admin"], [who.a3.id, "Approval needed"]]));
    expect((await audits(id)).at(-1)).toMatchObject({ override: "REMOVE_STEP", step: "step_s2", label: "Finance" });
    // The timeline still names the removed step.
    const view = await loadRequestView(id, who.sa);
    expect(view!.timeline.map((row) => row.text).join(" | ")).toContain('removed the step "Finance"');
  });

  it("rename (the task rows follow), change the rule (finishes the step), move a step", async () => {
    const id = await raise(three.workflowId);
    await approve(id, who.a1);
    expect(await change(id, { action: "RENAME_STEP", nodeId: "step_s2", label: "Finance and accounts" })).toMatchObject({ ok: true });
    expect((await q<{ node_label: string }>("SELECT DISTINCT node_label FROM approval_tasks WHERE request_id = ? AND node_id = 'step_s2'", [id])).map((row) => row.node_label)).toEqual(["Finance and accounts"]);
    await approve(id, who.a2);
    expect(await change(id, { action: "CHANGE_RULE", nodeId: "step_s2", completion: "ANY_N", n: 3 })).toMatchObject({ ok: false, message: expect.stringContaining("2 or fewer") });
    expect(await change(id, { action: "CHANGE_RULE", nodeId: "step_s2", completion: "ANY_ONE" })).toMatchObject({ ok: true });
    expect(await pending(id)).toEqual([who.a3.id]);
    const id2 = await raise(three.workflowId);
    expect(await change(id2, { action: "MOVE_STEP", nodeId: "step_s3", direction: "EARLIER" })).toMatchObject({ ok: true });
    await approve(id2, who.a1);
    expect(await pending(id2)).toEqual([who.a3.id]);
    expect(await change(id2, { action: "MOVE_STEP", nodeId: "step_s1", direction: "LATER" })).toMatchObject({ ok: false, message: expect.stringContaining("already decided") });
  });
});

describe("Approvers and dates (D-746, D-747)", () => {
  it("remove an approver: closed, told; never the last one", async () => {
    const id = await raise(three.workflowId);
    await approve(id, who.a1);
    const mark = await lastOutbox();
    expect(await change(id, { action: "REMOVE_APPROVER", nodeId: "step_s2", userId: who.a2b.id })).toMatchObject({ ok: true });
    expect(await pending(id)).toEqual([who.a2.id]);
    expect(await outboxSince(id, mark)).toEqual(expect.arrayContaining([[who.a2b.id, "Changed by Super Admin"]]));
    expect(await change(id, { action: "REMOVE_APPROVER", nodeId: "step_s2", userId: who.a2.id })).toMatchObject({ ok: false, message: expect.stringContaining("last person") });
  });

  it("the waiting step's due date: end of that day (India), reminders start again; a past day refused", async () => {
    const id = await raise(three.workflowId);
    const task = (await q<{ id: number }>("SELECT id FROM approval_tasks WHERE request_id = ? AND status = 'PENDING'", [id]))[0]!;
    await getDbPool().query("INSERT INTO task_reminders (task_id, kind) VALUES (?, 'REMINDER')", [task.id]);
    expect(await change(id, { action: "SET_STEP_DUE", nodeId: "step_s1", dueOn: "2020-01-01" })).toMatchObject({ ok: false, message: expect.stringContaining("today or a later") });
    const day = new Date(Date.now() + 10 * 86_400_000 + 330 * 60_000).toISOString().slice(0, 10);
    expect(await change(id, { action: "SET_STEP_DUE", nodeId: "step_s1", dueOn: day })).toMatchObject({ ok: true });
    const row = (await q<{ due_at: Date; escalate_at: Date | null }>("SELECT due_at, escalate_at FROM approval_tasks WHERE id = ?", [task.id]))[0]!;
    expect(new Date(row.due_at).toISOString()).toBe(new Date(`${day}T23:59:59.000+05:30`).toISOString());
    expect(row.escalate_at).toBeNull();
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM task_reminders WHERE task_id = ?", [task.id]))[0]!.n).toBe(0);
    expect(await change(id, { action: "SET_STEP_DUE", nodeId: "step_s3", dueOn: day })).toMatchObject({ ok: false, message: expect.stringContaining("waiting now") });
  });
});

describe("Details and status (D-748..D-750)", () => {
  it("change the requester: never an approver of a step not decided yet, never the Super Admin; both told", async () => {
    const id = await raise(three.workflowId);
    expect(await change(id, { action: "CHANGE_REQUESTER", userId: who.a3.id })).toMatchObject({ ok: false, message: expect.stringContaining("approver on a step not decided yet") });
    expect(await change(id, { action: "CHANGE_REQUESTER", userId: who.sa.id })).toMatchObject({ ok: false, message: expect.stringContaining("yourself") });
    await approve(id, who.a1);
    expect(await change(id, { action: "CHANGE_REQUESTER", userId: who.a1.id })).toMatchObject({ ok: false, message: expect.stringContaining("already approved") });
    const mark = await lastOutbox();
    expect(await change(id, { action: "CHANGE_REQUESTER", userId: who.other.id })).toMatchObject({ ok: true });
    expect((await findRequest(id))!.requesterId).toBe(who.other.id);
    const told = (await outboxSince(id, mark)).map(([userId]) => userId);
    expect(told).toEqual(expect.arrayContaining([who.raiser.id, who.other.id]));
    expect((await audits(id)).at(-1)).toMatchObject({ override: "CHANGE_REQUESTER", from: who.raiser.id, to: who.other.id });
  });

  it("hold and resume by Super Admin (told once each); restore a rejected request to in progress", async () => {
    const id = await raise(three.workflowId);
    const mark = await lastOutbox();
    expect(await change(id, { action: "HOLD" })).toMatchObject({ ok: true });
    expect((await findRequest(id))!.status).toBe("ON_HOLD");
    expect((await outboxSince(id, mark)).filter(([userId]) => userId === who.raiser.id)).toEqual([[who.raiser.id, "Changed by Super Admin"]]);
    expect(await change(id, { action: "RESUME" })).toMatchObject({ ok: true });
    expect((await findRequest(id))!.status).toBe("IN_PROGRESS");
    await approve(id, who.a1, "REJECT");
    expect((await findRequest(id))!.status).toBe("REJECTED");
    expect(await change(id, { action: "RESTORE_TO_PROGRESS" })).toMatchObject({ ok: true, message: expect.stringContaining("Restored") });
    const restored = (await findRequest(id))!;
    expect(restored.status).toBe("IN_PROGRESS");
    expect(await pending(id)).toEqual([who.a1.id]);
    expect(await change(id, { action: "RESTORE_TO_PROGRESS" })).toMatchObject({ ok: false, message: expect.stringContaining("cancelled or rejected") });
  });
});

describe("Files, watchers and comments (D-751)", () => {
  it("add files (stored once), remove one (hidden, kept with the reason)", async () => {
    const id = await raise(three.workflowId);
    expect(await change(id, { action: "ADD_ATTACHMENT", files: [pdf("quote.pdf", "quote"), pdf("quote-copy.pdf", "quote")] })).toMatchObject({ ok: true });
    const files = await listAttachments(id);
    expect(files.map((file) => file.name)).toEqual(["quote.pdf"]);
    expect(await change(id, { action: "ADD_ATTACHMENT", files: [pdf("again.pdf", "quote")] })).toMatchObject({ ok: false, message: expect.stringContaining("already on the request") });
    expect(await change(id, { action: "REMOVE_ATTACHMENT", attachmentId: files[0]!.id }, { reason: "Wrong quotation attached" })).toMatchObject({ ok: true });
    expect(await listAttachments(id)).toEqual([]);
    const kept = (await q<{ deleted_by: number; delete_reason: string }>("SELECT deleted_by, delete_reason FROM request_attachments WHERE id = ?", [files[0]!.id]))[0]!;
    expect(kept).toEqual({ deleted_by: who.sa.id, delete_reason: "Wrong quotation attached" });
    expect(await change(id, { action: "REMOVE_ATTACHMENT", attachmentId: files[0]!.id })).toMatchObject({ ok: false });
  });

  it("watchers: add (told), not the requester, remove", async () => {
    const id = await raise(three.workflowId);
    expect(await change(id, { action: "ADD_WATCHER", userIds: [who.raiser.id] })).toMatchObject({ ok: false, message: expect.stringContaining("raised the request") });
    const mark = await lastOutbox();
    expect(await change(id, { action: "ADD_WATCHER", userIds: [who.watcher.id] })).toMatchObject({ ok: true });
    expect(await outboxSince(id, mark)).toEqual(expect.arrayContaining([[who.watcher.id, "Changed by Super Admin"]]));
    expect(await change(id, { action: "ADD_WATCHER", userIds: [who.watcher.id] })).toMatchObject({ ok: false, message: expect.stringContaining("already follow") });
    expect(await change(id, { action: "REMOVE_WATCHER", userId: who.watcher.id })).toMatchObject({ ok: true });
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM request_collaborators WHERE request_id = ? AND removed_at IS NULL", [id]))[0]!.n).toBe(0);
  });

  it("hide a comment: never deleted; others see no text and can't change it; Super Admin sees text and reason", async () => {
    const id = await raise(three.workflowId);
    const commentId = await insertComment(id, who.a1.id, "Please share the vendor's bank details here");
    expect(await change(id, { action: "HIDE_COMMENT", commentId }, { reason: "Personal data in a comment" })).toMatchObject({ ok: true });
    const [forOthers] = await listComments(id);
    expect(forOthers).toMatchObject({ body: "", hidden: true, deleted: false });
    const [forSa] = await listComments(id, { seeHidden: true });
    expect(forSa).toMatchObject({ body: "Please share the vendor's bank details here", hidden: { reason: "Personal data in a comment" } });
    expect(await changeComment("REQUEST", commentId, { delete: true }, who.a1)).toMatchObject({ ok: false });
    expect(await commentVersions("REQUEST", commentId, who.a1)).toMatchObject({ ok: false });
    expect((await q<{ n: number }>("SELECT COUNT(*) AS n FROM request_comments WHERE id = ?", [commentId]))[0]!.n).toBe(1);
    const view = await loadRequestView(id, who.raiser);
    expect(view!.comments[0]).toMatchObject({ body: "", hidden: true });
    expect(view!.timeline.map((row) => row.text).join(" | ")).not.toContain("bank details");
    expect(await change(id, { action: "HIDE_COMMENT", commentId })).toMatchObject({ ok: false });
  });
});
