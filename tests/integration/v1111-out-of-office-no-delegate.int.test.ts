import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { createDelegation, delegateRequiredFor, stopDelegation } from "@/server/approvals/collab";
import { createWorkflow, publishVersion, submitRequest, type Actor } from "@/server/approvals/service";
import { loadCoverFacts } from "@/lib/db/repositories/approvers.repository";
import { listDelegationsInvolving } from "@/lib/db/repositories/collab.repository";
import { loadDirectorySnapshot, toDirectory } from "@/lib/db/repositories/directory.repository";
import { activeDelegates } from "@/lib/db/repositories/notification-rules.repository";
import { personProfile } from "@/lib/db/repositories/profile.repository";
import { auditDelegationDates } from "@/server/jobs/delegations";
import { collectOverdue } from "@/server/reports/overdue/collect";
import { awayDays } from "@/server/work/holiday-store";
import * as work from "@/server/work/service";
import { createDepartment, createGroup, createUser } from "./helpers";

// v1.111.0 (D-648, owner 5 Dec 2026: "if I am not an approver I don't need
// this delegatee field at all"): an out-of-office with no delegate for
// someone who isn't an approver; still required for an approver (also on
// the server); every reader of delegations.delegate_id copes with NULL.
const me = (id: number): Actor => ({ id, roles: ["USER"] });
const indiaDay = (offset: number) => new Date(Date.now() + 330 * 60_000 + offset * 86_400_000).toISOString().slice(0, 10);
const person = (id: number) => ({ id, name: `P${id}`, roles: ["USER"], modules: ["APPROVAL", "TASK"] as ("APPROVAL" | "TASK")[] });
const notes = async (userId: number) => {
  const [rows] = await getDbPool().query<RowDataPacket[]>("SELECT title, message FROM notifications WHERE user_id = ? ORDER BY id", [userId]);
  return rows.map((row) => ({ title: String(row.title), message: String(row.message) }));
};
const dueDay = async (id: number) => {
  const [rows] = await getDbPool().query<RowDataPacket[]>("SELECT DATE_FORMAT(DATE_ADD(due_at, INTERVAL 330 MINUTE), '%Y-%m-%d') AS d FROM tasks WHERE id = ?", [id]);
  return String(rows[0]!.d);
};

let cover: number;
let admin: Actor;
let counter = 0;

beforeAll(async () => {
  cover = await createUser({ name: "V1111 cover" });
  const adminId = await createUser({ roles: ["USER", "IT_ADMIN"] });
  admin = { id: adminId, roles: ["USER", "IT_ADMIN"] };
});

afterAll(async () => {
  await getDbPool().end();
});

describe("who must name a delegate (D-648)", () => {
  it("a plain non-approver doesn't; a ticked designation does", async () => {
    const plain = await createUser({ name: "V1111 plain", approver: false });
    const approver = await createUser({ name: "V1111 approver" });
    expect(await loadCoverFacts(plain)).toEqual({ designationApprover: false, pendingApprovals: 0, isHod: false, isReportingManager: false, inApproverGroup: false, namedInRoute: false });
    expect(await delegateRequiredFor(plain)).toBe(false);
    expect((await loadCoverFacts(approver)).designationApprover).toBe(true);
    expect(await delegateRequiredFor(approver)).toBe(true);
  });

  it("a non-approver designation still counts as an approver when HOD, reporting manager or in an approver group", async () => {
    const hod = await createUser({ name: "V1111 HOD", approver: false });
    await createDepartment(hod);
    expect(await loadCoverFacts(hod)).toMatchObject({ designationApprover: false, isHod: true });
    expect(await delegateRequiredFor(hod)).toBe(true);

    const manager = await createUser({ name: "V1111 manager", approver: false });
    await createUser({ name: "V1111 reportee", approver: false, managerId: manager });
    expect(await loadCoverFacts(manager)).toMatchObject({ isReportingManager: true });
    expect(await delegateRequiredFor(manager)).toBe(true);

    const member = await createUser({ name: "V1111 member", approver: false });
    await createGroup([member]);
    expect(await loadCoverFacts(member)).toMatchObject({ inApproverGroup: true });
    expect(await delegateRequiredFor(member)).toBe(true);
  });

  it("named by role in a live approval step, then with approvals waiting", async () => {
    const roleCode = `V1111_ROLE_${Date.now().toString(36).toUpperCase()}`;
    const [role] = await getDbPool().query<ResultSetHeader>("INSERT INTO roles (code, name) VALUES (?, 'V1111 test role')", [roleCode]);
    const named = await createUser({ name: "V1111 role holder", approver: false });
    await getDbPool().query("INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)", [named, role.insertId]);
    expect(await delegateRequiredFor(named)).toBe(false); // no route names the role yet

    const created = await createWorkflow(
      {
        code: `V1111_${Date.now()}_${++counter}`,
        name: `V1111 type ${counter}`,
        kind: "PREDEFINED",
        requestPrefix: "VO",
        form: [{ key: "note", label: "Note", type: "TEXT", required: false }],
        definition: {
          nodes: [
            { id: "start", kind: "START", label: "Start" },
            { id: "a", kind: "APPROVAL", label: "Role check", approvers: [{ type: "ROLE", roleCode }], completion: { type: "ANY_ONE" } },
            { id: "end", kind: "END", label: "End" },
          ],
          edges: [
            { id: "e1", from: "start", to: "a" },
            { id: "e2", from: "a", to: "end" },
          ],
        },
      },
      admin,
    );
    if (!created.ok) throw new Error(created.message);
    expect(await delegateRequiredFor(named)).toBe(false); // a draft routes nobody
    await publishVersion(created.value.versionId, admin);
    expect(await loadCoverFacts(named)).toMatchObject({ namedInRoute: true, pendingApprovals: 0 });
    expect(await delegateRequiredFor(named)).toBe(true);

    const raiser = await createUser({ name: "V1111 raiser", approver: false });
    const raised = await submitRequest({ workflowId: created.value.workflowId, title: "V1111 request", fields: { note: "x" } }, me(raiser));
    expect(raised.ok).toBe(true);
    expect((await loadCoverFacts(named)).pendingApprovals).toBe(1);
    // An approver can't go away with nobody covering, on the server too.
    expect(await createDelegation({ userId: named, delegateId: null, startsOn: indiaDay(5), endsOn: indiaDay(6) }, me(named))).toMatchObject({ ok: false, code: "NEEDS_DELEGATE" });
    // The shared test database: take the made-up role away again (the users import round trip only knows the real roles).
    await getDbPool().query("DELETE FROM user_roles WHERE role_id = ?", [role.insertId]);
    await getDbPool().query("DELETE FROM roles WHERE id = ?", [role.insertId]);
  });
});

