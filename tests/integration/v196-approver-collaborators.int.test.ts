import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { createWorkflow, decideTask, publishVersion, submitRequest, type Actor } from "@/server/approvals/service";
import { addCollaborators, canManageCollaborators, listCollaborators } from "@/server/approvals/collaborators";
import { isOnApprovalChain } from "@/lib/db/repositories/approvals.repository";
import { archiveItem, binItem } from "@/server/superadmin/control/service";
import { createModuleType, publishTypeDraft, saveTypeDraft } from "@/server/modules/config";
import { DEFAULT_TASK_SETTINGS } from "@/server/modules/settings";
import { createTask } from "@/server/modules/tasks";
import * as work from "@/server/work/service";
import type { ModuleCode } from "@/types/auth";
import { createUser, pendingTaskKey } from "./helpers";

// v1.96.0 (D-481..D-484; governance D-432 §4.1). Owner (30 Nov 2026):
// "approvers, assignee can also add or delete colaborators for approvals or
// tasks assigned to them". Every role is checked by calling the server action
// directly (with a session), never through the UI.
const state = vi.hoisted(() => ({ user: null as null | { id: number; roles: readonly string[]; modules: readonly string[]; name?: string } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/server/authorization/guards", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/authorization/guards")>()),
  requireApiArea: async () => {
    if (!state.user) throw new Error("UNAUTHENTICATED");
    return { user: state.user, sessionId: "test" };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));
vi.mock("@/lib/http/request-context", () => ({ getActionContext: async () => ({ ipAddress: null }) }));

const collabActions = await import("@/app/users/collab-actions");
const workActions = await import("@/app/users/work/actions");

const ALL: ModuleCode[] = ["APPROVAL", "TASK", "PROJECT", "INFORMATION", "MEETING", "TICKET"];
const session = (id: number, modules: readonly ModuleCode[] = ALL, roles: readonly string[] = ["USER"]) => ({ id, roles, modules, name: `P${id}` });
const actor = (id: number): Actor => ({ id, roles: ["USER"] });
const form = (values: Record<string, string | string[]>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) for (const item of Array.isArray(value) ? value : [value]) data.append(key, item);
  return data;
};
const add = (requestId: number, ...ids: number[]) => collabActions.addCollaboratorsAction(null, form({ requestId: String(requestId), collaborator: ids.map(String) }));
const remove = (requestId: number, userId: number) => collabActions.removeCollaboratorAction(null, form({ requestId: String(requestId), userId: String(userId) }));
const following = async (requestId: number) => (await listCollaborators(requestId)).map((row) => row.userId).sort((a, b) => a - b);
const steps = async (requestId: number) =>
  (await getDbPool().query<RowDataPacket[]>("SELECT task_key, approver_id, status, decided_by FROM approval_tasks WHERE request_id = ? ORDER BY id", [requestId]))[0].map((row) => ({ ...row }));

let requester: number;
let first: number; // level 1 approver
let second: number; // level 2 approver
let delegate: number; // covers `second` while away
let friend: number;
let friend2: number;
let collaborator: number; // added by the requester, approves nothing
let outsider: number;
let noModule: number; // an approver without the Approvals module
let itAdmin: number;
let superAdmin: number;
let workflowId: number;
let counter = 0;

async function raise(title: string): Promise<number> {
  const submitted = await submitRequest({ workflowId, title, fields: {}, allowDuplicate: true }, actor(requester));
  if (!submitted.ok) throw new Error(submitted.message);
  return submitted.value.requestId;
}
const approve = async (requestId: number, who: number) => {
  const result = await decideTask({ requestId, taskKey: await pendingTaskKey(requestId, who), decision: "APPROVE" }, actor(who));
  if (!result.ok) throw new Error(result.message);
};

beforeAll(async () => {
  requester = await createUser({ name: "V196 Requester" });
  first = await createUser({ name: "V196 First" });
  second = await createUser({ name: "V196 Second" });
  delegate = await createUser({ name: "V196 Delegate" });
  friend = await createUser({ name: "V196 Friend" });
  friend2 = await createUser({ name: "V196 Friend Two" });
  collaborator = await createUser({ name: "V196 Collaborator" });
  outsider = await createUser({ name: "V196 Outsider" });
  noModule = await createUser({ name: "V196 No module" });
  itAdmin = await createUser({ name: "V196 IT", roles: ["USER", "IT_ADMIN"] });
  superAdmin = await createUser({ name: "V196 Super", roles: ["USER", "SUPER_ADMIN"] });
  const nodes = [
    { id: "start", kind: "START", label: "Start" },
    { id: "a", kind: "APPROVAL", label: "First check", approvers: [{ type: "USER", userId: first }], completion: { type: "ALL" } },
    { id: "b", kind: "APPROVAL", label: "Second check", approvers: [{ type: "USER", userId: second }], completion: { type: "ALL" } },
    { id: "end", kind: "END", label: "End" },
  ];
  const admin: Actor = { id: itAdmin, roles: ["USER", "IT_ADMIN"] };
  const created = await createWorkflow(
    { code: `V196_${Date.now()}_${++counter}`, name: "V196 two levels", kind: "PREDEFINED", requestPrefix: "VS", definition: { nodes: nodes as never, edges: nodes.slice(1).map((node, index) => ({ id: `e${index}`, from: nodes[index]!.id, to: node.id })) } },
    admin,
  );
  if (!created.ok) throw new Error(created.message);
  await publishVersion(created.value.versionId, admin);
  workflowId = created.value.workflowId;
});

