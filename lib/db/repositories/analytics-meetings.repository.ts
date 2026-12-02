import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { likeEscape } from "@/server/search/filters";
import { meetingScopeSql, type MeetingAnalyticsScope } from "@/lib/db/repositories/meeting-analytics.repository";
import { actionState, type FollowUpState, type MeetingStatus } from "@/server/meetings/rules";
import type { ActionRegisterSort, ActionView, MeetingRegisterSort, MeetingTick, MeetingView, OwnerRegisterSort } from "@/server/analytics/modules/meetings/spec";

// v1.103.0 (D-562, D-563; owner's Analytics brief §7 "05 Meeting Analytics";
// Stage 1 audit bug 9): the SQL of Meeting Analytics. The figures the v1.52.0
// board worked out in its UI file (MeetingBoard.figuresOf) are SQL aggregates
// here, over ONE per-meeting row (PER_MEETING) that the Meeting Register reads
// too, so a figure and its list always agree. Which meetings count is the
// Analytics scope (meetingScopeSql: own / My team all levels / departments
// headed / everything; Management-only meetings only for the people on them,
// the Management group and IT; meetings in the bin never), narrowed by the
// board's filters. Action items behind a task in the Super Admin bin never
// count. Times are UTC in the database; the period's India days arrive as UTC
// instants [from, to).
type Row = RowDataPacket & Record<string, unknown>;
const num = (value: unknown) => Number(value ?? 0);
const orNull = (value: unknown) => (value === null || value === undefined ? null : Number(value));
const str = (value: unknown) => (value === null || value === undefined ? "" : String(value));
const strOrNull = (value: unknown) => (value === null || value === undefined ? null : String(value));
const dateOrNull = (value: unknown) => (value instanceof Date ? value : value ? new Date(String(value)) : null);
const round1 = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);

async function query(sql: string, params: unknown[]): Promise<Row[]> {
  const [rows] = await getDbPool().query<Row[]>(sql, params);
  return rows;
}

export interface MeetingFilter {
  typeId: number | null;
  departmentId: number | null; // organising department; 0 = none
  coordinatorId: number | null;
}
type Cond = { sql: string; params: unknown[] };

// The board-wide filters, ANDed to the scope: they only narrow.
export function meetingFilterCondition(filter: MeetingFilter): Cond {
  const parts: string[] = [];
  const params: unknown[] = [];
  if (filter.typeId) {
    parts.push("m.type_id = ?");
    params.push(filter.typeId);
  }
  if (filter.departmentId === 0) parts.push("m.department_id IS NULL");
  else if (filter.departmentId) {
    parts.push("m.department_id = ?");
    params.push(filter.departmentId);
  }
  if (filter.coordinatorId) {
    parts.push("m.coordinator_id = ?");
    params.push(filter.coordinatorId);
  }
  return { sql: parts.length ? parts.join(" AND ") : "TRUE", params };
}

function scoped(scope: MeetingAnalyticsScope, filter: MeetingFilter): Cond {
  const s = meetingScopeSql(scope);
  const f = meetingFilterCondition(filter);
  return { sql: `(${s.sql}) AND (${f.sql})`, params: [...s.params, ...f.params] };
}

