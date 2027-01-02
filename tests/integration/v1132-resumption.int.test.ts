import { beforeAll, describe, expect, it, vi } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { findRequest, findWorkflow } from "@/lib/db/repositories/approvals.repository";
import { createWorkflow, decideTask, overrideRequest, publishVersion, recallRequest, resubmitRequest, setWorkflowResubmitPolicy, submitCustomRequest, submitRequest, type Actor } from "@/server/approvals/service";
import { loadCustomConfig, saveCustomConfig } from "@/server/approvals/custom-config";
import { createModuleType, publishTypeDraft, saveTypeDraft } from "@/server/modules/config";
import { saveTicketFormSetup } from "@/lib/db/repositories/tickets.repository";
import { loadTicketFor, raiseTicket } from "@/server/tickets/service";
import type { TaskActor } from "@/server/modules/tasks";
import { createUser, pendingTaskKey } from "./helpers";

// v1.132.0 on real MySQL (D-860..D-866): the ticket requester's mobile for
// those who can see the ticket; the Approval resumption behaviour per approval
// type, captured on each request at submission, both behaviours end to end,
// the permission checks called directly, the custom set-up's mandatory field,
// Super Admin's per-request change, the review cycle and the legacy NULL row.
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
const { loadRequestView } = await import("@/server/approvals/view");

const db = () => getDbPool();
const tag = Date.now().toString(36).toUpperCase();
const p = {} as Record<"admin" | "superAdmin" | "l1" | "l2" | "l3" | "requester" | "stranger", Actor>;
let workflowId = 0;

const pendingApprovers = async (requestId: number) => {
  const request = await findRequest(requestId);
  return request!.state.tasks.filter((task) => task.status === "PENDING" && task.round === request!.state.round).map((task) => task.approverId);
};
async function raise(title: string): Promise<number> {
  const result = await submitRequest({ workflowId, title, fields: { note: "x" }, allowDuplicate: true }, p.requester);
  if (!result.ok) throw new Error(result.message);
  return result.value.requestId;
}
async function act(requestId: number, who: Actor, decision: "APPROVE" | "REQUEST_CHANGES", comment?: string) {
  const result = await decideTask({ requestId, taskKey: await pendingTaskKey(requestId, who.id), decision, ...(comment ? { comment } : {}) }, who);
  if (!result.ok) throw new Error(result.message);
}
// Approved at levels 1 and 2; level 3 asks for changes.
async function toChangesAtL3(requestId: number) {
  await act(requestId, p.l1, "APPROVE");
  await act(requestId, p.l2, "APPROVE");
  await act(requestId, p.l3, "REQUEST_CHANGES", "Attach the signed quote");
}
const requestPolicy = async (requestId: number) => String((await db().query<RowDataPacket[]>("SELECT resubmit_policy FROM approval_requests WHERE id = ?", [requestId]))[0][0]!.resubmit_policy);
const createdRound2 = async (requestId: number) => {
  const request = await findRequest(requestId);
  return request!.state.tasks.filter((task) => task.round === request!.state.round).map((task) => task.approverId);
};

