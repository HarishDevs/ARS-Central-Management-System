import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { NextRequest } from "next/server";
import { getDbPool } from "@/lib/db/client";
import type { ModuleCode } from "@/types/auth";
import type { Scope, Viewer } from "@/server/analytics/scope";
import { createDepartment, createUser } from "./helpers";

// v1.106.0 (D-600..D-609; governance D-432 §4.1, §5.2): Trends & Forecasts and
// Data Quality on real MySQL. Loaders, server actions and the export route are
// called directly (no UI):
//  Trends
//   - a month of the history = the module's own figure for that month (Task and
//     Approval Analytics, the same scope); 12 / 24 / 36 months; months before a
//     module's first record are null (never 0); My team = the whole reporting
//     line (D-538); the Super Admin bin is left out; a forged scope never widens it;
//   - comparisons = each module's overview for each period, change consistent;
//   - the forecast says "not enough history" today (no estimate);
//   - department trend cells = the task register with that department and month;
//  Data quality
//   - the 14 checks give exactly the counts of the v1.105 SQL (copied below);
//   - after a detection run the open issues per check = the check's count;
//     a second run creates nothing; a fixed record is auto-fixed; found again,
//     the same issue is reopened;
//   - actions: board rule, assignee rule, version conflict, live re-check,
//     second pair of eyes, notes, append-only events, audit; export route.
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

const trends = await import("@/server/analytics/modules/trends/data");
const tasks = await import("@/server/analytics/modules/tasks/data");
const approvals = await import("@/server/analytics/modules/approvals/data");
const quality = await import("@/server/analytics/modules/quality/data");
const { runQualityDetection } = await import("@/server/analytics/modules/quality/detect");
const service = await import("@/server/analytics/modules/quality/service");
const { qualityChecks, peopleScopeSql, taskScope } = await import("@/lib/db/repositories/analytics-center.repository");
const { requestScopeSql } = await import("@/server/analytics/scope");
const { qualityIssueAction, qualityRunChecksAction } = await import("@/app/users/analytics-actions");
const sharedExport = await import("@/app/api/analytics/[module]/export/route");
const { indiaToday } = await import("@/server/analytics/periods");

const db = () => getDbPool();
const tag = Date.now().toString(36).toUpperCase();
let seq = 0;
type Person = { id: number; roles: string[]; name: string };
const p = {} as Record<"admin" | "admin2" | "hod" | "top" | "mid" | "leaf" | "outsider", Person>;
const dept = { d: 0, e: 0 };
const ids: Record<string, number> = {};
let versionId = 0;
const ALL_MODULES: ModuleCode[] = ["APPROVAL", "TASK", "PROJECT", "INFORMATION", "MEETING", "TICKET"];
const viewerOf = (who: Person): Viewer => ({ id: who.id, roles: who.roles });
const today = indiaToday(new Date());
const thisMonth = today.slice(0, 7);
const ORG: Scope = { kind: "ORGANISATION", label: "Whole organisation" };

async function task(name: string, assignee: number, fields: { status?: string; due?: number | null; deleted?: boolean } = {}): Promise<number> {
  seq += 1;
  const [result] = await db().query<ResultSetHeader>(
    `INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, due_at, form_data_json, created_at, deleted_at)
     VALUES (?, ?, ?, 'HIGH', ?, ?, ?, ?, ?, JSON_OBJECT(), UTC_TIMESTAMP() - INTERVAL 1 HOUR, ?)`,
    [`Q16-${tag}-${seq}`.slice(0, 30), versionId, `V1106 ${name}`, fields.status ?? "OPEN", p.admin.id, assignee, p.admin.id, fields.due === null ? null : new Date(Date.now() + (fields.due ?? 48) * 3_600_000), fields.deleted ? new Date() : null],
  );
  ids[name] = result.insertId;
  return result.insertId;
}