// ---- Per-meeting definitions (one place) --------------------------------------------
const LIVE = "m.status <> 'CANCELLED'";
const HELD = `(${LIVE} AND m.actual_start IS NOT NULL)`;
const MOM_PENDING = "m.status IN ('IN_PROGRESS', 'AWAITING_MOM', 'MOM_SUBMITTED', 'MOM_RETURNED')";
const MOM_APPROVED = "m.status IN ('MOM_APPROVED', 'CLOSED')";
// Minutes past the scheduled end (as server/meetings/rules.ts extendedBy: rounded, never below 0).
const EXT = "GREATEST(0, ROUND(TIMESTAMPDIFF(SECOND, m.scheduled_end, m.actual_end) / 60))";
const DURATION = "GREATEST(0, ROUND(TIMESTAMPDIFF(SECOND, m.actual_start, m.actual_end) / 60))";
const EXTENDED = `(${HELD} AND m.actual_end IS NOT NULL AND ${EXT} > 0)`;
// The meeting's own action items (not copies carried into a follow-up), never one behind a binned task.
const ACTION_FROM = "FROM meeting_actions a LEFT JOIN tasks tk ON tk.id = a.task_id WHERE a.meeting_id = m.id AND a.carried_from_id IS NULL AND (a.task_id IS NULL OR tk.deleted_at IS NULL)";
const A_DONE = "(a.confirmed_at IS NOT NULL OR tk.status = 'COMPLETED')";
const A_AWAITING = "(a.confirmed_at IS NULL AND tk.status = 'COMPLETED')";
const A_OVERDUE = "(a.confirmed_at IS NULL AND tk.status NOT IN ('COMPLETED', 'CANCELLED') AND tk.due_at < UTC_TIMESTAMP())";
const A_OPEN = "(a.confirmed_at IS NULL AND (tk.id IS NULL OR tk.status NOT IN ('COMPLETED', 'CANCELLED')))";
const actionCount = (condition = "TRUE") => `(SELECT COUNT(*) ${ACTION_FROM} AND ${condition})`;
const actionExists = (condition: string) => `EXISTS (SELECT 1 ${ACTION_FROM} AND ${condition})`;
const PARTICIPANTS = "(SELECT COUNT(*) FROM meeting_participants p WHERE p.meeting_id = m.id)";
const PRESENT = "(SELECT COUNT(*) FROM meeting_participants p WHERE p.meeting_id = m.id AND p.attendance IN ('PRESENT', 'LATE'))";
const ABSENT = "(SELECT COUNT(*) FROM meeting_participants p WHERE p.meeting_id = m.id AND p.attendance IN ('ABSENT', 'EXCUSED'))";

const PER_MEETING = `m.id, m.status, m.scheduled_start, m.scheduled_end, m.actual_start, m.actual_end,
  m.points_on_time, m.started_on_time, m.ended_on_time, m.mom_on_time,
  m.points_submitted_at, m.points_decided_at, m.mom_submitted_at, m.mom_decided_at,
  ${HELD} AS held, ${LIVE} AS live, ${EXTENDED} AS extended, ${EXT} AS ext_minutes, ${DURATION} AS duration_minutes,
  ${PARTICIPANTS} AS participants, ${PRESENT} AS present, ${ABSENT} AS absent,
  ${actionCount()} AS actions, ${actionCount(A_DONE)} AS actions_done, ${actionCount("a.confirmed_at IS NOT NULL")} AS actions_confirmed,
  ${actionCount(A_AWAITING)} AS actions_awaiting, ${actionCount(A_OVERDUE)} AS actions_overdue, ${actionCount(A_OPEN)} AS actions_open`;

// The meetings of a register view: each is the exact condition of the figure that opens it.
export function meetingViewCondition(view: MeetingView, from: Date, to: Date): Cond {
  const inPeriod = { sql: "m.scheduled_start >= ? AND m.scheduled_start < ?", params: [from, to] };
  const and = (sql: string): Cond => ({ sql: `${inPeriod.sql} AND ${sql}`, params: inPeriod.params });
  switch (view) {
    case "scheduled":
      return inPeriod;
    case "held":
      return and(HELD);
    case "cancelled":
      return and("m.status = 'CANCELLED'");
    case "mom_pending":
      return and(MOM_PENDING);
    case "mom_approved":
      return and(MOM_APPROVED);
    case "extended":
    case "most_extended":
      return and(EXTENDED);
    case "without_mom":
      // Due to have happened (scheduled end passed), not cancelled, and no MOM with the Owner or approved.
      return and(`${LIVE} AND m.scheduled_end < UTC_TIMESTAMP() AND m.status IN ('SCHEDULED', 'IN_PROGRESS', 'AWAITING_MOM', 'MOM_RETURNED')`);
    case "pending_actions":
      return and(`${LIVE} AND ${actionExists(A_OPEN)}`);
    case "needs_attention":
      // As v1.52.0: an overdue action item, or the MOM pending / returned.
      return and(`${LIVE} AND (${actionExists(A_OVERDUE)} OR m.status IN ('AWAITING_MOM', 'MOM_RETURNED'))`);
    case "all":
      return { sql: "TRUE", params: [] };
  }
}

// A Coordinator's tick (null answers are never in a list of on time / not on time).
export function tickCondition(tick: MeetingTick): string {
  const [field, kind] = tick.startsWith("points") ? ["m.points_on_time", tick.slice(7)] : tick.startsWith("started") ? ["m.started_on_time", tick.slice(8)] : tick.startsWith("ended") ? ["m.ended_on_time", tick.slice(6)] : ["m.mom_on_time", tick.slice(4)];
  return `${LIVE} AND ${field} = ${kind === "on_time" ? "TRUE" : "FALSE"}`;
}

