import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { NextRequest } from "next/server";
import { getDbPool } from "@/lib/db/client";
import type { ModuleCode } from "@/types/auth";
import type { Viewer } from "@/server/analytics/scope";
import { createDepartment, createUser } from "./helpers";

// v1.102.0 (D-547; governance D-432 §4.1, §5.2): Task Analytics against real
// MySQL. Every loader and the export are called directly (no UI):
//  - each Overview KPI = an independent SQL count = the Task Register's total;
//  - delivery figures (on time / late, reopened, blocked time) = the register / SQL;
//  - tasks in the Super Admin bin never count;
//  - My team = the whole reporting line (two levels), enforced on loaders,
//    registers and the export; a forged scope can't widen it;
//  - sorting is stable across pages (no task repeated or missing).
//
//   top ← mid ← leaf   (two levels below top);  outsider (nobody)
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/server/settings/features", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/server/settings/features")>()), canExport: async () => true }));

const { taskBoardContext, loadOverview, loadDelivery, loadRegister, loadWorkload, loadWorkloadMatrix } = await import("@/server/analytics/modules/tasks/data");
const { taskExporter } = await import("@/server/analytics/modules/tasks/export");
const { handleAnalyticsExport } = await import("@/server/analytics/core/export");

const db = () => getDbPool();
const tag = Date.now().toString(36).toUpperCase();
let seq = 0;
const p = {} as Record<"admin" | "top" | "mid" | "leaf" | "outsider", number>;
const admin = (): Viewer => ({ id: p.admin, roles: ["USER", "IT_ADMIN"] });
const user = (id: number): Viewer => ({ id, roles: ["USER"] });
const MODULES: ModuleCode[] = ["APPROVAL", "TASK", "INFORMATION", "MEETING", "TICKET"];
let versionId = 0;
let typeId = 0;
const ids: Record<string, number> = {};

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const [[row]] = await db().query<RowDataPacket[]>(sql, params);
  return Number(row?.n ?? 0);
}

