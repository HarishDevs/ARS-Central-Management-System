import {
  TICKET_PRIORITIES,
  TICKET_PRIORITY_LABEL,
  type TicketPriority,
} from "@/server/modules/settings";
import { ticketFinishedAt } from "@/server/tickets/status-summary";
import {
  workingHoursBetween,
  type WorkingCalendar,
} from "@/server/workflows/calendar";

// v1.112.0 (D-649..D-654; owner's request of 5 Dec 2026, "Time Analysis"): how
// long IT takes to handle and complete tickets. Pure: no database, no React.
// Every rule here is in the metric dictionary (server/analytics/dictionary/ticket-time.ts)
// and tested in tests/tickets/time-analysis.test.ts.
//
// Definitions (D-650, D-651):
//  - Time to complete (the headline "time to close" of the KPIs and sections 01–06,
//    08 and 09): raised → completed by IT. Completed = the moment IT marked the work
//    done (ticketFinishedAt: resolved_at while Awaiting confirmation or Closed, else
//    closed_at for a ticket closed without one), the owner's D-501 basis. The
//    requester's confirmation time is shown apart (Confirmation stage), never inside.
//  - Reopened tickets: end to end, from the first raise to the LATEST completion (the
//    latest closure); the FIRST closure is the first time IT completed it (the first
//    WORK_COMPLETED event). IT work is summed over the rounds (each reopen starts one).
//  - Stages: Response raised → first response; Assignment first response → first
//    assignment; Pickup first assignment → first work started; IT work Σ(work started
//    → completed) per round; Confirmation completed by IT → closed; Total raised → closed.
//  - A missing moment makes that stage N/A (null), never 0, never invented.
//  - Calendar hours: plain elapsed time. Working hours: the approval clock's working
//    calendar (server/workflows/calendar.ts: working days and holidays, D-067), D-652.
//  - India time (UTC+5:30) for hours of the day and weekdays.

export interface TimeEvent {
  at: Date;
  action: string;
  to: string | null; // the status it moved to (ticket_events.to_status)
}

export interface TimeTicketInput {
  id: number;
  ticketNo: string;
  title: string;
  categoryId: number;
  categoryName: string;
  typeId: number;
  typeName: string;
  priority: TicketPriority;
  status: string;
  closeKind: string | null;
  departmentId: number | null;
  departmentName: string | null;
  requesterName: string;
  assigneeId: number | null;
  assigneeName: string | null;
  submittedAt: Date;
  firstResponseAt: Date | null;
  assignedAt: Date | null;
  workStartedAt: Date | null;
  resolvedAt: Date | null;
  closedAt: Date | null;
  reopenCount: number;
}

export interface Span {
  calendar: number; // hours
  working: number; // hours
}

export interface TicketTimes extends TimeTicketInput {
  completed: boolean; // completed by IT (Awaiting confirmation or Closed)
  finishedAt: Date | null; // the latest completion (latest closure)
  firstCompletedAt: Date | null; // the first completion (first closure)
  firstAssignedAt: Date | null;
  firstWorkStartedAt: Date | null;
  rounds: number; // 1 + reopens
  toComplete: Span | null; // raised → completed by IT (the headline)
  response: Span | null;
  assignment: Span | null;
  pickup: Span | null;
  itWork: Span | null;
  confirmation: Span | null;
  total: Span | null; // raised → closed
}

const HOUR = 3_600_000;
const IST = 330 * 60_000;
const ASSIGN_ACTIONS = new Set([
  "ASSIGNED",
  "REASSIGNED",
  "REASSIGNED_AFTER_REOPEN",
]);

export function span(
  from: Date | null,
  to: Date | null,
  calendar: WorkingCalendar,
): Span | null {
  if (!from || !to || to.getTime() < from.getTime()) return null;
  const working = workingHoursBetween(from, to, calendar);
  return working === null
    ? null
    : { calendar: (to.getTime() - from.getTime()) / HOUR, working };
}

const sumSpans = (spans: Span[]): Span | null =>
  spans.length
    ? {
        calendar: spans.reduce((s, x) => s + x.calendar, 0),
        working: spans.reduce((s, x) => s + x.working, 0),
      }
    : null;

