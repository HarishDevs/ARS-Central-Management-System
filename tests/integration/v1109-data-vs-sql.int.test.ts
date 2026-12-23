import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { istEnd, istStart } from "@/server/analytics/core/context";
import { indiaToday } from "@/server/analytics/periods";
import type { Viewer } from "@/server/analytics/scope";
import { cleanUpV1109, seedV1109, type PersonaKey, type Seeded } from "./v1109-fixtures";

// v1.109.0 (Final QA and hardening; governance D-432 §4.1, §5.2): for every
// Analytics module, a few representative KPIs on real MySQL, each checked
// four ways at the same moment:
//   the loader's figure == an independent hand-written SQL count (same
//   numerator / denominator, the bin left out, India dates, the same scope)
//   == the register total that figure opens == the export's row count.
// Whole organisation figures are counted over the whole database (whatever
// earlier seeds put there); My team (mgr: mgr ← mid ← leaf, two levels) and
// My department (hod: department D) figures over the seeded people, so the
// scope rule is part of what is checked. The SQL here never calls the module's
// own SQL builders. (Earlier files check each module in depth; this file is
// one place that covers all of them together.)
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const approvals = await import("@/server/analytics/modules/approvals/data");
const tasks = await import("@/server/analytics/modules/tasks/data");
const info = await import("@/server/analytics/modules/information/data");
const meetings = await import("@/server/analytics/modules/meetings/data");
const tickets = await import("@/server/analytics/modules/tickets/data");
const executive = await import("@/server/analytics/modules/executive/data");
const people = await import("@/server/analytics/modules/people/data");
const sla = await import("@/server/analytics/modules/sla/data");
const trends = await import("@/server/analytics/modules/trends/data");
const quality = await import("@/server/analytics/modules/quality/data");
const qualityService = await import("@/server/analytics/modules/quality/service");
const admin = await import("@/server/analytics/modules/admin/data");
const { buildAdminExport } = await import("@/server/analytics/modules/admin/export");
const { MODULE_EXPORTERS } = await import("@/server/analytics/modules/exporters");
const { runReport, cleanQuery } = await import("@/server/reports/run");

const db = () => getDbPool();
const tag = `V9D${Date.now().toString(36).toUpperCase()}`;
let s: Seeded;
const PERIOD = "30d";

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const [[row]] = await db().query<RowDataPacket[]>(sql, params);
  return Number(row?.n ?? 0);
}
const viewerOf = (key: PersonaKey): Viewer => ({ id: s.p[key].id, roles: s.p[key].roles });
const exportRows = async (module: keyof typeof MODULE_EXPORTERS, key: PersonaKey, raw: Record<string, string>, kind: string) => (await MODULE_EXPORTERS[module]!.build(viewerOf(key), { period: PERIOD, ...raw }, kind)).rows.length;
// One KPI, four ways: every value must equal the independent SQL count.
function agree(label: string, sql: number, values: Record<string, number>) {
  expect(values, `${label} (SQL ${sql})`).toEqual(Object.fromEntries(Object.keys(values).map((key) => [key, sql])));
}

// The three viewpoints: Whole organisation (itadmin), My team (mgr), My department (hod).
type Case = { label: string; who: PersonaKey; scope: string; ids: () => number[] | null };
const team = () => [s.p.mgr.id, s.p.mid.id, s.p.leaf.id];
const deptD = () => (["hod", "mgr", "leaf", "staff", "noexport", "nomodule"] as PersonaKey[]).map((key) => s.p[key].id);
const CASES: Case[] = [
  { label: "Whole organisation (IT)", who: "itadmin", scope: "ORGANISATION", ids: () => null },
  { label: "My team (mgr, two levels)", who: "mgr", scope: "TEAM", ids: team },
  { label: "My department (hod)", who: "hod", scope: "DEPARTMENT", ids: deptD },
];
// "AND <column> IN (people)" for a scoped case, nothing for the organisation.
const inScope = (c: Case, column: string): { sql: string; params: unknown[] } => {
  const ids = c.ids();
  return ids ? { sql: ` AND ${column} IN (?)`, params: [ids] } : { sql: "", params: [] };
};