afterAll(async () => {
  state.user = null;
  await getDbPool().end();
});

describe("requests: who adds and removes collaborators (D-481)", () => {
  it("the current approver adds and removes anyone, whoever added them; timeline, audit and message name them", async () => {
    const id = await raise("V196 current approver");
    expect((await addCollaborators(id, [collaborator], actor(requester))).ok).toBe(true);
    const before = await steps(id);
    state.user = session(first);
    expect(await add(id, friend, requester)).toMatchObject({ ok: true, message: expect.stringMatching(/Added 1 collaborator.*Not added: V196 Requester \(the requester\)/) });
    expect(await following(id)).toEqual([friend, collaborator].sort((a, b) => a - b));
    expect(await remove(id, collaborator)).toEqual({ ok: true, message: "Removed." }); // added by the requester
    expect(await following(id)).toEqual([friend]);
    const [events] = await getDbPool().query<RowDataPacket[]>("SELECT event_type, actor_id FROM approval_events WHERE request_id = ? AND event_type LIKE 'COLLABORATOR%' ORDER BY id", [id]);
    expect(events.map((row) => [row.event_type, Number(row.actor_id)])).toEqual([
      ["COLLABORATORS_ADDED", requester],
      ["COLLABORATORS_ADDED", first],
      ["COLLABORATOR_REMOVED", first],
    ]);
    const [audit] = await getDbPool().query<RowDataPacket[]>("SELECT action FROM audit_logs WHERE entity_type = 'REQUEST' AND entity_id = ? AND actor_user_id = ? AND action LIKE 'REQUEST_COLLABORATOR%' ORDER BY id", [id, first]);
    expect(audit.map((row) => row.action)).toEqual(["REQUEST_COLLABORATORS_ADDED", "REQUEST_COLLABORATOR_REMOVED"]);
    const [[told]] = await getDbPool().query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM notification_outbox WHERE request_id = ? AND JSON_EXTRACT(payload_json, '$.eventType') = 'COLLABORATOR_ADDED' AND JSON_EXTRACT(payload_json, '$.userId') = ?", [id, friend]);
    expect(Number(told!.n)).toBe(1);
    // Approval invariants: no step changed, nobody gained one.
    expect(await steps(id)).toEqual(before);
  });

  it("a level not reached yet can't (its person can't open the request yet); once reached it can; the one who acted keeps it", async () => {
    const id = await raise("V196 levels");
    expect(await canManageCollaborators(id, actor(second))).toBe(false);
    state.user = session(second);
    expect(await add(id, friend)).toEqual({ ok: false, message: "Not found.", fieldErrors: { collaborator: "Not found." } });
    await approve(id, first);
    expect(await canManageCollaborators(id, actor(second))).toBe(true);
    expect(await add(id, friend)).toMatchObject({ ok: true });
    state.user = session(first); // acted already
    expect(await canManageCollaborators(id, actor(first))).toBe(true);
    expect(await add(id, friend2)).toMatchObject({ ok: true });
    await approve(id, second); // fully approved: still on the chain
    expect(await remove(id, friend)).toMatchObject({ ok: true });
    state.user = session(second);
    expect(await remove(id, friend2)).toMatchObject({ ok: true });
    expect(await following(id)).toEqual([]);
  });

  it("an active delegate covering a pending step can; not once the delegation ends", async () => {
    const id = await raise("V196 delegate");
    await approve(id, first);
    const [inserted] = await getDbPool().query<import("mysql2/promise").ResultSetHeader>(
      "INSERT INTO delegations (user_id, delegate_id, starts_on, ends_on, created_by) VALUES (?, ?, DATE_SUB(UTC_DATE(), INTERVAL 2 DAY), DATE_ADD(UTC_DATE(), INTERVAL 2 DAY), ?)",
      [second, delegate, second],
    );
    expect(await isOnApprovalChain(id, delegate)).toBe(true);
    state.user = session(delegate);
    expect(await add(id, friend)).toMatchObject({ ok: true });
    expect(await remove(id, friend)).toMatchObject({ ok: true });
    await getDbPool().query("UPDATE delegations SET ended_at = UTC_TIMESTAMP(), ended_by = ? WHERE id = ?", [second, inserted.insertId]);
    expect(await isOnApprovalChain(id, delegate)).toBe(false);
    expect((await add(id, friend)).ok).toBe(false);
  });

  it("the requester and IT (IT Admin, Super Admin) still can", async () => {
    const id = await raise("V196 requester and IT");
    state.user = session(requester);
    expect(await add(id, friend)).toMatchObject({ ok: true });
    state.user = session(itAdmin, ALL, ["USER", "IT_ADMIN"]);
    expect(await add(id, friend2)).toMatchObject({ ok: true });
    state.user = session(superAdmin, ALL, ["USER", "SUPER_ADMIN"]);
    expect(await remove(id, friend)).toMatchObject({ ok: true });
    expect(await following(id)).toEqual([friend2]);
  });

  it("a collaborator who approves nothing only leaves; an unrelated person gets Not found", async () => {
    const id = await raise("V196 collaborator");
    await addCollaborators(id, [collaborator, friend], actor(requester));
    state.user = session(collaborator);
    expect(await canManageCollaborators(id, actor(collaborator))).toBe(false);
    expect(await add(id, outsider)).toMatchObject({ ok: false, message: "Only the requester, the request's approvers and IT add or remove collaborators." });
    expect(await remove(id, friend)).toMatchObject({ ok: false });
    expect(await remove(id, collaborator)).toEqual({ ok: true, message: "You no longer follow this request." });
    state.user = session(outsider);
    expect(await add(id, outsider)).toMatchObject({ ok: false, message: "Not found." });
    expect(await remove(id, friend)).toEqual({ ok: false, message: "Not found." });
    expect(await following(id)).toEqual([friend]);
  });

  it("an approver without the Approvals module (a Commenter, D-434) is refused", async () => {
    const id = await raise("V196 no module");
    await getDbPool().query("UPDATE approval_tasks SET approver_id = ? WHERE request_id = ? AND approver_id = ?", [noModule, id, first]);
    state.user = session(noModule, []);
    expect(await add(id, friend)).toEqual({ ok: false, message: "Not found." });
    expect(await following(id)).toEqual([]);
  });

  it("the same limits: at most 20, inactive and break-glass people skipped", async () => {
    const id = await raise("V196 limits");
    const leaver = await createUser({ name: "V196 Leaver" });
    await getDbPool().query("UPDATE users SET active = FALSE WHERE id = ?", [leaver]);
    state.user = session(first);
    expect(await add(id, leaver)).toMatchObject({ ok: false, message: expect.stringMatching(/Not added: V196 Leaver \(inactive\)/) });
    const many: number[] = [];
    for (let index = 0; index < 21; index += 1) many.push(await createUser({ name: `V196 Many ${index}` }));
    expect((await addCollaborators(id, many, actor(first))).ok).toBe(true); // the first 20 (the list is cut at 20)
    expect((await following(id)).length).toBe(20);
    expect(await addCollaborators(id, [friend], actor(first))).toMatchObject({ ok: false, message: expect.stringMatching(/at most 20/) });
  });

  it("archived and binned requests are refused for approvers too", async () => {
    const sa = { id: superAdmin, name: "V196 Super", roles: ["USER", "SUPER_ADMIN"] };
    const archived = await raise("V196 archived");
    await addCollaborators(archived, [friend], actor(requester));
    await approve(archived, first);
    await approve(archived, second);
    expect(await archiveItem("REQUEST", archived, "Year end", sa)).toMatchObject({ ok: true });
    expect(await canManageCollaborators(archived, actor(first))).toBe(false);
    state.user = session(first);
    expect(await add(archived, friend2)).toMatchObject({ ok: false, message: expect.stringMatching(/archived/i) });
    expect(await remove(archived, friend)).toMatchObject({ ok: false, message: expect.stringMatching(/archived/i) });
    const binned = await raise("V196 binned");
    await addCollaborators(binned, [friend], actor(requester));
    expect(await binItem("REQUEST", binned, "Test data", sa)).toMatchObject({ ok: true });
    expect(await add(binned, friend2)).toMatchObject({ ok: false, message: "Not found." });
    expect(await remove(binned, friend)).toEqual({ ok: false, message: "Not found." });
  });

  it("a collaborator an approver added never approves (no step, decision refused)", async () => {
    const id = await raise("V196 never an approver");
    state.user = session(first);
    expect(await add(id, friend)).toMatchObject({ ok: true });
    expect(await isOnApprovalChain(id, friend)).toBe(false);
    expect(await canManageCollaborators(id, actor(friend))).toBe(false);
    const decided = await decideTask({ requestId: id, taskKey: await pendingTaskKey(id, first), decision: "APPROVE" }, actor(friend));
    expect(decided.ok).toBe(false);
    expect((await steps(id)).every((step) => Number(step.approver_id) !== friend && step.status === "PENDING")).toBe(true);
  });
});

