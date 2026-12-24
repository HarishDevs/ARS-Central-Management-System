import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { findRequest, findWorkflowVersion, listTimeline, listVersions } from "@/lib/db/repositories/approvals.repository";
import { createWorkflow, decideTask, overrideRequest, publishVersion, submitRequest, type Actor } from "@/server/approvals/service";
import { overrideRequestItem, type ControlActor } from "@/server/superadmin/control/service";
import { rollbackTargets } from "@/server/engine";
import type { BuilderSpec } from "@/server/workflows/builder";
import { createDepartment, createUser, pendingTaskKey, requestRow } from "./helpers";

// v1.124.0 (D-735..D-741): Super Admin "Add a step" and the "Add an approver"
// fix, called directly (governance §4.1): only the Super Admin, never on their
// own request, reason 5–500, stale pages refused, one of two at once, the
// approval type's version untouched (the request gets its own route copy),
// append-only events, audit, the right people told, rollback / reopen with it.
const tag = Date.now().toString(36).toUpperCase();
const q = async <T>(sql: string, params: unknown[] = []) => (await getDbPool().query<(RowDataPacket & T)[]>(sql, params))[0];
let n = 0;
const step = (id: string, label: string, userId: number) => ({ kind: "STEP" as const, step: { id, label, approvers: { kind: "PEOPLE" as const, userIds: [userId] }, rule: "ALL" as const } });

const who = {} as Record<"sa" | "sa2" | "it" | "raiser" | "a1" | "a2" | "a3" | "extra" | "extra2" | "plain" | "gone", ControlActor & Actor>;

async function publishedWorkflow(builder: BuilderSpec): Promise<{ workflowId: number; versionId: number }> {
  const created = await createWorkflow({ code: `V1124_${tag}_${++n}`, name: `V1124 ${n}`, kind: "PREDEFINED", requestPrefix: "ADS", builder, form: [] }, who.it);
  if (!created.ok) throw new Error(created.message);
  const published = await publishVersion(created.value.versionId, who.it);
  if (!published.ok) throw new Error(published.message);
  return created.value;
}
async function raise(workflowId: number, by: Actor = who.raiser): Promise<number> {
  const raised = await submitRequest({ workflowId, title: `Add step ${++n}`, fields: {}, allowDuplicate: true }, by);
  if (!raised.ok) throw new Error(raised.message);
  return raised.value.requestId;
}
const approve = async (requestId: number, actor: Actor, decision: "APPROVE" | "REJECT" = "APPROVE") => {
  const result = await decideTask({ requestId, taskKey: await pendingTaskKey(requestId, actor.id), decision, ...(decision === "REJECT" ? { comment: "Not now" } : {}) }, actor);
  if (!result.ok) throw new Error(result.message);
};
const pending = async (requestId: number) => (await q<{ approver_id: number }>("SELECT approver_id FROM approval_tasks WHERE request_id = ? AND status = 'PENDING' ORDER BY approver_id", [requestId])).map((row) => row.approver_id);
const outboxSince = async (requestId: number, after: number) =>
  (await q<{ payload_json: string | { userId: number; eventType: string } }>("SELECT payload_json FROM notification_outbox WHERE request_id = ? AND id > ? ORDER BY id", [requestId, after])).map((row) => {
    const payload = typeof row.payload_json === "string" ? JSON.parse(row.payload_json) : row.payload_json;
    return [payload.userId as number, payload.eventType as string] as const;
  });
const lastOutbox = async () => Number((await q<{ n: number | null }>("SELECT MAX(id) AS n FROM notification_outbox"))[0]!.n ?? 0);
const addStep = (id: number, extra: Partial<{ label: string; userIds: number[]; completion: "ALL" | "ANY_ONE"; position: "BEFORE" | "AFTER"; anchorNodeId: string; reason: string; expectedStateVersion: number }> = {}, actor: ControlActor = who.sa) =>
  overrideRequestItem(id, { action: "ADD_STEP", label: "Finance check", userIds: [who.extra.id], completion: "ALL", position: "AFTER", anchorNodeId: "step_s2", reason: "Finance must see this one", ...extra }, actor);

let three = { workflowId: 0, versionId: 0 };
let blocked = { workflowId: 0, versionId: 0 };