beforeAll(async () => {
  s = await seedV1109(tag);
  // AI: two people asked today (three questions, two answers, one failure). KF-97: 50 minutes ago is
  // yesterday in the first 50 minutes of the IST day (CI 51416791534 ran at 00:47 IST), so never
  // earlier than today's IST midnight.
  const todayIst = "TIMESTAMP(DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE)) - INTERVAL 330 MINUTE";
  for (const [key, questions] of [["leaf", 2], ["staff", 1]] as [PersonaKey, number][]) {
    const [conversation] = await db().query<ResultSetHeader>("INSERT INTO ai_conversations (owner_user_id, title, mode, created_at) VALUES (?, ?, 'GENERAL', UTC_TIMESTAMP() - INTERVAL 1 HOUR)", [s.p[key].id, `${tag} chat`]);
    for (let index = 0; index < questions; index += 1) {
      await db().query(`INSERT INTO ai_messages (conversation_id, role, content, created_at) VALUES (?, 'user', 'q', GREATEST(UTC_TIMESTAMP() - INTERVAL 50 MINUTE, ${todayIst}))`, [conversation.insertId]);
      await db().query(
        `INSERT INTO ai_messages (conversation_id, role, content, provider, model, input_tokens, output_tokens, latency_ms, error, created_at) VALUES (?, 'assistant', 'a', 'GROQ', 'oss', ?, ?, 900, ?, GREATEST(UTC_TIMESTAMP() - INTERVAL 49 MINUTE, ${todayIst} + INTERVAL 1 SECOND))`,
        [conversation.insertId, index === 1 ? null : 100, index === 1 ? null : 20, index === 1 ? "Groq: failed" : null],
      );
    }
  }
}, 300_000);

afterAll(async () => {
  if (s) await cleanUpV1109(s);
});

describe("Approvals: raised, open now, overdue now", () => {
  for (const c of CASES) {
    it(c.label, async () => {
      const raw = { scope: c.scope, period: PERIOD };
      const context = await approvals.approvalContext(viewerOf(c.who), raw);
      expect(context.scope.kind).toBe(c.scope);
      const overview = await approvals.loadOverview(context);
      const scope = c.scope === "DEPARTMENT" ? inScope(c, "rq.department_id") : inScope(c, "r.requester_id");
      const deptParams = c.scope === "DEPARTMENT" ? [[s.dept.d]] : scope.params;
      const R = `FROM approval_requests r JOIN users rq ON rq.id = r.requester_id WHERE r.deleted_at IS NULL${scope.sql}`;
      const sql = {
        raised: await count(`SELECT COUNT(*) AS n ${R} AND DATE(DATE_ADD(r.submitted_at, INTERVAL 330 MINUTE)) BETWEEN ? AND ?`, [...deptParams, context.period.from, context.period.to]),
        open: await count(`SELECT COUNT(*) AS n ${R} AND r.status IN ('IN_PROGRESS', 'ON_HOLD', 'CHANGES_REQUIRED')`, deptParams),
        overdue: await count(`SELECT COUNT(*) AS n ${R} AND r.status = 'IN_PROGRESS' AND EXISTS (SELECT 1 FROM approval_tasks t WHERE t.request_id = r.id AND t.status = 'PENDING' AND t.due_at < UTC_TIMESTAMP())`, deptParams),
      };
      const kpi = { raised: overview.kpis.raised, open: overview.now.openRequests, overdue: overview.now.overdueRequests };
      for (const view of ["raised", "open", "overdue"] as const) {
        const register = (await approvals.loadRegister(await approvals.approvalContext(viewerOf(c.who), { ...raw, tab: "register", view }))).page.total;
        agree(`approvals ${view}`, sql[view], { kpi: kpi[view], register, export: await exportRows("approvals", c.who, { ...raw, tab: "register", view }, "register") });
      }
      if (c.scope === "TEAM") expect(sql).toEqual({ raised: 3, open: 3, overdue: 3 });
      if (c.scope === "ORGANISATION") expect(sql.raised).toBeGreaterThanOrEqual(10); // at least the seeded ones
      if (c.scope === "DEPARTMENT") expect(sql).toEqual({ raised: 6, open: 5, overdue: 5 }); // staff's request is approved; mid (E) never counts
    });
  }
});

