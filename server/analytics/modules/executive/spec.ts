import type { QuerySpec } from "@/server/analytics/core/query";
import { PAGE_SIZES } from "@/server/analytics/core/paging";

// v1.104.0 (D-569; owner's Analytics brief §7 "01 Executive Intelligence",
// Stage 1 audit §3 01 and §8 "v1.104.0"): the Executive Intelligence module's
// address on the shared filter engine. Four pages (tabs): Executive Overview,
// Department Comparison, Management Attention and Executive Trends. Executive
// has no figures of its own: every number is the module's own loader (Approval,
// Task, Information, Meeting and Ticket Analytics) for the same scope and
// period, so a figure here always equals the module figure and opens the
// module's register. The attention register adds a module filter, search,
// sort and paging; Department Comparison can expand one department's people.
// Pure and import-free (apart from the page sizes).
export const EXECUTIVE_TAB_KEYS = ["overview", "departments", "attention", "trends"] as const;
export type ExecutiveTab = (typeof EXECUTIVE_TAB_KEYS)[number];
export const EXECUTIVE_TABS: { key: ExecutiveTab; label: string }[] = [
  { key: "overview", label: "Executive Overview" },
  { key: "departments", label: "Department Comparison" },
  { key: "attention", label: "Management Attention" },
  { key: "trends", label: "Executive Trends" },
];

// Management Attention: the overdue records of the v1.100 collector
// (server/reports/overdue/collect.ts), by module.
export const ATTENTION_MODULE_KEYS = ["APPROVALS", "TASKS", "PROJECTS", "TICKETS", "MEETINGS"] as const;
export type AttentionModule = (typeof ATTENTION_MODULE_KEYS)[number];
export const ATTENTION_MODULE_LABEL: Record<AttentionModule, string> = { APPROVALS: "Approvals", TASKS: "Tasks", PROJECTS: "Projects", TICKETS: "Tickets", MEETINGS: "Meetings" };
export const ATTENTION_SORTS = ["module", "record", "department", "owner", "priority", "ageing", "due", "delay", "status"] as const;
export type AttentionSort = (typeof ATTENTION_SORTS)[number];
// Delay bands (days overdue, India calendar days): the meeting-action scheme of the dictionary (≤ 7, 8–30, > 30).
export const DELAY_BANDS = ["d7", "d30", "over30"] as const;
export type DelayBand = (typeof DELAY_BANDS)[number];
export const DELAY_BAND_LABEL: Record<DelayBand, string> = { d7: "Up to 7 days late", d30: "8–30 days late", over30: "Over 30 days late" };

// Department Comparison: what the ranking is ordered by.
export const DEPARTMENT_RANKS = ["task_completion", "request_completion", "overdue", "open"] as const;
export type DepartmentRank = (typeof DEPARTMENT_RANKS)[number];
export const DEPARTMENT_RANK_LABEL: Record<DepartmentRank, string> = {
  task_completion: "Task completion rate",
  request_completion: "Request completion rate",
  overdue: "Overdue now",
  open: "Open now (backlog)",
};

export interface ExecutiveQuery {
  tab: ExecutiveTab;
  module: AttentionModule | null;
  delay: DelayBand | null;
  rank: DepartmentRank;
  expand: number | null; // the department whose people are listed (0 = no department)
  q: string;
  sort: AttentionSort | null;
  dir: "asc" | "desc";
  page: number;
  size: number;
}

export const EXECUTIVE_QUERY_SPEC: QuerySpec = {
  defaultPeriod: "30d",
  fields: {
    tab: { kind: "enum", param: "tab", values: EXECUTIVE_TAB_KEYS, fallback: "overview" },
    module: { kind: "enum", param: "amod", values: ATTENTION_MODULE_KEYS },
    delay: { kind: "enum", param: "delay", values: DELAY_BANDS },
    rank: { kind: "enum", param: "rank", values: DEPARTMENT_RANKS, fallback: "task_completion" },
    expand: { kind: "id", param: "expand", allowZero: true },
    q: { kind: "text", param: "q", max: 100 },
    sort: { kind: "enum", param: "sort", values: ATTENTION_SORTS },
    dir: { kind: "dir", param: "dir" },
    page: { kind: "page", param: "page", max: 100_000 },
    size: { kind: "size", param: "size", sizes: PAGE_SIZES, fallback: 10 },
  },
};

export const delayBandOf = (days: number): DelayBand => (days <= 7 ? "d7" : days <= 30 ? "d30" : "over30");

// What a module figure is worth comparing: % of one figure in another, never a
// blend across modules (Stage 1 audit Q4: no blended completion or SLA figure).
export function share(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;
}

