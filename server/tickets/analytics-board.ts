import { TICKET_PRIORITIES, TICKET_PRIORITY_LABEL, type TicketPriority } from "@/server/modules/settings";
import { TICKET_STATUSES, TICKET_STATUS_LABEL, isOverdue, type TicketStatus } from "@/server/tickets/rules";
import { PAGE_SIZES } from "@/server/tickets/paging";
import { classifyTicket, ticketFinishedAt, type StatusCounts, type TicketTimeliness } from "@/server/tickets/status-summary";

// v1.99.0 (D-506..D-513, owner's Ticket Analytics brief, 1 Dec 2026): the pure
// rules of the redesigned Ticket board. No database, no React. The figures use
// the same formulas as before (D-501..D-505): only the grouping, the Total
// rows, the address (query string) and the page maths are new.

// --- Tabs and the address ---------------------------------------------------
export const TICKET_TABS = [
  { key: "overview", label: "Overview" },
  { key: "status", label: "Status by Department" },
  { key: "performance", label: "Performance Analysis" },
  { key: "live", label: "Live Operations" },
  { key: "register", label: "Ticket Register" },
] as const;
export type TicketTab = (typeof TICKET_TABS)[number]["key"];

export const GROUP_KEYS = ["department", "category", "form", "requester", "priority", "assignee"] as const;
export type GroupKey = (typeof GROUP_KEYS)[number];
export const GROUP_LABEL: Record<GroupKey, string> = {
  department: "Department",
  category: "Category",
  form: "Ticket form",
  requester: "Requester",
  priority: "Priority",
  assignee: "Assignee",
};
// Performance Analysis says "Requester's department" for the same grouping.
export const ANALYSE_LABEL: Record<GroupKey, string> = { ...GROUP_LABEL, department: "Requester's department" };
// D-510 / D-511: the default grouping of each tab (the earlier first table).
export const DEFAULT_GROUP: Record<"status" | "performance", GroupKey> = { status: "department", performance: "category" };

export const TIMELINESS = ["ON_TIME", "DELAY", "OVERDUE", "NOT_DUE"] as const satisfies readonly TicketTimeliness[];
export const REGISTER_VIEW_LABEL = {
  raised: "Raised in the period",
  completed: "Completed by IT in the period",
  reopened: "Reopened (raised in the period)",
  open: "Open now",
  overdue: "Overdue now",
  awaiting: "Awaiting confirmation now",
  all: "Every ticket",
} as const;
export type RegisterViewKey = keyof typeof REGISTER_VIEW_LABEL;
export const REGISTER_SORT_KEYS = ["number", "title", "category", "form", "priority", "requester", "department", "assignee", "status", "raised", "target", "completed", "closed", "ageing"] as const;
export type RegisterSortKey = (typeof REGISTER_SORT_KEYS)[number];

export interface TicketBoardQuery {
  tab: TicketTab;
  categoryId: number | null;
  typeId: number | null;
  departmentId: number | null; // 0 = no department
  priority: TicketPriority | null;
  group: GroupKey | null; // as asked; the tab's default applies when null
  assigneeId: number | null; // 0 = not assigned
  requesterId: number | null;
  status: TicketStatus | null;
  timeliness: TicketTimeliness | null;
  view: RegisterViewKey;
  q: string;
  sort: RegisterSortKey | null;
  dir: "asc" | "desc";
  page: number;
  size: (typeof PAGE_SIZES)[number];
}

type Query = Record<string, string | undefined>;
const id = (value: string | undefined, allowZero = false): number | null => {
  if (value === undefined || !/^\d{1,12}$/.test(value)) return null;
  const n = Number(value);
  return n > 0 || (allowZero && n === 0) ? n : null;
};
const pick = <T extends string>(value: string | undefined, allowed: readonly T[]): T | null => ((allowed as readonly string[]).includes(value ?? "") ? (value as T) : null);