describe("Tasks: created in the period, open now, overdue now (the bin left out)", () => {
  for (const c of CASES) {
    it(c.label, async () => {
      const raw = { scope: c.scope, period: PERIOD };
      const context = await tasks.taskBoardContext(viewerOf(c.who), raw);
      expect(context.scope.kind).toBe(c.scope);
      const overview = await tasks.loadOverview(context);
      const scope = c.scope === "DEPARTMENT" ? inScope(c, "a.department_id") : inScope(c, "t.assignee_id");
      const params = c.scope === "DEPARTMENT" ? [[s.dept.d]] : scope.params;
      const T = `FROM tasks t JOIN users a ON a.id = t.assignee_id WHERE t.deleted_at IS NULL${scope.sql}`;
      const OPEN = "t.status IN ('OPEN', 'IN_PROGRESS', 'BLOCKED')";
      const sql = {
        created: await count(`SELECT COUNT(*) AS n ${T} AND t.created_at >= ? AND t.created_at < ?`, [...params, context.from, context.to]),
        open: await count(`SELECT COUNT(*) AS n ${T} AND ${OPEN}`, params),
        overdue: await count(`SELECT COUNT(*) AS n ${T} AND ${OPEN} AND t.due_at < UTC_TIMESTAMP()`, params),
      };
      const kpi = { created: overview.now.createdInPeriod, open: overview.open, overdue: overview.now.overdue };
      for (const view of ["created", "open", "overdue"] as const) {
        const register = (await tasks.loadRegister(await tasks.taskBoardContext(viewerOf(c.who), { ...raw, tab: "register", view }))).page.total;
        agree(`tasks ${view}`, sql[view], { kpi: kpi[view], register, export: await exportRows("tasks", c.who, { ...raw, tab: "register", view }, "register") });
      }
      // Each persona: task open, task overdue, task done, the action's task (overdue); leaf also a late one; the binned ones never.
      if (c.scope === "TEAM") expect(sql).toEqual({ created: 13, open: 9, overdue: 6 });
      if (c.scope === "ORGANISATION") expect(sql.overdue).toBeGreaterThanOrEqual(20);
    });
  }
});

describe("Information: published, asked to acknowledge, acknowledged", () => {
  for (const c of CASES) {
    it(c.label, async () => {
      const raw = { scope: c.scope, period: PERIOD };
      const context = await info.infoBoardContext(viewerOf(c.who), raw);
      expect(context.scope.kind).toBe(c.scope);
      const overview = await info.loadOverview(context);
      // "Sent" basis: records whose sender is in the scope.
      const scope = c.scope === "DEPARTMENT" ? inScope(c, "sd.department_id") : inScope(c, "i.created_by");
      const params = c.scope === "DEPARTMENT" ? [[s.dept.d]] : scope.params;
      const PUB = "i.status IN ('PUBLISHED', 'WITHDRAWN', 'ARCHIVED')";
      const LIVE = "i.status IN ('PUBLISHED', 'ARCHIVED')";
      const I = `FROM info_items i JOIN users sd ON sd.id = i.created_by WHERE i.published_at >= ? AND i.published_at < ?${scope.sql}`;
      const RC = `FROM info_recipients rc JOIN info_items i ON i.id = rc.info_id JOIN users sd ON sd.id = i.created_by WHERE i.published_at >= ? AND i.published_at < ?${scope.sql}`;
      const sql = {
        published: await count(`SELECT COUNT(*) AS n ${I} AND ${PUB}`, [context.from, context.to, ...params]),
        eligible: await count(`SELECT COUNT(*) AS n ${RC} AND i.ack_required AND ${LIVE}`, [context.from, context.to, ...params]),
        acked: await count(`SELECT COUNT(*) AS n ${RC} AND i.ack_required AND ${LIVE} AND rc.acknowledged_at IS NOT NULL`, [context.from, context.to, ...params]),
      };
      const itemTotal = async (view: string) => (await info.loadItemRegister(await info.infoBoardContext(viewerOf(c.who), { ...raw, tab: "register", view }))).page.total;
      const recipientTotal = async (rview: string) => (await info.loadRecipientRegister(await info.infoBoardContext(viewerOf(c.who), { ...raw, tab: "register", list: "recipients", rview }))).page.total;
      agree("information published", sql.published, { kpi: overview.now.published, register: await itemTotal("published"), export: await exportRows("information", c.who, { ...raw, view: "published" }, "register") });
      agree("information eligible", sql.eligible, { kpi: overview.recipients.eligible, register: await recipientTotal("eligible"), export: await exportRows("information", c.who, { ...raw, rview: "eligible" }, "recipients") });
      agree("information acknowledged", sql.acked, { kpi: overview.recipients.acknowledged, register: await recipientTotal("acked"), export: await exportRows("information", c.who, { ...raw, rview: "acked" }, "recipients") });
      if (c.scope === "TEAM") expect(sql).toEqual({ published: 3, eligible: 6, acked: 3 });
      if (c.scope === "ORGANISATION") expect(sql.eligible).toBeGreaterThanOrEqual(20);
    });
  }
});

