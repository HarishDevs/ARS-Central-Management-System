import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { NextRequest } from "next/server";
import { getDbPool } from "@/lib/db/client";
import { createWorkflow, decideTask, publishVersion, submitRequest, type Actor } from "@/server/approvals/service";
import { generalTypeVersion } from "@/lib/db/repositories/work.repository";
import { analyticsTickets } from "@/lib/db/repositories/ticket-analytics.repository";
import { classifyTicket, ticketDue } from "@/server/tickets/status-summary";
import { istEnd, istStart } from "@/server/analytics/core/context";
import type { ModuleCode } from "@/types/auth";
import type { Viewer } from "@/server/analytics/scope";
import { createDepartment, createUser, pendingTaskKey } from "./helpers";

// v1.105.0 (D-578..D-586; governance D-432 §4.1, §5.2): People & Departments
// and SLA & Compliance on real MySQL. Every loader and the export routes are
// called directly (no UI):
//  - every People figure of a person EQUALS the module's own figure for that
//    person (Task / Request Register totals with the assignee / raiser filter,
//    Approver Performance, the Information Register by sender, Acknowledgement
//    Performance, Meeting action owners, Ticket assignees), for the same scope
//    and period; department / HOD / manager rows are the sums of their people;
//  - SLA counts EQUAL the module's own (approvals: loadSla; tasks: the Task
//    Register's completed on time / late and overdue; tickets: the Ticket
//    register's timeliness), and the Breach Register total is the sum;
//  - My team = the whole reporting line (D-538); a forged scope never widens;
//    the Super Admin bin never counts; the export routes give the same rows;
//    the old /api/analytics/export?kind=employees|departments redirects (TD-075).
//
//   top ← mid ← leaf   (top, leaf and quiet (inactive) in department D; hod heads D)    outsider (department E)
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

const people = await import("@/server/analytics/modules/people/data");
const rules = await import("@/server/analytics/modules/people/rules");
const sla = await import("@/server/analytics/modules/sla/data");
const slaRules = await import("@/server/analytics/modules/sla/rules");
const approvals = await import("@/server/analytics/modules/approvals/data");
const tasks = await import("@/server/analytics/modules/tasks/data");
const info = await import("@/server/analytics/modules/information/data");
const meetings = await import("@/server/analytics/modules/meetings/data");
const tickets = await import("@/server/analytics/modules/tickets/data");
const { loadSla } = await import("@/lib/db/repositories/analytics.repository");
const sharedExport = await import("@/app/api/analytics/[module]/export/route");
const oldExport = await import("@/app/api/analytics/export/route");

const db = () => getDbPool();
const tag = Date.now().toString(36).toUpperCase();
let seq = 0;
const p = {} as Record<"admin" | "hod" | "top" | "mid" | "leaf" | "outsider" | "quiet", Actor & { name: string }>;
const dept = { d: 0, e: 0 };
const ids: Record<string, number> = {};
let workflowId = 0;
let taskVersion = 0;
let ticketCategory = 0;
const ALL_MODULES: ModuleCode[] = ["APPROVAL", "TASK", "PROJECT", "INFORMATION", "MEETING", "TICKET"];
const viewerOf = (who: Actor): Viewer => ({ id: who.id, roles: who.roles });
const RAW = { period: "30d" };
const at = (hours: number | null | undefined) => (hours === null || hours === undefined ? null : new Date(Date.now() + hours * 3_600_000));

