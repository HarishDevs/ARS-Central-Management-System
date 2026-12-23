import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import * as work from "@/server/work/service";
import * as more from "@/server/work/service-more";
import { findTask } from "@/lib/db/repositories/tasks.repository";
import { actOnTask } from "@/server/modules/tasks";
import { departmentOf, holidayContext } from "@/server/work/holiday-store";
import { nearestWorkingDay } from "@/server/work/holidays";
import { shiftDays } from "@/server/work/more-rules";
import { indiaDate } from "@/server/workflows/calendar";
import { createUser } from "./helpers";

// v1.119.4 (D-702, owner 22 Dec 2026): "a task is due Dec 10 but I changed the
// due date to Dec 13 and closed it on 13 Dec; it is creating the next task for
// Dec 11, not Dec 14". Through the real services on MySQL: a person's due-date
// change wins over the series' remembered planned day, an edit saved before
// v1.119.4 is read from the task's history, the series' own holiday move still
// doesn't drift, and the next task is never made for a day that has come.
const tag = Date.now().toString(36);
const who = (id: number) => ({ id, name: `P${id}`, roles: ["USER"] });
let owner: number;
const today = indiaDate(new Date());

async function sql<T = RowDataPacket>(query: string, params: unknown[] = []): Promise<T[]> {
  const [rows] = await getDbPool().query<RowDataPacket[]>(query, params);
  return rows as T[];
}
const dueDayOf = async (id: number) => indiaDate((await findTask(id))!.dueAt!);
const ruleOf = async (id: number) => {
  const [row] = await sql<{ recurrence_json: unknown }>("SELECT recurrence_json FROM tasks WHERE id = ?", [id]);
  const raw = row?.recurrence_json;
  return (typeof raw === "string" ? JSON.parse(raw) : raw) as Record<string, unknown> | null;
};
const nextOf = async (id: number) => sql<{ id: number }>("SELECT id FROM tasks WHERE series_id = ? AND id <> ? AND deleted_at IS NULL ORDER BY id", [id, id]);
// What the series does with a day: the owner's holidays move it to the next working day.
async function working(day: string): Promise<string> {
  const { settings, calendar } = await holidayContext(undefined, await departmentOf(owner));
  return settings.mode === "OFF" ? day : nearestWorkingDay(day, calendar, settings, "NEXT");
}
// A daily task made by the series: due `due` (11:59 pm India), the rule remembering `planned`.
async function seriesTask(title: string, due: string, planned: string): Promise<number> {
  // holidayOk: the day may be a weekly off or holiday (D-217); this test is about the series (KF-88).
  const added = await work.quickAddTask({ title: `${title} ${tag}`, projectId: null, sectionId: null, parentId: null, assigneeId: null, dueDay: today, mySectionId: null, holidayOk: true }, who(owner));
  expect(added.ok).toBe(true);
  const id = added.ok ? added.value.id : 0;
  expect((await more.setRecurrence(id, { kind: "DAILY", every: 1 }, who(owner))).ok).toBe(true);
  await sql("UPDATE tasks SET due_at = ?, recurrence_json = JSON_SET(recurrence_json, '$.planned', ?) WHERE id = ?", [work.dueFromDay(due), planned, id]);
  return id;
}

beforeAll(async () => {
  owner = await createUser({ name: `Recurrence owner ${tag}` });
});

afterAll(async () => {
  await getDbPool().end();
});

