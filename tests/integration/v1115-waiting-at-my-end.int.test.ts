import { beforeAll, describe, expect, it, vi } from "vitest";
import { getDbPool } from "@/lib/db/client";
import { createWorkflow, decideTask, holdTask, publishVersion, resubmitRequest, submitRequest, type Actor } from "@/server/approvals/service";
import type { FormField } from "@/server/forms/fields";
import { createDepartment, createUser, pendingTaskKey } from "./helpers";

// v1.115.0 (D-675..D-682; governance D-432 §4.1): "Waiting at my end" on real
// MySQL. Pending = Waiting for me's in-progress rows (own and covered);
// Hold = held at my step by me / the one I cover / my delegate; Changes
// requested = sent back by me, not resubmitted. Pending + Hold = the Waiting
// for me count; another approver's items never count; every number equals the
// list it links to (Waiting for me / Sent back for changes, read by the pages'
// own filters).
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

const { deskItems } = await import("@/server/approvals/pending-overview");
const { buildDeskMatrix, deskCounts, deskListHref, DESK_KINDS } = await import("@/server/approvals/desk");
const { countPendingTasksFor, listSentBackFor } = await import("@/lib/db/repositories/approvals.repository");
const { parseQueueFilter } = await import("@/server/approvals/queue-filters");
const { applySentBack, parseSentBackFilter } = await import("@/server/lists/sent-back");

const db = () => getDbPool();
const tag = Date.now().toString(36).toUpperCase();
const p = {} as Record<"admin" | "me" | "other" | "cover" | "r1" | "r2" | "r3", Actor>;
const dept = {} as Record<"X" | "Y", number>;
const wf = {} as Record<"mine" | "theirs", number>;
const ids: Record<string, number> = {};
const PRIORITY: FormField = { key: "priority", label: "Priority", type: "CHOICE", required: false, options: ["Critical", "Most Important", "Important", "Normal"] };

async function workflow(name: string, approverId: number): Promise<number> {
  const created = await createWorkflow(
    {
      code: `WE_${tag}_${name}`.toUpperCase(),
      name: `V1115 ${name} ${tag}`,
      kind: "PREDEFINED",
      requestPrefix: "WE",
      form: [PRIORITY, { key: "note", label: "Note", type: "TEXT", required: false }],
      definition: {
        nodes: [
          { id: "start", kind: "START", label: "Start" },
          { id: "ok", kind: "APPROVAL", label: "Check", approvers: [{ type: "USER", userId: approverId }], completion: { type: "ALL" } },
          { id: "end", kind: "END", label: "End" },
        ],
        edges: [
          { id: "e1", from: "start", to: "ok" },
          { id: "e2", from: "ok", to: "end" },
        ],
      },
    },
    p.admin,
  );
  if (!created.ok) throw new Error(created.message);
  await publishVersion(created.value.versionId, p.admin);
  return created.value.workflowId;
}
async function raise(workflowId: number, who: Actor, title: string, priority?: string): Promise<number> {
  const result = await submitRequest({ workflowId, title, fields: priority ? { priority } : {}, allowDuplicate: true }, who);
  if (!result.ok) throw new Error(result.message);
  return result.value.requestId;
}
const ok = (result: { ok: boolean; message?: string }) => {
  if (!result.ok) throw new Error(result.message);
};
const viewer = (who: Actor) => ({ id: who.id, roles: who.roles });