describe("Meetings: scheduled, MOM pending, action items overdue (confidential meetings follow the meeting rule)", () => {
  for (const c of CASES) {
    it(c.label, async () => {
      const raw = { scope: c.scope, period: PERIOD };
      const viewer = viewerOf(c.who);
      const context = await meetings.meetingBoardContext(viewer, raw);
      expect(context.scope.kind).toBe(c.scope);
      const { now } = await meetings.loadOverview(context);
      // The meetings in scope: the people's (owner, coordinator, creator, participant), for a department also
      // the department's meetings; Management-only meetings only when the viewer is on them (IT sees all).
      const ids = c.ids();
      const peopleIds = ids ? [c.scope === "DEPARTMENT" ? s.p[c.who].id : null, ...ids].filter((id): id is number => id !== null) : null;
      const who = peopleIds
        ? {
            sql: ` AND ((m.owner_id IN (?) OR m.coordinator_id IN (?) OR m.created_by IN (?) OR EXISTS (SELECT 1 FROM meeting_participants p WHERE p.meeting_id = m.id AND p.user_id IN (?)))${c.scope === "DEPARTMENT" ? " OR m.department_id IN (?) OR EXISTS (SELECT 1 FROM meeting_departments md WHERE md.meeting_id = m.id AND md.department_id IN (?)) OR EXISTS (SELECT 1 FROM meeting_participants p2 JOIN users pu ON pu.id = p2.user_id WHERE p2.meeting_id = m.id AND pu.department_id IN (?))" : ""})
              AND (m.confidentiality = 'GENERAL' OR m.owner_id = ? OR m.coordinator_id = ? OR m.created_by = ? OR EXISTS (SELECT 1 FROM meeting_participants p3 WHERE p3.meeting_id = m.id AND p3.user_id = ?))`,
            params: [peopleIds, peopleIds, peopleIds, peopleIds, ...(c.scope === "DEPARTMENT" ? [[s.dept.d], [s.dept.d], [s.dept.d]] : []), viewer.id, viewer.id, viewer.id, viewer.id],
          }
        : { sql: "", params: [] };
      const IN = `FROM meetings m WHERE m.deleted_at IS NULL AND m.scheduled_start >= ? AND m.scheduled_start < ?${who.sql}`;
      const A = `FROM meeting_actions a JOIN meetings m ON m.id = a.meeting_id LEFT JOIN tasks tk ON tk.id = a.task_id
        WHERE m.deleted_at IS NULL AND m.status <> 'CANCELLED' AND m.scheduled_start >= ? AND m.scheduled_start < ? AND a.carried_from_id IS NULL AND (a.task_id IS NULL OR tk.deleted_at IS NULL)${who.sql}`;
      const sql = {
        scheduled: await count(`SELECT COUNT(*) AS n ${IN}`, [context.from, context.to, ...who.params]),
        mom_pending: await count(`SELECT COUNT(*) AS n ${IN} AND m.status IN ('IN_PROGRESS', 'AWAITING_MOM', 'MOM_SUBMITTED', 'MOM_RETURNED')`, [context.from, context.to, ...who.params]),
        overdue: await count(`SELECT COUNT(*) AS n ${A} AND a.confirmed_at IS NULL AND tk.status NOT IN ('COMPLETED', 'CANCELLED') AND tk.due_at < UTC_TIMESTAMP()`, [context.from, context.to, ...who.params]),
      };
      const meetingTotal = async (view: string) => (await meetings.loadMeetingRegister(await meetings.meetingBoardContext(viewer, { ...raw, tab: "register", view }))).page.total;
      agree("meetings scheduled", sql.scheduled, { kpi: now.scheduled, register: await meetingTotal("scheduled"), export: await exportRows("meetings", c.who, { ...raw, view: "scheduled" }, "register") });
      agree("meetings MOM pending", sql.mom_pending, { kpi: now.momPending, register: await meetingTotal("mom_pending"), export: await exportRows("meetings", c.who, { ...raw, view: "mom_pending" }, "register") });
      const actionTotal = (await meetings.loadActionRegister(await meetings.meetingBoardContext(viewer, { ...raw, tab: "register", list: "actions", aview: "overdue" }))).page.total;
      agree("meeting actions overdue", sql.overdue, { kpi: now.actionsOverdue, register: actionTotal, export: await exportRows("meetings", c.who, { ...raw, aview: "overdue" }, "actions") });
      // The team: mgr, mid, leaf; leaf's confidential meeting isn't mgr's (he isn't on it). The HOD: D's people, not the confidential one.
      if (c.scope === "TEAM") expect(sql).toEqual({ scheduled: 3, mom_pending: 3, overdue: 3 });
      if (c.scope === "DEPARTMENT") expect(sql.scheduled).toBe(6);
      if (c.scope === "ORGANISATION") expect(sql.scheduled).toBeGreaterThanOrEqual(11); // the confidential one included (IT)
    });
  }
});