// ---- Figures (aggregated in MySQL) --------------------------------------------------------
export interface MeetingFigures {
  scheduled: number;
  held: number;
  cancelled: number;
  momPending: number;
  momApproved: number;
  avgMinutes: number | null;
  timedMeetings: number;
  extended: number;
  avgExtension: number | null;
  ticks: Record<"points" | "started" | "ended" | "mom", { yes: number; judged: number }>;
  participants: number; // invited to the meetings held
  present: number;
  absent: number;
  actions: number;
  actionsDone: number;
  actionsConfirmed: number;
  actionsAwaiting: number;
  actionsOverdue: number;
  actionsOpen: number;
  momHours: number | null;
  momDecided: number;
  pointsHours: number | null;
}

const FIGURE_COLUMNS = `COUNT(*) AS scheduled, SUM(x.held) AS held, SUM(x.status = 'CANCELLED') AS cancelled,
  SUM(x.status IN ('IN_PROGRESS', 'AWAITING_MOM', 'MOM_SUBMITTED', 'MOM_RETURNED')) AS mom_pending, SUM(x.status IN ('MOM_APPROVED', 'CLOSED')) AS mom_approved,
  AVG(CASE WHEN x.held AND x.actual_end IS NOT NULL THEN x.duration_minutes END) AS avg_minutes, SUM(x.held AND x.actual_end IS NOT NULL) AS timed,
  SUM(x.extended) AS extended, AVG(CASE WHEN x.extended THEN x.ext_minutes END) AS avg_extension,
  SUM(x.live AND x.points_on_time = TRUE) AS points_yes, SUM(x.live AND x.points_on_time IS NOT NULL) AS points_judged,
  SUM(x.live AND x.started_on_time = TRUE) AS started_yes, SUM(x.live AND x.started_on_time IS NOT NULL) AS started_judged,
  SUM(x.live AND x.ended_on_time = TRUE) AS ended_yes, SUM(x.live AND x.ended_on_time IS NOT NULL) AS ended_judged,
  SUM(x.live AND x.mom_on_time = TRUE) AS mom_yes, SUM(x.live AND x.mom_on_time IS NOT NULL) AS mom_judged,
  SUM(CASE WHEN x.held THEN x.participants ELSE 0 END) AS participants, SUM(CASE WHEN x.held THEN x.present ELSE 0 END) AS present, SUM(CASE WHEN x.held THEN x.absent ELSE 0 END) AS absent,
  SUM(CASE WHEN x.live THEN x.actions ELSE 0 END) AS actions, SUM(CASE WHEN x.live THEN x.actions_done ELSE 0 END) AS actions_done,
  SUM(CASE WHEN x.live THEN x.actions_confirmed ELSE 0 END) AS actions_confirmed, SUM(CASE WHEN x.live THEN x.actions_awaiting ELSE 0 END) AS actions_awaiting,
  SUM(CASE WHEN x.live THEN x.actions_overdue ELSE 0 END) AS actions_overdue, SUM(CASE WHEN x.live THEN x.actions_open ELSE 0 END) AS actions_open,
  AVG(CASE WHEN x.live AND x.mom_submitted_at IS NOT NULL AND x.mom_decided_at IS NOT NULL THEN GREATEST(0, TIMESTAMPDIFF(SECOND, x.mom_submitted_at, x.mom_decided_at)) / 3600 END) AS mom_hours,
  SUM(x.live AND x.mom_submitted_at IS NOT NULL AND x.mom_decided_at IS NOT NULL) AS mom_decided,
  AVG(CASE WHEN x.live AND x.points_submitted_at IS NOT NULL AND x.points_decided_at IS NOT NULL THEN GREATEST(0, TIMESTAMPDIFF(SECOND, x.points_submitted_at, x.points_decided_at)) / 3600 END) AS points_hours`;

