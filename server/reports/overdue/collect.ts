import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { TASK_STATUS_LABEL } from "@/server/modules/task-rules";
import { TICKET_STATUS_LABEL } from "@/server/tickets/rules";
import { STATUS_LABEL as MEETING_STATUS_LABEL } from "@/server/meetings/rules";
import { loadWorkingCalendar } from "@/lib/db/repositories/calendar.repository";
import { getNumberSetting } from "@/server/settings/values";
import { indiaDay, SENT_BACK_DAYS_DEFAULT, sentBackIsOverdue, sentBackRespondBy, type OverdueItem } from "@/server/reports/overdue/model";

// v1.100.0 (D-521, D-522): every overdue record in the CMS, read from the
// real fields (owner's brief §12: "do not invent fields"), each with the CMS
// user IDs it belongs to. `userIds` narrows the read to some people (the
// preview, the personal page); the daily run reads everyone once.
//
// Field mapping (recorded in D-521):
//   My Approvals   approval_tasks: approver_id = the person, status PENDING,
//                  task_type APPROVAL (WORK steps are tasks in Task Management),
//                  due_at passed; approval_requests IN_PROGRESS, not deleted (bin)
//                  or archived. The requester is never the owner. An active
//                  delegate of the approver gets it too, marked "as delegate".
//   Tasks          tasks.assignee_id, due_at passed, OPEN / IN_PROGRESS /
//                  BLOCKED, not deleted / archived; not a meeting action, not a
//                  ticket's task, not in a project (those are elsewhere).
//   Projects       the same tasks whose task (or top-level task) is in a live
//                  project (task_projects; project not deleted or archived),
//                  one table per project.
//   Tickets        tickets.assignee_id; due = Target date (due_at), else the end
//                  of the Required date's India day (ticketDue); status NEW /
//                  ASSIGNED / IN_PROGRESS / REOPENED (AWAITING_CONFIRMATION is
//                  done by IT, v1.98); not deleted / archived.
//   Meetings A     Pending MOM actions: the action item's task (meeting_actions
//                  .task_id / tasks.meeting_id) assigned to the person, due_at
//                  passed, not completed / cancelled; meeting not cancelled.
//   Meetings B     Overdue meeting schedule: meetings still SCHEDULED (MOM never
//                  entered = not conducted) whose scheduled end passed; to the
//                  Coordinator (organiser) and the Meeting Owner. Participants
//                  are never owners. A rescheduled meeting has its new time.
//   Meetings C     Missed follow-ups: open points (meeting_open_points) OPEN with
//                  owner_id = the person and review_on before today; one carried
//                  forward to a follow-up meeting counts only in its latest copy.
//   Sent Back      v1.113.0 (D-660, D-661): approval_requests CHANGES_REQUIRED
//                  (an approver asked for changes; now with the requester), not
//                  binned or archived; owner = the requester. Sent back = the
//                  request's state (changesRequested: at, by, step), else its
//                  latest CHANGES_REQUESTED step; a request the requester
//                  recalled themselves (by = requester) is not listed. Due =
//                  the respond-by India day (sentBackRespondBy: N working days
//                  after the day sent back); listed after that day. v1.127.0
//                  (D-766): the respond-by date and time the approver chose,
//                  when there is one; listed once it has passed. The
//                  requester's "Make changes" task (D-765) is this same item,
//                  so it is not listed again under Tasks.
// Anything in the Super Admin bin (deleted_at) is left out everywhere.

type Row = RowDataPacket & Record<string, unknown>;
const num = (value: unknown) => Number(value);
const str = (value: unknown) => (value === null || value === undefined ? "" : String(value));
const date = (value: unknown) => (value instanceof Date ? value : new Date(String(value)));
const OPEN_TASK = "t.status IN ('OPEN', 'IN_PROGRESS', 'BLOCKED') AND t.deleted_at IS NULL AND t.archived_at IS NULL";
const MEETING_TASK = "(t.meeting_id IS NOT NULL OR EXISTS (SELECT 1 FROM meeting_actions mx WHERE mx.task_id = t.id))";

function scope(column: string, userIds: readonly number[] | null): { sql: string; params: unknown[] } {
  if (!userIds) return { sql: "", params: [] };
  return userIds.length ? { sql: ` AND ${column} IN (?)`, params: [[...userIds]] } : { sql: " AND FALSE", params: [] };
}

export interface CollectOptions {
  // v1.113.0 (D-662): Executive → Management Attention reads without the Sent Back section.
  sentBack?: boolean;
  sentBackDays?: number; // the setting, read when not given
}