// One ticket's times, from its columns and its status events (oldest first).
export function ticketTimes(
  ticket: TimeTicketInput,
  events: readonly TimeEvent[],
  calendar: WorkingCalendar,
): TicketTimes {
  const finishedAt = ticketFinishedAt({
    status: ticket.status,
    resolvedAt: ticket.resolvedAt,
    closedAt: ticket.closedAt,
  });
  const ordered = [...events].sort((a, b) => a.at.getTime() - b.at.getTime());
  // Rounds: the first starts at the raise, each reopen starts the next one.
  const rounds: { start: Date | null; done: Date | null }[] = [
    { start: null, done: null },
  ];
  let firstAssignedAt: Date | null = null;
  let firstCompletedAt: Date | null = null;
  for (const event of ordered) {
    const round = rounds[rounds.length - 1]!;
    if (event.to === "REOPENED") {
      rounds.push({ start: null, done: null });
      continue;
    }
    if (
      !firstAssignedAt &&
      (ASSIGN_ACTIONS.has(event.action) || event.to === "ASSIGNED")
    )
      firstAssignedAt = event.at;
    if (event.to === "IN_PROGRESS" && !round.start && !round.done)
      round.start = event.at;
    if (
      (event.to === "AWAITING_CONFIRMATION" || event.to === "CLOSED") &&
      !round.done
    ) {
      round.done = event.at;
      if (!firstCompletedAt) firstCompletedAt = event.at;
    }
  }
  const simple = ticket.reopenCount === 0;
  // Without events (older data), or an event missing: the columns fill the gap, only when the
  // ticket was never reopened (a reopen overwrites them, so they would mix rounds).
  if (simple) {
    firstAssignedAt ??= ticket.assignedAt;
    const only = rounds[0]!;
    if (rounds.length === 1) rounds[0] = { start: only.start ?? ticket.workStartedAt, done: only.done ?? finishedAt };
  }
  if (!firstCompletedAt && simple) firstCompletedAt = finishedAt;
  const firstWorkStartedAt = rounds.find((round) => round.start)?.start ?? null;
  const work = rounds
    .map((round) => span(round.start, round.done, calendar))
    .filter((item): item is Span => item !== null);
  const closed = ticket.status === "CLOSED" ? ticket.closedAt : null;
  return {
    ...ticket,
    completed: finishedAt !== null,
    finishedAt,
    firstCompletedAt,
    firstAssignedAt,
    firstWorkStartedAt,
    rounds: Math.max(rounds.length, ticket.reopenCount + 1),
    toComplete: span(ticket.submittedAt, finishedAt, calendar),
    response: span(ticket.submittedAt, ticket.firstResponseAt, calendar),
    assignment: span(ticket.firstResponseAt, firstAssignedAt, calendar),
    pickup: span(firstAssignedAt, firstWorkStartedAt, calendar),
    itWork: sumSpans(work),
    confirmation:
      ticket.status === "CLOSED" && ticket.resolvedAt
        ? span(ticket.resolvedAt, closed, calendar)
        : null,
    total: span(ticket.submittedAt, closed, calendar),
  };
}

// --- Statistics ------------------------------------------------------------------
// Percentiles by linear interpolation between the closest ranks (Excel PERCENTILE.INC);
// the median is the 50th percentile. null when there is nothing to measure.
export function percentile(
  values: readonly number[],
  p: number,
): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (Math.min(100, Math.max(0, p)) / 100) * (sorted.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  return sorted[low]! + (sorted[high]! - sorted[low]!) * (rank - low);
}
export const average = (values: readonly number[]): number | null =>
  values.length ? values.reduce((s, v) => s + v, 0) / values.length : null;
export const median = (values: readonly number[]) => percentile(values, 50);
export const share = (part: number, whole: number): number | null =>
  whole ? (part / whole) * 100 : null;

