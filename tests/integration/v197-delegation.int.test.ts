import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import * as work from "@/server/work/service";
import * as more from "@/server/work/service-more";
import { findTask } from "@/lib/db/repositories/tasks.repository";
import { delegateTask } from "@/server/work/delegation";
import { rightsOn, workViewer } from "@/server/work/task-access";
import type { TaskActor } from "@/server/modules/tasks";
import type { ModuleCode } from "@/types/auth";
import { createUser, workingDayFrom } from "./helpers";

// v1.97.0 (D-491..D-500; governance D-432 §4.1): the owner's request of 30 Nov 2026
// "if a task is assigned to a person that assignee should be able to create
// subtask against that task and assign to others and the assignee can delegate
// the task to single or multiple people". Every check is called on the server
// directly (the service, and the server action with and without a session) as
// the assignee, the creator, an unrelated person, a follower, a commenter and IT.
const state = vi.hoisted(() => ({ user: null as null | { id: number; roles: readonly string[]; modules: readonly string[]; name: string } }));
vi.mock("@/server/authorization/guards", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/authorization/guards")>()),
  requireApiArea: async () => {
    if (!state.user) throw new Error("UNAUTHENTICATED");
    return { user: state.user, sessionId: "test" };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));
vi.mock("@/lib/http/request-context", () => ({ getActionContext: async () => ({ ipAddress: null }) }));
const { delegateAction } = await import("@/app/users/work/delegate-actions");

const ALL: ModuleCode[] = ["APPROVAL", "TASK", "PROJECT", "INFORMATION", "MEETING", "TICKET"];
const tag = Date.now().toString(36);
const q = async <T,>(sql: string, params: unknown[] = []) => (await getDbPool().query<(RowDataPacket & T)[]>(sql, params))[0];
const count = async (sql: string, params: unknown[]) => Number((await q<{ n: number }>(sql, params))[0]!.n);
const p: Record<"creator" | "assignee" | "a" | "b" | "c" | "d" | "unrelated" | "follower" | "commenter" | "it" | "inactive" | "glass", TaskActor> = {} as never;
let due = "";

async function task(title: string, by: TaskActor, assignee: TaskActor, parentId: number | null = null): Promise<number> {
  const made = await work.quickAddTask({ title: `${title} ${tag}`, projectId: null, sectionId: null, parentId, assigneeId: assignee.id, dueDay: due, mySectionId: null }, by);
  if (!made.ok) throw new Error(made.message);
  return made.value.id;
}
const delegate = (taskId: number, by: TaskActor, mode: "SUBTASKS" | "HANDOVER", people: (TaskActor | { id: number })[], key = randomUUID(), dueDay = "") => delegateTask({ taskId, mode, people: people.map((person) => ({ userId: person.id, dueDay })), note: "Please take this on", key }, by);
const subtasksOf = (taskId: number) =>
  q<{ id: number; assignee_id: number; created_by: number; delegated_by: number | null; delegation_kind: string | null; due_at: Date; title: string }>("SELECT id, assignee_id, created_by, delegated_by, delegation_kind, due_at, title FROM tasks WHERE parent_task_id = ? AND deleted_at IS NULL ORDER BY subtask_position, id", [taskId]);
const rights = async (taskId: number, who: TaskActor) => rightsOn((await findTask(taskId))!, await workViewer(who));

beforeAll(async () => {
  const actor = async (name: string, roles: string[] = ["USER"], modules: ModuleCode[] = ALL) => ({ id: await createUser({ name: `${name} ${tag}`, roles: roles as never }), name: `${name} ${tag}`, roles, modules }) as TaskActor;
  p.creator = await actor("V197 Creator");
  p.assignee = await actor("V197 Assignee");
  p.a = await actor("V197 A");
  p.b = await actor("V197 B");
  p.c = await actor("V197 C");
  p.d = await actor("V197 D");
  p.unrelated = await actor("V197 Unrelated");
  p.follower = await actor("V197 Follower");
  p.commenter = await actor("V197 Commenter", ["USER"], []);
  p.it = await actor("V197 IT", ["USER", "IT_ADMIN"]);
  p.inactive = await actor("V197 Inactive");
  p.glass = await actor("V197 Glass");
  await getDbPool().query("UPDATE users SET module_access = '' WHERE id = ?", [p.commenter.id]);
  await getDbPool().query("UPDATE users SET active = FALSE WHERE id = ?", [p.inactive.id]);
  await getDbPool().query("UPDATE users SET is_break_glass = TRUE WHERE id = ?", [p.glass.id]);
  due = await workingDayFrom(3, 2);
});
afterAll(async () => {
  await getDbPool().end();
});