beforeAll(async () => {
  const person = async (name: string, input: Parameters<typeof createUser>[0] = {}): Promise<Person> => {
    const roles = (input.roles ?? ["USER"]) as string[];
    return { id: await createUser({ name, ...input }), roles, name };
  };
  p.admin = await person("Q16 Admin", { roles: ["USER", "IT_ADMIN"] });
  p.admin2 = await person("Q16 Admin Two", { roles: ["USER", "IT_ADMIN"] });
  p.hod = await person("Q16 HOD");
  dept.d = await createDepartment(p.hod.id);
  dept.e = await createDepartment(null);
  p.top = await person("Q16 Top", { departmentId: dept.d });
  p.mid = await person("Q16 Mid", { managerId: p.top.id, departmentId: dept.d });
  p.leaf = await person("Q16 Leaf", { managerId: p.mid.id, departmentId: dept.d });
  p.outsider = await person("Q16 Outsider", { departmentId: dept.e });
  const [type] = await db().query<ResultSetHeader>("INSERT INTO module_types (module, code, name, active, created_by) VALUES ('TASK', ?, 'V1106 type', TRUE, ?)", [`Q16_${tag}`, p.admin.id]);
  const [version] = await db().query<ResultSetHeader>("INSERT INTO module_type_versions (type_id, version_no, status, form_json, settings_json, created_by) VALUES (?, 1, 'PUBLISHED', JSON_ARRAY(), JSON_OBJECT(), ?)", [type.insertId, p.admin.id]);
  versionId = version.insertId;
  await task("top-open", p.top.id);
  await task("mid-open", p.mid.id);
  await task("leaf-nodue", p.leaf.id, { due: null }); // task_no_due
  await task("leaf-binned", p.leaf.id, { due: null, deleted: true }); // Super Admin bin: never counted
  await task("outsider-open", p.outsider.id);
}, 180_000);

afterAll(async () => {
  await db().query("UPDATE tasks SET deleted_at = UTC_TIMESTAMP() WHERE task_no LIKE ?", [`Q16-${tag}-%`]);
});

const as = (who: Person) => {
  state.user = { id: who.id, roles: who.roles, modules: ALL_MODULES, name: who.name };
};

// ---------------------------------------------------------------------------------------------
describe("Trends: history = the module figures, 12 / 24 / 36 months, scope and bin", () => {
  it("the current month of tasks and requests = Task / Approval Analytics for that month (Whole organisation)", async () => {
    const viewer = viewerOf(p.admin);
    const context = await trends.trendsContext(viewer, { scope: "ORGANISATION" });
    const data = await trends.loadHistorical(context);
    expect(data.months).toHaveLength(12);
    expect(data.months[11]).toBe(thisMonth);
    const month = { period: "custom", from: `${thisMonth}-01`, to: today, scope: "ORGANISATION" };
    const t = await tasks.loadOverview(await tasks.taskBoardContext(viewer, month));
    const taskSeries = data.series.find((item) => item.key === "tasks")!;
    expect(taskSeries.created[11]!.value).toBe(t.now.createdInPeriod);
    expect(taskSeries.completed![11]!.value).toBe(t.now.completedInPeriod);
    const a = await approvals.loadOverview(await approvals.approvalContext(viewer, month));
    const requests = data.series.find((item) => item.key === "approvals")!;
    expect(requests.created[11]!.value).toBe(a.kpis.raised);
    expect(requests.completed![11]!.value).toBe(a.kpis.approved + a.kpis.rejected);
  });

  it("24 and 36 months: whole windows, and every month before a module's first record is null (never 0)", async () => {
    for (const months of ["24", "36"]) {
      const context = await trends.trendsContext(viewerOf(p.admin), { scope: "ORGANISATION", months });
      const data = await trends.loadHistorical(context);
      expect(data.months).toHaveLength(Number(months));
      expect(new Set(data.months).size).toBe(Number(months));
      for (const item of data.series) {
        for (const [index, point] of item.created.entries()) {
          if (data.months[index]! < "2026-09") expect(point.value, `${item.key} ${data.months[index]}`).toBeNull();
        }
      }
      expect(data.backlog.tasks!.filter((point) => point.month < "2026-10").every((point) => point.value === null)).toBe(true);
    }
  });

  it("My team = the whole reporting line; the bin is left out; a forged scope never widens it", async () => {
    const created = async (who: Person, raw: Record<string, string>) => (await trends.loadHistorical(await trends.trendsContext(viewerOf(who), raw))).series.find((item) => item.key === "tasks")!.created[11]!.value!;
    const register = async (who: Person, raw: Record<string, string>) => (await tasks.loadRegister(await tasks.taskBoardContext(viewerOf(who), { ...raw, period: "custom", from: `${thisMonth}-01`, to: today, tab: "register", view: "created" }))).page.total;
    const top = await created(p.top, { scope: "TEAM" });
    expect(top).toBe(await register(p.top, { scope: "TEAM" }));
    expect(top).toBeGreaterThanOrEqual(3); // top, mid and leaf's tasks (not the binned one)
    const mid = await created(p.mid, { scope: "TEAM" });
    expect(mid).toBe(top - 1); // mid and leaf
    const leafForged = await trends.trendsContext(viewerOf(p.leaf), { scope: "ORGANISATION" });
    expect(leafForged.scope.kind).not.toBe("ORGANISATION");
    expect(await created(p.leaf, { scope: "ORGANISATION" })).toBe(await register(p.leaf, { scope: leafForged.scope.kind }));
  });

  it("department trend cells = the task register with that department and month", async () => {
    const viewer = viewerOf(p.admin);
    const context = await trends.trendsContext(viewer, { scope: "ORGANISATION", dmeasure: "tasks_created" });
    const data = await trends.loadHistorical(context);
    const row = data.departments!.rows.find((item) => item.id === dept.d)!;
    const total = (await tasks.loadRegister(await tasks.taskBoardContext(viewer, { scope: "ORGANISATION", period: "custom", from: `${thisMonth}-01`, to: today, tab: "register", view: "created", dept: String(dept.d) }))).page.total;
    expect(row.values[row.values.length - 1]).toBe(total);
    expect(total).toBe(3);
    // Not offered in My team.
    expect((await trends.loadHistorical(await trends.trendsContext(viewerOf(p.top), { scope: "TEAM" }))).departments).toBeNull();
  });
});

