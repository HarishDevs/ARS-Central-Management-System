import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { NextRequest } from "next/server";
import { getDbPool } from "@/lib/db/client";
import { createWorkflow, decideTask, publishVersion, submitRequest, withdrawRequest, type Actor } from "@/server/approvals/service";
import { istEnd, istStart } from "@/server/analytics/core/context";
import { indiaToday, resolvePeriod } from "@/server/analytics/periods";
import type { ModuleCode } from "@/types/auth";
import { createDepartment, createUser, pendingTaskKey } from "./helpers";

// v1.107.0 (D-610..D-619; governance D-432 §4.1, §5.2): Admin Intelligence &
// AI Analytics on real MySQL. Loaders, registers and the export route are called
// directly (no UI):
//  - every Summary figure equals an independent SQL count AND the register its
//    drill-down opens (Approval Analytics' Request Register, Whole organisation,
//    same period / type / department; the Overdue approvals register);
//  - the dashboards' counts equal the Request Register "raised" view with the
//    same raiser / department / type and status (exact contributing records);
//  - the shared period: the dashboards still default to this financial year,
//    old from / to links are a custom period; Summary keeps its 30 / 90-day
//    windows when no period is chosen (audit bug 10);
//  - deleted requests (Super Admin bin) never count;
//  - AI: department adoption, daily tokens (cost trend) and the near-limit
//    threshold equal independent SQL; the paged AI users register = active users;
//  - access: the export route asks for the Admin area and the tab's own page
//    key; a non-admin gets 404; an unknown tab or kind 404.
//
// raiserA, raiserB (department D) · raiserC (department E) · hod approves type W.
const state = vi.hoisted(() => ({ user: null as null | { id: number; roles: readonly string[]; modules: readonly ModuleCode[]; name: string }, calls: [] as { area: string; page?: string }[] }));
vi.mock("@/server/authorization/guards", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/authorization/guards")>()),
  // The area rule as the real guard applies it (AREA_ROLES: admin = IT_ADMIN, SUPER_ADMIN), recording what was asked.
  requireApiArea: async (area: string, options: { page?: string } = {}) => {
    state.calls.push({ area, page: options.page });
    if (!state.user) throw new Error("UNAUTHENTICATED");
    if (area === "admin" && !state.user.roles.some((role) => role === "IT_ADMIN" || role === "SUPER_ADMIN")) throw new Error("FORBIDDEN");
    return { user: state.user, sessionId: "test" };
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/server/settings/features", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/server/settings/features")>()), canExport: async () => true, featureOn: async () => true }));

const admin = await import("@/server/analytics/modules/admin/data");
const approvals = await import("@/server/analytics/modules/approvals/data");
const { overdueApprovals } = await import("@/lib/db/repositories/insights.repository");
const ai = await import("@/lib/db/repositories/ai-analytics.repository");
const exportRoute = await import("@/app/api/admin/insights/[tab]/export/route");

const db = () => getDbPool();
const tag = Date.now().toString(36).toUpperCase();
const p = {} as Record<"admin" | "hod" | "a" | "b" | "c" | "plain", Actor & { name: string }>;
const dept = { d: 0, e: 0 };
const ids: Record<string, number> = {};
let workflowId = 0;
const ORG = { scope: "ORGANISATION" };

async function raise(who: Actor, title: string): Promise<number> {
  const result = await submitRequest({ workflowId, title, fields: { amount: "1" } }, who);
  if (!result.ok) throw new Error(result.message);
  return result.value.requestId;
}
async function decide(requestId: number, decision: "APPROVE" | "REJECT") {
  const result = await decideTask({ requestId, taskKey: await pendingTaskKey(requestId, p.hod.id), decision, ...(decision === "REJECT" ? { comment: "No budget" } : {}) }, p.hod);
  if (!result.ok) throw new Error(result.message);
}
const count = async (sql: string, params: unknown[]) => Number(((await db().query<RowDataPacket[]>(sql, params))[0][0] as RowDataPacket).total);

