import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { NextRequest } from "next/server";
import { getDbPool } from "@/lib/db/client";
import { createWorkflow, decideTask, publishVersion, submitRequest, type Actor } from "@/server/approvals/service";
import type { ModuleCode } from "@/types/auth";
import type { Viewer } from "@/server/analytics/scope";
import { createDepartment, createUser, pendingTaskKey } from "./helpers";

// v1.104.0 (D-569..D-575; governance D-432 §4.1, §5.2): Executive Intelligence
// on real MySQL. Every loader, the export route and the layout action are
// called directly (no UI):
//  - every Executive figure EQUALS the module's own figure for the same scope,
//    period and comparison (Approval, Task, Information, Meeting, Ticket
//    Analytics loaders), and the module register total (no second calculation);
//  - department rows = the module register total with that department filter;
//  - a trend month = the module figure for that month;
//  - Management Attention: the v1.100 collector's records, scoped by the owner
//    (My team = the whole reporting line, D-538), Super Admin bin excluded,
//    Management-only meetings hidden from people not on them, a forged scope
//    never widens it, the export route gives the same rows;
//  - the widget layout saves for management users only, with a version conflict.
//
//   top ← mid ← leaf   (top and leaf in department D; hod heads D)    outsider (department E)
const state = vi.hoisted(() => ({ user: null as null | { id: number; roles: readonly string[]; modules: readonly ModuleCode[]; name: string } }));
vi.mock("@/server/authorization/guards", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/authorization/guards")>()),
  requireApiArea: async () => {
    if (!state.user) throw new Error("UNAUTHENTICATED");
    return { user: state.user, sessionId: "test" };
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/server/settings/features", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/server/settings/features")>()), canExport: async () => true, featureOn: async () => true }));

const exec = await import("@/server/analytics/modules/executive/data");
const approvals = await import("@/server/analytics/modules/approvals/data");
const tasks = await import("@/server/analytics/modules/tasks/data");
const info = await import("@/server/analytics/modules/information/data");
const meetings = await import("@/server/analytics/modules/meetings/data");
const tickets = await import("@/server/analytics/modules/tickets/data");
const { saveExecutiveLayout, executiveLayoutFor } = await import("@/server/analytics/modules/executive/layout");
const { executiveLayoutAction } = await import("@/app/users/analytics-actions");
const sharedExport = await import("@/app/api/analytics/[module]/export/route");

const db = () => getDbPool();
const tag = Date.now().toString(36).toUpperCase();
let seq = 0;
const p = {} as Record<"admin" | "hod" | "top" | "mid" | "leaf" | "outsider", Actor & { name: string }>;
const dept = { d: 0, e: 0 };
const ids: Record<string, number> = {};
let workflowId = 0;
let versionId = 0;
const ALL_MODULES: ModuleCode[] = ["APPROVAL", "TASK", "PROJECT", "INFORMATION", "MEETING", "TICKET"];
const viewerOf = (who: Actor): Viewer => ({ id: who.id, roles: who.roles });
const RAW = { period: "30d" };

async function task(name: string, assignee: number, fields: { status?: string; due?: number | null; created?: number; completed?: number | null; deleted?: boolean } = {}): Promise<number> {
  seq += 1;
  const at = (hours: number | null | undefined) => (hours === null || hours === undefined ? null : new Date(Date.now() + hours * 3_600_000));
  const [result] = await db().query<ResultSetHeader>(
    `INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, due_at, form_data_json, created_at, completed_at, deleted_at)
     VALUES (?, ?, ?, 'HIGH', ?, ?, ?, ?, ?, JSON_OBJECT(), ?, ?, ?)`,
    [`E14-${tag}-${seq}`.slice(0, 30), versionId, `V1104 ${name}`, fields.status ?? "OPEN", p.admin.id, assignee, p.admin.id, at(fields.due), at(fields.created ?? -2), at(fields.completed), fields.deleted ? new Date() : null],
  );
  ids[name] = result.insertId;
  return result.insertId;
}
async function meeting(name: string, owner: number, confidential: boolean): Promise<number> {
  seq += 1;
  const end = new Date(Date.now() - 5 * 3_600_000);
  const [result] = await db().query<ResultSetHeader>(
    "INSERT INTO meetings (meeting_no, title, type_id, owner_id, coordinator_id, confidentiality, status, scheduled_start, scheduled_end, created_by) VALUES (?, ?, 1, ?, ?, ?, 'SCHEDULED', ?, ?, ?)",
    [`E14-${tag}-${seq}`.slice(0, 30), `V1104 ${name}`, owner, owner, confidential ? "MANAGEMENT" : "GENERAL", new Date(end.getTime() - 3_600_000), end, p.admin.id],
  );
  ids[name] = result.insertId;
  return result.insertId;
}
async function raise(who: Actor, title: string): Promise<number> {
  const result = await submitRequest({ workflowId, title, fields: { amount: "1" } }, who);
  if (!result.ok) throw new Error(result.message);
  return result.value.requestId;
}

