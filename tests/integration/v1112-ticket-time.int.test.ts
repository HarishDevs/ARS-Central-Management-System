import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { NextRequest } from "next/server";
import { getDbPool } from "@/lib/db/client";
import { createModuleType, publishTypeDraft, saveTypeDraft } from "@/server/modules/config";
import { saveTicketFormSetup } from "@/lib/db/repositories/tickets.repository";
import type { TaskActor } from "@/server/modules/tasks";
import type { ModuleCode } from "@/types/auth";
import { createDepartment, createUser } from "./helpers";

// v1.112.0 (D-649..D-654; governance D-432 §4.1): Ticket Analytics → Time Analysis
// on real MySQL. Tickets and their status events are written with fixed India
// times (June 2026; one in May for the comparison, one pending now), so every
// section's figure is known: KPIs, statistics, bands, department / employee /
// category / priority, pending, busy hours, working hours (the approval calendar:
// Monday–Saturday, a holiday on Wed 10 Jun), the register's drills, the scope
// (Me, My team, Organisation, forged), the filters, and the export route.
const state = vi.hoisted(() => ({ user: null as null | { id: number; roles: readonly string[]; modules: readonly ModuleCode[]; name: string } }));
vi.mock("@/server/authorization/guards", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/authorization/guards")>()),
  requireApiArea: async () => {
    if (!state.user) throw new Error("UNAUTHENTICATED");
    return { user: state.user, sessionId: "test" };
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

const { ticketBoardContext } = await import("@/server/analytics/modules/tickets/data");
const { loadTimeAnalysis } = await import("@/server/analytics/modules/tickets/time");
const exportRoute = await import("@/app/api/analytics/tickets/export/route");

const q = async <T,>(sql: string, params: unknown[] = []) => (await getDbPool().query<(RowDataPacket & T)[]>(sql, params))[0];
const ist = (text: string) => new Date(`${text}+05:30`);
const actor = (id: number, name: string, roles: string[] = ["USER"]): TaskActor => ({ id, name, roles });
const p = {} as Record<"admin" | "manager" | "member" | "outsider" | "e1" | "e2", TaskActor>;
let typeId = 0;
let versionId = 0;
let categoryId = 0;
let deptA = 0;
let deptB = 0;
let previousDays: string | null = null;
let seq = 0;
const tag = Date.now().toString(36).toUpperCase();
const no = (letter: string) => `V1112-${tag}-${letter}`;
const ids = {} as Record<"A" | "B" | "C" | "D" | "E" | "F", number>;
const JUNE = { period: "custom", from: "2026-06-01", to: "2026-06-30" };

async function insertTicket(letter: keyof typeof ids, row: { requester: TaskActor; dept: number | null; assignee: TaskActor | null; priority: string; status: string; at: Record<string, string | Date | null>; reopen?: number; closeKind?: string | null }, events: [string, string, string][]) {
  const v = (name: string) => {
    const value = row.at[name];
    return value === undefined || value === null ? null : value instanceof Date ? value : ist(value);
  };
  const [result] = await getDbPool().query<ResultSetHeader>(
    `INSERT INTO tickets (ticket_no, category_id, type_version_id, title, form_data_json, requester_id, requester_department_id, priority, status, close_kind, assignee_id, submitted_at, first_response_at, assigned_at, work_started_at, resolved_at, confirmation_requested_at, closed_at, reopen_count, submission_key)
     VALUES (?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [no(letter), categoryId, versionId, `V1112 ticket ${letter}`, row.requester.id, row.dept, row.priority, row.status, row.closeKind ?? null, row.assignee?.id ?? null, v("submitted"), v("response"), v("assigned"), v("started"), v("resolved"), v("resolved"), v("closed"), row.reopen ?? 0, `v1112-${tag}-${(seq += 1)}`],
  );
  ids[letter] = result.insertId;
  for (const [time, action, to] of events) await getDbPool().query("INSERT INTO ticket_events (ticket_id, action, to_status, created_at) VALUES (?, ?, ?, ?)", [result.insertId, action, to, ist(time)]);
}

async function data(who: TaskActor, raw: Record<string, string | undefined>) {
  const query = { form: String(typeId), ...raw };
  const context = await ticketBoardContext({ id: who.id, roles: who.roles }, query);
  return loadTimeAnalysis(context, query);
}
const numbersOf = (rows: { ticketNo: string }[]) => rows.map((row) => row.ticketNo.split("-").pop()).sort();

beforeAll(async () => {
  p.admin = actor(await createUser({ name: "V1112 Admin", roles: ["USER", "IT_ADMIN"] }), "V1112 Admin", ["USER", "IT_ADMIN"]);
  p.manager = actor(await createUser({ name: "V1112 Manager" }), "V1112 Manager");
  deptA = await createDepartment(null);
  deptB = await createDepartment(null);
  p.member = actor(await createUser({ name: "V1112 Member", managerId: p.manager.id, departmentId: deptA }), "V1112 Member");
  p.outsider = actor(await createUser({ name: "V1112 Outsider", departmentId: deptB }), "V1112 Outsider");
  p.e1 = actor(await createUser({ name: "V1112 Engineer One" }), "V1112 Engineer One");
  p.e2 = actor(await createUser({ name: "V1112 Engineer Two" }), "V1112 Engineer Two");
  const created = await createModuleType("TICKET", { code: `V1112_${tag}`, name: "V1112 Time form" }, p.admin);
  if (!created.ok) throw new Error(created.message);
  const saved = await saveTypeDraft("TICKET", created.value.id, { name: "V1112 Time form", form: [], settings: { access: { mode: "EVERYONE", departmentIds: [], userIds: [] }, defaultPriority: "NORMAL", requesterPriority: true } }, p.admin);
  if (!saved.ok) throw new Error(saved.message);
  const published = await publishTypeDraft("TICKET", created.value.id, p.admin);
  if (!published.ok) throw new Error(published.message);
  typeId = created.value.id;
  versionId = Number((await q<{ id: number }>("SELECT id FROM module_type_versions WHERE type_id = ? AND status = 'PUBLISHED' ORDER BY id DESC LIMIT 1", [typeId]))[0]!.id);
  categoryId = Number((await q<{ id: number }>("SELECT id FROM ticket_categories WHERE code = 'IT_HARDWARE'"))[0]!.id);
  const connection = await getDbPool().getConnection();
  try {
    await saveTicketFormSetup(typeId, categoryId, [p.admin.id], p.admin.id, connection);
  } finally {
    connection.release();
  }
  // The approval clock's calendar: Monday–Saturday, a holiday on Wed 10 Jun 2026.
  previousDays = (await q<{ value: string | null }>("SELECT value FROM system_settings WHERE setting_key = 'calendar.working_days'"))[0]?.value ?? null;
  await getDbPool().query("INSERT INTO system_settings (setting_key, setting_group, value_type, encrypted, value) VALUES ('calendar.working_days', 'CALENDAR', 'STRING', FALSE, 'MON,TUE,WED,THU,FRI,SAT') ON DUPLICATE KEY UPDATE value = VALUES(value)");
  await getDbPool().query("INSERT IGNORE INTO holidays (holiday_on, name, created_by) VALUES ('2026-06-10', 'V1112 holiday', ?)", [p.admin.id]);

  // A: member, E1, Normal, Mon 1 Jun 10:00 → completed 14:00 (4 h), closed 16:00.
  await insertTicket("A", { requester: p.member, dept: deptA, assignee: p.e1, priority: "NORMAL", status: "CLOSED", closeKind: "CONFIRMED", at: { submitted: "2026-06-01T10:00:00", response: "2026-06-01T10:30:00", assigned: "2026-06-01T10:30:00", started: "2026-06-01T11:00:00", resolved: "2026-06-01T14:00:00", closed: "2026-06-01T16:00:00" } }, [
    ["2026-06-01T10:00:00", "RAISED", "NEW"],
    ["2026-06-01T10:30:00", "ASSIGNED", "ASSIGNED"],
    ["2026-06-01T11:00:00", "WORK_STARTED", "IN_PROGRESS"],
    ["2026-06-01T14:00:00", "WORK_COMPLETED", "AWAITING_CONFIRMATION"],
    ["2026-06-01T16:00:00", "CONFIRMED", "CLOSED"],
  ]);
  // B: member, E1, Normal, Sat 6 Jun 18:00 → Mon 8 Jun 10:00: 40 calendar h, 6 + 10 = 16 working h (Sunday off).
  await insertTicket("B", { requester: p.member, dept: deptA, assignee: p.e1, priority: "NORMAL", status: "AWAITING_CONFIRMATION", at: { submitted: "2026-06-06T18:00:00", response: "2026-06-06T19:00:00", assigned: "2026-06-06T19:00:00", started: "2026-06-08T09:00:00", resolved: "2026-06-08T10:00:00" } }, [
    ["2026-06-06T18:00:00", "RAISED", "NEW"],
    ["2026-06-06T19:00:00", "ASSIGNED", "ASSIGNED"],
    ["2026-06-08T09:00:00", "WORK_STARTED", "IN_PROGRESS"],
    ["2026-06-08T10:00:00", "WORK_COMPLETED", "AWAITING_CONFIRMATION"],
  ]);
  // C: outsider, E2, Critical, reopened once: Tue 9 Jun 22:00 → latest completion Thu 11 Jun 01:00:
  // 27 calendar h, 2 + 0 (holiday) + 1 = 3 working h; IT work 2 h + 5 h = 7 h.
  await insertTicket("C", { requester: p.outsider, dept: deptB, assignee: p.e2, priority: "URGENT", status: "AWAITING_CONFIRMATION", reopen: 1, at: { submitted: "2026-06-09T22:00:00", response: "2026-06-09T22:30:00", assigned: "2026-06-10T06:00:00", started: "2026-06-10T20:00:00", resolved: "2026-06-11T01:00:00" } }, [
    ["2026-06-09T22:00:00", "RAISED", "NEW"],
    ["2026-06-09T22:30:00", "ASSIGNED", "ASSIGNED"],
    ["2026-06-09T23:00:00", "WORK_STARTED", "IN_PROGRESS"],
    ["2026-06-10T01:00:00", "WORK_COMPLETED", "AWAITING_CONFIRMATION"],
    ["2026-06-10T05:00:00", "REOPENED", "REOPENED"],
    ["2026-06-10T06:00:00", "REASSIGNED_AFTER_REOPEN", "ASSIGNED"],
    ["2026-06-10T20:00:00", "WORK_STARTED", "IN_PROGRESS"],
    ["2026-06-11T01:00:00", "WORK_COMPLETED", "AWAITING_CONFIRMATION"],
  ]);
  // D: outsider, E2, Most Important, Tue 2 Jun 09:00, still in progress (open; pending now).
  await insertTicket("D", { requester: p.outsider, dept: deptB, assignee: p.e2, priority: "HIGH", status: "IN_PROGRESS", at: { submitted: "2026-06-02T09:00:00", response: "2026-06-02T09:30:00", assigned: "2026-06-02T09:30:00", started: "2026-06-02T10:00:00" } }, [
    ["2026-06-02T09:00:00", "RAISED", "NEW"],
    ["2026-06-02T09:30:00", "ASSIGNED", "ASSIGNED"],
    ["2026-06-02T10:00:00", "WORK_STARTED", "IN_PROGRESS"],
  ]);
  // E: member, Critical, raised three hours ago, not assigned (pending now, outside June).
  await insertTicket("E", { requester: p.member, dept: deptA, assignee: null, priority: "URGENT", status: "NEW", at: { submitted: new Date(Date.now() - 3 * 3_600_000) } }, []);
  // F: member, E1, raised in May (the comparison period), completed in 2 h.
  await insertTicket("F", { requester: p.member, dept: deptA, assignee: p.e1, priority: "NORMAL", status: "CLOSED", closeKind: "AUTO", at: { submitted: "2026-05-20T10:00:00", response: "2026-05-20T10:10:00", assigned: "2026-05-20T10:10:00", started: "2026-05-20T10:30:00", resolved: "2026-05-20T12:00:00", closed: "2026-05-25T09:00:00" } }, []);
});

afterAll(async () => {
  await getDbPool().query("DELETE FROM holidays WHERE holiday_on = '2026-06-10' AND name = 'V1112 holiday'");
  if (previousDays === null) await getDbPool().query("DELETE FROM system_settings WHERE setting_key = 'calendar.working_days'");
  else await getDbPool().query("UPDATE system_settings SET value = ? WHERE setting_key = 'calendar.working_days'", [previousDays]);
});

describe("Time Analysis figures (Organisation, June 2026)", () => {
  it("KPIs, comparison, statistics, bands and working hours", async () => {
    const d = await data(p.admin, { scope: "ORGANISATION", ...JUNE });
    const s = d.summary;
    expect([s.total, s.completed, s.open]).toEqual([4, 3, 1]);
    expect(s.completedPct).toBe(75);
    expect(s.calendar.average).toBeCloseTo((4 + 40 + 27) / 3, 6);
    expect(s.working.average).toBeCloseTo((4 + 16 + 3) / 3, 6);
    expect(s.calendar.median).toBe(27);
    expect(s.calendar.p90).toBeCloseTo(27 + (40 - 27) * 0.8, 6);
    expect([s.fastest?.ticketNo, s.longest?.ticketNo]).toEqual([no("A"), no("B")]);
    expect([s.within8, s.within24]).toEqual([1, 1]);
    expect(Object.fromEntries(s.bands.filter((band) => band.count).map((band) => [band.key, band.count]))).toEqual({ h4_8: 1, d1_2: 2 });
    expect(d.before).toEqual({ total: 1, completed: 1, open: 0, average: 2 });
    expect(s.workingShare.workingPct).toBeCloseTo((23 / 71) * 100, 6);
    expect(s.workingShare.nonWorking).toBeCloseTo((71 - 23) / 3, 6);
  });

  it("department, employee, category and priority sections", async () => {
    const { summary: s } = await data(p.admin, { scope: "ORGANISATION", ...JUNE });
    const a = s.departments.find((row) => row.id === deptA)!;
    const b = s.departments.find((row) => row.id === deptB)!;
    expect([a.total, a.completed, a.average, a.over24]).toEqual([2, 2, 22, 1]);
    expect([b.total, b.completed, b.average, b.over24]).toEqual([2, 1, 27, 1]);
    const e2 = s.employees.find((row) => row.id === p.e2.id)!;
    expect([e2.total, e2.completed, e2.open, e2.over8, e2.reopened]).toEqual([2, 1, 1, 1, 1]);
    const e1 = s.employees.find((row) => row.id === p.e1.id)!;
    expect([e1.total, e1.completed, e1.median]).toEqual([2, 2, 22]);
    expect(s.categories).toHaveLength(1);
    expect(s.categories[0]!.max).toBe(40);
    expect(s.priorities.map((row) => [row.key, row.total])).toEqual([
      ["URGENT", 1],
      ["HIGH", 1],
      ["NORMAL", 2],
    ]);
    expect(s.priorities.find((row) => row.key === "NORMAL")!.avgResponse).toBeCloseTo(0.75, 6);
  });

  it("reopen rounds and stages from the events; busy hours in India time", async () => {
    const d = await data(p.admin, { scope: "ORGANISATION", ...JUNE, tview: "reopened" });
    const c = d.register.rows.find((row) => row.ticketNo === no("C"))!;
    expect(c.itWork?.calendar).toBe(7);
    expect(c.rounds).toBe(2);
    expect(c.firstCompletedAt?.toISOString()).toBe(ist("2026-06-10T01:00:00").toISOString());
    expect(c.toComplete).toEqual({ calendar: 27, working: 3 });
    expect(c.confirmation).toBeNull();
    const s = d.summary;
    expect(s.heat.received[5]![18]).toBe(1); // Saturday 18:00 (B)
    expect(s.heat.completed[3]![1]).toBe(1); // Thursday 01:00 (C)
  });

  it("pending now ignores the period", async () => {
    const { pending } = await data(p.admin, { scope: "ORGANISATION", ...JUNE });
    expect(pending.total).toBe(2);
    expect(pending.unassigned).toBe(1);
    expect(pending.aboveNormal).toBe(2);
    expect(pending.oldest[0]!.ticketNo).toBe(no("D"));
    expect(pending.bands.find((band) => band.key === "lt4")!.count).toBe(1);
    expect(pending.bands.find((band) => band.key === "gt7d")!.count).toBe(1);
  });
});

describe("drills, filters and scope", () => {
  it("each drill opens the matching tickets in the register", async () => {
    const drill = async (raw: Record<string, string>) => numbersOf((await data(p.admin, { scope: "ORGANISATION", ...JUNE, ...raw })).register.rows);
    expect(await drill({})).toEqual(["A", "B", "C", "D"]);
    expect(await drill({ tview: "over24" })).toEqual(["B", "C"]);
    expect(await drill({ tview: "completed", tband: "h4_8" })).toEqual(["A"]);
    expect(await drill({ tview: "open" })).toEqual(["D"]);
    expect(await drill({ wd: "6", hr: "18" })).toEqual(["B"]);
    expect(await drill({ tview: "completed", wd: "4", hr: "1", hb: "completed" })).toEqual(["C"]);
    expect(await drill({ tview: "pending" })).toEqual(["D", "E"]);
    expect(await drill({ tview: "unassigned" })).toEqual(["E"]);
    expect(await drill({ tview: "pending", tband: "lt4" })).toEqual(["E"]);
    expect(await drill({ q: no("C") })).toEqual(["C"]);
    const sorted = await data(p.admin, { scope: "ORGANISATION", ...JUNE, tview: "completed", tsort: "calendar", dir: "desc" });
    expect(sorted.register.rows.map((row) => row.ticketNo)).toEqual([no("B"), no("C"), no("A")]);
    const paged = await data(p.admin, { scope: "ORGANISATION", ...JUNE, size: "10", page: "9" });
    expect(paged.register.page.page).toBe(1); // a page past the end shows the last page
  });

  it("every filter narrows every section", async () => {
    expect((await data(p.admin, { scope: "ORGANISATION", ...JUNE, dept: String(deptA) })).summary.total).toBe(2);
    expect((await data(p.admin, { scope: "ORGANISATION", ...JUNE, prio: "URGENT" })).summary.total).toBe(1);
    const e2 = await data(p.admin, { scope: "ORGANISATION", ...JUNE, assignee: String(p.e2.id) });
    expect([e2.summary.total, e2.pending.total]).toEqual([2, 1]);
    expect((await data(p.admin, { scope: "ORGANISATION", ...JUNE, assignee: "0" })).pending.total).toBe(1);
    expect((await data(p.admin, { scope: "ORGANISATION", ...JUNE, cat: "999999" })).summary.total).toBe(0);
  });

  it("scope: Me, My team (whole reporting line), and a forged Organisation", async () => {
    expect(numbersOf((await data(p.member, JUNE)).register.rows)).toEqual(["A", "B"]);
    expect(numbersOf((await data(p.manager, { scope: "TEAM", ...JUNE })).register.rows)).toEqual(["A", "B"]);
    const forged = await data(p.outsider, { scope: "ORGANISATION", ...JUNE });
    expect(numbersOf(forged.register.rows)).toEqual(["C", "D"]);
    expect(forged.pending.total).toBe(1);
    expect(numbersOf((await data(p.e2, JUNE)).register.rows)).toEqual(["C", "D"]);
  });
});

describe("export route (Time Analysis files)", () => {
  const call = async (query: Record<string, string>) => exportRoute.GET(new NextRequest(`http://localhost/api/analytics/tickets/export?${new URLSearchParams({ form: String(typeId), ...JUNE, ...query }).toString()}`));
  const ALL: ModuleCode[] = ["APPROVAL", "TASK", "TICKET"];

  it("the register file follows the drill and the scope; the group tables download", async () => {
    state.user = { id: p.admin.id, roles: p.admin.roles, modules: ALL, name: p.admin.name };
    const register = await call({ kind: "time_register", scope: "ORGANISATION", tview: "over24" });
    expect(register.status).toBe(200);
    const text = await register.text();
    expect(text).toContain("Time to complete, working hours");
    expect(text).toContain(no("B"));
    expect(text).toContain(no("C"));
    expect(text).not.toContain(no("A"));
    const xlsx = await call({ kind: "time_employees", format: "xlsx", scope: "ORGANISATION" });
    expect(xlsx.headers.get("content-type")).toContain("spreadsheetml");
    for (const kind of ["time_departments", "time_categories", "time_priorities"]) expect((await call({ kind, scope: "ORGANISATION" })).status).toBe(200);
    state.user = { id: p.outsider.id, roles: p.outsider.roles, modules: ALL, name: p.outsider.name };
    const forged = await (await call({ kind: "time_register", scope: "ORGANISATION" })).text();
    expect(forged).toContain(no("C"));
    expect(forged).not.toContain(no("A"));
    state.user = { id: p.outsider.id, roles: p.outsider.roles, modules: ["APPROVAL"], name: p.outsider.name };
    expect((await call({ kind: "time_register" })).status).toBe(404);
  });
});