describe("the assignee creates subtasks on their task (D-491)", () => {
  it("adds, assigns to others and reorders subtasks on an ad hoc task assigned to them; others can't", async () => {
    const id = await task("Ad hoc for the assignee", p.creator, p.assignee);
    const first = await work.quickAddTask({ title: `Part one ${tag}`, projectId: null, sectionId: null, parentId: id, assigneeId: p.a.id, dueDay: due, mySectionId: null }, p.assignee);
    expect(first.ok).toBe(true);
    const second = await work.quickAddTask({ title: `Part two ${tag}`, projectId: null, sectionId: null, parentId: id, assigneeId: p.b.id, dueDay: due, mySectionId: null }, p.assignee);
    expect(second.ok).toBe(true);
    const subs = await subtasksOf(id);
    expect(subs.map((row) => Number(row.assignee_id))).toEqual([p.a.id, p.b.id]);
    expect(subs.every((row) => Number(row.created_by) === p.assignee.id)).toBe(true);
    // The assignee manages the subtasks they made (rights.edit as their creator) and orders them.
    expect((await rights(Number(subs[0]!.id), p.assignee)).edit).toBe(true);
    expect((await work.moveSubtask(Number(subs[1]!.id), Number(subs[0]!.id), null, p.assignee)).ok).toBe(true);
    expect((await subtasksOf(id)).map((row) => Number(row.assignee_id))).toEqual([p.b.id, p.a.id]);
    // Nesting one of their own tasks under it.
    const own = await task("Own task to nest", p.assignee, p.assignee);
    expect((await work.setParent(own, id, p.assignee)).ok).toBe(true);
    // Not the unrelated person, a follower (who sees it) or an inactive assignee choice.
    expect((await work.quickAddTask({ title: "Nope", projectId: null, sectionId: null, parentId: id, assigneeId: null, dueDay: due, mySectionId: null }, p.unrelated)).ok).toBe(false);
    expect((await work.setFollower(id, p.follower.id, true, p.creator)).ok).toBe(true);
    const byFollower = await work.quickAddTask({ title: "Nope", projectId: null, sectionId: null, parentId: id, assigneeId: null, dueDay: due, mySectionId: null }, p.follower);
    expect(byFollower).toMatchObject({ ok: false, message: "You can't add subtasks to this task." });
    expect((await work.moveSubtask(Number(subs[0]!.id), null, null, p.follower)).ok).toBe(false);
    expect((await work.quickAddTask({ title: "Nope", projectId: null, sectionId: null, parentId: id, assigneeId: p.inactive.id, dueDay: due, mySectionId: null }, p.assignee)).ok).toBe(false);
    // The creator still adds subtasks (D-222 unchanged).
    expect((await work.quickAddTask({ title: `Creator part ${tag}`, projectId: null, sectionId: null, parentId: id, assigneeId: p.c.id, dueDay: due, mySectionId: null }, p.creator)).ok).toBe(true);
  });
});

