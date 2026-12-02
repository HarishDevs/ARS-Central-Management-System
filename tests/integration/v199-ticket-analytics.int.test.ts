import { beforeAll, describe, expect, it, vi } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { NextRequest } from "next/server";
import { getDbPool } from "@/lib/db/client";
import { createModuleType, publishTypeDraft, saveTypeDraft } from "@/server/modules/config";
import { saveTicketFormSetup } from "@/lib/db/repositories/tickets.repository";
import { analyticsTickets, ticketRegister, type TicketAnalyticsScope } from "@/lib/db/repositories/ticket-analytics.repository";
import { assignTicket, raiseTicket, workOnTicket } from "@/server/tickets/service";
import { classifyTicket } from "@/server/tickets/status-summary";
import { indiaDate } from "@/server/workflows/calendar";
import type { TaskActor } from "@/server/modules/tasks";
import type { ModuleCode } from "@/types/auth";
import { createDepartment, createUser, setDepartment } from "./helpers";

// v1.99.0 (D-506..D-515, owner's Ticket Analytics brief; governance D-432
// §4.1): the redesigned Ticket board's loaders and export route on real MySQL.
// Proves: the register's server-side pages, sort and search; the filters only
// narrow; the SQL timeliness filter equals classifyTicket; and, calling the
// loaders and the export route directly with forged scope / filter values,
// nobody sees a ticket outside their scope (Me, Team, Department, coordinator,
// Whole organisation).
const state = vi.hoisted(() => ({ user: null as null | { id: number; roles: readonly string[]; modules: readonly ModuleCode[]; name: string } }));
vi.mock("@/server/authorization/guards", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/authorization/guards")>()),
  requireApiArea: async () => {
    if (!state.user) throw new Error("UNAUTHENTICATED");
    return { user: state.user, sessionId: "test" };
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

const { ticketBoardContext, loadLive, loadOverview, loadPerformance, loadRegister, loadStatus, loadChoices } = await import("@/server/tickets/analytics-data");
const exportRoute = await import("@/app/api/analytics/tickets/export/route");

const q = async <T,>(sql: string, params: unknown[] = []) => (await getDbPool().query<(RowDataPacket & T)[]>(sql, params))[0];
const actor = (id: number, name: string, roles: string[] = ["USER"]): TaskActor => ({ id, name, roles });
const today = () => indiaDate(new Date());
const dayFrom = (days: number) => new Date(Date.now() + 330 * 60_000 + days * 86_400_000).toISOString().slice(0, 10);
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);
let key = 0;

const p = {} as Record<"admin" | "hod" | "manager" | "member" | "outsider" | "coordinator" | "assignee" | "stranger", TaskActor>;
const forms = { f1: 0, f2: 0 };
const cats = { software: 0, hardware: 0 };
const t = {} as Record<"t1" | "t2" | "t3" | "t4" | "t5" | "t6", number>;
const numbers = {} as Record<keyof typeof t, string>;
let deptA = 0;
let deptB = 0;
const PERIOD = () => ({ period: "custom", from: dayFrom(-1), to: dayFrom(1) });
const viewer = (who: TaskActor) => ({ id: who.id, roles: who.roles });
const mine = () => Object.values(t);

async function makeForm(name: string, categoryCode: string, coordinatorId: number): Promise<{ typeId: number; categoryId: number }> {
  const created = await createModuleType("TICKET", { code: `V199_${Date.now().toString(36).toUpperCase()}_${(key += 1)}`, name }, p.admin);
  if (!created.ok) throw new Error(created.message);
  const saved = await saveTypeDraft("TICKET", created.value.id, { name, form: [], settings: { access: { mode: "EVERYONE", departmentIds: [], userIds: [] }, defaultPriority: "NORMAL", requesterPriority: true } }, p.admin);
  if (!saved.ok) throw new Error(saved.message);
  const published = await publishTypeDraft("TICKET", created.value.id, p.admin);
  if (!published.ok) throw new Error(published.message);
  const [category] = await q<{ id: number }>("SELECT id FROM ticket_categories WHERE code = ?", [categoryCode]);
  const connection = await getDbPool().getConnection();
  try {
    await saveTicketFormSetup(created.value.id, category!.id, [coordinatorId], p.admin.id, connection);
  } finally {
    connection.release();
  }
  return { typeId: created.value.id, categoryId: category!.id };
}

async function raise(typeId: number, title: string, by: TaskActor, priority: "HIGH" | "NORMAL" | "URGENT" = "NORMAL"): Promise<number> {
  const result = await raiseTicket({ typeId, title, description: "Ticket analytics v1.99.0.", priority, requiredOn: dayFrom(2), fields: {}, files: [], submissionKey: `v199-${Date.now().toString(36)}-${(key += 1)}` }, by);
  if (!result.ok) throw new Error(result.message);
  return result.value.id;
}
// F1's coordinator is V199 Coordinator; F2's is the admin.
async function assign(ticketId: number, targetDate = today(), by: TaskActor = p.admin) {
  const assigned = await assignTicket({ ticketId, assigneeId: p.assignee.id, targetDate, remarks: "Please", rowVersion: null }, by);
  if (!assigned.ok) throw new Error(assigned.message);
}
async function resolve(ticketId: number) {
  const done = await workOnTicket({ ticketId, step: "RESOLVE", remarks: "Done and checked", rowVersion: null }, p.assignee);
  if (!done.ok) throw new Error(done.message);
}
const set = (id: number, columns: Record<string, unknown>) => q(`UPDATE tickets SET ${Object.keys(columns).map((c) => `${c} = ?`).join(", ")} WHERE id = ?`, [...Object.values(columns), id]);

beforeAll(async () => {
  p.admin = actor(await createUser({ name: "V199 Admin", roles: ["USER", "IT_ADMIN"] }), "V199 Admin", ["USER", "IT_ADMIN"]);
  p.hod = actor(await createUser({ name: "V199 HOD" }), "V199 HOD");
  deptA = await createDepartment(p.hod.id);
  deptB = await createDepartment(null);
  p.manager = actor(await createUser({ name: "V199 Manager" }), "V199 Manager");
  p.member = actor(await createUser({ name: "V199 Member", managerId: p.manager.id, departmentId: deptA }), "V199 Member");
  p.outsider = actor(await createUser({ name: "V199 Outsider", departmentId: deptB }), "V199 Outsider");
  p.coordinator = actor(await createUser({ name: "V199 Coordinator" }), "V199 Coordinator");
  p.assignee = actor(await createUser({ name: "V199 Assignee" }), "V199 Assignee");
  p.stranger = actor(await createUser({ name: "V199 Stranger" }), "V199 Stranger");
  await setDepartment(p.hod.id, deptA);
  const f1 = await makeForm("V199 Access request", "IT_SOFTWARE", p.coordinator.id);
  const f2 = await makeForm("V199 Laptop issue", "IT_HARDWARE", p.admin.id);
  forms.f1 = f1.typeId;
  forms.f2 = f2.typeId;
  cats.software = f1.categoryId;
  cats.hardware = f2.categoryId;

  // T1: member, F1, HIGH, assigned and completed by IT before the Target date → On time.
  t.t1 = await raise(forms.f1, "V199 VPN access", p.member, "HIGH");
  await assign(t.t1, dayFrom(3), p.coordinator);
  await resolve(t.t1);
  // T2: member, F2, assigned, Target date passed, not done → Overdue (and overdue now).
  t.t2 = await raise(forms.f2, "V199 Laptop will not boot", p.member);
  await assign(t.t2);
  await set(t.t2, { due_at: hoursAgo(5) });
  // T3: outsider, F2, a title with LIKE wildcards; completed after the Target date → Delay (awaiting confirmation).
  t.t3 = await raise(forms.f2, "V199 100%_broken screen", p.outsider, "URGENT");
  await assign(t.t3);
  await resolve(t.t3);
  await set(t.t3, { due_at: hoursAgo(10), resolved_at: hoursAgo(2) });
  // T4: outsider, F1, only a Required date in the future → Not due (no assignee).
  t.t4 = await raise(forms.f1, "V199 Shared drive", p.outsider);
  // T5: stranger, F2, Required date passed, no Target date → Overdue in the status table, not "overdue now" (TD-058).
  t.t5 = await raise(forms.f2, "V199 Printer jam", p.stranger);
  await set(t.t5, { required_on: dayFrom(-2) });
  // T6: outsider, F2, completed then auto closed.
  t.t6 = await raise(forms.f2, "V199 Mouse replacement", p.outsider);
  await assign(t.t6, dayFrom(3));
  await resolve(t.t6);
  await set(t.t6, { status: "CLOSED", close_kind: "AUTO", closed_at: new Date() });
  for (const [name, id] of Object.entries(t)) numbers[name as keyof typeof t] = (await q<{ ticket_no: string }>("SELECT ticket_no FROM tickets WHERE id = ?", [id]))[0]!.ticket_no;
});

const ids = (rows: { id: number }[]) => rows.map((row) => row.id).filter((id) => mine().includes(id)).sort((a, b) => a - b);
const sorted = (...values: number[]) => [...values].sort((a, b) => a - b);

describe("ticket register (server-side pages, D-512)", () => {
  const all: TicketAnalyticsScope = { all: true };
  const period = () => ({ from: hoursAgo(2), to: new Date(Date.now() + 3_600_000) });

  it("views: raised, completed, open, overdue now, awaiting confirmation", async () => {
    const view = async (name: "raised" | "completed" | "open" | "overdue" | "awaiting") => ids((await ticketRegister(all, { view: name, ...period(), offset: 0, limit: 5000, q: "V199" })).rows);
    expect(await view("raised")).toEqual(sorted(t.t1, t.t2, t.t3, t.t4, t.t5, t.t6));
    expect(await view("completed")).toEqual(sorted(t.t1, t.t3, t.t6));
    expect(await view("open")).toEqual(sorted(t.t2, t.t4, t.t5));
    // v1.103.0 (D-565, TD-058 closed; intended change): overdue now = the Target date, else the
    // end of the Required date, so T5 (Required date passed, no Target date) is overdue too.
    expect(await view("overdue")).toEqual(sorted(t.t2, t.t5));
    expect(await view("awaiting")).toEqual(sorted(t.t1, t.t3));
  });

  it("pages: the total covers every match, a page holds `limit` rows, pages don't overlap", async () => {
    const base = { view: "raised" as const, ...period(), q: "V199", sort: "number" as const, dir: "asc" as const };
    const first = await ticketRegister(all, { ...base, offset: 0, limit: 4 });
    const second = await ticketRegister(all, { ...base, offset: 4, limit: 4 });
    expect(first.total).toBeGreaterThanOrEqual(6);
    expect(first.rows).toHaveLength(4);
    expect(new Set([...first.rows, ...second.rows].map((row) => row.id)).size).toBe(first.rows.length + second.rows.length);
    const numbersInOrder = [...first.rows, ...second.rows].map((row) => row.ticketNo);
    expect(numbersInOrder).toEqual([...numbersInOrder].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  });

  it("search escapes LIKE wildcards; sort by ageing puts the oldest first", async () => {
    const percent = await ticketRegister(all, { view: "all", ...period(), q: "100%_", offset: 0, limit: 50 });
    expect(ids(percent.rows)).toEqual([t.t3]);
    const underscore = await ticketRegister(all, { view: "all", ...period(), q: "V199 _", offset: 0, limit: 50 });
    expect(ids(underscore.rows)).toEqual([]);
    await set(t.t4, { submitted_at: hoursAgo(1.5) });
    const aged = await ticketRegister(all, { view: "raised", ...period(), q: "V199", sort: "ageing", dir: "desc", offset: 0, limit: 50 });
    expect(aged.rows[0]!.id).toBe(t.t4);
  });

  it("filters only narrow: category, form, department (and none), priority, assignee (and not assigned)", async () => {
    const run = async (filter: Parameters<typeof ticketRegister>[1]["filter"]) => ids((await ticketRegister(all, { view: "raised", ...period(), q: "V199", filter, offset: 0, limit: 500 })).rows);
    expect(await run({ categoryId: cats.software })).toEqual(sorted(t.t1, t.t4));
    expect(await run({ typeId: forms.f2 })).toEqual(sorted(t.t2, t.t3, t.t5, t.t6));
    expect(await run({ departmentId: deptA })).toEqual(sorted(t.t1, t.t2));
    expect(await run({ departmentId: 0 })).toEqual([t.t5]);
    expect(await run({ priority: "URGENT" })).toEqual([t.t3]);
    expect(await run({ assigneeId: 0 })).toEqual(sorted(t.t4, t.t5));
    expect(await run({ assigneeId: p.assignee.id, categoryId: cats.hardware })).toEqual(sorted(t.t2, t.t3, t.t6));
    // The same filters on the board's period rows.
    const rows = await analyticsTickets(all, period().from, period().to, undefined, { typeId: forms.f1 });
    expect(ids(rows)).toEqual(sorted(t.t1, t.t4));
  });

  it("the timeliness filter is the SQL twin of classifyTicket (D-513)", async () => {
    const now = new Date();
    const rows = (await analyticsTickets(all, period().from, period().to)).filter((row) => mine().includes(row.id));
    for (const kind of ["ON_TIME", "DELAY", "OVERDUE", "NOT_DUE"] as const) {
      const viaSql = ids((await ticketRegister(all, { view: "raised", ...period(), q: "V199", filter: { timeliness: kind }, now, offset: 0, limit: 500 })).rows);
      const viaCode = rows.filter((row) => classifyTicket(row, now) === kind).map((row) => row.id).sort((a, b) => a - b);
      expect(viaSql, kind).toEqual(viaCode);
    }
    expect(rows.filter((row) => classifyTicket(row, now) === "OVERDUE").map((row) => row.id).sort((a, b) => a - b)).toEqual(sorted(t.t2, t.t5));
  });
});

describe("board loaders (D-509..D-512)", () => {
  it("Status by group and Performance totals come from the tickets, not from the rows", async () => {
    const context = await ticketBoardContext(viewer(p.admin), { ...PERIOD(), cat: String(cats.hardware), dept: String(deptB), group: "priority" });
    const status = await loadStatus(context);
    expect(status.group).toBe("priority");
    // Outsider's hardware tickets: T3 (Delay), T6 (On time, closed).
    const ours = status.rows.reduce((sum, row) => sum + row.total, 0);
    expect(status.total.total).toBe(ours);
    expect(status.total.onTimeRate === null || (status.total.onTimeRate >= 0 && status.total.onTimeRate <= 100)).toBe(true);
    const performance = await loadPerformance({ ...context, query: { ...context.query, group: "assignee" } });
    expect(performance.total.raised).toBe(performance.rows.reduce((sum, row) => sum + row.raised, 0));
    expect(performance.total.completed).toBe(performance.rows.reduce((sum, row) => sum + row.completed, 0));
    expect(performance.total.autoClosed).toBe(performance.rows.reduce((sum, row) => sum + row.autoClosed, 0));
  });

  it("Live Operations ignores the period; Overview counts open now and the twelve months", async () => {
    const lastYear = await ticketBoardContext(viewer(p.member), { period: "custom", from: "2025-01-01", to: "2025-01-31" });
    const live = await loadLive(lastYear);
    expect(ids(live.overdue.rows)).toEqual([t.t2]);
    const open = live.byStatus.reduce((sum, item) => sum + item.count, 0);
    expect(open).toBe(2); // T1 awaiting confirmation, T2 assigned
    const overview = await loadOverview(await ticketBoardContext(viewer(p.member), PERIOD()));
    expect(overview.now.raised).toBe(2);
    expect(overview.openNow).toBe(1); // T2 (T1 is completed by IT, awaiting confirmation)
    expect(overview.awaiting).toBe(1);
    expect(overview.months).toHaveLength(12);
    expect(overview.months.reduce((sum, month) => sum + month.raised, 0)).toBeGreaterThanOrEqual(2);
  });
});

describe("scope can't be widened by forged parameters (governance §4.1)", () => {
  const visible = async (who: TaskActor, raw: Record<string, string>) => {
    const context = await ticketBoardContext(viewer(who), { ...PERIOD(), ...raw });
    const all = await loadRegister({ ...context, query: { ...context.query, q: "V199", page: 1 } }, "all", 100);
    const raised = await loadRegister({ ...context, query: { ...context.query, q: "V199", page: 1 } }, "raised", 100);
    const status = await loadStatus(context);
    return { scope: context.scope.kind, all: ids(all.rows), raised: ids(raised.rows), statusTotal: status.total.total, context };
  };

  it("Me: a forged scope=ORGANISATION falls back to the person's own scope", async () => {
    const result = await visible(p.stranger, { scope: "ORGANISATION" });
    expect(result.scope).not.toBe("ORGANISATION");
    expect(result.all).toEqual([t.t5]);
    expect(result.statusTotal).toBe(1);
    // A forged filter for another category can only narrow (here: to nothing).
    expect((await visible(p.stranger, { cat: String(cats.software) })).all).toEqual([]);
    // Assignee choices list only people on tickets they may see (T5 has none).
    const choices = await loadChoices(result.context);
    expect(choices.assignees.map((item) => item.id)).not.toContain(p.assignee.id);
  });

  it("Team: the manager sees the reporting line's tickets, not others", async () => {
    const result = await visible(p.manager, { scope: "TEAM" });
    expect(result.scope).toBe("TEAM");
    expect(result.all).toEqual(sorted(t.t1, t.t2));
  });

  it("Department: the HOD sees the department's tickets, not others", async () => {
    const result = await visible(p.hod, { scope: "DEPARTMENT" });
    expect(result.scope).toBe("DEPARTMENT");
    expect(result.all).toEqual(sorted(t.t1, t.t2));
    // A forged department id of another department can't add its tickets.
    expect((await visible(p.hod, { scope: "DEPARTMENT", dept: String(deptB) })).all).toEqual([]);
  });

  it("Coordinator: every ticket of the forms they coordinate, and their own", async () => {
    const result = await visible(p.coordinator, { scope: "MINE" });
    expect(result.all).toEqual(sorted(t.t1, t.t4));
  });

  it("Assignee: the tickets assigned to them", async () => {
    expect((await visible(p.assignee, {})).all).toEqual(sorted(t.t1, t.t2, t.t3, t.t6));
  });

  it("Whole organisation (IT): every ticket", async () => {
    const result = await visible(p.admin, { scope: "ORGANISATION" });
    expect(result.scope).toBe("ORGANISATION");
    expect(result.all).toEqual(sorted(...mine()));
  });
});

describe("export route (D-515)", () => {
  const call = async (query: Record<string, string>) => exportRoute.GET(new NextRequest(`http://localhost/api/analytics/tickets/export?${new URLSearchParams(query).toString()}`));
  const ALL: ModuleCode[] = ["APPROVAL", "TASK", "TICKET"];

  it("a forged scope in the link exports only the person's own tickets", async () => {
    state.user = { id: p.stranger.id, roles: p.stranger.roles, modules: ALL, name: p.stranger.name };
    const response = await call({ kind: "register", view: "all", scope: "ORGANISATION", q: "V199", ...PERIOD() });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    const text = await response.text();
    expect(text).toContain(numbers.t5);
    for (const other of ["t1", "t2", "t3", "t4", "t6"] as const) expect(text).not.toContain(numbers[other]);
    const audit = await q<{ n: number }>("SELECT COUNT(*) AS n FROM audit_logs WHERE actor_user_id = ? AND action = 'ANALYTICS_EXPORTED'", [p.stranger.id]);
    expect(Number(audit[0]!.n)).toBeGreaterThan(0);
  });

  it("Excel and the aggregated tables download; a person without the Ticketing module gets 404", async () => {
    state.user = { id: p.admin.id, roles: p.admin.roles, modules: ALL, name: p.admin.name };
    const xlsx = await call({ kind: "performance", format: "xlsx", scope: "ORGANISATION", ...PERIOD() });
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers.get("content-type")).toContain("spreadsheetml");
    const bytes = new Uint8Array(await xlsx.arrayBuffer());
    expect(String.fromCharCode(bytes[0]!, bytes[1]!)).toBe("PK");
    const status = await call({ kind: "status", group: "department", scope: "ORGANISATION", ...PERIOD() });
    expect(await status.text()).toContain("On-time %");
    state.user = { id: p.stranger.id, roles: p.stranger.roles, modules: ["APPROVAL"], name: p.stranger.name };
    expect((await call({ kind: "register" })).status).toBe(404);
    state.user = { id: p.stranger.id, roles: p.stranger.roles, modules: ALL, name: p.stranger.name };
    expect((await call({ kind: "everything" })).status).toBe(404);
  });
});
