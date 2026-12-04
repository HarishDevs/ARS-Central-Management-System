import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { NextRequest } from "next/server";
import { getDbPool } from "@/lib/db/client";
import { createWorkflow, publishVersion, submitRequest, type Actor } from "@/server/approvals/service";
import { availableScopes, resolveScope, type Scope } from "@/server/analytics/scope";
import { indiaToday, resolvePeriod } from "@/server/analytics/periods";
import { approvalSummary, infoSummary, taskBoard, taskSummary } from "@/lib/db/repositories/analytics-center.repository";
import { agingBuckets } from "@/server/analytics/center";
import { analyticsTickets } from "@/lib/db/repositories/ticket-analytics.repository";
import { analyticsMeetings } from "@/lib/db/repositories/meeting-analytics.repository";
import { createModuleType, publishTypeDraft, saveTypeDraft } from "@/server/modules/config";
import { saveTicketFormSetup } from "@/lib/db/repositories/tickets.repository";
import { raiseTicket } from "@/server/tickets/service";
import type { TaskActor } from "@/server/modules/tasks";
import type { ModuleCode } from "@/types/auth";
import { createDepartment, createUser } from "./helpers";

// v1.101.0 (D-538, owner 1 Dec 2026; governance D-432 §4.1): "My team" is the
// whole reporting line in EVERY Analytics module, enforced on the server. Real
// MySQL; every loader and the export route are called directly (no UI), with
// forged scopes. Also: tasks in the Super Admin bin are never counted (audit
// bug 2), and the shared export route is the v1.99.0 ticket export.
//
//   top ← mid ← leaf          (two levels below top)
//   outsider, loner           (no one reports to them)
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

const { meetingScopeFor } = await import("@/server/analytics/modules/meetings/scope");
const { ticketScopeFor } = await import("@/server/tickets/analytics-scope");
const sharedExport = await import("@/app/api/analytics/[module]/export/route");
// v1.109.0 (D-631, TD-094): the old Employee / Department board loaders were removed with
// CenterScreen; the same people and department figures come from People & Departments.
const peopleModule = await import("@/server/analytics/modules/people/data");
const peopleRows = async (who: TaskActor, scope: Scope) => peopleModule.loadPeopleRows(await peopleModule.peopleContext({ id: who.id, roles: who.roles }, { scope: scope.kind, period: "7d" }));
const ticketExport = await import("@/app/api/analytics/tickets/export/route");

const db = () => getDbPool();
const tag = Date.now().toString(36).toUpperCase();
let seq = 0;
const p = {} as Record<"admin" | "top" | "mid" | "leaf" | "outsider" | "loner", TaskActor>;
const actor = (id: number, name: string, roles: string[] = ["USER"]): TaskActor => ({ id, name, roles });
const period = () => resolvePeriod({ key: "7d" }, indiaToday(new Date()));
const adminActor = (): Actor => ({ id: p.admin.id, roles: ["USER", "IT_ADMIN"] });
const people = () => [p.top.id, p.mid.id, p.leaf.id, p.outsider.id, p.loner.id];
let formId = 0;

async function typeVersion(module: "TASK" | "INFO"): Promise<number> {
  const [type] = await db().query<ResultSetHeader>("INSERT INTO module_types (module, code, name, active, created_by) VALUES (?, ?, ?, TRUE, ?)", [module, `F11_${module}_${tag}`, `V1101 ${module}`, p.admin.id]);
  const [version] = await db().query<ResultSetHeader>("INSERT INTO module_type_versions (type_id, version_no, status, form_json, settings_json, created_by) VALUES (?, 1, 'PUBLISHED', JSON_ARRAY(), JSON_OBJECT(), ?)", [type.insertId, p.admin.id]);
  return version.insertId;
}

