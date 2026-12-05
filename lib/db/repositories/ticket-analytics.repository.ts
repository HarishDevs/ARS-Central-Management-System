import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import type { TicketPriority } from "@/server/modules/settings";
import type { TicketStatus } from "@/server/tickets/rules";

// v1.56.0 (D-334, owner: "in the Analytics page the coordinators can see only
// their ticketing's dashboard; it should also work as an access based"): the
// tickets the Ticket analytics board counts.
//  - all: IT (Whole organisation): every ticket.
//  - otherwise: tickets raised by or assigned to the people in the chosen
//    scope (me; my reporting line; my departments), plus every ticket of the
//    forms the viewer coordinates.
export type TicketAnalyticsScope =
  | { all: true }
  | {
      all: false;
      peopleIds: number[];
      viewerId: number;
      categoryIds?: number[];
    };

// v1.99.0 (D-508): the board's filters. They only narrow (ANDed to the scope
// SQL), every value is a bound parameter, and the caller has validated them.
export type TimelinessFilter = "ON_TIME" | "DELAY" | "OVERDUE" | "NOT_DUE";
export interface TicketBoardFilter {
  categoryId?: number | null;
  typeId?: number | null; // the ticket form (module type)
  departmentId?: number | null; // the requester's department; 0 = no department
  priority?: TicketPriority | null;
  assigneeId?: number | null; // 0 = not assigned
  requesterId?: number | null;
  status?: TicketStatus | null;
  timeliness?: TimelinessFilter | null; // D-513: the SQL twin of classifyTicket (period lists only)
}

export interface AnalyticsTicket {
  id: number;
  ticketNo: string;
  title: string;
  // v1.59.2 (D-360): for "Status by department" (one table per form, a row per department).
  categoryId: number;
  categoryPosition: number;
  categoryName: string;
  typeId: number; // v1.59.4: the form (ticket type), for a table per form
  typeName: string;
  priority: TicketPriority;
  status: TicketStatus;
  closeKind: string | null;
  departmentId: number | null;
  departmentName: string | null;
  // v1.99.0 (D-510): Group by Requester.
  requesterId: number;
  requesterName: string;
  assigneeId: number | null;
  assigneeName: string | null;
  submittedAt: Date;
  firstResponseAt: Date | null;
  resolvedAt: Date | null;
  closedAt: Date | null;
  dueAt: Date | null;
  requiredOn: string | null; // YYYY-MM-DD, the requester's Required date
  reopenCount: number;
  rating: number | null;
}

type Row = RowDataPacket & Record<string, unknown>;
const date = (value: unknown) => (value ? new Date(value as string) : null);

function scopeSql(scope: TicketAnalyticsScope): {
  sql: string;
  params: unknown[];
} {
  if (scope.all) return { sql: "1 = 1", params: [] };
  const people = scope.peopleIds.length ? scope.peopleIds : [scope.viewerId];
  // v1.57.1 (D-338): plus the categories the viewer was named for in Admin.
  const categories = scope.categoryIds?.length ? scope.categoryIds : null;
  return {
    sql: `(k.requester_id IN (?) OR k.assignee_id IN (?) OR v.type_id IN (SELECT type_id FROM ticket_coordinators WHERE user_id = ?)${categories ? " OR k.category_id IN (?)" : ""})`,
    params: [people, people, scope.viewerId, ...(categories ? [categories] : [])],
  };
}