describe("Trends: comparisons and forecasts", () => {
  it("each row = the module overview for each period; change = now − before, % of before", async () => {
    const viewer = viewerOf(p.admin);
    for (const basis of ["period", "month", "quarter", "fy"]) {
      const data = await trends.loadComparative(await trends.trendsContext(viewer, { scope: "ORGANISATION", basis }));
      const created = data.rows.find((row) => row.key === "tasks_created")!;
      const now = await tasks.loadOverview(await tasks.taskBoardContext(viewer, { scope: "ORGANISATION", period: "custom", from: data.current.from, to: data.current.to }));
      expect(created.now, basis).toBe(now.now.createdInPeriod);
      if (created.state !== "none") {
        const before = await tasks.loadOverview(await tasks.taskBoardContext(viewer, { scope: "ORGANISATION", period: "custom", from: data.previous.from, to: data.previous.to }));
        expect(created.before, basis).toBe(before.now.createdInPeriod);
      }
      for (const row of data.rows) {
        if (row.now === null || row.before === null) continue;
        expect(row.change!.diff).toBeCloseTo(row.now - row.before, 5);
        if (row.before !== 0) expect(row.change!.percent).toBeCloseTo(Math.round(((row.now - row.before) / row.before) * 1000) / 10, 5);
      }
      expect(data.current.from <= data.current.to && data.previous.to < data.current.from).toBe(true);
    }
  });

  it("same period last year has no data yet: Not enough history (null), never 0", async () => {
    const data = await trends.loadComparative(await trends.trendsContext(viewerOf(p.admin), { scope: "ORGANISATION", basis: "period", compare: "LAST_YEAR" }));
    for (const row of data.rows) {
      expect(row.state).toBe("none");
      expect(row.before).toBeNull();
      expect(row.change).toBeNull();
    }
  });

  it("the forecast is for the month in progress and says not enough history today (fewer than 12 complete months)", async () => {
    const data = await trends.loadForecast(await trends.trendsContext(viewerOf(p.admin), { scope: "ORGANISATION" }));
    expect(data.forecastMonth).toBe(thisMonth);
    expect(data.history.months).toHaveLength(35);
    expect(data.rows.length).toBeGreaterThanOrEqual(6);
    for (const row of data.rows) {
      expect(row.forecast, row.key).toBeNull();
      expect(row.monthsAvailable).toBeLessThan(12);
      expect(row.backTest).toEqual([]);
    }
  });

  it("the export route (called directly) re-resolves the scope and gives the history months", async () => {
    as(p.leaf);
    const response = await sharedExport.GET(new NextRequest(`http://localhost/api/analytics/trends/export?kind=monthly&format=csv&scope=ORGANISATION&months=24`), { params: Promise.resolve({ module: "trends" }) });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("Scope: Whole organisation");
    expect(text).toContain(thisMonth);
    const [audit] = await db().query<RowDataPacket[]>("SELECT entity_id FROM audit_logs WHERE actor_user_id = ? AND action = 'ANALYTICS_EXPORTED' ORDER BY id DESC LIMIT 1", [p.leaf.id]);
    expect(audit[0]!.entity_id).toBe("analytics:trends:monthly");
  });
});