// --- Bands -----------------------------------------------------------------------
export interface Band {
  key: string;
  label: string;
  min: number; // hours, inclusive
  max: number; // hours, exclusive
}
export const CLOSE_BANDS: readonly Band[] = [
  { key: "lt1", label: "Under 1 hour", min: 0, max: 1 },
  { key: "h1_2", label: "1–2 hours", min: 1, max: 2 },
  { key: "h2_4", label: "2–4 hours", min: 2, max: 4 },
  { key: "h4_8", label: "4–8 hours", min: 4, max: 8 },
  { key: "h8_12", label: "8–12 hours", min: 8, max: 12 },
  { key: "h12_24", label: "12–24 hours", min: 12, max: 24 },
  { key: "d1_2", label: "1–2 days", min: 24, max: 48 },
  { key: "gt2d", label: "Over 2 days", min: 48, max: Infinity },
];
export const AGE_BANDS: readonly Band[] = [
  { key: "lt4", label: "Under 4 hours", min: 0, max: 4 },
  { key: "h4_8", label: "4–8 hours", min: 4, max: 8 },
  { key: "h8_24", label: "8–24 hours", min: 8, max: 24 },
  { key: "d1_2", label: "1–2 days", min: 24, max: 48 },
  { key: "d2_7", label: "2–7 days", min: 48, max: 168 },
  { key: "gt7d", label: "Over 7 days", min: 168, max: Infinity },
];
export const CLOSE_BAND_KEYS = CLOSE_BANDS.map((band) => band.key);
export const AGE_BAND_KEYS = AGE_BANDS.map((band) => band.key);
export const bandOf = (hours: number, bands: readonly Band[]): Band =>
  bands.find((band) => hours >= band.min && hours < band.max) ??
  bands[bands.length - 1]!;

// --- India time --------------------------------------------------------------------
export const WEEKDAY_LABEL = [
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
  "Sun",
] as const;
// 1 = Monday … 7 = Sunday, and the hour 0–23, in India time.
export function istSlot(moment: Date): { weekday: number; hour: number } {
  const local = new Date(moment.getTime() + IST);
  const day = local.getUTCDay();
  return { weekday: day === 0 ? 7 : day, hour: local.getUTCHours() };
}
export const hourLabel = (hour: number) =>
  `${String(hour).padStart(2, "0")}:00`;

// --- Pending (open now) ---------------------------------------------------------------
// Open = not completed by IT (New, Assigned, In progress, Reopened), as Live Operations.
export const IT_OPEN_STATUSES = [
  "NEW",
  "ASSIGNED",
  "IN_PROGRESS",
  "REOPENED",
] as const;
// D-653: "above Normal" = every priority except Normal (Critical, Most Important, Important, High).
export const ABOVE_NORMAL: readonly TicketPriority[] = TICKET_PRIORITIES.filter(
  (key) => key !== "NORMAL",
);
export const ageHours = (ticket: { submittedAt: Date }, now: Date) =>
  Math.max(0, (now.getTime() - ticket.submittedAt.getTime()) / HOUR);

// --- The page's figures --------------------------------------------------------------
export interface Stats {
  count: number;
  average: number | null;
  median: number | null;
  p90: number | null;
  max: number | null;
}
export function statsOf(values: readonly number[]): Stats {
  return {
    count: values.length,
    average: average(values),
    median: median(values),
    p90: percentile(values, 90),
    max: values.length ? Math.max(...values) : null,
  };
}

export interface GroupTime {
  id: number; // 0 = none (no department / not assigned)
  name: string;
  total: number;
  completed: number;
  open: number;
  average: number | null; // time to complete, calendar hours
  median: number | null;
  max: number | null;
  over8: number;
  over24: number;
  reopened: number;
  avgResponse: number | null;
}

export interface TimeSummary {
  total: number;
  completed: number;
  open: number;
  completedPct: number | null;
  openPct: number | null;
  calendar: Stats; // time to complete
  working: Stats;
  fastest: TicketTimes | null;
  longest: TicketTimes | null;
  within8: number;
  within24: number;
  bands: { key: string; label: string; count: number; pct: number | null }[];
  departments: GroupTime[];
  employees: GroupTime[];
  categories: GroupTime[];
  priorities: (GroupTime & { key: TicketPriority })[];
  heat: { received: number[][]; completed: number[][] }; // [weekday 0–6][hour 0–23]
  hourly: { received: number[]; completed: number[] };
  busiestDay: { weekday: number; count: number } | null;
  busiestHour: { hour: number; count: number } | null;
  workingShare: {
    calendar: number | null;
    working: number | null;
    nonWorking: number | null;
    workingPct: number | null;
  };
}