// v1.98.0 (D-501, D-504): the moment IT completed the ticket (the same rule as ticketFinishedAt).
const FINISHED_AT = "(CASE WHEN k.status = 'AWAITING_CONFIRMATION' THEN k.resolved_at WHEN k.status = 'CLOSED' THEN COALESCE(k.resolved_at, k.closed_at) END)";
// v1.99.0 (D-513): classifyTicket in SQL. Due = the Target date, else the end of the Required
// India day: a moment is "by the due" when it is before the next India midnight
// (required_on + 1 day − 5 h 30 min in UTC = required_on + 1110 minutes).
const BY_DUE = (moment: string) => `((k.due_at IS NOT NULL AND ${moment} <= k.due_at) OR (k.due_at IS NULL AND k.required_on IS NOT NULL AND ${moment} < TIMESTAMP(k.required_on) + INTERVAL 1110 MINUTE))`;
const HAS_DUE = "(k.due_at IS NOT NULL OR k.required_on IS NOT NULL)";
export const TIMELINESS_SQL: Record<TimelinessFilter, string> = {
  ON_TIME: `(${FINISHED_AT} IS NOT NULL AND (NOT ${HAS_DUE} OR ${BY_DUE(FINISHED_AT)}))`,
  DELAY: `(${FINISHED_AT} IS NOT NULL AND ${HAS_DUE} AND NOT ${BY_DUE(FINISHED_AT)})`,
  OVERDUE: `(${FINISHED_AT} IS NULL AND ${HAS_DUE} AND NOT ${BY_DUE("?")})`,
  NOT_DUE: `(${FINISHED_AT} IS NULL AND (NOT ${HAS_DUE} OR ${BY_DUE("?")}))`,
};

// v1.105.0 (D-583): SLA & Compliance reads Ticket Analytics' own rows: the same
// scope, the same bin rule (FROM), the same IT-completion moment and the same
// timeliness twin, so its ticket figures equal the Ticket register's.
export const ticketScopeCondition = (scope: TicketAnalyticsScope) => scopeSql(scope);
export const TICKET_FROM = () => FROM;
export const TICKET_FINISHED_AT = FINISHED_AT;
export const TICKET_HAS_DUE = HAS_DUE;
// The due moment (the Target date, else the end of the Required date's India day).
export const TICKET_DUE_AT = "COALESCE(k.due_at, TIMESTAMP(k.required_on) + INTERVAL 1110 MINUTE)";

function filterSql(filter: TicketBoardFilter | undefined, now: Date): { sql: string; params: unknown[] } {
  if (!filter) return { sql: "", params: [] };
  const parts: string[] = [];
  const params: unknown[] = [];
  if (filter.categoryId) {
    parts.push("k.category_id = ?");
    params.push(filter.categoryId);
  }
  if (filter.typeId) {
    parts.push("v.type_id = ?");
    params.push(filter.typeId);
  }
  if (filter.departmentId === 0) parts.push("k.requester_department_id IS NULL");
  else if (filter.departmentId) {
    parts.push("k.requester_department_id = ?");
    params.push(filter.departmentId);
  }
  if (filter.priority) {
    parts.push("k.priority = ?");
    params.push(filter.priority);
  }
  if (filter.assigneeId === 0) parts.push("k.assignee_id IS NULL");
  else if (filter.assigneeId) {
    parts.push("k.assignee_id = ?");
    params.push(filter.assigneeId);
  }
  if (filter.requesterId) {
    parts.push("k.requester_id = ?");
    params.push(filter.requesterId);
  }
  if (filter.status) {
    parts.push("k.status = ?");
    params.push(filter.status);
  }
  if (filter.timeliness) {
    const sql = TIMELINESS_SQL[filter.timeliness];
    parts.push(sql);
    // OVERDUE / NOT_DUE compare the due with now (each "?" in the twin is now).
    for (let index = 0; index < (sql.match(/\?/g) ?? []).length; index += 1) params.push(now);
  }
  return { sql: parts.map((part) => ` AND ${part}`).join(""), params };
}

// v1.94.0 (D-454): tickets in the Super Admin bin are left out.
const FROM = `FROM (SELECT * FROM tickets WHERE deleted_at IS NULL) k JOIN module_type_versions v ON v.id = k.type_version_id JOIN module_types t ON t.id = v.type_id JOIN ticket_categories c ON c.id = k.category_id
  LEFT JOIN users a ON a.id = k.assignee_id LEFT JOIN users r ON r.id = k.requester_id LEFT JOIN departments d ON d.id = k.requester_department_id`;