// ---------------------------------------------------------------------------------------------
// The 14 checks exactly as v1.105.0 counted them (lib/db/repositories/analytics-center.repository.ts
// qualityChecks before v1.106.0), copied here: the new shared definitions must give the same numbers.
async function legacyCounts(scope: Scope, viewer: Viewer, day: string): Promise<Record<string, number>> {
  const LIVE_TASKS = "(SELECT * FROM tasks WHERE deleted_at IS NULL)";
  const REQUEST_JOINS = "FROM approval_requests r JOIN users rq ON rq.id = r.requester_id";
  const OPEN_TASK = "t.status IN ('OPEN', 'IN_PROGRESS', 'BLOCKED')";
  const r = requestScopeSql(scope, viewer);
  const t = taskScope(scope, viewer);
  const i = { join: "JOIN users ic ON ic.id = i.created_by", ...peopleScopeSql(scope, viewer, "ic") };
  const people = peopleScopeSql(scope, viewer, "u");
  const one = async (sql: string, params: unknown[]) => Number((await db().query<RowDataPacket[]>(sql, params))[0][0]?.n ?? 0);
  const list: [string, Promise<number>][] = [
    ["req_no_pending", one(`SELECT COUNT(*) AS n ${REQUEST_JOINS} WHERE r.deleted_at IS NULL AND r.status = 'IN_PROGRESS' AND ${r.sql} AND NOT EXISTS (SELECT 1 FROM approval_tasks t WHERE t.request_id = r.id AND t.status = 'PENDING') AND JSON_SEARCH(r.state_json, 'one', 'BLOCKED') IS NULL`, r.params)],
    ["req_closed_no_time", one(`SELECT COUNT(*) AS n ${REQUEST_JOINS} WHERE r.deleted_at IS NULL AND r.status IN ('APPROVED', 'REJECTED', 'CANCELLED') AND r.closed_at IS NULL AND ${r.sql}`, r.params)],
    ["req_inactive_approver", one(`SELECT COUNT(*) AS n FROM approval_tasks t JOIN approval_requests r ON r.id = t.request_id JOIN users rq ON rq.id = r.requester_id JOIN users ap ON ap.id = t.approver_id WHERE t.status = 'PENDING' AND r.status = 'IN_PROGRESS' AND r.deleted_at IS NULL AND ap.active = FALSE AND ${r.sql}`, r.params)],
    ["task_no_due", one(`SELECT COUNT(*) AS n FROM ${LIVE_TASKS} t ${t.join} WHERE ${OPEN_TASK} AND t.due_at IS NULL AND ${t.sql}`, t.params)],
    ["task_done_no_time", one(`SELECT COUNT(*) AS n FROM ${LIVE_TASKS} t ${t.join} WHERE t.status = 'COMPLETED' AND t.completed_at IS NULL AND ${t.sql}`, t.params)],
    ["task_inactive_assignee", one(`SELECT COUNT(*) AS n FROM ${LIVE_TASKS} t ${t.join} WHERE ${OPEN_TASK} AND ta.active = FALSE AND ${t.sql}`, t.params)],
    ["task_no_department", one(`SELECT COUNT(*) AS n FROM ${LIVE_TASKS} t ${t.join} WHERE ${OPEN_TASK} AND ta.department_id IS NULL AND ${t.sql}`, t.params)],
    ["info_no_recipients", one(`SELECT COUNT(*) AS n FROM info_items i ${i.join} WHERE i.status = 'PUBLISHED' AND NOT EXISTS (SELECT 1 FROM info_recipients rc WHERE rc.info_id = i.id) AND ${i.sql}`, i.params)],
    ["info_no_publish_time", one(`SELECT COUNT(*) AS n FROM info_items i ${i.join} WHERE i.status IN ('PUBLISHED', 'WITHDRAWN', 'ARCHIVED') AND i.published_at IS NULL AND ${i.sql}`, i.params)],
    ["info_bad_dates", one(`SELECT COUNT(*) AS n FROM info_items i ${i.join} WHERE i.expires_on IS NOT NULL AND i.effective_on IS NOT NULL AND i.expires_on < i.effective_on AND ${i.sql}`, i.params)],
    ["info_ack_before_publish", one(`SELECT COUNT(*) AS n FROM info_recipients rc JOIN info_items i ON i.id = rc.info_id ${i.join} WHERE rc.acknowledged_at < i.published_at AND ${i.sql}`, i.params)],
    ["info_expired_pending", one(`SELECT COUNT(DISTINCT i.id) AS n FROM info_items i ${i.join} JOIN info_recipients rc ON rc.info_id = i.id WHERE i.status = 'PUBLISHED' AND i.ack_required AND i.expires_on < ? AND rc.acknowledged_at IS NULL AND ${i.sql}`, [day, ...i.params])],
    ["people_no_department", one(`SELECT COUNT(*) AS n FROM users u WHERE u.active = TRUE AND u.is_break_glass = FALSE AND u.department_id IS NULL AND ${people.sql}`, people.params)],
    ["people_no_manager", one(`SELECT COUNT(*) AS n FROM users u WHERE u.active = TRUE AND u.is_break_glass = FALSE AND u.reporting_manager_id IS NULL AND ${people.sql}`, people.params)],
  ];
  const values = await Promise.all(list.map((item) => item[1]));
  return Object.fromEntries(list.map((item, index) => [item[0], values[index]!]));
}