beforeAll(async () => {
  const actor = async (name: string, extra: Parameters<typeof createUser>[0] = {}, roles: Actor["roles"] = ["USER"]) => ({ id: await createUser({ name, roles: [...roles] as never, ...extra }), roles });
  p.admin = await actor("WE Admin", {}, ["USER", "IT_ADMIN"]);
  p.me = await actor("WE Me");
  p.other = await actor("WE Other approver");
  p.cover = await actor("WE Cover");
  dept.X = await createDepartment(null);
  dept.Y = await createDepartment(null);
  p.r1 = await actor("WE Raiser X", { departmentId: dept.X });
  p.r2 = await actor("WE Raiser Y", { departmentId: dept.Y });
  p.r3 = await actor("WE Raiser none");
  wf.mine = await workflow("mine", p.me.id);
  wf.theirs = await workflow("theirs", p.other.id);
  // "cover" is my delegate today.
  await db().query(
    `INSERT INTO delegations (user_id, delegate_id, starts_on, ends_on, created_by)
     VALUES (?, ?, DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 330 MINUTE)), DATE_ADD(DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 330 MINUTE)), INTERVAL 3 DAY), ?)`,
    [p.me.id, p.cover.id, p.me.id],
  );

  ids.p1 = await raise(wf.mine, p.r1, "WE pending critical X", "Critical");
  ids.p2 = await raise(wf.mine, p.r2, "WE pending normal Y", "Normal");
  ids.h1 = await raise(wf.mine, p.r1, "WE held by me", "Important");
  ok(await holdTask({ requestId: ids.h1, taskKey: await pendingTaskKey(ids.h1, p.me.id), reason: "Quote" }, p.me));
  // My delegate puts my step on hold: still at my end.
  ids.hCover = await raise(wf.mine, p.r3, "WE held by my cover");
  ok(await holdTask({ requestId: ids.hCover, taskKey: await pendingTaskKey(ids.hCover, p.me.id), reason: "Covering" }, p.cover));
  ids.c1 = await raise(wf.mine, p.r2, "WE sent back", "Critical");
  ok(await decideTask({ requestId: ids.c1, taskKey: await pendingTaskKey(ids.c1, p.me.id), decision: "REQUEST_CHANGES", comment: "Add the quote" }, p.me));
  // Sent back, then resubmitted: no longer Changes requested; pending with me again.
  ids.c2 = await raise(wf.mine, p.r1, "WE sent back then resubmitted", "Normal");
  ok(await decideTask({ requestId: ids.c2, taskKey: await pendingTaskKey(ids.c2, p.me.id), decision: "REQUEST_CHANGES", comment: "Fix it" }, p.me));
  ok(await resubmitRequest({ requestId: ids.c2 }, p.r1));
  // Another approver's items.
  ids.o1 = await raise(wf.theirs, p.r1, "WE theirs pending", "Critical");
  ids.oH = await raise(wf.theirs, p.r2, "WE theirs held", "Critical");
  ok(await holdTask({ requestId: ids.oH, taskKey: await pendingTaskKey(ids.oH, p.other.id), reason: "Theirs" }, p.other));
  ids.oC = await raise(wf.theirs, p.r2, "WE theirs sent back", "Normal");
  ok(await decideTask({ requestId: ids.oC, taskKey: await pendingTaskKey(ids.oC, p.other.id), decision: "REQUEST_CHANGES", comment: "Theirs" }, p.other));
});

const byKind = async (who: Actor) => {
  const { items } = await deskItems(viewer(who));
  const out: Record<string, number[]> = { pending: [], hold: [], changes: [] };
  for (const item of items) out[item.kind]!.push(item.requestId);
  for (const kind of Object.keys(out)) out[kind]!.sort((a, b) => a - b);
  return { items, out };
};
const sorted = (...values: number[]) => [...values].sort((a, b) => a - b);

describe("the three kinds", () => {
  it("me: pending (incl. the resubmitted one), my and my delegate's holds, my sent back; never another approver's", async () => {
    const { out } = await byKind(p.me);
    expect(out.pending).toEqual(sorted(ids.p1!, ids.p2!, ids.c2!));
    expect(out.hold).toEqual(sorted(ids.h1!, ids.hCover!));
    expect(out.changes).toEqual([ids.c1]);
    for (const other of [ids.o1, ids.oH, ids.oC]) expect([...out.pending!, ...out.hold!, ...out.changes!]).not.toContain(other);
  });
  it("delegate cover: my delegate sees my pending and the holds at my step; not my send-backs", async () => {
    const { out } = await byKind(p.cover);
    expect(out.pending).toEqual(sorted(ids.p1!, ids.p2!, ids.c2!));
    expect(out.hold).toEqual(sorted(ids.h1!, ids.hCover!));
    expect(out.changes).toEqual([]);
  });
  it("the other approver: only theirs", async () => {
    const { out } = await byKind(p.other);
    expect(out).toEqual({ pending: [ids.o1], hold: [ids.oH], changes: [ids.oC] });
  });
  it("a requester with nothing to approve has nothing at their end", async () => {
    const { items } = await deskItems(viewer(p.r1));
    expect(items).toEqual([]);
  });
});

