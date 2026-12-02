import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { createModuleType, publishTypeDraft, saveTypeDraft } from "@/server/modules/config";
import { saveTicketFormSetup } from "@/lib/db/repositories/tickets.repository";
import { assignTicket, raiseTicket, workOnTicket } from "@/server/tickets/service";
import type { TaskActor } from "@/server/modules/tasks";
import { createDepartment, createUser } from "./helpers";

// v1.103.0 (Stage 3 part 2 of the Analytics redesign; Stage 1 audit §8 "v1.103.0"
// W3): the Ticket Analytics enhancements.
//  - TD-057 (D-564, the owner's default): "Completed by IT" keeps the IT completion
//    date; the new "Closed (by closing date)" count = independent SQL = its register
//    ("closed" view) total, in the period and the comparison period.
//  - TD-058 (D-565): "Overdue now" = the Target date, else the end of the Required
//    date's India day: KPI = independent SQL = register total = the Assignees (now)
//    overdue column, for every scope.
//  - Background export (D-566; audit bug 8, TD-073): the `ticket_register` report reads
//    exactly the register on screen (filters, view, search, sort), is cut by the row cap
//    and says so, runs through the real background job, and is for IT only.
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

const q = async <T,>(sql: string, params: unknown[] = []) => (await getDbPool().query<(RowDataPacket & T)[]>(sql, params))[0];
const actor = (id: number, name: string, roles: string[] = ["USER"]): TaskActor => ({ id, name, roles });
const day = (offset: number) => new Date(Date.now() + 330 * 60_000 + offset * 86_400_000).toISOString().slice(0, 10);
let key = 0;
const p = {} as Record<"admin" | "manager" | "member" | "outsider" | "coordinator" | "assignee", TaskActor>;
const t: Record<string, number> = {};
let formId = 0;
let deptA = 0;

async function makeForm(name: string): Promise<number> {
  const created = await createModuleType("TICKET", { code: `K1103_${Date.now().toString(36).toUpperCase()}_${(key += 1)}`, name }, p.admin);
  if (!created.ok) throw new Error(created.message);
  const saved = await saveTypeDraft("TICKET", created.value.id, { name, form: [], settings: { access: { mode: "EVERYONE", departmentIds: [], userIds: [] }, defaultPriority: "NORMAL", requesterPriority: true } }, p.admin);
  if (!saved.ok) throw new Error(saved.message);
  const published = await publishTypeDraft("TICKET", created.value.id, p.admin);
  if (!published.ok) throw new Error(published.message);
  const [category] = await q<{ id: number }>("SELECT id FROM ticket_categories WHERE code = 'IT_SOFTWARE'");
  const connection = await getDbPool().getConnection();
  try {
    await saveTicketFormSetup(created.value.id, category!.id, [p.coordinator.id], p.admin.id, connection);
  } finally {
    connection.release();
  }
  return created.value.id;
}
async function raise(title: string, by: TaskActor): Promise<number> {
  const result = await raiseTicket({ typeId: formId, title, description: "Ticket analytics v1.103.0.", priority: "NORMAL", requiredOn: day(2), fields: {}, files: [], submissionKey: `k1103-${Date.now().toString(36)}-${(key += 1)}` }, by);
  if (!result.ok) throw new Error(result.message);
  return result.value.id;
}
async function assign(ticketId: number) {
  const assigned = await assignTicket({ ticketId, assigneeId: p.assignee.id, targetDate: day(3), remarks: "Please", rowVersion: null }, p.coordinator);
  if (!assigned.ok) throw new Error(assigned.message);
}
async function resolve(ticketId: number) {
  const done = await workOnTicket({ ticketId, step: "RESOLVE", remarks: "Done", rowVersion: null }, p.assignee);
  if (!done.ok) throw new Error(done.message);
}
const set = (id: number, columns: Record<string, unknown>) => q(`UPDATE tickets SET ${Object.keys(columns).map((c) => `${c} = ?`).join(", ")} WHERE id = ?`, [...Object.values(columns), id]);
const ago = (days: number) => new Date(Date.now() - days * 86_400_000);

