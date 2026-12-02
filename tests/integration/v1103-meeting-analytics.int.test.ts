import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { NextRequest } from "next/server";
import { getDbPool } from "@/lib/db/client";
import type { ModuleCode } from "@/types/auth";
import type { Viewer } from "@/server/analytics/scope";
import { createDepartment, createUser, setDepartment } from "./helpers";

// v1.103.0 (D-561..D-563; governance D-432 §4.1, §5.2): Meeting Analytics
// against real MySQL. Every loader and the export are called directly (no UI):
//  - each KPI = an independent SQL count = the register's total;
//  - the action-ageing buckets add up to, and equal, the "now" action lists;
//  - a meeting that ran past India midnight (23:30–00:15) shows 45 minutes,
//    and loading it never changes the stored times (TD-017: no rewrite);
//  - meetings in the bin, and action items behind a binned task, never count;
//  - scope: Whole organisation (IT), My department (HOD), My team (all levels,
//    D-538), own; the Management group's "all meetings"; Management-only
//    meetings hidden from a non-member HOD and from a team; a forged scope or
//    filter never widens; the export keeps the scope, audits, and needs the
//    Meeting module;
//  - sorting is stable across pages.
//
//   top ← mid ← leaf (leaf in department A, whose HOD is `hod`); outsider; mgmt (Management group)
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/server/settings/features", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/server/settings/features")>()), canExport: async () => true }));

const { meetingBoardContext, loadOverview, loadPerformance, loadActions, loadMeetingRegister, loadActionRegister, loadOwners } = await import("@/server/analytics/modules/meetings/data");
const { meetingExporter } = await import("@/server/analytics/modules/meetings/export");
const { handleAnalyticsExport } = await import("@/server/analytics/core/export");

const db = () => getDbPool();
const tag = Date.now().toString(36).toUpperCase();
let seq = 0;
const p = {} as Record<"admin" | "hod" | "top" | "mid" | "leaf" | "outsider" | "mgmt", number>;
const admin = (): Viewer => ({ id: p.admin, roles: ["USER", "IT_ADMIN"] });
const user = (id: number): Viewer => ({ id, roles: ["USER"] });
const MODULES: ModuleCode[] = ["APPROVAL", "TASK", "INFORMATION", "MEETING", "TICKET"];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
let t1 = 0;
let t2 = 0;
let deptA = 0;
let taskVersion = 0;
const m: Record<string, number> = {};
const M3_START = (() => {
  const india = new Date(Date.now() + 330 * 60_000 - 2 * DAY).toISOString().slice(0, 10);
  return new Date(`${india}T23:30:00+05:30`);
})();

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const [[row]] = await db().query<RowDataPacket[]>(sql, params);
  return Number(row?.n ?? 0);
}