// Everything from the address is validated here: unknown values are dropped
// (they never reach SQL as text), numbers are whole and positive, sizes are 10 / 25 / 50 / 100.
export function parseTicketBoardQuery(query: Query): TicketBoardQuery {
  const size = Number(query.size);
  return {
    tab: pick(query.tab, TICKET_TABS.map((tab) => tab.key)) ?? "overview",
    categoryId: id(query.cat),
    typeId: id(query.form),
    departmentId: id(query.dept, true),
    // v1.59.2's ?tpriority= link still works (D-508).
    priority: pick(query.prio ?? query.tpriority, TICKET_PRIORITIES),
    group: pick(query.group, GROUP_KEYS),
    assigneeId: id(query.assignee, true),
    requesterId: id(query.requester),
    status: pick(query.tstatus, TICKET_STATUSES),
    timeliness: pick(query.timely, TIMELINESS),
    view: pick(query.view, Object.keys(REGISTER_VIEW_LABEL) as RegisterViewKey[]) ?? "raised",
    q: (query.q ?? "").trim().slice(0, 100),
    sort: pick(query.sort, REGISTER_SORT_KEYS),
    dir: query.dir === "desc" ? "desc" : "asc",
    page: Math.max(1, Math.min(100_000, Math.floor(Number(query.page)) || 1)),
    size: (PAGE_SIZES as readonly number[]).includes(size) ? (size as (typeof PAGE_SIZES)[number]) : 10,
  };
}

// D-507: the Ticket board opens on This month when the address names no period.
export function ticketPeriodInput(query: Query): { key: string; from?: string; to?: string } {
  return { key: query.period || "this_month", from: query.from, to: query.to };
}

// The address of the board with some values changed (null / "" removes one).
// Keys that only make sense inside one list are dropped when the tab changes.
export function boardHref(base: string, carry: Query, changes: Query = {}): string {
  const merged: Query = { ...carry, ...changes };
  if (changes.tab !== undefined && changes.tab !== carry.tab) {
    for (const key of ["page", "q", "sort", "dir"] as const) if (!(key in changes)) delete merged[key];
  }
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(merged)) if (value !== undefined && value !== null && value !== "") params.set(key, value);
  const text = params.toString();
  return text ? `${base}?${text}` : base;
}

// --- Page maths: in ./paging (no imports, so the browser tables can use it too) ---
export { pageInfo, pageNumbers, PAGE_SIZES, type PageInfo } from "@/server/tickets/paging";

// --- Figures (formulas unchanged: D-501..D-505, D-509) -----------------------
export interface BoardTicket {
  id: number;
  categoryId: number;
  categoryName: string;
  typeId: number;
  typeName: string;
  priority: TicketPriority;
  status: TicketStatus;
  closeKind: string | null;
  departmentId: number | null;
  departmentName: string | null;
  requesterId: number;
  requesterName: string;
  assigneeId: number | null;
  assigneeName: string | null;
  submittedAt: Date;
  firstResponseAt: Date | null;
  resolvedAt: Date | null;
  closedAt: Date | null;
  dueAt: Date | null;
  requiredOn: string | null;
  reopenCount: number;
  rating: number | null;
}

export interface Figures {
  raised: number;
  completed: number;
  closed: number;
  autoClosed: number;
  open: number;
  reopened: number;
  firstResponse: number | null; // average calendar hours, raised → first assigned
  resolution: number | null; // average calendar hours, raised → completed by IT
  rating: number | null; // average of the latest rating, one decimal
  rated: number;
}

const hours = (from: Date | null, to: Date | null) => (from && to ? Math.max(0, (to.getTime() - from.getTime()) / 3_600_000) : null);
const avg = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);

// The v1.98.0 figuresOf (moved here unchanged): every average is over the
// underlying tickets, so a Total row is just figuresOf(all the tickets).
export function figuresOf(rows: readonly BoardTicket[]): Figures {
  const ratings = rows.map((row) => row.rating).filter((value): value is number => value !== null);
  const finished = rows.map((row) => ({ row, at: ticketFinishedAt(row) })).filter((item): item is { row: BoardTicket; at: Date } => item.at !== null);
  return {
    raised: rows.length,
    completed: finished.length,
    closed: rows.filter((row) => row.status === "CLOSED").length,
    autoClosed: rows.filter((row) => row.status === "CLOSED" && row.closeKind === "AUTO").length,
    open: rows.length - finished.length,
    reopened: rows.filter((row) => row.reopenCount > 0).length,
    firstResponse: avg(rows.map((row) => hours(row.submittedAt, row.firstResponseAt)).filter((value): value is number => value !== null)),
    resolution: avg(finished.map((item) => hours(item.row.submittedAt, item.at)).filter((value): value is number => value !== null)),
    rating: ratings.length ? Math.round((ratings.reduce((sum, value) => sum + value, 0) / ratings.length) * 10) / 10 : null,
    rated: ratings.length,
  };
}

