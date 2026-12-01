import "server-only";
import { analyticsTickets, openTicketsInScope, ticketFilterChoices, ticketMonths, ticketRegister, type AnalyticsTicket, type RegisterRow, type TicketAnalyticsScope, type TicketBoardFilter, type TicketFilterChoices } from "@/lib/db/repositories/ticket-analytics.repository";
import { resolveScope, type Scope, type Viewer } from "@/server/analytics/scope";
import { comparisonPeriod, indiaToday, resolvePeriod, type CompareMode, type Period } from "@/server/analytics/periods";
import { isOverdue } from "@/server/tickets/rules";
import { ticketFinishedAt } from "@/server/tickets/status-summary";
import { ticketScopeFor } from "@/server/tickets/analytics-scope";
import {
  assigneeLoad,
  DEFAULT_GROUP,
  figuresOf,
  openByStatus,
  pageInfo,
  parseTicketBoardQuery,
  performanceByGroup,
  statusByGroup,
  ticketPeriodInput,
  type AssigneeLoad,
  type Figures,
  type GroupKey,
  type PageInfo,
  type PerformanceRow,
  type StatusGroupRow,
  type TicketBoardQuery,
  twelveMonths,
} from "@/server/tickets/analytics-board";

// v1.99.0 (D-506, D-512): what the Ticket board loads, tab by tab. The page and
// the tests call this directly; the scope is always resolved here from the
// scopes this viewer has (resolveScope), whatever the address says, and the
// filters are validated (parseTicketBoardQuery) before they reach SQL.
type Query = Record<string, string | undefined>;
const IST = 330 * 60_000;
export const istStart = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - IST);
export const istEnd = (day: string) => new Date(istStart(day).getTime() + 86_400_000);

export interface TicketBoardContext {
  scope: Scope;
  scopes: Scope[];
  ticketScope: TicketAnalyticsScope;
  period: Period;
  previous: Period;
  compare: CompareMode;
  query: TicketBoardQuery;
  filter: TicketBoardFilter; // the board-wide filters (category, form, department, priority)
  now: Date;
}

export async function ticketBoardContext(viewer: Viewer, raw: Query, now = new Date()): Promise<TicketBoardContext> {
  const { scope, scopes } = await resolveScope(raw.scope, viewer);
  const ticketScope = await ticketScopeFor(scope, viewer);
  const period = resolvePeriod(ticketPeriodInput(raw), indiaToday(now));
  const compare: CompareMode = raw.compare === "LAST_YEAR" ? "LAST_YEAR" : "PREVIOUS";
  const previous = comparisonPeriod(period, compare);
  const query = parseTicketBoardQuery(raw);
  const filter: TicketBoardFilter = { categoryId: query.categoryId, typeId: query.typeId, departmentId: query.departmentId, priority: query.priority };
  return { scope, scopes, ticketScope, period, previous, compare, query, filter, now };
}

export const effectiveGroup = (query: TicketBoardQuery, tab: "status" | "performance"): GroupKey => query.group ?? DEFAULT_GROUP[tab];

// --- Overview ---
export interface OverviewData {
  now: Figures;
  then: Figures;
  openNow: number;
  awaiting: number;
  overdueNow: number;
  byStatus: ReturnType<typeof openByStatus>;
  assignees: AssigneeLoad[];
  months: { month: string; raised: number; completed: number; autoClosed: number }[];
  departments: { rows: StatusGroupRow[]; total: StatusGroupRow };
  overdueTop: AnalyticsTicket[]; // the first 20 overdue now (Target date order)
  overdueCount: number;
}

