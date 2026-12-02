import { beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { createModuleType, publishTypeDraft, saveTypeDraft } from "@/server/modules/config";
import { saveTicketFormSetup } from "@/lib/db/repositories/tickets.repository";
import { assignTicket, raiseTicket, workOnTicket } from "@/server/tickets/service";
import type { TaskActor } from "@/server/modules/tasks";
import { createDepartment, createUser, setDepartment } from "./helpers";

// v1.101.0 (D-532..D-542, Analytics foundation, Stage 2): Ticket Analytics moved
// onto the shared foundation with IDENTICAL numbers. The golden file
// tests/integration/fixtures/v1101-ticket-parity.json was recorded by running
// this file (UPDATE_PARITY_GOLDEN=1) against the untouched v1.99.0 code
// (origin/main 1693c135) before any v1.101.0 change. Every run since compares
// the board's output, tab by tab and register by register, for five viewers
// and eleven addresses, against it. Timestamps are fixed (a fixed "now"), and
// ids, ticket numbers and department / form names are replaced by tokens, so
// the comparison is exact and independent of what other test files created.
//
// v1.103.0 (D-564, D-565, D-567; intended changes only): the golden was re-recorded once
// (UPDATE_PARITY_GOLDEN=1) and every difference from the v1.99.0 recording was checked by
// a JSON diff: (1) Overview gains closedByDate / closedByDateBefore (TD-057, the closing-date
// companion count; nothing else in the Overview moved); (2) T5 (a past Required date, no
// Target date) is now Overdue now in the Overview, Live Operations, the Assignees (now) rows
// and the overdue register (TD-058: the Target date, else the Required date). No other
// number, row, page or choice changed.
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

const GOLDEN = path.join(__dirname, "fixtures", "v1101-ticket-parity.json");
const NOW = new Date("2026-11-20T06:30:00.000Z"); // 12:00 India time, 20 Nov 2026
const at = (iso: string) => new Date(iso);
const q = async <T,>(sql: string, params: unknown[] = []) => (await getDbPool().query<(RowDataPacket & T)[]>(sql, params))[0];
const actor = (id: number, name: string, roles: string[] = ["USER"]): TaskActor => ({ id, name, roles });
let key = 0;

const p = {} as Record<"admin" | "hod" | "manager" | "lead" | "member" | "outsider" | "coordinator" | "assignee" | "stranger", TaskActor>;
const tickets: number[] = [];
const tokens = new Map<string, string>(); // "user:12" → "U_manager", "ticket:5" → "T3", "dept:4" → "D_A", "form:9" → "F1", "cat:2" → "C_software"
const text = new Map<string, string>(); // ticket numbers, department and form names → tokens

async function makeForm(name: string, categoryCode: string, coordinatorId: number): Promise<{ typeId: number; categoryId: number }> {
  const created = await createModuleType("TICKET", { code: `P1101_${Date.now().toString(36).toUpperCase()}_${(key += 1)}`, name }, p.admin);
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
  const result = await raiseTicket({ typeId, title, description: "Ticket parity v1.101.0.", priority, requiredOn: new Date(Date.now() + 330 * 60_000 + 2 * 86_400_000).toISOString().slice(0, 10), fields: {}, files: [], submissionKey: `p1101-${Date.now().toString(36)}-${(key += 1)}` }, by);
  if (!result.ok) throw new Error(result.message);
  tickets.push(result.value.id);
  return result.value.id;
}
async function assign(ticketId: number, by: TaskActor) {
  const assigned = await assignTicket({ ticketId, assigneeId: p.assignee.id, targetDate: new Date(Date.now() + 330 * 60_000 + 3 * 86_400_000).toISOString().slice(0, 10), remarks: "Please", rowVersion: null }, by);
  if (!assigned.ok) throw new Error(assigned.message);
}
async function resolve(ticketId: number) {
  const done = await workOnTicket({ ticketId, step: "RESOLVE", remarks: "Done and checked", rowVersion: null }, p.assignee);
  if (!done.ok) throw new Error(done.message);
}
// Fixed timestamps (the service stamps "now"; the parity needs fixed ones).
const set = (id: number, fixed: Record<string, unknown>, columns = { required_on: "2026-11-30", ...fixed }) => q(`UPDATE tickets SET ${Object.keys(columns).map((c) => `${c} = ?`).join(", ")} WHERE id = ?`, [...Object.values(columns), id]);

let forms = { f1: 0, f2: 0 };
let deptA = 0;
let deptB = 0;

beforeAll(async () => {
  p.admin = actor(await createUser({ name: "P1101 Admin", roles: ["USER", "IT_ADMIN"] }), "P1101 Admin", ["USER", "IT_ADMIN"]);
  p.hod = actor(await createUser({ name: "P1101 HOD" }), "P1101 HOD");
  deptA = await createDepartment(p.hod.id);
  deptB = await createDepartment(null);
  p.manager = actor(await createUser({ name: "P1101 Manager" }), "P1101 Manager");
  p.lead = actor(await createUser({ name: "P1101 Lead", managerId: p.manager.id }), "P1101 Lead");
  p.member = actor(await createUser({ name: "P1101 Member", managerId: p.lead.id, departmentId: deptA }), "P1101 Member");
  p.outsider = actor(await createUser({ name: "P1101 Outsider", departmentId: deptB }), "P1101 Outsider");
  p.coordinator = actor(await createUser({ name: "P1101 Coordinator" }), "P1101 Coordinator");
  p.assignee = actor(await createUser({ name: "P1101 Assignee" }), "P1101 Assignee");
  p.stranger = actor(await createUser({ name: "P1101 Stranger" }), "P1101 Stranger");
  await setDepartment(p.hod.id, deptA);
  const f1 = await makeForm("P1101 Access request", "IT_SOFTWARE", p.coordinator.id);
  const f2 = await makeForm("P1101 Laptop issue", "IT_HARDWARE", p.admin.id);
  forms = { f1: f1.typeId, f2: f2.typeId };

  // T1 member F1 HIGH: completed by IT before the Target date (awaiting confirmation), rated 4.
  const t1 = await raise(forms.f1, "P1101 VPN access", p.member, "HIGH");
  await assign(t1, p.coordinator);
  await resolve(t1);
  await set(t1, { submitted_at: at("2026-11-03T04:00:00Z"), first_response_at: at("2026-11-03T06:00:00Z"), resolved_at: at("2026-11-04T10:00:00Z"), due_at: at("2026-11-06T12:30:00Z") });
  await q("INSERT INTO ticket_feedback (ticket_id, cycle, rating, given_by) VALUES (?, 0, 4, ?)", [t1, p.member.id]);
  // T2 member F2: assigned, Target date passed, not done → overdue now.
  const t2 = await raise(forms.f2, "P1101 Laptop will not boot", p.member);
  await assign(t2, p.admin);
  await set(t2, { submitted_at: at("2026-11-10T05:00:00Z"), first_response_at: at("2026-11-10T09:00:00Z"), due_at: at("2026-11-15T12:30:00Z") });
  // T3 outsider F2 URGENT: completed after the Target date → Delay.
  const t3 = await raise(forms.f2, "P1101 100%_broken screen", p.outsider, "URGENT");
  await assign(t3, p.admin);
  await resolve(t3);
  await set(t3, { submitted_at: at("2026-11-12T03:00:00Z"), first_response_at: at("2026-11-12T04:00:00Z"), due_at: at("2026-11-13T12:30:00Z"), resolved_at: at("2026-11-14T08:00:00Z") });
  // T4 outsider F1: no assignee, Required date ahead → Not due.
  const t4 = await raise(forms.f1, "P1101 Shared drive", p.outsider);
  await set(t4, { submitted_at: at("2026-11-18T07:00:00Z"), required_on: "2026-11-25" });
  // T5 stranger F2: Required date passed, no Target date → Overdue in the status table only.
  const t5 = await raise(forms.f2, "P1101 Printer jam", p.stranger);
  await set(t5, { submitted_at: at("2026-11-16T07:00:00Z"), required_on: "2026-11-17" });
  // T6 outsider F2: completed, then auto closed.
  const t6 = await raise(forms.f2, "P1101 Mouse replacement", p.outsider);
  await assign(t6, p.admin);
  await resolve(t6);
  await set(t6, { status: "CLOSED", close_kind: "AUTO", submitted_at: at("2026-11-05T06:00:00Z"), first_response_at: at("2026-11-05T07:00:00Z"), resolved_at: at("2026-11-06T06:00:00Z"), closed_at: at("2026-11-09T06:00:00Z"), due_at: at("2026-11-08T12:30:00Z") });
  // T7 lead F1: the previous month (completed by IT in October), confirmed closed.
  const t7 = await raise(forms.f1, "P1101 October access", p.lead);
  await assign(t7, p.coordinator);
  await resolve(t7);
  await set(t7, { status: "CLOSED", close_kind: "CONFIRMED", submitted_at: at("2026-10-20T06:00:00Z"), first_response_at: at("2026-10-20T08:00:00Z"), resolved_at: at("2026-10-22T06:00:00Z"), closed_at: at("2026-10-23T06:00:00Z"), due_at: at("2026-10-25T12:30:00Z") });
  // T8 outsider F2: June (the twelve-month trend).
  const t8 = await raise(forms.f2, "P1101 June keyboard", p.outsider);
  await assign(t8, p.admin);
  await resolve(t8);
  await set(t8, { submitted_at: at("2026-06-15T06:00:00Z"), first_response_at: at("2026-06-15T07:00:00Z"), resolved_at: at("2026-06-20T06:00:00Z"), due_at: at("2026-06-22T12:30:00Z") });
  // T9 member F1: reopened once, open again.
  const t9 = await raise(forms.f1, "P1101 Reopened VPN", p.member);
  await assign(t9, p.coordinator);
  await set(t9, { status: "REOPENED", reopen_count: 1, submitted_at: at("2026-11-08T06:00:00Z"), first_response_at: at("2026-11-08T07:00:00Z"), due_at: at("2026-11-21T12:30:00Z") });

  for (const [name, who] of Object.entries(p)) tokens.set(`user:${who.id}`, `U_${name}`);
  tokens.set(`dept:${deptA}`, "D_A");
  tokens.set(`dept:${deptB}`, "D_B");
  tokens.set(`form:${forms.f1}`, "F1");
  tokens.set(`form:${forms.f2}`, "F2");
  tokens.set(`cat:${f1.categoryId}`, "C_software");
  tokens.set(`cat:${f2.categoryId}`, "C_hardware");
  for (const [index, id] of tickets.entries()) {
    tokens.set(`ticket:${id}`, `T${index + 1}`);
    text.set((await q<{ ticket_no: string }>("SELECT ticket_no FROM tickets WHERE id = ?", [id]))[0]!.ticket_no, `T${index + 1}_NO`);
  }
  for (const id of [deptA, deptB]) text.set((await q<{ name: string }>("SELECT name FROM departments WHERE id = ?", [id]))[0]!.name, tokens.get(`dept:${id}`)!);
});

// --- Normalising: ids → tokens by what the key means; names → tokens; dates → ISO ---
const ID_KIND: Record<string, string> = { id: "ticket", viewerId: "user", requesterId: "user", assigneeId: "user", peopleIds: "user", departmentId: "dept", typeId: "form", categoryId: "cat", categoryIds: "cat", departmentIds: "dept" };
const OURS = (kind: string, id: unknown) => tokens.has(`${kind}:${id}`);
function norm(value: unknown, keyName = "", kindHint?: string): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => norm(item, keyName, kindHint));
  if (value && typeof value === "object") {
    // A group identity's id follows its key (d… department, c… category, t… form, r… / a… person);
    // an assignee row's id is a person.
    const groupKey = (value as { key?: unknown }).key;
    const groupKind = typeof groupKey === "string" ? { d: "dept", c: "cat", t: "form", r: "user", a: "user" }[groupKey[0] as "d"] : undefined;
    const childHint = keyName === "assignees" ? "user" : groupKind && /^[dctra](\d+|-)$/.test(groupKey as string) ? groupKind : kindHint;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = norm(v, k, k === "id" ? childHint : kindHint);
    return out;
  }
  if (typeof value === "number") {
    if (value === 0) return 0; // "none" / "not assigned" / "no department"
    const kind = keyName === "id" && kindHint ? kindHint : (ID_KIND[keyName] ?? kindHint);
    if (kind) return tokens.get(`${kind}:${value}`) ?? `${kind}:?`;
    return value;
  }
  if (typeof value === "string") {
    if (text.has(value)) return text.get(value);
    const group = /^([dctra])(\d+)$/.exec(value);
    if (group && (keyName === "key")) {
      const kind = { d: "dept", c: "cat", t: "form", r: "user", a: "user" }[group[1]!]!;
      return `${group[1]}${tokens.get(`${kind}:${group[2]}`) ?? "?"}`;
    }
    return value;
  }
  return value;
}

