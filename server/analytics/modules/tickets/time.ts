import "server-only";
import {
  ticketStatusEvents,
  timeAnalysisTickets,
  type TimeAnalysisTicket,
} from "@/lib/db/repositories/ticket-analytics.repository";
import { loadWorkingCalendar } from "@/lib/db/repositories/calendar.repository";
import {
  parseAnalyticsQuery,
  type QuerySpec,
} from "@/server/analytics/core/query";
import {
  loadPagedRegister,
  type RegisterPage,
} from "@/server/analytics/core/register";
import {
  istEnd,
  istStart,
  type TicketBoardContext,
} from "@/server/analytics/modules/tickets/data";
import {
  AGE_BAND_KEYS,
  CLOSE_BAND_KEYS,
  NOW_VIEWS,
  TIME_SORTS,
  TIME_VIEWS,
  narrowTimes,
  sortTimes,
  summarise,
  summarisePending,
  ticketTimes,
  type PendingSummary,
  type TicketTimes,
  type TimeNarrow,
  type TimeSort,
  type TimeSummary,
  type TimeView,
} from "@/server/tickets/time-analysis";

// v1.112.0 (D-649..D-654): the Time Analysis tab of Ticket Analytics. It reads
// through the board's own context (ticketBoardContext: the scope from the viewer's
// scopes, My team = the whole reporting line, the period, and the validated
// category / form / department / priority filters) plus the Assignee filter, and
// works out every ticket's times once per request (server/tickets/time-analysis.ts).
// Its own drill keys live in TIME_QUERY_SPEC, apart from TICKET_QUERY_SPEC, so the
// board's address and its parity tests (v1.101.0, D-537) are untouched.
type Query = Record<string, string | undefined>;

export const TIME_QUERY_SPEC: QuerySpec = {
  defaultPeriod: "this_month",
  fields: {
    view: {
      kind: "enum",
      param: "tview",
      values: TIME_VIEWS,
      fallback: "raised",
    },
    band: {
      kind: "enum",
      param: "tband",
      values: [...new Set([...CLOSE_BAND_KEYS, ...AGE_BAND_KEYS])],
    },
    weekday: {
      kind: "enum",
      param: "wd",
      values: ["1", "2", "3", "4", "5", "6", "7"],
    },
    hour: {
      kind: "enum",
      param: "hr",
      values: Array.from({ length: 24 }, (_, hour) => String(hour)),
    },
    basis: {
      kind: "enum",
      param: "hb",
      values: ["received", "completed"],
      fallback: "received",
    },
    sort: { kind: "enum", param: "tsort", values: TIME_SORTS },
  },
};
export const TIME_PARAMS = [
  "tview",
  "tband",
  "wd",
  "hr",
  "hb",
  "tsort",
] as const;

export interface TimeQuery {
  view: TimeView;
  band: string | null;
  weekday: number | null;
  hour: number | null;
  basis: "received" | "completed";
  sort: TimeSort | null;
}
export function parseTimeQuery(raw: Query): TimeQuery {
  const parsed = parseAnalyticsQuery<{
    view: TimeView;
    band: string | null;
    weekday: string | null;
    hour: string | null;
    basis: "received" | "completed";
    sort: TimeSort | null;
  }>(raw, TIME_QUERY_SPEC);
  const nowView = NOW_VIEWS.includes(parsed.view);
  // A band belongs to its own list: ageing bands for the pending views, time-to-complete bands otherwise.
  const band =
    parsed.band &&
    (nowView ? AGE_BAND_KEYS : CLOSE_BAND_KEYS).includes(parsed.band)
      ? parsed.band
      : null;
  return {
    view: parsed.view,
    band,
    weekday: parsed.weekday ? Number(parsed.weekday) : null,
    hour: parsed.hour ? Number(parsed.hour) : null,
    basis: parsed.basis,
    sort: parsed.sort,
  };
}

export interface TimeAnalysisData {
  summary: TimeSummary;
  before: {
    total: number;
    completed: number;
    open: number;
    average: number | null;
  };
  pending: PendingSummary;
  register: RegisterPage<TicketTimes>;
  time: TimeQuery;
}

// Every ticket's times, worked out once (the working calendar read once, its holidays from `since`).
function timesOf(
  rows: TimeAnalysisTicket[],
  events: Awaited<ReturnType<typeof ticketStatusEvents>>,
  calendar: Awaited<ReturnType<typeof loadWorkingCalendar>>,
): TicketTimes[] {
  return rows.map((row) =>
    ticketTimes(row, events.get(row.id) ?? [], calendar),
  );
}

export async function loadTimeAnalysis(
  context: TicketBoardContext,
  raw: Query,
  options: { registerSize?: number; registerPage?: number } = {},
): Promise<TimeAnalysisData> {
  const { ticketScope, period, previous, query } = context;
  const filter = { ...context.filter, assigneeId: query.assigneeId };
  const time = parseTimeQuery(raw);
  const [rows, beforeRows, openRows, calendar] = await Promise.all([
    timeAnalysisTickets(
      ticketScope,
      { from: istStart(period.from), to: istEnd(period.to) },
      filter,
    ),
    timeAnalysisTickets(
      ticketScope,
      { from: istStart(previous.from), to: istEnd(previous.to) },
      filter,
    ),
    timeAnalysisTickets(ticketScope, null, filter),
    loadWorkingCalendar(
      undefined,
      previous.from < period.from ? previous.from : period.from,
    ),
  ]);
  const ids = [
    ...new Set([...rows, ...beforeRows, ...openRows].map((row) => row.id)),
  ];
  const events = await ticketStatusEvents(ids);
  const [now, then, open] = [
    timesOf(rows, events, calendar),
    timesOf(beforeRows, events, calendar),
    timesOf(openRows, events, calendar),
  ];
  const summary = summarise(now);
  const previousSummary = summarise(then);
  const narrow: TimeNarrow = {
    view: time.view,
    band: time.band,
    weekday: time.weekday,
    hour: time.hour,
    basis: time.basis,
    q: query.q,
  };
  const listed = sortTimes(
    narrowTimes(
      NOW_VIEWS.includes(time.view) ? open : now,
      narrow,
      context.now,
    ),
    time.sort,
    query.dir,
  );
  const register = await loadPagedRegister(
    async (offset, limit) => ({
      rows: listed.slice(offset, offset + limit),
      total: listed.length,
    }),
    options.registerPage ?? query.page,
    options.registerSize ?? query.size,
  );
  return {
    summary,
    before: {
      total: previousSummary.total,
      completed: previousSummary.completed,
      open: previousSummary.open,
      average: previousSummary.calendar.average,
    },
    pending: summarisePending(openRows, context.now),
    register,
    time,
  };
}