function figuresFrom(row: Row | undefined): MeetingFigures {
  const r = row ?? ({} as Row);
  return {
    scheduled: num(r.scheduled),
    held: num(r.held),
    cancelled: num(r.cancelled),
    momPending: num(r.mom_pending),
    momApproved: num(r.mom_approved),
    avgMinutes: r.avg_minutes === null || r.avg_minutes === undefined ? null : Math.round(Number(r.avg_minutes)),
    timedMeetings: num(r.timed),
    extended: num(r.extended),
    avgExtension: r.avg_extension === null || r.avg_extension === undefined ? null : Math.round(Number(r.avg_extension)),
    ticks: {
      points: { yes: num(r.points_yes), judged: num(r.points_judged) },
      started: { yes: num(r.started_yes), judged: num(r.started_judged) },
      ended: { yes: num(r.ended_yes), judged: num(r.ended_judged) },
      mom: { yes: num(r.mom_yes), judged: num(r.mom_judged) },
    },
    participants: num(r.participants),
    present: num(r.present),
    absent: num(r.absent),
    actions: num(r.actions),
    actionsDone: num(r.actions_done),
    actionsConfirmed: num(r.actions_confirmed),
    actionsAwaiting: num(r.actions_awaiting),
    actionsOverdue: num(r.actions_overdue),
    actionsOpen: num(r.actions_open),
    momHours: round1(orNull(r.mom_hours)),
    momDecided: num(r.mom_decided),
    pointsHours: round1(orNull(r.points_hours)),
  };
}

export async function meetingFigures(scope: MeetingAnalyticsScope, filter: MeetingFilter, from: Date, to: Date): Promise<MeetingFigures> {
  const s = scoped(scope, filter);
  const [row] = await query(`SELECT ${FIGURE_COLUMNS} FROM (SELECT ${PER_MEETING} FROM meetings m WHERE ${s.sql} AND m.scheduled_start >= ? AND m.scheduled_start < ?) x`, [...s.params, from, to]);
  return figuresFrom(row);
}

// The same figures, one row per group (meeting type, organising department, Coordinator, India month).
export type MeetingGroup = "type" | "department" | "coordinator" | "month";
export interface MeetingGroupRow {
  key: string;
  id: number | null; // the filter value (0 = no department); null for months
  label: string;
  figures: MeetingFigures;
}
const GROUP_SQL: Record<MeetingGroup, { id: string; label: string; join: string }> = {
  type: { id: "m.type_id", label: "mt.name", join: "JOIN meeting_types mt ON mt.id = m.type_id" },
  department: { id: "COALESCE(m.department_id, 0)", label: "COALESCE(md.name, 'No department')", join: "LEFT JOIN departments md ON md.id = m.department_id" },
  coordinator: { id: "m.coordinator_id", label: "mc.name", join: "JOIN users mc ON mc.id = m.coordinator_id" },
  month: { id: "NULL", label: "DATE_FORMAT(DATE_ADD(m.scheduled_start, INTERVAL 330 MINUTE), '%Y-%m')", join: "" },
};

export async function meetingFiguresBy(scope: MeetingAnalyticsScope, filter: MeetingFilter, from: Date, to: Date, group: MeetingGroup): Promise<MeetingGroupRow[]> {
  const s = scoped(scope, filter);
  const g = GROUP_SQL[group];
  const rows = await query(
    `SELECT x.group_id, x.group_label, ${FIGURE_COLUMNS}
     FROM (SELECT ${PER_MEETING}, ${g.id} AS group_id, ${g.label} AS group_label FROM meetings m ${g.join} WHERE ${s.sql} AND m.scheduled_start >= ? AND m.scheduled_start < ?) x
     GROUP BY x.group_id, x.group_label`,
    [...s.params, from, to],
  );
  const out = rows.map((row) => ({ key: `${group}:${row.group_id ?? row.group_label}`, id: row.group_id === null || row.group_id === undefined ? null : num(row.group_id), label: str(row.group_label), figures: figuresFrom(row) }));
  return group === "month" ? out.sort((a, b) => a.label.localeCompare(b.label)) : out.sort((a, b) => b.figures.scheduled - a.figures.scheduled || a.label.localeCompare(b.label, "en-IN"));
}

export async function meetingStatusCounts(scope: MeetingAnalyticsScope, filter: MeetingFilter, from: Date, to: Date): Promise<Record<string, number>> {
  const s = scoped(scope, filter);
  const rows = await query(`SELECT m.status, COUNT(*) AS n FROM meetings m WHERE ${s.sql} AND m.scheduled_start >= ? AND m.scheduled_start < ? GROUP BY m.status`, [...s.params, from, to]);
  return Object.fromEntries(rows.map((row) => [str(row.status), num(row.n)]));
}