type Raw = Record<string, string | undefined>;
// The board's whole output for one viewer and one address (every tab, every register view).
type Api = {
  context: (viewer: { id: number; roles: readonly string[] }, raw: Raw, now: Date) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  overview: (context: any) => Promise<unknown>; // eslint-disable-line @typescript-eslint/no-explicit-any
  status: (context: any) => Promise<unknown>; // eslint-disable-line @typescript-eslint/no-explicit-any
  performance: (context: any) => Promise<unknown>; // eslint-disable-line @typescript-eslint/no-explicit-any
  live: (context: any) => Promise<unknown>; // eslint-disable-line @typescript-eslint/no-explicit-any
  register: (context: any, view: string, size?: number) => Promise<unknown>; // eslint-disable-line @typescript-eslint/no-explicit-any
  choices: (context: any) => Promise<{ categories: { id: number }[]; forms: { id: number }[]; departments: { id: number }[]; assignees: { id: number }[] }>; // eslint-disable-line @typescript-eslint/no-explicit-any
};
async function snapshot(api: Api, who: TaskActor, raw: Raw) {
  const context = await api.context({ id: who.id, roles: who.roles }, raw, NOW);
  const choices = await api.choices(context);
  const keepOurs = <T extends { id: number }>(rows: T[], kind: string) => rows.filter((row) => OURS(kind, row.id)).map((row) => norm(row, "", kind) as object);
  const registers: Record<string, unknown> = {};
  for (const view of ["raised", "completed", "reopened", "open", "overdue", "awaiting", "all"]) registers[view] = await api.register(context, view);
  return norm({
    scope: context.scope.kind,
    period: context.period,
    previous: context.previous,
    compare: context.compare,
    query: context.query,
    filter: context.filter,
    overview: await api.overview(context),
    status: await api.status(context),
    performance: await api.performance(context),
    live: await api.live(context),
    registers,
    choices: { categories: keepOurs(choices.categories, "cat"), forms: keepOurs(choices.forms, "form"), departments: keepOurs(choices.departments, "dept"), assignees: keepOurs(choices.assignees, "user") },
  });
}