// --- Grouping ------------------------------------------------------------------
export interface GroupIdentity {
  key: string; // stable within one grouping
  id: number | null; // the filter value for a drill-down (null = none / not assigned)
  label: string;
  order: number; // the natural order (priority order, category position); 0 otherwise
}
const NONE_LAST = 1_000_000;
export function groupOf(ticket: BoardTicket, group: GroupKey): GroupIdentity {
  switch (group) {
    case "department":
      return ticket.departmentId === null ? { key: "d-", id: 0, label: "No department", order: NONE_LAST } : { key: `d${ticket.departmentId}`, id: ticket.departmentId, label: ticket.departmentName ?? "No department", order: 0 };
    case "category":
      return { key: `c${ticket.categoryId}`, id: ticket.categoryId, label: ticket.categoryName, order: 0 };
    case "form":
      return { key: `t${ticket.typeId}`, id: ticket.typeId, label: `${ticket.categoryName} · ${ticket.typeName}`, order: 0 };
    case "requester":
      return { key: `r${ticket.requesterId}`, id: ticket.requesterId, label: ticket.requesterName, order: 0 };
    case "priority":
      return { key: ticket.priority, id: null, label: TICKET_PRIORITY_LABEL[ticket.priority], order: TICKET_PRIORITIES.indexOf(ticket.priority) + 1 };
    case "assignee":
      return ticket.assigneeId === null ? { key: "a-", id: 0, label: "Not assigned", order: NONE_LAST } : { key: `a${ticket.assigneeId}`, id: ticket.assigneeId, label: ticket.assigneeName ?? "—", order: 0 };
  }
}

function grouped(rows: readonly BoardTicket[], group: GroupKey): { identity: GroupIdentity; items: BoardTicket[] }[] {
  const groups = new Map<string, { identity: GroupIdentity; items: BoardTicket[] }>();
  for (const row of rows) {
    const identity = groupOf(row, group);
    const entry = groups.get(identity.key) ?? { identity, items: [] };
    entry.items.push(row);
    groups.set(identity.key, entry);
  }
  return [...groups.values()];
}

// The drill-down value of a group (what the Register filters on).
export function groupFilter(group: GroupKey, identity: GroupIdentity): Query {
  switch (group) {
    case "department":
      return { dept: String(identity.id ?? 0) };
    case "category":
      return { cat: String(identity.id) };
    case "form":
      return { form: String(identity.id) };
    case "requester":
      return { requester: String(identity.id) };
    case "priority":
      return { prio: identity.key };
    case "assignee":
      return { assignee: String(identity.id ?? 0) };
  }
}

// Status by group (D-510): the same classification as before, a row per group, a Total row.
export interface StatusGroupRow extends StatusCounts {
  group: GroupIdentity;
  onTimeRate: number | null;
}
export const onTimeRate = (counts: StatusCounts): number | null => (counts.total ? Math.round((counts.onTime / counts.total) * 1000) / 10 : null);
const KEY: Record<TicketTimeliness, keyof Omit<StatusCounts, "total">> = { ON_TIME: "onTime", DELAY: "delay", OVERDUE: "overdue", NOT_DUE: "notDue" };
export function countStatus(rows: readonly BoardTicket[], now: Date): StatusCounts {
  const counts: StatusCounts = { total: 0, onTime: 0, delay: 0, overdue: 0, notDue: 0 };
  for (const row of rows) {
    counts.total += 1;
    counts[KEY[classifyTicket(row, now)]] += 1;
  }
  return counts;
}
const byLabel = (a: GroupIdentity, b: GroupIdentity) => a.order - b.order || a.label.localeCompare(b.label, "en-IN", { sensitivity: "base" }) || a.key.localeCompare(b.key);
export function statusByGroup(rows: readonly BoardTicket[], group: GroupKey, now: Date): { rows: StatusGroupRow[]; total: StatusGroupRow } {
  const out = grouped(rows, group)
    .map(({ identity, items }) => {
      const counts = countStatus(items, now);
      return { group: identity, ...counts, onTimeRate: onTimeRate(counts) };
    })
    .sort((a, b) => byLabel(a.group, b.group));
  const total = countStatus(rows, now);
  return { rows: out, total: { group: { key: "total", id: null, label: "Total", order: 0 }, ...total, onTimeRate: onTimeRate(total) } };
}