beforeAll(async () => {
  const actor = (id: number, name: string, roles: Actor["roles"] = ["USER"]) => ({ id, name, roles });
  p.admin = actor(await createUser({ name: "E14 Admin", roles: ["USER", "IT_ADMIN"] }), "E14 Admin", ["USER", "IT_ADMIN"]);
  p.hod = actor(await createUser({ name: "E14 HOD" }), "E14 HOD");
  dept.d = await createDepartment(p.hod.id);
  dept.e = await createDepartment(null);
  p.top = actor(await createUser({ name: "E14 Top", departmentId: dept.d }), "E14 Top");
  p.mid = actor(await createUser({ name: "E14 Mid", managerId: p.top.id }), "E14 Mid");
  p.leaf = actor(await createUser({ name: "E14 Leaf", managerId: p.mid.id, departmentId: dept.d }), "E14 Leaf");
  p.outsider = actor(await createUser({ name: "E14 Outsider", departmentId: dept.e }), "E14 Outsider");

  const [type] = await db().query<ResultSetHeader>("INSERT INTO module_types (module, code, name, active, created_by) VALUES ('TASK', ?, 'V1104 type', TRUE, ?)", [`E14_${tag}`, p.admin.id]);
  const [version] = await db().query<ResultSetHeader>("INSERT INTO module_type_versions (type_id, version_no, status, form_json, settings_json, created_by) VALUES (?, 1, 'PUBLISHED', JSON_ARRAY(), JSON_OBJECT(), ?)", [type.insertId, p.admin.id]);
  versionId = version.insertId;

  await task("leaf-overdue", p.leaf.id, { due: -50 }); // 2+ days late
  await task("mid-overdue", p.mid.id, { due: -3 });
  await task("top-open", p.top.id, { due: 72 });
  await task("top-done", p.top.id, { status: "COMPLETED", created: -40, due: 10, completed: -1 });
  await task("outsider-overdue", p.outsider.id, { due: -24 * 40 }); // over 30 days late
  await task("leaf-binned", p.leaf.id, { due: -10, deleted: true }); // Super Admin bin: never counted

  const created = await createWorkflow(
    {
      code: `E14_${tag}`,
      name: `V1104 type ${tag}`,
      kind: "PREDEFINED",
      requestPrefix: "EX",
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
  ids.approved = await raise(p.leaf, "E14 approved");
  const decided = await decideTask({ requestId: ids.approved, taskKey: await pendingTaskKey(ids.approved, p.hod.id), decision: "APPROVE" }, p.hod);
  if (!decided.ok) throw new Error(decided.message);
  ids.waiting = await raise(p.top, "E14 waiting");
  ids.outsiderRequest = await raise(p.outsider, "E14 outsider");
  // The HOD's step on "waiting" is past its response time: an overdue approval owned by the HOD.
  await db().query("UPDATE approval_tasks SET due_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 DAY) WHERE request_id = ? AND status = 'PENDING'", [ids.waiting]);

  // Meetings not conducted after their end (owned by leaf): one general, one Management-only.
  await meeting("leaf-general", p.leaf.id, false);
  await meeting("leaf-confidential", p.leaf.id, true);
}, 180_000);

afterAll(async () => {
  // Leave nothing overdue behind for later files' figures.
  await db().query("UPDATE tasks SET deleted_at = UTC_TIMESTAMP() WHERE task_no LIKE ?", [`E14-${tag}-%`]);
  await db().query("UPDATE meetings SET deleted_at = UTC_TIMESTAMP() WHERE meeting_no LIKE ?", [`E14-${tag}-%`]);
  await db().query("UPDATE approval_requests r JOIN workflow_versions v ON v.id = r.workflow_version_id SET r.deleted_at = UTC_TIMESTAMP() WHERE v.workflow_id = ?", [workflowId]);
});

const ctx = (who: Actor, extra: Record<string, string> = {}) => exec.executiveContext(viewerOf(who), { ...RAW, ...extra });

describe("Executive figures = the module figures for the same filters (no second calculation)", () => {
  const cases: [string, () => Actor, Record<string, string>][] = [
    ["Admin, Whole organisation", () => p.admin, { scope: "ORGANISATION" }],
    ["HOD, My department", () => p.hod, { scope: "DEPARTMENT" }],
    ["top, My team (two levels)", () => p.top, { scope: "TEAM" }],
    ["mid, My team", () => p.mid, { scope: "TEAM" }],
    ["leaf, My requests", () => p.leaf, { scope: "MINE" }],
    ["outsider, Last 90 days, compared with last year", () => p.outsider, { period: "90d", compare: "LAST_YEAR" }],
  ];
  for (const [label, who, extra] of cases) {
    it(label, async () => {
      const context = await ctx(who(), extra);
      const data = await exec.loadExecutiveOverview(context);
      const raw = { ...RAW, ...extra };
      const viewer = viewerOf(who());
      // Approvals
      const ac = await approvals.approvalContext(viewer, raw);
      expect(ac.scope.kind).toBe(context.scope.kind);
      const ao = await approvals.loadOverview(ac);
      const a = data.approvals!.overview;
      expect({ raised: a.kpis.raised, approved: a.kpis.approved, rejected: a.kpis.rejected, open: a.now.openRequests, overdue: a.now.overdueRequests, rate: a.cohort.completionRate, rateBefore: a.cohortBefore.completionRate, before: a.kpisBefore.raised }).toEqual({
        raised: ao.kpis.raised,
        approved: ao.kpis.approved,
        rejected: ao.kpis.rejected,
        open: ao.now.openRequests,
        overdue: ao.now.overdueRequests,
        rate: ao.cohort.completionRate,
        rateBefore: ao.cohortBefore.completionRate,
        before: ao.kpisBefore.raised,
      });
      const approvalTotal = async (view: string) => (await approvals.loadRegister(await approvals.approvalContext(viewer, { ...raw, tab: "register", view }))).page.total;
      expect(await approvalTotal("raised")).toBe(a.kpis.raised);
      expect(await approvalTotal("decided")).toBe(a.kpis.approved + a.kpis.rejected);
      expect(await approvalTotal("open")).toBe(a.now.openRequests);
      expect(await approvalTotal("overdue")).toBe(a.now.overdueRequests);
      // Tasks
      const to = await tasks.loadOverview(await tasks.taskBoardContext(viewer, raw));
      const t = data.tasks!;
      expect({ created: t.now.createdInPeriod, completed: t.now.completedInPeriod, open: t.open, overdue: t.now.overdue, rate: t.now.completionRate, before: t.then.createdInPeriod }).toEqual({
        created: to.now.createdInPeriod,
        completed: to.now.completedInPeriod,
        open: to.open,
        overdue: to.now.overdue,
        rate: to.now.completionRate,
        before: to.then.createdInPeriod,
      });
      const taskTotal = async (view: string) => (await tasks.loadRegister(await tasks.taskBoardContext(viewer, { ...raw, tab: "register", view }))).page.total;
      for (const [view, value] of [["created", t.now.createdInPeriod], ["completed", t.now.completedInPeriod], ["open", t.open], ["overdue", t.now.overdue]] as const) expect(await taskTotal(view), `task ${view}`).toBe(value);
      // Information, Meetings, Tickets
      const io = await info.loadOverview(await info.infoBoardContext(viewer, raw));
      expect({ published: data.information!.now.published, pending: data.information!.recipients.pending }).toEqual({ published: io.now.published, pending: io.recipients.pending });
      const mo = await meetings.loadOverview(await meetings.meetingBoardContext(viewer, raw));
      expect({ scheduled: data.meetings!.overview.now.scheduled, held: data.meetings!.overview.now.held }).toEqual({ scheduled: mo.now.scheduled, held: mo.now.held });
      const ko = await tickets.loadOverview(await tickets.ticketBoardContext(viewer, raw));
      expect({ raised: data.tickets!.now.raised, completed: data.tickets!.now.completed, open: data.tickets!.openNow, overdue: data.tickets!.overdueNow }).toEqual({ raised: ko.now.raised, completed: ko.now.completed, open: ko.openNow, overdue: ko.overdueNow });
    });
  }

  it("the seeded records are counted where they belong (bin excluded)", async () => {
    const top = await exec.loadExecutiveOverview(await ctx(p.top, { scope: "TEAM" }));
    expect(top.tasks!.now.overdue).toBeGreaterThanOrEqual(2); // leaf + mid, never the binned one or the outsider's
    const leaf = await exec.loadExecutiveOverview(await ctx(p.leaf, { scope: "TEAM" }));
    expect(leaf.tasks!.now.overdue).toBe(1); // leaf-overdue only; leaf-binned is in the bin
    expect(top.departments).toBeNull(); // departments only in Whole organisation / My department(s)
  });
});

describe("Department rows = the module register with that department", () => {
  it("Whole organisation: every count of departments D and E", async () => {
    const context = await ctx(p.admin, { scope: "ORGANISATION" });
    const rows = (await exec.loadDepartmentRows(context))!;
    const viewer = viewerOf(p.admin);
    for (const id of [dept.d, dept.e]) {
      const row = rows.find((item) => item.id === id)!;
      expect(row, `department ${id}`).toBeDefined();
      for (const [view, value] of [["created", row.tasks!.created], ["completed", row.tasks!.completed], ["open", row.tasks!.open], ["overdue", row.tasks!.overdue]] as const) {
        expect((await tasks.loadRegister(await tasks.taskBoardContext(viewer, { ...RAW, scope: "ORGANISATION", tab: "register", view, dept: String(id) }))).page.total, `tasks ${view} ${id}`).toBe(value);
      }
      for (const [view, value] of [["raised", row.requests!.raised], ["decided", row.requests!.decided], ["open", row.requests!.open], ["overdue", row.requests!.overdue]] as const) {
        expect((await approvals.loadRegister(await approvals.approvalContext(viewer, { ...RAW, scope: "ORGANISATION", tab: "register", view, department: String(id) }))).page.total, `requests ${view} ${id}`).toBe(value);
      }
      const cohort = await approvals.loadOverview(await approvals.approvalContext(viewer, { ...RAW, scope: "ORGANISATION", department: String(id) }));
      expect(row.requests!.completionRate).toBe(cohort.cohort.completionRate);
      const board = await tasks.loadOverview(await tasks.taskBoardContext(viewer, { ...RAW, scope: "ORGANISATION", dept: String(id) }));
      expect(row.tasks!.completionRate).toBe(board.now.completionRate);
    }
    const d = rows.find((item) => item.id === dept.d)!;
    expect(d.tasks!.overdue).toBe(1); // leaf-overdue (the binned one never counts; mid has no department)
    expect(d.requests!.raised).toBe(2); // leaf's and top's
  });

  it("My department: only the HOD's departments; other views have no department rows", async () => {
    const rows = (await exec.loadDepartmentRows(await ctx(p.hod, { scope: "DEPARTMENT" })))!;
    expect(rows.map((row) => row.id)).toEqual([dept.d]);
    expect(await exec.loadDepartmentRows(await ctx(p.top, { scope: "TEAM" }))).toBeNull();
    // A forged department to expand outside the HOD's own gives nobody.
    expect(await exec.loadDepartmentPeople(await ctx(p.hod, { scope: "DEPARTMENT" }), dept.e)).toEqual([]);
    const people = await exec.loadDepartmentPeople(await ctx(p.hod, { scope: "DEPARTMENT" }), dept.d);
    expect(people.map((row) => row.id).sort()).toEqual([p.leaf.id, p.top.id].sort());
  });
});

describe("Executive Trends = the module figure for each month", () => {
  it("the latest month of each series equals the module loaders for that month", async () => {
    const context = await ctx(p.admin, { scope: "ORGANISATION" });
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const trends = await exec.loadExecutiveTrends(context, today);
    expect(trends.months).toHaveLength(12);
    const month = trends.months[11]!;
    const raw = { scope: "ORGANISATION", period: "custom", from: `${month}-01`, to: today };
    const viewer = viewerOf(p.admin);
    const series = (key: string) => trends.series.find((item) => item.key === key)!;
    const ao = await approvals.loadOverview(await approvals.approvalContext(viewer, raw));
    expect(series("approvals").created[11]!.value).toBe(ao.kpis.raised);
    expect(series("approvals").completed![11]!.value).toBe(ao.kpis.approved + ao.kpis.rejected);
    const to = await tasks.loadOverview(await tasks.taskBoardContext(viewer, raw));
    expect(series("tasks").created[11]!.value).toBe(to.now.createdInPeriod);
    expect(series("tasks").completed![11]!.value).toBe(to.now.completedInPeriod);
    // The task backlog now (this month's end is now) = the tasks open now.
    expect(trends.backlog.tasks![11]!.value).toBe(to.open);
    // Months before a module's first record are "not enough history" (null), never 0.
    const first = series("tickets").created.findIndex((point) => point.value !== null);
    expect(series("tickets").created.slice(0, Math.max(0, first)).every((point) => point.value === null)).toBe(true);
  });
});

describe("Management Attention (the v1.100 collector, scoped by the owner)", () => {
  const keys = async (who: Actor, extra: Record<string, string> = {}) => (await exec.loadAttention(await ctx(who, { tab: "attention", ...extra }), 100, 1)).rows.map((row) => row.key);

  it("My team sees the whole reporting line's overdue records, nobody else's; the bin never counts", async () => {
    const top = await keys(p.top, { scope: "TEAM" });
    expect(top).toEqual(expect.arrayContaining([`TASK:${ids["leaf-overdue"]}`, `TASK:${ids["mid-overdue"]}`, `MEETING:${ids["leaf-general"]}`]));
    expect(top).not.toContain(`TASK:${ids["outsider-overdue"]}`);
    expect(top).not.toContain(`TASK:${ids["leaf-binned"]}`);
    const leaf = await keys(p.leaf, { scope: "TEAM" });
    expect(leaf).toContain(`TASK:${ids["leaf-overdue"]}`);
    expect(leaf).not.toContain(`TASK:${ids["mid-overdue"]}`);
  });

  it("a forged scope never widens it; Whole organisation sees everyone", async () => {
    const forged = await exec.executiveContext(viewerOf(p.top), { ...RAW, scope: "ORGANISATION", tab: "attention" });
    expect(forged.scope.kind).not.toBe("ORGANISATION");
    expect((await exec.loadAttention(forged, 100, 1)).rows.map((row) => row.key)).not.toContain(`TASK:${ids["outsider-overdue"]}`);
    const all = await keys(p.admin, { scope: "ORGANISATION" });
    expect(all).toEqual(expect.arrayContaining([`TASK:${ids["outsider-overdue"]}`, `TASK:${ids["leaf-overdue"]}`, `APPROVAL:${(await stepOf(ids.waiting!))}`]));
  });

  it("My department: the HOD's own overdue approval and the department's people", async () => {
    const hod = await keys(p.hod, { scope: "DEPARTMENT" });
    expect(hod).toContain(`TASK:${ids["leaf-overdue"]}`);
    expect(hod).not.toContain(`TASK:${ids["outsider-overdue"]}`);
    const own = await keys(p.hod, { scope: "MINE" });
    expect(own).toContain(`APPROVAL:${await stepOf(ids.waiting!)}`);
  });

  it("Management-only meetings stay hidden from people not on them; IT sees them", async () => {
    const top = await keys(p.top, { scope: "TEAM" });
    expect(top).toContain(`MEETING:${ids["leaf-general"]}`);
    expect(top).not.toContain(`MEETING:${ids["leaf-confidential"]}`);
    expect(await keys(p.leaf, { scope: "MINE" })).toContain(`MEETING:${ids["leaf-confidential"]}`); // the owner is on it
    expect(await keys(p.admin, { scope: "ORGANISATION" })).toContain(`MEETING:${ids["leaf-confidential"]}`);
  });

  it("rows carry the owner, the owner's department, the delay and the record's own link", async () => {
    const data = await exec.loadAttention(await ctx(p.admin, { scope: "ORGANISATION", tab: "attention" }), 100, 1);
    const leafRow = (await exec.attentionRows(await ctx(p.admin, { scope: "ORGANISATION" }))).find((row) => row.key === `TASK:${ids["leaf-overdue"]}`)!;
    expect(leafRow.owner).toBe("E14 Leaf");
    expect(leafRow.path).toBe(`/users/tasks/${ids["leaf-overdue"]}`);
    expect(leafRow.delayDays).toBeGreaterThanOrEqual(2);
    expect(leafRow.ageDays).toBeLessThanOrEqual(1);
    const outsider = (await exec.attentionRows(await ctx(p.admin, { scope: "ORGANISATION" }))).find((row) => row.key === `TASK:${ids["outsider-overdue"]}`)!;
    expect(outsider.delay).toBe("over30");
    expect(data.all.total).toBe(data.shown);
  });

  it("filters, search and paging: every record once, in a stable order", async () => {
    const all = await exec.attentionRows(await ctx(p.admin, { scope: "ORGANISATION" }));
    const tasksOnly = await exec.loadAttention(await ctx(p.admin, { scope: "ORGANISATION", amod: "TASKS" }), 100, 1);
    expect(tasksOnly.shown).toBe(all.filter((row) => row.module === "TASKS").length);
    const searched = await exec.loadAttention(await ctx(p.admin, { scope: "ORGANISATION", q: "V1104 leaf-overdue" }), 100, 1);
    expect(searched.rows.map((row) => row.key)).toEqual([`TASK:${ids["leaf-overdue"]}`]);
    for (const sort of ["delay", "owner", "module"]) {
      for (const dir of ["asc", "desc"]) {
        const seen: string[] = [];
        const first = await exec.loadAttention(await ctx(p.admin, { scope: "ORGANISATION", sort, dir }), 10, 1);
        for (let page = 1; page <= first.page.pages; page += 1) seen.push(...(await exec.loadAttention(await ctx(p.admin, { scope: "ORGANISATION", sort, dir }), 10, page)).rows.map((row) => row.key));
        expect(new Set(seen).size, `${sort} ${dir}`).toBe(all.length);
        expect(seen).toHaveLength(all.length);
      }
    }
  });
});

async function stepOf(requestId: number): Promise<number> {
  const [rows] = await db().query<RowDataPacket[]>("SELECT id FROM approval_tasks WHERE request_id = ? AND status = 'PENDING' ORDER BY id DESC LIMIT 1", [requestId]);
  return Number(rows[0]!.id);
}

describe("the export route, called directly (shared gate)", () => {
  const call = async (who: Actor & { name: string }, query: string) => {
    state.user = { id: who.id, roles: who.roles, modules: ALL_MODULES, name: who.name };
    return sharedExport.GET(new NextRequest(`http://localhost/api/analytics/executive/export?${query}`), { params: Promise.resolve({ module: "executive" }) });
  };

  it("attention: the team's rows only, audited; a forged scope never widens it", async () => {
    const response = await call(p.top, "kind=attention&scope=TEAM&format=csv");
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain("V1104 leaf-overdue");
    expect(text).toContain("Scope: My team");
    expect(text).not.toContain("V1104 outsider-overdue");
    expect(text).not.toContain("V1104 leaf-confidential");
    // Asking for the whole organisation falls back to a scope top has (never wider).
    const forged = await (await call(p.top, "kind=attention&scope=ORGANISATION&format=csv")).text();
    expect(forged).not.toContain("Whole organisation");
    expect(forged).not.toContain("V1104 outsider-overdue");
    const [[audit]] = await db().query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM audit_logs WHERE actor_user_id = ? AND action = 'ANALYTICS_EXPORTED' AND entity_id = 'analytics:executive:attention'", [p.top.id]);
    expect(Number(audit?.n)).toBeGreaterThanOrEqual(1);
  });

  it("departments: the rows of the Whole organisation table; nobody signed in = 404", async () => {
    const response = await call(p.admin, "kind=departments&scope=ORGANISATION&format=csv");
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Department performance");
    state.user = null;
    const denied = await sharedExport.GET(new NextRequest("http://localhost/api/analytics/executive/export?kind=attention"), { params: Promise.resolve({ module: "executive" }) });
    expect(denied.status).toBe(404);
  });
});

describe("saveable widget layout (home_layouts scope 'executive', no migration)", () => {
  it("a manager saves, reloads, and a stale version is a conflict", async () => {
    const top = viewerOf(p.top);
    await saveExecutiveLayout(top, { reset: true });
    const saved = await saveExecutiveLayout(top, { widgets: [{ kind: "backlog_trend", size: "full" }, { kind: "module_growth", size: "half" }], version: 0 });
    expect(saved.ok).toBe(true);
    expect(await executiveLayoutFor(top)).toEqual({ layout: [{ kind: "backlog_trend", size: "full" }, { kind: "module_growth", size: "half" }], version: 1 });
    const stale = await saveExecutiveLayout(top, { widgets: [], version: 0 });
    expect(stale).toMatchObject({ ok: false, conflict: true });
    const trends = await exec.loadExecutiveTrends(await ctx(p.top, { scope: "TEAM" }), new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10));
    expect(trends.layout.map((widget) => widget.kind)).toEqual(["backlog_trend", "module_growth"]);
    expect(trends.canSave).toBe(true);
    // The Home layouts of the same person are untouched (another scope).
    const [[home]] = await db().query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM home_layouts WHERE user_id = ? AND scope <> 'executive'", [p.top.id]);
    expect(Number(home?.n)).toBe(0);
  });

  it("someone without a management view can't save; an invalid layout is refused (server action called directly)", async () => {
    expect((await saveExecutiveLayout(viewerOf(p.leaf), { widgets: [], version: 0 })).ok).toBe(false);
    state.user = { id: p.top.id, roles: p.top.roles, modules: ALL_MODULES, name: p.top.name };
    const bad = await executiveLayoutAction({ widgets: [{ kind: "nonsense", size: "full" }], version: 1 });
    expect(bad.ok).toBe(false);
    const dup = await executiveLayoutAction({ widgets: [{ kind: "module_growth", size: "half" }, { kind: "module_growth", size: "full" }], version: 1 });
    expect(dup.ok).toBe(false);
    const ok = await executiveLayoutAction({ widgets: [{ kind: "monthly_activity", size: "full" }], version: 1 });
    expect(ok).toMatchObject({ ok: true, version: 2 });
    state.user = { id: p.leaf.id, roles: p.leaf.roles, modules: ALL_MODULES, name: p.leaf.name };
    expect((await executiveLayoutAction({ widgets: [], version: 0 })).ok).toBe(false);
    await saveExecutiveLayout(viewerOf(p.top), { reset: true });
    expect((await executiveLayoutFor(viewerOf(p.top))).version).toBe(0);
  });
});