const hoursOf = (
  rows: readonly TicketTimes[],
  pick: (row: TicketTimes) => Span | null,
  part: keyof Span,
) =>
  rows
    .map(pick)
    .filter((item): item is Span => item !== null)
    .map((item) => item[part]);

function groupTime(
  id: number,
  name: string,
  rows: readonly TicketTimes[],
): GroupTime {
  const hours = hoursOf(rows, (row) => row.toComplete, "calendar");
  return {
    id,
    name,
    total: rows.length,
    completed: rows.filter((row) => row.completed).length,
    open: rows.filter((row) => !row.completed).length,
    average: average(hours),
    median: median(hours),
    max: hours.length ? Math.max(...hours) : null,
    over8: hours.filter((value) => value > 8).length,
    over24: hours.filter((value) => value > 24).length,
    reopened: rows.filter((row) => row.reopenCount > 0).length,
    avgResponse: average(hoursOf(rows, (row) => row.response, "calendar")),
  };
}

function groupBy(
  rows: readonly TicketTimes[],
  key: (row: TicketTimes) => [number, string],
): GroupTime[] {
  const groups = new Map<number, { name: string; rows: TicketTimes[] }>();
  for (const row of rows) {
    const [id, name] = key(row);
    const group = groups.get(id) ?? { name, rows: [] };
    group.rows.push(row);
    groups.set(id, group);
  }
  return [...groups.entries()].map(([id, group]) =>
    groupTime(id, group.name, group.rows),
  );
}
// Slowest first; groups with no completed ticket (N/A) last, then by name.
const byAverage = (a: GroupTime, b: GroupTime) =>
  (a.average === null) !== (b.average === null)
    ? a.average === null
      ? 1
      : -1
    : (b.average ?? 0) - (a.average ?? 0) || a.name.localeCompare(b.name);

export function summarise(rows: readonly TicketTimes[]): TimeSummary {
  const done = rows.filter((row) => row.completed && row.toComplete);
  const calendarHours = done.map((row) => row.toComplete!.calendar);
  const workingHours = done.map((row) => row.toComplete!.working);
  const completed = rows.filter((row) => row.completed).length;
  const sortedDone = [...done].sort(
    (a, b) => a.toComplete!.calendar - b.toComplete!.calendar || a.id - b.id,
  );
  const heat = {
    received: Array.from({ length: 7 }, () => Array<number>(24).fill(0)),
    completed: Array.from({ length: 7 }, () => Array<number>(24).fill(0)),
  };
  for (const row of rows) {
    const slot = istSlot(row.submittedAt);
    heat.received[slot.weekday - 1]![slot.hour]! += 1;
    if (row.finishedAt) {
      const end = istSlot(row.finishedAt);
      heat.completed[end.weekday - 1]![end.hour]! += 1;
    }
  }
  const hourly = {
    received: Array.from({ length: 24 }, (_, h) =>
      heat.received.reduce((s, day) => s + day[h]!, 0),
    ),
    completed: Array.from({ length: 24 }, (_, h) =>
      heat.completed.reduce((s, day) => s + day[h]!, 0),
    ),
  };
  const perDay = heat.received.map((day) => day.reduce((s, v) => s + v, 0));
  const topDay = Math.max(0, ...perDay);
  const topHour = Math.max(0, ...hourly.received);
  const sumCalendar = calendarHours.reduce((s, v) => s + v, 0);
  const sumWorking = workingHours.reduce((s, v) => s + v, 0);
  const calendar = statsOf(calendarHours);
  const working = statsOf(workingHours);
  return {
    total: rows.length,
    completed,
    open: rows.length - completed,
    completedPct: share(completed, rows.length),
    openPct: share(rows.length - completed, rows.length),
    calendar,
    working,
    fastest: sortedDone[0] ?? null,
    longest: sortedDone[sortedDone.length - 1] ?? null,
    within8: calendarHours.filter((value) => value <= 8).length,
    within24: calendarHours.filter((value) => value <= 24).length,
    bands: CLOSE_BANDS.map((band) => {
      const count = calendarHours.filter(
        (value) => bandOf(value, CLOSE_BANDS).key === band.key,
      ).length;
      return {
        key: band.key,
        label: band.label,
        count,
        pct: share(count, calendarHours.length),
      };
    }),
    departments: groupBy(rows, (row) => [
      row.departmentId ?? 0,
      row.departmentName ?? "No department",
    ]).sort(byAverage),
    employees: groupBy(rows, (row) => [
      row.assigneeId ?? 0,
      row.assigneeName ?? "Not assigned",
    ]).sort((a, b) =>
      (a.id === 0) !== (b.id === 0)
        ? a.id === 0
          ? 1
          : -1
        : b.completed - a.completed || a.name.localeCompare(b.name),
    ),
    categories: groupBy(rows, (row) => [row.categoryId, row.categoryName]).sort(
      byAverage,
    ),
    priorities: TICKET_PRIORITIES.map((key) => ({
      key,
      ...groupTime(
        0,
        TICKET_PRIORITY_LABEL[key],
        rows.filter((row) => row.priority === key),
      ),
    })).filter((row) => row.total > 0),
    heat,
    hourly,
    busiestDay: topDay
      ? { weekday: perDay.indexOf(topDay) + 1, count: topDay }
      : null,
    busiestHour: topHour
      ? { hour: hourly.received.indexOf(topHour), count: topHour }
      : null,
    workingShare: {
      calendar: calendar.average,
      working: working.average,
      nonWorking:
        calendar.average === null || working.average === null
          ? null
          : calendar.average - working.average,
      workingPct: sumCalendar > 0 ? (sumWorking / sumCalendar) * 100 : null,
    },
  };
}