async function openIssues(): Promise<Record<string, number>> {
  const [rows] = await db().query<RowDataPacket[]>("SELECT check_key, COUNT(*) AS n FROM dq_issues WHERE status IN ('OPEN', 'REOPENED') GROUP BY check_key");
  return Object.fromEntries(rows.map((row) => [String(row.check_key), Number(row.n)]));
}
const issueOf = async (check: string, key: number) => {
  const [rows] = await db().query<RowDataPacket[]>("SELECT id, status, reopen_count, row_version, assigned_to FROM dq_issues WHERE check_key = ? AND entity_key = ?", [check, String(key)]);
  return rows[0] as undefined | { id: number; status: string; reopen_count: number; row_version: number; assigned_to: number | null };
};

describe("Data quality: the 14 checks are unchanged", () => {
  it("the shared definitions give exactly the v1.105 counts (Whole organisation, My team, My department, My requests)", async () => {
    const cases: [Scope, Person][] = [
      [ORG, p.admin],
      [{ kind: "TEAM", label: "My team", teamIds: [p.top.id, p.mid.id, p.leaf.id], hasReports: true }, p.top],
      [{ kind: "DEPARTMENT", label: "My department", departmentIds: [dept.d] }, p.hod],
      [{ kind: "MINE", label: "My requests" }, p.leaf],
    ];
    for (const [scope, who] of cases) {
      const now = await qualityChecks(scope, viewerOf(who), today);
      expect(now).toHaveLength(14);
      expect(Object.fromEntries(now.map((check) => [check.key, check.count]))).toEqual(await legacyCounts(scope, viewerOf(who), today));
    }
  });
});