// Month-on-month change in % (module growth). Null when the earlier month has
// no data yet (before the module's first record, or zero): never estimated.
export function growth(now: number | null, before: number | null): number | null {
  if (now === null || before === null || before === 0) return null;
  return Math.round(((now - before) / before) * 1000) / 10;
}

// The twelve India months ending with `to` (YYYY-MM-DD): "2026-01" … "2026-12".
export function monthsEnding(to: string, count = 12): string[] {
  const [year, month] = to.split("-").map(Number) as [number, number];
  const out: string[] = [];
  for (let index = count - 1; index >= 0; index -= 1) {
    const date = new Date(Date.UTC(year, month - 1 - index, 1));
    out.push(`${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

// A month before the module's first record has no data: "Not enough historical
// data available" (owner's brief rule 18), not 0. `since` is YYYY-MM-DD.
export const monthHasHistory = (month: string, since: string) => month >= since.slice(0, 7);

// ---- Saveable widget layout (Executive Trends; owner's brief §7 01 P4) ---------------------
// Management users choose which trend widgets they see, in which order and at
// which width. Stored per person in home_layouts (scope 'executive'), the table
// Home already uses for its widget layouts (Stage 1 audit §7: no migration).
export const EXECUTIVE_WIDGET_KINDS = ["monthly_activity", "module_growth", "completion_trend", "backlog_trend", "department_comparison"] as const;
export type ExecutiveWidgetKind = (typeof EXECUTIVE_WIDGET_KINDS)[number];
export type ExecutiveWidgetSize = "half" | "full";
export interface ExecutiveWidget {
  kind: ExecutiveWidgetKind;
  size: ExecutiveWidgetSize;
}
export const EXECUTIVE_WIDGETS: Record<ExecutiveWidgetKind, { title: string; description: string; defaultSize: ExecutiveWidgetSize; departments?: boolean }> = {
  monthly_activity: { title: "Monthly activity", description: "Records created each month, one line per module.", defaultSize: "full" },
  module_growth: { title: "Module growth", description: "Each module's change on the month before.", defaultSize: "half" },
  completion_trend: { title: "Completion trend", description: "Completed for every 100 created, month by month, per module.", defaultSize: "half" },
  backlog_trend: { title: "Backlog trend", description: "Open requests and open tasks at each month end.", defaultSize: "full" },
  department_comparison: { title: "Department comparison", description: "Each department's completion this period against the comparison period.", defaultSize: "full", departments: true },
};
export const DEFAULT_EXECUTIVE_LAYOUT: readonly ExecutiveWidget[] = EXECUTIVE_WIDGET_KINDS.map((kind) => ({ kind, size: EXECUTIVE_WIDGETS[kind].defaultSize }));

// A layout as stored or sent by the browser: known kinds only, each once, a
// known size; nothing else is kept. Null when it isn't a list at all.
export function cleanExecutiveLayout(value: unknown): ExecutiveWidget[] | null {
  if (!Array.isArray(value) || value.length > EXECUTIVE_WIDGET_KINDS.length * 2) return null;
  const seen = new Set<string>();
  const out: ExecutiveWidget[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const { kind, size } = item as Record<string, unknown>;
    if (typeof kind !== "string" || !(EXECUTIVE_WIDGET_KINDS as readonly string[]).includes(kind)) return null;
    if (size !== "half" && size !== "full") return null;
    if (seen.has(kind)) return null;
    seen.add(kind);
    out.push({ kind: kind as ExecutiveWidgetKind, size });
  }
  return out;
}

// The layout shown: the saved one (cleaned), else the default. An empty saved
// layout is allowed (everything hidden: the page says how to add widgets back).
export function executiveLayoutOf(stored: unknown): ExecutiveWidget[] {
  return cleanExecutiveLayout(stored) ?? [...DEFAULT_EXECUTIVE_LAYOUT];
}

// Who may save a layout (owner's brief: "management users"): people with a
// management view of the organisation: My team with people below them, My
// department(s), Whole organisation, or the Management group. Everyone else
// sees the default layout. Checked on the server when saving.
export function canSaveExecutiveLayout(input: { scopes: readonly string[]; teamHasReports?: boolean; management: boolean }): boolean {
  return input.management || input.scopes.includes("ORGANISATION") || input.scopes.includes("DEPARTMENT") || (input.scopes.includes("TEAM") && input.teamHasReports === true);
}

// The Department Comparison / department table is offered where the old
// Overview showed departments (departmentRows): Whole organisation and My
// department(s). Never wider.
export const departmentsShown = (scopeKind: string) => scopeKind === "ORGANISATION" || scopeKind === "DEPARTMENT";