describe("Tickets: raised in the period, overdue now, closed in the period", () => {
  for (const c of CASES) {
    it(c.label, async () => {
      const raw = { scope: c.scope, period: PERIOD };
      const context = await tickets.ticketBoardContext(viewerOf(c.who), raw);
      expect(context.scope.kind).toBe(c.scope);
      const overview = await tickets.loadOverview(context);
      const ids = c.ids();
      const people = ids ? [...new Set([s.p[c.who].id, ...ids])] : null;
      const who = people ? { sql: " AND (k.requester_id IN (?) OR k.assignee_id IN (?))", params: [people, people] } : { sql: "", params: [] };
      const from = istStart(context.period.from);
      const to = istEnd(context.period.to);
      const K = `FROM tickets k WHERE k.deleted_at IS NULL${who.sql}`;
      const sql = {
        raised: await count(`SELECT COUNT(*) AS n ${K} AND k.submitted_at >= ? AND k.submitted_at < ?`, [...who.params, from, to]),
        overdue: await count(`SELECT COUNT(*) AS n ${K} AND k.status IN ('NEW', 'ASSIGNED', 'IN_PROGRESS', 'REOPENED') AND COALESCE(k.due_at, TIMESTAMP(k.required_on) + INTERVAL 1110 MINUTE) < UTC_TIMESTAMP()`, who.params),
        closed: await count(`SELECT COUNT(*) AS n ${K} AND k.status = 'CLOSED' AND k.closed_at >= ? AND k.closed_at < ?`, [...who.params, from, to]),
      };
      const total = async (view: string) => (await tickets.loadRegister({ ...context, query: { ...context.query, view: view as never } }, view as never, 100)).page.total;
      agree("tickets raised", sql.raised, { kpi: overview.now.raised, register: await total("raised"), export: await exportRows("tickets", c.who, { ...raw, view: "raised" }, "register") });
      agree("tickets overdue", sql.overdue, { kpi: overview.overdueNow, register: await total("overdue"), export: await exportRows("tickets", c.who, raw, "overdue") });
      agree("tickets closed", sql.closed, { kpi: overview.closedByDate, register: await total("closed"), export: await exportRows("tickets", c.who, { ...raw, view: "closed" }, "register") });
      if (c.scope === "TEAM") expect(sql).toEqual({ raised: 6, overdue: 3, closed: 3 });
      if (c.scope === "ORGANISATION") expect(sql.raised).toBeGreaterThanOrEqual(20);
    });
  }
});

describe("Executive: the module figures it shows, and Management Attention", () => {
  for (const c of CASES) {
    it(c.label, async () => {
      const raw = { scope: c.scope, period: PERIOD };
      const context = await executive.executiveContext(viewerOf(c.who), raw);
      expect(context.scope.kind).toBe(c.scope);
      const overview = await executive.loadExecutiveOverview(context);
      const own = await tasks.loadOverview(await tasks.taskBoardContext(viewerOf(c.who), raw));
      // Executive never works a figure out a second time: it is the module's own.
      expect({ open: overview.tasks!.open, overdue: overview.tasks!.now.overdue }).toEqual({ open: own.open, overdue: own.now.overdue });
      const ownApprovals = await approvals.loadOverview(await approvals.approvalContext(viewerOf(c.who), raw));
      expect(overview.approvals!.overview.now.openRequests).toBe(ownApprovals.now.openRequests);
      // Management Attention, Tasks: open tasks past due, owned (assigned) in the scope; not a meeting's or a ticket's task, not in a project.
      const scope = c.scope === "DEPARTMENT" ? inScope(c, "a.department_id") : inScope(c, "t.assignee_id");
      const params = c.scope === "DEPARTMENT" ? [[s.dept.d]] : scope.params;
      const tasksSql = await count(
        `SELECT COUNT(*) AS n FROM tasks t JOIN users a ON a.id = t.assignee_id
         WHERE t.deleted_at IS NULL AND t.archived_at IS NULL AND t.status IN ('OPEN', 'IN_PROGRESS', 'BLOCKED') AND t.due_at < UTC_TIMESTAMP()
           AND t.meeting_id IS NULL AND NOT EXISTS (SELECT 1 FROM meeting_actions ma WHERE ma.task_id = t.id)
           AND t.ticket_id IS NULL AND NOT EXISTS (SELECT 1 FROM tickets k WHERE k.task_id = t.id)
           AND NOT EXISTS (SELECT 1 FROM task_projects tp WHERE tp.task_id IN (t.id, COALESCE(t.root_task_id, t.id)))${scope.sql}`,
        params,
      );
      // Approvals: pending steps past due, owned by the approver in the scope (+ any active delegate's copy).
      const approver = c.scope === "DEPARTMENT" ? inScope(c, "ap.department_id") : inScope(c, "t.approver_id");
      const approvalsSql = await count(
        `SELECT COUNT(*) AS n FROM approval_tasks t JOIN approval_requests r ON r.id = t.request_id JOIN users ap ON ap.id = t.approver_id
         WHERE t.status = 'PENDING' AND t.task_type = 'APPROVAL' AND t.due_at < UTC_TIMESTAMP() AND r.status = 'IN_PROGRESS' AND r.deleted_at IS NULL AND r.archived_at IS NULL${approver.sql}`,
        c.scope === "DEPARTMENT" ? [[s.dept.d]] : approver.params,
      );
      const delegates = await count("SELECT COUNT(*) AS n FROM delegations WHERE ended_at IS NULL AND ? BETWEEN starts_on AND ends_on", [indiaToday(new Date())]);
      const attention = await executive.loadAttention(context, 5000, 1);
      agree("attention tasks", tasksSql, { kpi: attention.all.byModule.TASKS, register: (await executive.loadAttention(await executive.executiveContext(viewerOf(c.who), { ...raw, amod: "TASKS" }), 5000, 1)).shown });
      if (delegates === 0) expect(attention.all.byModule.APPROVALS, "attention approvals").toBe(approvalsSql);
      agree("attention register", attention.all.total, { register: attention.shown, export: await exportRows("executive", c.who, raw, "attention") });
      if (c.scope === "TEAM") expect({ tasks: tasksSql, approvals: approvalsSql }).toEqual({ tasks: 3, approvals: 0 }); // the steps are the neutral approver's
      if (c.scope === "ORGANISATION") expect(approvalsSql).toBeGreaterThanOrEqual(9);
    });
  }
});