export async function loadOverview(context: TicketBoardContext): Promise<OverviewData> {
  const { ticketScope, period, previous, filter, now } = context;
  // The twelve months end with the period's last month, or this month when the period runs into the future.
  const today = indiaToday(now);
  const months = twelveMonths(period.to > today ? today : period.to);
  const [rows, before, open, monthRows] = await Promise.all([
    analyticsTickets(ticketScope, istStart(period.from), istEnd(period.to), undefined, filter),
    analyticsTickets(ticketScope, istStart(previous.from), istEnd(previous.to), undefined, filter),
    openTicketsInScope(ticketScope, undefined, filter),
    ticketMonths(ticketScope, istStart(`${months[0]}-01`), undefined, filter),
  ]);
  const byMonth = new Map(monthRows.map((row) => [row.month, row]));
  const overdue = open.filter((row) => isOverdue(row, now)).sort((a, b) => (a.dueAt?.getTime() ?? 0) - (b.dueAt?.getTime() ?? 0) || a.id - b.id);
  return {
    now: figuresOf(rows),
    then: figuresOf(before),
    openNow: open.filter((row) => ticketFinishedAt(row) === null).length,
    awaiting: open.filter((row) => row.status === "AWAITING_CONFIRMATION").length,
    overdueNow: overdue.length,
    byStatus: openByStatus(open),
    assignees: assigneeLoad(open, now),
    months: months.map((month) => byMonth.get(month) ?? { month, raised: 0, completed: 0, autoClosed: 0 }),
    departments: statusByGroup(rows, "department", now),
    overdueTop: overdue.slice(0, 20),
    overdueCount: overdue.length,
  };
}

// --- Status by Department and Performance Analysis (aggregated, small) ---
export async function loadStatus(context: TicketBoardContext): Promise<{ group: GroupKey; rows: StatusGroupRow[]; total: StatusGroupRow }> {
  const group = effectiveGroup(context.query, "status");
  const rows = await analyticsTickets(context.ticketScope, istStart(context.period.from), istEnd(context.period.to), undefined, context.filter);
  return { group, ...statusByGroup(rows, group, context.now) };
}

export async function loadPerformance(context: TicketBoardContext): Promise<{ group: GroupKey; rows: PerformanceRow[]; total: PerformanceRow }> {
  const group = effectiveGroup(context.query, "performance");
  const rows = await analyticsTickets(context.ticketScope, istStart(context.period.from), istEnd(context.period.to), undefined, context.filter);
  return { group, ...performanceByGroup(rows, group) };
}

// --- Registers (server-side pages) ---
export interface RegisterPage {
  rows: RegisterRow[];
  page: PageInfo;
}
export function registerFilter(context: TicketBoardContext): TicketBoardFilter {
  const { query } = context;
  return { ...context.filter, assigneeId: query.assigneeId, requesterId: query.requesterId, status: query.status, timeliness: query.timeliness };
}

export async function loadRegister(context: TicketBoardContext, view = context.query.view, size: number = context.query.size): Promise<RegisterPage> {
  const { query } = context;
  const base = { view, from: istStart(context.period.from), to: istEnd(context.period.to), filter: registerFilter(context), q: query.q, sort: query.sort, dir: query.dir, now: context.now };
  // A page past the end shows the last page (the count decides).
  let result = await ticketRegister(context.ticketScope, { ...base, offset: (query.page - 1) * size, limit: size });
  let page = pageInfo(result.total, query.page, size);
  if (result.total > 0 && result.rows.length === 0 && page.page !== query.page) result = await ticketRegister(context.ticketScope, { ...base, offset: page.offset, limit: size });
  page = pageInfo(result.total, page.page, size);
  return { rows: result.rows, page };
}

// --- Live Operations ---
export interface LiveData {
  byStatus: ReturnType<typeof openByStatus>;
  assignees: AssigneeLoad[];
  overdue: RegisterPage;
}
export async function loadLive(context: TicketBoardContext): Promise<LiveData> {
  const [open, overdue] = await Promise.all([openTicketsInScope(context.ticketScope, undefined, context.filter), loadRegister(context, "overdue")]);
  return { byStatus: openByStatus(open), assignees: assigneeLoad(open, context.now), overdue };
}

export async function loadChoices(context: TicketBoardContext): Promise<TicketFilterChoices> {
  return ticketFilterChoices(context.ticketScope);
}