describe("v1.119.4: repeating tasks after a due-date change or a late completion", () => {
  it("owner's example: due 3 days ago, the person moves it to today and closes it: the next one is tomorrow", async () => {
    const id = await seriesTask("Daily report", shiftDays(today, -3), shiftDays(today, -3));
    // KF-88 (v1.119.5): 3 days ago can be a weekly off (Sunday 20 Dec 2026), which the holiday check refused without
    // holidayOk, so no subtask was made and the test failed only on some days. Keep the date and check it was added.
    const sub0 = await work.quickAddTask({ title: "Sub step", projectId: null, sectionId: null, parentId: id, assigneeId: null, dueDay: shiftDays(today, -3), mySectionId: null, holidayOk: true }, who(owner));
    expect(sub0.ok).toBe(true);
    expect((await work.setTaskFields(id, { dueDay: today, holidayOk: true }, who(owner))).ok).toBe(true);
    expect(await ruleOf(id)).not.toHaveProperty("planned"); // the person's date wins
    expect(await ruleOf(id)).toMatchObject({ kind: "DAILY", every: 1 });

    expect((await work.toggleComplete(id, who(owner))).ok).toBe(true);
    const series = await nextOf(id);
    expect(series).toHaveLength(1);
    const next = Number(series[0]!.id);
    const expected = await working(shiftDays(today, 1));
    expect(await dueDayOf(next)).toBe(expected);
    expect(expected > today).toBe(true);
    expect(await ruleOf(next)).toMatchObject({ kind: "DAILY", planned: shiftDays(today, 1) });
    // The subtask moved with it (3 days before the parent's due day before, same gap now).
    const [sub] = await sql<{ id: number }>("SELECT id FROM tasks WHERE parent_task_id = ? AND deleted_at IS NULL", [next]);
    expect(await dueDayOf(Number(sub!.id))).toBe(shiftDays(expected, -3));

    // Undo (reopen) takes the untouched next task back and gives the rule back; completing again makes it once.
    expect((await work.toggleComplete(id, who(owner))).ok).toBe(true);
    expect(await nextOf(id)).toHaveLength(0);
    expect(await ruleOf(id)).toMatchObject({ kind: "DAILY" });
    expect(await ruleOf(id)).not.toHaveProperty("planned");
    expect((await work.toggleComplete(id, who(owner))).ok).toBe(true);
    const again = await nextOf(id);
    expect(again).toHaveLength(1);
    expect(await dueDayOf(Number(again[0]!.id))).toBe(expected);
  });

  it("the task page's Edit also makes the series go on from the new date", async () => {
    const id = await seriesTask("Edited on the page", shiftDays(today, -2), shiftDays(today, -2));
    const task = (await findTask(id))!;
    const edited = await actOnTask({ taskId: id, action: "EDIT", rowVersion: task.rowVersion, reason: "", assigneeId: null, edit: { title: task.title, description: "", priority: task.priority, due: `${shiftDays(today, 4)}T18:00`, fields: {}, holidayOk: true }, files: [] }, { ...who(owner), sessionId: null } as never);
    expect(edited.ok).toBe(true);
    expect(await ruleOf(id)).not.toHaveProperty("planned");
    expect((await work.toggleComplete(id, who(owner))).ok).toBe(true);
    const [next] = await nextOf(id);
    expect(await dueDayOf(Number(next!.id))).toBe(await working(shiftDays(today, 5)));
  });

  it("completed late without any change: the next one is after today, never in the past", async () => {
    const id = await seriesTask("Late daily", shiftDays(today, -3), shiftDays(today, -3));
    expect((await work.toggleComplete(id, who(owner))).ok).toBe(true);
    const [next] = await nextOf(id);
    expect(await dueDayOf(Number(next!.id))).toBe(await working(shiftDays(today, 1)));
  });

  it("an edit saved before v1.119.4 (the rule still has the old planned day) is read from the task's history", async () => {
    // Planned 3 days ago, moved by a person to 5 days ahead (old release: planned kept), closed today.
    const id = await seriesTask("Edited earlier", shiftDays(today, 5), shiftDays(today, -3));
    await sql("INSERT INTO task_events (task_id, actor_id, event_type, body, payload_json) VALUES (?, ?, 'EDIT', ?, JSON_OBJECT('dueChanged', TRUE, 'changed', JSON_ARRAY('due')))", [id, owner, `Due date changed from ${shiftDays(today, -3)} to ${shiftDays(today, 5)}`]);
    expect((await work.toggleComplete(id, who(owner))).ok).toBe(true);
    const [next] = await nextOf(id);
    expect(await dueDayOf(Number(next!.id))).toBe(await working(shiftDays(today, 6))); // from the new date, not tomorrow
  });

  it("the series' own holiday move still keeps to the planned days (no drift)", async () => {
    // Planned 2 days ahead, moved a day on for a holiday ("Due date moved from …", not a person's change).
    const id = await seriesTask("Holiday moved", shiftDays(today, 3), shiftDays(today, 2));
    await sql("INSERT INTO task_events (task_id, actor_id, event_type, body, payload_json) VALUES (?, ?, 'EDIT', ?, JSON_OBJECT('dueChanged', TRUE))", [id, owner, `Due date moved from ${shiftDays(today, 2)} (Holiday) to ${shiftDays(today, 3)}`]);
    expect((await work.toggleComplete(id, who(owner))).ok).toBe(true);
    const [next] = await nextOf(id);
    expect(await dueDayOf(Number(next!.id))).toBe(await working(shiftDays(today, 3))); // planned + 1, not due + 1
  });
});