describe("People & Departments: the people in scope and their figures", () => {
  for (const c of CASES.slice(1)) {
    it(c.label, async () => {
      const raw = { scope: c.scope, period: PERIOD };
      const context = await people.peopleContext(viewerOf(c.who), raw);
      const rows = await people.loadPeopleRows(context);
      const ids = new Set([s.p[c.who].id, ...c.ids()!]);
      const inScopePeople = c.scope === "DEPARTMENT" ? await count("SELECT COUNT(*) AS n FROM users WHERE department_id = ? OR id = ?", [s.dept.d, s.p[c.who].id]) : ids.size;
      agree("people in scope", inScopePeople, { kpi: rows.length, register: (await people.loadPeopleRegister(context)).page.total, export: await exportRows("people", c.who, raw, "register") });
      expect(new Set(rows.map((row) => row.id))).toEqual(ids);
      const overdue = await count("SELECT COUNT(*) AS n FROM tasks t WHERE t.deleted_at IS NULL AND t.status IN ('OPEN', 'IN_PROGRESS', 'BLOCKED') AND t.due_at < UTC_TIMESTAMP() AND t.assignee_id IN (?)", [[...ids]]);
      agree("people: tasks overdue (sum)", overdue, { kpi: rows.reduce((sum, row) => sum + row.figures.tasksOverdue, 0) });
      const raised = await count("SELECT COUNT(*) AS n FROM approval_requests r WHERE r.deleted_at IS NULL AND r.requester_id IN (?) AND DATE(DATE_ADD(r.submitted_at, INTERVAL 330 MINUTE)) BETWEEN ? AND ?", [[...ids], context.period.from, context.period.to]);
      agree("people: requests raised (sum)", raised, { kpi: rows.reduce((sum, row) => sum + row.figures.raised, 0) });
    });
  }

  it("Whole organisation: the people's overdue tasks add up to the Task Analytics overdue", async () => {
    const raw = { scope: "ORGANISATION", period: PERIOD };
    const rows = await people.loadPeopleRows(await people.peopleContext(viewerOf("itadmin"), raw));
    const own = await tasks.loadOverview(await tasks.taskBoardContext(viewerOf("itadmin"), raw));
    const sql = await count("SELECT COUNT(*) AS n FROM tasks t JOIN users u ON u.id = t.assignee_id WHERE t.deleted_at IS NULL AND t.status IN ('OPEN', 'IN_PROGRESS', 'BLOCKED') AND t.due_at < UTC_TIMESTAMP() AND u.is_break_glass = FALSE");
    agree("people (org): tasks overdue", sql, { kpi: rows.reduce((sum, row) => sum + row.figures.tasksOverdue, 0) });
    expect(own.now.overdue).toBeGreaterThanOrEqual(sql);
  });
});