// ---- Meeting Register (server-side pages) -------------------------------------------------
export interface MeetingRegisterRow {
  id: number;
  meetingNo: string;
  title: string;
  type: string;
  coordinator: string;
  department: string | null;
  status: MeetingStatus;
  scheduledStart: Date;
  scheduledEnd: Date;
  actualStart: Date | null;
  actualEnd: Date | null;
  durationMinutes: number | null;
  extensionMinutes: number;
  participants: number;
  present: number;
  attendance: number | null; // present ÷ invited, held meetings only
  momHours: number | null;
  actions: number;
  actionsOverdue: number;
}

const ATTENDANCE = `CASE WHEN ${HELD} AND ${PARTICIPANTS} > 0 THEN ${PRESENT} / ${PARTICIPANTS} END`;
const MOM_HOURS = "CASE WHEN m.mom_submitted_at IS NOT NULL AND m.mom_decided_at IS NOT NULL THEN GREATEST(0, TIMESTAMPDIFF(SECOND, m.mom_submitted_at, m.mom_decided_at)) / 3600 END";
const MEETING_SORT: Record<MeetingRegisterSort, string> = {
  number: "m.meeting_no",
  title: "m.title",
  type: "mt.name",
  coordinator: "mc.name",
  department: "md.name",
  scheduled: "m.scheduled_start",
  start: "m.actual_start",
  end: "m.actual_end",
  duration: "duration_sort",
  attendance: "attendance_sort",
  status: "FIELD(m.status, 'SCHEDULED', 'IN_PROGRESS', 'AWAITING_MOM', 'MOM_SUBMITTED', 'MOM_RETURNED', 'MOM_APPROVED', 'CLOSED', 'CANCELLED')",
  mom_hours: "mom_hours",
  actions: "actions",
  overdue_actions: "actions_overdue",
  extension: "ext_sort",
};

export interface MeetingRegisterOptions {
  view: MeetingView;
  from: Date;
  to: Date;
  filter: MeetingFilter;
  status: MeetingStatus | null;
  tick: MeetingTick | null;
  q: string;
  sort: MeetingRegisterSort | null;
  dir: "asc" | "desc";
  offset: number;
  limit: number;
}

function meetingRegisterWhere(scope: MeetingAnalyticsScope, options: Omit<MeetingRegisterOptions, "sort" | "dir" | "offset" | "limit">): Cond {
  const s = scoped(scope, options.filter);
  const view = meetingViewCondition(options.view, options.from, options.to);
  const parts = [s.sql, view.sql];
  const params = [...s.params, ...view.params];
  if (options.status) {
    parts.push("m.status = ?");
    params.push(options.status);
  }
  if (options.tick) parts.push(tickCondition(options.tick));
  if (options.q) {
    parts.push("(m.meeting_no LIKE ? OR m.title LIKE ? OR mc.name LIKE ?)");
    params.push(likeEscape(options.q), likeEscape(options.q), likeEscape(options.q));
  }
  return { sql: parts.join(" AND "), params };
}

export async function meetingRegister(scope: MeetingAnalyticsScope, options: MeetingRegisterOptions): Promise<{ rows: MeetingRegisterRow[]; total: number }> {
  const w = meetingRegisterWhere(scope, options);
  const from = `FROM meetings m JOIN meeting_types mt ON mt.id = m.type_id JOIN users mc ON mc.id = m.coordinator_id LEFT JOIN departments md ON md.id = m.department_id WHERE ${w.sql}`;
  const dir = options.dir === "desc" ? "DESC" : "ASC";
  // Default: the latest first; Most extended: the longest extension first. The meeting id breaks ties (stable pages).
  const order = options.sort ? `${MEETING_SORT[options.sort]} ${dir}, m.id ${dir}` : options.view === "most_extended" ? "ext_sort DESC, m.id DESC" : "m.scheduled_start DESC, m.id DESC";
  const [[count], rows] = await Promise.all([
    query(`SELECT COUNT(*) AS n ${from}`, w.params),
    query(
      `SELECT m.id, m.meeting_no, m.title, m.status, m.scheduled_start, m.scheduled_end, m.actual_start, m.actual_end, mt.name AS type_name, mc.name AS coordinator_name, md.name AS department_name,
              CASE WHEN m.actual_start IS NOT NULL AND m.actual_end IS NOT NULL THEN ${DURATION} END AS duration_sort,
              CASE WHEN m.actual_end IS NOT NULL THEN ${EXT} ELSE 0 END AS ext_sort,
              ${PARTICIPANTS} AS participants, ${PRESENT} AS present, ${ATTENDANCE} AS attendance_sort, ${MOM_HOURS} AS mom_hours,
              ${actionCount()} AS actions, ${actionCount(A_OVERDUE)} AS actions_overdue
       ${from} ORDER BY ${order} LIMIT ? OFFSET ?`,
      [...w.params, options.limit, options.offset],
    ),
  ]);
  return {
    total: num(count?.n),
    rows: rows.map((row) => {
      const participants = num(row.participants);
      const held = row.status !== "CANCELLED" && row.actual_start !== null && row.actual_start !== undefined;
      return {
        id: num(row.id),
        meetingNo: str(row.meeting_no),
        title: str(row.title),
        type: str(row.type_name),
        coordinator: str(row.coordinator_name),
        department: strOrNull(row.department_name),
        status: str(row.status) as MeetingStatus,
        scheduledStart: dateOrNull(row.scheduled_start)!,
        scheduledEnd: dateOrNull(row.scheduled_end)!,
        actualStart: dateOrNull(row.actual_start),
        actualEnd: dateOrNull(row.actual_end),
        durationMinutes: orNull(row.duration_sort),
        extensionMinutes: num(row.ext_sort),
        participants,
        present: num(row.present),
        attendance: held && participants > 0 ? Math.round((num(row.present) / participants) * 100) : null,
        momHours: round1(orNull(row.mom_hours)),
        actions: num(row.actions),
        actionsOverdue: num(row.actions_overdue),
      };
    }),
  };
}