beforeAll(async () => {
  p.admin = actor(await createUser({ name: "K1103 Admin", roles: ["USER", "IT_ADMIN"] }), "K1103 Admin", ["USER", "IT_ADMIN"]);
  p.manager = actor(await createUser({ name: "K1103 Manager" }), "K1103 Manager");
  deptA = await createDepartment(null);
  p.member = actor(await createUser({ name: "K1103 Member", managerId: p.manager.id, departmentId: deptA }), "K1103 Member");
  p.outsider = actor(await createUser({ name: "K1103 Outsider" }), "K1103 Outsider");
  p.coordinator = actor(await createUser({ name: "K1103 Coordinator" }), "K1103 Coordinator");
  p.assignee = actor(await createUser({ name: "K1103 Assignee" }), "K1103 Assignee");
  formId = await makeForm("K1103 Software help");

  // closedNow: raised 40 days ago, completed by IT 35 days ago, closed 3 days ago (in Last 30 days by closing date only).
  t.closedNow = await raise("K1103 closed recently", p.member);
  await assign(t.closedNow);
  await resolve(t.closedNow);
  await set(t.closedNow, { status: "CLOSED", close_kind: "CONFIRMED", submitted_at: ago(40), resolved_at: ago(35), closed_at: ago(3) });
  // closedBefore: closed 45 days ago (the previous 30 days).
  t.closedBefore = await raise("K1103 closed before", p.outsider);
  await assign(t.closedBefore);
  await resolve(t.closedBefore);
  await set(t.closedBefore, { status: "CLOSED", close_kind: "AUTO", submitted_at: ago(60), resolved_at: ago(50), closed_at: ago(45) });
  // awaiting: completed by IT in the period, not closed (Completed by IT counts it, Closed doesn't).
  t.awaiting = await raise("K1103 awaiting confirmation", p.member);
  await assign(t.awaiting);
  await resolve(t.awaiting);
  // targetOverdue: Target date passed.
  t.targetOverdue = await raise("K1103 target passed", p.member);
  await assign(t.targetOverdue);
  await set(t.targetOverdue, { due_at: ago(2) });
  // requiredOverdue: no Target date, Required date passed (TD-058: now overdue).
  t.requiredOverdue = await raise("K1103 required passed", p.member);
  await set(t.requiredOverdue, { required_on: day(-3), due_at: null });
  // requiredToday: Required date today: not overdue until the end of the India day.
  t.requiredToday = await raise("K1103 required today", p.outsider);
  await set(t.requiredToday, { required_on: day(0), due_at: null });
  // binned: in the Super Admin bin, overdue and closed: never counted.
  t.binned = await raise("K1103 binned", p.member);
  await set(t.binned, { status: "CLOSED", closed_at: ago(2), deleted_at: ago(1) });
});

const ours = <T extends { title?: string }>(rows: T[]): T[] => rows.filter((row) => (row.title ?? "").startsWith("K1103"));
const viewer = (who: TaskActor) => ({ id: who.id, roles: who.roles });

describe("TD-057: Closed (by closing date) beside Completed by IT (D-564)", () => {
  it("KPI = independent SQL = the closed register, this period and the previous one", async () => {
    const data = await import("@/server/analytics/modules/tickets/data");
    const context = await data.ticketBoardContext(viewer(p.admin), { scope: "ORGANISATION", period: "30d", form: String(formId) });
    const overview = await data.loadOverview(context);
    const [sql] = await q<{ n: number }>(
      "SELECT COUNT(*) AS n FROM tickets k JOIN module_type_versions v ON v.id = k.type_version_id WHERE v.type_id = ? AND k.deleted_at IS NULL AND k.status = 'CLOSED' AND k.closed_at >= ? AND k.closed_at < ?",
      [formId, data.istStart(context.period.from), data.istEnd(context.period.to)],
    );
    expect(overview.closedByDate).toBe(Number(sql!.n));
    expect(overview.closedByDate).toBe(1); // closedNow only (closedBefore is earlier; the binned one never counts)
    expect(overview.closedByDateBefore).toBe(1); // closedBefore
    const register = await data.loadRegister({ ...context, query: { ...context.query, view: "closed" } }, "closed", 100);
    expect(register.page.total).toBe(overview.closedByDate);
    expect(register.rows.map((row) => row.id)).toEqual([t.closedNow]);
    // Completed by IT keeps the IT completion basis: of the tickets raised in the period (D-501).
    expect(overview.now.completed).toBe(1); // awaiting (raised and completed in the period)
  });
});