describe("SLA & Compliance: tasks overdue / late / on time; the Breach Register", () => {
  for (const c of CASES) {
    it(c.label, async () => {
      const raw = { scope: c.scope, period: PERIOD };
      const context = await sla.slaContext(viewerOf(c.who), raw);
      const counts = await sla.loadSlaCounts(context);
      const scope = c.scope === "DEPARTMENT" ? inScope(c, "a.department_id") : inScope(c, "t.assignee_id");
      const params = c.scope === "DEPARTMENT" ? [[s.dept.d]] : scope.params;
      const T = `FROM tasks t JOIN users a ON a.id = t.assignee_id WHERE t.deleted_at IS NULL${scope.sql}`;
      const overdue = await count(`SELECT COUNT(*) AS n ${T} AND t.status IN ('OPEN', 'IN_PROGRESS', 'BLOCKED') AND t.due_at < UTC_TIMESTAMP()`, params);
      const done = `${T} AND t.status = 'COMPLETED' AND t.completed_at >= ? AND t.completed_at < ? AND t.due_at IS NOT NULL`;
      const late = await count(`SELECT COUNT(*) AS n ${done} AND t.completed_at > t.due_at`, [...params, istStart(context.period.from), istEnd(context.period.to)]);
      const onTime = await count(`SELECT COUNT(*) AS n ${done} AND t.completed_at <= t.due_at`, [...params, istStart(context.period.from), istEnd(context.period.to)]);
      agree("sla tasks overdue", overdue, { kpi: counts.tasks!.counts.OVERDUE, register: (await sla.loadBreachRegister(await sla.slaContext(viewerOf(c.who), { ...raw, smod: "tasks", view: "overdue" }), 5000, 1)).page.total });
      agree("sla tasks late", late, { kpi: counts.tasks!.counts.LATE, register: (await sla.loadBreachRegister(await sla.slaContext(viewerOf(c.who), { ...raw, smod: "tasks", view: "late" }), 5000, 1)).page.total });
      agree("sla tasks on time", onTime, { kpi: counts.tasks!.counts.WITHIN });
      const breached = await sla.loadBreachRegister(context, 5000, 1);
      agree("sla breach register", breached.page.total, { export: await exportRows("sla", c.who, raw, "breaches"), reportCentre: c.who === "itadmin" ? (await runReport("sla_breaches", cleanQuery(raw), viewerOf(c.who)))!.result.rows.length : breached.page.total });
      if (c.scope === "TEAM") expect({ overdue, late, onTime }).toEqual({ overdue: 6, late: 1, onTime: 3 }); // "task done" 10 h before its due time; leaf's "task late" 50 h after
    });
  }
});

describe("Trends: this India month's tasks created and requests raised", () => {
  for (const c of CASES) {
    it(c.label, async () => {
      const raw = { scope: c.scope, period: PERIOD };
      const context = await trends.trendsContext(viewerOf(c.who), raw);
      const history = await trends.loadHistory(context, 12);
      const month = indiaToday(new Date()).slice(0, 7);
      const point = (key: string) => history.series.find((item) => item.key === key)!.created.find((item) => item.month === month)!.value;
      const task = c.scope === "DEPARTMENT" ? inScope(c, "a.department_id") : inScope(c, "t.assignee_id");
      const tasksSql = await count(
        `SELECT COUNT(*) AS n FROM tasks t JOIN users a ON a.id = t.assignee_id WHERE t.deleted_at IS NULL AND DATE_FORMAT(DATE_ADD(t.created_at, INTERVAL 330 MINUTE), '%Y-%m') = ?${task.sql}`,
        [month, ...(c.scope === "DEPARTMENT" ? [[s.dept.d]] : task.params)],
      );
      const request = c.scope === "DEPARTMENT" ? inScope(c, "rq.department_id") : inScope(c, "r.requester_id");
      const requestsSql = await count(
        `SELECT COUNT(*) AS n FROM approval_requests r JOIN users rq ON rq.id = r.requester_id WHERE r.deleted_at IS NULL AND DATE_FORMAT(DATE_ADD(r.submitted_at, INTERVAL 330 MINUTE), '%Y-%m') = ?${request.sql}`,
        [month, ...(c.scope === "DEPARTMENT" ? [[s.dept.d]] : request.params)],
      );
      agree("trends tasks created (this month)", tasksSql, { kpi: point("tasks") ?? -1 });
      agree("trends requests raised (this month)", requestsSql, { kpi: point("approvals") ?? -1 });
      // The export's rows are the history's months.
      expect(await exportRows("trends", c.who, { ...raw, months: "12" }, "monthly")).toBe(history.months.length);
    });
  }
});

describe("Data Quality (IT): open issues", () => {
  it("open = independent SQL = the Issue Register = the export = the Report Centre", async () => {
    await qualityService.runChecksNow(viewerOf("itadmin"));
    const context = await quality.qualityContext(viewerOf("itadmin"), { period: PERIOD });
    const overview = (await quality.loadQualityOverview(context))!;
    const open = await count("SELECT COUNT(*) AS n FROM dq_issues WHERE status IN ('OPEN', 'REOPENED')");
    const register = (await quality.loadIssueRegister(context, 5000, 1)).page.total;
    const report = (await runReport("dq_issues", cleanQuery({ period: PERIOD }), viewerOf("itadmin")))!.result.rows.length;
    agree("quality open issues", open, { kpi: overview.totals.open, register, export: await exportRows("quality", "itadmin", {}, "issues"), reportCentre: report });
    expect(overview.totals.registered).toBe(await count("SELECT COUNT(*) AS n FROM dq_issues"));
    expect(open, "the checks found something to compare").toBeGreaterThan(0);
  });
});

