// v1.115.0 (owner, 7 Dec 2026; D-675..D-682): "Waiting at my end" on Approval
// Management (Classic → Approvals). Replaces the v1.113 pending matrix
// (priority × department over an analytics scope) and its 30-day history.
// Pure and unit-tested; the SQL is in lib/db/repositories/desk.repository.ts.
//
// Three kinds, always for the signed-in person as an approver (D-676):
//   PENDING  an approval or work step in their Waiting for me (their own, or
//            one they cover for someone today as a delegate) whose request is
//            in progress (not on hold). Waiting for me's own definition.
//   HOLD     an on-hold request in their Waiting for me that was put on hold
//            at that step by them, by the person they cover for, or by
//            someone covering for them (not a co-approver's hold).
//   CHANGES  a request they sent back for changes (as themselves or as a
//            delegate) in its current round, still with the requester: not
//            resubmitted, withdrawn or deleted. The Sent back for changes list.
// A request counts once per kind; the three are exclusive (its status is
// IN_PROGRESS, ON_HOLD or CHANGES_REQUIRED), so All = the distinct requests.
import { comparePriority, DEPARTMENT_NONE, MAIN_PRIORITIES, priorityKey, priorityLabel } from "@/server/approvals/pending-matrix";

export const DESK_KINDS = ["pending", "hold", "changes"] as const;
export type DeskKind = (typeof DESK_KINDS)[number];
export type DeskChip = DeskKind | "all";
export const DESK_CHIPS: readonly DeskChip[] = ["all", "pending", "hold", "changes"];
// D-677: the matrix opens on Pending (every number then opens one list).
export const DEFAULT_DESK_CHIP: DeskChip = "pending";
export const DESK_LABEL: Record<DeskChip, string> = { all: "All", pending: "Pending", hold: "Hold", changes: "Changes requested" };

export function parseDeskChip(value: unknown): DeskChip {
  const text = Array.isArray(value) ? value[0] : value;
  return typeof text === "string" && (DESK_CHIPS as readonly string[]).includes(text) ? (text as DeskChip) : DEFAULT_DESK_CHIP;
}

export interface DeskItem {
  kind: DeskKind;
  requestId: number;
  departmentId: number | null; // the requester's department today
  departmentName: string | null;
  priority: string | null; // a label, "__hidden", or null (none): priorityLabelSql
  dueDay: string | null; // India day (YYYY-MM-DD), see deskDueDay
}

// ---- Due day (D-678) -------------------------------------------------------------
// PENDING and HOLD: the Due date Waiting for me shows for the step: the
// request's own Due date (a form date field named "due") when it has one,
// else the step's due time (the approval SLA on working hours) as an India
// day. Flip PREFER_FORM_DUE to use the step's due time only.
// CHANGES: the requester's respond-by day of the overdue report (D-661):
// N working days after the India day it was sent back (General setting
// general.overdue_report_sent_back_days, default 2).
export const PREFER_FORM_DUE = true;
const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;
export const indiaDayOf = (moment: Date) => new Date(moment.getTime() + IST_MS).toISOString().slice(0, 10);

export function deskDueDay(input: { kind: DeskKind; stepDueAt?: Date | null; formDueDay?: string | null; respondBy?: string | null }): string | null {
  if (input.kind === "changes") return input.respondBy ?? null;
  if (PREFER_FORM_DUE && input.formDueDay) return input.formDueDay;
  return input.stepDueAt ? indiaDayOf(input.stepDueAt) : null;
}

// ---- The matrix (D-677): rows = requester's department, columns = priority -------
export interface DeskColumn {
  key: string; // priorityKey: a label, "__hidden" or "__none" (the lists' ?priority=)
  label: string;
}
export interface DeskRow {
  key: string; // department id, or DEPARTMENT_NONE
  label: string;
  cells: Record<string, number>; // by column key
  total: number;
}
export interface DeskMatrix {
  columns: DeskColumn[];
  rows: DeskRow[];
  columnTotals: Record<string, number>;
  total: number;
}

const ofChip = (items: readonly DeskItem[], chip: DeskChip) => (chip === "all" ? items : items.filter((item) => item.kind === chip));

