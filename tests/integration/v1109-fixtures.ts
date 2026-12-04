import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { createWorkflow, publishVersion, submitRequest, decideTask, type Actor } from "@/server/approvals/service";
import { generalTypeVersion } from "@/lib/db/repositories/work.repository";
import { parseCsv } from "@/server/import/csv";
import type { ModuleCode, RoleCode } from "@/types/auth";
import { createDepartment, createUser, pendingTaskKey } from "./helpers";

// v1.109.0 (Final QA and hardening; governance D-432 §4.1): the people and
// records the v1.109 permission matrix and the data-vs-SQL checks share.
// Every record carries its owner's token `<TAG>:<persona>` in its title, every
// person's name is that token, and each department's name is `<TAG>#dept<x>`,
// so a downloaded file can be read back as "whose records / which departments
// does it show". Each record involves ONE persona only (raiser = assignee =
// owner = coordinator = sender), plus two neutral people whose names carry
// `<TAG>~` (the approver of every request and a bystander recipient), so a
// record seen through any role column still belongs to exactly one persona.
//
//   department D (HOD hod): hod, mgr, leaf, staff, noexport, nomodule
//   department E (no HOD):  mid, outsider
//   reporting line:         mgr ← mid ← leaf   (leaf is two levels below mgr; mid sits in E)
//   no department:          itadmin (IT_ADMIN), superadmin (SUPER_ADMIN only), the neutral approver and bystander
//   staff / noexport / nomodule: nobody reports to them
//   noexport: no "Can export" (the downloads setting is By role while the matrix runs)
//   nomodule: no Meetings and no Ticketing module
//   leaf also owns a confidential (Management) meeting, `SECRET`, and every persona has a binned task, `BIN`.
export const PERSONA_KEYS = ["hod", "mgr", "mid", "leaf", "staff", "outsider", "itadmin", "superadmin", "noexport", "nomodule"] as const;
export type PersonaKey = (typeof PERSONA_KEYS)[number];
export type Persona = Actor & { key: PersonaKey; name: string; modules: ModuleCode[]; departmentId: number | null };

export const ALL_MODULES: ModuleCode[] = ["APPROVAL", "TASK", "PROJECT", "INFORMATION", "MEETING", "TICKET"];
const HOUR = 3_600_000;
const at = (hours: number | null | undefined) => (hours === null || hours === undefined ? null : new Date(Date.now() + hours * HOUR));
const db = () => getDbPool();

export interface Seeded {
  tag: string;
  p: Record<PersonaKey, Persona>;
  approver: Actor & { name: string };
  bystander: number;
  dept: { d: number; e: number };
  workflowId: number;
  taskVersion: number;
  infoVersion: number;
  ticketCategory: number;
  ids: Record<string, number>;
}