export async function collectOverdue(now: Date, userIds: readonly number[] | null = null, db: Queryable = getDbPool(), options: CollectOptions = {}): Promise<OverdueItem[]> {
  const items: OverdueItem[] = [];
  const today = indiaDay(now);
  if (options.sentBack !== false) items.push(...(await collectSentBack(now, userIds, db, options.sentBackDays)));

  // ---- My Approvals (with active delegates) ---------------------------------
  const [delegations] = await db.query<Row[]>("SELECT user_id, delegate_id FROM delegations WHERE delegate_id IS NOT NULL AND ended_at IS NULL AND ? BETWEEN starts_on AND ends_on", [today]);
  const delegatesOf = new Map<number, number[]>();
  for (const row of delegations) delegatesOf.set(num(row.user_id), [...(delegatesOf.get(num(row.user_id)) ?? []), num(row.delegate_id)]);
  const approverScope = userIds ? [...new Set([...userIds, ...delegations.filter((row) => userIds.includes(num(row.delegate_id))).map((row) => num(row.user_id))])] : null;
  const a = scope("at.approver_id", approverScope);
  const [approvals] = await db.query<Row[]>(
    `SELECT at.id, at.node_label, at.approver_id, at.due_at, at.created_at, r.id AS request_id, r.request_no, r.title, ru.name AS raised_by, d.name AS department, au.name AS approver_name
     FROM approval_tasks at
     JOIN approval_requests r ON r.id = at.request_id
     JOIN users ru ON ru.id = r.requester_id
     LEFT JOIN departments d ON d.id = ru.department_id
     JOIN users au ON au.id = at.approver_id
     WHERE at.status = 'PENDING' AND at.task_type = 'APPROVAL' AND at.due_at IS NOT NULL AND at.due_at < ?
       AND r.status = 'IN_PROGRESS' AND r.deleted_at IS NULL AND r.archived_at IS NULL${a.sql}
     ORDER BY at.due_at, at.id`,
    [now, ...a.params],
  );
  for (const row of approvals) {
    const approverId = num(row.approver_id);
    const base = {
      module: "APPROVALS" as const,
      ref: str(row.request_no),
      title: str(row.title),
      dueAt: date(row.due_at),
      path: `/users/requests/${num(row.request_id)}`,
      status: "Pending",
      raisedBy: str(row.raised_by),
      department: row.department ? str(row.department) : null,
      approver: str(row.approver_name),
      level: str(row.node_label),
      createdAt: date(row.created_at),
    };
    items.push({ ...base, key: `APPROVAL:${num(row.id)}`, ownerIds: [approverId] });
    // A delegate's copy is its own record in their report (key per delegate), never the approver's.
    for (const delegateId of delegatesOf.get(approverId) ?? []) {
      if (delegateId === approverId) continue;
      items.push({ ...base, key: `APPROVAL:${num(row.id)}:d${delegateId}`, ownerIds: [delegateId], delegateFor: { userId: approverId, name: str(row.approver_name) } });
    }
  }

  // ---- Tasks and project tasks -----------------------------------------------
  const t = scope("t.assignee_id", userIds);
  const [tasks] = await db.query<Row[]>(
    `SELECT t.id, t.task_no, t.title, t.priority, t.status, t.assignee_id, t.due_at, t.created_at, au.name AS assignee_name, cd.name AS department,
            (SELECT p.id FROM task_projects tp JOIN projects p ON p.id = tp.project_id AND p.deleted_at IS NULL AND p.archived_at IS NULL
              WHERE tp.task_id IN (t.id, COALESCE(t.root_task_id, t.id)) ORDER BY tp.task_id = t.id DESC, p.name, p.id LIMIT 1) AS project_id,
            (SELECT p.name FROM task_projects tp JOIN projects p ON p.id = tp.project_id AND p.deleted_at IS NULL AND p.archived_at IS NULL
              WHERE tp.task_id IN (t.id, COALESCE(t.root_task_id, t.id)) ORDER BY tp.task_id = t.id DESC, p.name, p.id LIMIT 1) AS project_name,
            EXISTS (SELECT 1 FROM task_projects xp WHERE xp.task_id IN (t.id, COALESCE(t.root_task_id, t.id))) AS in_any_project
     FROM tasks t
     JOIN users au ON au.id = t.assignee_id
     JOIN users cu ON cu.id = t.created_by
     LEFT JOIN departments cd ON cd.id = cu.department_id
     WHERE ${OPEN_TASK} AND t.due_at IS NOT NULL AND t.due_at < ?
       AND NOT ${MEETING_TASK}
       AND JSON_EXTRACT(t.form_data_json, '$.__approvalChanges') IS NULL
       AND t.ticket_id IS NULL AND NOT EXISTS (SELECT 1 FROM tickets tk WHERE tk.task_id = t.id)${t.sql}
     ORDER BY t.due_at, t.id`,
    [now, ...t.params],
  );
  for (const row of tasks) {
    const projectId = row.project_id === null || row.project_id === undefined ? null : num(row.project_id);
    // A task only in deleted or archived projects is left out (its project is closed).
    if (projectId === null && num(row.in_any_project) === 1) continue;
    items.push({
      key: `TASK:${num(row.id)}`,
      module: projectId === null ? "TASKS" : "PROJECTS",
      ownerIds: [num(row.assignee_id)],
      ref: str(row.task_no),
      title: str(row.title),
      dueAt: date(row.due_at),
      path: `/users/tasks/${num(row.id)}`,
      priority: str(row.priority),
      status: TASK_STATUS_LABEL[str(row.status) as keyof typeof TASK_STATUS_LABEL] ?? str(row.status),
      department: row.department ? str(row.department) : null,
      assignee: str(row.assignee_name),
      project: projectId === null ? null : { id: projectId, name: str(row.project_name) },
      createdAt: date(row.created_at),
    });
  }

  // ---- Tickets -----------------------------------------------------------------
  const k = scope("tk.assignee_id", userIds);
  // ticketDue: the Target date (due_at) wins; else the end of the Required date's India day (18:29:59 UTC).
  const [tickets] = await db.query<Row[]>(
    `SELECT tk.id, tk.ticket_no, tk.title, tk.priority, tk.status, tk.assignee_id, tk.due_at, tk.submitted_at, DATE_FORMAT(tk.required_on, '%Y-%m-%d') AS required_on,
            au.name AS assignee_name, c.name AS category
     FROM tickets tk
     JOIN users au ON au.id = tk.assignee_id
     JOIN ticket_categories c ON c.id = tk.category_id
     WHERE tk.status IN ('NEW', 'ASSIGNED', 'IN_PROGRESS', 'REOPENED') AND tk.deleted_at IS NULL AND tk.archived_at IS NULL
       AND COALESCE(tk.due_at, TIMESTAMP(tk.required_on, '18:29:59')) < ?${k.sql}
     ORDER BY COALESCE(tk.due_at, TIMESTAMP(tk.required_on, '18:29:59')), tk.id`,
    [now, ...k.params],
  );
  for (const row of tickets) {
    const byRequiredDay = !row.due_at;
    items.push({
      key: `TICKET:${num(row.id)}`,
      module: "TICKETS",
      ownerIds: [num(row.assignee_id)],
      ref: str(row.ticket_no),
      title: str(row.title),
      dueAt: byRequiredDay ? new Date(`${str(row.required_on)}T00:00:00Z`) : date(row.due_at),
      dueIsDay: byRequiredDay,
      path: `/users/tickets/${num(row.id)}`,
      priority: str(row.priority),
      status: TICKET_STATUS_LABEL[str(row.status) as keyof typeof TICKET_STATUS_LABEL] ?? str(row.status),
      assignee: str(row.assignee_name),
      category: str(row.category),
      createdAt: date(row.submitted_at),
    });
  }

  // ---- Meetings A: pending MOM actions -------------------------------------------
  const [actions] = await db.query<Row[]>(
    `SELECT t.id, t.task_no, t.title, t.status, t.assignee_id, t.due_at, t.created_at, au.name AS assignee_name, m.id AS meeting_id, m.meeting_no, m.title AS meeting_title
     FROM tasks t
     JOIN users au ON au.id = t.assignee_id
     JOIN meetings m ON m.id = COALESCE((SELECT ma.meeting_id FROM meeting_actions ma WHERE ma.task_id = t.id ORDER BY ma.id DESC LIMIT 1), t.meeting_id)
     WHERE ${OPEN_TASK} AND ${MEETING_TASK} AND t.due_at IS NOT NULL AND t.due_at < ?
       AND m.deleted_at IS NULL AND m.status <> 'CANCELLED'${t.sql}
     ORDER BY t.due_at, t.id`,
    [now, ...t.params],
  );
  for (const row of actions) {
    items.push({
      key: `TASK:${num(row.id)}`,
      module: "MEETINGS",
      part: "MOM_ACTIONS",
      ownerIds: [num(row.assignee_id)],
      ref: str(row.task_no),
      title: str(row.title),
      dueAt: date(row.due_at),
      path: `/users/tasks/${num(row.id)}`,
      status: TASK_STATUS_LABEL[str(row.status) as keyof typeof TASK_STATUS_LABEL] ?? str(row.status),
      assignee: str(row.assignee_name),
      meeting: { no: str(row.meeting_no), title: str(row.meeting_title) },
      createdAt: date(row.created_at),
      meetingId: num(row.meeting_id),
    });
  }

  // ---- Meetings B: overdue meeting schedule ------------------------------------------
  const b = userIds ? (userIds.length ? { sql: " AND (m.coordinator_id IN (?) OR m.owner_id IN (?))", params: [[...userIds], [...userIds]] } : { sql: " AND FALSE", params: [] }) : { sql: "", params: [] };
  const [schedules] = await db.query<Row[]>(
    `SELECT m.id, m.meeting_no, m.title, m.status, m.scheduled_start, m.scheduled_end, m.created_at, m.owner_id, m.coordinator_id, ou.name AS owner_name
     FROM meetings m JOIN users ou ON ou.id = m.owner_id
     WHERE m.status = 'SCHEDULED' AND m.deleted_at IS NULL AND m.scheduled_end < ?${b.sql}
     ORDER BY m.scheduled_end, m.id`,
    [now, ...b.params],
  );
  for (const row of schedules) {
    items.push({
      key: `MEETING:${num(row.id)}`,
      module: "MEETINGS",
      part: "SCHEDULE",
      ownerIds: [...new Set([num(row.coordinator_id), num(row.owner_id)])],
      ref: str(row.meeting_no),
      title: str(row.title),
      dueAt: date(row.scheduled_end),
      start: date(row.scheduled_start),
      end: date(row.scheduled_end),
      path: `/users/meetings/${num(row.id)}`,
      status: MEETING_STATUS_LABEL[str(row.status) as keyof typeof MEETING_STATUS_LABEL] ?? str(row.status),
      meetingOwner: str(row.owner_name),
      meeting: { no: str(row.meeting_no), title: str(row.title) },
      createdAt: date(row.created_at),
      meetingId: num(row.id),
    });
  }

  // ---- Meetings C: missed follow-ups (open points) ---------------------------------------
  const c = scope("op.owner_id", userIds);
  const [points] = await db.query<Row[]>(
    `SELECT op.id, op.text, m.scheduled_start AS created_at, DATE_FORMAT(op.review_on, '%Y-%m-%d') AS review_on, op.owner_id, u.name AS owner_name, m.id AS meeting_id, m.meeting_no, m.title AS meeting_title
     FROM meeting_open_points op
     JOIN meetings m ON m.id = op.meeting_id
     JOIN users u ON u.id = op.owner_id
     WHERE op.status = 'OPEN' AND op.owner_id IS NOT NULL AND op.review_on IS NOT NULL AND op.review_on < ?
       AND m.deleted_at IS NULL AND m.status <> 'CANCELLED'
       AND NOT EXISTS (SELECT 1 FROM meeting_open_points nx WHERE nx.carried_from_id = op.id)${c.sql}
     ORDER BY op.review_on, op.id`,
    [today, ...c.params],
  );
  for (const row of points) {
    items.push({
      key: `POINT:${num(row.id)}`,
      module: "MEETINGS",
      part: "FOLLOW_UPS",
      ownerIds: [num(row.owner_id)],
      ref: str(row.meeting_no),
      title: str(row.text),
      dueAt: new Date(`${str(row.review_on)}T00:00:00Z`),
      dueIsDay: true,
      path: `/users/meetings/${num(row.meeting_id)}`,
      status: "Open",
      assignee: str(row.owner_name),
      meeting: { no: str(row.meeting_no), title: str(row.meeting_title) },
      createdAt: date(row.created_at),
      meetingId: num(row.meeting_id),
    });
  }
  return items;
}