const SELECT = `SELECT k.id, k.ticket_no, k.title, k.category_id, c.position AS category_position, c.name AS category_name, t.id AS type_id, t.name AS type_name, k.priority, k.status, k.close_kind, k.requester_department_id, d.name AS department_name,
  k.requester_id, r.name AS requester_name, k.assignee_id, a.name AS assignee_name, k.submitted_at, k.first_response_at, k.resolved_at, k.closed_at, k.due_at, DATE_FORMAT(k.required_on, '%Y-%m-%d') AS required_on, k.reopen_count,
  (SELECT f.rating FROM ticket_feedback f WHERE f.ticket_id = k.id ORDER BY f.cycle DESC LIMIT 1) AS rating`;

const toTicket = (row: Row): AnalyticsTicket => ({
  id: Number(row.id),
  ticketNo: String(row.ticket_no),
  title: String(row.title),
  categoryId: Number(row.category_id),
  categoryPosition: Number(row.category_position ?? 0),
  categoryName: String(row.category_name),
  typeId: Number(row.type_id),
  typeName: String(row.type_name),
  priority: String(row.priority) as TicketPriority,
  status: String(row.status) as TicketStatus,
  closeKind: row.close_kind ? String(row.close_kind) : null,
  departmentId: row.requester_department_id === null || row.requester_department_id === undefined ? null : Number(row.requester_department_id),
  departmentName: row.department_name ? String(row.department_name) : null,
  requesterId: Number(row.requester_id),
  requesterName: row.requester_name ? String(row.requester_name) : "—",
  assigneeId: row.assignee_id === null || row.assignee_id === undefined ? null : Number(row.assignee_id),
  assigneeName: row.assignee_name ? String(row.assignee_name) : null,
  submittedAt: new Date(row.submitted_at as string),
  firstResponseAt: date(row.first_response_at),
  resolvedAt: date(row.resolved_at),
  closedAt: date(row.closed_at),
  dueAt: date(row.due_at),
  requiredOn: row.required_on ? String(row.required_on) : null,
  reopenCount: Number(row.reopen_count ?? 0),
  rating: row.rating === null || row.rating === undefined ? null : Number(row.rating),
});

// Tickets raised in [from, to).
export async function analyticsTickets(scope: TicketAnalyticsScope, from: Date, to: Date, db: Queryable = getDbPool(), filter?: TicketBoardFilter): Promise<AnalyticsTicket[]> {
  const visible = scopeSql(scope);
  const narrow = filterSql(filter, new Date());
  const [rows] = await db.query<Row[]>(`${SELECT} ${FROM} WHERE k.submitted_at >= ? AND k.submitted_at < ? AND ${visible.sql}${narrow.sql} ORDER BY k.id LIMIT 20000`, [from, to, ...visible.params, ...narrow.params]);
  return rows.map(toTicket);
}

// v1.103.0 (D-564, TD-057): tickets closed in [from, to) by the closing date, whenever raised:
// the Ticketing module's own basis, shown beside "Completed by IT" (the IT completion date).
export async function ticketsClosedBetween(scope: TicketAnalyticsScope, from: Date, to: Date, db: Queryable = getDbPool(), filter?: TicketBoardFilter): Promise<number> {
  const visible = scopeSql(scope);
  const narrow = filterSql(filter, new Date());
  const [rows] = await db.query<Row[]>(`SELECT COUNT(*) AS n ${FROM} WHERE k.status = 'CLOSED' AND k.closed_at >= ? AND k.closed_at < ? AND ${visible.sql}${narrow.sql}`, [from, to, ...visible.params, ...narrow.params]);
  return Number(rows[0]?.n ?? 0);
}

// Every ticket still open now (whenever it was raised).
export async function openTicketsInScope(scope: TicketAnalyticsScope, db: Queryable = getDbPool(), filter?: TicketBoardFilter): Promise<AnalyticsTicket[]> {
  const visible = scopeSql(scope);
  const narrow = filterSql(filter, new Date());
  const [rows] = await db.query<Row[]>(`${SELECT} ${FROM} WHERE k.status <> 'CLOSED' AND ${visible.sql}${narrow.sql} ORDER BY k.id LIMIT 20000`, [...visible.params, ...narrow.params]);
  return rows.map(toTicket);
}

