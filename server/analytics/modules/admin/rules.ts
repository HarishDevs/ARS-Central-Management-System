import { pageInfo, type PageInfo } from "@/server/analytics/core/paging";
import { sortRows } from "@/server/lists/sorting";
import { groupRows, type RowGroup } from "@/server/lists/group-rows";
import { bucketKey, type Grain } from "@/server/analytics/periods";
import { costEstimate } from "@/server/ai/analytics";

// v1.107.0 (D-613..D-617): the pure parts of Admin Intelligence & AI Analytics
// (no database), so they are unit-tested. The tables are aggregates the page
// already has (one row per approval type, department, approver, raiser or
// person; at most a few hundred), so search, sort, Group by and paging are done
// here on the server and only the page shown is drawn: the same pattern as
// People & Departments' registerOf (v1.105.0). Sorting is stable, empty values
// last; with a Group by, rows are ordered by group first (each group's label is
// a column), then by the chosen sort.
export interface ListOptions<T> {
  q: string;
  searchOf: (row: T) => string;
  sort: string | null;
  dir: "asc" | "desc";
  valueOf: (row: T, column: string) => unknown;
  page: number;
  size: number;
  groupOf?: ((row: T) => [string, number]) | null;
}
export interface ListResult<T> {
  rows: { row: T; group: string | null }[];
  page: PageInfo;
  all: T[]; // every row after the search (for totals and group sums)
  groups: RowGroup<T>[] | null;
}

export function listRows<T>(rows: readonly T[], options: ListOptions<T>): ListResult<T> {
  const needle = options.q.trim().toLowerCase();
  const found = needle ? rows.filter((row) => options.searchOf(row).toLowerCase().includes(needle)) : [...rows];
  const sorted = options.sort ? sortRows(found, (row) => options.valueOf(row, options.sort!), options.dir) : found;
  const groups = options.groupOf ? groupRows(sorted, options.groupOf) : null;
  const ordered = groups ? groups.flatMap((group) => group.items.map((row) => ({ row, group: group.label }))) : sorted.map((row) => ({ row, group: null }));
  const page = pageInfo(ordered.length, options.page, options.size);
  return { rows: ordered.slice(page.offset, page.offset + options.size), page, all: found, groups };
}

// Approval rate: the old dashboards' own rule (server/dashboards/filters.ts), reused.
export { approvalRate } from "@/server/dashboards/filters";

// The average time to close of several rows, weighted by the closed requests
// of each (never an average of averages): Utilisation's KPI, unchanged.
export function weightedCloseHours(rows: readonly { approved: number; rejected: number; avgCloseHours: number | null }[]): number | null {
  const decided = rows.reduce((sum, row) => sum + (row.avgCloseHours === null ? 0 : row.approved + row.rejected), 0);
  const weighted = rows.reduce((sum, row) => sum + (row.avgCloseHours ?? 0) * (row.approved + row.rejected), 0);
  return decided ? weighted / decided : null;
}

// Utilisation's Group by Status (the old page's buckets).
export function typeStatusBucket(row: { workflowId: number | null; active: boolean; published: boolean }): [string, number] {
  return row.workflowId === null ? ["Custom approvals", 3] : !row.active ? ["Inactive", 2] : !row.published ? ["Not published", 1] : ["Live", 0];
}

// The approvers' "Decided on time" tile, as the old page showed it: the average
// of the approvers' on-time shares (TD-105: an average of rates, kept unchanged).
export function averageOnTime(rows: readonly { onTimePercent: number | null }[]): number | null {
  const timed = rows.filter((row) => row.onTimePercent !== null);
  return timed.length ? Math.round(timed.reduce((sum, row) => sum + (row.onTimePercent ?? 0), 0) / timed.length) : null;
}

// AI: tokens and estimated cost per chart bucket (day, week or month), from the
// stored daily tokens. Cost uses today's prices (null without prices: only tokens).
export function costTrend(daily: readonly { day: string; inputTokens: number; outputTokens: number }[], keys: readonly string[], grain: Grain, priceIn: number | null, priceOut: number | null): { key: string; tokens: number; cost: number | null }[] {
  const sums = new Map<string, { input: number; output: number }>();
  for (const day of daily) {
    const key = bucketKey(day.day, grain);
    const entry = sums.get(key) ?? { input: 0, output: 0 };
    entry.input += day.inputTokens;
    entry.output += day.outputTokens;
    sums.set(key, entry);
  }
  return keys.map((key) => {
    const entry = sums.get(key) ?? { input: 0, output: 0 };
    return { key, tokens: entry.input + entry.output, cost: costEstimate(entry.input, entry.output, priceIn, priceOut) };
  });
}

// AI department adoption %: askers ÷ people allowed AI (one decimal); null when nobody is allowed.
export const adoptionPercent = (askers: number, enabled: number): number | null => (enabled > 0 ? Math.round((askers / enabled) * 1000) / 10 : null);