// Five viewers, eleven addresses (scopes, periods, filters, groupings, register search / sort / pages).
const CASES = (): [string, TaskActor, Raw][] => [
  ["member, Me, default (this month)", p.member, {}],
  ["member, Me, last month, compare last year", p.member, { period: "last_month", compare: "LAST_YEAR" }],
  ["lead, Team (all levels), group by priority", p.lead, { scope: "TEAM", group: "priority", tab: "status" }],
  ["manager, Team (two levels), performance by assignee", p.manager, { scope: "TEAM", group: "assignee", tab: "performance" }],
  ["hod, Department, register sorted by ageing (25 a page)", p.hod, { scope: "DEPARTMENT", tab: "register", sort: "ageing", dir: "desc", size: "25" }],
  ["coordinator, Me (+ coordinated F1), register search", p.coordinator, { tab: "register", q: "P1101", sort: "number" }],
  ["admin, Organisation, form F2, custom June–November, group by form", p.admin, { scope: "ORGANISATION", form: "{F2}", period: "custom", from: "2026-06-01", to: "2026-11-30", group: "form" }],
  ["admin, Organisation, category hardware, priority URGENT (form F2: other files' tickets left out)", p.admin, { scope: "ORGANISATION", cat: "{C_hardware}", prio: "URGENT", form: "{F2}" }],
  ["admin, Organisation, form F1, register timeliness / status / assignee", p.admin, { scope: "ORGANISATION", form: "{F1}", tab: "register", timely: "OVERDUE", tstatus: "REOPENED", assignee: "{U_assignee}" }],
  ["admin, Organisation, form F2, department none, page past the end", p.admin, { scope: "ORGANISATION", form: "{F2}", dept: "0", tab: "register", page: "9", period: "this_year" }],
  ["stranger, forged scope and filters (only narrows)", p.stranger, { scope: "ORGANISATION", dept: "{D_A}", form: "{F2}", size: "999", page: "-3", sort: "drop table" }],
];
// "{F2}" etc. are resolved to this run's ids.
const resolveRaw = (raw: Raw): Raw =>
  Object.fromEntries(
    Object.entries(raw).map(([k, v]) => {
      const token = v && /^\{(.+)\}$/.exec(v)?.[1];
      if (!token) return [k, v];
      const found = [...tokens.entries()].find(([, value]) => value === token);
      return [k, found ? found[0].split(":")[1] : v];
    }),
  );