describe("Data quality: detection is idempotent and keeps the register in line", () => {
  it("after a run, the open issues of each check = the check's count; a second run creates nothing", async () => {
    const first = await runQualityDetection({ trigger: "MANUAL", actorId: p.admin.id });
    expect(first.ran).toBe(true);
    const counts = Object.fromEntries((await qualityChecks(ORG, viewerOf(p.admin), today)).map((check) => [check.key, check.count]));
    const open = await openIssues();
    for (const [key, value] of Object.entries(counts)) expect(open[key] ?? 0, key).toBe(value);
    const again = await runQualityDetection({ trigger: "MANUAL", actorId: p.admin.id });
    expect(again.created).toBe(0);
    expect(again.reopened).toBe(0);
    expect(await openIssues()).toEqual(open);
    const [[dups]] = await db().query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM (SELECT check_key, entity_key FROM dq_issues GROUP BY check_key, entity_key HAVING COUNT(*) > 1) x");
    expect(Number(dups!.n)).toBe(0);
    // The leaf's task without a due date is an issue, the binned one is not.
    expect((await issueOf("task_no_due", ids["leaf-nodue"]!))?.status).toBe("OPEN");
    expect(await issueOf("task_no_due", ids["leaf-binned"]!)).toBeUndefined();
  });

  it("two runs at once never duplicate an issue (one waits out on the lock)", async () => {
    const [a, b] = await Promise.all([runQualityDetection({ trigger: "MANUAL" }), runQualityDetection({ trigger: "MANUAL" })]);
    expect(a.ran || b.ran).toBe(true);
    const [[dups]] = await db().query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM (SELECT check_key, entity_key FROM dq_issues GROUP BY check_key, entity_key HAVING COUNT(*) > 1) x");
    expect(Number(dups!.n)).toBe(0);
  });

  it("fixed at the source → auto-fixed by the next run; broken again → the same issue reopens", async () => {
    const key = ids["leaf-nodue"]!;
    const before = (await issueOf("task_no_due", key))!;
    await db().query("UPDATE tasks SET due_at = UTC_TIMESTAMP() + INTERVAL 2 DAY WHERE id = ?", [key]);
    await runQualityDetection({ trigger: "MANUAL" });
    const fixed = (await issueOf("task_no_due", key))!;
    expect(fixed.status).toBe("FIXED");
    await db().query("UPDATE tasks SET due_at = NULL WHERE id = ?", [key]);
    await runQualityDetection({ trigger: "MANUAL" });
    const reopened = (await issueOf("task_no_due", key))!;
    expect(reopened.id).toBe(before.id);
    expect(reopened.status).toBe("REOPENED");
    expect(Number(reopened.reopen_count)).toBe(1);
    const [events] = await db().query<RowDataPacket[]>("SELECT event_type, actor_id FROM dq_issue_events WHERE issue_id = ? ORDER BY id", [before.id]);
    expect(events.map((event) => event.event_type)).toEqual(["DETECTED", "AUTO_FIXED", "REOPENED"]);
    expect(events.every((event) => event.actor_id === null)).toBe(true);
  });

  it("the history is append-only (the database refuses to change or remove an event)", async () => {
    const [[event]] = await db().query<RowDataPacket[]>("SELECT id FROM dq_issue_events ORDER BY id LIMIT 1");
    await expect(db().query("UPDATE dq_issue_events SET note = 'x' WHERE id = ?", [event!.id])).rejects.toThrow(/append-only/);
    await expect(db().query("DELETE FROM dq_issue_events WHERE id = ?", [event!.id])).rejects.toThrow(/append-only/);
  });
});