beforeAll(async () => {
  const actor = async (name: string, roles: Actor["roles"] = ["USER"]) => ({ id: await createUser({ name, roles: [...roles] as never }), roles });
  p.admin = await actor(`RB IT ${tag}`, ["USER", "IT_ADMIN"]);
  p.superAdmin = await actor(`RB Super ${tag}`, ["USER", "IT_ADMIN", "SUPER_ADMIN"]);
  p.l1 = await actor(`RB Level1 ${tag}`);
  p.l2 = await actor(`RB Level2 ${tag}`);
  p.l3 = await actor(`RB Level3 ${tag}`);
  p.requester = await actor(`RB Requester ${tag}`);
  p.stranger = await actor(`RB Stranger ${tag}`);
  const level = (id: string, userId: number) => ({ id, kind: "APPROVAL" as const, label: id.toUpperCase(), approvers: [{ type: "USER" as const, userId }], completion: { type: "ALL" as const } });
  const created = await createWorkflow(
    {
      code: `RB_${tag}`,
      name: `V1132 resumption ${tag}`,
      kind: "PREDEFINED",
      requestPrefix: "RB",
      form: [{ key: "note", label: "Note", type: "TEXT", required: false }],
      definition: {
        nodes: [{ id: "start", kind: "START", label: "Start" }, level("l1", p.l1.id), level("l2", p.l2.id), level("l3", p.l3.id), { id: "end", kind: "END", label: "End" }],
        edges: [
          { id: "e1", from: "start", to: "l1" },
          { id: "e2", from: "l1", to: "l2" },
          { id: "e3", from: "l2", to: "l3" },
          { id: "e4", from: "l3", to: "end" },
        ],
      },
    },
    p.admin,
  );
  if (!created.ok) throw new Error(created.message);
  workflowId = created.value.workflowId;
  const published = await publishVersion(created.value.versionId, p.admin);
  if (!published.ok) throw new Error(published.message);
});