describe("TD-058: Overdue now = the Target date, else the Required date (D-565)", () => {
  it("KPI = independent SQL = register = the Assignees (now) overdue column, for each scope", async () => {
    const data = await import("@/server/analytics/modules/tickets/data");
    for (const [who, scope] of [
      [p.admin, "ORGANISATION"],
      [p.manager, "TEAM"],
      [p.member, "MINE"],
      [p.outsider, "MINE"],
    ] as const) {
      const context = await data.ticketBoardContext(viewer(who), { scope, form: String(formId) });
      const overview = await data.loadOverview(context);
      const register = await data.loadRegister({ ...context, query: { ...context.query, view: "overdue" } }, "overdue", 100);
      const ids = register.rows.map((row) => row.id);
      expect(overview.overdueNow, `${who.name} ${scope}`).toBe(register.page.total);
      expect(overview.assignees.reduce((sum, row) => sum + row.overdue, 0)).toBe(register.page.total);
      expect(ids).not.toContain(t.binned);
      expect(ids).not.toContain(t.requiredToday);
      if (scope !== "MINE" || who === p.member) {
        expect(ids).toEqual(expect.arrayContaining([t.targetOverdue, t.requiredOverdue]));
        // The oldest due first: the Required date (3 days ago, end of day) before the Target date (2 days ago).
        expect(ids.indexOf(t.requiredOverdue!)).toBeLessThan(ids.indexOf(t.targetOverdue!));
      } else expect(ids).toEqual([]);
    }
    const [sql] = await q<{ n: number }>(
      `SELECT COUNT(*) AS n FROM tickets k JOIN module_type_versions v ON v.id = k.type_version_id
       WHERE v.type_id = ? AND k.deleted_at IS NULL AND k.status IN ('NEW', 'ASSIGNED', 'IN_PROGRESS', 'REOPENED')
         AND COALESCE(k.due_at, TIMESTAMP(k.required_on) + INTERVAL 1110 MINUTE) < UTC_TIMESTAMP()`,
      [formId],
    );
    const context = await data.ticketBoardContext(viewer(p.admin), { scope: "ORGANISATION", form: String(formId) });
    expect((await data.loadOverview(context)).overdueNow).toBe(Number(sql!.n));
    expect(Number(sql!.n)).toBe(2);
  });

  it("Status by group and Overdue now now agree on the same tickets", async () => {
    const data = await import("@/server/analytics/modules/tickets/data");
    const context = await data.ticketBoardContext(viewer(p.admin), { scope: "ORGANISATION", form: String(formId), period: "7d", timely: "OVERDUE", tab: "register" });
    const register = await data.loadRegister(context, "raised", 100);
    expect(register.rows.map((row) => row.id).sort()).toEqual([t.targetOverdue, t.requiredOverdue].sort());
  });
});