describe("Delegate: one subtask each (D-492)", () => {
  it("makes one subtask per person with its own due date; the delegator keeps the task; events, audit, messages", async () => {
    const id = await task("Prepare the quarterly report", p.creator, p.assignee);
    const later = await workingDayFrom(6, 1);
    const key = randomUUID();
    const result = await delegateTask({ taskId: id, mode: "SUBTASKS", people: [{ userId: p.a.id, dueDay: "" }, { userId: p.b.id, dueDay: later }, { userId: p.c.id, dueDay: "" }], note: "Split by region", key }, p.assignee);
    expect(result).toMatchObject({ ok: true, value: { mode: "SUBTASKS" } });
    const subs = await subtasksOf(id);
    expect(subs.map((row) => Number(row.assignee_id))).toEqual([p.a.id, p.b.id, p.c.id]);
    for (const row of subs) {
      expect(Number(row.created_by)).toBe(p.assignee.id);
      expect(Number(row.delegated_by)).toBe(p.assignee.id);
      expect(row.delegation_kind).toBe("SUBTASK");
      expect(row.title).toBe(`Prepare the quarterly report ${tag}`);
    }
    const parent = (await findTask(id))!;
    expect(parent.assigneeId).toBe(p.assignee.id);
    expect(parent.createdBy).toBe(p.creator.id);
    expect((await findTask(Number(subs[1]!.id)))!.dueAt!.getTime()).not.toBe(parent.dueAt!.getTime());
    expect((await findTask(Number(subs[0]!.id)))!.dueAt!.getTime()).toBe(parent.dueAt!.getTime());
    expect((await findTask(Number(subs[0]!.id)))!.delegatedByName).toBe(p.assignee.name);
    expect(await count("SELECT COUNT(*) AS n FROM task_events WHERE task_id = ? AND event_type = 'DELEGATED'", [id])).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'TASK_DELEGATED' AND entity_id = ?", [String(id)])).toBe(1);
    for (const [index, person] of [p.a, p.b, p.c].entries())
      expect(await count("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND event_type = 'WORK_TASK_ASSIGNED' AND deep_link LIKE ?", [person.id, `%/users/tasks/${subs[index]!.id}`])).toBe(1);
    // The creator is told; the delegatee sees and works on their subtask; the parent's creator sees all.
    expect(await count("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND event_type = 'WORK_TASK_UPDATED' AND deep_link LIKE ?", [p.creator.id, `%/users/tasks/${id}`])).toBeGreaterThanOrEqual(1);
    expect((await rights(Number(subs[0]!.id), p.a)).progress).toBe(true);
    expect((await rights(Number(subs[0]!.id), p.creator)).view).toBe(true);

    // The same key again (double click, retry): nothing new.
    const again = await delegateTask({ taskId: id, mode: "SUBTASKS", people: [{ userId: p.a.id, dueDay: "" }, { userId: p.b.id, dueDay: later }, { userId: p.c.id, dueDay: "" }], note: "", key }, p.assignee);
    expect(again).toMatchObject({ ok: true, value: { repeated: true } });
    expect(await subtasksOf(id)).toHaveLength(3);
    // Two clicks at once with one key: one subtask.
    const twin = randomUUID();
    const both = await Promise.all([delegate(id, p.assignee, "SUBTASKS", [p.d], twin), delegate(id, p.assignee, "SUBTASKS", [p.d], twin)]);
    expect(both.every((item) => item.ok)).toBe(true);
    expect((await subtasksOf(id)).filter((row) => Number(row.assignee_id) === p.d.id)).toHaveLength(1);
    // A new delegation to someone who already has an open delegated subtask is refused.
    expect(await delegate(id, p.assignee, "SUBTASKS", [p.a])).toMatchObject({ ok: false, message: expect.stringMatching(/already has an open delegated subtask/) });
    // The parent shows its subtasks' progress as before; completing a subtask counts.
    expect((await work.toggleComplete(Number(subs[0]!.id), p.a)).ok).toBe(true);
    expect(await count("SELECT COUNT(*) AS n FROM tasks WHERE parent_task_id = ? AND status = 'COMPLETED'", [id])).toBe(1);
  });

  it("refuses inactive, break-glass, yourself and unknown people, naming each", async () => {
    const id = await task("Refusals", p.creator, p.assignee);
    const result = await delegate(id, p.assignee, "SUBTASKS", [p.inactive, p.glass, p.assignee, { id: 999999999 }, p.a]);
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.message).toMatch(/inactive/);
    expect(result.ok ? "" : result.message).toMatch(/break-glass/);
    expect(result.ok ? "" : result.message).toMatch(/that's you/);
    expect(result.ok ? "" : result.message).toMatch(/not found/);
    expect(await subtasksOf(id)).toHaveLength(0); // all or nothing
    expect((await delegateTask({ taskId: id, mode: "SUBTASKS", people: Array.from({ length: 21 }, (_, index) => ({ userId: index + 1, dueDay: "" })), note: "", key: randomUUID() }, p.assignee)).ok).toBe(false);
  });

  it("who may delegate: assignee, creator and IT yes; unrelated, follower, commenter no (direct calls)", async () => {
    const id = await task("Who may", p.creator, p.assignee);
    await work.setFollower(id, p.follower.id, true, p.creator);
    await work.setFollower(id, p.commenter.id, true, p.creator);
    expect(await delegate(id, p.unrelated, "SUBTASKS", [p.a])).toMatchObject({ ok: false, message: "Not found." });
    expect(await delegate(id, p.follower, "SUBTASKS", [p.a])).toMatchObject({ ok: false, message: expect.stringMatching(/Only the task's assignee/) });
    expect(await delegate(id, p.commenter, "SUBTASKS", [p.a])).toMatchObject({ ok: false, message: expect.stringMatching(/commenter/) });
    expect(await delegate(id, p.follower, "HANDOVER", [p.a])).toMatchObject({ ok: false });
    expect((await delegate(id, p.creator, "SUBTASKS", [p.a])).ok).toBe(true);
    expect((await delegate(id, p.it, "SUBTASKS", [p.b])).ok).toBe(true);
    expect((await subtasksOf(id)).map((row) => Number(row.created_by))).toEqual([p.creator.id, p.it.id]);
    expect(await subtasksOf(id).then((rows) => rows.map((row) => Number(row.delegated_by)))).toEqual([p.creator.id, p.it.id]);
  });

  it("through the server action: refused without a session; works for the assignee's session", async () => {
    const id = await task("Server action", p.creator, p.assignee);
    state.user = null;
    expect(await delegateAction({ taskId: id, mode: "SUBTASKS", people: [{ userId: p.a.id, dueDay: "" }], key: randomUUID() })).toMatchObject({ ok: false, message: "Not found." });
    state.user = { id: p.unrelated.id, roles: ["USER"], modules: ALL, name: p.unrelated.name };
    expect(await delegateAction({ taskId: id, mode: "SUBTASKS", people: [{ userId: p.a.id, dueDay: "" }], key: randomUUID() })).toMatchObject({ ok: false });
    state.user = { id: p.assignee.id, roles: ["USER"], modules: ALL, name: p.assignee.name };
    expect(await delegateAction({ taskId: id, mode: "SUBTASKS", people: [{ userId: p.a.id, dueDay: "" }, { userId: p.b.id, dueDay: "" }], note: "From the action", key: randomUUID() })).toMatchObject({ ok: true });
    expect(await subtasksOf(id)).toHaveLength(2);
    state.user = null;
  });

  it("respects the 5-level depth limit with a clear message", async () => {
    let current = await task("Level 0", p.assignee, p.assignee);
    for (let level = 1; level <= 5; level += 1) current = await task(`Level ${level}`, p.assignee, p.assignee, current);
    expect((await findTask(current))!.depth).toBe(5);
    expect(await delegate(current, p.assignee, "SUBTASKS", [p.a])).toMatchObject({ ok: false, message: expect.stringMatching(/at most 5 levels deep/) });
    expect((await delegate(current, p.assignee, "HANDOVER", [p.a])).ok).toBe(true);
  });
});

describe("Delegate: hand over to one person (D-493)", () => {
  it("changes the assignee; the previous assignee stays as a collaborator; the creator keeps its rights", async () => {
    const id = await task("Visit the supplier", p.creator, p.assignee);
    const key = randomUUID();
    expect(await delegate(id, p.assignee, "HANDOVER", [p.a, p.b])).toMatchObject({ ok: false, message: expect.stringMatching(/one person/) });
    const result = await delegate(id, p.assignee, "HANDOVER", [p.a], key);
    expect(result).toMatchObject({ ok: true, value: { mode: "HANDOVER" } });
    const now = (await findTask(id))!;
    expect(now.assigneeId).toBe(p.a.id);
    expect(now.assignedBy).toBe(p.creator.id); // kept: the delegator is a collaborator only
    expect(now.delegatedBy).toBe(p.assignee.id);
    expect(now.delegationKind).toBe("HANDOVER");
    expect(now.delegatedByName).toBe(p.assignee.name);
    expect(await count("SELECT COUNT(*) AS n FROM task_followers WHERE task_id = ? AND user_id = ?", [id, p.assignee.id])).toBe(1);
    const before = await rights(id, p.assignee);
    expect(before.view && before.comment).toBe(true);
    expect(before.edit).toBe(false);
    expect((await rights(id, p.creator)).edit).toBe(true);
    expect((await rights(id, p.a)).progress).toBe(true);
    const [event] = await q<{ payload_json: unknown; body: string }>("SELECT payload_json, body FROM task_events WHERE task_id = ? AND event_type = 'REASSIGN' ORDER BY id DESC LIMIT 1", [id]);
    const payload = (typeof event!.payload_json === "string" ? JSON.parse(event!.payload_json) : event!.payload_json) as Record<string, unknown>;
    expect(payload).toMatchObject({ from: p.assignee.id, to: p.a.id, delegated: true });
    expect(event!.body).toContain(`Delegated by ${p.assignee.name} to`);
    expect(await count("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND event_type = 'WORK_TASK_ASSIGNED' AND deep_link LIKE ?", [p.a.id, `%/users/tasks/${id}`])).toBe(1);
    // A repeat of the same hand-over is answered, not applied twice; the old assignee can't hand it over again.
    expect(await delegate(id, p.assignee, "HANDOVER", [p.a], key)).toMatchObject({ ok: true, value: { repeated: true } });
    expect((await delegate(id, p.assignee, "HANDOVER", [p.b])).ok).toBe(false);
    // The new assignee can delegate onward, as subtasks too.
    expect((await delegate(id, p.a, "SUBTASKS", [p.b])).ok).toBe(true);
  });

  it("the creator or IT hand over as a reassignment; an unrelated person can't", async () => {
    const id = await task("Creator hands over", p.creator, p.assignee);
    expect((await delegate(id, p.unrelated, "HANDOVER", [p.b])).ok).toBe(false);
    expect((await delegate(id, p.creator, "HANDOVER", [p.b])).ok).toBe(true);
    const now = (await findTask(id))!;
    expect(now.assigneeId).toBe(p.b.id);
    expect(now.assignedBy).toBe(p.creator.id);
    expect(await count("SELECT COUNT(*) AS n FROM task_followers WHERE task_id = ? AND user_id = ?", [id, p.assignee.id])).toBe(1);
    expect((await delegate(id, p.it, "HANDOVER", [p.c])).ok).toBe(true);
    expect((await findTask(id))!.assigneeId).toBe(p.c.id);
    expect(await delegate(id, p.it, "HANDOVER", [p.c])).toMatchObject({ ok: false, message: expect.stringMatching(/already assigned/) });
  });

  it("refuses a closed task", async () => {
    const id = await task("Closed", p.assignee, p.assignee);
    expect((await work.toggleComplete(id, p.assignee)).ok).toBe(true);
    expect(await delegate(id, p.assignee, "HANDOVER", [p.a])).toMatchObject({ ok: false, message: expect.stringMatching(/Reopen/) });
    expect(await delegate(id, p.assignee, "SUBTASKS", [p.a])).toMatchObject({ ok: false, message: expect.stringMatching(/Reopen/) });
  });
});

describe("repeating tasks: a delegation is for this occurrence only (D-497)", () => {
  it("delegated subtasks are not copied to the next occurrence; a handed-over task comes back to its delegator", async () => {
    const id = await task("Daily stock count", p.creator, p.assignee);
    expect((await more.setRecurrence(id, { kind: "DAILY", every: 1 }, p.creator)).ok).toBe(true);
    const own = await work.quickAddTask({ title: `Own checklist ${tag}`, projectId: null, sectionId: null, parentId: id, assigneeId: null, dueDay: due, mySectionId: null }, p.assignee);
    expect(own.ok).toBe(true);
    expect((await delegate(id, p.assignee, "SUBTASKS", [p.a, p.b])).ok).toBe(true);
    expect((await delegate(id, p.assignee, "HANDOVER", [p.c])).ok).toBe(true);
    expect((await findTask(id))!.assigneeId).toBe(p.c.id);
    expect((await work.toggleComplete(id, p.c)).ok).toBe(true);
    const [next] = await q<{ id: number }>("SELECT id FROM tasks WHERE series_id = ? AND id <> ? AND deleted_at IS NULL", [id, id]);
    expect(next).toBeDefined();
    const nextTask = (await findTask(Number(next!.id)))!;
    expect(nextTask.assigneeId).toBe(p.assignee.id);
    expect(nextTask.delegationKind).toBeNull();
    const copied = await subtasksOf(nextTask.id);
    expect(copied).toHaveLength(1); // the assignee's own subtask, not the two delegated ones
    expect(copied[0]!.delegation_kind).toBeNull();
  });
});