async function oldApi(): Promise<Api> {
  const data = await import("@/server/tickets/analytics-data");
  return {
    context: (viewer, raw, now) => data.ticketBoardContext(viewer, raw, now),
    overview: (context) => data.loadOverview(context),
    status: (context) => data.loadStatus(context),
    performance: (context) => data.loadPerformance(context),
    live: (context) => data.loadLive(context),
    register: (context, view, size) => data.loadRegister(context, view as never, size),
    choices: (context) => data.loadChoices(context) as never,
  };
}

describe("Ticket Analytics parity: v1.101.0 numbers equal v1.99.0 (D-537)", () => {
  it("every tab, register and choice list matches the golden file recorded on v1.99.0", async () => {
    const results: Record<string, unknown> = {};
    const apis: [string, Api][] = [["compatibility API (server/tickets/analytics-data)", await oldApi()]];
    if (process.env.UPDATE_PARITY_GOLDEN !== "1") {
      const shared = await import("@/server/analytics/modules/tickets/data");
      apis.push(["shared foundation (server/analytics/modules/tickets)", shared.ticketParityApi as unknown as Api]);
    }
    for (const [label, api] of apis) {
      const out: Record<string, unknown> = {};
      for (const [name, who, raw] of CASES()) out[name] = await snapshot(api, who, resolveRaw(raw));
      results[label] = out;
    }
    if (process.env.UPDATE_PARITY_GOLDEN === "1") {
      fs.mkdirSync(path.dirname(GOLDEN), { recursive: true });
      fs.writeFileSync(GOLDEN, `${JSON.stringify(Object.values(results)[0], null, 1)}\n`);
      return;
    }
    const golden = JSON.parse(fs.readFileSync(GOLDEN, "utf8"));
    for (const [label, out] of Object.entries(results)) {
      const plain = JSON.parse(JSON.stringify(out)) as Record<string, Record<string, unknown>>;
      expect(Object.keys(plain).sort(), label).toEqual(Object.keys(golden).sort());
      // Case by case and part by part, so a difference names where it is.
      for (const [name, parts] of Object.entries(plain)) for (const [part, value] of Object.entries(parts)) expect(value, `${label} / ${name} / ${part}`).toEqual(golden[name][part]);
    }
    // The fixture is not trivial: every case sees tickets, and the cases differ.
    const first = golden["member, Me, default (this month)"];
    expect(first.overview.now.raised).toBeGreaterThan(0);
    expect(new Set(Object.values(golden).map((value) => JSON.stringify(value))).size).toBe(CASES().length);
  });
});