beforeAll(async () => {
  p.admin = actor(await createUser({ name: "F11 Admin", roles: ["USER", "IT_ADMIN"] }), "F11 Admin", ["USER", "IT_ADMIN"]);
  p.top = actor(await createUser({ name: "F11 Top" }), "F11 Top");
  p.mid = actor(await createUser({ name: "F11 Mid", managerId: p.top.id }), "F11 Mid");
  const department = await createDepartment(null);
  p.leaf = actor(await createUser({ name: "F11 Leaf", managerId: p.mid.id, departmentId: department }), "F11 Leaf");
  p.outsider = actor(await createUser({ name: "F11 Outsider" }), "F11 Outsider");
  p.loner = actor(await createUser({ name: "F11 Loner", departmentId: department }), "F11 Loner");

  // Approvals: one request raised by each person.
  const created = await createWorkflow(
    {
      code: `F11_${tag}`,
      name: "V1101 type",
      kind: "PREDEFINED",
      requestPrefix: "FX",
      form: [{ key: "amount", label: "Amount", type: "NUMBER", required: true }],
      definition: {
        nodes: [
          { id: "start", kind: "START", label: "Start" },
          { id: "ok", kind: "APPROVAL", label: "OK", approvers: [{ type: "USER", userId: p.admin.id }], completion: { type: "ALL" } },
          { id: "end", kind: "END", label: "End" },
        ],
        edges: [
          { id: "e1", from: "start", to: "ok" },
          { id: "e2", from: "ok", to: "end" },
        ],
      },
    },
    adminActor(),
  );
  if (!created.ok) throw new Error(created.message);
  await publishVersion(created.value.versionId, adminActor());
  for (const who of [p.top, p.mid, p.leaf, p.outsider, p.loner]) {
    const result = await submitRequest({ workflowId: created.value.workflowId, title: `F11 ${who.name}`, fields: { amount: "1" } }, { id: who.id, roles: who.roles as Actor["roles"] });
    if (!result.ok) throw new Error(result.message);
  }

  // Tasks: one each, plus a task of the leaf's in the Super Admin bin (never counted).
  const taskVersion = await typeVersion("TASK");
  const task = async (assignee: number, deleted = false) => {
    seq += 1;
    await db().query(
      `INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, due_at, form_data_json, created_at, deleted_at) VALUES (?, ?, 'F11 task', 'NORMAL', 'OPEN', ?, ?, ?, UTC_TIMESTAMP() - INTERVAL 1 HOUR, JSON_OBJECT(), UTC_TIMESTAMP() - INTERVAL 1 HOUR, ${deleted ? "UTC_TIMESTAMP()" : "NULL"})`,
      [`TSK-F11-${tag}-${seq}`.slice(0, 30), taskVersion, p.admin.id, assignee, p.admin.id],
    );
  };
  for (const id of people()) await task(id);
  await task(p.leaf.id, true);

  // Information: one record published by each.
  const infoVersion = await typeVersion("INFO");
  for (const id of people()) {
    seq += 1;
    await db().query("INSERT INTO info_items (info_no, type_version_id, title, body, status, form_data_json, created_by, published_at) VALUES (?, ?, 'F11 info', 'Body', 'PUBLISHED', JSON_OBJECT(), ?, UTC_TIMESTAMP() - INTERVAL 1 HOUR)", [`INF-F11-${tag}-${seq}`.slice(0, 30), infoVersion, id]);
  }

  // Meetings: one owned by each.
  for (const id of people()) {
    seq += 1;
    const start = new Date(Date.now() - 2 * 3_600_000);
    await db().query("INSERT INTO meetings (meeting_no, title, type_id, owner_id, coordinator_id, status, scheduled_start, scheduled_end, created_by) VALUES (?, ?, 1, ?, ?, 'SCHEDULED', ?, ?, ?)", [`MTG-F11-${tag}-${seq}`.slice(0, 30), `F11 meeting ${seq}`, id, id, start, new Date(start.getTime() + 3_600_000), id]);
  }

  // Tickets: one raised by each (a form coordinated by the admin, so nobody else coordinates it).
  const form = await createModuleType("TICKET", { code: `F11_TK_${tag}`, name: "F11 Laptop" }, p.admin);
  if (!form.ok) throw new Error(form.message);
  const saved = await saveTypeDraft("TICKET", form.value.id, { name: "F11 Laptop", form: [], settings: { access: { mode: "EVERYONE", departmentIds: [], userIds: [] }, defaultPriority: "NORMAL", requesterPriority: true } }, p.admin);
  if (!saved.ok) throw new Error(saved.message);
  const published = await publishTypeDraft("TICKET", form.value.id, p.admin);
  if (!published.ok) throw new Error(published.message);
  formId = form.value.id;
  const [category] = (await db().query<(RowDataPacket & { id: number })[]>("SELECT id FROM ticket_categories WHERE code = 'IT_HARDWARE'"))[0];
  const connection = await db().getConnection();
  try {
    await saveTicketFormSetup(formId, category!.id, [p.admin.id], p.admin.id, connection);
  } finally {
    connection.release();
  }
  for (const who of [p.top, p.mid, p.leaf, p.outsider, p.loner]) {
    const raised = await raiseTicket({ typeId: formId, title: `F11 ${who.name}`, description: "F11", priority: "NORMAL", requiredOn: new Date(Date.now() + 330 * 60_000 + 2 * 86_400_000).toISOString().slice(0, 10), fields: {}, files: [], submissionKey: `f11-${tag}-${(seq += 1)}` }, who);
    if (!raised.ok) throw new Error(raised.message);
  }
});