beforeAll(async () => {
  const department = await createDepartment(null);
  const make = async (key: keyof typeof who, roles: string[], approver = true) => {
    const name = `V1124 ${key} ${tag}`;
    const id = await createUser({ name, roles: roles as never, departmentId: department, approver });
    who[key] = { id, name, roles: roles as never, sessionId: "v1124", ipAddress: null };
  };
  await make("sa", ["USER", "IT_ADMIN", "SUPER_ADMIN"]);
  await make("sa2", ["USER", "IT_ADMIN", "SUPER_ADMIN"]);
  await make("it", ["USER", "IT_ADMIN"]);
  await make("raiser", ["USER"], false);
  await make("a1", ["USER"]);
  await make("a2", ["USER"]);
  await make("a3", ["USER"]);
  await make("extra", ["USER"]);
  await make("extra2", ["USER"]);
  await make("plain", ["USER"], false); // not approver-eligible
  await make("gone", ["USER"]);
  three = await publishedWorkflow({ stages: [step("s1", "HOD", who.a1.id), step("s2", "Finance", who.a2.id), step("s3", "MD", who.a3.id)] });
  blocked = await publishedWorkflow({ stages: [step("s1", "HOD", who.a1.id), step("s2", "Plant head", who.gone.id)] });
  // The plant head has left, so the second step blocks (nobody to approve).
  await getDbPool().query("UPDATE users SET active = FALSE WHERE id = ?", [who.gone.id]);
});

afterAll(async () => {
  await getDbPool().end();
});

