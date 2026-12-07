import { beforeAll, describe, expect, it, vi } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { createWorkflow, decideTask, holdTask, publishVersion, submitRequest, withdrawRequest, type Actor } from "@/server/approvals/service";
import type { FormField } from "@/server/forms/fields";
import { createDepartment, createUser, pendingTaskKey } from "./helpers";

// v1.113.0 (D-655..D-658; governance D-432 §4.1): the pending approvals matrix
// on real MySQL. Every cell equals the Request Register it links to (the same
// address, read by the same approvalContext), the scope never widens (My team =
// the whole line below; the address can't ask for Whole organisation), a
// confidential priority is "Hidden" to people not on the request, the sent-back,
// approved and withdrawn requests are not pending, on hold is, and the trend's
// today equals the matrix.
//
//   boss ← lead ← leaf (dept B)      boss ← peer (dept A)      outsider (dept A)
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

const { approvalContext, loadRegister } = await import("@/server/analytics/modules/approvals/data");
const { pendingMatrixCounts, pendingTrendRequests } = await import("@/lib/db/repositories/pending-approvals.repository");
const { buildMatrix, pendingTrend, PRIORITY_HIDDEN } = await import("@/server/approvals/pending-matrix");
const { availableScopes } = await import("@/server/analytics/scope");
const { pickMatrixScope, registerHref } = await import("@/server/approvals/pending-overview");

const db = () => getDbPool();
const tag = Date.now().toString(36).toUpperCase();
const p = {} as Record<"admin" | "approver" | "boss" | "lead" | "leaf" | "peer" | "outsider", Actor>;
const dept = {} as Record<"A" | "B", number>;
const wf = {} as Record<"open" | "secret" | "plain", number>;
const ids: Record<string, number> = {};
const PRIORITY: FormField = { key: "priority", label: "Priority", type: "CHOICE", required: false, options: ["Critical", "Most Important", "Important", "Normal"] };