// ---- Action items -----------------------------------------------------------------------------
// Period lists: the original action items of the period's meetings (not cancelled).
// "Now" lists: every action item still open today, in any meeting in scope: not
// confirmed, its task made, not cancelled and not in the bin, and the latest
// copy when it was carried into a follow-up (as v1.52.0's openActionsInScope).
const ACTION_BASE = "FROM meeting_actions a JOIN meetings m ON m.id = a.meeting_id LEFT JOIN tasks tk ON tk.id = a.task_id JOIN users au ON au.id = a.owner_id LEFT JOIN departments ad ON ad.id = au.department_id";
const NOW_BASE = "a.confirmed_at IS NULL AND tk.id IS NOT NULL AND tk.deleted_at IS NULL AND tk.status <> 'CANCELLED' AND NOT EXISTS (SELECT 1 FROM meeting_actions later WHERE later.carried_from_id = a.id)";
const NOT_DONE = "tk.status <> 'COMPLETED'";
const PAST_DUE = `${NOT_DONE} AND tk.due_at < UTC_TIMESTAMP()`;

export function actionViewCondition(view: ActionView, from: Date, to: Date): Cond {
  const period = (sql: string): Cond => ({ sql: `m.scheduled_start >= ? AND m.scheduled_start < ? AND ${LIVE} AND a.carried_from_id IS NULL AND (a.task_id IS NULL OR tk.deleted_at IS NULL) AND ${sql}`, params: [from, to] });
  const now = (sql: string): Cond => ({ sql: `${NOW_BASE} AND ${sql}`, params: [] });
  switch (view) {
    case "created":
      return period("TRUE");
    case "completed":
      return period(A_DONE);
    case "confirmed":
      return period("a.confirmed_at IS NOT NULL");
    case "awaiting":
      return period(A_AWAITING);
    case "open":
      return period(A_OPEN);
    case "on_track":
      return period(`${A_OPEN} AND (tk.id IS NULL OR tk.due_at IS NULL OR tk.due_at >= UTC_TIMESTAMP())`);
    case "overdue":
      return period(A_OVERDUE);
    case "cancelled":
      return period("a.confirmed_at IS NULL AND tk.status = 'CANCELLED'");
    case "now":
      return now("TRUE");
    case "now_open":
      return now(NOT_DONE);
    case "now_overdue":
      return now(PAST_DUE);
    case "not_due":
      return now(`${NOT_DONE} AND (tk.due_at IS NULL OR tk.due_at >= UTC_TIMESTAMP())`);
    case "overdue_7":
      return now(`${PAST_DUE} AND tk.due_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 7 DAY)`);
    case "overdue_30":
      return now(`${PAST_DUE} AND tk.due_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 7 DAY) AND tk.due_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 DAY)`);
    case "overdue_over30":
      return now(`${PAST_DUE} AND tk.due_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 DAY)`);
    case "to_confirm":
      return now("tk.status = 'COMPLETED'");
  }
}

