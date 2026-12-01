import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { NextRequest } from "next/server";
import { PDFDocument } from "pdf-lib";
import { getDbPool } from "@/lib/db/client";
import { clearSetting, upsertSetting } from "@/lib/db/repositories/settings.repository";
import { setUserSetting } from "@/lib/db/repositories/user-settings.repository";
import { generalTypeVersion } from "@/lib/db/repositories/work.repository";
import { createWorkflow, publishVersion, submitRequest, type Actor } from "@/server/approvals/service";
import type { SendEmailInput } from "@/server/integrations/resend/client";
import type { ModuleCode } from "@/types/auth";
import { pdfTexts } from "@/tests/helpers/pdf-text";
import { createDepartment, createUser, setDepartment } from "./helpers";

// v1.100.0 (D-519..D-529; owner's brief §11, the 16 acceptance scenarios, with
// the owner's change of the same day, D-525: one level, the manager in CC).
// Real rows on MySQL; the daily run, the personal PDF route, the Super Admin
// preview route and action called directly. No email leaves the machine: the
// sender is replaced by a recorder.
const mail = vi.hoisted(() => ({ sent: [] as SendEmailInput[], fail: false }));
vi.mock("@/server/integrations/email/send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/integrations/email/send")>()),
  sendEmail: async (_config: unknown, input: SendEmailInput) => {
    if (mail.fail) throw new Error("SMTP down");
    mail.sent.push(input);
    return { id: `m${mail.sent.length}`, provider: "SMTP" };
  },
}));
const state = vi.hoisted(() => ({ user: null as null | { id: number; roles: readonly string[]; modules: readonly ModuleCode[]; name: string; email: string } }));
vi.mock("@/server/authorization/guards", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/authorization/guards")>()),
  requireApiArea: async (area: string) => {
    if (!state.user) throw new Error("UNAUTHENTICATED");
    if (area === "superadmin" && !state.user.roles.includes("SUPER_ADMIN")) {
      const error = new Error("Forbidden");
      error.name = "ForbiddenError";
      throw error;
    }
    return { user: state.user, sessionId: "test" };
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

const { runOverdueReport, buildPersonReport } = await import("@/server/reports/overdue/service");
const pdfRoute = await import("@/app/api/overdue-report/pdf/route");
const previewRoute = await import("@/app/api/superadmin/overdue-report/preview/route");
const { sendOverduePreviewAction } = await import("@/app/superadmin/security/general/actions");

const db = () => getDbPool();
const q = async <T,>(sql: string, params: unknown[] = []) => (await db().query<(RowDataPacket & T)[]>(sql, params))[0];
const DAY1 = new Date("2026-12-01T04:30:00Z"); // Tue 1 Dec 2026, 10:00 am India (a working day)
const DAY2 = new Date("2026-12-02T04:30:00Z"); // Wed
const DAY3 = new Date("2026-12-03T04:30:00Z"); // Thu
const daysBefore = (when: Date, days: number) => new Date(when.getTime() - days * 86_400_000);
let seq = 0;
const tag = Date.now().toString(36).toUpperCase();

const u = {} as Record<"me" | "boss" | "other" | "requester" | "momOnly" | "clean" | "hod" | "noBossPerson" | "dndPerson" | "delegate" | "outsider" | "superAdmin" | "coordinatorOnly" | "participant", number>;
const email = {} as Record<keyof typeof u, string>;
let generalVersion = 0;

async function task(assignee: number, due: Date, over: { status?: string; title?: string; priority?: string; deleted?: boolean; meetingId?: number } = {}): Promise<number> {
  seq += 1;
  const [result] = await db().query<ResultSetHeader>(
    "INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, due_at, form_data_json, deleted_at, meeting_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?)",
    [`V1100-${tag}-${seq}`, generalVersion, over.title ?? `V1100 task ${seq}`, over.priority ?? "HIGH", over.status ?? "OPEN", u.requester, assignee, u.requester, due, over.deleted ? new Date() : null, over.meetingId ?? null],
  );
  return result.insertId;
}
async function project(name: string): Promise<{ id: number; section: number }> {
  const [p] = await db().query<ResultSetHeader>("INSERT INTO projects (name, owner_id, created_by) VALUES (?, ?, ?)", [name, u.requester, u.requester]);
  const [s] = await db().query<ResultSetHeader>("INSERT INTO project_sections (project_id, name, created_by) VALUES (?, 'Doing', ?)", [p.insertId, u.requester]);
  return { id: p.insertId, section: s.insertId };
}
const inProject = (taskId: number, where: { id: number; section: number }) => db().query("INSERT INTO task_projects (task_id, project_id, section_id, added_by) VALUES (?, ?, ?, ?)", [taskId, where.id, where.section, u.requester]);
async function ticket(assignee: number, due: Date, status = "IN_PROGRESS"): Promise<number> {
  seq += 1;
  const [[category]] = await db().query<RowDataPacket[]>("SELECT id FROM ticket_categories WHERE code = 'IT_HARDWARE'");
  const [result] = await db().query<ResultSetHeader>(
    "INSERT INTO tickets (ticket_no, category_id, type_version_id, title, form_data_json, requester_id, priority, status, assignee_id, due_at, submission_key) VALUES (?, ?, ?, ?, '{}', ?, 'HIGH', ?, ?, ?, ?)",
    [`IT-${tag}-${seq}`, category!.id, generalVersion, `V1100 ticket ${seq}`, u.requester, status, assignee, due, `k${tag}${seq}`],
  );
  return result.insertId;
}
async function meeting(owner: number, coordinator: number, end: Date, status = "SCHEDULED"): Promise<number> {
  seq += 1;
  const [result] = await db().query<ResultSetHeader>(
    "INSERT INTO meetings (meeting_no, title, type_id, owner_id, coordinator_id, status, scheduled_start, scheduled_end, created_by) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)",
    [`MTG-${tag}-${seq}`, `V1100 meeting ${seq}`, owner, coordinator, status, new Date(end.getTime() - 3_600_000), end, coordinator],
  );
  return result.insertId;
}
async function momAction(meetingId: number, owner: number, due: Date): Promise<number> {
  const taskId = await task(owner, due, { meetingId, title: "Submit production report" });
  await db().query("INSERT INTO meeting_actions (meeting_id, position, title, owner_id, task_id) VALUES (?, 1, 'Submit production report', ?, ?)", [meetingId, owner, taskId]);
  return taskId;
}
async function openPoint(meetingId: number, owner: number, reviewOn: string): Promise<number> {
  const [result] = await db().query<ResultSetHeader>("INSERT INTO meeting_open_points (meeting_id, text, owner_id, review_on, status) VALUES (?, 'Vendor follow-up', ?, ?, 'OPEN')", [meetingId, owner, reviewOn]);
  return result.insertId;
}
async function approvalFlow(approver: number, name: string): Promise<number> {
  const admin: Actor = { id: u.superAdmin, roles: ["USER", "IT_ADMIN", "SUPER_ADMIN"] };
  const nodes = [
    { id: "start", kind: "START", label: "Start" },
    { id: "a", kind: "APPROVAL", label: "HOD approval", approvers: [{ type: "USER", userId: approver }], completion: { type: "ALL" } },
    { id: "end", kind: "END", label: "End" },
  ];
  const created = await createWorkflow({ code: `V1100_${tag}_${(seq += 1)}`, name, kind: "PREDEFINED", requestPrefix: "OV", definition: { nodes: nodes as never, edges: nodes.slice(1).map((node, index) => ({ id: `e${index}`, from: nodes[index]!.id, to: node.id })) } }, admin);
  if (!created.ok) throw new Error(created.message);
  await publishVersion(created.value.versionId, admin);
  return created.value.workflowId;
}
async function raise(workflowId: number, by: number, title: string, due: Date): Promise<{ requestId: number; stepId: number }> {
  const submitted = await submitRequest({ workflowId, title, fields: {}, allowDuplicate: true }, { id: by, roles: ["USER"] });
  if (!submitted.ok) throw new Error(submitted.message);
  await db().query("UPDATE approval_tasks SET due_at = ? WHERE request_id = ? AND status = 'PENDING'", [due, submitted.value.requestId]);
  const [step] = await q<{ id: number }>("SELECT id FROM approval_tasks WHERE request_id = ? AND status = 'PENDING' LIMIT 1", [submitted.value.requestId]);
  return { requestId: submitted.value.requestId, stepId: Number(step!.id) };
}

const mailTo = (who: keyof typeof u) => mail.sent.filter((input) => input.to === email[who] && input.subject.startsWith("ACTION REQUIRED"));
const keysOf = (input: SendEmailInput) => [...(input.html ?? "").matchAll(/data-key="([^"]+)"/g)].map((match) => match[1]!);
const runRow = async (who: keyof typeof u, day: string) => (await q<Record<string, unknown>>("SELECT * FROM overdue_report_runs WHERE user_id = ? AND run_day = ?", [u[who], day]))[0];
const setting = (key: string, value: string) => upsertSetting({ key, group: "GENERAL", valueType: key.endsWith("_hour") ? "NUMBER" : "STRING", encrypted: false, storedValue: value, updatedBy: u.superAdmin });

const ids = {} as Record<string, number>;
let first: Record<string, number | string>;

beforeAll(async () => {
  generalVersion = (await generalTypeVersion())!.versionId;
  u.superAdmin = await createUser({ name: "V1100 Super", roles: ["USER", "IT_ADMIN", "SUPER_ADMIN"] });
  u.hod = await createUser({ name: "V1100 Hod" });
  const department = await createDepartment(u.hod);
  u.boss = await createUser({ name: "V1100 Boss", departmentId: department });
  u.me = await createUser({ name: "Harish V1100", managerId: u.boss, departmentId: department });
  u.other = await createUser({ name: "V1100 Other", managerId: u.boss, departmentId: department });
  u.requester = await createUser({ name: "V1100 Requester", departmentId: department });
  u.momOnly = await createUser({ name: "V1100 Mom Only", managerId: u.boss });
  u.clean = await createUser({ name: "V1100 Clean", managerId: u.boss });
  const exManager = await createUser({ name: "V1100 Former manager", active: false });
  u.noBossPerson = await createUser({ name: "V1100 No boss", managerId: exManager, departmentId: department });
  u.dndPerson = await createUser({ name: "V1100 Quiet", managerId: u.boss });
  u.delegate = await createUser({ name: "V1100 Delegate" });
  u.outsider = await createUser({ name: "V1100 Outsider" });
  u.coordinatorOnly = await createUser({ name: "V1100 Coordinator" });
  u.participant = await createUser({ name: "V1100 Participant" });
  await setDepartment(u.hod, department);
  for (const [key, id] of Object.entries(u)) email[key as keyof typeof u] = String((await q<{ email: string }>("SELECT email FROM users WHERE id = ?", [id]))[0]!.email);

  // 1 / 2: me approves A (raised by requester); me raised B, approved by other.
  const flowMe = await approvalFlow(u.me, "V1100 me approves");
  const flowOther = await approvalFlow(u.other, "V1100 other approves");
  const a1 = await raise(flowMe, u.requester, "V1100 purchase request", daysBefore(DAY1, 4));
  ids.approvalMine = a1.stepId;
  ids.requestMine = a1.requestId;
  const a2 = await raise(flowOther, u.me, "V1100 raised by me", daysBefore(DAY1, 4));
  ids.approvalRaisedByMe = a2.stepId;
  // Deleted (Super Admin bin) request: left out.
  const a3 = await raise(flowMe, u.requester, "V1100 binned request", daysBefore(DAY1, 4));
  await db().query("UPDATE approval_requests SET deleted_at = ? WHERE id = ?", [new Date(), a3.requestId]);
  ids.approvalBinned = a3.stepId;
  // The delegate covers `me` from 30 Nov to 2 Dec.
  await db().query("INSERT INTO delegations (user_id, delegate_id, starts_on, ends_on, created_by) VALUES (?, ?, '2026-11-30', '2026-12-02', ?)", [u.me, u.delegate, u.me]);

  // 3 / 4: standalone tasks.
  ids.taskMine = await task(u.me, daysBefore(DAY1, 5), { title: "Database audit" });
  ids.taskOther = await task(u.other, daysBefore(DAY1, 5));
  ids.taskDone = await task(u.me, daysBefore(DAY1, 5), { status: "COMPLETED" });
  ids.taskBinned = await task(u.me, daysBefore(DAY1, 5), { deleted: true });
  ids.taskNotDue = await task(u.me, new Date(DAY1.getTime() + 86_400_000));

  // 5 / 6: three projects; P1 also has other people's overdue tasks.
  const p1 = await project("V1100 ARS CMS Implementation");
  const p2 = await project("V1100 Salesforce Integration");
  const p3 = await project("V1100 Plant Upgrade");
  ids.p1 = p1.id;
  for (const [where, key] of [[p1, "projMine1"], [p1, "projMine1b"], [p2, "projMine2"], [p3, "projMine3"]] as const) {
    ids[key] = await task(u.me, daysBefore(DAY1, 3));
    await inProject(ids[key]!, where);
  }
  for (let i = 0; i < 4; i += 1) {
    const theirs = await task(u.other, daysBefore(DAY1, 3));
    await inProject(theirs, p1);
    ids[`projOther${i}`] = theirs;
  }

  // 7 / 8: tickets.
  ids.ticketMine = await ticket(u.me, daysBefore(DAY1, 4));
  ids.ticketAwaiting = await ticket(u.me, daysBefore(DAY1, 4), "AWAITING_CONFIRMATION");
  ids.ticketClosed = await ticket(u.me, daysBefore(DAY1, 4), "CLOSED");
  ids.ticketOther = await ticket(u.other, daysBefore(DAY1, 4));

  // 9 / 10 / 11: meetings.
  const held = await meeting(u.coordinatorOnly, u.coordinatorOnly, daysBefore(DAY1, 6), "MOM_APPROVED");
  ids.actionMine = await momAction(held, u.me, daysBefore(DAY1, 4));
  ids.meetingMine = await meeting(u.boss, u.me, daysBefore(DAY1, 2)); // me coordinates; never conducted
  ids.meetingParticipant = await meeting(u.coordinatorOnly, u.coordinatorOnly, daysBefore(DAY1, 2));
  await db().query("INSERT INTO meeting_participants (meeting_id, user_id) VALUES (?, ?)", [ids.meetingParticipant, u.participant]).catch(() => undefined);
  ids.meetingCancelled = await meeting(u.me, u.me, daysBefore(DAY1, 2), "CANCELLED");
  ids.pointMine = await openPoint(held, u.me, "2026-11-27");
  const carried = await openPoint(held, u.me, "2026-11-20");
  const followUp = await meeting(u.coordinatorOnly, u.coordinatorOnly, daysBefore(DAY1, 1), "MOM_APPROVED");
  const [next] = await db().query<ResultSetHeader>("INSERT INTO meeting_open_points (meeting_id, text, owner_id, review_on, status, carried_from_id) VALUES (?, 'Carried forward', ?, '2026-12-10', 'OPEN', ?)", [followUp, u.me, carried]);
  ids.pointCarried = carried;
  ids.pointCarriedNext = next.insertId;

  // 12: only an overdue MOM action.
  ids.actionMomOnly = await momAction(held, u.momOnly, daysBefore(DAY1, 2));
  // CC falls back to the HOD; Do not disturb.
  ids.taskNoBoss = await task(u.noBossPerson, daysBefore(DAY1, 2));
  ids.taskDnd = await task(u.dndPerson, daysBefore(DAY1, 2));
  await setUserSetting(u.dndPerson, "notify.dnd", JSON.stringify({ pausedUntil: "2027-01-01T00:00:00Z", quiet: null, daysOff: [] }));

  await setting("general.overdue_report", "ON");
  first = await runOverdueReport(DAY1);
});

afterAll(async () => {
  state.user = null;
  for (const key of ["general.overdue_report", "general.overdue_report_hour", "general.overdue_report_pdf", "general.overdue_report_cc_manager"]) await clearSetting(key, u.superAdmin).catch(() => undefined);
  await getDbPool().end();
});

describe("the brief's acceptance scenarios (§11)", () => {
  it("1: the current approver gets the approval; 2: the person who raised it doesn't", () => {
    const [mine] = mailTo("me");
    const keys = keysOf(mine!);
    expect(keys).toContain(`APPROVAL:${ids.approvalMine}`);
    expect(keys).not.toContain(`APPROVAL:${ids.approvalRaisedByMe}`);
    expect(keysOf(mailTo("other")[0]!)).toContain(`APPROVAL:${ids.approvalRaisedByMe}`);
    // In the Super Admin bin: nowhere.
    expect(mail.sent.some((input) => keysOf(input).some((key) => key.startsWith(`APPROVAL:${ids.approvalBinned}`)))).toBe(false);
  });
  it("an active delegate gets the approval too, marked as delegate (never the approver's own copy)", () => {
    const [copy] = mailTo("delegate");
    expect(keysOf(copy!)).toEqual([`APPROVAL:${ids.approvalMine}:d${u.delegate}`]);
    expect(copy!.html).toContain("(you as delegate)");
  });
  it("3: a standalone overdue task; 4: another employee's task is left out (also completed, binned, not yet due)", () => {
    const keys = keysOf(mailTo("me")[0]!);
    expect(keys).toContain(`TASK:${ids.taskMine}`);
    for (const key of ["taskOther", "taskDone", "taskBinned", "taskNotDue"]) expect(keys).not.toContain(`TASK:${ids[key]}`);
  });
  it("5: overdue tasks in three projects make three project tables; 6: only my tasks of a shared project", () => {
    const html = mailTo("me")[0]!.html!;
    for (const name of ["V1100 ARS CMS Implementation (2)", "V1100 Salesforce Integration (1)", "V1100 Plant Upgrade (1)"]) expect(html).toContain(`Project: ${name}`);
    const keys = keysOf(mailTo("me")[0]!);
    for (const key of ["projMine1", "projMine1b", "projMine2", "projMine3"]) expect(keys).toContain(`TASK:${ids[key]}`);
    for (let i = 0; i < 4; i += 1) expect(keys).not.toContain(`TASK:${ids[`projOther${i}`]}`);
    // A project task is never also in the standalone Tasks section.
    expect(keys.filter((key) => key === `TASK:${ids.projMine1}`)).toHaveLength(1);
    expect(html.indexOf(`data-key="TASK:${ids.projMine1}"`)).toBeGreaterThan(html.indexOf("data-module=\"PROJECTS\""));
  });
  it("7: an overdue ticket whose Target date passed; 8: completed tickets are left out", () => {
    const keys = keysOf(mailTo("me")[0]!);
    expect(keys).toContain(`TICKET:${ids.ticketMine}`);
    expect(keys).not.toContain(`TICKET:${ids.ticketAwaiting}`);
    expect(keys).not.toContain(`TICKET:${ids.ticketClosed}`);
    expect(keys).not.toContain(`TICKET:${ids.ticketOther}`);
  });
  it("9: pending MOM actions; 10: an overdue meeting I coordinate, not one I only attend; 11: a missed follow-up", () => {
    const html = mailTo("me")[0]!.html!;
    const keys = keysOf(mailTo("me")[0]!);
    expect(keys).toContain(`TASK:${ids.actionMine}`);
    expect(keys).toContain(`MEETING:${ids.meetingMine}`);
    expect(keys).not.toContain(`MEETING:${ids.meetingCancelled}`);
    expect(keys).toContain(`POINT:${ids.pointMine}`);
    // A point carried to a follow-up meeting counts only in its latest copy (not yet due).
    expect(keys).not.toContain(`POINT:${ids.pointCarried}`);
    expect(keys).not.toContain(`POINT:${ids.pointCarriedNext}`);
    for (const part of ["Pending MOM Actions (1)", "Overdue Meeting Schedule (1)", "Missed Follow-ups (1)"]) expect(html).toContain(part);
    // The meeting's owner (boss) is the Meeting Owner: it is in boss's own report too; a participant gets nothing.
    expect(keysOf(mailTo("boss")[0]!)).toEqual([`MEETING:${ids.meetingMine}`]);
    expect(mailTo("participant")).toHaveLength(0);
    // The MOM action is under Meetings, never under Tasks.
    expect(html.indexOf(`data-key="TASK:${ids.actionMine}"`)).toBeGreaterThan(html.indexOf("data-module=\"MEETINGS\""));
  });
  it("12: only MOM actions: only Meetings, only its Pending MOM Actions part", () => {
    const [report] = mailTo("momOnly");
    expect(keysOf(report!)).toEqual([`TASK:${ids.actionMomOnly}`]);
    expect([...report!.html!.matchAll(/data-module="([A-Z]+)"/g)].map((match) => match[1])).toEqual(["MEETINGS"]);
    expect(report!.html).not.toContain("Overdue Meeting Schedule");
    expect(report!.html).not.toContain("Missed Follow-ups");
    expect(report!.html).not.toContain("My Approvals");
  });
  it("13: nothing overdue: no email, no PDF, no run row", async () => {
    expect(mail.sent.filter((input) => input.to === email.clean)).toHaveLength(0);
    expect(await runRow("clean", "2026-12-01")).toBeUndefined();
  });
  it("14: the email and its PDF hold exactly the same records (one snapshot, hash logged)", async () => {
    const [report] = mailTo("me");
    const keys = keysOf(report!);
    const pdf = report!.attachments![0]!;
    expect(pdf.filename).toBe("Overdue_Escalation_Report_2026-12-01.pdf");
    const doc = await PDFDocument.load(pdf.content as Uint8Array);
    expect(doc.getKeywords()).toBe(keys.join(" "));
    const row = await runRow("me", "2026-12-01");
    expect(row!.status).toBe("SENT");
    expect(row!.keys_json).toEqual(keys);
    expect(doc.getSubject()).toBe(`snapshot ${String(row!.snapshot_hash)}`);
    expect(Number(row!.item_count)).toBe(keys.length);
    const texts = pdfTexts(pdf.content as Uint8Array).join("\n");
    for (const ref of [...report!.html!.matchAll(/<span style="font-weight:600;color:#1F2937;">([^<]+)<\/span>/g)].map((match) => match[1]!.split(" ")[0]!)) expect(texts).toContain(ref);
  });
  it("15: one email per person per day; the manager is copied once and never sent a duplicate", async () => {
    const [report] = mailTo("me");
    expect(mailTo("me")).toHaveLength(1);
    expect(report!.cc).toEqual([email.boss]);
    expect(report!.html).toContain("Copied to your reporting manager, V1100 Boss.");
    // The manager gets no separate consolidated report (only their own items, if any).
    expect(mail.sent.filter((input) => input.to === email.boss)).toHaveLength(1);
    const before = mail.sent.length;
    const again = await runOverdueReport(new Date(DAY1.getTime() + 2 * 3_600_000));
    expect(mail.sent.slice(before).filter((input) => [email.me, email.other, email.momOnly, email.boss].includes(input.to))).toHaveLength(0);
    expect(Number(again.sent)).toBe(0);
    const copies = await q<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND event_type = 'OVERDUE_REPORT_COPY' AND title LIKE 'Overdue report for Harish V1100%'", [u.boss]);
    expect(Number(copies[0]!.n)).toBe(1);
    const own = await q<{ n: number; deep_link: string }>("SELECT COUNT(*) AS n, MAX(deep_link) AS deep_link FROM notifications WHERE user_id = ? AND event_type = 'OVERDUE_REPORT'", [u.me]);
    expect(Number(own[0]!.n)).toBe(1);
    expect(own[0]!.deep_link).toBe("/users/overdue");
  });
  it("16: a record completed after a report is gone from the next day's report", async () => {
    await db().query("UPDATE tasks SET status = 'COMPLETED', completed_at = ? WHERE id = ?", [DAY1, ids.taskMine]);
    await db().query("UPDATE tickets SET status = 'AWAITING_CONFIRMATION', resolved_at = ? WHERE id = ?", [DAY1, ids.ticketMine]);
    await runOverdueReport(DAY2);
    const day2 = mailTo("me").find((input) => input.subject.includes("2 Dec 2026"))!;
    const keys = keysOf(day2);
    expect(keys).not.toContain(`TASK:${ids.taskMine}`);
    expect(keys).not.toContain(`TICKET:${ids.ticketMine}`);
    expect(keys).toContain(`APPROVAL:${ids.approvalMine}`);
    // Its only ticket is gone, so the Tickets section is gone too.
    expect(day2.html).not.toContain('data-module="TICKETS"');
  });
});

describe("copying, Do not disturb, schedule and the switch (D-519, D-525, D-526)", () => {
  it("no active manager: the department's head is copied", () => {
    const [report] = mailTo("noBossPerson");
    expect(report!.cc).toEqual([email.hod]);
    expect(report!.html).toContain("Copied to your head of department, V1100 Hod.");
  });
  it("no manager and no head: to the person only, no copy line", () => {
    const [report] = mailTo("coordinatorOnly");
    expect(report).toBeDefined();
    expect(report!.cc).toBeUndefined();
    expect(report!.html).not.toContain("Copied to your");
  });
  it("Do not disturb holds the email; the in-app notice still comes", async () => {
    expect(mailTo("dndPerson")).toHaveLength(0);
    const row = await runRow("dndPerson", "2026-12-01");
    expect(row).toMatchObject({ status: "SKIPPED", note: "DO_NOT_DISTURB" });
    // One notice per report day (day 1 and, by now, day 2), each with its email held.
    const notices = await q<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND event_type = 'OVERDUE_REPORT'", [u.dndPerson]);
    const days = await q<{ n: number }>("SELECT COUNT(*) AS n FROM overdue_report_runs WHERE user_id = ? AND status = 'SKIPPED' AND note = 'DO_NOT_DISTURB'", [u.dndPerson]);
    expect(Number(notices[0]!.n)).toBe(Number(days[0]!.n));
    expect(Number(days[0]!.n)).toBeGreaterThanOrEqual(1);
  });
  it("records the run counts for job_runs", () => {
    expect(first.overdueReport).toBe("2026-12-01");
    expect(Number(first.sent)).toBeGreaterThanOrEqual(6);
    expect(Number(first.copied)).toBeGreaterThanOrEqual(4);
    expect(Number(first.skipped)).toBeGreaterThanOrEqual(1);
    expect(Number(first.people)).toBeGreaterThanOrEqual(Number(first.sent));
  });
  it("not before the set hour, not on a weekly off; a failed send is tried again that day", async () => {
    expect(await runOverdueReport(new Date("2026-12-03T02:00:00Z"))).toEqual({ overdueReport: "not due" }); // 7:30 am
    expect(await runOverdueReport(new Date("2026-12-06T05:00:00Z"))).toEqual({ overdueReport: "not due" }); // Sunday
    mail.fail = true;
    const failed = await runOverdueReport(DAY3);
    mail.fail = false;
    expect(Number(failed.failed)).toBeGreaterThan(0);
    expect((await runRow("me", "2026-12-03"))!.status).toBe("FAILED");
    const retried = await runOverdueReport(new Date(DAY3.getTime() + 600_000));
    expect(Number(retried.retried)).toBeGreaterThan(0);
    expect(await runRow("me", "2026-12-03")).toMatchObject({ status: "SENT", attempts: 2 });
  });
  it("CC off: nobody is copied; PDF off: no attachment; switched off: nothing runs", async () => {
    await setting("general.overdue_report_cc_manager", "OFF");
    await setting("general.overdue_report_pdf", "OFF");
    await runOverdueReport(new Date("2026-12-04T04:30:00Z"));
    const day4 = mailTo("me").find((input) => input.subject.includes("4 Dec 2026"))!;
    expect(day4.cc).toBeUndefined();
    expect(day4.attachments).toBeUndefined();
    expect(day4.html).not.toContain("Copied to your");
    await setting("general.overdue_report", "OFF");
    expect(await runOverdueReport(new Date("2026-12-05T04:30:00Z"))).toEqual({ overdueReport: "off" });
    await setting("general.overdue_report", "ON");
    await clearSetting("general.overdue_report_cc_manager", u.superAdmin);
    await clearSetting("general.overdue_report_pdf", u.superAdmin);
  });
});

describe("security: a report never holds another person's items; preview is Super Admin only (D-520, D-521, D-529)", () => {
  const session = (id: number, roles: string[] = ["USER"]) => ({ id, roles, modules: ["APPROVAL", "TASK"] as ModuleCode[], name: "x", email: id === u.superAdmin ? email.superAdmin : "x@example.test" });
  it("every report's records belong to its recipient", async () => {
    for (const who of ["me", "other", "momOnly", "boss", "delegate"] as const) {
      const { snapshot } = await buildPersonReport(u[who], DAY1);
      const owners = await Promise.all(
        (snapshot?.sections ?? []).flatMap((section) => section.tables.flatMap((table) => table.rows)).map(async (row) => {
          const [kind, id] = row.key.split(":");
          if (kind === "APPROVAL") return Number((await q<{ approver_id: number }>("SELECT approver_id FROM approval_tasks WHERE id = ?", [id]))[0]!.approver_id) === u[who] || row.key.endsWith(`:d${u[who]}`);
          if (kind === "TASK") return Number((await q<{ assignee_id: number }>("SELECT assignee_id FROM tasks WHERE id = ?", [id]))[0]!.assignee_id) === u[who];
          if (kind === "TICKET") return Number((await q<{ assignee_id: number }>("SELECT assignee_id FROM tickets WHERE id = ?", [id]))[0]!.assignee_id) === u[who];
          if (kind === "MEETING") return (await q("SELECT 1 FROM meetings WHERE id = ? AND (owner_id = ? OR coordinator_id = ?)", [id, u[who], u[who]])).length === 1;
          return Number((await q<{ owner_id: number }>("SELECT owner_id FROM meeting_open_points WHERE id = ?", [id]))[0]!.owner_id) === u[who];
        }),
      );
      expect(owners.every(Boolean)).toBe(true);
    }
  });
  it("the PDF route: the person and their manager may; anyone else gets a 404", async () => {
    const call = (forId?: number) => pdfRoute.GET(new NextRequest(`http://localhost/api/overdue-report/pdf${forId ? `?for=${forId}` : ""}`));
    state.user = session(u.me);
    expect((await call()).status).toBe(200);
    state.user = session(u.boss);
    expect((await call(u.me)).headers.get("Content-Type")).toBe("application/pdf");
    state.user = session(u.outsider);
    expect((await call(u.me)).status).toBe(404);
    state.user = session(u.other);
    expect((await call(u.me)).status).toBe(404); // a colleague is not the manager
  });
  it("the preview route and action: Super Admin only; the preview goes only to the Super Admin", async () => {
    const preview = (userId: number, format = "html") => previewRoute.GET(new NextRequest(`http://localhost/api/superadmin/overdue-report/preview?userId=${userId}&format=${format}`));
    state.user = session(u.me, ["USER", "IT_ADMIN"]);
    expect((await preview(u.me)).status).toBe(404);
    const form = new FormData();
    form.set("userId", String(u.me));
    expect(await sendOverduePreviewAction(null, form)).toEqual({ ok: false, message: "Not found." });
    state.user = session(u.superAdmin, ["USER", "IT_ADMIN", "SUPER_ADMIN"]);
    const html = await preview(u.me);
    expect(html.status).toBe(200);
    expect(await html.text()).toContain(`data-key="APPROVAL:${ids.approvalMine}"`);
    expect((await preview(u.me, "pdf")).headers.get("Content-Type")).toBe("application/pdf");
    const before = mail.sent.length;
    const result = await sendOverduePreviewAction(null, form);
    expect(result.ok).toBe(true);
    const sent = mail.sent.slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(email.superAdmin);
    expect(sent[0]!.cc).toBeUndefined();
    expect(sent[0]!.subject.startsWith("[Preview]")).toBe(true);
    const audits = await q<{ n: number }>("SELECT COUNT(*) AS n FROM audit_logs WHERE actor_user_id = ? AND action = 'OVERDUE_REPORT_PREVIEW'", [u.superAdmin]);
    expect(Number(audits[0]!.n)).toBe(3);
    // Nothing to report: says so, sends nothing.
    form.set("userId", String(u.clean));
    expect((await sendOverduePreviewAction(null, form)).ok).toBe(false);
    expect(mail.sent.length).toBe(before + 1);
  });
});
