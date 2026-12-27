import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import * as work from "@/server/work/service";
import { findTask } from "@/lib/db/repositories/tasks.repository";
import { actOnTask } from "@/server/modules/tasks";
import { indiaDate } from "@/server/workflows/calendar";
import { createUser } from "./helpers";

// v1.119.5 (D-703, owner 23 Dec 2026, Q-043 → "make it optional"): through the
// real cancel service on MySQL. A blank reason cancels the task, the history
// event records who and when with no reason, and the notification text never
// prints "Reason:" or "null". A reason given is still kept. Block keeps its rule.
const tag = Date.now().toString(36);
const who = (id: number, name: string) => ({ id, name, roles: ["USER"] });
let owner: number;
let doer: number;
const today = indiaDate(new Date());

async function sql<T = RowDataPacket>(query: string, params: unknown[] = []): Promise<T[]> {
  const [rows] = await getDbPool().query<RowDataPacket[]>(query, params);
  return rows as T[];
}
async function newTask(title: string): Promise<number> {
  const added = await work.quickAddTask({ title: `${title} ${tag}`, projectId: null, sectionId: null, parentId: null, assigneeId: doer, dueDay: today, mySectionId: null, holidayOk: true }, who(owner, "Cancel Owner")); // holidayOk: the run may fall on a Sunday (KF-103)
  expect(added.ok).toBe(true);
  return added.ok ? added.value.id : 0;
}
const cancelEvents = (id: number) => sql<{ actor_id: number; body: string | null; from_status: string; to_status: string; created_at: Date }>("SELECT * FROM task_events WHERE task_id = ? AND event_type = 'CANCEL' ORDER BY id", [id]);
const cancelMessages = async (id: number) =>
  (await sql<{ payload_json: unknown }>("SELECT payload_json FROM notification_outbox WHERE JSON_UNQUOTE(JSON_EXTRACT(payload_json, '$.eventType')) = 'WORK_TASK_CANCELLED' AND JSON_EXTRACT(payload_json, '$.entity.id') = ? ORDER BY id", [id])).map((row) =>
    typeof row.payload_json === "string" ? JSON.parse(row.payload_json) : row.payload_json,
  ) as { userId: number; title: string; message: string; email: { subject: string; text: string } }[];

beforeAll(async () => {
  owner = await createUser({ name: `Cancel Owner ${tag}` });
  doer = await createUser({ name: `Cancel Doer ${tag}` });
});

afterAll(async () => {
  await getDbPool().end();
});

describe("v1.119.5: cancelling a task without a reason", () => {
  it("a blank reason cancels the task; the history records who and when, with no reason", async () => {
    const id = await newTask("Blank cancel");
    const before = await findTask(id);
    const result = await actOnTask({ taskId: id, action: "CANCEL", rowVersion: before!.rowVersion, reason: "", assigneeId: null, files: [] }, who(owner, "Cancel Owner"));
    expect(result).toMatchObject({ ok: true });
    const task = await findTask(id);
    expect(task!.status).toBe("CANCELLED");
    const [row] = await sql<{ cancelled_by: number; cancelled_at: Date | null }>("SELECT cancelled_by, cancelled_at FROM tasks WHERE id = ?", [id]);
    expect(Number(row!.cancelled_by)).toBe(owner);
    expect(row!.cancelled_at).not.toBeNull();
    const events = await cancelEvents(id);
    expect(events).toHaveLength(1);
    expect(Number(events[0]!.actor_id)).toBe(owner);
    expect(events[0]!.body).toBeNull();
    expect(events[0]!.created_at).not.toBeNull();
    // The assignee is told; nothing says "Reason:" or "null".
    const messages = await cancelMessages(id);
    expect(messages.map((message) => message.userId)).toEqual([doer]);
    for (const message of messages) {
      const all = [message.title, message.message, message.email.subject, message.email.text].join("\n");
      expect(all).toContain("Cancel Owner cancelled");
      expect(all).not.toMatch(/reason/i);
      expect(all).not.toMatch(/\bnull\b|\bundefined\b/);
    }
  });

  it("a short reason and the Remarks-only path (blank reason) are accepted; a reason given is kept", async () => {
    const short = await newTask("Short cancel");
    expect(await actOnTask({ taskId: short, action: "CANCEL", rowVersion: null, reason: "ok", assigneeId: null, files: [] }, who(owner, "Cancel Owner"))).toMatchObject({ ok: true });
    expect((await cancelEvents(short))[0]!.body).toBe("ok");

    const long = await newTask("Long cancel");
    const text = `Raised twice by mistake. ${"x".repeat(1900)}`;
    expect(await actOnTask({ taskId: long, action: "CANCEL", rowVersion: null, reason: text, assigneeId: null, files: [] }, who(owner, "Cancel Owner"))).toMatchObject({ ok: true });
    expect((await cancelEvents(long))[0]!.body).toBe(text);
    // Over the limit is still refused, and nothing changes.
    const over = await newTask("Over limit cancel");
    const refused = await actOnTask({ taskId: over, action: "CANCEL", rowVersion: null, reason: "y".repeat(2001), assigneeId: null, files: [] }, who(owner, "Cancel Owner"));
    expect(refused.ok).toBe(false);
    expect((await findTask(over))!.status).toBe("OPEN");
  });

  it("other actions keep their rules: Block still needs a reason", async () => {
    const id = await newTask("Block still needs");
    const refused = await actOnTask({ taskId: id, action: "BLOCK", rowVersion: null, reason: "", assigneeId: null, files: [] }, who(doer, "Cancel Doer"));
    expect(refused).toMatchObject({ ok: false, fieldErrors: { reason: expect.stringMatching(/3 characters or more/) } });
    expect((await findTask(id))!.status).toBe("OPEN");
    expect(await actOnTask({ taskId: id, action: "BLOCK", rowVersion: null, reason: "Waiting for the vendor", assigneeId: null, files: [] }, who(doer, "Cancel Doer"))).toMatchObject({ ok: true });
    expect((await findTask(id))!.status).toBe("BLOCKED");
  });
});