// Raised and completed by IT per month (India time), from `since`.
// v1.98.0 (D-501, D-504): a ticket counts in the month IT completed it, not the
// month it was closed: finished = Awaiting confirmation or Closed, at resolved_at,
// else closed_at (the same rule as ticketFinishedAt). Auto closed = of those, the
// ones since closed automatically.
export async function ticketMonths(scope: TicketAnalyticsScope, since: Date, db: Queryable = getDbPool(), filter?: TicketBoardFilter): Promise<{ month: string; raised: number; completed: number; autoClosed: number }[]> {
  const visible = scopeSql(scope);
  const narrow = filterSql(filter, new Date());
  const [rows] = await db.query<Row[]>(
    `SELECT m.month, SUM(m.raised) AS raised, SUM(m.completed) AS completed, SUM(m.auto_closed) AS auto_closed FROM (
       SELECT DATE_FORMAT(k.submitted_at + INTERVAL 330 MINUTE, '%Y-%m') AS month, 1 AS raised, 0 AS completed, 0 AS auto_closed ${FROM} WHERE k.submitted_at >= ? AND ${visible.sql}${narrow.sql}
       UNION ALL
       SELECT DATE_FORMAT(${FINISHED_AT} + INTERVAL 330 MINUTE, '%Y-%m'), 0, 1, IF(k.status = 'CLOSED' AND k.close_kind = 'AUTO', 1, 0) ${FROM} WHERE ${FINISHED_AT} IS NOT NULL AND ${FINISHED_AT} >= ? AND ${visible.sql}${narrow.sql}
     ) m GROUP BY m.month ORDER BY m.month`,
    [since, ...visible.params, ...narrow.params, since, ...visible.params, ...narrow.params],
  );
  return rows.map((row) => ({
    month: String(row.month),
    raised: Number(row.raised),
    completed: Number(row.completed),
    autoClosed: Number(row.auto_closed),
  }));
}

// ---------------------------------------------------------------------------
// v1.99.0 (D-512): the Ticket Register and the overdue register of Live
// Operations. Server-side pages: a COUNT for the total and one page of rows;
// never every ticket. Same scope SQL as the board.
export const REGISTER_VIEWS = ["raised", "completed", "reopened", "open", "overdue", "awaiting", "closed", "all"] as const;
export type RegisterView = (typeof REGISTER_VIEWS)[number];
// Period views count tickets raised in the period (the board's period rule); "now" views ignore it.
export const PERIOD_VIEWS: readonly RegisterView[] = ["raised", "completed", "reopened"];

export const REGISTER_SORTS = {
  number: "k.ticket_no",
  title: "k.title",
  category: "c.name",
  form: "t.name",
  priority: "FIELD(k.priority, 'URGENT', 'HIGH', 'IMPORTANT', 'ELEVATED', 'NORMAL')",
  requester: "r.name",
  department: "d.name",
  assignee: "a.name",
  status: "FIELD(k.status, 'NEW', 'ASSIGNED', 'IN_PROGRESS', 'AWAITING_CONFIRMATION', 'REOPENED', 'CLOSED')",
  raised: "k.submitted_at",
  target: "k.due_at",
  completed: FINISHED_AT,
  closed: "k.closed_at",
  ageing: "k.submitted_at",
} as const;
export type RegisterSort = keyof typeof REGISTER_SORTS;

export interface RegisterQuery {
  view: RegisterView;
  from: Date; // the period, [from, to)
  to: Date;
  filter?: TicketBoardFilter;
  q?: string;
  sort?: RegisterSort | null;
  dir?: "asc" | "desc";
  offset: number;
  limit: number;
  now?: Date;
}

export interface RegisterRow extends AnalyticsTicket {
  finishedAt: Date | null;
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, (match) => `\\${match}`);

