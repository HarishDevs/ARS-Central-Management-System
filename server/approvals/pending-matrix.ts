// v1.113.0 (D-655..D-658; owner 7 Dec 2026): the pending approvals matrix on
// Approval Management and its daily trend. Pure and unit-tested; the SQL is in
// lib/db/repositories/pending-approvals.repository.ts.
//
// Pending (D-656, metric `pending_matrix`): a request IN_PROGRESS or ON_HOLD
// (waiting for an approver's decision), not deleted, inside the viewer's
// analytics scope (server/analytics/scope.ts: never wider than the Approval
// Analytics register shows them). Sent back for changes (CHANGES_REQUIRED) is
// with the requester and is not pending.
// Row = the request's priority: its form's choice field "priority" (the
// option picked first; server/approvals/priority.ts). A confidential priority
// the viewer may not see counts as "Hidden"; no priority field or no value is
// "No priority". Column = the raiser's department today ("No department").

export const PRIORITY_HIDDEN = "__hidden";
export const PRIORITY_NONE = "__none";
export const DEPARTMENT_NONE = "none";
// The owner's four (always shown, highest first), then any other label found.
export const MAIN_PRIORITIES = ["Critical", "Most Important", "Important", "Normal"] as const;
const KNOWN_ORDER = ["Critical", "Most Important", "Important", "High", "Normal", "Low"];

export interface MatrixCount {
  departmentId: number | null;
  departmentName: string | null;
  priority: string | null; // a label, PRIORITY_HIDDEN, or null (none)
  count: number;
}

export interface MatrixColumn {
  key: string; // department id, or DEPARTMENT_NONE
  label: string;
}
export interface MatrixRow {
  key: string; // the label, PRIORITY_HIDDEN or PRIORITY_NONE (the register's ?priority=)
  label: string;
  cells: Record<string, number>; // by column key
  total: number;
}
export interface PendingMatrix {
  columns: MatrixColumn[];
  rows: MatrixRow[];
  columnTotals: Record<string, number>;
  total: number;
}

export const priorityKey = (priority: string | null) => (priority === null || priority.trim() === "" ? PRIORITY_NONE : priority);
export const priorityLabel = (key: string) => (key === PRIORITY_NONE ? "No priority" : key === PRIORITY_HIDDEN ? "Hidden" : key);

// Highest first: the known names in the app's order, then others A–Z, then Hidden, then No priority.
export function comparePriority(a: string, b: string): number {
  const rank = (key: string) => (key === PRIORITY_NONE ? 1_000_001 : key === PRIORITY_HIDDEN ? 1_000_000 : KNOWN_ORDER.indexOf(key) >= 0 ? KNOWN_ORDER.indexOf(key) : 1_000);
  return rank(a) - rank(b) || a.localeCompare(b);
}

export function buildMatrix(counts: readonly MatrixCount[]): PendingMatrix {
  const columns = new Map<string, string>();
  const rows = new Map<string, Record<string, number>>();
  for (const key of MAIN_PRIORITIES) rows.set(key, {});
  for (const item of counts) {
    if (!item.count) continue;
    const column = item.departmentId === null ? DEPARTMENT_NONE : String(item.departmentId);
    columns.set(column, item.departmentId === null ? "No department" : (item.departmentName ?? `Department ${item.departmentId}`));
    const row = rows.get(priorityKey(item.priority)) ?? {};
    row[column] = (row[column] ?? 0) + item.count;
    rows.set(priorityKey(item.priority), row);
  }
  // Departments A–Z; "No department" last.
  const orderedColumns = [...columns.entries()].map(([key, label]) => ({ key, label })).sort((a, b) => Number(a.key === DEPARTMENT_NONE) - Number(b.key === DEPARTMENT_NONE) || a.label.localeCompare(b.label) || a.key.localeCompare(b.key));
  const orderedRows = [...rows.entries()]
    .sort((a, b) => comparePriority(a[0], b[0]))
    .map(([key, cells]) => ({ key, label: priorityLabel(key), cells, total: Object.values(cells).reduce((sum, value) => sum + value, 0) }));
  const columnTotals: Record<string, number> = {};
  for (const column of orderedColumns) columnTotals[column.key] = orderedRows.reduce((sum, row) => sum + (row.cells[column.key] ?? 0), 0);
  return { columns: orderedColumns, rows: orderedRows, columnTotals, total: orderedRows.reduce((sum, row) => sum + row.total, 0) };
}