export async function seedV1109(tag: string): Promise<Seeded> {
  const ids: Record<string, number> = {};
  let seq = 0;
  const p = {} as Record<PersonaKey, Persona>;
  const make = async (key: PersonaKey, roles: RoleCode[], extra: { managerId?: number | null; departmentId?: number | null; modules?: ModuleCode[] } = {}) => {
    const name = `${tag}:${key}`;
    const id = await createUser({ name, roles, managerId: extra.managerId ?? null, departmentId: extra.departmentId ?? null });
    const modules = extra.modules ?? ALL_MODULES;
    if (extra.modules) await db().query("UPDATE users SET module_access = ? WHERE id = ?", [modules.join(","), id]);
    p[key] = { id, name, roles, key, modules, departmentId: extra.departmentId ?? null };
  };
  const EX: RoleCode[] = ["USER", "EXPORTER"];
  await make("hod", EX);
  const d = await createDepartment(p.hod.id);
  const e = await createDepartment(null);
  await db().query("UPDATE departments SET name = ? WHERE id = ?", [`${tag}#deptd`, d]);
  await db().query("UPDATE departments SET name = ? WHERE id = ?", [`${tag}#depte`, e]);
  await db().query("UPDATE users SET department_id = ? WHERE id = ?", [d, p.hod.id]);
  p.hod.departmentId = d;
  await make("mgr", EX, { departmentId: d });
  await make("mid", EX, { managerId: p.mgr.id, departmentId: e });
  await make("leaf", EX, { managerId: p.mid.id, departmentId: d });
  await make("staff", EX, { departmentId: d });
  await make("outsider", EX, { departmentId: e });
  await make("itadmin", ["USER", "IT_ADMIN"]);
  await make("superadmin", ["SUPER_ADMIN"]);
  await make("noexport", ["USER"], { departmentId: d });
  await make("nomodule", EX, { departmentId: d, modules: ["APPROVAL", "TASK", "PROJECT", "INFORMATION"] });
  const approverId = await createUser({ name: `${tag}~approver` });
  const approver = { id: approverId, name: `${tag}~approver`, roles: ["USER"] as Actor["roles"] };
  const bystander = await createUser({ name: `${tag}~bystander` });

  const taskVersion = (await generalTypeVersion())!.versionId;
  const [[category]] = await db().query<RowDataPacket[]>("SELECT id FROM ticket_categories WHERE code = 'IT_HARDWARE'");
  const ticketCategory = Number(category!.id);
  const [infoType] = await db().query<ResultSetHeader>("INSERT INTO module_types (module, code, name, active, created_by) VALUES ('INFO', ?, ?, TRUE, ?)", [`I9_${tag}`.slice(0, 40), `${tag} circular`, p.itadmin.id]);
  const [infoVersionRow] = await db().query<ResultSetHeader>("INSERT INTO module_type_versions (type_id, version_no, status, form_json, settings_json, created_by) VALUES (?, 1, 'PUBLISHED', JSON_ARRAY(), JSON_OBJECT(), ?)", [infoType.insertId, p.itadmin.id]);
  const infoVersion = infoVersionRow.insertId;

  const no = (prefix: string) => {
    seq += 1;
    return `${prefix}-${tag}-${seq}`.slice(0, 30);
  };
  const task = async (name: string, owner: Persona, f: { status?: string; due?: number | null; created?: number; completed?: number | null; deleted?: boolean } = {}) => {
    const [result] = await db().query<ResultSetHeader>(
      `INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, due_at, form_data_json, created_at, completed_at, deleted_at)
       VALUES (?, ?, ?, 'HIGH', ?, ?, ?, ?, ?, JSON_OBJECT(), ?, ?, ?)`,
      [no("T9"), taskVersion, `${tag}:${owner.key} ${name}`, f.status ?? "OPEN", owner.id, owner.id, owner.id, at(f.due), at(f.created ?? -2), at(f.completed), f.deleted ? new Date() : null],
    );
    ids[`${owner.key}:${name}`] = result.insertId;
    return result.insertId;
  };
  const ticket = async (name: string, owner: Persona, f: { status?: string; due?: number; submitted?: number; resolved?: number | null }) => {
    const [result] = await db().query<ResultSetHeader>(
      "INSERT INTO tickets (ticket_no, category_id, type_version_id, title, form_data_json, requester_id, priority, status, assignee_id, due_at, submitted_at, resolved_at, closed_at, submission_key) VALUES (?, ?, ?, ?, '{}', ?, 'HIGH', ?, ?, ?, ?, ?, ?, ?)",
      [no("K9"), ticketCategory, taskVersion, `${tag}:${owner.key} ${name}`, owner.id, f.status ?? "IN_PROGRESS", owner.id, at(f.due), at(f.submitted ?? -30), at(f.resolved), f.status === "CLOSED" ? at(f.resolved) : null, `k9${tag}${seq}`],
    );
    ids[`${owner.key}:${name}`] = result.insertId;
  };
  const meeting = async (name: string, owner: Persona, f: { confidential?: boolean } = {}) => {
    const start = at(-50)!;
    const [result] = await db().query<ResultSetHeader>(
      "INSERT INTO meetings (meeting_no, title, type_id, department_id, owner_id, coordinator_id, confidentiality, status, scheduled_start, scheduled_end, actual_start, actual_end, mom_due_at, created_by) VALUES (?, ?, 1, ?, ?, ?, ?, 'AWAITING_MOM', ?, ?, ?, ?, ?, ?)",
      [no("M9"), `${tag}:${owner.key} ${name}`, owner.departmentId, owner.id, owner.id, f.confidential ? "MANAGEMENT" : "GENERAL", start, new Date(start.getTime() + HOUR), start, new Date(start.getTime() + HOUR), at(-2), owner.id],
    );
    const meetingId = result.insertId;
    ids[`${owner.key}:${name}`] = meetingId;
    await db().query("INSERT INTO meeting_participants (meeting_id, user_id, attendance) VALUES (?, ?, 'PRESENT')", [meetingId, owner.id]);
    return meetingId;
  };
  const action = async (meetingId: number, name: string, owner: Persona, due: number) => {
    const taskId = await task(`${name} task`, owner, { due });
    seq += 1;
    await db().query("INSERT INTO meeting_actions (meeting_id, position, title, owner_id, task_id) VALUES (?, ?, ?, ?, ?)", [meetingId, seq, `${tag}:${owner.key} ${name}`, owner.id, taskId]);
  };
  const info = async (name: string, owner: Persona) => {
    const [result] = await db().query<ResultSetHeader>(
      `INSERT INTO info_items (info_no, type_version_id, title, body, status, ack_required, form_data_json, created_by, published_at, created_at)
       VALUES (?, ?, ?, 'Body', 'PUBLISHED', TRUE, JSON_OBJECT(), ?, ?, ?)`,
      [no("I9"), infoVersion, `${tag}:${owner.key} ${name}`, owner.id, at(-3), at(-4)],
    );
    ids[`${owner.key}:${name}`] = result.insertId;
    await db().query("INSERT INTO info_recipients (info_id, user_id, source, read_at, acknowledged_at) VALUES (?, ?, 'USER', ?, ?)", [result.insertId, owner.id, at(-2), at(-1)]);
    await db().query("INSERT INTO info_recipients (info_id, user_id, source, read_at, acknowledged_at) VALUES (?, ?, 'USER', NULL, NULL)", [result.insertId, bystander]);
  };

  // Approvals: one approval step, the neutral approver.
  const created = await createWorkflow(
    {
      code: `V9_${tag}`.slice(0, 40),
      name: `${tag} approval type`,
      kind: "PREDEFINED",
      requestPrefix: "VN",
      form: [{ key: "amount", label: "Amount", type: "NUMBER", required: true }],
      definition: {
        nodes: [
          { id: "start", kind: "START", label: "Start" },
          { id: "ok", kind: "APPROVAL", label: "Check", approvers: [{ type: "USER", userId: approver.id }], completion: { type: "ALL" } },
          { id: "end", kind: "END", label: "End" },
        ],
        edges: [
          { id: "e1", from: "start", to: "ok" },
          { id: "e2", from: "ok", to: "end" },
        ],
      },
    },
    p.itadmin,
  );
  if (!created.ok) throw new Error(created.message);
  const published = await publishVersion(created.value.versionId, p.itadmin);
  if (!published.ok) throw new Error(published.message);
  const workflowId = created.value.workflowId;

  for (const key of PERSONA_KEYS) {
    const who = p[key];
    await task("task open", who, { due: 48 });
    await task("task overdue", who, { status: "IN_PROGRESS", due: -24, created: -30 });
    await task("task done", who, { status: "COMPLETED", created: -40, due: -10, completed: -20 });
    await task("BIN task", who, { due: -5, deleted: true });
    await ticket("ticket overdue", who, { due: -5 });
    await ticket("ticket closed", who, { status: "CLOSED", due: 20, resolved: -6 });
    const meetingId = await meeting("meeting", who);
    await action(meetingId, "action", who, -3);
    await info("info", who);
    const raised = await submitRequest({ workflowId, title: `${tag}:${key} request`, fields: { amount: "1" } }, who);
    if (!raised.ok) throw new Error(raised.message);
    ids[`${key}:request`] = raised.value.requestId;
  }
  // leaf: a late completed task and a confidential (Management) meeting.
  await task("task late", p.leaf, { status: "COMPLETED", created: -100, due: -60, completed: -10 });
  await meeting("SECRET meeting", p.leaf, { confidential: true });
  // staff's request is approved (a decision); every other request's step is overdue now.
  const decided = await decideTask({ requestId: ids["staff:request"]!, taskKey: await pendingTaskKey(ids["staff:request"]!, approver.id), decision: "APPROVE" }, approver);
  if (!decided.ok) throw new Error(decided.message);
  await db().query(
    "UPDATE approval_tasks t JOIN approval_requests r ON r.id = t.request_id JOIN workflow_versions v ON v.id = r.workflow_version_id SET t.due_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 DAY) WHERE v.workflow_id = ? AND t.status = 'PENDING'",
    [workflowId],
  );
  return { tag, p, approver, bystander, dept: { d, e }, workflowId, taskVersion, infoVersion, ticketCategory, ids };
}

