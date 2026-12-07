import { beforeAll, describe, expect, it, vi } from "vitest";
import { getDbPool } from "@/lib/db/client";
import { createWorkflow, decideTask, holdTask, publishVersion, submitRequest, withdrawRequest, type Actor } from "@/server/approvals/service";
import type { FormField } from "@/server/forms/fields";
import { createDepartment, createUser, pendingTaskKey } from "./helpers";

// v1.113.0 (D-658; governance D-432 §4.1): the Approval Analytics Request
// Register's department / priority filters and view pending_all on real MySQL
// (they narrow, never widen; a confidential priority is "Hidden" to people not
// on the request). v1.115.0 (D-675): the v1.113 pending matrix and its trend
// these served were replaced by "Waiting at my end"
// (v1115-waiting-at-my-end.int.test.ts); the register filters stay.
//
//   boss ← lead ← leaf (dept B)      boss ← peer (dept A)      outsider (dept A)
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

const { approvalContext, loadRegister } = await import("@/server/analytics/modules/approvals/data");
const { PRIORITY_HIDDEN } = await import("@/server/approvals/pending-matrix");
// The register address the v1.113 matrix linked to (kept for the filters' own tests).
function registerHref(scope: string, department: string | null, priority: string | null): string {
  const params = new URLSearchParams({ scope, tab: "register", view: "pending_all" });
  if (department) params.set("department", department);
  if (priority) params.set("priority", priority);
  return `/users/analytics/approvals?${params.toString()}`;
}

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

describe("the register filters (My team = the whole line below)", () => {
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
describe("confidential priority and the scope", () => {
  it("Hidden to someone not on the request; IT and the requester see it; the address can't widen", async () => {
    const hidden = await registerFor(p.boss, registerHref("TEAM", String(dept.B), PRIORITY_HIDDEN));
    expect(hidden.ids).toEqual([ids.leafSecret]);
    const it_ = await registerFor(p.admin, registerHref("ORGANISATION", String(dept.B), "Important"));
    expect(it_.ids).toContain(ids.leafSecret);
    const mine = await registerFor(p.leaf, registerHref("MINE", null, "Important"));
    expect(mine.ids).toEqual([ids.leafSecret]);
    // The boss asks for the whole organisation: still only their team.
    const wide = await registerFor(p.boss, registerHref("ORGANISATION", null, "Critical"));
    expect(wide.ids).not.toContain(ids.outsiderCritical);
  });
  it("pending_all = in progress or on hold: never sent back, approved, withdrawn or deleted", async () => {
    const all = await registerFor(p.boss, registerHref("TEAM", null, null));
    expect(all.ids).toEqual([ids.leafCritical, ids.leafNormal, ids.peerMost, ids.leadNone, ids.leafSecret, ids.held].sort((a, b) => a! - b!));
  });
});