// Distinct requests per kind (a request counts once per kind).
export function distinctItems(items: readonly DeskItem[]): DeskItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.kind}:${item.requestId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function deskCounts(items: readonly DeskItem[]): Record<DeskChip, number> {
  const unique = distinctItems(items);
  const out: Record<DeskChip, number> = { all: unique.length, pending: 0, hold: 0, changes: 0 };
  for (const item of unique) out[item.kind] += 1;
  return out;
}

export function buildDeskMatrix(items: readonly DeskItem[], chip: DeskChip): DeskMatrix {
  const shown = ofChip(distinctItems(items), chip);
  const departments = new Map<string, string>();
  const cells = new Map<string, Record<string, number>>();
  const priorities = new Set<string>(MAIN_PRIORITIES);
  for (const item of shown) {
    const row = item.departmentId === null ? DEPARTMENT_NONE : String(item.departmentId);
    departments.set(row, item.departmentId === null ? "No department" : (item.departmentName ?? `Department ${item.departmentId}`));
    const column = priorityKey(item.priority);
    priorities.add(column);
    const record = cells.get(row) ?? {};
    record[column] = (record[column] ?? 0) + 1;
    cells.set(row, record);
  }
  const columns = [...priorities].sort(comparePriority).map((key) => ({ key, label: priorityLabel(key) }));
  // Departments A–Z; "No department" last.
  const rows = [...departments.entries()]
    .map(([key, label]) => {
      const record = cells.get(key) ?? {};
      return { key, label, cells: record, total: Object.values(record).reduce((sum, value) => sum + value, 0) };
    })
    .sort((a, b) => Number(a.key === DEPARTMENT_NONE) - Number(b.key === DEPARTMENT_NONE) || a.label.localeCompare(b.label) || a.key.localeCompare(b.key));
  const columnTotals: Record<string, number> = {};
  for (const column of columns) columnTotals[column.key] = rows.reduce((sum, row) => sum + (row.cells[column.key] ?? 0), 0);
  return { columns, rows, columnTotals, total: rows.reduce((sum, row) => sum + row.total, 0) };
}

// ---- Links (D-679): each number opens the list that holds exactly those items -----
// Pending → Waiting for me (show=waiting), Hold → Waiting for me (show=myhold),
// Changes requested → Sent back for changes; ?dept= (id or "none") and
// ?priority= only narrow what that list already shows the person. All: no
// single list holds the three kinds, so its numbers are not links.
export function deskListHref(kind: DeskKind, department: string | null, priority: string | null): string {
  const params = new URLSearchParams();
  if (kind === "pending") params.set("show", "waiting");
  if (kind === "hold") params.set("show", "myhold");
  if (department) params.set(kind === "changes" ? "deptId" : "dept", department);
  if (priority) params.set("priority", priority);
  const base = kind === "changes" ? "/users/queue/sent-back" : "/users/queue";
  const text = params.toString();
  return text ? `${base}?${text}` : base;
}

export const deskChipHref = (chip: DeskChip, basePath = "/users/menu/approvals") => (chip === DEFAULT_DESK_CHIP ? basePath : `${basePath}?kind=${chip}`);

// ---- The due-date chart (D-678) -----------------------------------------------------
// x = India due day; from the oldest overdue due day (at most DESK_PAST_DAYS
// back) or today, to DESK_AHEAD_DAYS ahead; y = the person's items of each
// kind due that day. Overdue = due before today (as Waiting for me's Overdue
// group). Outside the range: counted in the notes, not drawn.
export const DESK_PAST_DAYS = 30;
export const DESK_AHEAD_DAYS = 14;

export interface DeskChart {
  days: string[];
  todayIndex: number;
  overdueDays: number; // the first N days are before today
  values: Record<DeskKind, number[]>;
  noDue: Record<DeskKind, number>;
  olderOverdue: Record<DeskKind, number>; // due more than DESK_PAST_DAYS ago
  later: Record<DeskKind, number>; // due after the last day
}

const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const zero = (): Record<DeskKind, number> => ({ pending: 0, hold: 0, changes: 0 });

export function deskChart(items: readonly DeskItem[], now: Date): DeskChart {
  const unique = distinctItems(items);
  const today = indiaDayOf(now);
  const floor = shift(today, -DESK_PAST_DAYS);
  const last = shift(today, DESK_AHEAD_DAYS);
  const oldest = unique.reduce<string>((min, item) => (item.dueDay && item.dueDay < min && item.dueDay >= floor ? item.dueDay : min), today);
  const days: string[] = [];
  for (let day = oldest; day <= last; day = shift(day, 1)) days.push(day);
  const index = new Map(days.map((day, position) => [day, position]));
  const values = { pending: days.map(() => 0), hold: days.map(() => 0), changes: days.map(() => 0) };
  const noDue = zero();
  const olderOverdue = zero();
  const later = zero();
  for (const item of unique) {
    if (!item.dueDay) noDue[item.kind] += 1;
    else if (item.dueDay < floor) olderOverdue[item.kind] += 1;
    else if (item.dueDay > last) later[item.kind] += 1;
    else values[item.kind][index.get(item.dueDay)!]! += 1;
  }
  const todayIndex = index.get(today)!;
  return { days, todayIndex, overdueDays: todayIndex, values, noDue, olderOverdue, later };
}

// ---- SQL shared by the matrix and Waiting for me (show=waiting / myhold) ----------
// On t = approval_tasks, r = approval_requests, inside Waiting for me's own
// rows (PENDING_FOR: the person's pending steps and those they cover today).
export const DESK_PENDING_SQL = "r.status = 'IN_PROGRESS'";
const HOLD_BY = "CAST(JSON_UNQUOTE(JSON_EXTRACT(r.state_json, '$.hold.by')) AS UNSIGNED)";
// Held at this step (hold.nodeId = the task's step) by the person (?), by the
// step's own approver (whom the person covers), or, on the person's own step,
// by someone who is not a co-approver there (that is, their delegate).
export function deskHoldSql(userId: number): { sql: string; params: unknown[] } {
  return {
    sql: `r.status = 'ON_HOLD' AND t.node_id = JSON_UNQUOTE(JSON_EXTRACT(r.state_json, '$.hold.nodeId'))
      AND (${HOLD_BY} IN (?, t.approver_id)
        OR (t.approver_id = ? AND NOT EXISTS (SELECT 1 FROM approval_tasks hx WHERE hx.request_id = r.id AND hx.node_id = t.node_id AND hx.status = 'PENDING' AND hx.approver_id = ${HOLD_BY})))`,
    params: [userId, userId],
  };
}