function registerWhere(scope: TicketAnalyticsScope, query: RegisterQuery): { sql: string; params: unknown[] } {
  const now = query.now ?? new Date();
  const visible = scopeSql(scope);
  const narrow = filterSql(query.filter, now);
  const parts: string[] = [visible.sql];
  const params: unknown[] = [...visible.params];
  if (PERIOD_VIEWS.includes(query.view)) {
    parts.push("k.submitted_at >= ? AND k.submitted_at < ?");
    params.push(query.from, query.to);
  }
  if (query.view === "completed") parts.push(`${FINISHED_AT} IS NOT NULL`);
  if (query.view === "reopened") parts.push("k.reopen_count > 0");
  // D-504: open now = not completed by IT (Awaiting confirmation is completed).
  if (query.view === "open") parts.push("k.status IN ('NEW', 'ASSIGNED', 'IN_PROGRESS', 'REOPENED')");
  if (query.view === "awaiting") parts.push("k.status = 'AWAITING_CONFIRMATION'");
  // v1.103.0 (D-565, TD-058): ticketOverdueNow (server/tickets/status-summary.ts): not completed by
  // IT, and the due (the Target date, else the end of the Required date's India day) has passed.
  if (query.view === "overdue") {
    parts.push(`k.status IN ('NEW', 'ASSIGNED', 'IN_PROGRESS', 'REOPENED') AND ${HAS_DUE} AND NOT ${BY_DUE("?")}`);
    params.push(now, now); // BY_DUE names the moment twice
  }
  // v1.103.0 (D-564, TD-057): closed in the period by the closing date (the Ticketing module's basis).
  if (query.view === "closed") {
    parts.push("k.status = 'CLOSED' AND k.closed_at >= ? AND k.closed_at < ?");
    params.push(query.from, query.to);
  }
  const q = (query.q ?? "").trim().slice(0, 100);
  if (q) {
    const like = `%${escapeLike(q)}%`;
    parts.push("(k.ticket_no LIKE ? OR k.title LIKE ? OR r.name LIKE ? OR a.name LIKE ?)");
    params.push(like, like, like, like);
  }
  return {
    sql: parts.join(" AND ") + narrow.sql,
    params: [...params, ...narrow.params],
  };
}

export async function ticketRegister(scope: TicketAnalyticsScope, query: RegisterQuery, db: Queryable = getDbPool()): Promise<{ rows: RegisterRow[]; total: number }> {
  const where = registerWhere(scope, query);
  const [[count]] = await db.query<Row[]>(`SELECT COUNT(*) AS total ${FROM} WHERE ${where.sql}`, where.params);
  const total = Number(count?.total ?? 0);
  if (!total) return { rows: [], total: 0 };
  const defaultSort = query.view === "overdue" ? "COALESCE(k.due_at, TIMESTAMP(k.required_on) + INTERVAL 1110 MINUTE) ASC" : query.view === "closed" ? "k.closed_at DESC" : "k.submitted_at DESC";
  const column = query.sort ? REGISTER_SORTS[query.sort] : null;
  // Ageing sorts the other way round from the raised date (older = more days).
  const dir = query.sort === "ageing" ? (query.dir === "asc" ? "DESC" : "ASC") : query.dir === "desc" ? "DESC" : "ASC";
  const order = column ? `${column} IS NULL, ${column} ${dir}, k.id DESC` : `${defaultSort}, k.id DESC`;
  // v1.103.0 (D-566): up to the background export's 50,000 rows (+1 to know it was cut).
  const limit = Math.max(1, Math.min(50001, Math.floor(query.limit)));
  const offset = Math.max(0, Math.floor(query.offset));
  const [rows] = await db.query<Row[]>(`${SELECT}, ${FINISHED_AT} AS finished_at ${FROM} WHERE ${where.sql} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`, where.params);
  return {
    rows: rows.map((row) => ({
      ...toTicket(row),
      finishedAt: date(row.finished_at),
    })),
    total,
  };
}