describe("an out-of-office with no delegate (D-648)", () => {
  it("is saved with no delegate: dates kept, Work tasks moved, away days marked, listed, only the person told", async () => {
    const boss = await createUser({ name: "V1111 boss" });
    const plain = await createUser({ name: "V1111 away plain", approver: false, managerId: boss });
    const inside = await work.quickAddTask({ title: "V1111 inside", projectId: null, sectionId: null, parentId: null, assigneeId: plain, dueDay: indiaDay(21), mySectionId: null, holidayOk: true }, person(boss));
    if (!inside.ok) throw new Error("setup");

    const made = await createDelegation({ userId: plain, delegateId: null, startsOn: indiaDay(20), endsOn: indiaDay(22), reason: "Leave" }, me(plain));
    expect(made).toMatchObject({ ok: true, value: { past: false, movedTasks: 1, delegateName: null } });
    if (!made.ok) return;
    const [[row]] = await getDbPool().query<RowDataPacket[]>("SELECT delegate_id, DATE_FORMAT(starts_on, '%Y-%m-%d') AS s, DATE_FORMAT(ends_on, '%Y-%m-%d') AS e FROM delegations WHERE id = ?", [made.value.id]);
    expect(row).toMatchObject({ delegate_id: null, s: indiaDay(20), e: indiaDay(22) });
    expect(await dueDay(inside.value.id)).toBe(made.value.movedTo);
    expect(made.value.movedTo > indiaDay(22)).toBe(true);

    const away = await awayDays(plain);
    expect([...away.keys()]).toEqual([indiaDay(20), indiaDay(21), indiaDay(22)]);
    const asked = await work.quickAddTask({ title: "V1111 new while away", projectId: null, sectionId: null, parentId: null, assigneeId: plain, dueDay: indiaDay(21), mySectionId: null }, person(boss));
    expect(!asked.ok && asked.holiday).toMatchObject({ away: true, mode: "WARN" });

    const listed = (await listDelegationsInvolving(plain)).find((item) => item.id === made.value.id);
    expect(listed).toMatchObject({ userId: plain, delegateId: null, delegateName: null, state: "UPCOMING" });

    const told = await notes(plain);
    expect(told.filter((note) => note.title === "Out-of-office set")).toHaveLength(1);
    expect(told.find((note) => note.title === "Out-of-office set")!.message).not.toMatch(/approve|null|undefined/);
    const [[audit]] = await getDbPool().query<RowDataPacket[]>("SELECT JSON_EXTRACT(metadata_json, '$.delegateId') AS d FROM audit_logs WHERE action = 'DELEGATION_CREATED' AND JSON_EXTRACT(metadata_json, '$.delegationId') = ?", [made.value.id]);
    expect(audit!.d === null || String(audit!.d) === "null").toBe(true);

    // Ends early: only the person is told.
    expect(await stopDelegation(made.value.id, me(plain))).toEqual({ ok: true, value: null });
    const ended = (await notes(plain)).filter((note) => note.title === "Out-of-office ended");
    expect(ended).toHaveLength(1);
    expect(ended[0]!.message).not.toMatch(/null|undefined|no longer approve/);
    expect((await awayDays(plain)).size).toBe(0);
  });

  it("IT can set one for a non-approver without a delegate, and an approver still needs one", async () => {
    const plain = await createUser({ name: "V1111 IT plain", approver: false });
    const approver = await createUser({ name: "V1111 IT approver" });
    expect(await createDelegation({ userId: plain, delegateId: null, startsOn: indiaDay(30), endsOn: indiaDay(31) }, admin)).toMatchObject({ ok: true });
    expect(await createDelegation({ userId: approver, delegateId: null, startsOn: indiaDay(30), endsOn: indiaDay(31) }, admin)).toMatchObject({ ok: false, code: "NEEDS_DELEGATE" });
    const covered = await createDelegation({ userId: approver, delegateId: cover, startsOn: indiaDay(30), endsOn: indiaDay(31) }, admin);
    expect(covered).toMatchObject({ ok: true, value: { delegateName: "V1111 cover" } });
    // Someone else can't, as before.
    const other = await createUser({ name: "V1111 other", approver: false });
    expect(await createDelegation({ userId: other, delegateId: null, startsOn: indiaDay(30), endsOn: indiaDay(31) }, me(plain))).toMatchObject({ ok: false, code: "FORBIDDEN" });
  });

  it("a non-approver may still name a delegate (an approver) if they want one", async () => {
    const plain = await createUser({ name: "V1111 optional", approver: false });
    expect(await createDelegation({ userId: plain, delegateId: cover, startsOn: indiaDay(35), endsOn: indiaDay(36) }, me(plain))).toMatchObject({ ok: true, value: { delegateName: "V1111 cover" } });
    const notApprover = await createUser({ name: "V1111 not approver delegate", approver: false });
    expect(await createDelegation({ userId: plain, delegateId: notApprover, startsOn: indiaDay(40), endsOn: indiaDay(41) }, me(plain))).toMatchObject({ ok: false, code: "NOT_APPROVER" });
  });

  it("a back-dated one is recorded only, in words without a cover person", async () => {
    const plain = await createUser({ name: "V1111 past", approver: false });
    const made = await createDelegation({ userId: plain, delegateId: null, startsOn: indiaDay(-10), endsOn: indiaDay(-8) }, me(plain));
    expect(made).toMatchObject({ ok: true, value: { past: true, movedTasks: 0 } });
    const recorded = (await notes(plain)).filter((note) => note.title === "Out-of-office recorded");
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.message).not.toMatch(/cover|null/);
  });

  it("the date job logs start and end of one with no delegate and tells only the person", async () => {
    const plain = await createUser({ name: "V1111 job", approver: false });
    const [row] = await getDbPool().query<ResultSetHeader>(
      `INSERT INTO delegations (user_id, delegate_id, starts_on, ends_on, created_by)
       VALUES (?, NULL, DATE_ADD(DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 330 MINUTE)), INTERVAL -4 DAY), DATE_ADD(DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 330 MINUTE)), INTERVAL -1 DAY), ?)`,
      [plain, plain],
    );
    await auditDelegationDates();
    const [[logged]] = await getDbPool().query<RowDataPacket[]>(
      "SELECT SUM(action = 'DELEGATION_ACTIVE') AS a, SUM(action = 'DELEGATION_EXPIRED') AS e FROM audit_logs WHERE JSON_EXTRACT(metadata_json, '$.delegationId') = ?",
      [row.insertId],
    );
    expect([Number(logged!.a), Number(logged!.e)]).toEqual([1, 1]);
    expect((await notes(plain)).filter((note) => note.title === "Out-of-office ended")).toHaveLength(1);
  });
});

describe("readers ignore a NULL delegate (D-648)", () => {
  it("approval routing, notification rules, the overdue report and the profile", async () => {
    const plain = await createUser({ name: "V1111 reader", approver: false });
    const made = await createDelegation({ userId: plain, delegateId: null, startsOn: indiaDay(-1), endsOn: indiaDay(2) }, me(plain));
    expect(made.ok).toBe(true);

    const snapshot = await loadDirectorySnapshot();
    expect(snapshot.delegations.has(null as never)).toBe(false);
    expect([...snapshot.delegations.values()].some((people) => people.has(plain))).toBe(false);
    expect(toDirectory(snapshot).canActFor(cover, plain)).toBe(false);

    expect(await activeDelegates(plain)).toEqual([]);
    const overdue = await collectOverdue(new Date());
    expect(overdue.some((item) => item.ownerIds.some((id) => id === null || Number.isNaN(id) || id === 0))).toBe(false);

    const profile = await personProfile(plain);
    expect(profile?.away).toEqual({ until: indiaDay(2), delegateName: null });
  });
});
