import { beforeAll, describe, expect, it, vi } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { NextRequest } from "next/server";
import { getDbPool } from "@/lib/db/client";
import { createWorkflow, decideTask, holdTask, publishVersion, resubmitRequest, resumeRequest, submitRequest, withdrawRequest, type Actor } from "@/server/approvals/service";
import type { ModuleCode } from "@/types/auth";
import { createDepartment, createUser, pendingTaskKey } from "./helpers";

// v1.102.0 (D-544, D-545, D-549; governance D-432 §4.1): Approval Analytics on
// real MySQL. Every loader, register and the export route are called directly
// (no UI): each KPI equals an independent SQL count and the register's total;
// My team is the whole reporting line (D-538) and can't be widened from the
// address; sorting is stable across server-side pages; deleted requests are
// never counted; the register has no 500-row cap.
//
//   top ← mid ← leaf (leaf in department D, whose HOD is hod)     outsider
const state = vi.hoisted(() => ({ user: null as null | { id: number; roles: readonly string[]; modules: readonly ModuleCode[]; name: string } }));
vi.mock("@/server/authorization/guards", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/authorization/guards")>()),
  requireApiArea: async () => {
    if (!state.user) throw new Error("UNAUTHENTICATED");
    return { user: state.user, sessionId: "test" };
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/server/settings/features", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/server/settings/features")>()), canExport: async () => true }));

const { approvalContext, loadOverview, loadResponse, loadWaiting, loadApprovers, loadRegister } = await import("@/server/analytics/modules/approvals/data");
const sharedExport = await import("@/app/api/analytics/[module]/export/route");

const db = () => getDbPool();
const tag = Date.now().toString(36).toUpperCase();
const p = {} as Record<"admin" | "hod" | "top" | "mid" | "leaf" | "outsider", Actor & { name: string }>;
let workflowId = 0;
const ids: Record<string, number> = {};
const BULK = 23; // more than two pages of 10, for the paging checks
const ALL_MODULES: ModuleCode[] = ["APPROVAL", "TASK", "INFORMATION", "MEETING", "TICKET"];

const raw = (extra: Record<string, string> = {}) => ({ period: "7d", type: String(workflowId), ...extra });
const ctx = (who: Actor, extra: Record<string, string> = {}) => approvalContext({ id: who.id, roles: who.roles }, raw(extra));
const viewerOf = (who: Actor) => ({ id: who.id, roles: who.roles });

async function raise(who: Actor, title: string): Promise<number> {
  const result = await submitRequest({ workflowId, title, fields: { amount: "1" } }, who);
  if (!result.ok) throw new Error(result.message);
  return result.value.requestId;
}
const decide = async (requestId: number, decision: "APPROVE" | "REJECT" | "REQUEST_CHANGES") => {
  const result = await decideTask({ requestId, taskKey: await pendingTaskKey(requestId, p.admin.id), decision, comment: decision === "APPROVE" ? undefined : "Reason given" }, p.admin);
  if (!result.ok) throw new Error(`${decision}: ${result.message}`);
};
// Independent SQL over this test's approval type only (never the module's code).
async function sqlIds(condition: string, params: unknown[] = []): Promise<number[]> {
  const [rows] = await db().query<RowDataPacket[]>(
    `SELECT r.id FROM approval_requests r JOIN workflow_versions v ON v.id = r.workflow_version_id WHERE v.workflow_id = ? AND r.deleted_at IS NULL AND ${condition} ORDER BY r.id`,
    [workflowId, ...params],
  );
  return rows.map((row) => Number(row.id));
}
async function registerIds(who: Actor, view: string, extra: Record<string, string> = {}): Promise<{ ids: number[]; total: number }> {
  const context = await ctx(who, { view, ...extra });
  const page = await loadRegister(context, context.query.view, 100, 1);
  return { ids: page.rows.map((row) => row.id).sort((a, b) => a - b), total: page.page.total };
}