// Performance by group (D-511): figuresOf per group and for all (the Total row).
export interface PerformanceRow extends Figures {
  group: GroupIdentity;
}
export function performanceByGroup(rows: readonly BoardTicket[], group: GroupKey): { rows: PerformanceRow[]; total: PerformanceRow } {
  const out = grouped(rows, group)
    .map(({ identity, items }) => ({ group: identity, ...figuresOf(items) }))
    .sort((a, b) => b.raised - a.raised || byLabel(a.group, b.group));
  return { rows: out, total: { group: { key: "total", id: null, label: "Total", order: 0 }, ...figuresOf(rows) } };
}

// --- Current position (independent of the period) ------------------------------
export function openByStatus(open: readonly Pick<BoardTicket, "status">[]): { status: TicketStatus; label: string; count: number }[] {
  return TICKET_STATUSES.filter((status) => status !== "CLOSED").map((status) => ({ status, label: TICKET_STATUS_LABEL[status], count: open.filter((row) => row.status === status).length }));
}

export interface AssigneeLoad {
  id: number | null; // null = not assigned
  name: string;
  open: number;
  overdue: number;
  awaiting: number;
}
// The v1.98.0 Assignees (now) rule, unchanged: open = not awaiting confirmation;
// overdue = isOverdue (Target date); sorted by overdue, then open.
export function assigneeLoad(open: readonly Pick<BoardTicket, "assigneeId" | "assigneeName" | "status" | "dueAt">[], now: Date): AssigneeLoad[] {
  const map = new Map<string, AssigneeLoad>();
  for (const row of open) {
    if (row.status === "CLOSED") continue;
    const key = row.assigneeId === null ? "none" : String(row.assigneeId);
    const entry = map.get(key) ?? { id: row.assigneeId, name: row.assigneeId === null ? "Not assigned" : (row.assigneeName ?? "—"), open: 0, overdue: 0, awaiting: 0 };
    if (row.status === "AWAITING_CONFIRMATION") entry.awaiting += 1;
    else entry.open += 1;
    if (isOverdue(row, now)) entry.overdue += 1;
    map.set(key, entry);
  }
  return [...map.values()].sort((a, b) => b.overdue - a.overdue || b.open - a.open || b.awaiting - a.awaiting || a.name.localeCompare(b.name, "en-IN"));
}

// The last twelve calendar months ending with the period's last month (India time), zeros filled in.
export function twelveMonths(to: string): string[] {
  const [year, month] = to.split("-").map(Number) as [number, number];
  return Array.from({ length: 12 }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 1 - (11 - index), 1));
    return date.toISOString().slice(0, 7);
  });
}

// --- Comparison and text --------------------------------------------------------
export function change(now: number | null, before: number | null): { diff: number; percent: number | null } | null {
  if (now === null || before === null) return null;
  return { diff: now - before, percent: before === 0 ? null : Math.round(((now - before) / before) * 100) };
}
export const NA = "N/A";
// Calendar time (D-509): under a day in hours, else days with one decimal.
export const durationText = (value: number | null) => (value === null ? NA : value < 24 ? `${Math.round(value)} h` : `${(value / 24).toFixed(1)} days`);
export const ratingText = (value: number | null) => (value === null ? NA : `${value} / 5`);
export const rateText = (value: number | null) => (value === null ? NA : `${value.toFixed(1)}%`);
// Calendar days since raised (D-512).
export const ageingDays = (submittedAt: Date, now: Date) => Math.max(0, Math.floor((now.getTime() - submittedAt.getTime()) / 86_400_000));