async function workflow(name: string, form: FormField[]): Promise<number> {
  const created = await createWorkflow(
    {
      code: `PM_${tag}_${name}`.toUpperCase(),
      name: `V1113 ${name} ${tag}`,
      kind: "PREDEFINED",
      requestPrefix: "PM",
      form,
      definition: {
        nodes: [
          { id: "start", kind: "START", label: "Start" },
          { id: "ok", kind: "APPROVAL", label: "Check", approvers: [{ type: "USER", userId: p.approver.id }], completion: { type: "ALL" } },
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
const decide = async (requestId: number, decision: "APPROVE" | "REQUEST_CHANGES") => {
  const result = await decideTask({ requestId, taskKey: await pendingTaskKey(requestId, p.approver.id), decision, comment: decision === "APPROVE" ? undefined : "Add the quote" }, p.approver);
  if (!result.ok) throw new Error(result.message);
};
const viewerOf = (who: Actor) => ({ id: who.id, roles: who.roles });

// The register a cell links to: the same address, read by the module's own context.
async function registerFor(who: Actor, href: string): Promise<{ ids: number[]; total: number }> {
  const query = Object.fromEntries(new URL(href, "https://x").searchParams.entries());
  const context = await approvalContext(viewerOf(who), query);
  const page = await loadRegister(context, context.query.view, 100, 1);
  return { ids: page.rows.map((row) => row.id).sort((a, b) => a - b), total: page.page.total };
}

beforeAll(async () => {
  const actor = async (name: string, extra: Parameters<typeof createUser>[0] = {}, roles: Actor["roles"] = ["USER"]) => ({ id: await createUser({ name, roles: [...roles] as never, ...extra }), roles });
  p.admin = await actor("PM Admin", {}, ["USER", "IT_ADMIN"]);
  p.approver = await actor("PM Approver");
  dept.A = await createDepartment(null);
  dept.B = await createDepartment(null);
  p.boss = await actor("PM Boss");
  p.lead = await actor("PM Lead", { managerId: p.boss.id, departmentId: dept.A });
  p.leaf = await actor("PM Leaf", { managerId: p.lead.id, departmentId: dept.B });
  p.peer = await actor("PM Peer", { managerId: p.boss.id, departmentId: dept.A });
  p.outsider = await actor("PM Outsider", { departmentId: dept.A });
  wf.open = await workflow("open", [PRIORITY]);
  wf.secret = await workflow("secret", [{ ...PRIORITY, confidential: true }]);
  wf.plain = await workflow("plain", [{ key: "note", label: "Note", type: "TEXT", required: false }]);

  ids.leafCritical = await raise(wf.open, p.leaf, "PM leaf critical", "Critical");
  ids.leafNormal = await raise(wf.open, p.leaf, "PM leaf normal", "Normal");
  ids.peerMost = await raise(wf.open, p.peer, "PM peer most", "Most Important");
  ids.leadNone = await raise(wf.plain, p.lead, "PM lead no priority");
  ids.leafSecret = await raise(wf.secret, p.leaf, "PM leaf secret", "Important");
  ids.outsiderCritical = await raise(wf.open, p.outsider, "PM outsider critical", "Critical");
  // On hold is still pending.
  ids.held = await raise(wf.open, p.peer, "PM peer held", "Critical");
  const held = await holdTask({ requestId: ids.held, taskKey: await pendingTaskKey(ids.held, p.approver.id), reason: "Waiting for a quote" }, p.approver);
  if (!held.ok) throw new Error(held.message);
  // Not pending: sent back, approved, withdrawn, deleted.
  ids.sentBack = await raise(wf.open, p.leaf, "PM sent back", "Critical");
  await decide(ids.sentBack, "REQUEST_CHANGES");
  ids.approved = await raise(wf.open, p.leaf, "PM approved", "Critical");
  await decide(ids.approved, "APPROVE");
  ids.withdrawn = await raise(wf.open, p.leaf, "PM withdrawn", "Normal");
  const withdrawn = await withdrawRequest({ requestId: ids.withdrawn, reason: "Not needed" }, p.leaf);
  if (!withdrawn.ok) throw new Error(withdrawn.message);
  ids.deleted = await raise(wf.open, p.leaf, "PM deleted", "Normal");
  await db().query("UPDATE approval_requests SET deleted_at = CURRENT_TIMESTAMP WHERE id = ?", [ids.deleted]);
});

describe("the pending approvals matrix (My team = the whole line below)", () => {
  it("counts in-progress and on-hold requests by priority and the raiser's department; never sent back, closed or deleted", async () => {
    const scopes = await availableScopes(viewerOf(p.boss));
    const scope = pickMatrixScope(scopes, undefined);
    expect(scope.kind).toBe("TEAM");
    const matrix = buildMatrix(await pendingMatrixCounts(scope, viewerOf(p.boss)));
    const row = (key: string) => matrix.rows.find((item) => item.key === key)!;
    expect(matrix.total).toBe(6); // leafCritical, leafNormal, peerMost, leadNone, leafSecret, held
    expect(row("Critical").cells).toEqual({ [String(dept.B)]: 1, [String(dept.A)]: 1 });
    expect(row("Most Important").cells).toEqual({ [String(dept.A)]: 1 });
    expect(row("Normal").cells).toEqual({ [String(dept.B)]: 1 });
    expect(row("__none").cells).toEqual({ [String(dept.A)]: 1 });
    // The boss is not on the confidential request: its priority is Hidden.
    expect(row(PRIORITY_HIDDEN).cells).toEqual({ [String(dept.B)]: 1 });
    expect(matrix.rows.some((item) => item.key === "Important" && item.total > 0)).toBe(false);
  });
  it("IT see the confidential priority; the address can't widen a team scope to the organisation", async () => {
    const org = pickMatrixScope(await availableScopes(viewerOf(p.admin)), "ORGANISATION");
    expect(org.kind).toBe("ORGANISATION");
    const counts = await pendingMatrixCounts(org, viewerOf(p.admin));
    expect(counts.some((item) => item.priority === PRIORITY_HIDDEN && item.departmentId === dept.B)).toBe(false);
    expect(counts.find((item) => item.priority === "Important" && item.departmentId === dept.B)?.count).toBeGreaterThanOrEqual(1);
    expect(pickMatrixScope(await availableScopes(viewerOf(p.boss)), "ORGANISATION").kind).toBe("TEAM");
    // The requester sees their own confidential priority.
    const mine = await pendingMatrixCounts(pickMatrixScope(await availableScopes(viewerOf(p.leaf)), "MINE"), viewerOf(p.leaf));
    expect(mine.find((item) => item.priority === "Important")?.count).toBe(1);
  });
  it("every cell, row and column total equals the Request Register it opens (same scope, department and priority)", async () => {
    for (const who of [p.boss, p.admin, p.leaf]) {
      const scope = pickMatrixScope(await availableScopes(viewerOf(who)), undefined);
      const matrix = buildMatrix(await pendingMatrixCounts(scope, viewerOf(who)));
      const checks: [string | null, string | null, number][] = [[null, null, matrix.total]];
      for (const row of matrix.rows) {
        checks.push([null, row.key, row.total]);
        for (const column of matrix.columns) checks.push([column.key, row.key, row.cells[column.key] ?? 0]);
      }
      for (const column of matrix.columns) checks.push([column.key, null, matrix.columnTotals[column.key] ?? 0]);
      for (const [department, priority, expected] of checks) {
        const register = await registerFor(who, registerHref(scope.kind, department, priority));
        expect({ who: who.id, department, priority, total: register.total }).toEqual({ who: who.id, department, priority, total: expected });
      }
    }
  });
  it("the register's department and priority narrow (and only narrow) in the team scope", async () => {
    const register = await registerFor(p.boss, registerHref("TEAM", String(dept.B), "Critical"));
    expect(register.ids).toEqual([ids.leafCritical]);
    const none = await registerFor(p.boss, registerHref("TEAM", null, "__none"));
    expect(none.ids).toEqual([ids.leadNone]);
    // The outsider's request (dept A, Critical) is never in the boss's list.
    const deptA = await registerFor(p.boss, registerHref("TEAM", String(dept.A), "Critical"));
    expect(deptA.ids).toEqual([ids.held]);
    expect(deptA.ids).not.toContain(ids.outsiderCritical);
  });
});

describe("the daily trend", () => {
  it("today's point equals the matrix; days before a request was raised don't count it", async () => {
    const now = new Date();
    for (const who of [p.boss, p.admin]) {
      const scope = pickMatrixScope(await availableScopes(viewerOf(who)), undefined);
      const matrix = buildMatrix(await pendingMatrixCounts(scope, viewerOf(who)));
      const { requests, truncated } = await pendingTrendRequests(scope, viewerOf(who), now, 30);
      expect(truncated).toBe(false);
      const trend = pendingTrend(requests, now, 30);
      expect(trend).toHaveLength(30);
      const today = trend.at(-1)!;
      expect(today.total).toBe(matrix.total);
      for (const row of matrix.rows) expect(today.byPriority[row.key] ?? 0).toBe(row.total);
    }
  });
  it("a request raised five days ago counts from that day; the sent-back one counted until it was sent back", async () => {
    const fiveDays = new Date(Date.now() - 5 * 86_400_000);
    await db().query("UPDATE approval_requests SET submitted_at = ? WHERE id IN (?)", [fiveDays, [ids.leafNormal, ids.sentBack]]);
    const scope = pickMatrixScope(await availableScopes(viewerOf(p.boss)), "TEAM");
    const now = new Date();
    const trend = pendingTrend((await pendingTrendRequests(scope, viewerOf(p.boss), now, 30)).requests, now, 30);
    const [[events]] = await db().query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM approval_events WHERE request_id = ? AND event_type = 'CHANGES_REQUESTED'", [ids.sentBack]);
    expect(Number(events?.n)).toBe(1);
    // Six days ago: nothing of this test's team; five days ago .. yesterday: leafNormal and sentBack (sent back today).
    expect(trend.at(-7)!.total).toBe(0);
    expect(trend.at(-6)!.total).toBe(2);
    expect(trend.at(-2)!.total).toBe(2);
    expect(trend.at(-1)!.total).toBe(6);
  });
});