beforeAll(async () => {
  const actor = (id: number, name: string, roles: Actor["roles"] = ["USER"]) => ({ id, name, roles });
  p.admin = actor(await createUser({ name: "A17 Admin", roles: ["USER", "IT_ADMIN"] }), "A17 Admin", ["USER", "IT_ADMIN"]);
  p.plain = actor(await createUser({ name: "A17 Plain" }), "A17 Plain");
  p.hod = actor(await createUser({ name: "A17 HOD" }), "A17 HOD");
  dept.d = await createDepartment(p.hod.id);
  dept.e = await createDepartment(null);
  p.a = actor(await createUser({ name: "A17 Raiser A", departmentId: dept.d }), "A17 Raiser A");
  p.b = actor(await createUser({ name: "A17 Raiser B", departmentId: dept.d }), "A17 Raiser B");
  p.c = actor(await createUser({ name: "A17 Raiser C", departmentId: dept.e }), "A17 Raiser C");
  const created = await createWorkflow(
    {
      code: `A17_${tag}`,
      name: `V1107 type ${tag}`,
      kind: "PREDEFINED",
      requestPrefix: "AQ",
      form: [{ key: "amount", label: "Amount", type: "NUMBER", required: true }],
      definition: {
        nodes: [
          { id: "start", kind: "START", label: "Start" },
          { id: "ok", kind: "APPROVAL", label: "Head check", approvers: [{ type: "USER", userId: p.hod.id }], completion: { type: "ALL" } },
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
  ids.aApproved = await raise(p.a, "A17 approved");
  await decide(ids.aApproved, "APPROVE");
  ids.aRejected = await raise(p.a, "A17 rejected");
  await decide(ids.aRejected, "REJECT");
  ids.bOverdue = await raise(p.b, "A17 overdue");
  ids.cWaiting = await raise(p.c, "A17 waiting");
  ids.cWithdrawn = await raise(p.c, "A17 withdrawn");
  const withdrawn = await withdrawRequest({ requestId: ids.cWithdrawn, reason: "Not needed" }, p.c);
  if (!withdrawn.ok) throw new Error(withdrawn.message);
  ids.bBinned = await raise(p.b, "A17 binned");
  await decide(ids.bBinned, "APPROVE");
  await db().query("UPDATE approval_requests SET deleted_at = UTC_TIMESTAMP() WHERE id = ?", [ids.bBinned]);
  await db().query("UPDATE approval_tasks SET due_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 DAY) WHERE request_id = ? AND status = 'PENDING'", [ids.bOverdue]);
  await db().query("UPDATE approval_tasks SET due_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 5 DAY) WHERE request_id = ? AND status = 'PENDING'", [ids.cWaiting]);

  // AI: raiser A asks 4 questions today (two answered with tokens, one failed), raiser B none; C asks one.
  await db().query("UPDATE users SET module_access = CONCAT(module_access, ',AI') WHERE id IN (?)", [[p.a.id, p.b.id, p.c.id]]);
  const conversation = async (owner: number) => (await db().query<ResultSetHeader>("INSERT INTO ai_conversations (owner_user_id, title, mode) VALUES (?, 'A17', 'APPROVAL')", [owner]))[0].insertId;
  const message = (conversationId: number, role: string, extra: { input?: number; output?: number; error?: string } = {}) =>
    db().query("INSERT INTO ai_messages (conversation_id, role, content, provider, model, input_tokens, output_tokens, latency_ms, error) VALUES (?, ?, 'x', ?, ?, ?, ?, ?, ?)", [conversationId, role, role === "assistant" ? "CLAUDE" : null, role === "assistant" ? "a17-model" : null, extra.input ?? null, extra.output ?? null, role === "assistant" ? 900 : null, extra.error ?? null]);
  const ca = await conversation(p.a.id);
  for (let index = 0; index < 4; index += 1) await message(ca, "user");
  await message(ca, "assistant", { input: 1000, output: 100 });
  await message(ca, "assistant", { input: 500, output: 50 });
  await message(ca, "assistant", { error: "Claude didn't answer in time" });
  const cc = await conversation(p.c.id);
  await message(cc, "user");
}, 180_000);

afterAll(async () => {
  await db().query("UPDATE approval_requests r JOIN workflow_versions v ON v.id = r.workflow_version_id SET r.deleted_at = UTC_TIMESTAMP() WHERE v.workflow_id = ?", [workflowId]);
  await db().query("UPDATE users SET active = FALSE WHERE id IN (?)", [[p.a.id, p.b.id, p.c.id]]);
});

const T = () => ({ type: String(workflowId) });
const approvalTotal = async (extra: Record<string, string>) => (await approvals.loadRegister(await approvals.approvalContext({ id: p.admin.id, roles: p.admin.roles }, { ...ORG, tab: "register", ...extra }))).page.total;

describe("Summary: figures = independent SQL = the register each opens", () => {
  it("open, overdue, approved (period) and waiting by level; deleted requests never count", async () => {
    const context = await admin.adminContext("summary", { period: "30d", ...T() });
    expect(context.workflowId).toBe(workflowId);
    const { data, overdue } = await admin.loadSummary(context);
    const W = "FROM approval_requests r JOIN workflow_versions v ON v.id = r.workflow_version_id WHERE v.workflow_id = ? AND r.deleted_at IS NULL";
    expect(data.totals.open).toBe(await count(`SELECT COUNT(*) AS total ${W} AND r.status IN ('IN_PROGRESS','ON_HOLD','CHANGES_REQUIRED')`, [workflowId]));
    expect(data.totals.open).toBe(2);
    expect(data.totals.open).toBe(await approvalTotal({ view: "open", period: "30d", ...T() }));
    expect(data.totals.overdue).toBe(1);
    expect(overdue.page.total).toBe(data.totals.overdue);
    expect(overdue.rows.map((row) => row.requestId)).toEqual([ids.bOverdue]);
    // Approved in the period: the binned approval is left out (1, not 2), = the register's approved view.
    expect(data.totals.approved30).toBe(1);
    expect(data.totals.approved30).toBe(await approvalTotal({ view: "approved", period: "30d", ...T() }));
    expect(data.totals.avgHoursToApprove90).not.toBeNull();
    const level = data.openByStep.find((row) => row.workflowId === workflowId)!;
    expect(level).toMatchObject({ level: "Head check", requests: 2 });
    expect(level.requests).toBe(await approvalTotal({ view: "pending", step: "Head check", ...T() }));
    expect(data.byMonth.reduce((sum, row) => sum + row.raised, 0)).toBe(5); // five raised, the binned one left out
    expect(data.byPerson.find((row) => row.userId === p.hod.id)).toMatchObject({ approved: 1, rejected: 1 });
  });
  it("with no period the old windows apply (30 / 90 days); a chosen period applies to every figure", async () => {
    const plain = await admin.adminContext("summary", T());
    expect(plain.explicitPeriod).toBe(false);
    const windows = admin.summaryWindows(plain);
    expect([windows.approved.key, windows.decisions.key, windows.average.key, windows.levels.key, windows.months]).toEqual(["30d", "30d", "90d", "90d", null]);
    const chosen = admin.summaryWindows(await admin.adminContext("summary", { period: "7d", ...T() }));
    expect(new Set([chosen.approved.key, chosen.average.key, chosen.decisions.key, chosen.levels.key, chosen.months?.key])).toEqual(new Set(["7d"]));
    expect((await admin.loadSummary(plain)).data.totals.approved30).toBe(1);
  });
  it("the department filter is the raiser's department; search and sort on the overdue register", async () => {
    const e = await admin.loadSummary(await admin.adminContext("summary", { period: "30d", dept: String(dept.e), ...T() }));
    expect(e.data.totals.open).toBe(1); // C's waiting request
    expect(e.data.totals.overdue).toBe(0);
    const found = await overdueApprovals({ workflowId, departmentId: null }, { q: "A17 overdue", sort: "approver", dir: "desc", offset: 0, limit: 10 });
    expect(found.total).toBe(1);
    expect((await overdueApprovals({ workflowId, departmentId: null }, { q: "nothing-like-this", sort: null, dir: "asc", offset: 0, limit: 10 })).total).toBe(0);
  });
});

describe("Dashboards on the shared period: counts = the Request Register's exact records", () => {
  it("utilisation: raised and each outcome = the register's raised view with that status", async () => {
    const context = await admin.adminContext("utilisation", T());
    expect(context.period!.key).toBe("this_fy"); // the old default, unchanged
    const { rows } = await admin.loadUtilisationTab(context);
    const row = rows.find((item) => item.workflowId === workflowId)!;
    expect(row).toMatchObject({ raised: 5, approved: 1, rejected: 1, withdrawn: 1, open: 2 });
    const period = { period: "this_fy" };
    expect(row.raised).toBe(await approvalTotal({ view: "raised", ...period, ...T() }));
    expect(row.approved).toBe(await approvalTotal({ view: "raised", status: "APPROVED", ...period, ...T() }));
    expect(row.rejected).toBe(await approvalTotal({ view: "raised", status: "REJECTED", ...period, ...T() }));
    expect(row.withdrawn).toBe(await approvalTotal({ view: "raised", status: "CANCELLED", ...period, ...T() }));
  });
  it("raisers and departments: per person and per department = the register with the raiser / department", async () => {
    const raisers = (await admin.loadRaisersTab(await admin.adminContext("raisers", T()))).rows;
    for (const who of [p.a, p.b, p.c]) {
      const row = raisers.find((item) => item.requesterId === who.id)!;
      expect(row.raised, who.name).toBe(await approvalTotal({ view: "raised", period: "this_fy", raiser: String(who.id), ...T() }));
    }
    expect(raisers.find((item) => item.requesterId === p.b.id)!.raised).toBe(1); // the binned one never counts
    const departments = (await admin.loadDepartmentsTab(await admin.adminContext("departments", T()))).rows;
    const d = departments.find((item) => item.departmentId === dept.d)!;
    expect(d).toMatchObject({ raised: 3, raisers: 2 });
    expect(d.raised).toBe(await approvalTotal({ view: "raised", period: "this_fy", department: String(dept.d), ...T() }));
  });
  it("old addresses: from / to without a period are a custom period; an old column sort still sorts", async () => {
    const today = indiaToday(new Date());
    const context = await admin.adminContext("approvers", { from: today, to: today, sortBy: "c1", dir: "desc", ...T() });
    expect(context.period).toMatchObject({ key: "custom", from: today, to: today });
    expect(context.query.sort).toBe("assigned");
    const approvers = (await admin.loadApproversTab(context)).rows;
    expect(approvers.find((item) => item.approverId === p.hod.id)).toMatchObject({ assigned: 4, approved: 1, rejected: 1, pending: 2, overdue: 1 }); // the withdrawn request's step is cancelled (not given); the binned one never counts
    // An unknown type id is ignored (all types), never passed to SQL.
    expect((await admin.adminContext("utilisation", { type: "999999999" })).workflowId).toBeNull();
    expect((await admin.adminContext("utilisation", { type: "-1" })).workflowId).toBe(-1);
  });
});

describe("Workload (now)", () => {
  it("the department filter keeps that department's people; figures = the old summary", async () => {
    const all = await admin.loadWorkloadTab(await admin.adminContext("workload", {}));
    const hod = all.people.find((row) => row.approverId === p.hod.id)!;
    expect(hod).toMatchObject({ pending: 2, overdue: 1 });
    expect(all.summary.total).toBe(await count("SELECT COUNT(*) AS total FROM approval_tasks t JOIN approval_requests r ON r.id = t.request_id WHERE t.status = 'PENDING' AND r.status IN ('IN_PROGRESS','ON_HOLD') AND r.deleted_at IS NULL", []));
    const none = await admin.loadWorkloadTab(await admin.adminContext("workload", { dept: String(dept.e) }));
    expect(none.people.some((row) => row.approverId === p.hod.id)).toBe(false); // the HOD has no department
  });
});

describe("AI Analytics: the added figures = independent SQL", () => {
  it("department adoption, daily tokens, the AI users register and the near-limit threshold", async () => {
    const today = indiaToday(new Date());
    const period = resolvePeriod({ key: "today" }, today);
    const range = { from: istStart(period.from), to: istEnd(period.to) };
    const adoption = await ai.aiAdoptionByDepartment(range);
    const d = adoption.find((row) => row.departmentId === dept.d)!;
    expect(d).toMatchObject({ enabled: 2, askers: 1, questions: 4 }); // A asked, B didn't
    expect(d.enabled).toBe(await count(`SELECT COUNT(*) AS total FROM users u WHERE u.department_id = ? AND ${ai.AI_ENABLED_USER}`, [dept.d]));
    const totals = await ai.aiTotals(range);
    const daily = await ai.aiDaily(range);
    expect(daily.reduce((sum, row) => sum + row.inputTokens + row.outputTokens, 0)).toBe(totals.inputTokens + totals.outputTokens);
    const people = await ai.aiPeople(range, { limit: 1, offset: 0 });
    expect(people.total).toBe(totals.askers);
    expect(people.rows).toHaveLength(1);
    expect((await ai.aiPeople(range, { q: "A17 Raiser C", limit: 10 })).rows.map((row) => row.userId)).toEqual([p.c.id]);
    // A's four questions today: at a limit of 5, A is "near" (≥ 4) but hasn't reached it.
    expect((await ai.aiLimitDays(range, 4)).people).toBeGreaterThanOrEqual(1);
    const context = await admin.adminContext("ai", { period: "today" });
    const data = await admin.loadAiTab(context);
    expect(data.adoption.find((row) => row.departmentId === dept.d)?.askers).toBe(1);
    expect(data.people.page.total).toBe(data.totals.askers);
  });
});

describe("Access: the export route (called directly)", () => {
  const get = (tab: string, query: string) => exportRoute.GET(new NextRequest(`http://localhost/api/admin/insights/${tab}/export?${query}`), { params: Promise.resolve({ tab }) });
  it("an IT admin downloads, with the Admin area and the tab's own page key; the rows are the page's", async () => {
    state.user = { id: p.admin.id, roles: p.admin.roles, modules: ["APPROVAL"], name: p.admin.name };
    state.calls = [];
    const response = await get("raisers", `kind=table&format=csv&type=${workflowId}`);
    expect(response.status).toBe(200);
    expect(state.calls).toEqual([{ area: "admin", page: "admin.dashboards" }]);
    const text = await response.text();
    expect(text).toContain("A17 Raiser A");
    expect(text).not.toContain("A17 binned");
    state.calls = [];
    expect((await get("summary", `kind=overdue&type=${workflowId}`)).status).toBe(200);
    expect(state.calls[0]).toEqual({ area: "admin", page: "admin.insights" });
    state.calls = [];
    expect((await get("ai", "kind=departments&period=today")).status).toBe(200);
    expect(state.calls[0]).toEqual({ area: "admin", page: "admin.ai_analytics" });
    const [[audit]] = await db().query<RowDataPacket[]>("SELECT entity_id FROM audit_logs WHERE actor_user_id = ? AND action = 'ANALYTICS_EXPORTED' ORDER BY id DESC LIMIT 1", [p.admin.id]);
    expect(audit?.entity_id).toBe("admin:ai:departments");
  });
  it("a plain user gets 404; an unknown tab or kind is 404", async () => {
    state.user = { id: p.plain.id, roles: p.plain.roles, modules: ["APPROVAL"], name: p.plain.name };
    expect((await get("workload", "kind=people")).status).toBe(404);
    expect((await get("ai", "kind=people")).status).toBe(404);
    state.user = { id: p.admin.id, roles: p.admin.roles, modules: ["APPROVAL"], name: p.admin.name };
    expect((await get("nope", "kind=table")).status).toBe(404);
    expect((await get("utilisation", "kind=everything")).status).toBe(404);
    state.user = null;
    expect((await get("summary", "kind=overdue")).status).toBe(404);
  });
});