// v1.99.0 (D-508): the filter lists, from the data (nothing hard-coded).
export interface TicketFilterChoices {
  categories: { id: number; name: string }[];
  forms: { id: number; name: string; categoryId: number }[];
  departments: { id: number; name: string }[];
  assignees: { id: number; name: string }[];
}
export async function ticketFilterChoices(scope: TicketAnalyticsScope, db: Queryable = getDbPool()): Promise<TicketFilterChoices> {
  const visible = scopeSql(scope);
  const [[categories], [forms], [departments], [assignees]] = await Promise.all([
    db.query<Row[]>("SELECT id, name FROM ticket_categories WHERE active = TRUE OR id IN (SELECT category_id FROM tickets) ORDER BY position, name"),
    db.query<Row[]>("SELECT t.id, t.name, rt.category_id FROM module_types t JOIN ticket_request_types rt ON rt.type_id = t.id WHERE t.module = 'TICKET' ORDER BY t.name"),
    db.query<Row[]>("SELECT id, name FROM departments WHERE active = TRUE OR id IN (SELECT requester_department_id FROM tickets WHERE requester_department_id IS NOT NULL) ORDER BY name"),
    // Only people who hold tickets this viewer may see (never a list of everyone's assignees).
    db.query<Row[]>(`SELECT DISTINCT a.id, a.name ${FROM} WHERE k.assignee_id IS NOT NULL AND ${visible.sql} ORDER BY a.name LIMIT 500`, visible.params),
  ]);
  return {
    categories: categories.map((row) => ({
      id: Number(row.id),
      name: String(row.name),
    })),
    forms: forms.map((row) => ({
      id: Number(row.id),
      name: String(row.name),
      categoryId: Number(row.category_id),
    })),
    departments: departments.map((row) => ({
      id: Number(row.id),
      name: String(row.name),
    })),
    assignees: assignees.map((row) => ({
      id: Number(row.id),
      name: String(row.name),
    })),
  };
}

// ---------------------------------------------------------------------------
// v1.112.0 (D-649): Time Analysis. The tickets raised in [from, to) (or, with no
// range, every ticket open now: not completed by IT), with every stage column,
// under the board's scope and filters; and their status events. Bounded like the
// board (20,000 tickets); the events are read only for those tickets, in chunks.
export interface TimeAnalysisTicket extends AnalyticsTicket {
  assignedAt: Date | null;
  workStartedAt: Date | null;
}
export async function timeAnalysisTickets(scope: TicketAnalyticsScope, range: { from: Date; to: Date } | null, filter?: TicketBoardFilter, db: Queryable = getDbPool()): Promise<TimeAnalysisTicket[]> {
  const visible = scopeSql(scope);
  const narrow = filterSql(filter, new Date());
  const where = range ? "k.submitted_at >= ? AND k.submitted_at < ?" : "k.status IN ('NEW', 'ASSIGNED', 'IN_PROGRESS', 'REOPENED')";
  const [rows] = await db.query<Row[]>(`${SELECT}, k.assigned_at, k.work_started_at ${FROM} WHERE ${where} AND ${visible.sql}${narrow.sql} ORDER BY k.id LIMIT 20000`, [...(range ? [range.from, range.to] : []), ...visible.params, ...narrow.params]);
  return rows.map((row) => ({ ...toTicket(row), assignedAt: date(row.assigned_at), workStartedAt: date(row.work_started_at) }));
}

export async function ticketStatusEvents(ticketIds: readonly number[], db: Queryable = getDbPool()): Promise<Map<number, { at: Date; action: string; to: string | null }[]>> {
  const out = new Map<number, { at: Date; action: string; to: string | null }[]>();
  for (let index = 0; index < ticketIds.length; index += 2000) {
    const chunk = ticketIds.slice(index, index + 2000);
    const [rows] = await db.query<Row[]>("SELECT ticket_id, action, to_status, created_at FROM ticket_events WHERE ticket_id IN (?) AND to_status IS NOT NULL ORDER BY ticket_id, created_at, id", [chunk]);
    for (const row of rows) {
      const id = Number(row.ticket_id);
      const list = out.get(id) ?? [];
      list.push({ at: new Date(row.created_at as string), action: String(row.action), to: row.to_status ? String(row.to_status) : null });
      out.set(id, list);
    }
  }
  return out;
}