async function meeting(
  name: string,
  f: { type?: number; dept?: number | null; owner: number; coordinator: number; status: string; start: Date; minutes?: number; actualStart?: Date | null; actualEnd?: Date | null; ticks?: [boolean | null, boolean | null, boolean | null, boolean | null]; confidential?: boolean; deleted?: boolean; momSubmitted?: Date; momDecided?: Date },
): Promise<number> {
  seq += 1;
  const end = new Date(f.start.getTime() + (f.minutes ?? 60) * 60_000);
  const [ticks0, ticks1, ticks2, ticks3] = f.ticks ?? [null, null, null, null];
  const [result] = await db().query<ResultSetHeader>(
    `INSERT INTO meetings (meeting_no, title, type_id, department_id, owner_id, coordinator_id, confidentiality, status, scheduled_start, scheduled_end, actual_start, actual_end,
       points_on_time, started_on_time, ended_on_time, mom_on_time, mom_submitted_at, mom_decided_at, created_by, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [`M13-${tag}-${seq}`.slice(0, 30), `M1103 ${name}`, f.type ?? t1, f.dept ?? null, f.owner, f.coordinator, f.confidential ? "MANAGEMENT" : "GENERAL", f.status, f.start, end, f.actualStart ?? null, f.actualEnd ?? null, ticks0, ticks1, ticks2, ticks3, f.momSubmitted ?? null, f.momDecided ?? null, p.admin, f.deleted ? new Date() : null],
  );
  m[name] = result.insertId;
  return result.insertId;
}
async function participant(meetingId: number, userId: number, attendance: string) {
  await db().query("INSERT INTO meeting_participants (meeting_id, user_id, attendance) VALUES (?, ?, ?)", [meetingId, userId, attendance]);
}
// An action item with its task (status, due in hours from now; confirmed; task in the bin).
async function action(meetingId: number, title: string, owner: number, f: { status?: string; due?: number | null; confirmed?: boolean; binned?: boolean; noTask?: boolean } = {}) {
  seq += 1;
  let taskId: number | null = null;
  if (!f.noTask) {
    const [task] = await db().query<ResultSetHeader>(
      `INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, due_at, form_data_json, completed_at, deleted_at)
       VALUES (?, ?, ?, 'NORMAL', ?, ?, ?, ?, ?, JSON_OBJECT(), ?, ?)`,
      [`MT-${tag}-${seq}`.slice(0, 30), taskVersion, `M1103 ${title}`, f.status ?? "OPEN", p.admin, owner, p.admin, f.due === null || f.due === undefined ? null : new Date(Date.now() + f.due * HOUR), f.status === "COMPLETED" ? new Date() : null, f.binned ? new Date() : null],
    );
    taskId = task.insertId;
  }
  await db().query("INSERT INTO meeting_actions (meeting_id, position, title, owner_id, task_id, confirmed_by, confirmed_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [meetingId, seq, `M1103 ${title}`, owner, taskId, f.confirmed ? p.admin : null, f.confirmed ? new Date() : null]);
}

beforeAll(async () => {
  p.admin = await createUser({ name: "M13 Admin", roles: ["USER", "IT_ADMIN"] });
  p.hod = await createUser({ name: "M13 HOD" });
  deptA = await createDepartment(p.hod);
  await setDepartment(p.hod, deptA);
  p.top = await createUser({ name: "M13 Top" });
  p.mid = await createUser({ name: "M13 Mid", managerId: p.top });
  p.leaf = await createUser({ name: "M13 Leaf", managerId: p.mid, departmentId: deptA });
  p.outsider = await createUser({ name: "M13 Outsider" });
  p.mgmt = await createUser({ name: "M13 Mgmt" });
  await db().query("INSERT INTO meeting_management_members (user_id, added_by) VALUES (?, ?)", [p.mgmt, p.admin]);
  const [a] = await db().query<ResultSetHeader>("INSERT INTO meeting_types (code, name) VALUES (?, ?)", [`M13A_${tag}`, `M1103 Review ${tag}`]);
  t1 = a.insertId;
  const [b] = await db().query<ResultSetHeader>("INSERT INTO meeting_types (code, name) VALUES (?, ?)", [`M13B_${tag}`, `M1103 Bulk ${tag}`]);
  t2 = b.insertId;
  const [type] = await db().query<ResultSetHeader>("INSERT INTO module_types (module, code, name, active, created_by) VALUES ('TASK', ?, 'M1103 type', TRUE, ?)", [`M13_${tag}`, p.admin]);
  const [version] = await db().query<ResultSetHeader>("INSERT INTO module_type_versions (type_id, version_no, status, form_json, settings_json, created_by) VALUES (?, 1, 'PUBLISHED', JSON_ARRAY(), JSON_OBJECT(), ?)", [type.insertId, p.admin]);
  taskVersion = version.insertId;
  const ago = (days: number) => new Date(Date.now() - days * DAY);

  // M1: top's meeting, department A, held, extended 15 min, MOM approved after 6 h.
  const s1 = ago(5);
  await meeting("M1", { dept: deptA, owner: p.top, coordinator: p.top, status: "MOM_APPROVED", start: s1, actualStart: s1, actualEnd: new Date(s1.getTime() + 75 * 60_000), ticks: [true, true, false, true], momSubmitted: new Date(s1.getTime() + DAY), momDecided: new Date(s1.getTime() + DAY + 6 * HOUR) });
  await participant(m.M1!, p.mid, "PRESENT");
  await participant(m.M1!, p.leaf, "ABSENT");
  await action(m.M1!, "A1 done to confirm", p.leaf, { status: "COMPLETED", due: -24 });
  await action(m.M1!, "A2 overdue 10 days", p.mid, { due: -240 });
  await action(m.M1!, "A3 confirmed", p.leaf, { status: "COMPLETED", confirmed: true });
  await action(m.M1!, "A4 binned task", p.mid, { due: -24, binned: true });
  await action(m.M1!, "A5 not due", p.leaf, { due: 72 });
  // M2: mid's meeting, cancelled.
  await meeting("M2", { owner: p.mid, coordinator: p.mid, status: "CANCELLED", start: ago(3) });
  // M3: leaf's meeting, 23:30 India, ran to 00:15 (45 min; 16 min past the 23:59 end), MOM pending.
  await meeting("M3", { owner: p.leaf, coordinator: p.leaf, status: "AWAITING_MOM", start: M3_START, minutes: 29, actualStart: M3_START, actualEnd: new Date(M3_START.getTime() + 45 * 60_000), ticks: [null, true, false, null] });
  await participant(m.M3!, p.leaf, "PRESENT");
  await participant(m.M3!, p.top, "LATE");
  // M4: outsider's meeting in two days (type 2, no department).
  await meeting("M4", { type: t2, owner: p.outsider, coordinator: p.outsider, status: "SCHEDULED", start: new Date(Date.now() + 2 * DAY) });
  // M5: Management-only, department A, closed; the Management member attended; one action overdue 40 days.
  const s5 = ago(6);
  await meeting("M5", { dept: deptA, owner: p.outsider, coordinator: p.outsider, status: "CLOSED", start: s5, actualStart: s5, actualEnd: new Date(s5.getTime() + 60 * 60_000), ticks: [true, false, true, null], confidential: true });
  await participant(m.M5!, p.mgmt, "PRESENT");
  await action(m.M5!, "A6 overdue 40 days", p.outsider, { due: -40 * 24 });
  // M6: in the bin (never counted).
  await meeting("M6", { dept: deptA, owner: p.leaf, coordinator: p.leaf, status: "MOM_APPROVED", start: ago(4), actualStart: ago(4), actualEnd: new Date(ago(4).getTime() + 30 * 60_000), deleted: true });
  await action(m.M6!, "A7 in a binned meeting", p.leaf, { due: -24 });
  // M7: top's meeting two months ago (outside the period); its open action is "now".
  await meeting("M7", { dept: deptA, owner: p.top, coordinator: p.top, status: "MOM_APPROVED", start: ago(60), actualStart: ago(60), actualEnd: new Date(ago(60).getTime() + 30 * 60_000) });
  await action(m.M7!, "A8 overdue 2 days", p.top, { due: -48 });
  // 22 more of type 2 (paging).
  for (let i = 0; i < 22; i += 1) await meeting(`bulk-${i}`, { type: t2, owner: p.outsider, coordinator: p.outsider, status: i % 3 ? "SCHEDULED" : "CLOSED", start: ago(1 + (i % 4)), minutes: 30 + i });
}, 120_000);

const ctx = (viewer: Viewer, raw: Record<string, string>) => meetingBoardContext(viewer, { period: "30d", ...raw });
const meetingsTotal = async (viewer: Viewer, raw: Record<string, string>) => (await loadMeetingRegister(await ctx(viewer, { tab: "register", ...raw }))).page.total;
const actionsTotal = async (viewer: Viewer, raw: Record<string, string>) => (await loadActionRegister(await ctx(viewer, { tab: "register", list: "actions", ...raw }))).page.total;
const titles = async (viewer: Viewer, raw: Record<string, string>) => (await loadMeetingRegister(await ctx(viewer, { tab: "register", size: "100", ...raw }))).rows.filter((row) => row.title.startsWith("M1103 ")).map((row) => row.title.replace("M1103 ", "")).filter((title) => !title.startsWith("bulk")).sort();

describe("KPI = independent SQL = register total", () => {
  it("whole organisation: every Overview figure matches its own SQL and its register", async () => {
    const context = await ctx(admin(), { scope: "ORGANISATION" });
    expect(context.scope.kind).toBe("ORGANISATION");
    const { now } = await loadOverview(context);
    const { from, to } = context;
    const IN = "FROM meetings m WHERE m.deleted_at IS NULL AND m.scheduled_start >= ? AND m.scheduled_start < ?";
    const sql = {
      scheduled: await count(`SELECT COUNT(*) AS n ${IN}`, [from, to]),
      held: await count(`SELECT COUNT(*) AS n ${IN} AND m.status <> 'CANCELLED' AND m.actual_start IS NOT NULL`, [from, to]),
      cancelled: await count(`SELECT COUNT(*) AS n ${IN} AND m.status = 'CANCELLED'`, [from, to]),
      mom_pending: await count(`SELECT COUNT(*) AS n ${IN} AND m.status IN ('IN_PROGRESS', 'AWAITING_MOM', 'MOM_SUBMITTED', 'MOM_RETURNED')`, [from, to]),
      mom_approved: await count(`SELECT COUNT(*) AS n ${IN} AND m.status IN ('MOM_APPROVED', 'CLOSED')`, [from, to]),
    };
    const kpi = { scheduled: now.scheduled, held: now.held, cancelled: now.cancelled, mom_pending: now.momPending, mom_approved: now.momApproved };
    for (const view of Object.keys(sql) as (keyof typeof sql)[]) {
      expect(kpi[view], `KPI ${view}`).toBe(sql[view]);
      expect(await meetingsTotal(admin(), { scope: "ORGANISATION", view }), `register ${view}`).toBe(sql[view]);
    }
    const A = `FROM meeting_actions a JOIN meetings m ON m.id = a.meeting_id LEFT JOIN tasks tk ON tk.id = a.task_id
      WHERE m.deleted_at IS NULL AND m.status <> 'CANCELLED' AND m.scheduled_start >= ? AND m.scheduled_start < ? AND a.carried_from_id IS NULL AND (a.task_id IS NULL OR tk.deleted_at IS NULL)`;
    const actions = {
      created: await count(`SELECT COUNT(*) AS n ${A}`, [from, to]),
      overdue: await count(`SELECT COUNT(*) AS n ${A} AND a.confirmed_at IS NULL AND tk.status NOT IN ('COMPLETED', 'CANCELLED') AND tk.due_at < UTC_TIMESTAMP()`, [from, to]),
      completed: await count(`SELECT COUNT(*) AS n ${A} AND (a.confirmed_at IS NOT NULL OR tk.status = 'COMPLETED')`, [from, to]),
    };
    expect(now.actions).toBe(actions.created);
    expect(now.actionsOverdue).toBe(actions.overdue);
    expect(now.actionsDone).toBe(actions.completed);
    for (const view of Object.keys(actions) as (keyof typeof actions)[]) expect(await actionsTotal(admin(), { scope: "ORGANISATION", aview: view }), `actions ${view}`).toBe(actions[view]);
  });

  it("the seeded meetings, narrowed by meeting type: exact figures, each = its register", async () => {
    const T = { scope: "ORGANISATION", mtype: String(t1) };
    const data = await loadOverview(await ctx(admin(), T));
    const now = data.now;
    expect(now).toMatchObject({ scheduled: 4, held: 3, cancelled: 1, momPending: 1, momApproved: 2, actions: 5, actionsDone: 2, actionsConfirmed: 1, actionsAwaiting: 1, actionsOpen: 3, actionsOverdue: 2, extended: 2, avgExtension: 16, avgMinutes: 60 });
    const views: [string, number][] = [["scheduled", 4], ["held", 3], ["cancelled", 1], ["mom_pending", 1], ["mom_approved", 2], ["extended", 2]];
    for (const [view, n] of views) expect(await meetingsTotal(admin(), { ...T, view }), view).toBe(n);
    const actionViews: [string, number][] = [["created", 5], ["completed", 2], ["confirmed", 1], ["awaiting", 1], ["open", 3], ["on_track", 1], ["overdue", 2], ["cancelled", 0]];
    for (const [aview, n] of actionViews) expect(await actionsTotal(admin(), { ...T, aview }), aview).toBe(n);
    // Status chart segments = their register lists.
    expect(data.status).toMatchObject({ MOM_APPROVED: 1, CLOSED: 1, CANCELLED: 1, AWAITING_MOM: 1 });
    expect(await meetingsTotal(admin(), { ...T, mstatus: "CLOSED" })).toBe(1);
    // By department: department A has M1 and M5.
    expect(data.byDepartment.find((row) => row.id === deptA)?.figures.scheduled).toBe(2);
    expect(await meetingsTotal(admin(), { ...T, dept: String(deptA) })).toBe(2);
    expect(await meetingsTotal(admin(), { ...T, dept: "0" })).toBe(2); // M2, M3 have none
  });

  it("performance: the Coordinator's ticks (unanswered left out), MOM approval time, coordinator rows", async () => {
    const T = { scope: "ORGANISATION", mtype: String(t1) };
    const data = await loadPerformance(await ctx(admin(), T));
    expect(data.now.ticks).toEqual({ points: { yes: 2, judged: 2 }, started: { yes: 2, judged: 3 }, ended: { yes: 1, judged: 3 }, mom: { yes: 1, judged: 1 } });
    expect(data.now.momHours).toBe(6);
    expect(await meetingsTotal(admin(), { ...T, tick: "started_on_time" })).toBe(2);
    expect(await meetingsTotal(admin(), { ...T, tick: "ended_late" })).toBe(2);
    expect(await meetingsTotal(admin(), { ...T, tick: "points_late" })).toBe(0);
    const top = data.byCoordinator.find((row) => row.id === p.top)!;
    expect(top.figures).toMatchObject({ scheduled: 1, held: 1, actions: 4 });
    expect(await meetingsTotal(admin(), { ...T, coord: String(p.top) })).toBe(1);
  });

  it("attendance: present (or late) of the invited, held meetings only", async () => {
    const data = await loadActions(await ctx(admin(), { scope: "ORGANISATION", mtype: String(t1) }));
    expect(data.now).toMatchObject({ participants: 5, present: 4, absent: 1 });
  });
});

describe("Action items now: ageing buckets reconcile with the action register", () => {
  it("five buckets, each = its list, adding up to the open-now list; owners agree", async () => {
    const T = { scope: "ORGANISATION", mtype: String(t1) };
    const data = await loadActions(await ctx(admin(), T));
    expect(data.ageing).toEqual({ not_due: 1, overdue_7: 1, overdue_30: 1, overdue_over30: 1, to_confirm: 1 });
    let sum = 0;
    for (const [bucket, n] of Object.entries(data.ageing)) {
      expect(await actionsTotal(admin(), { ...T, aview: bucket }), bucket).toBe(n);
      sum += n;
    }
    expect(await actionsTotal(admin(), { ...T, aview: "now" })).toBe(sum);
    const owners = await loadOwners(await ctx(admin(), { ...T, tab: "actions", size: "100" }));
    const of = (id: number) => owners.rows.find((row) => row.id === id);
    expect(of(p.leaf)).toMatchObject({ open: 1, overdue: 0, toConfirm: 1 });
    expect(of(p.mid)).toMatchObject({ open: 1, overdue: 1, toConfirm: 0 });
    expect(of(p.top)).toMatchObject({ open: 1, overdue: 1 });
    expect(await actionsTotal(admin(), { ...T, aview: "now_overdue", owner: String(p.mid) })).toBe(1);
    expect(await actionsTotal(admin(), { ...T, aview: "to_confirm", owner: String(p.leaf) })).toBe(1);
  });

  it("meetings in the bin and action items behind a binned task never count", async () => {
    const all = await titles(admin(), { scope: "ORGANISATION", view: "all" });
    expect(all).not.toContain("M6");
    const rows = (await loadActionRegister(await ctx(admin(), { scope: "ORGANISATION", tab: "register", list: "actions", aview: "now", size: "100", q: "M1103 A" }))).rows.map((row) => row.title);
    expect(rows).not.toContain("M1103 A4 binned task");
    expect(rows).not.toContain("M1103 A7 in a binned meeting");
  });
});

describe("TD-017: a meeting past India midnight", () => {
  it("23:30–00:15 shows 45 minutes and the stored times are never rewritten", async () => {
    const [[before]] = await db().query<RowDataPacket[]>("SELECT actual_start, actual_end FROM meetings WHERE id = ?", [m.M3]);
    const row = (await loadMeetingRegister(await ctx(admin(), { scope: "ORGANISATION", tab: "register", q: "M1103 M3" }))).rows[0]!;
    expect(row.durationMinutes).toBe(45);
    expect(row.extensionMinutes).toBe(16);
    const [[after]] = await db().query<RowDataPacket[]>("SELECT actual_start, actual_end FROM meetings WHERE id = ?", [m.M3]);
    expect(after).toEqual(before);
  });
});

describe("Scope (server-side)", () => {
  it("Whole organisation sees Management-only meetings; a department HOD who isn't a member doesn't", async () => {
    expect(await titles(admin(), { scope: "ORGANISATION" })).toEqual(["M1", "M2", "M3", "M5"]);
    const hod = await ctx(user(p.hod), { scope: "DEPARTMENT" });
    expect(hod.scope.kind).toBe("DEPARTMENT");
    expect(await titles(user(p.hod), { scope: "DEPARTMENT" })).toEqual(["M1", "M3"]);
  });

  it("My team = the whole reporting line (D-538); Management-only meetings stay hidden", async () => {
    expect(await titles(user(p.top), { scope: "TEAM", view: "all" })).toEqual(["M1", "M2", "M3", "M7"]);
    expect(await titles(user(p.mid), { scope: "TEAM", view: "all" })).toEqual(["M1", "M2", "M3"]);
    expect(await titles(user(p.leaf), { scope: "TEAM", view: "all" })).toEqual(["M1", "M3"]);
    const team = await loadOverview(await ctx(user(p.top), { scope: "TEAM" }));
    expect(team.now.scheduled).toBe(3);
  });

  it("the Management group sees every meeting with mscope=all, its own without; others can't switch", async () => {
    expect(await titles(user(p.mgmt), {})).toEqual(["M5"]);
    const everything = await ctx(user(p.mgmt), { mscope: "all" });
    expect(everything.meetingScope.all).toBe(true);
    expect(await titles(user(p.mgmt), { mscope: "all" })).toEqual(["M1", "M2", "M3", "M5"]);
    const forged = await ctx(user(p.outsider), { mscope: "all" });
    expect(forged.meetingScope.all).toBe(false);
    expect(await titles(user(p.outsider), { mscope: "all", view: "all" })).toEqual(["M4", "M5"]);
  });

  it("a forged scope or filter only narrows", async () => {
    const forged = await ctx(user(p.leaf), { scope: "ORGANISATION" });
    expect(forged.scope.kind).not.toBe("ORGANISATION");
    expect(await titles(user(p.leaf), { scope: "ORGANISATION", view: "all" })).toEqual(["M1", "M3"]);
    expect(await titles(user(p.leaf), { scope: "TEAM", view: "all", coord: String(p.outsider) })).toEqual([]);
    expect(await titles(user(p.hod), { scope: "DEPARTMENT", dept: "0" })).toEqual(["M3"]);
    const owners = await loadOwners(await ctx(user(p.mid), { scope: "TEAM", tab: "actions", size: "100" }));
    expect(owners.rows.map((row) => row.id).sort()).not.toContain(p.outsider);
  });

  it("the export, called directly, keeps the scope, audits, and needs the Meeting module", async () => {
    const session = { user: { id: p.mid, roles: ["USER"] as readonly string[], modules: MODULES as readonly ModuleCode[], name: "M13 Mid" }, sessionId: "test" } as unknown as Parameters<typeof handleAnalyticsExport>[3];
    const call = (query: string, s = session) => handleAnalyticsExport(new NextRequest(`http://localhost/api/analytics/meetings/export?${query}`), "meetings", { meetings: meetingExporter }, s);
    const response = await call("kind=register&format=csv&scope=TEAM&period=30d&view=all");
    expect(response.status).toBe(200);
    const text = await response.text();
    for (const name of ["M1103 M1", "M1103 M2", "M1103 M3"]) expect(text).toContain(name);
    for (const name of ["M1103 M4", "M1103 M5", "M1103 M6"]) expect(text).not.toContain(name);
    const forged = await (await call("kind=register&format=csv&scope=ORGANISATION&mscope=all&period=30d&view=all")).text();
    expect(forged).not.toContain("M1103 M5");
    expect(forged).not.toContain("M1103 M4");
    const actions = await (await call("kind=actions&format=csv&scope=TEAM&aview=now")).text();
    expect(actions).toContain("M1103 A2 overdue 10 days");
    expect(actions).not.toContain("M1103 A6 overdue 40 days");
    const owners = await (await call("kind=owners&format=csv&scope=TEAM")).text();
    expect(owners).not.toContain("M13 Outsider");
    const noMeetings = { ...session, user: { ...session!.user, modules: ["APPROVAL"] } } as typeof session;
    expect((await call("kind=register&format=csv", noMeetings)).status).toBe(404);
    expect((await call("kind=everything&format=csv")).status).toBe(404);
    const [[audit]] = await db().query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM audit_logs WHERE actor_user_id = ? AND action = 'ANALYTICS_EXPORTED' AND entity_id = 'analytics:meetings:register'", [p.mid]);
    expect(Number(audit?.n)).toBeGreaterThanOrEqual(2);
  });
});

describe("Register: server paging and sorting", () => {
  it("sorting is stable across pages: every meeting once, none missing", async () => {
    for (const sort of ["scheduled", "status", "coordinator", "duration", "attendance", "extension", "actions", "mom_hours"]) {
      for (const dir of ["asc", "desc"]) {
        const seen: number[] = [];
        let pages = 1;
        for (let page = 1; page <= pages; page += 1) {
          const result = await loadMeetingRegister(await ctx(admin(), { scope: "ORGANISATION", tab: "register", view: "all", mtype: String(t2), sort, dir, size: "10", page: String(page) }));
          pages = result.page.pages;
          seen.push(...result.rows.map((row) => row.id));
        }
        expect(new Set(seen).size, `${sort} ${dir}`).toBe(seen.length);
        expect(seen.length, `${sort} ${dir}`).toBe(23);
      }
    }
  });

  it("a page past the end shows the last page", async () => {
    const result = await loadMeetingRegister(await ctx(admin(), { scope: "ORGANISATION", tab: "register", view: "all", mtype: String(t2), size: "10", page: "99" }));
    expect(result.page.page).toBe(3);
    expect(result.rows).toHaveLength(3);
  });
});