// ---- Sent back for changes (v1.113.0, D-660, D-661) ---------------------------------------
export async function collectSentBack(now: Date, userIds: readonly number[] | null, db: Queryable = getDbPool(), days?: number): Promise<OverdueItem[]> {
  const s = scope("r.requester_id", userIds);
  const [rows] = await db.query<Row[]>(
    `SELECT r.id, r.request_no, r.title, r.requester_id, r.submitted_at,
            JSON_UNQUOTE(JSON_EXTRACT(r.state_json, '$.changesRequested.at')) AS state_at,
            JSON_EXTRACT(r.state_json, '$.changesRequested.by') AS state_by,
            JSON_UNQUOTE(JSON_EXTRACT(r.state_json, '$.changesRequested.nodeId')) AS state_node,
            JSON_UNQUOTE(JSON_EXTRACT(r.state_json, '$.changesRequested.respondBy')) AS state_respond_by,
            lt.decided_at AS task_at, COALESCE(lt.decided_by, lt.approver_id) AS task_by, lt.node_id AS task_node
     FROM approval_requests r
     LEFT JOIN approval_tasks lt ON lt.id = (SELECT x.id FROM approval_tasks x WHERE x.request_id = r.id AND x.status = 'CHANGES_REQUESTED' ORDER BY x.decided_at DESC, x.id DESC LIMIT 1)
     WHERE r.status = 'CHANGES_REQUIRED' AND r.deleted_at IS NULL AND r.archived_at IS NULL${s.sql}
     ORDER BY r.id`,
    [...s.params],
  );
  if (rows.length === 0) return [];
  const facts = rows
    .map((row) => {
      const stateAt = row.state_at ? new Date(str(row.state_at)) : null;
      const at = stateAt && !Number.isNaN(stateAt.getTime()) ? stateAt : row.task_at ? date(row.task_at) : null;
      const by = row.state_by !== null && row.state_by !== undefined && stateAt ? num(row.state_by) : row.task_by ? num(row.task_by) : null;
      const node = (stateAt ? str(row.state_node) : "") || str(row.task_node);
      return { row, at, by, node };
    })
    // A request the requester recalled to edit (by = themselves) is not "sent back".
    .filter((fact): fact is typeof fact & { at: Date } => fact.at !== null && !Number.isNaN(fact.at.getTime()) && fact.by !== num(fact.row.requester_id));
  if (facts.length === 0) return [];
  const n = days ?? (await getNumberSetting("general.overdue_report_sent_back_days").catch(() => SENT_BACK_DAYS_DEFAULT));
  const since = facts.reduce((min, fact) => (indiaDay(fact.at) < min ? indiaDay(fact.at) : min), indiaDay(now));
  const calendar = await loadWorkingCalendar(db, since);
  // v1.127.0 (D-766): the respond-by date and time the approver chose is the deadline (overdue once it has passed);
  // a request sent back before v1.127.0 keeps the day worked out as before.
  const chosen = (fact: (typeof facts)[number]) => {
    const value = fact.row.state_respond_by ? new Date(str(fact.row.state_respond_by)) : null;
    return value && !Number.isNaN(value.getTime()) ? value : null;
  };
  const due = facts
    .map((fact) => ({ ...fact, respondBy: sentBackRespondBy(fact.at, n, calendar), respondAt: chosen(fact) }))
    .filter((fact) => (fact.respondAt ? now.getTime() > fact.respondAt.getTime() : sentBackIsOverdue(fact.respondBy, now)));
  if (due.length === 0) return [];
  const ids = [...new Set(due.map((fact) => fact.by).filter((id): id is number => id !== null))];
  const names = new Map<number, string>();
  if (ids.length) {
    const [people] = await db.query<Row[]>("SELECT id, name FROM users WHERE id IN (?)", [ids]);
    for (const person of people) names.set(num(person.id), str(person.name));
  }
  const requestIds = due.map((fact) => num(fact.row.id));
  const [steps] = await db.query<Row[]>("SELECT request_id, node_id, node_label FROM approval_tasks WHERE request_id IN (?) ORDER BY id", [requestIds]);
  const labels = new Map<string, string>();
  for (const step of steps) labels.set(`${num(step.request_id)}:${str(step.node_id)}`, str(step.node_label));
  return due.map((fact) => ({
    key: `SENT_BACK:${num(fact.row.id)}`,
    module: "SENT_BACK" as const,
    ownerIds: [num(fact.row.requester_id)],
    ref: str(fact.row.request_no),
    title: str(fact.row.title),
    dueAt: fact.respondAt ?? new Date(`${fact.respondBy}T00:00:00Z`),
    dueIsDay: !fact.respondAt,
    path: `/users/requests/${num(fact.row.id)}`,
    status: "Changes required",
    level: labels.get(`${num(fact.row.id)}:${fact.node}`) ?? "-",
    sentBackAt: fact.at,
    sentBackBy: fact.by !== null ? (names.get(fact.by) ?? "-") : "-",
    createdAt: fact.at,
  }));
}