export async function cleanUpV1109(s: Seeded): Promise<void> {
  await db().query("UPDATE tasks SET deleted_at = UTC_TIMESTAMP() WHERE task_no LIKE ? AND deleted_at IS NULL", [`T9-${s.tag}-%`]);
  await db().query("UPDATE tickets SET deleted_at = UTC_TIMESTAMP() WHERE ticket_no LIKE ? AND deleted_at IS NULL", [`K9-${s.tag}-%`]);
  await db().query("UPDATE meetings SET deleted_at = UTC_TIMESTAMP() WHERE meeting_no LIKE ? AND deleted_at IS NULL", [`M9-${s.tag}-%`]);
  await db().query("UPDATE approval_requests r JOIN workflow_versions v ON v.id = r.workflow_version_id SET r.deleted_at = UTC_TIMESTAMP() WHERE v.workflow_id = ? AND r.deleted_at IS NULL", [s.workflowId]);
}

// ---- Who may see what ---------------------------------------------------------------------
export type Kind = "MINE" | "APPROVALS" | "TASKS" | "TEAM" | "DEPARTMENT" | "ORGANISATION";
export const SCOPE_LABEL: Record<Kind, string> = { MINE: "My requests", APPROVALS: "My approvals", TASKS: "My tasks", TEAM: "My team", DEPARTMENT: "My department", ORGANISATION: "Whole organisation" };
const TEAM: Partial<Record<PersonaKey, PersonaKey[]>> = { mgr: ["mgr", "mid", "leaf"], mid: ["mid", "leaf"] };
const DEPT_D: PersonaKey[] = ["hod", "mgr", "leaf", "staff", "noexport", "nomodule"];
export const isAdminKey = (key: PersonaKey) => key === "itadmin" || key === "superadmin";