async function task(name: string, assignee: number, fields: { status?: string; due?: number | null; created?: number; completed?: number | null; deleted?: boolean; priority?: string } = {}): Promise<number> {
  seq += 1;
  const [result] = await db().query<ResultSetHeader>(
    `INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, due_at, form_data_json, created_at, completed_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, JSON_OBJECT(), ?, ?, ?)`,
    [`P15-${tag}-${seq}`.slice(0, 30), taskVersion, `V1105 ${name}`, fields.priority ?? "HIGH", fields.status ?? "OPEN", p.admin.id, assignee, p.admin.id, at(fields.due), at(fields.created ?? -2), at(fields.completed), fields.deleted ? new Date() : null],
  );
  ids[name] = result.insertId;
  return result.insertId;
}
async function ticket(name: string, requester: number, assignee: number | null, fields: { status?: string; due?: number; submitted?: number; resolved?: number | null }): Promise<number> {
  seq += 1;
  const [result] = await db().query<ResultSetHeader>(
    "INSERT INTO tickets (ticket_no, category_id, type_version_id, title, form_data_json, requester_id, priority, status, assignee_id, due_at, submitted_at, resolved_at, closed_at, submission_key) VALUES (?, ?, ?, ?, '{}', ?, 'HIGH', ?, ?, ?, ?, ?, ?, ?)",
    [`P15-${tag}-${seq}`.slice(0, 30), ticketCategory, (await generalTypeVersion())!.versionId, `V1105 ${name}`, requester, fields.status ?? "IN_PROGRESS", assignee, at(fields.due), at(fields.submitted ?? -48), at(fields.resolved), fields.status === "CLOSED" ? at(fields.resolved) : null, `k${tag}${seq}`],
  );
  ids[name] = result.insertId;
  return result.insertId;
}
async function meeting(name: string, coordinator: number, fields: { momDue: number; submitted?: number | null; status?: string }): Promise<number> {
  seq += 1;
  const end = at(-30)!;
  const [result] = await db().query<ResultSetHeader>(
    "INSERT INTO meetings (meeting_no, title, type_id, owner_id, coordinator_id, confidentiality, status, scheduled_start, scheduled_end, mom_due_at, mom_submitted_at, created_by) VALUES (?, ?, 1, ?, ?, 'GENERAL', ?, ?, ?, ?, ?, ?)",
    [`P15-${tag}-${seq}`.slice(0, 30), `V1105 ${name}`, coordinator, coordinator, fields.status ?? "AWAITING_MOM", new Date(end.getTime() - 3_600_000), end, at(fields.momDue), at(fields.submitted), coordinator],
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
  p.admin = actor(await createUser({ name: "P15 Admin", roles: ["USER", "IT_ADMIN"] }), "P15 Admin", ["USER", "IT_ADMIN"]);
  p.hod = actor(await createUser({ name: "P15 HOD" }), "P15 HOD");
  dept.d = await createDepartment(p.hod.id);
  dept.e = await createDepartment(null);
  p.top = actor(await createUser({ name: "P15 Top", departmentId: dept.d }), "P15 Top");
  p.mid = actor(await createUser({ name: "P15 Mid", managerId: p.top.id }), "P15 Mid");
  p.leaf = actor(await createUser({ name: "P15 Leaf", managerId: p.mid.id, departmentId: dept.d }), "P15 Leaf");
  p.outsider = actor(await createUser({ name: "P15 Outsider", departmentId: dept.e }), "P15 Outsider");
  p.quiet = actor(await createUser({ name: "P15 Quiet", departmentId: dept.d, active: false }), "P15 Quiet");
  taskVersion = (await generalTypeVersion())!.versionId;
  const [[category]] = await db().query<RowDataPacket[]>("SELECT id FROM ticket_categories WHERE code = 'IT_HARDWARE'");
  ticketCategory = Number(category!.id);

  // Tasks: overdue, approaching (due in 10 h), on time, late, binned, and one held by an inactive person.
  await task("leaf-overdue", p.leaf.id, { due: -50 });
  await task("leaf-approaching", p.leaf.id, { due: 10 });
  await task("mid-overdue", p.mid.id, { due: -3, priority: "URGENT" });
  await task("top-on-time", p.top.id, { status: "COMPLETED", created: -40, due: 10, completed: -1 });
  await task("top-late", p.top.id, { status: "COMPLETED", created: -400, due: -300, completed: -2 }); // 298 h late: High
  await task("outsider-overdue", p.outsider.id, { due: -24 * 40 });
  await task("leaf-binned", p.leaf.id, { due: -10, deleted: true });
  await task("quiet-open", p.quiet.id, { due: -5 });

  const created = await createWorkflow(
    {
      code: `P15_${tag}`,
      name: `V1105 type ${tag}`,
      kind: "PREDEFINED",
      requestPrefix: "PX",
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
  ids.approved = await raise(p.leaf, "P15 approved");
  const decided = await decideTask({ requestId: ids.approved, taskKey: await pendingTaskKey(ids.approved, p.hod.id), decision: "APPROVE" }, p.hod);
  if (!decided.ok) throw new Error(decided.message);
  ids.waiting = await raise(p.top, "P15 waiting");
  ids.outsiderRequest = await raise(p.outsider, "P15 outsider");
  await db().query("UPDATE approval_tasks SET due_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 DAY) WHERE request_id = ? AND status = 'PENDING'", [ids.waiting]);
  // The approved one was decided after its due time (late), the outsider's step is far from due.
  await db().query("UPDATE approval_tasks SET due_at = DATE_SUB(decided_at, INTERVAL 3 HOUR) WHERE request_id = ? AND decided_at IS NOT NULL", [ids.approved]);
  await db().query("UPDATE approval_tasks SET due_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 5 DAY) WHERE request_id = ? AND status = 'PENDING'", [ids.outsiderRequest]);

  // Tickets: assigned to leaf (overdue), to top (completed late), to mid (completed on time).
  await ticket("leaf-ticket-overdue", p.outsider.id, p.leaf.id, { due: -20 });
  await ticket("top-ticket-late", p.leaf.id, p.top.id, { status: "AWAITING_CONFIRMATION", due: -30, resolved: -5 });
  await ticket("mid-ticket-ok", p.leaf.id, p.mid.id, { status: "CLOSED", due: 30, resolved: -6 });

  // Meetings (MOM): coordinated by leaf, one MOM late, one overdue (not submitted).
  await meeting("leaf-mom-late", p.leaf.id, { momDue: -20, submitted: -10, status: "MOM_SUBMITTED" });
  await meeting("leaf-mom-overdue", p.leaf.id, { momDue: -2 });
}, 180_000);

afterAll(async () => {
  await db().query("UPDATE tasks SET deleted_at = UTC_TIMESTAMP() WHERE task_no LIKE ?", [`P15-${tag}-%`]);
  await db().query("UPDATE tickets SET deleted_at = UTC_TIMESTAMP() WHERE ticket_no LIKE ?", [`P15-${tag}-%`]);
  await db().query("UPDATE meetings SET deleted_at = UTC_TIMESTAMP() WHERE meeting_no LIKE ?", [`P15-${tag}-%`]);
  await db().query("UPDATE approval_requests r JOIN workflow_versions v ON v.id = r.workflow_version_id SET r.deleted_at = UTC_TIMESTAMP() WHERE v.workflow_id = ?", [workflowId]);
});

const pctx = (who: Actor, extra: Record<string, string> = {}) => people.peopleContext(viewerOf(who), { ...RAW, ...extra });
const mine = () => new Set(Object.values(p).map((item) => item.id));

describe("People & Departments: each person's figure = the module's own figure for that person", () => {
  const cases: [string, () => Actor, Record<string, string>][] = [
    ["Admin, Whole organisation", () => p.admin, { scope: "ORGANISATION" }],
    ["HOD, My department", () => p.hod, { scope: "DEPARTMENT" }],
    ["top, My team (two levels)", () => p.top, { scope: "TEAM" }],
    ["mid, My team, last 90 days", () => p.mid, { scope: "TEAM", period: "90d" }],
  ];
  for (const [label, who, extra] of cases) {
    it(label, async () => {
      const context = await pctx(who(), extra);
      expect(context.scope.kind).toBe(extra.scope);
      const rows = (await people.loadPeopleRows(context)).filter((row) => mine().has(row.id));
      expect(rows.length).toBeGreaterThan(0);
      const viewer = viewerOf(who());
      const raw = { ...RAW, ...extra };
      const taskTotal = async (view: string, more: Record<string, string>) => (await tasks.loadRegister(await tasks.taskBoardContext(viewer, { ...raw, tab: "register", view, ...more }))).page.total;
      const requestTotal = async (view: string, more: Record<string, string>) => (await approvals.loadRegister(await approvals.approvalContext(viewer, { ...raw, tab: "register", view, ...more }))).page.total;
      const approverRows = (await approvals.loadApprovers(await approvals.approvalContext(viewer, raw))).performance.rows;
      const infoContext = await info.infoBoardContext(viewer, raw);
      const ackRows = (await info.loadEmployeeRanking(infoContext, 1000, 1)).rows;
      const ownerRows = (await meetings.loadOwners(await meetings.meetingBoardContext(viewer, raw), 1000, 1)).rows;
      const assignees = (await tickets.loadOverview(await tickets.ticketBoardContext(viewer, raw))).assignees;
      for (const row of rows) {
        const f = row.figures;
        const a = { assignee: String(row.id) };
        expect({ who: row.name, created: f.tasksAssigned, completed: f.tasksCompleted, open: f.tasksOpen, overdue: f.tasksOverdue, onTime: f.tasksOnTime, late: f.tasksLate }).toEqual({
          who: row.name,
          created: await taskTotal("created", a),
          completed: await taskTotal("completed", a),
          open: await taskTotal("open", a),
          overdue: await taskTotal("overdue", a),
          onTime: await taskTotal("completed", { ...a, timely: "on_time" }),
          late: await taskTotal("completed", { ...a, timely: "late" }),
        });
        const r = { raiser: String(row.id) };
        expect({ who: row.name, raised: f.raised, open: f.raisedOpen, overdue: f.raisedOverdue }).toEqual({ who: row.name, raised: await requestTotal("raised", r), open: await requestTotal("open", r), overdue: await requestTotal("overdue", r) });
        const approver = approverRows.find((item) => item.id === row.id);
        expect({ who: row.name, decisions: f.decisions, waiting: f.waiting, overdue: f.approvalsOverdue }).toEqual({ who: row.name, decisions: approver?.decisions ?? 0, waiting: approver?.pending ?? 0, overdue: approver?.overdue ?? 0 });
        const published = (await info.loadItemRegister(await info.infoBoardContext(viewer, { ...raw, tab: "register", view: "published", sender: String(row.id) }), "published", 10, 1)).page.total;
        expect(f.infoPublished, `${row.name} info`).toBe(published);
        const ack = ackRows.find((item) => item.id === row.id);
        expect({ eligible: f.ackEligible, acked: f.acked, pending: f.acksPending }).toEqual({ eligible: ack?.eligible ?? 0, acked: ack?.acknowledged ?? 0, pending: ack?.pending ?? 0 });
        const owner = ownerRows.find((item) => item.id === row.id);
        expect({ open: f.actionsOpen, overdue: f.actionsOverdue }).toEqual({ open: owner?.open ?? 0, overdue: owner?.overdue ?? 0 });
        const assignee = assignees.find((item) => item.id === row.id);
        expect({ who: row.name, open: f.ticketsOpen, overdue: f.ticketsOverdue }).toEqual({ who: row.name, open: assignee?.open ?? 0, overdue: assignee?.overdue ?? 0 });
      }
      // The totals over everyone in the scope equal the Task Analytics overview (the same scope, by assignee).
      const all = await people.loadPeopleRows(context);
      const overview = await tasks.loadOverview(await tasks.taskBoardContext(viewer, raw));
      expect(all.reduce((sum, row) => sum + row.figures.tasksOverdue, 0)).toBe(overview.now.overdue);
      expect(all.reduce((sum, row) => sum + row.figures.tasksOpen, 0)).toBe(overview.open);
    });
  }

  it("department rows are the sums of their people and equal the Task Register with the department filter", async () => {
    const context = await pctx(p.admin, { scope: "ORGANISATION" });
    const rows = await people.loadPeopleRows(context);
    const departments = (await people.loadDepartments(context, rows))!;
    const d = departments.find((row) => row.id === dept.d)!;
    const members = rows.filter((row) => row.departmentId === dept.d);
    expect(d.figures.tasksOverdue).toBe(members.reduce((sum, row) => sum + row.figures.tasksOverdue, 0));
    expect(d.people).toBe(members.filter((row) => row.active).length);
    const viewer = viewerOf(p.admin);
    const total = async (view: string) => (await tasks.loadRegister(await tasks.taskBoardContext(viewer, { ...RAW, scope: "ORGANISATION", tab: "register", view, dept: String(dept.d) }))).page.total;
    expect({ open: d.figures.tasksOpen, overdue: d.figures.tasksOverdue, completed: d.figures.tasksCompleted }).toEqual({ open: await total("open"), overdue: await total("overdue"), completed: await total("completed") });
    // HOD and reporting-manager groups add up their people too.
    const byHod = rules.groupPeople(rows, "hod").find((row) => row.id === p.hod.id)!;
    expect(byHod.figures.tasksOpen).toBe(members.reduce((sum, row) => sum + row.figures.tasksOpen, 0));
    const byManager = rules.groupPeople(rows, "manager").find((row) => row.id === p.top.id)!;
    expect(byManager.members).toBe(1); // mid reports to top
    expect(byManager.figures.tasksOverdue).toBe(rows.find((row) => row.id === p.mid.id)!.figures.tasksOverdue);
  });

  it("My team is the whole reporting line; the inactive person counts only with figures; the bin never counts", async () => {
    const team = await people.loadPeopleRows(await pctx(p.top, { scope: "TEAM" }));
    expect(team.map((row) => row.id).sort()).toEqual([p.top.id, p.mid.id, p.leaf.id].sort());
    const org = await people.loadPeopleRows(await pctx(p.admin, { scope: "ORGANISATION" }));
    const quiet = org.find((row) => row.id === p.quiet.id)!;
    expect(quiet.active).toBe(false);
    expect(quiet.figures.tasksOpen).toBe(1);
    const leaf = org.find((row) => row.id === p.leaf.id)!;
    expect(leaf.figures.tasksOverdue).toBe(1); // the binned one is left out
    // The headcount counts active accounts only.
    const overview = await people.loadWorkforce(await pctx(p.admin, { scope: "ORGANISATION", dept: String(dept.d) }));
    expect(overview.headcount).toBe(2); // top, leaf (quiet is inactive)
  });

  it("a forged scope never widens; Department Performance only for My department(s) / Whole organisation", async () => {
    const forged = await pctx(p.leaf, { scope: "ORGANISATION" });
    expect(forged.scope.kind).not.toBe("ORGANISATION");
    const rows = await people.loadPeopleRows(forged);
    expect(rows.some((row) => row.id === p.outsider.id)).toBe(false);
    expect(await people.loadDepartments(await pctx(p.top, { scope: "TEAM" }))).toBeNull();
    expect(await people.loadDepartments(await pctx(p.hod, { scope: "DEPARTMENT" }))).not.toBeNull();
    const hod = await people.loadPeopleRows(await pctx(p.hod, { scope: "DEPARTMENT" }));
    expect(hod.some((row) => row.id === p.outsider.id)).toBe(false);
    expect(hod.some((row) => row.id === p.leaf.id)).toBe(true);
  });

  it("an old Employee-board sort still sorts the same column", async () => {
    const context = await pctx(p.admin, { scope: "ORGANISATION", sort: "tasks_open" });
    expect(context.query.sort).toBe("tasks_open");
    // An old value with no column of that name maps to its column, largest first (as the old board sorted it).
    const pending = await pctx(p.admin, { sort: "pending" });
    expect({ sort: pending.query.sort, dir: pending.query.dir }).toEqual({ sort: "waiting", dir: "desc" });
  });
});

describe("SLA & Compliance: each module's counts = the module's own", () => {
  const cases: [string, () => Actor, Record<string, string>][] = [
    ["Admin, Whole organisation", () => p.admin, { scope: "ORGANISATION" }],
    ["HOD, My department", () => p.hod, { scope: "DEPARTMENT" }],
    ["top, My team", () => p.top, { scope: "TEAM" }],
    ["leaf, My requests", () => p.leaf, { scope: "MINE" }],
  ];
  for (const [label, who, extra] of cases) {
    it(label, async () => {
      const viewer = viewerOf(who());
      const raw = { ...RAW, ...extra };
      const context = await sla.slaContext(viewer, raw);
      const counts = await sla.loadSlaCounts(context);
      // Approvals: loadSla's own states (working-hours response times).
      const ac = await approvals.approvalContext(viewer, raw);
      const s = await loadSla(ac.scope, viewer, { period: ac.filter.period, workflowId: null, departmentId: null });
      expect(counts.approvals!.counts).toMatchObject({ WITHIN: s.COMPLETED_WITHIN, LATE: s.COMPLETED_AFTER, OVERDUE: s.BREACHED, APPROACHING: s.APPROACHING, ON_TRACK: s.WITHIN, PAUSED: s.PAUSED });
      // Tasks: the Task Register's completed on time / late, and overdue now.
      const taskTotal = async (view: string, more: Record<string, string> = {}) => (await tasks.loadRegister(await tasks.taskBoardContext(viewer, { ...raw, tab: "register", view, ...more }))).page.total;
      expect({ within: counts.tasks!.counts.WITHIN, late: counts.tasks!.counts.LATE, overdue: counts.tasks!.counts.OVERDUE }).toEqual({ within: await taskTotal("completed", { timely: "on_time" }), late: await taskTotal("completed", { timely: "late" }), overdue: await taskTotal("overdue") });
      // Tickets: the Ticket register's timeliness (tickets raised in the period, with a due).
      const ticketTotal = async (timely: string) => (await tickets.loadRegister(await tickets.ticketBoardContext(viewer, { ...raw, tab: "register", view: "raised", timely }))).page.total;
      expect({ late: counts.tickets!.counts.LATE, overdue: counts.tickets!.counts.OVERDUE }).toEqual({ late: await ticketTotal("DELAY"), overdue: await ticketTotal("OVERDUE") });
      const tc = await tickets.ticketBoardContext(viewer, raw);
      const raised = await analyticsTickets(tc.ticketScope, istStart(tc.period.from), istEnd(tc.period.to));
      expect(counts.tickets!.counts.WITHIN).toBe(raised.filter((row) => ticketDue(row) && classifyTicket(row, tc.now) === "ON_TIME").length);
      // The Breach Register's "breached" list = done late + open past due, over every module.
      const register = await sla.loadBreachRegister(context, 100, 1);
      const breaches = Object.values(counts).reduce((sum, item) => sum + slaRules.breaches(item!.counts), 0);
      expect(register.page.total).toBe(breaches);
      for (const row of register.rows) expect(["LATE", "OVERDUE"]).toContain(row.state);
      // Information has no SLA (no deadline).
      expect(Object.keys(counts)).not.toContain("information");
    });
  }

  it("the seeded records: states, severity, approaching, MOM, record links; the bin never counts", async () => {
    const context = await sla.slaContext(viewerOf(p.admin), { ...RAW, scope: "ORGANISATION", view: "all", q: "V1105" });
    const rows = (await sla.loadBreachRegister(context, 100, 1)).rows;
    const byRef = (title: string) => rows.find((row) => row.title.includes(title));
    expect(byRef("leaf-overdue")).toMatchObject({ module: "tasks", state: "OVERDUE", severity: "medium" });
    expect(byRef("top-late")).toMatchObject({ module: "tasks", state: "LATE", severity: "high" });
    expect(byRef("top-on-time")).toMatchObject({ state: "WITHIN", severity: null });
    expect(byRef("leaf-approaching")).toMatchObject({ state: "APPROACHING" });
    expect(byRef("outsider-overdue")).toMatchObject({ severity: "high" });
    expect(byRef("leaf-binned")).toBeUndefined();
    expect(byRef("leaf-mom-late")).toMatchObject({ module: "meetings", state: "LATE", severity: "low" });
    expect(byRef("leaf-mom-overdue")).toMatchObject({ module: "meetings", state: "OVERDUE" });
    expect(byRef("leaf-ticket-overdue")).toMatchObject({ module: "tickets", state: "OVERDUE" });
    expect(byRef("top-ticket-late")).toMatchObject({ module: "tickets", state: "LATE", severity: "medium" });
    expect(byRef("mid-ticket-ok")).toMatchObject({ module: "tickets", state: "WITHIN" });
    expect(slaRules.recordPath("tasks", byRef("leaf-overdue")!.linkId)).toBe(`/users/tasks/${ids["leaf-overdue"]}`);
    expect(slaRules.recordPath("meetings", byRef("leaf-mom-late")!.linkId)).toBe(`/users/meetings/${ids["leaf-mom-late"]}`);
    // Severity and person / department filters narrow the same set.
    const high = await sla.loadBreachRegister(await sla.slaContext(viewerOf(p.admin), { ...RAW, scope: "ORGANISATION", sev: "high", q: "V1105" }), 100, 1);
    expect(high.rows.every((row) => row.severity === "high")).toBe(true);
    const leafOnly = await sla.loadBreachRegister(await sla.slaContext(viewerOf(p.admin), { ...RAW, scope: "ORGANISATION", person: String(p.leaf.id), view: "all" }), 100, 1);
    expect(leafOnly.rows.length).toBeGreaterThan(0);
    expect(leafOnly.rows.every((row) => row.personId === p.leaf.id)).toBe(true);
  });

  it("My team never sees the outsider's records; a forged scope never widens; monthly trend months before a module's data are null", async () => {
    const team = await sla.loadBreachRegister(await sla.slaContext(viewerOf(p.top), { ...RAW, scope: "TEAM", view: "all" }), 100, 1);
    expect(team.rows.some((row) => row.title.includes("outsider-overdue"))).toBe(false);
    expect(team.rows.some((row) => row.title.includes("leaf-overdue"))).toBe(true);
    const forged = await sla.slaContext(viewerOf(p.leaf), { ...RAW, scope: "ORGANISATION" });
    expect(forged.scope.kind).not.toBe("ORGANISATION");
    const rows = (await sla.loadBreachRegister(forged, 100, 1)).rows;
    expect(rows.some((row) => row.title.includes("outsider-overdue"))).toBe(false);
    const monthly = await sla.loadSlaMonthly(await sla.slaContext(viewerOf(p.admin), { ...RAW, scope: "ORGANISATION" }));
    const tickets12 = monthly.series.tickets!;
    expect(tickets12[0]!.within).toBeNull(); // twelve months back is before tickets existed (Nov 2026)
    expect(tickets12[tickets12.length - 1]!.within).not.toBeNull();
  });
});

describe("Exports, called directly (governance §4.1), and the old export route (TD-075)", () => {
  const call = async (url: string) => {
    const response = await sharedExport.GET(new NextRequest(`http://localhost${url}`), { params: Promise.resolve({ module: url.split("/")[3]! }) });
    return { status: response.status, text: await response.text() };
  };
  const as = async (who: Actor & { name: string }) => {
    state.user = { id: who.id, roles: who.roles, modules: ALL_MODULES, name: who.name };
  };

  it("People: the scope is re-resolved on the server; the file has the page's rows", async () => {
    await as(p.leaf);
    const forged = await call("/api/analytics/people/export?kind=employees&scope=ORGANISATION&q=P15");
    expect(forged.status).toBe(200);
    expect(forged.text).not.toContain("P15 Outsider");
    expect(forged.text).not.toContain("Scope: Whole organisation");
    await as(p.admin);
    const org = await call("/api/analytics/people/export?kind=employees&scope=ORGANISATION&q=P15");
    expect(org.text).toContain("P15 Outsider");
    expect(org.text).toContain("P15 Quiet (inactive)");
    const grouped = await call("/api/analytics/people/export?kind=register&scope=ORGANISATION&group=manager");
    expect(grouped.text).toContain("Employee register, grouped by reporting manager");
    const departments = await call("/api/analytics/people/export?kind=departments&scope=ORGANISATION&format=xlsx");
    expect(departments.status).toBe(200);
    const [[audit]] = await db().query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'ANALYTICS_EXPORTED' AND entity_id = 'analytics:people:departments' AND actor_user_id = ?", [p.admin.id]);
    expect(Number(audit!.n)).toBeGreaterThan(0);
  });

  it("SLA: the breach register file follows the viewer's scope; the compliance file lists Information as not available", async () => {
    await as(p.top);
    const team = await call("/api/analytics/sla/export?kind=breaches&scope=TEAM&view=all&q=V1105");
    expect(team.status).toBe(200);
    expect(team.text).toContain("V1105 leaf-overdue");
    expect(team.text).not.toContain("V1105 outsider-overdue");
    expect(team.text).toContain("/users/tasks/");
    const compliance = await call("/api/analytics/sla/export?kind=compliance&scope=TEAM");
    expect(compliance.text).toContain("Not available: information has no acknowledgement deadline");
    expect(compliance.text).toContain("Working hours");
  });

  it("the old employees / departments CSV links redirect to People; departments stays a 404 outside My department(s) / Whole organisation", async () => {
    await as(p.admin);
    const moved = await oldExport.GET(new NextRequest("http://localhost/api/analytics/export?kind=employees&scope=ORGANISATION&period=90d&sort=pending"));
    expect(moved.status).toBe(308);
    expect(moved.headers.get("location")).toBe("/api/analytics/people/export?scope=ORGANISATION&period=90d&sort=pending&kind=employees&format=csv");
    await as(p.leaf);
    const refused = await oldExport.GET(new NextRequest("http://localhost/api/analytics/export?kind=departments&scope=ORGANISATION"));
    expect(refused.status).toBe(404);
    // v1.109.0 (D-632, TD-075 closed): the monthly CSV moved to Trends & Forecasts (308).
    const monthly = await oldExport.GET(new NextRequest("http://localhost/api/analytics/export?kind=monthly"));
    expect(monthly.status).toBe(308);
    expect(monthly.headers.get("location")).toBe("/api/analytics/trends/export?kind=monthly&months=24&format=csv");
  });
});