export interface PendingSummary {
  total: number;
  bands: { key: string; label: string; count: number; pct: number | null }[];
  oldest: (TimeTicketInput & { ageHours: number })[];
  unassigned: number;
  aboveNormal: number;
}
export function summarisePending(
  rows: readonly TimeTicketInput[],
  now: Date,
  top = 5,
): PendingSummary {
  const open = rows
    .filter((row) =>
      (IT_OPEN_STATUSES as readonly string[]).includes(row.status),
    )
    .map((row) => ({ ...row, ageHours: ageHours(row, now) }));
  return {
    total: open.length,
    bands: AGE_BANDS.map((band) => {
      const count = open.filter(
        (row) => bandOf(row.ageHours, AGE_BANDS).key === band.key,
      ).length;
      return {
        key: band.key,
        label: band.label,
        count,
        pct: share(count, open.length),
      };
    }),
    oldest: [...open]
      .sort((a, b) => b.ageHours - a.ageHours || a.id - b.id)
      .slice(0, top),
    unassigned: open.filter((row) => row.assigneeId === null).length,
    aboveNormal: open.filter((row) => ABOVE_NORMAL.includes(row.priority))
      .length,
  };
}

// --- The register's narrowing (section 10 and every drill) ------------------------------
export const TIME_VIEWS = [
  "raised",
  "completed",
  "open",
  "within8",
  "within24",
  "over8",
  "over24",
  "reopened",
  "pending",
  "unassigned",
  "above_normal",
] as const;
export type TimeView = (typeof TIME_VIEWS)[number];
// Views over the open-now tickets (the period doesn't apply), like Live Operations.
export const NOW_VIEWS: readonly TimeView[] = [
  "pending",
  "unassigned",
  "above_normal",
];
export const TIME_VIEW_LABEL: Record<TimeView, string> = {
  raised: "Raised in the period",
  completed: "Completed by IT",
  open: "Not completed yet",
  within8: "Completed within 8 hours",
  within24: "Completed within 24 hours",
  over8: "Took over 8 hours",
  over24: "Took over 24 hours",
  reopened: "Reopened",
  pending: "Pending now",
  unassigned: "Pending now, not assigned",
  above_normal: "Pending now, above Normal priority",
};
export const TIME_SORTS = [
  "number",
  "title",
  "department",
  "category",
  "priority",
  "assignee",
  "status",
  "raised",
  "first_response",
  "assigned",
  "started",
  "completed",
  "closed",
  "working",
  "calendar",
] as const;
export type TimeSort = (typeof TIME_SORTS)[number];

export interface TimeNarrow {
  view: TimeView;
  band: string | null; // CLOSE_BANDS key, or AGE_BANDS key for now views
  weekday: number | null; // 1–7
  hour: number | null; // 0–23
  basis: "received" | "completed";
  q: string;
}