describe("Data quality: actions are checked on the server", () => {
  const act = (who: Person, input: Parameters<typeof service.performIssueAction>[1]) => service.performIssueAction(viewerOf(who), input);

  it("only people with the Data Quality board (Whole organisation) may act or load; assignees are IT", async () => {
    const issue = (await issueOf("task_no_due", ids["leaf-nodue"]!))!;
    expect(await act(p.top, { issueId: issue.id, action: "comment", note: "hi" })).toEqual({ ok: false, message: "Not found." });
    expect(await quality.loadQualityOverview(await quality.qualityContext(viewerOf(p.top), {}))).toBeNull();
    expect((await quality.loadIssueRegister(await quality.qualityContext(viewerOf(p.hod), { tab: "issues" }))).rows).toEqual([]);
    const refused = await act(p.admin, { issueId: issue.id, action: "assign", assigneeId: p.top.id, version: issue.row_version });
    expect(refused.ok).toBe(false);
    // The server action, called directly with a non-IT session.
    as(p.leaf);
    expect((await qualityIssueAction({ issueId: issue.id, action: "comment", note: "x" })).ok).toBe(false);
    expect((await qualityRunChecksAction()).ok).toBe(false);
  });

  it("assign, comment, version conflict, live re-check, second pair of eyes, reopen with a note; events and audit", async () => {
    const key = ids["leaf-nodue"]!;
    let issue = (await issueOf("task_no_due", key))!;
    as(p.admin);
    const assigned = await qualityIssueAction({ issueId: issue.id, action: "assign", assigneeId: p.admin2.id, version: issue.row_version });
    expect(assigned).toMatchObject({ ok: true });
    // The page's old version is refused.
    expect(await act(p.admin, { issueId: issue.id, action: "assign", assigneeId: p.admin.id, version: issue.row_version })).toMatchObject({ ok: false, conflict: true });
    issue = (await issueOf("task_no_due", key))!;
    expect(Number(issue.assigned_to)).toBe(p.admin2.id);
    expect((await act(p.admin2, { issueId: issue.id, action: "comment", note: "" })).ok).toBe(false);
    expect((await act(p.admin2, { issueId: issue.id, action: "comment", note: "Looking at it" })).ok).toBe(true);
    // Still found: can't be marked fixed.
    const early = await act(p.admin2, { issueId: issue.id, action: "fix", version: issue.row_version });
    expect(early.ok).toBe(false);
    await db().query("UPDATE tasks SET due_at = UTC_TIMESTAMP() + INTERVAL 3 DAY WHERE id = ?", [key]);
    const fixed = await act(p.admin2, { issueId: issue.id, action: "fix", version: issue.row_version });
    expect(fixed.ok).toBe(true);
    issue = (await issueOf("task_no_due", key))!;
    expect(issue.status).toBe("FIXED");
    // The fixer doesn't verify; someone else does.
    expect((await act(p.admin2, { issueId: issue.id, action: "verify", version: issue.row_version })).ok).toBe(false);
    expect((await act(p.admin, { issueId: issue.id, action: "verify", version: issue.row_version })).ok).toBe(true);
    issue = (await issueOf("task_no_due", key))!;
    expect(issue.status).toBe("VERIFIED");
    expect((await act(p.admin, { issueId: issue.id, action: "assign", assigneeId: 0, version: issue.row_version })).ok).toBe(false); // not on a verified issue
    expect((await act(p.admin, { issueId: issue.id, action: "reopen", version: issue.row_version, note: "" })).ok).toBe(false);
    expect((await act(p.admin, { issueId: issue.id, action: "reopen", version: issue.row_version, note: "Came back in review" })).ok).toBe(true);
    issue = (await issueOf("task_no_due", key))!;
    expect(issue.status).toBe("REOPENED");
    const [events] = await db().query<RowDataPacket[]>("SELECT event_type, actor_id, note FROM dq_issue_events WHERE issue_id = ? ORDER BY id", [issue.id]);
    expect(events.map((event) => event.event_type)).toEqual(expect.arrayContaining(["ASSIGNED", "COMMENTED", "FIXED", "VERIFIED", "REOPENED"]));
    const [audit] = await db().query<RowDataPacket[]>("SELECT action FROM audit_logs WHERE entity_type = 'DQ_ISSUE' AND entity_id = ? ORDER BY id", [String(issue.id)]);
    expect(audit.map((row) => row.action)).toEqual(["DQ_ISSUE_ASSIGNED", "DQ_ISSUE_COMMENTED", "DQ_ISSUE_FIXED", "DQ_ISSUE_VERIFIED", "DQ_ISSUE_REOPENED"]);
    // Detection now: the record is fine, so the reopened issue is set fixed again by the run.
    await runQualityDetection({ trigger: "MANUAL" });
    expect((await issueOf("task_no_due", key))!.status).toBe("FIXED");
  });

  it("the register filters, the overview figures and the export agree", async () => {
    const context = await quality.qualityContext(viewerOf(p.admin), { tab: "issues", check: "people_no_manager" });
    const register = await quality.loadIssueRegister(context);
    const overview = (await quality.loadQualityOverview(await quality.qualityContext(viewerOf(p.admin), {})))!;
    const check = overview.checks.find((item) => item.key === "people_no_manager")!;
    expect(register.page.total).toBe(check.openIssues);
    expect(overview.totals.open).toBe(Object.values(await openIssues()).reduce((sum, value) => sum + value, 0));
    expect(Object.values(overview.openBySeverity).reduce((sum, value) => sum + value, 0)).toBe(overview.totals.open);
    expect(register.rows.every((row) => row.path.startsWith("/admin/users/"))).toBe(true);
    as(p.admin);
    const response = await sharedExport.GET(new NextRequest(`http://localhost/api/analytics/quality/export?kind=issues&format=csv&check=people_no_manager`), { params: Promise.resolve({ module: "quality" }) });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text.split("\r\n").filter((line) => line.startsWith("DQ-")).length).toBe(Math.min(register.page.total, 5000));
    as(p.top);
    const denied = await sharedExport.GET(new NextRequest(`http://localhost/api/analytics/quality/export?kind=issues&format=csv`), { params: Promise.resolve({ module: "quality" }) });
    expect(denied.status).toBe(404);
  });
});
