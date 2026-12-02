import type { QuerySpec } from "@/server/analytics/core/query";
import { PAGE_SIZES } from "@/server/analytics/core/paging";

// v1.107.0 (D-610..D-619; owner's Analytics brief §4 "11 Admin Intelligence &
// AI Analytics" and §8, Stage 1 audit §3 11 and §8 "v1.107.0", audit bug 10):
// the nine Admin → Insights pages as ONE module on the shared Analytics shell.
// Seven of them render here (Summary, Utilisation, Department-wise, Approver-wise,
// Raiser-wise, Workload, AI Analytics); the other two (Analytics, Reports & Alerts)
// keep their own screens and sit in the same tab strip. Every page keeps its
// address (D-611), its page-access key and its saved-view target, so old links,
// bookmarks and saved views still open. Pure and import-free (apart from the page sizes).
export const ADMIN_TAB_KEYS = ["summary", "utilisation", "departments", "approvers", "raisers", "workload", "ai"] as const;
export type AdminTab = (typeof ADMIN_TAB_KEYS)[number];
export const isAdminTab = (value: string | undefined): value is AdminTab => (ADMIN_TAB_KEYS as readonly string[]).includes(value ?? "");

export interface AdminTabSpec {
  key: AdminTab;
  label: string; // the tab
  title: string; // the page heading (kept from the old pages)
  description: string;
  path: string; // the address (unchanged, D-611)
  pageKey: string; // the Super Admin's page-access key (unchanged)
  viewTarget: string; // the saved views (unchanged: list_admin_…)
  defaultPeriod: string | null; // null = "now" figures only (Workload)
  departmentNote: string;
}

export const ADMIN_TABS: readonly AdminTabSpec[] = [
  { key: "summary", label: "Summary", title: "Insights", description: "Where requests are waiting, how long each level takes, and who is deciding.", path: "/admin/insights", pageKey: "admin.insights", viewTarget: "list_admin_insights", defaultPeriod: "30d", departmentNote: "Department = the raiser's department today." },
  { key: "utilisation", label: "Utilisation", title: "Approval utilisation", description: "How much each approval type is used, and how it ends.", path: "/admin/insights/dashboards/utilisation", pageKey: "admin.dashboards", viewTarget: "list_admin_dash_utilisation", defaultPeriod: "this_fy", departmentNote: "Department = the raiser's department today." },
  { key: "departments", label: "Department-wise", title: "Requests raised by department", description: "What each department raises, and how those requests end.", path: "/admin/insights/dashboards/departments", pageKey: "admin.dashboards", viewTarget: "list_admin_dash_departments", defaultPeriod: "this_fy", departmentNote: "Department = the raiser's department today." },
  { key: "approvers", label: "Approver-wise", title: "Approvers", description: "What each approver was given in the period, what they decided, and how fast.", path: "/admin/insights/dashboards/approvers", pageKey: "admin.dashboards", viewTarget: "list_admin_dash_approvers", defaultPeriod: "this_fy", departmentNote: "Department = the approver's department. A delegate's decision counts for the approver." },
  { key: "raisers", label: "Raiser-wise", title: "Raisers by department", description: "Who raises requests, grouped by their department.", path: "/admin/insights/dashboards/raisers", pageKey: "admin.dashboards", viewTarget: "list_admin_dash_raisers", defaultPeriod: "this_fy", departmentNote: "Department = the raiser's department today." },
  { key: "workload", label: "Workload", title: "Workload", description: "Approvals and work tasks waiting on each person right now, how long they have waited, and what is overdue. To move someone's approvals, use Move pending tasks.", path: "/admin/insights/workload", pageKey: "admin.workload", viewTarget: "list_admin_workload", defaultPeriod: null, departmentNote: "Department = the person's department today." },
  { key: "ai", label: "AI Analytics", title: "AI analytics", description: "How Pico Bot is used: adoption, questions, answers, speed, tokens and cost, by chat, provider, department and person. AI system figures only, kept apart from business figures.", path: "/admin/insights/ai", pageKey: "admin.ai_analytics", viewTarget: "list_admin_ai_analytics", defaultPeriod: "30d", departmentNote: "Department = the person's department today." },
];
export const adminTab = (key: AdminTab): AdminTabSpec => ADMIN_TABS.find((tab) => tab.key === key)!;
export const DASHBOARD_SLUGS = ["utilisation", "departments", "approvers", "raisers"] as const;
export type DashboardSlug = (typeof DASHBOARD_SLUGS)[number];

// Summary: with no period in the address, each figure keeps the window the old
// page promised (approved and decisions by person: the last 30 days; average to
// full approval and time per level: the last 90 days; months: the last six).
// Once a period is chosen, every period figure uses it (D-612; audit bug 10).
export const SUMMARY_DEFAULT_WINDOWS = { approved: "30d", decisions: "30d", average: "90d", levels: "90d", months: "6 months" } as const;