export interface ActionRegisterRow {
  id: number;
  meetingId: number;
  meetingNo: string;
  meetingTitle: string;
  title: string;
  owner: string;
  department: string | null;
  taskId: number | null;
  dueAt: Date | null;
  state: FollowUpState;
  overdueDays: number | null;
}
const ACTION_SORT: Record<ActionRegisterSort, string> = {
  meeting: "m.meeting_no",
  action: "a.title",
  owner: "au.name",
  owner_department: "ad.name",
  due: "due_sort",
  state: "state_sort",
  overdue_days: "overdue_sort",
};
const DUE = "COALESCE(tk.due_at, TIMESTAMP(a.due_on, '18:29:59'))";
const OVERDUE_HOURS = `CASE WHEN ${A_OVERDUE} THEN TIMESTAMPDIFF(SECOND, tk.due_at, UTC_TIMESTAMP()) / 3600 END`;
const STATE_SORT = "CASE WHEN a.confirmed_at IS NOT NULL THEN 6 WHEN tk.id IS NULL THEN 1 WHEN tk.status = 'CANCELLED' THEN 5 WHEN tk.status = 'COMPLETED' THEN 4 WHEN tk.due_at < UTC_TIMESTAMP() THEN 3 ELSE 2 END";

export interface ActionRegisterOptions {
  view: ActionView;
  from: Date;
  to: Date;
  filter: MeetingFilter;
  ownerId: number | null;
  q: string;
  sort: ActionRegisterSort | null;
  dir: "asc" | "desc";
  offset: number;
  limit: number;
}

function actionWhere(scope: MeetingAnalyticsScope, options: Pick<ActionRegisterOptions, "view" | "from" | "to" | "filter" | "ownerId" | "q">): Cond {
  const s = scoped(scope, options.filter);
  const view = actionViewCondition(options.view, options.from, options.to);
  const parts = [s.sql, view.sql];
  const params = [...s.params, ...view.params];
  if (options.ownerId) {
    parts.push("a.owner_id = ?");
    params.push(options.ownerId);
  }
  if (options.q) {
    parts.push("(m.meeting_no LIKE ? OR a.title LIKE ? OR au.name LIKE ?)");
    params.push(likeEscape(options.q), likeEscape(options.q), likeEscape(options.q));
  }
  return { sql: parts.join(" AND "), params };
}

export async function actionRegister(scope: MeetingAnalyticsScope, options: ActionRegisterOptions, now = new Date()): Promise<{ rows: ActionRegisterRow[]; total: number }> {
  const w = actionWhere(scope, options);
  const dir = options.dir === "desc" ? "DESC" : "ASC";
  const order = options.sort ? `${ACTION_SORT[options.sort]} ${dir}, a.id ${dir}` : "overdue_sort DESC, due_sort ASC, a.id ASC";
  const [[count], rows] = await Promise.all([
    query(`SELECT COUNT(*) AS n ${ACTION_BASE} WHERE ${w.sql}`, w.params),
    query(
      `SELECT a.id, a.title, a.task_id, a.confirmed_at, m.id AS meeting_id, m.meeting_no, m.title AS meeting_title, au.name AS owner_name, ad.name AS owner_department,
              tk.status AS task_status, ${DUE} AS due_sort, ${OVERDUE_HOURS} AS overdue_sort, ${STATE_SORT} AS state_sort
       ${ACTION_BASE} WHERE ${w.sql} ORDER BY ${order} LIMIT ? OFFSET ?`,
      [...w.params, options.limit, options.offset],
    ),
  ]);
  return {
    total: num(count?.n),
    rows: rows.map((row) => {
      const dueAt = dateOrNull(row.due_sort);
      const overdueHours = orNull(row.overdue_sort);
      return {
        id: num(row.id),
        meetingId: num(row.meeting_id),
        meetingNo: str(row.meeting_no),
        meetingTitle: str(row.meeting_title),
        title: str(row.title),
        owner: str(row.owner_name),
        department: strOrNull(row.owner_department),
        taskId: orNull(row.task_id),
        dueAt,
        state: actionState({ taskStatus: strOrNull(row.task_status), dueAt, confirmedAt: dateOrNull(row.confirmed_at) }, now),
        overdueDays: overdueHours === null ? null : Math.floor(overdueHours / 24),
      };
    }),
  };
}