// A task, its times given in hours from now (negative = past). UTC throughout.
async function task(name: string, assignee: number, fields: { status?: string; priority?: string; created?: number; due?: number | null; completed?: number | null; cancelled?: number | null; deleted?: boolean } = {}): Promise<number> {
  seq += 1;
  const at = (hours: number | null | undefined) => (hours === null || hours === undefined ? null : new Date(Date.now() + hours * 3_600_000));
  const [result] = await db().query<ResultSetHeader>(
    `INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, due_at, form_data_json, created_at, completed_at, cancelled_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, JSON_OBJECT(), ?, ?, ?, ?)`,
    [`T12-${tag}-${seq}`.slice(0, 30), versionId, `V1102 ${name}`, fields.priority ?? "NORMAL", fields.status ?? "OPEN", p.admin, assignee, p.admin, at(fields.due), at(fields.created ?? -2), at(fields.completed), at(fields.cancelled), fields.deleted ? new Date() : null],
  );
  ids[name] = result.insertId;
  return result.insertId;
}
async function event(taskId: number, type: string, hoursAgo: number, extra: { from?: string; to?: string; payload?: unknown } = {}) {
  await db().query("INSERT INTO task_events (task_id, actor_id, event_type, from_status, to_status, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [taskId, p.admin, type, extra.from ?? null, extra.to ?? null, extra.payload ? JSON.stringify(extra.payload) : null, new Date(Date.now() - hoursAgo * 3_600_000)]);
}

beforeAll(async () => {
  p.admin = await createUser({ name: "T12 Admin", roles: ["USER", "IT_ADMIN"] });
  const department = await createDepartment(null);
  p.top = await createUser({ name: "T12 Top", departmentId: department });
  p.mid = await createUser({ name: "T12 Mid", managerId: p.top });
  p.leaf = await createUser({ name: "T12 Leaf", managerId: p.mid, departmentId: department });
  p.outsider = await createUser({ name: "T12 Outsider" });
  const [type] = await db().query<ResultSetHeader>("INSERT INTO module_types (module, code, name, active, created_by) VALUES ('TASK', ?, 'V1102 type', TRUE, ?)", [`T12_${tag}`, p.admin]);
  typeId = type.insertId;
  const [version] = await db().query<ResultSetHeader>("INSERT INTO module_type_versions (type_id, version_no, status, form_json, settings_json, created_by) VALUES (?, 1, 'PUBLISHED', JSON_ARRAY(), JSON_OBJECT(), ?)", [typeId, p.admin]);
  versionId = version.insertId;

  await task("top-open", p.top, { due: 48 });
  await task("top-overdue", p.top, { due: -1, priority: "URGENT" });
  await task("mid-progress", p.mid, { status: "IN_PROGRESS", due: 1 });
  await task("mid-ontime", p.mid, { status: "COMPLETED", created: -30, due: -5, completed: -6 });
  await task("leaf-late", p.leaf, { status: "COMPLETED", created: -30, due: -10, completed: -3, priority: "HIGH" });
  await task("leaf-blocked", p.leaf, { status: "BLOCKED", due: null });
  await task("leaf-cancelled", p.leaf, { status: "CANCELLED", cancelled: -1 });
  await task("outsider-open", p.outsider, { due: -2, priority: "URGENT" });
  await task("leaf-binned", p.leaf, { due: -1, deleted: true }); // Super Admin bin: never counted
  for (let i = 0; i < 23; i += 1) await task(`bulk-${i}`, p.outsider, { priority: i % 2 ? "LOW" : "NORMAL", due: 24 + i });

  // Reopened twice (one task), a due-date change, a finished blocked spell of 6 hours.
  await event(ids["mid-ontime"]!, "REOPEN", 20, { from: "COMPLETED", to: "OPEN" });
  await event(ids["mid-ontime"]!, "REOPEN", 10, { from: "COMPLETED", to: "OPEN" });
  await event(ids["top-open"]!, "EDIT", 3, { payload: { dueChanged: true, before: { dueAt: "2026-01-01T00:00:00Z" }, after: { dueAt: "2027-01-01T00:00:00Z" } } });
  await event(ids["leaf-late"]!, "BLOCK", 10, { from: "IN_PROGRESS", to: "BLOCKED" });
  await event(ids["leaf-late"]!, "UNBLOCK", 4, { from: "BLOCKED", to: "IN_PROGRESS" });
  await event(ids["leaf-binned"]!, "REOPEN", 1, { from: "COMPLETED", to: "OPEN" });
  // A project for the register's project column.
  const [project] = await db().query<ResultSetHeader>("INSERT INTO projects (name, owner_id, created_by) VALUES (?, ?, ?)", [`V1102 project ${tag}`, p.admin, p.admin]);
  const [section] = await db().query<ResultSetHeader>("INSERT INTO project_sections (project_id, name, created_by) VALUES (?, 'Main', ?)", [project.insertId, p.admin]);
  await db().query("INSERT INTO task_projects (task_id, project_id, section_id, added_by) VALUES (?, ?, ?, ?)", [ids["top-open"], project.insertId, section.insertId, p.admin]);
}, 120_000);

const LIVE = "FROM tasks t WHERE t.deleted_at IS NULL";
const OPEN = "t.status IN ('OPEN', 'IN_PROGRESS', 'BLOCKED')";
const total = async (viewer: Viewer, raw: Record<string, string>) => (await loadRegister(await taskBoardContext(viewer, { period: "30d", tab: "register", ...raw }))).page.total;

describe("Overview KPI = independent SQL = register total (whole organisation)", () => {
  it("every KPI and its register agree", async () => {
    const context = await taskBoardContext(admin(), { period: "30d", scope: "ORGANISATION" });
    expect(context.scope.kind).toBe("ORGANISATION");
    const data = await loadOverview(context);
    const { from, to } = context;
    const sql = {
      created: await count(`SELECT COUNT(*) AS n ${LIVE} AND t.created_at >= ? AND t.created_at < ?`, [from, to]),
      completed: await count(`SELECT COUNT(*) AS n ${LIVE} AND t.status = 'COMPLETED' AND t.completed_at >= ? AND t.completed_at < ?`, [from, to]),
      open: await count(`SELECT COUNT(*) AS n ${LIVE} AND ${OPEN}`),
      overdue: await count(`SELECT COUNT(*) AS n ${LIVE} AND ${OPEN} AND t.due_at < UTC_TIMESTAMP()`),
      due_today: await count(`SELECT COUNT(*) AS n ${LIVE} AND ${OPEN} AND DATE(DATE_ADD(t.due_at, INTERVAL 330 MINUTE)) = DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 330 MINUTE))`),
      due_week: await count(`SELECT COUNT(*) AS n ${LIVE} AND ${OPEN} AND t.due_at >= UTC_TIMESTAMP() AND t.due_at < DATE_ADD(UTC_TIMESTAMP(), INTERVAL 7 DAY)`),
      cancelled: await count(`SELECT COUNT(*) AS n ${LIVE} AND t.created_at >= ? AND t.created_at < ? AND t.status = 'CANCELLED'`, [from, to]),
      blocked: await count(`SELECT COUNT(*) AS n ${LIVE} AND t.status = 'BLOCKED'`),
      reopened: await count(`SELECT COUNT(DISTINCT e.task_id) AS n FROM task_events e JOIN tasks t ON t.id = e.task_id WHERE t.deleted_at IS NULL AND e.event_type = 'REOPEN' AND e.created_at >= ? AND e.created_at < ?`, [from, to]),
    };
    const kpi = { created: data.now.createdInPeriod, completed: data.now.completedInPeriod, open: data.open, overdue: data.now.overdue, due_today: data.now.dueToday, due_week: data.now.dueWeek, cancelled: Math.round(((data.now.cancellationRate ?? 0) * data.now.createdInPeriod) / 100), blocked: data.now.blocked.count, reopened: data.reopenedTasks };
    for (const view of Object.keys(sql) as (keyof typeof sql)[]) {
      expect(kpi[view], `KPI ${view}`).toBe(sql[view]);
      expect(await total(admin(), { scope: "ORGANISATION", view }), `register ${view}`).toBe(sql[view]);
    }
    expect(sql.open).toBeGreaterThanOrEqual(28); // the open tasks seeded above (the binned one excluded)
    expect(sql.reopened).toBeGreaterThanOrEqual(1);
  });

  it("filters narrow the KPI and the register alike (priority, task type, department, assignee)", async () => {
    const urgent = await loadOverview(await taskBoardContext(admin(), { period: "30d", scope: "ORGANISATION", prio: "URGENT", ttype: String(typeId) }));
    expect(urgent.now.overdue).toBe(2); // top-overdue + outsider-open
    expect(await total(admin(), { scope: "ORGANISATION", prio: "URGENT", ttype: String(typeId), view: "overdue" })).toBe(2);
    const leaf = await loadOverview(await taskBoardContext(admin(), { period: "30d", scope: "ORGANISATION", assignee: String(p.leaf) }));
    expect(leaf.open).toBe(1); // blocked; the binned one never counts
    expect(await total(admin(), { scope: "ORGANISATION", assignee: String(p.leaf), view: "all" })).toBe(3);
  });

  it("tasks in the Super Admin bin never count anywhere", async () => {
    const all = await loadRegister(await taskBoardContext(admin(), { period: "30d", scope: "ORGANISATION", tab: "register", view: "all", size: "100", q: "V1102 leaf" }));
    expect(all.rows.map((row) => row.id)).not.toContain(ids["leaf-binned"]);
    expect(all.page.total).toBe(3);
    expect(await total(admin(), { scope: "ORGANISATION", view: "reopened", assignee: String(p.leaf) })).toBe(0);
  });
});

describe("Delivery Performance", () => {
  it("on time / late, reopened (distinct), due-date changes and blocked time match the records", async () => {
    const context = await taskBoardContext(admin(), { period: "30d", scope: "ORGANISATION", ttype: String(typeId) });
    const data = await loadDelivery(context);
    expect(data.now.delivery.onTime).toBe(1);
    expect(data.now.delivery.late).toBe(1);
    expect(await total(admin(), { scope: "ORGANISATION", ttype: String(typeId), view: "completed", timely: "on_time" })).toBe(1);
    expect(await total(admin(), { scope: "ORGANISATION", ttype: String(typeId), view: "completed", timely: "late" })).toBe(1);
    expect(data.history.dueChanges).toBe(1);
    expect(data.history.blockedIntervals).toBe(1);
    expect(data.history.blockedAvgHours).toBeCloseTo(6, 1);
    const reopened = await loadOverview(context);
    expect(reopened.reopenedTasks).toBe(1); // reopened twice, one task
    expect(reopened.now.reopened).toBe(2); // the existing figure counts the events
    expect(data.history.trend.points.reduce((sum, point) => sum + point.onTime + point.late, 0)).toBe(2);
  });
});

describe("My team = the whole reporting line (D-538), on the server", () => {
  const people = (rows: { assignee: string }[]) => [...new Set(rows.map((row) => row.assignee))].sort();
  it("top sees top, mid and leaf (two levels); mid sees mid and leaf; leaf sees only leaf", async () => {
    const register = async (viewer: Viewer) => (await loadRegister(await taskBoardContext(viewer, { period: "30d", scope: "TEAM", tab: "register", view: "all", size: "100" }))).rows;
    expect(people(await register(user(p.top)))).toEqual(["T12 Leaf", "T12 Mid", "T12 Top"]);
    expect(people(await register(user(p.mid)))).toEqual(["T12 Leaf", "T12 Mid"]);
    expect(people(await register(user(p.leaf)))).toEqual(["T12 Leaf"]);
    const team = await loadOverview(await taskBoardContext(user(p.top), { period: "30d", scope: "TEAM" }));
    expect(team.open).toBe(4); // top-open, top-overdue, mid-progress, leaf-blocked
    const workload = await loadWorkload(await taskBoardContext(user(p.top), { period: "30d", scope: "TEAM", tab: "workload" }));
    expect(workload.matrix.rows.map((row) => row.name).sort()).toEqual(["T12 Leaf", "T12 Mid", "T12 Top"]);
    const leaf = workload.matrix.rows.find((row) => row.name === "T12 Leaf")!;
    expect(leaf).toMatchObject({ open: 1, completed: 1, blocked: 1, assigned: 2, completionRate: 50 });
  });

  it("a forged scope or filter can't widen it", async () => {
    const forged = await taskBoardContext(user(p.outsider), { period: "30d", scope: "ORGANISATION" });
    expect(forged.scope.kind).not.toBe("ORGANISATION");
    const rows = (await loadRegister({ ...forged, query: { ...forged.query, view: "all", size: 100 } })).rows;
    expect(rows.every((row) => row.assignee === "T12 Outsider")).toBe(true);
    // Asking for another person's tasks by filter only narrows the own scope: nothing.
    expect(await total(user(p.leaf), { scope: "TEAM", view: "all", assignee: String(p.top) })).toBe(0);
    const matrix = await loadWorkloadMatrix(await taskBoardContext(user(p.mid), { period: "30d", scope: "TEAM", tab: "workload" }));
    expect(matrix.rows.map((row) => row.name).sort()).toEqual(["T12 Leaf", "T12 Mid"]);
  });

  it("the export, called directly, keeps the scope (and audits)", async () => {
    const session = { user: { id: p.mid, roles: ["USER"] as readonly string[], modules: MODULES as readonly ModuleCode[], name: "T12 Mid" }, sessionId: "test" } as unknown as Parameters<typeof handleAnalyticsExport>[3];
    const response = await handleAnalyticsExport(new NextRequest("http://localhost/api/analytics/tasks/export?kind=register&format=csv&scope=TEAM&period=30d&view=all"), "tasks", { tasks: taskExporter }, session);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain("V1102 mid-progress");
    expect(text).toContain("V1102 leaf-late");
    expect(text).not.toContain("V1102 top-open");
    expect(text).not.toContain("V1102 outsider-open");
    expect(text).not.toContain("V1102 leaf-binned");
    const forged = await handleAnalyticsExport(new NextRequest("http://localhost/api/analytics/tasks/export?kind=register&format=csv&scope=ORGANISATION&period=30d&view=all"), "tasks", { tasks: taskExporter }, session);
    const forgedText = await forged.text();
    expect(forgedText).not.toContain("V1102 outsider-open");
    const workload = await handleAnalyticsExport(new NextRequest("http://localhost/api/analytics/tasks/export?kind=workload&format=csv&scope=TEAM&period=30d"), "tasks", { tasks: taskExporter }, session);
    expect(await workload.text()).not.toContain("T12 Top");
    const noTasks = { ...session, user: { ...session!.user, modules: ["APPROVAL"] } } as typeof session;
    expect((await handleAnalyticsExport(new NextRequest("http://localhost/api/analytics/tasks/export?kind=register&format=csv"), "tasks", { tasks: taskExporter }, noTasks)).status).toBe(404);
    const [[audit]] = await db().query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM audit_logs WHERE actor_user_id = ? AND action = 'ANALYTICS_EXPORTED' AND entity_id = 'analytics:tasks:register'", [p.mid]);
    expect(Number(audit?.n)).toBeGreaterThanOrEqual(2);
  });
});

describe("Register: server paging and sorting", () => {
  it("sorting is stable across pages: every task once, none missing", async () => {
    for (const sort of ["priority", "status", "assignee", "due", "overdue", "project"]) {
      for (const dir of ["asc", "desc"]) {
        const seen: number[] = [];
        let pages = 1;
        for (let page = 1; page <= pages; page += 1) {
          const result = await loadRegister(await taskBoardContext(admin(), { period: "30d", scope: "ORGANISATION", tab: "register", view: "all", ttype: String(typeId), sort, dir, size: "10", page: String(page) }));
          pages = result.page.pages;
          seen.push(...result.rows.map((row) => row.id));
        }
        expect(new Set(seen).size, `${sort} ${dir}`).toBe(seen.length);
        expect(seen.length, `${sort} ${dir}`).toBe(31);
      }
    }
  });

  it("a page past the end shows the last page; the project column shows the first project", async () => {
    const result = await loadRegister(await taskBoardContext(admin(), { period: "30d", scope: "ORGANISATION", tab: "register", view: "all", ttype: String(typeId), size: "10", page: "99" }));
    expect(result.page.page).toBe(4);
    expect(result.rows).toHaveLength(1);
    const top = await loadRegister(await taskBoardContext(admin(), { period: "30d", scope: "ORGANISATION", tab: "register", view: "all", q: "V1102 top-open" }));
    expect(top.rows[0]!.project).toBe(`V1102 project ${tag}`);
    expect(top.rows[0]!.projectCount).toBe(1);
  });
});