describe("Approval resumption behaviour (D-861..D-865)", () => {
  it("a new approval type defaults to Restart from first approver; the migration made BEGINNING the column default", async () => {
    expect((await findWorkflow(workflowId))!.resubmitPolicy).toBe("BEGINNING");
    const [rows] = await db().query<RowDataPacket[]>("SELECT COLUMN_DEFAULT AS d FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'workflow_definitions' AND COLUMN_NAME = 'resubmit_policy'");
    expect(String(rows[0]!.d).replace(/'/g, "")).toBe("BEGINNING");
    const [nullable] = await db().query<RowDataPacket[]>("SELECT IS_NULLABLE AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'approval_requests' AND COLUMN_NAME = 'resubmit_policy'");
    expect(nullable[0]!.n).toBe("YES");
  });

  it("Restart: after changes at level 3 the whole route starts again at level 1; round 1 approvals stay on record", async () => {
    const id = await raise(`RB restart ${tag}`);
    expect(await requestPolicy(id)).toBe("BEGINNING");
    await toChangesAtL3(id);
    const result = await resubmitRequest({ requestId: id }, p.requester);
    expect(result.ok).toBe(true);
    const request = (await findRequest(id))!;
    expect(request.state.round).toBe(2);
    expect(await pendingApprovers(id)).toEqual([p.l1.id]);
    expect(request.state.tasks.filter((task) => task.round === 1 && task.status === "APPROVED").map((task) => task.approverId)).toEqual([p.l1.id, p.l2.id]);
    // The asker is told where it went; the first approver gets exactly one task notice for round 2.
    const [messages] = await db().query<RowDataPacket[]>("SELECT payload_json FROM notification_outbox WHERE request_id = ? AND JSON_UNQUOTE(JSON_EXTRACT(payload_json, '$.eventType')) = 'REQUEST_RESUBMITTED'", [id]);
    const payload = (raw: unknown) => (typeof raw === "string" ? JSON.parse(raw) : raw) as { userId: number; message: string };
    expect(messages.map((row) => payload(row.payload_json).userId)).toEqual([p.l3.id]);
    expect(payload(messages[0]!.payload_json).message).toContain("restarted from the first approver");
    // The review cycle on the request page.
    const view = (await loadRequestView(id, p.requester))!;
    expect(view.review).toMatchObject({ policy: "BEGINNING", round: 2, resubmissionCount: 1, currentApprovers: [`RB Level1 ${tag}`] });
    expect(view.review.changeRequests.map((item) => [item.round, item.comment])).toEqual([[1, "Attach the signed quote"]]);
    expect(view.review.resubmissions[0]!.label).toBe("Restarted from the first approver");
    expect(view.timeline.some((entry) => entry.text === "Resubmitted (round 2): restarted from the first approver" && entry.round === 2)).toBe(true);
    // Everyone approves again to finish.
    await act(id, p.l1, "APPROVE");
    await act(id, p.l2, "APPROVE");
    await act(id, p.l3, "APPROVE");
    expect((await findRequest(id))!.state.status).toBe("APPROVED");
  });

  it("a type change affects only requests submitted afterwards (captured at submission)", async () => {
    const before = await raise(`RB before change ${tag}`);
    const changed = await setWorkflowResubmitPolicy(workflowId, "REQUESTING_STEP", p.admin);
    expect(changed).toMatchObject({ ok: true, value: { before: "BEGINNING", after: "REQUESTING_STEP", changed: true } });
    const [audit] = await db().query<RowDataPacket[]>("SELECT metadata_json FROM audit_logs WHERE action = 'WORKFLOW_RESUBMIT_POLICY_CHANGED' AND entity_id = ? ORDER BY id DESC LIMIT 1", [String(workflowId)]);
    expect(audit).toHaveLength(1);
    const after = await raise(`RB after change ${tag}`);
    expect(await requestPolicy(before)).toBe("BEGINNING");
    expect(await requestPolicy(after)).toBe("REQUESTING_STEP");
    // The earlier request still restarts from level 1.
    await toChangesAtL3(before);
    expect((await resubmitRequest({ requestId: before }, p.requester)).ok).toBe(true);
    expect(await pendingApprovers(before)).toEqual([p.l1.id]);
    const view = (await loadRequestView(before, p.requester))!;
    expect(view.review.typePolicy).toBe("REQUESTING_STEP");
    expect(view.review.policy).toBe("BEGINNING");
  });

  it("Resume: levels 1 and 2 stay approved and get no new task; level 3 reviews again, then it finishes", async () => {
    const id = await raise(`RB resume ${tag}`);
    expect(await requestPolicy(id)).toBe("REQUESTING_STEP");
    await toChangesAtL3(id);
    const waiting = (await loadRequestView(id, p.requester))!;
    expect(waiting.review.outcome).toContain(`resumes from RB Level3 ${tag}`);
    expect((await resubmitRequest({ requestId: id }, p.requester)).ok).toBe(true);
    expect(await createdRound2(id)).toEqual([p.l3.id]);
    const view = (await loadRequestView(id, p.l3))!;
    expect(view.review.resubmissions[0]!.label).toBe(`Resumed from RB Level3 ${tag}`);
    await act(id, p.l3, "APPROVE");
    expect((await findRequest(id))!.state.status).toBe("APPROVED");
  });

  it("two resubmits at the same moment: exactly one goes through (no duplicate round or tasks)", async () => {
    const id = await raise(`RB race ${tag}`);
    await toChangesAtL3(id);
    const results = await Promise.all([resubmitRequest({ requestId: id }, p.requester), resubmitRequest({ requestId: id }, p.requester)]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    const request = (await findRequest(id))!;
    expect(request.state.round).toBe(2);
    expect(request.state.tasks.filter((task) => task.round === 2 && task.status === "PENDING")).toHaveLength(1);
  });

  it("only the requester resubmits; a recall resumes from the open step", async () => {
    const id = await raise(`RB recall ${tag}`);
    await act(id, p.l1, "APPROVE");
    await act(id, p.l2, "REQUEST_CHANGES", "Wrong cost centre");
    expect((await resubmitRequest({ requestId: id }, p.stranger)).ok).toBe(false);
    expect((await resubmitRequest({ requestId: id }, p.l2)).ok).toBe(false);
    expect((await resubmitRequest({ requestId: id }, p.requester)).ok).toBe(true);
    expect(await pendingApprovers(id)).toEqual([p.l2.id]);
    expect((await recallRequest({ requestId: id, reason: "Forgot the file" }, p.requester)).ok).toBe(true);
    expect((await resubmitRequest({ requestId: id }, p.requester)).ok).toBe(true);
    expect(await pendingApprovers(id)).toEqual([p.l2.id]);
    const view = (await loadRequestView(id, p.requester))!;
    expect(view.review.resubmissionCount).toBe(2);
    expect(view.review.resubmissions.map((item) => item.label)).toEqual([`Resumed from RB Level2 ${tag}`, 'Resumed from "L2"']);
  });

  it("only IT changes a type's behaviour, with a valid value, on a predefined type (direct server calls)", async () => {
    expect((await setWorkflowResubmitPolicy(workflowId, "BEGINNING", p.requester)).ok).toBe(false);
    expect((await setWorkflowResubmitPolicy(workflowId, "SOMETHING", p.admin)).ok).toBe(false);
    expect((await setWorkflowResubmitPolicy(workflowId, null, p.admin)).ok).toBe(false);
    expect((await setWorkflowResubmitPolicy(99_999_999, "BEGINNING", p.admin)).ok).toBe(false);
    expect((await findWorkflow(workflowId))!.resubmitPolicy).toBe("REQUESTING_STEP");
  });

  it("a request row from before v1.132.0 (NULL) reads as Resume from requesting approver", async () => {
    const id = await raise(`RB legacy ${tag}`);
    await db().query("UPDATE approval_requests SET resubmit_policy = NULL WHERE id = ?", [id]);
    expect((await findRequest(id))!.resubmitPolicy).toBe("REQUESTING_STEP");
    await toChangesAtL3(id);
    expect((await resubmitRequest({ requestId: id }, p.requester)).ok).toBe(true);
    expect(await pendingApprovers(id)).toEqual([p.l3.id]);
  });
});

describe("custom approvals: IT's set-up field (D-861)", () => {
  it("is mandatory and server-checked; new custom approvals capture it", async () => {
    const config = await loadCustomConfig();
    expect((await saveCustomConfig({ form: config.form, policy: config.policy, resubmitPolicy: undefined }, p.admin)).ok).toBe(false);
    expect((await saveCustomConfig({ form: config.form, policy: config.policy, resubmitPolicy: "SIDEWAYS" }, p.admin)).ok).toBe(false);
    expect((await saveCustomConfig({ form: config.form, policy: config.policy, resubmitPolicy: "REQUESTING_STEP" }, p.requester)).ok).toBe(false);
    expect((await saveCustomConfig({ form: config.form, policy: config.policy, resubmitPolicy: "REQUESTING_STEP" }, p.admin)).ok).toBe(true);
    expect((await loadCustomConfig()).resubmitPolicy).toBe("REQUESTING_STEP");
    const fields = Object.fromEntries(config.form.map((field) => [field.key, field.type === "NUMBER" ? "10" : "Details"]));
    const raised = await submitCustomRequest({ title: `RB custom ${tag}`, builder: { stages: [{ kind: "STEP", step: { id: "s1", label: "OK", approvers: { kind: "PEOPLE", userIds: [p.l1.id] }, rule: "ALL" } }] }, fields }, p.requester);
    if (!raised.ok) throw new Error(raised.message);
    expect(await requestPolicy(raised.value.requestId)).toBe("REQUESTING_STEP");
    // Put IT's default back for the rest of the suite.
    expect((await saveCustomConfig({ form: config.form, policy: config.policy, resubmitPolicy: "BEGINNING" }, p.admin)).ok).toBe(true);
    const again = await submitCustomRequest({ title: `RB custom 2 ${tag}`, builder: { stages: [{ kind: "STEP", step: { id: "s1", label: "OK", approvers: { kind: "PEOPLE", userIds: [p.l1.id] }, rule: "ALL" } }] }, fields }, p.requester);
    if (!again.ok) throw new Error(again.message);
    expect(await requestPolicy(again.value.requestId)).toBe("BEGINNING");
  });
});

describe("Super Admin changes one request's behaviour (D-866)", () => {
  it("logged with a reason; only Super Admin; only that request", async () => {
    await setWorkflowResubmitPolicy(workflowId, "BEGINNING", p.admin);
    const id = await raise(`RB override ${tag}`);
    const other = await raise(`RB override other ${tag}`);
    expect((await overrideRequest(id, { action: "SET_RESUMPTION", policy: "REQUESTING_STEP", reason: "Level 1 already checked it" }, p.admin)).ok).toBe(false);
    expect((await overrideRequest(id, { action: "SET_RESUMPTION", policy: "BEGINNING", reason: "No change here" }, p.superAdmin)).ok).toBe(false);
    const done = await overrideRequest(id, { action: "SET_RESUMPTION", policy: "REQUESTING_STEP", reason: "Level 1 already checked it" }, p.superAdmin);
    expect(done.ok).toBe(true);
    expect(await requestPolicy(id)).toBe("REQUESTING_STEP");
    expect(await requestPolicy(other)).toBe("BEGINNING");
    const [events] = await db().query<RowDataPacket[]>("SELECT payload_json FROM approval_events WHERE request_id = ? AND event_type = 'SUPER_ADMIN_OVERRIDE'", [id]);
    expect(events.length).toBeGreaterThan(0);
    await toChangesAtL3(id);
    expect((await resubmitRequest({ requestId: id }, p.requester)).ok).toBe(true);
    expect(await pendingApprovers(id)).toEqual([p.l3.id]);
  });
});

describe("ticket requester mobile (D-860)", () => {
  it("those who can see the ticket get the requester's mobile; a stranger gets nothing", async () => {
    const ticketActor = (who: Actor, name: string): TaskActor => ({ id: who.id, name, roles: who.roles as string[] });
    const coordinator = ticketActor(p.l1, "Coordinator");
    const raiser = ticketActor(p.requester, "Raiser");
    const created = await createModuleType("TICKET", { code: `RB_${tag}`, name: `RB Desk ${tag}` }, ticketActor(p.admin, "IT"));
    if (!created.ok) throw new Error(created.message);
    const saved = await saveTypeDraft("TICKET", created.value.id, { name: `RB Desk ${tag}`, form: [], settings: { access: { mode: "EVERYONE", departmentIds: [], userIds: [] }, defaultPriority: "NORMAL", requesterPriority: true } }, ticketActor(p.admin, "IT"));
    if (!saved.ok) throw new Error(saved.message);
    const published = await publishTypeDraft("TICKET", created.value.id, ticketActor(p.admin, "IT"));
    if (!published.ok) throw new Error(published.message);
    const [category] = await db().query<RowDataPacket[]>("SELECT id FROM ticket_categories WHERE code = 'IT_HARDWARE'");
    const connection = await db().getConnection();
    try {
      await saveTicketFormSetup(created.value.id, Number(category[0]!.id), [coordinator.id], p.admin.id, connection);
    } finally {
      connection.release();
    }
    await db().query("UPDATE users SET whatsapp_number = ? WHERE id = ?", [`9190000${String(p.requester.id).padStart(5, "0")}`.slice(0, 12), p.requester.id]);
    const tomorrow = new Date(Date.now() + 330 * 60_000 + 86_400_000).toISOString().slice(0, 10);
    const ticket = await raiseTicket({ typeId: created.value.id, title: `RB ticket ${tag}`, description: "Laptop screen flickers.", priority: "HIGH", requiredOn: tomorrow, fields: {}, files: [], submissionKey: `rb-${tag}` }, raiser);
    if (!ticket.ok) throw new Error(ticket.message);
    const expected = `9190000${String(p.requester.id).padStart(5, "0")}`.slice(0, 12);
    expect((await loadTicketFor(ticket.value.id, raiser))?.ticket.requesterMobile).toBe(expected);
    expect((await loadTicketFor(ticket.value.id, coordinator))?.ticket.requesterMobile).toBe(expected);
    expect((await loadTicketFor(ticket.value.id, ticketActor(p.admin, "IT")))?.ticket.requesterMobile).toBe(expected);
    expect(await loadTicketFor(ticket.value.id, ticketActor(p.stranger, "Stranger"))).toBeNull();
    // No number on file: nothing (the page shows "—").
    await db().query("UPDATE users SET whatsapp_number = NULL WHERE id = ?", [p.requester.id]);
    expect((await loadTicketFor(ticket.value.id, raiser))?.ticket.requesterMobile).toBeNull();
  });
});