describe("only the Super Admin (direct calls)", () => {
  it("refuses Admin (IT), an approver, the requester and the Super Admin's own request; the request is unchanged", async () => {
    const id = await raise(three.workflowId);
    await approve(id, who.a1);
    const before = await requestRow(id);
    for (const actor of [who.it, who.a2, who.raiser]) {
      expect(await addStep(id, {}, actor)).toMatchObject({ ok: false, message: "Not found." });
      expect(await overrideRequest(id, { action: "ADD_STEP", label: "X step", userIds: [who.extra.id], completion: "ALL", position: "AFTER", anchorNodeId: "step_s2", reason: "Because I can" }, actor)).toMatchObject({ ok: false, code: "NOT_FOUND" });
    }
    const own = await raise(three.workflowId, who.sa);
    expect(await addStep(own, {}, who.sa)).toMatchObject({ ok: false, message: expect.stringContaining("yourself") });
    expect(await requestRow(id)).toMatchObject({ status: before.status, state_version: before.state_version });
    expect((await findRequest(id))!.workflowVersionId).toBe(three.versionId);
  });

  it("reason 5–500; approvers who can approve, never the requester; a decided step can't be the anchor; a stale page is refused", async () => {
    const id = await raise(three.workflowId);
    await approve(id, who.a1);
    expect(await addStep(id, { reason: "no" })).toMatchObject({ ok: false });
    expect(await addStep(id, { reason: "x".repeat(501) })).toMatchObject({ ok: false });
    expect(await addStep(id, { userIds: [who.plain.id] })).toMatchObject({ ok: false, message: expect.stringContaining("can't approve") });
    expect(await addStep(id, { userIds: [who.raiser.id] })).toMatchObject({ ok: false });
    expect(await addStep(id, { userIds: [] })).toMatchObject({ ok: false, message: expect.stringContaining("at least one") });
    expect(await addStep(id, { position: "BEFORE", anchorNodeId: "step_s1" })).toMatchObject({ ok: false, message: expect.stringContaining("roll it back") });
    const version = (await findRequest(id))!.stateVersion;
    await approve(id, who.a2);
    expect(await addStep(id, { anchorNodeId: "step_s3", expectedStateVersion: version })).toMatchObject({ ok: false, message: expect.stringContaining("Someone else just changed") });
    expect((await findRequest(id))!.workflowVersionId).toBe(three.versionId);
  });

  it("two at once from the same page: one is added, the other is refused (no double change)", async () => {
    const id = await raise(three.workflowId);
    const version = (await findRequest(id))!.stateVersion;
    const results = await Promise.all([addStep(id, { label: "Legal", expectedStateVersion: version }), addStep(id, { label: "Audit", expectedStateVersion: version })]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    const copy = await findWorkflowVersion((await findRequest(id))!.workflowVersionId);
    expect(copy!.definition.nodes.filter((node) => node.label === "Legal" || node.label === "Audit")).toHaveLength(1);
    expect(await q("SELECT id FROM workflow_versions WHERE instance_request_id = ?", [id])).toHaveLength(1);
  });
});

describe("add a step after the waiting step", () => {
  it("the request gets its own route copy (the type's version is untouched); the flow runs through the new step; events, audit, messages", async () => {
    const id = await raise(three.workflowId);
    await approve(id, who.a1);
    const mark = await lastOutbox();
    const result = await addStep(id, { userIds: [who.extra.id, who.extra2.id], completion: "ANY_ONE" });
    expect(result).toMatchObject({ ok: true, message: expect.stringContaining("Step added") });
    const request = (await findRequest(id))!;
    expect(request.workflowVersionId).not.toBe(three.versionId);
    const copy = (await findWorkflowVersion(request.workflowVersionId))!;
    expect(copy).toMatchObject({ workflowId: three.workflowId, versionNo: 1, status: "ARCHIVED", instanceRequestId: id, basedOnVersionId: three.versionId });
    const added = copy.definition.nodes.find((node) => node.label === "Finance check")!;
    expect(added).toMatchObject({ kind: "APPROVAL", completion: { type: "ANY_ONE" } });
    // The approval type: same published version and route, and its version list has no copy.
    const template = (await findWorkflowVersion(three.versionId))!;
    expect(template.status).toBe("PUBLISHED");
    expect(template.definition.nodes.some((node) => node.label === "Finance check")).toBe(false);
    expect((await listVersions(three.workflowId)).map((version) => version.id)).toEqual([three.versionId]);
    // Nothing waiting changed; the requester is told now (not the new approvers yet).
    expect(await pending(id)).toEqual([who.a2.id]);
    expect(await outboxSince(id, mark)).toEqual([[who.raiser.id, "REQUEST_DETAILS_CHANGED"]]);
    const timeline = await listTimeline(id);
    const override = timeline.find((entry) => entry.eventType === "SUPER_ADMIN_OVERRIDE")!;
    expect(override.payload).toMatchObject({ action: "ADD_STEP", summary: expect.stringContaining('added the step "Finance check" after "Finance"') });
    expect(timeline.some((entry) => entry.eventType === "STEP_ADDED")).toBe(true);
    const audit = await q<{ metadata_json: unknown }>("SELECT metadata_json FROM audit_logs WHERE entity_type = 'REQUEST' AND entity_id = ? AND action = 'REQUEST_SUPER_ADMIN_OVERRIDE'", [String(id)]);
    expect(JSON.stringify(audit[0]!.metadata_json)).toContain("ADD_STEP");
    // The flow: Finance approves → the new step asks both (any one) → MD.
    const before = await lastOutbox();
    await approve(id, who.a2);
    expect((await pending(id)).sort()).toEqual([who.extra.id, who.extra2.id].sort());
    expect((await outboxSince(id, before)).filter(([, type]) => type === "APPROVAL_NEEDED").map(([userId]) => userId).sort()).toEqual([who.extra.id, who.extra2.id].sort());
    await approve(id, who.extra2);
    expect(await pending(id)).toEqual([who.a3.id]);
    await approve(id, who.a3);
    expect(await requestRow(id)).toMatchObject({ status: "APPROVED" });
  });
});

describe("add a step before the waiting step", () => {
  it("withdraws its approval, the new step waits now, then the waiting step asks again; rollback lists it; reopen keeps it", async () => {
    const id = await raise(three.workflowId);
    await approve(id, who.a1);
    const mark = await lastOutbox();
    expect(await addStep(id, { position: "BEFORE", anchorNodeId: "step_s2", label: "Plant check" })).toMatchObject({ ok: true });
    expect(await pending(id)).toEqual([who.extra.id]);
    const told = await outboxSince(id, mark);
    expect(told).toEqual(expect.arrayContaining([[who.raiser.id, "REQUEST_DETAILS_CHANGED"], [who.a2.id, "REQUEST_DETAILS_CHANGED"], [who.extra.id, "APPROVAL_NEEDED"]]));
    expect(told.filter(([userId]) => userId === who.extra.id)).toHaveLength(1); // one message, not two
    const withdrawn = await q<{ status: string }>("SELECT status FROM approval_tasks WHERE request_id = ? AND approver_id = ?", [id, who.a2.id]);
    expect(withdrawn.map((row) => row.status)).toEqual(["CANCELLED"]);
    await approve(id, who.extra);
    expect(await pending(id)).toEqual([who.a2.id]);
    // Roll back: the added step is a target, and going back to it asks its approver again.
    const request = (await findRequest(id))!;
    const definition = (await findWorkflowVersion(request.workflowVersionId))!.definition;
    const added = definition.nodes.find((node) => node.label === "Plant check")!;
    expect(rollbackTargets(definition, request.state).map((target) => target.label)).toEqual(["HOD", "Plant check", "Finance"]);
    expect(await overrideRequestItem(id, { action: "ROLLBACK_TO_STEP", nodeId: added.id, reason: "Plant check again" }, who.sa)).toMatchObject({ ok: true });
    expect(await pending(id)).toEqual([who.extra.id]);
    await approve(id, who.extra);
    await approve(id, who.a2);
    await approve(id, who.a3);
    expect(await requestRow(id)).toMatchObject({ status: "APPROVED" });
    // Reopen from the start: the added step stays on this request's route (D-738).
    expect(await overrideRequestItem(id, { action: "REOPEN", reason: "Start over please" }, who.sa2)).toMatchObject({ ok: true });
    await approve(id, who.a1);
    expect(await pending(id)).toEqual([who.extra.id]);
    // Still one route copy per change (an immutable version each), none edited.
    expect(await q("SELECT id FROM workflow_versions WHERE instance_request_id = ?", [id])).toHaveLength(1);
  });

  it("two steps one after another make two copies; the request points at the newest", async () => {
    const id = await raise(three.workflowId);
    expect(await addStep(id, { anchorNodeId: "step_s1", label: "Legal" })).toMatchObject({ ok: true });
    const first = (await findRequest(id))!.workflowVersionId;
    const legal = (await findWorkflowVersion(first))!.definition.nodes.find((node) => node.label === "Legal")!;
    expect(await addStep(id, { anchorNodeId: legal.id, label: "Audit", userIds: [who.extra2.id] })).toMatchObject({ ok: true });
    const second = (await findRequest(id))!.workflowVersionId;
    expect(second).not.toBe(first);
    expect((await findWorkflowVersion(second))!.basedOnVersionId).toBe(three.versionId);
    expect((await findWorkflowVersion(second))!.definition.nodes.map((node) => node.label)).toEqual(["Start", "HOD", "Legal", "Audit", "Finance", "MD", "End"]);
    await approve(id, who.a1);
    await approve(id, who.extra);
    expect(await pending(id)).toEqual([who.extra2.id]);
  });
});

describe("add an approver (D-735)", () => {
  it("unblocks a blocked step; refuses someone who can't approve, someone already on the step and an empty choice", async () => {
    const id = await raise(blocked.workflowId);
    await approve(id, who.a1);
    expect((await findRequest(id))!.state.nodes.step_s2!.status).toBe("BLOCKED");
    expect(await overrideRequestItem(id, { action: "ADD_APPROVER", nodeId: "step_s2", userId: who.plain.id, reason: "Plant head has left" }, who.sa)).toMatchObject({ ok: false, message: expect.stringContaining("can approve") });
    expect(await overrideRequestItem(id, { action: "ADD_APPROVER", nodeId: "step_s2", userId: 0, reason: "Plant head has left" }, who.sa)).toMatchObject({ ok: false, message: expect.stringContaining("Choose the person") });
    const mark = await lastOutbox();
    expect(await overrideRequestItem(id, { action: "ADD_APPROVER", nodeId: "step_s2", userId: who.extra.id, reason: "Plant head has left" }, who.sa)).toMatchObject({ ok: true });
    expect(await pending(id)).toEqual([who.extra.id]);
    expect((await outboxSince(id, mark)).filter(([, type]) => type === "APPROVAL_NEEDED")).toEqual([[who.extra.id, "APPROVAL_NEEDED"]]);
    expect(await overrideRequestItem(id, { action: "ADD_APPROVER", nodeId: "step_s2", userId: who.extra.id, reason: "Plant head has left" }, who.sa)).toMatchObject({ ok: false, message: expect.stringContaining("already on this step") });
    await approve(id, who.extra);
    expect(await requestRow(id)).toMatchObject({ status: "APPROVED" });
  });
});