describe("matrix and lists agree", () => {
  it("Pending + Hold totals equal the Waiting for me count; rows are departments, columns priorities", async () => {
    for (const who of [p.me, p.cover, p.other]) {
      const { items } = await deskItems(viewer(who));
      const counts = deskCounts(items);
      expect(buildDeskMatrix(items, "pending").total + buildDeskMatrix(items, "hold").total).toBe(await countPendingTasksFor(who.id));
      expect(counts.all).toBe(counts.pending + counts.hold + counts.changes);
    }
    const { items } = await deskItems(viewer(p.me));
    const pending = buildDeskMatrix(items, "pending");
    expect(pending.rows.map((row) => row.key)).toEqual(expect.arrayContaining([String(dept.X), String(dept.Y)]));
    expect(pending.rows.find((row) => row.key === String(dept.X))!.cells).toEqual({ Critical: 1, Normal: 1 });
    const hold = buildDeskMatrix(items, "hold");
    expect(hold.rows.find((row) => row.key === "none")!.cells).toEqual({ __none: 1 });
  });
  it("every number equals the list it links to (Waiting for me show=waiting / myhold, Sent back for changes)", async () => {
    for (const who of [p.me, p.cover, p.other]) {
      const { items } = await deskItems(viewer(who));
      const sentBack = await listSentBackFor(who.id, 500, undefined, who.roles);
      for (const kind of DESK_KINDS) {
        const matrix = buildDeskMatrix(items, kind);
        const checks: [string | null, string | null, number][] = [[null, null, matrix.total]];
        for (const row of matrix.rows) {
          checks.push([row.key, null, row.total]);
          for (const column of matrix.columns) checks.push([row.key, column.key, row.cells[column.key] ?? 0]);
        }
        for (const column of matrix.columns) checks.push([null, column.key, matrix.columnTotals[column.key] ?? 0]);
        for (const [department, priority, expected] of checks) {
          const query = Object.fromEntries(new URL(deskListHref(kind, department, priority), "https://x").searchParams.entries());
          const listed = kind === "changes" ? applySentBack(sentBack, parseSentBackFilter(query), {}, new Date()).length : await countPendingTasksFor(who.id, { ...parseQueueFilter(query), roles: who.roles });
          expect({ who: who.id, kind, department, priority, listed }).toEqual({ who: who.id, kind, department, priority, listed: expected });
        }
      }
    }
  });
  it("a link's department and priority only narrow: someone else's queue can't be reached", async () => {
    const query = Object.fromEntries(new URL(deskListHref("pending", String(dept.X), "Critical"), "https://x").searchParams.entries());
    // o1 (dept X, Critical) belongs to the other approver: not in my filtered list.
    expect(await countPendingTasksFor(p.me.id, { ...parseQueueFilter(query), roles: p.me.roles })).toBe(1);
    expect(await countPendingTasksFor(p.other.id, { ...parseQueueFilter(query), roles: p.other.roles })).toBe(1);
  });
});

describe("due days", () => {
  it("Pending and Hold carry the step's due day; Changes requested its respond-by day (after the send-back)", async () => {
    const { items } = await deskItems(viewer(p.me));
    const changes = items.find((item) => item.requestId === ids.c1)!;
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    expect(changes.dueDay! > today).toBe(true);
    await db().query("UPDATE approval_tasks SET due_at = '2026-01-05 06:00:00' WHERE request_id = ? AND status = 'PENDING'", [ids.p1]);
    await db().query("UPDATE approval_tasks SET due_at = NULL WHERE request_id = ? AND status = 'PENDING'", [ids.p2]);
    const again = (await deskItems(viewer(p.me))).items;
    expect(again.find((item) => item.requestId === ids.p1)!.dueDay).toBe("2026-01-05");
    expect(again.find((item) => item.requestId === ids.p2)!.dueDay).toBeNull();
  });
});
