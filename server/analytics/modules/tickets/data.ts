import "server-only";
import { analyticsTickets, openTicketsInScope, ticketFilterChoices, ticketMonths, ticketRegister, ticketsClosedBetween, type AnalyticsTicket, type RegisterRow, type TicketAnalyticsScope, type TicketBoardFilter, type TicketFilterChoices } from "@/lib/db/repositories/ticket-analytics.repository";
import type { Viewer } from "@/server/analytics/scope";
import { indiaToday } from "@/server/analytics/periods";
import { analyticsContext, istEnd, istStart, type AnalyticsContext } from "@/server/analytics/core/context";
import { loadPagedRegister } from "@/server/analytics/core/register";
import { TICKET_QUERY_SPEC } from "@/server/analytics/modules/tickets/spec";
import { endOfIndiaDay, ticketFinishedAt, ticketOverdueNow } from "@/server/tickets/status-summary";
import { ticketScopeFor } from "@/server/tickets/analytics-scope";
import {
  assigneeLoad,
  DEFAULT_GROUP,
  figuresOf,
  openByStatus,
  performanceByGroup,
  statusByGroup,
  type AssigneeLoad,
  type Figures,
  type GroupKey,
  type PageInfo,
  type PerformanceRow,
  type StatusGroupRow,
  type TicketBoardQuery,
  twelveMonths,
} from "@/server/tickets/analytics-board";

// v1.99.0 (D-506, D-512) → v1.101.0 (D-533, D-537): what the Ticket Analytics
// module loads, tab by tab, on the shared foundation: the context comes from
// analyticsContext (scope resolved from the viewer's scopes, period with the
// module default, the address validated by TICKET_QUERY_SPEC) plus the ticket
// scope adapter; registers page through loadPagedRegister. The figures are the
// v1.99.0 formulas, unchanged (server/tickets/analytics-board.ts); the parity
// test (tests/integration/v1101-ticket-parity.int.test.ts) proves the output is
// identical to v1.99.0's.
type Query = Record<string, string | undefined>;
export { istEnd, istStart };

export interface TicketBoardContext extends AnalyticsContext<TicketBoardQuery> {
  ticketScope: TicketAnalyticsScope;
  filter: TicketBoardFilter; // the board-wide filters (category, form, department, priority)
}

export async function ticketBoardContext(viewer: Viewer, raw: Query, now = new Date()): Promise<TicketBoardContext> {
  const base = await analyticsContext<TicketBoardQuery>(viewer, raw, TICKET_QUERY_SPEC, now);
  const ticketScope = await ticketScopeFor(base.scope, viewer);
  const query = base.query;
  const filter: TicketBoardFilter = { categoryId: query.categoryId, typeId: query.typeId, departmentId: query.departmentId, priority: query.priority };
  return { ...base, ticketScope, filter };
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
  overdueTop: AnalyticsTicket[]; // the first 20 overdue now (due order: the Target date, else the Required date)
  overdueCount: number;
  // v1.103.0 (D-564, TD-057): closed in the period and in the comparison period, by the closing date.
  closedByDate: number;
  closedByDateBefore: number;
}

export async function loadOverview(context: TicketBoardContext): Promise<OverviewData> {
  const { ticketScope, period, previous, filter, now } = context;
  // The twelve months end with the period's last month, or this month when the period runs into the future.
  const today = indiaToday(now);
  const months = twelveMonths(period.to > today ? today : period.to);
  const [rows, before, open, monthRows, closedByDate, closedByDateBefore] = await Promise.all([
    analyticsTickets(ticketScope, istStart(period.from), istEnd(period.to), undefined, filter),
    analyticsTickets(ticketScope, istStart(previous.from), istEnd(previous.to), undefined, filter),
    openTicketsInScope(ticketScope, undefined, filter),
    ticketMonths(ticketScope, istStart(`${months[0]}-01`), undefined, filter),
    ticketsClosedBetween(ticketScope, istStart(period.from), istEnd(period.to), undefined, filter),
    ticketsClosedBetween(ticketScope, istStart(previous.from), istEnd(previous.to), undefined, filter),
  ]);
  const byMonth = new Map(monthRows.map((row) => [row.month, row]));
  // v1.103.0 (D-565, TD-058): overdue = ticketOverdueNow (the Target date, else the Required date), in due order.
  const dueOf = (row: AnalyticsTicket) => (row.dueAt ?? (row.requiredOn ? endOfIndiaDay(row.requiredOn) : null))?.getTime() ?? 0;
  const overdue = open.filter((row) => ticketOverdueNow(row, now)).sort((a, b) => dueOf(a) - dueOf(b) || a.id - b.id);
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
    closedByDate,
    closedByDateBefore,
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
  return loadPagedRegister((offset, limit) => ticketRegister(context.ticketScope, { ...base, offset, limit }), query.page, size);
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

// The parity test's view of the module (tests/integration/v1101-ticket-parity.int.test.ts).
export const ticketParityApi = {
  context: ticketBoardContext,
  overview: loadOverview,
  status: loadStatus,
  performance: loadPerformance,
  live: loadLive,
  register: loadRegister,
  choices: loadChoices,
};