// The scopes each persona has (scope.ts availableScopes): everyone has tasks
// (My tasks) and My team; only hod heads a department; nobody is an approver.
export function scopesOf(key: PersonaKey): Kind[] {
  const kinds: Kind[] = ["MINE", "TASKS", "TEAM"];
  if (key === "hod") kinds.push("DEPARTMENT");
  if (isAdminKey(key)) kinds.push("ORGANISATION");
  return kinds;
}
// resolveScope: the scope asked for when the person has it, otherwise Whole
// organisation › My department › My approvals › My requests.
export function expectedKind(key: PersonaKey, asked: string | undefined): Kind {
  const kinds = scopesOf(key);
  if (asked && (kinds as string[]).includes(asked)) return asked as Kind;
  return kinds.includes("ORGANISATION") ? "ORGANISATION" : kinds.includes("DEPARTMENT") ? "DEPARTMENT" : "MINE";
}
export function peopleAllowed(key: PersonaKey, kind: Kind): Set<PersonaKey> {
  if (kind === "ORGANISATION") return new Set(PERSONA_KEYS);
  if (kind === "TEAM") return new Set(TEAM[key] ?? [key]);
  if (kind === "DEPARTMENT") return new Set([key, ...DEPT_D]);
  return new Set([key]);
}
export function departmentOfKey(key: PersonaKey): "deptd" | "depte" | null {
  if (DEPT_D.includes(key)) return "deptd";
  if (key === "mid" || key === "outsider") return "depte";
  return null;
}

// ---- Reading a downloaded file back ------------------------------------------------------------
// An Analytics / Admin Intelligence CSV: heading lines, then "Definitions: …",
// then the table (header + rows). A Report Centre CSV is the table only.
export function exportTable(text: string, withHeading = true): { header: string[]; rows: string[][]; scopeLine: string | null } {
  const parsed = parseCsv(text);
  const records = [parsed.header, ...parsed.rows.map((row) => row.cells)];
  if (!withHeading) return { header: parsed.rows.length >= 0 ? records[0]! : [], rows: records.slice(1), scopeLine: null };
  const at = records.findIndex((cells) => (cells[0] ?? "").startsWith("Definitions:"));
  if (at < 0) throw new Error(`no Definitions line in the export: ${text.slice(0, 300)}`);
  const scopeLine = records.find((cells) => (cells[0] ?? "").startsWith("Scope: "))?.[0] ?? null;
  return { header: records[at + 1] ?? [], rows: records.slice(at + 2), scopeLine };
}

export interface Tokens {
  people: Set<string>;
  departments: Set<string>;
  secret: boolean;
  binned: boolean;
}
// The personas, departments and markers the cells show (columns named in `skip` left out).
export function tokensOf(tag: string, header: string[], rows: string[][], skip: readonly string[] = []): Tokens {
  const skipIndex = new Set(header.map((label, index) => (skip.includes(label.trim().toLowerCase()) ? index : -1)).filter((index) => index >= 0));
  const out: Tokens = { people: new Set(), departments: new Set(), secret: false, binned: false };
  const person = new RegExp(`${tag}:([a-z]+)`, "g");
  const dept = new RegExp(`${tag}#(dept[a-z])`, "g");
  for (const row of rows) {
    row.forEach((cell, index) => {
      if (skipIndex.has(index)) return;
      for (const match of cell.matchAll(person)) out.people.add(match[1]!);
      for (const match of cell.matchAll(dept)) out.departments.add(match[1]!);
      if (cell.includes(tag) && cell.includes("SECRET")) out.secret = true;
      if (cell.includes(tag) && cell.includes("BIN task")) out.binned = true;
    });
  }
  return out;
}