describe("Admin Intelligence (Whole organisation): Summary, Dashboards, Workload, AI", () => {
  it("Summary: open requests and overdue approvals = SQL = the overdue register = the export", async () => {
    const context = await admin.adminContext("summary", { period: PERIOD });
    const { data, overdue } = await admin.loadSummary(context);
    const open = await count("SELECT COUNT(*) AS n FROM approval_requests r WHERE r.deleted_at IS NULL AND r.status IN ('IN_PROGRESS', 'ON_HOLD', 'CHANGES_REQUIRED')");
    expect(data.totals.open, "summary open").toBe(open);
    const register = (await approvals.loadRegister(await approvals.approvalContext(viewerOf("itadmin"), { scope: "ORGANISATION", tab: "register", view: "open" }))).page.total;
    expect(register, "the Request Register's open view").toBe(open);
    const overdueSql = await count(
      "SELECT COUNT(DISTINCT r.id) AS n FROM approval_requests r JOIN approval_tasks t ON t.request_id = r.id WHERE r.deleted_at IS NULL AND r.status = 'IN_PROGRESS' AND t.status = 'PENDING' AND t.due_at < UTC_TIMESTAMP()",
    );
    agree("summary overdue approvals", overdueSql, { kpi: data.totals.overdue, register: overdue.page.total, export: (await buildAdminExport("summary", { period: PERIOD }, "overdue")).rows.length });
  });

  it("Utilisation (this financial year): this approval type's raised = SQL = the Request Register with the type", async () => {
    const context = await admin.adminContext("utilisation", { type: String(s.workflowId) });
    const row = (await admin.loadUtilisationTab(context)).rows.find((item) => item.workflowId === s.workflowId)!;
    const sql = await count(
      "SELECT COUNT(*) AS n FROM approval_requests r JOIN workflow_versions v ON v.id = r.workflow_version_id WHERE v.workflow_id = ? AND r.deleted_at IS NULL AND DATE(DATE_ADD(r.submitted_at, INTERVAL 330 MINUTE)) BETWEEN ? AND ?",
      [s.workflowId, context.period!.from, context.period!.to],
    );
    const register = (await approvals.loadRegister(await approvals.approvalContext(viewerOf("itadmin"), { scope: "ORGANISATION", period: "this_fy", type: String(s.workflowId), tab: "register", view: "raised" }))).page.total;
    agree("utilisation raised", sql, { kpi: row.raised, register });
    expect(sql).toBe(10);
    expect((await buildAdminExport("utilisation", { type: String(s.workflowId) }, "table")).rows.length).toBe((await admin.loadUtilisationTab(context)).rows.length);
  });

  it("Workload (now): every pending approval step = SQL; the people rows = the export", async () => {
    const context = await admin.adminContext("workload", {});
    const workload = await admin.loadWorkloadTab(context);
    const sql = await count("SELECT COUNT(*) AS n FROM approval_tasks t JOIN approval_requests r ON r.id = t.request_id WHERE t.status = 'PENDING' AND r.status IN ('IN_PROGRESS', 'ON_HOLD') AND r.deleted_at IS NULL");
    agree("workload pending steps", sql, { kpi: workload.summary.total, sumOfPeople: workload.people.reduce((sum, row) => sum + row.pending, 0) });
    expect((await buildAdminExport("workload", {}, "people")).rows.length).toBe(workload.people.length);
    expect(workload.people.find((row) => row.approverId === s.approver.id)?.pending).toBe(9);
  });

  it("AI Analytics (today): questions, people who asked = SQL = the AI users register = the export", async () => {
    const context = await admin.adminContext("ai", { period: "today" });
    const data = await admin.loadAiTab(context);
    const range = [istStart(context.period!.from), istEnd(context.period!.to)];
    const questions = await count("SELECT COUNT(*) AS n FROM ai_messages m WHERE m.role = 'user' AND m.created_at >= ? AND m.created_at < ?", range);
    const askers = await count("SELECT COUNT(DISTINCT c.owner_user_id) AS n FROM ai_messages m JOIN ai_conversations c ON c.id = m.conversation_id WHERE m.role = 'user' AND m.created_at >= ? AND m.created_at < ?", range);
    agree("ai questions", questions, { kpi: data.totals.questions });
    agree("ai askers", askers, { kpi: data.totals.askers, register: data.people.page.total, export: (await buildAdminExport("ai", { period: "today" }, "people")).rows.length });
    expect(questions).toBeGreaterThanOrEqual(3);
  });
});