const viewer = (who: TaskActor) => ({ id: who.id, roles: who.roles });
const team = async (who: TaskActor): Promise<Scope> => (await availableScopes(viewer(who))).find((scope) => scope.kind === "TEAM")!;
const ours = (ids: number[]) => ids.filter((id) => people().includes(id)).sort((a, b) => a - b);
const sorted = (...ids: number[]) => [...ids].sort((a, b) => a - b);

// Every module's figures for a scope, restricted to this file's people and records.
async function figures(who: TaskActor, scope: Scope) {
  const v = viewer(who);
  const [approvals, tasks, info, employees, ticketScope, meetingScope] = await Promise.all([
    approvalSummary(scope, v, period()),
    taskSummary(scope, v, period()),
    infoSummary(scope, v, period()),
    peopleRows(who, scope),
    ticketScopeFor(scope, v),
    meetingScopeFor(scope, v, false),
  ]);
  const from = new Date(Date.now() - 86_400_000);
  const to = new Date(Date.now() + 86_400_000);
  const tickets = (await analyticsTickets(ticketScope, from, to, undefined, { typeId: formId })).map((row) => row.requesterId);
  const meetings = (await analyticsMeetings(meetingScope, from, to)).filter((row) => row.title.startsWith("F11 meeting")).length;
  return { approvals: approvals.created, tasks: tasks.open, info: info.published, employees: employees.filter((row) => row.name.startsWith("F11")).map((row) => row.name).sort(), tickets: ours(tickets), meetings };
}

describe("My team = the whole reporting line, in every module (D-538)", () => {
  it("is offered to everyone; the team is the viewer and everyone below, all levels", async () => {
    expect(await team(p.top)).toMatchObject({ kind: "TEAM", hasReports: true });
    expect(sorted(...(await team(p.top)).teamIds!)).toEqual(sorted(p.top.id, p.mid.id, p.leaf.id));
    expect(sorted(...(await team(p.mid)).teamIds!)).toEqual(sorted(p.mid.id, p.leaf.id));
    expect(await team(p.leaf)).toMatchObject({ teamIds: [p.leaf.id], hasReports: false });
  });

  it("a manager with a two-level tree sees all levels in approvals, tasks, information, people, tickets and meetings", async () => {
    expect(await figures(p.top, await team(p.top))).toEqual({ approvals: 3, tasks: 3, info: 3, employees: ["F11 Leaf", "F11 Mid", "F11 Top"], tickets: sorted(p.top.id, p.mid.id, p.leaf.id), meetings: 3 });
  });

  it("a mid-level manager sees only their own subtree", async () => {
    expect(await figures(p.mid, await team(p.mid))).toEqual({ approvals: 2, tasks: 2, info: 2, employees: ["F11 Leaf", "F11 Mid"], tickets: sorted(p.mid.id, p.leaf.id), meetings: 2 });
  });

  it("a person with nobody below them: My team is their own data only (never empty)", async () => {
    expect(await figures(p.leaf, await team(p.leaf))).toEqual({ approvals: 1, tasks: 1, info: 1, employees: ["F11 Leaf"], tickets: [p.leaf.id], meetings: 1 });
  });

  it("someone outside the tree gets nothing extra by editing the address (scope is resolved on the server)", async () => {
    for (const forged of ["TEAM", "ORGANISATION", "DEPARTMENT", "teamIds", ""]) {
      const { scope } = await resolveScope(forged, viewer(p.outsider));
      expect(["MINE", "TEAM"]).toContain(scope.kind);
      expect(await figures(p.outsider, scope)).toMatchObject({ approvals: 1, info: 1, tickets: [p.outsider.id], meetings: 1 });
    }
    // The export route, called directly with a forged scope: only the outsider's own ticket.
    state.user = { id: p.outsider.id, roles: p.outsider.roles, modules: ["APPROVAL", "TASK", "INFORMATION", "MEETING", "TICKET"], name: "F11 Outsider" };
    for (const scope of ["TEAM", "ORGANISATION"]) {
      const response = await sharedExport.GET(new NextRequest(`http://localhost/api/analytics/tickets/export?kind=register&format=csv&scope=${scope}&period=7d&view=all&form=${formId}`), { params: Promise.resolve({ module: "tickets" }) });
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).toContain("F11 F11 Outsider");
      for (const other of ["F11 F11 Top", "F11 F11 Mid", "F11 F11 Leaf", "F11 F11 Loner"]) expect(text).not.toContain(other);
    }
  });
});