// ---- The daily trend (D-657) -----------------------------------------------------------
// Rebuilt from the append-only approval_events: a request is open (pending)
// from the moment it was raised; these events move it:
//   CHANGES_REQUESTED, RECALLED            → with the requester (not pending)
//   RESUBMITTED, REOPENED                  → pending again
//   INSTANCE_APPROVED, INSTANCE_REJECTED,
//   WITHDRAWN                              → closed
// On hold (PUT_ON_HOLD, INFO_REQUESTED) stays pending, so hold events don't
// matter. Deleted requests are left out of every day, as everywhere in
// Analytics. Priority and department are today's (the request's form value
// and the raiser's department now).
export type TrendState = "OPEN" | "BACK" | "CLOSED";
export const TREND_EVENTS: Record<string, TrendState> = {
  CHANGES_REQUESTED: "BACK",
  RECALLED: "BACK",
  RESUBMITTED: "OPEN",
  REOPENED: "OPEN",
  INSTANCE_APPROVED: "CLOSED",
  INSTANCE_REJECTED: "CLOSED",
  WITHDRAWN: "CLOSED",
};

export interface TrendRequest {
  id: number;
  submittedAt: Date;
  priority: string | null; // as in the matrix
  events: { type: string; at: Date }[]; // any order; ties keep the given order
  // v1.113.0 (D-657): the request as it is now. Today's point uses it (so it is
  // the matrix exactly), and a request closed now is closed from closed_at on
  // even when no closing event was written (e.g. a Super Admin override).
  current?: TrendState;
  closedAt?: Date | null;
}

// A request status now → its trend state (pending = in progress or on hold).
export function trendStateOfStatus(status: string): TrendState {
  if (status === "IN_PROGRESS" || status === "ON_HOLD") return "OPEN";
  if (status === "CHANGES_REQUIRED") return "BACK";
  return "CLOSED";
}

export interface TrendPoint {
  day: string; // India date
  total: number;
  byPriority: Record<string, number>; // by priorityKey
}

const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;
const indiaDay = (moment: Date) => new Date(moment.getTime() + IST_MS).toISOString().slice(0, 10);
// The last moment of an India day (23:59:59.999 IST) as a UTC instant.
export const endOfIndiaDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS - IST_MS - 1);

export function stateAt(request: TrendRequest, moment: Date): TrendState | null {
  if (request.submittedAt.getTime() > moment.getTime()) return null; // not raised yet
  let state: TrendState = "OPEN";
  for (const event of request.events) {
    if (event.at.getTime() > moment.getTime()) continue;
    const next = TREND_EVENTS[event.type];
    if (next) state = next;
  }
  if (request.current === "CLOSED" && request.closedAt && request.closedAt.getTime() <= moment.getTime()) return "CLOSED";
  return state;
}

// The last `days` India days ending today; today's point is taken at `now`.
export function trendDays(now: Date, days: number): string[] {
  const today = Date.parse(`${indiaDay(now)}T00:00:00Z`);
  return Array.from({ length: days }, (_, index) => new Date(today - (days - 1 - index) * DAY_MS).toISOString().slice(0, 10));
}

export function pendingTrend(requests: readonly TrendRequest[], now: Date, days = 30): TrendPoint[] {
  const ordered = requests.map((request) => ({ ...request, events: [...request.events].sort((a, b) => a.at.getTime() - b.at.getTime()) }));
  const today = indiaDay(now);
  return trendDays(now, days).map((day) => {
    const moment = day === today ? now : endOfIndiaDay(day);
    const byPriority: Record<string, number> = {};
    let total = 0;
    for (const request of ordered) {
      const state = day === today && request.current ? request.current : stateAt(request, moment);
      if (state !== "OPEN") continue;
      total += 1;
      const key = priorityKey(request.priority);
      byPriority[key] = (byPriority[key] ?? 0) + 1;
    }
    return { day, total, byPriority };
  });
}