describe("Background export of the Ticket register (D-566, audit bug 8)", () => {
  const files: string[] = [];
  afterAll(async () => {
    const { exportDir } = await import("@/server/reports/background");
    for (const file of files) await fs.rm(path.join(exportDir(), file), { force: true }).catch(() => undefined);
  });

  it("cleanQuery keeps the register's own filters and search, drops everything else", async () => {
    const { cleanQuery } = await import("@/server/reports/run");
    expect(cleanQuery({ scope: "TEAM", form: "12", view: "overdue", sort: "number", dir: "desc", q: " K1103 help ", tstatus: "NEW", evil: "x", dept: "1; DROP", period: "30d" })).toEqual({ scope: "TEAM", form: "12", view: "overdue", sort: "number", dir: "desc", q: "K1103 help", tstatus: "NEW", period: "30d" });
    expect(cleanQuery({ q: "<script>" })).toEqual({});
  });

  it("the report = the register on screen (same rows, same order), cut by the row cap with a note", async () => {
    const { runReport, cleanQuery } = await import("@/server/reports/run");
    const { rowCap } = await import("@/server/reports/catalogue");
    const data = await import("@/server/analytics/modules/tickets/data");
    const raw = { scope: "ORGANISATION", period: "90d", form: String(formId), view: "all", sort: "number", dir: "desc", q: "K1103" };
    const context = await data.ticketBoardContext(viewer(p.admin), raw);
    const screen = await data.loadRegister(context, "all", 100);
    const ran = await runReport("ticket_register", cleanQuery(raw), viewer(p.admin));
    expect(ran).not.toBeNull();
    expect(ran!.result.truncated).toBe(false);
    expect(ran!.result.rows.map((row) => row[0])).toEqual(screen.rows.map((row) => row.ticketNo));
    expect(ran!.result.rows.length).toBe(screen.page.total);
    expect(screen.page.total).toBe(6); // every K1103 ticket except the binned one
    const cut = await rowCap.run(2, () => runReport("ticket_register", cleanQuery(raw), viewer(p.admin)));
    expect(cut!.result.rows.length).toBe(2);
    expect(cut!.result.truncated).toBe(true);
  });

  it("a forged scope never widens: the manager's report sees only the reporting line's tickets", async () => {
    const { runReport, cleanQuery } = await import("@/server/reports/run");
    for (const scope of ["TEAM", "ORGANISATION"]) {
      const ran = await runReport("ticket_register", cleanQuery({ scope, period: "90d", form: String(formId), view: "all" }), viewer(p.manager));
      expect(ran!.scope.kind, scope).not.toBe("ORGANISATION");
      // The member's four live tickets (closed recently, awaiting, two overdue); the binned one never.
      expect(ran!.result.rows.map((row) => row[1]).sort(), scope).toEqual(["K1103 awaiting confirmation", "K1103 closed recently", "K1103 required passed", "K1103 target passed"]);
    }
  });

  it("runs as a real background job (IT only), with the person's permissions when it runs", async () => {
    const { requestExport, runExportJob } = await import("@/server/reports/background");
    const { cleanQuery } = await import("@/server/reports/run");
    const query = cleanQuery({ scope: "ORGANISATION", period: "90d", form: String(formId), view: "overdue" });
    expect(await requestExport(viewer(p.member), "ticket_register", query, "csv")).toEqual({ ok: false, message: "Not found." });
    const asked = await requestExport(viewer(p.admin), "ticket_register", query, "csv");
    expect(asked.ok).toBe(true);
    const id = (asked as { id: number }).id;
    expect(await runExportJob(id)).toBe("DONE");
    const [job] = await q<{ status: string; row_count: number; file_name: string; query_json: unknown }>("SELECT status, row_count, file_name, query_json FROM export_jobs WHERE id = ?", [id]);
    files.push(job!.file_name);
    expect(job!.status).toBe("DONE");
    expect(Number(job!.row_count)).toBe(2); // the two overdue tickets
    const { exportDir } = await import("@/server/reports/background");
    const csv = await fs.readFile(path.join(exportDir(), job!.file_name), "utf8");
    expect(csv).toContain("K1103 target passed");
    expect(csv).toContain("K1103 required passed");
    expect(csv).not.toContain("K1103 binned");
    await q("DELETE FROM export_jobs WHERE id = ?", [id]);
  });
});

describe("ticket choices stay scoped (nothing widened by the new view)", () => {
  it("the closed view is scoped like every view", async () => {
    const data = await import("@/server/analytics/modules/tickets/data");
    const context = await data.ticketBoardContext(viewer(p.outsider), { scope: "ORGANISATION", period: "90d", view: "closed", tab: "register" });
    expect(context.scope.kind).not.toBe("ORGANISATION");
    const register = await data.loadRegister(context, "closed", 100);
    expect(ours(register.rows).map((row) => row.id)).toEqual([t.closedBefore]);
  });
});