// The five ageing buckets of the open action items now (they add up to "now").
export interface ActionAgeing {
  not_due: number;
  overdue_7: number;
  overdue_30: number;
  overdue_over30: number;
  to_confirm: number;
}
export async function actionAgeingCounts(scope: MeetingAnalyticsScope, filter: MeetingFilter): Promise<ActionAgeing> {
  const s = scoped(scope, filter);
  const [row] = await query(
    `SELECT SUM(${NOT_DONE} AND (tk.due_at IS NULL OR tk.due_at >= UTC_TIMESTAMP())) AS not_due,
            SUM(${PAST_DUE} AND tk.due_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 7 DAY)) AS overdue_7,
            SUM(${PAST_DUE} AND tk.due_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 7 DAY) AND tk.due_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 DAY)) AS overdue_30,
            SUM(${PAST_DUE} AND tk.due_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 DAY)) AS overdue_over30,
            SUM(tk.status = 'COMPLETED') AS to_confirm
     ${ACTION_BASE} WHERE ${s.sql} AND ${NOW_BASE}`,
    s.params,
  );
  return { not_due: num(row?.not_due), overdue_7: num(row?.overdue_7), overdue_30: num(row?.overdue_30), overdue_over30: num(row?.overdue_over30), to_confirm: num(row?.to_confirm) };
}

// ---- Action owners (server-side pages; every person, not a top 25) ----------------------------
export interface OwnerRow {
  id: number;
  name: string;
  department: string | null;
  open: number; // not done yet
  overdue: number;
  toConfirm: number;
}
const OWNER_SORT: Record<OwnerRegisterSort, string> = { name: "name", owner_department: "department", open: "open_now", overdue: "overdue", to_confirm: "to_confirm" };

export async function ownerRegister(
  scope: MeetingAnalyticsScope,
  options: { filter: MeetingFilter; q: string; sort: OwnerRegisterSort | null; dir: "asc" | "desc"; offset: number; limit: number },
): Promise<{ rows: OwnerRow[]; total: number }> {
  const s = scoped(scope, options.filter);
  const search = options.q ? { sql: " AND (au.name LIKE ? OR au.login_id LIKE ?)", params: [likeEscape(options.q), likeEscape(options.q)] } : { sql: "", params: [] };
  const grouped = `SELECT au.id, au.name AS name, ad.name AS department, SUM(${NOT_DONE}) AS open_now, SUM(${PAST_DUE}) AS overdue, SUM(tk.status = 'COMPLETED') AS to_confirm
     ${ACTION_BASE} WHERE ${s.sql} AND ${NOW_BASE}${search.sql} GROUP BY au.id, au.name, ad.name`;
  const params = [...s.params, ...search.params];
  const dir = options.dir === "desc" ? "DESC" : "ASC";
  const order = options.sort ? `${OWNER_SORT[options.sort]} ${dir}, id ${dir}` : "overdue DESC, open_now DESC, id ASC";
  const [[count], rows] = await Promise.all([query(`SELECT COUNT(*) AS n FROM (${grouped}) x`, params), query(`SELECT * FROM (${grouped}) x ORDER BY ${order} LIMIT ? OFFSET ?`, [...params, options.limit, options.offset])]);
  return {
    total: num(count?.n),
    rows: rows.map((row) => ({ id: num(row.id), name: str(row.name), department: strOrNull(row.department), open: num(row.open_now), overdue: num(row.overdue), toConfirm: num(row.to_confirm) })),
  };
}

// ---- Filter choices: only what appears on meetings in the viewer's scope --------------------
export interface MeetingFilterChoices {
  types: { id: number; name: string }[];
  departments: { id: number; name: string }[];
  coordinators: { id: number; name: string }[];
}
export async function meetingFilterChoices(scope: MeetingAnalyticsScope): Promise<MeetingFilterChoices> {
  const s = meetingScopeSql(scope);
  const [types, departments, coordinators] = await Promise.all([
    query(`SELECT DISTINCT mt.id, mt.name FROM meetings m JOIN meeting_types mt ON mt.id = m.type_id WHERE ${s.sql} ORDER BY mt.name LIMIT 200`, s.params),
    query(`SELECT DISTINCT d.id, d.name FROM meetings m JOIN departments d ON d.id = m.department_id WHERE ${s.sql} ORDER BY d.name LIMIT 200`, s.params),
    query(`SELECT DISTINCT u.id, u.name FROM meetings m JOIN users u ON u.id = m.coordinator_id WHERE ${s.sql} ORDER BY u.name LIMIT 500`, s.params),
  ]);
  const pick = (rows: Row[]) => rows.map((row) => ({ id: num(row.id), name: str(row.name) }));
  return { types: pick(types), departments: pick(departments), coordinators: pick(coordinators) };
}