beforeAll(async () => {
  const actor = (id: number, name: string, roles: Actor["roles"] = ["USER"]) => ({ id, name, roles });
  p.admin = actor(await createUser({ name: "A12 Admin", roles: ["USER", "IT_ADMIN"] }), "A12 Admin", ["USER", "IT_ADMIN"]);
  p.hod = actor(await createUser({ name: "A12 HOD" }), "A12 HOD");
  const department = await createDepartment(p.hod.id);
  p.top = actor(await createUser({ name: "A12 Top" }), "A12 Top");
  p.mid = actor(await createUser({ name: "A12 Mid", managerId: p.top.id }), "A12 Mid");
  p.leaf = actor(await createUser({ name: "A12 Leaf", managerId: p.mid.id, departmentId: department }), "A12 Leaf");
  p.outsider = actor(await createUser({ name: "A12 Outsider" }), "A12 Outsider");

  const created = await createWorkflow(
    {
      code: `A12_${tag}`,
      name: `V1102 type ${tag}`,
      kind: "PREDEFINED",
      requestPrefix: "AX",
      form: [{ key: "amount", label: "Amount", type: "NUMBER", required: true }],
      definition: {
        nodes: [
          { id: "start", kind: "START", label: "Start" },
          { id: "ok", kind: "APPROVAL", label: "Finance check", approvers: [{ type: "USER", userId: p.admin.id }], completion: { type: "ALL" } },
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
  workflowId = created.value.workflowId;

  ids.approved = await raise(p.leaf, "A12 approved");
  await decide(ids.approved, "APPROVE");
  ids.rejected = await raise(p.leaf, "A12 rejected");
  await decide(ids.rejected, "REJECT");
  ids.withdrawn = await raise(p.mid, "A12 withdrawn");
  const withdrawn = await withdrawRequest({ requestId: ids.withdrawn, reason: "Not needed" }, p.mid);
  if (!withdrawn.ok) throw new Error(withdrawn.message);
  ids.pending = await raise(p.top, "A12 pending");
  // Sent back, resubmitted and approved: decided after rework.
  ids.reworked = await raise(p.outsider, "A12 reworked");
  await decide(ids.reworked, "REQUEST_CHANGES");
  const again = await resubmitRequest({ requestId: ids.reworked }, p.outsider);
  if (!again.ok) throw new Error(again.message);
  await decide(ids.reworked, "APPROVE");
  // On hold, then resumed: a hold that ended in the period.
  ids.held = await raise(p.leaf, "A12 held");
  const held = await holdTask({ requestId: ids.held, taskKey: await pendingTaskKey(ids.held, p.admin.id), reason: "Waiting for a quote" }, p.admin);
  if (!held.ok) throw new Error(held.message);
  const resumed = await resumeRequest(ids.held, p.admin);
  if (!resumed.ok) throw new Error(resumed.message);
  // In the Super Admin bin: never counted.
  ids.deleted = await raise(p.leaf, "A12 deleted");
  await db().query("UPDATE approval_requests SET deleted_at = UTC_TIMESTAMP() WHERE id = ?", [ids.deleted]);
  // Bulk, for paging: the outsider's open requests.
  for (let index = 0; index < BULK; index += 1) await raise(p.outsider, `A12 bulk ${String(index).padStart(2, "0")}`);
}, 180_000);

describe("each KPI = an independent SQL count = the register total (D-545)", () => {
  it("Overview: raised, approved, rejected, withdrawn, open, waiting, completion, turnaround, rework", async () => {
    const context = await ctx(p.admin, { scope: "ORGANISATION" });
    expect(context.scope.kind).toBe("ORGANISATION");
    const data = await loadOverview(context);
    const cases: [string, number, number[]][] = [
      ["raised", data.kpis.raised, await sqlIds("TRUE")],
      ["approved", data.kpis.approved, await sqlIds("r.status = 'APPROVED'")],
      ["rejected", data.kpis.rejected, await sqlIds("r.status = 'REJECTED'")],
      ["withdrawn", data.kpis.withdrawn, await sqlIds("r.status = 'CANCELLED'")],
      ["decided", data.kpis.approved + data.kpis.rejected, await sqlIds("r.status IN ('APPROVED', 'REJECTED')")],
      ["open", data.now.openRequests, await sqlIds("r.status IN ('IN_PROGRESS', 'ON_HOLD', 'CHANGES_REQUIRED')")],
      ["pending", data.now.pendingRequests, await sqlIds("r.status = 'IN_PROGRESS' AND EXISTS (SELECT 1 FROM approval_tasks t WHERE t.request_id = r.id AND t.status = 'PENDING')")],
      ["reworked", Math.round(((data.quality.reworkRate ?? 0) * (data.kpis.approved + data.kpis.rejected)) / 100), await sqlIds("r.status IN ('APPROVED', 'REJECTED') AND (r.round > 1 OR EXISTS (SELECT 1 FROM approval_tasks x WHERE x.request_id = r.id AND x.status = 'CHANGES_REQUESTED'))")],
    ];
    for (const [view, kpi, expected] of cases) {
      const register = await registerIds(p.admin, view, { scope: "ORGANISATION" });
      expect(kpi, view).toBe(expected.length);
      expect(register.total, view).toBe(expected.length);
      expect(register.ids, view).toEqual(expected);
    }
    // Completion rate: decided ÷ (raised − withdrawn), from the same cohort.
    expect(data.cohort.raised).toBe(BULK + 6);
    expect(data.cohort.decided).toBe(3);
    expect(data.cohort.completionRate).toBe(Math.round((3 / (BULK + 5)) * 1000) / 10);
    expect(data.quality.reworkRate).toBe(Math.round((1 / 3) * 1000) / 10);
  });

  it("deleted requests are never in a figure or a register", async () => {
    const all = await registerIds(p.admin, "all", { scope: "ORGANISATION" });
    expect(all.ids).not.toContain(ids.deleted);
    expect(all.total).toBe(BULK + 6);
  });

  it("Response Times: decisions, median, time on hold; Approver Performance agrees with SQL", async () => {
    const context = await ctx(p.admin, { scope: "ORGANISATION" });
    const response = await loadResponse(context);
    const [[decided]] = await db().query<RowDataPacket[]>(
      "SELECT COUNT(*) AS n FROM approval_tasks t JOIN approval_requests r ON r.id = t.request_id JOIN workflow_versions v ON v.id = r.workflow_version_id WHERE v.workflow_id = ? AND r.deleted_at IS NULL AND t.task_type = 'APPROVAL' AND t.status IN ('APPROVED', 'REJECTED', 'CHANGES_REQUESTED') AND t.decided_at IS NOT NULL",
      [workflowId],
    );
    expect(response.kpis.decisions).toBe(Number(decided?.n));
    expect(response.times.count).toBe(Number(decided?.n));
    expect(Object.values(response.times.bands).reduce((sum, value) => sum + value, 0)).toBe(Number(decided?.n));
    expect(response.times.medianHours).not.toBeNull();
    expect(response.holds.holds).toBe(1);
    const approvers = await loadApprovers(context);
    const admin = approvers.performance.rows.find((row) => row.id === p.admin.id)!;
    expect(admin).toMatchObject({ decisions: Number(decided?.n), approved: 2, rejected: 1, sentBack: 1 });
    const pending = await sqlIds("r.status = 'IN_PROGRESS' AND EXISTS (SELECT 1 FROM approval_tasks t WHERE t.request_id = r.id AND t.status = 'PENDING' AND t.approver_id = ?)", [p.admin.id]);
    expect(admin.pending).toBe(pending.length);
    expect((await registerIds(p.admin, "pending", { scope: "ORGANISATION", approver: String(p.admin.id) })).total).toBe(pending.length);
  });

  it("Where Requests Wait: the ten longest waiting, oldest first", async () => {
    const data = await loadWaiting(await ctx(p.admin, { scope: "ORGANISATION" }));
    expect(data.longest.rows.length).toBe(10);
    const ages = data.longest.rows.map((row) => row.ageHours);
    expect([...ages].sort((a, b) => b - a)).toEqual(ages);
    expect(data.steps.find((row) => row.step === "Finance check")?.pending).toBe(data.now.pendingTasks);
  });
});

describe("no 500-row cap: server-side pages, stable sorting (D-545)", () => {
  it("every sort, both ways: pages of 10 cover every request exactly once", async () => {
    const expected = await sqlIds("TRUE");
    for (const sort of ["raiser", "status", "ageing", "step", "approver", "due", "closed"]) {
      for (const dir of ["asc", "desc"]) {
        const seen: number[] = [];
        for (let page = 1; page <= Math.ceil(expected.length / 10); page += 1) {
          const context = await ctx(p.admin, { scope: "ORGANISATION", view: "all", sort, dir, page: String(page) });
          const result = await loadRegister(context);
          expect(result.page.total).toBe(expected.length);
          seen.push(...result.rows.map((row) => row.id));
        }
        expect(new Set(seen).size, `${sort} ${dir}`).toBe(seen.length);
        expect([...seen].sort((a, b) => a - b), `${sort} ${dir}`).toEqual(expected);
      }
    }
  });
  it("a page past the end shows the last page; search narrows on the server", async () => {
    const context = await ctx(p.admin, { scope: "ORGANISATION", view: "all", page: "999" });
    const result = await loadRegister(context);
    expect(result.page.page).toBe(result.page.pages);
    expect(result.rows.length).toBeGreaterThan(0);
    const searched = await registerIds(p.admin, "all", { scope: "ORGANISATION", q: "A12 bulk 1" });
    expect(searched.total).toBe(10);
  });
});

describe("scope on the server: My team is the whole reporting line (D-538)", () => {
  it("top sees top, mid and leaf; leaf only their own; never the outsider", async () => {
    const team = await sqlIds("r.requester_id IN (?)", [[p.top.id, p.mid.id, p.leaf.id]]);
    const topTeam = await registerIds(p.top, "all", { scope: "TEAM" });
    expect(topTeam.ids).toEqual(team);
    expect((await loadOverview(await ctx(p.top, { scope: "TEAM" }))).kpis.raised).toBe(team.length);
    const leafTeam = await registerIds(p.leaf, "all", { scope: "TEAM" });
    expect(leafTeam.ids).toEqual(await sqlIds("r.requester_id = ?", [p.leaf.id]));
  });
  it("the HOD sees their department; a forged scope or department never widens it", async () => {
    expect((await registerIds(p.hod, "all", { scope: "DEPARTMENT" })).ids).toEqual(await sqlIds("r.requester_id = ?", [p.leaf.id]));
    // Not IT: ORGANISATION isn't theirs, so the fallback scope applies (their department).
    const forged = await ctx(p.hod, { scope: "ORGANISATION", department: "1" });
    expect(forged.scope.kind).toBe("DEPARTMENT");
    // v1.113.0 (D-658): a department now narrows in every request scope; it still never widens:
    // the forged department's list is inside the HOD's own department list.
    const own = (await registerIds(p.hod, "all", { scope: "DEPARTMENT" })).ids;
    const narrowed = (await registerIds(p.hod, "all", { scope: "ORGANISATION", department: "1" })).ids;
    expect(narrowed.every((id) => own.includes(id))).toBe(true);
    const outsider = await ctx(p.outsider, { scope: "ORGANISATION" });
    expect(outsider.scope.kind).not.toBe("ORGANISATION");
    const mine = await registerIds(p.outsider, "all", { scope: "MINE" });
    expect(mine.ids).toEqual(await sqlIds("r.requester_id = ?", [p.outsider.id]));
  });
  it("the export route (called directly) applies the same scope, is audited, and needs the module", async () => {
    state.user = { id: p.top.id, roles: p.top.roles, modules: ALL_MODULES, name: "A12 Top" };
    const call = (query: string) => sharedExport.GET(new NextRequest(`http://localhost/api/analytics/approvals/export?${query}`), { params: Promise.resolve({ module: "approvals" }) });
    // A forged Whole organisation falls back to the person's own requests (never wider).
    const forged = await (await call(`kind=register&format=csv&scope=ORGANISATION&period=7d&view=all&type=${workflowId}`)).text();
    expect(forged).toContain("Scope: My requests");
    expect(forged).toContain("A12 pending");
    expect(forged).not.toContain("A12 withdrawn");
    expect(forged).not.toContain("A12 bulk");
    const response = await call(`kind=register&format=csv&scope=TEAM&period=7d&view=all&type=${workflowId}`);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain("A12 pending");
    expect(text).toContain("A12 withdrawn"); // mid's
    expect(text).toContain("A12 approved"); // leaf's, two levels down
    expect(text).not.toContain("A12 bulk"); // the outsider's: outside top's team
    const [[audit]] = await db().query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM audit_logs WHERE actor_user_id = ? AND action = 'ANALYTICS_EXPORTED' AND entity_id = 'analytics:approvals:register'", [p.top.id]);
    expect(Number(audit?.n)).toBe(2);
    const approvers = await call(`kind=approvers&format=csv&scope=TEAM&period=7d&type=${workflowId}`);
    expect(approvers.status).toBe(200);
    state.user = { id: p.top.id, roles: p.top.roles, modules: ["TASK"], name: "A12 Top" };
    expect((await call("kind=register")).status).toBe(404);
    state.user = null;
    expect((await call("kind=register")).status).toBe(404);
  });
});

describe("the old list address keeps its filters (D-545)", () => {
  it("register views read the same viewer scope as the KPIs", async () => {
    const viewer = viewerOf(p.admin);
    const context = await approvalContext(viewer, { scope: "ORGANISATION", period: "7d", type: String(workflowId), view: "sent_back" });
    const page = await loadRegister(context);
    expect(page.rows.map((row) => row.id)).toEqual([ids.reworked]);
  });
});