// Sort columns of each tab's register (the server sorts, then pages).
export const ADMIN_SORTS: Record<AdminTab, readonly string[]> = {
  summary: ["request", "title", "level", "approver", "overdue"],
  utilisation: ["name", "raised", "approved", "rejected", "open", "withdrawn", "rate", "close", "last"],
  departments: ["name", "raised", "raisers", "approved", "rejected", "open", "withdrawn", "rate", "close"],
  approvers: ["name", "department", "assigned", "approved", "rejected", "changes", "not_needed", "pending", "overdue", "decide", "on_time"],
  raisers: ["name", "department", "raised", "approved", "rejected", "open", "withdrawn", "rate", "close", "last"],
  workload: ["name", "department", "pending", "overdue", "band_day", "band_three", "band_week", "band_older", "median", "oldest"],
  ai: ["name", "department", "questions", "conversations", "failures", "tokens", "last"],
};

// Group by (kept from the old pages, D-354): the same values, so saved views keep them.
export const ADMIN_GROUPS: Record<AdminTab, readonly { key: string; label: string }[]> = {
  summary: [],
  utilisation: [{ key: "status", label: "Status" }],
  departments: [],
  approvers: [
    { key: "department", label: "Department" },
    { key: "overdue", label: "Overdue now" },
  ],
  raisers: [{ key: "department", label: "Department" }],
  workload: [
    { key: "department", label: "Department" },
    { key: "overdue", label: "Overdue" },
    { key: "oldest", label: "Oldest wait" },
  ],
  ai: [
    { key: "department", label: "Department (Top users)" },
    { key: "provider", label: "Provider (Providers and models)" },
  ],
};

// The old pages' column sorts (?sortBy=…, v1.58.0) → the new columns, so a saved
// view or bookmark with an old sort still sorts the same column (D-613).
const C = (keys: (string | null)[]) => Object.fromEntries(keys.map((key, index) => [`c${index}`, key]).filter((entry): entry is [string, string] => entry[1] !== null));
export const LEGACY_SORT: Record<AdminTab, Record<string, string>> = {
  summary: { overdue_0: "request", overdue_1: "level", overdue_2: "approver", overdue_3: "overdue" },
  utilisation: C(["name", "raised", "rate", "approved", "rejected", "open", "withdrawn", "rate", "close", "last"]),
  departments: C(["name", "raised", "rate", "raisers", "approved", "rejected", "open", "rate", "close", null]),
  approvers: C(["name", "assigned", "approved", "rejected", "changes", "not_needed", "pending", "overdue", "decide", "on_time"]),
  raisers: { name: "name", raised: "raised", outcome: "rate", approved: "approved", rejected: "rejected", open: "open", rate: "rate", close: "close", last: "last" },
  workload: { name: "name", department: "department", pending: "pending", overdue: "overdue", band_day: "band_day", band_three: "band_three", band_week: "band_week", band_older: "band_older", median: "median", oldest: "oldest" },
  ai: { u_name: "name", u_department: "department", u_questions: "questions", u_conversations: "conversations", u_failures: "failures", u_tokens: "tokens", u_last: "last" },
};

export interface AdminQuery {
  type: string; // validated against the real approval types later ("-1" = custom approvals)
  departmentId: number | null;
  q: string;
  sort: string | null;
  dir: "asc" | "desc";
  page: number;
  size: number;
  group: string | null;
}

export function adminQuerySpec(tab: AdminTab): QuerySpec {
  const spec = adminTab(tab);
  return {
    defaultPeriod: spec.defaultPeriod ?? "30d",
    fields: {
      type: { kind: "text", param: "type", max: 12 },
      departmentId: { kind: "id", param: "dept" },
      q: { kind: "text", param: "q", max: 100 },
      sort: { kind: "enum", param: "sort", values: ADMIN_SORTS[tab] },
      dir: { kind: "dir", param: "dir" },
      page: { kind: "page", param: "page", max: 100_000 },
      size: { kind: "size", param: "size", sizes: PAGE_SIZES, fallback: 25 },
      group: { kind: "enum", param: "group", values: ADMIN_GROUPS[tab].map((group) => group.key) },
    },
  };
}

// The address as the shared engine reads it. Old addresses still work (D-613):
// the dashboards' plain from / to (no period) is a custom period, and an old
// column sort (sortBy) becomes the register's sort.
export function normaliseAdminAddress(tab: AdminTab, raw: Record<string, string | undefined>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...raw };
  if (!out.period && out.from && out.to) out.period = "custom";
  if (!out.sort && out.sortBy) {
    const mapped = LEGACY_SORT[tab][out.sortBy];
    if (mapped) out.sort = mapped;
  }
  delete out.sortBy;
  return out;
}

// The approval-type filter: "-1" = custom approvals, a positive id = one type, anything else = all.
export const CUSTOM_TYPE = -1;
export function typeFilterOf(value: string, typeIds: readonly number[]): number | null {
  if (value === String(CUSTOM_TYPE)) return CUSTOM_TYPE;
  return /^\d{1,10}$/.test(value) && typeIds.includes(Number(value)) ? Number(value) : null;
}

// What the AI usage threshold indicator means (D-617): a person-day "near" the
// daily question limit used 80 % or more of it; "reached" used all of it.
export const AI_NEAR_LIMIT_SHARE = 0.8;
export const nearLimitQuestions = (dailyLimit: number) => Math.max(1, Math.ceil(dailyLimit * AI_NEAR_LIMIT_SHARE));
export type ThresholdState = "within" | "near" | "reached";
export function thresholdState(reachedDays: number, nearDays: number): ThresholdState {
  return reachedDays > 0 ? "reached" : nearDays > 0 ? "near" : "within";
}