export function narrowTimes(
  rows: readonly TicketTimes[],
  narrow: TimeNarrow,
  now: Date,
): TicketTimes[] {
  const hours = (row: TicketTimes) => row.toComplete?.calendar ?? null;
  const nowView = NOW_VIEWS.includes(narrow.view);
  const needle = narrow.q.trim().toLowerCase();
  return rows.filter((row) => {
    switch (narrow.view) {
      case "completed":
        if (!row.completed) return false;
        break;
      case "open":
        if (row.completed) return false;
        break;
      case "within8":
      case "within24":
      case "over8":
      case "over24": {
        const value = hours(row);
        const limit = narrow.view.endsWith("24") ? 24 : 8;
        if (
          value === null ||
          (narrow.view.startsWith("within") ? value > limit : value <= limit)
        )
          return false;
        break;
      }
      case "reopened":
        if (row.reopenCount === 0) return false;
        break;
      case "unassigned":
        if (row.assigneeId !== null) return false;
        break;
      case "above_normal":
        if (!ABOVE_NORMAL.includes(row.priority)) return false;
        break;
      default:
        break;
    }
    if (narrow.band) {
      if (nowView) {
        if (bandOf(ageHours(row, now), AGE_BANDS).key !== narrow.band)
          return false;
      } else {
        const value = hours(row);
        if (value === null || bandOf(value, CLOSE_BANDS).key !== narrow.band)
          return false;
      }
    }
    if (narrow.weekday !== null || narrow.hour !== null) {
      const moment =
        narrow.basis === "completed" ? row.finishedAt : row.submittedAt;
      if (!moment) return false;
      const slot = istSlot(moment);
      if (narrow.weekday !== null && slot.weekday !== narrow.weekday)
        return false;
      if (narrow.hour !== null && slot.hour !== narrow.hour) return false;
    }
    if (
      needle &&
      !`${row.ticketNo} ${row.title} ${row.requesterName} ${row.assigneeName ?? ""}`
        .toLowerCase()
        .includes(needle)
    )
      return false;
    return true;
  });
}

const PRIORITY_RANK = (key: TicketPriority) => TICKET_PRIORITIES.indexOf(key);
export function sortTimes(
  rows: readonly TicketTimes[],
  sort: TimeSort | null,
  dir: "asc" | "desc",
): TicketTimes[] {
  const value = (row: TicketTimes): string | number | null => {
    switch (sort) {
      case "number":
        return row.ticketNo;
      case "title":
        return row.title.toLowerCase();
      case "department":
        return row.departmentName?.toLowerCase() ?? null;
      case "category":
        return row.categoryName.toLowerCase();
      case "priority":
        return PRIORITY_RANK(row.priority);
      case "assignee":
        return row.assigneeName?.toLowerCase() ?? null;
      case "status":
        return row.status;
      case "first_response":
        return row.firstResponseAt?.getTime() ?? null;
      case "assigned":
        return row.firstAssignedAt?.getTime() ?? null;
      case "started":
        return row.firstWorkStartedAt?.getTime() ?? null;
      case "completed":
        return row.finishedAt?.getTime() ?? null;
      case "closed":
        return row.status === "CLOSED"
          ? (row.closedAt?.getTime() ?? null)
          : null;
      case "working":
        return row.toComplete?.working ?? null;
      case "calendar":
        return row.toComplete?.calendar ?? null;
      default:
        return row.submittedAt.getTime();
    }
  };
  // No sort chosen: newest raised first (the Ticket register's default). N/A always last.
  const direction = sort ? (dir === "desc" ? -1 : 1) : -1;
  return [...rows].sort((a, b) => {
    const left = value(a);
    const right = value(b);
    if ((left === null) !== (right === null)) return left === null ? 1 : -1;
    if (left === null || right === null) return b.id - a.id;
    const compared =
      typeof left === "number" && typeof right === "number"
        ? left - right
        : String(left).localeCompare(String(right));
    return compared * direction || b.id - a.id;
  });
}

// Hours as people read them: minutes under an hour, hours with one decimal under two days, else days.
export function hoursText(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours)) return "N/A";
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  if (hours < 48) return `${hours.toFixed(1)} h`;
  return `${(hours / 24).toFixed(1)} days`;
}
export const pctText = (value: number | null) =>
  value === null ? "N/A" : `${Math.round(value)}%`;