describe("tasks in the Super Admin bin are never counted (audit bug 2, D-540)", () => {
  it("summary, board, people and department figures leave the deleted task out", async () => {
    const leafTeam = await team(p.leaf);
    expect((await taskSummary(leafTeam, viewer(p.leaf), period())).created).toBe(1);
    const board = await taskBoard(leafTeam, viewer(p.leaf), period(), agingBuckets(null));
    expect(board.createdInPeriod).toBe(1);
    const leafRow = (await peopleRows(p.leaf, leafTeam)).find((row) => row.name === "F11 Leaf")!;
    expect(leafRow.figures.tasksAssigned).toBe(1);
    expect(leafRow.figures.tasksOpen).toBe(1);
    const context = await peopleModule.peopleContext(viewer(p.admin), { scope: "ORGANISATION", period: "7d" });
    const rows = await peopleModule.loadDepartments(context);
    const theirs = rows!.find((row) => row.people === 2 && row.figures.tasksAssigned === 2);
    expect(theirs).toBeDefined(); // leaf + loner: 2 live tasks, the deleted one not counted
  });
});

describe("the shared export route (D-541)", () => {
  it("serves the ticket export exactly as the v1.99.0 address does", async () => {
    state.user = { id: p.admin.id, roles: p.admin.roles, modules: ["APPROVAL", "TASK", "INFORMATION", "MEETING", "TICKET"], name: "F11 Admin" };
    const query = `kind=status&format=csv&scope=ORGANISATION&period=7d&form=${formId}&group=priority`;
    const viaShared = await (await sharedExport.GET(new NextRequest(`http://localhost/api/analytics/tickets/export?${query}`), { params: Promise.resolve({ module: "tickets" }) })).text();
    const viaOld = await (await ticketExport.GET(new NextRequest(`http://localhost/api/analytics/tickets/export?${query}`))).text();
    const body = (text: string) => text.split("\n").filter((line) => !line.startsWith("Generated:") && !line.startsWith('"Generated:'));
    expect(body(viaShared)).toEqual(body(viaOld));
    expect(viaShared).toContain("Status by priority");
  });

  it("answers 404 for a module that doesn't export, an unknown kind, or nobody signed in", async () => {
    state.user = { id: p.admin.id, roles: p.admin.roles, modules: ["APPROVAL", "TASK", "INFORMATION", "MEETING", "TICKET"], name: "F11 Admin" };
    const call = (module: string, kind = "register") => sharedExport.GET(new NextRequest(`http://localhost/api/analytics/${module}/export?kind=${kind}`), { params: Promise.resolve({ module }) });
    expect((await call("executive")).status).toBe(404);
    expect((await call("nope")).status).toBe(404);
    expect((await call("tickets", "everything")).status).toBe(404);
    state.user = null;
    expect((await call("tickets")).status).toBe(404);
  });

  it("needs the Ticketing module for the ticket export", async () => {
    state.user = { id: p.outsider.id, roles: ["USER"], modules: ["APPROVAL"], name: "F11 Outsider" };
    const response = await sharedExport.GET(new NextRequest("http://localhost/api/analytics/tickets/export?kind=register"), { params: Promise.resolve({ module: "tickets" }) });
    expect(response.status).toBe(404);
  });
});