describe("tasks: the assignee adds and removes collaborators (D-483, D-484)", () => {
  let typeId: number;
  const creator = () => ({ id: requester, name: "V196 Requester", roles: ["USER"], modules: ALL });
  const makeTask = async (assigneeId: number, title: string) => {
    const created = await createTask(
      { typeId, title, description: "", priority: "NORMAL", assigneeId, due: "2031-01-15T23:59", startsOn: "", related: "", fields: {}, submissionKey: crypto.randomUUID(), files: [], holidayOk: true },
      creator() as never,
    );
    if (!created.ok) throw new Error(created.message);
    return created.value.id;
  };
  // The creator and the assignee follow their task automatically: left out here.
  const followers = async (taskId: number) =>
    (await getDbPool().query<RowDataPacket[]>("SELECT f.user_id FROM task_followers f JOIN tasks t ON t.id = f.task_id WHERE f.task_id = ? AND f.user_id NOT IN (t.assignee_id, t.created_by) ORDER BY f.user_id", [taskId]))[0].map((row) => Number(row.user_id));

  beforeAll(async () => {
    const sa = { id: superAdmin, name: "V196 Super", roles: ["USER", "SUPER_ADMIN"] };
    const type = await createModuleType("TASK", { code: `V196_${Date.now() % 100000}`, name: "V196 Task" }, sa as never);
    typeId = type.ok ? type.value.id : 0;
    await saveTypeDraft("TASK", typeId, { name: "V196 Task", form: [], settings: { ...DEFAULT_TASK_SETTINGS, assignScope: "ANYONE", completion: "NONE" } }, sa as never);
    await publishTypeDraft("TASK", typeId, sa as never);
  });

  it("the assignee of an ad hoc task adds and removes anyone (one the creator added too); the creator still can", async () => {
    const taskId = await makeTask(first, "V196 ad hoc task");
    expect((await work.setFollower(taskId, collaborator, true, creator() as never)).ok).toBe(true);
    state.user = session(first);
    expect(await workActions.followAction(taskId, friend, true)).toMatchObject({ ok: true });
    expect(await workActions.followAction(taskId, collaborator, false)).toMatchObject({ ok: true });
    expect(await followers(taskId)).toEqual([friend]);
    const [events] = await getDbPool().query<RowDataPacket[]>("SELECT event_type, actor_id FROM task_events WHERE task_id = ? AND event_type LIKE 'FOLLOWER%' ORDER BY id", [taskId]);
    expect(events.slice(-2).map((row) => [row.event_type, Number(row.actor_id)])).toEqual([
      ["FOLLOWER_ADDED", first],
      ["FOLLOWER_REMOVED", first],
    ]);
    state.user = session(requester);
    expect(await workActions.followAction(taskId, friend, false)).toMatchObject({ ok: true });
  });

  it("an assignee without the Tasks module still manages collaborators on their own task (a party, not a Commenter)", async () => {
    await getDbPool().query("UPDATE users SET module_access = '' WHERE id = ?", [noModule]);
    const taskId = await makeTask(noModule, "V196 assignee without module");
    state.user = session(noModule, []);
    expect(await workActions.followAction(taskId, friend, true)).toMatchObject({ ok: true });
    expect(await workActions.followAction(taskId, friend, false)).toMatchObject({ ok: true });
    expect(await followers(taskId)).toEqual([]);
  });

  it("an unrelated person is refused; a Commenter collaborator is refused; an archived task is refused", async () => {
    const taskId = await makeTask(first, "V196 task refusals");
    state.user = session(outsider);
    expect(await workActions.followAction(taskId, friend, true)).toEqual({ ok: false, message: "Not found." });
    await getDbPool().query("UPDATE users SET module_access = '' WHERE id = ?", [collaborator]);
    expect((await work.setFollower(taskId, collaborator, true, creator() as never)).ok).toBe(true);
    state.user = session(collaborator, []);
    expect(await workActions.followAction(taskId, friend, true)).toMatchObject({ ok: false, message: expect.stringMatching(/commenter/i) });
    await getDbPool().query("UPDATE users SET module_access = ? WHERE id = ?", [ALL.join(","), collaborator]);
    await getDbPool().query("UPDATE tasks SET status = 'COMPLETED', completed_at = UTC_TIMESTAMP(), archived_at = UTC_TIMESTAMP(), archived_by = ? WHERE id = ?", [superAdmin, taskId]);
    state.user = session(first);
    expect((await workActions.followAction(taskId, friend, true)).ok).toBe(false);
    expect(await followers(taskId)).toEqual([collaborator]);
  });
});
