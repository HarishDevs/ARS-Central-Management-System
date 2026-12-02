import type { QuerySpec } from "@/server/analytics/core/query";
import { PAGE_SIZES } from "@/server/analytics/core/paging";

// v1.105.0 (D-578..D-581; owner's Analytics brief §7 "07 People & Departments",
// Stage 1 audit §3 07 and §8 "v1.105.0"): the People & Departments module's
// address on the shared filter engine. It merges the Analytics Center's
// Employee and Department boards into five tabs. People has no figures of its
// own: every per-person number is the module's own count for that person
// (Task Register by assignee, Request Register by raiser, Approver Performance,
// Information by sender / recipient, Meeting action owners, Ticket assignees),
// and a department, HOD or reporting-manager figure is the sum of its people.
// Pure and import-free (apart from the page sizes).
export const PEOPLE_TAB_KEYS = ["overview", "employees", "departments", "workload", "register"] as const;
export type PeopleTab = (typeof PEOPLE_TAB_KEYS)[number];
export const PEOPLE_TABS: { key: PeopleTab; label: string }[] = [
  { key: "overview", label: "Workforce Overview" },
  { key: "employees", label: "Employee Performance" },
  { key: "departments", label: "Department Performance" },
  { key: "workload", label: "Workload Distribution" },
  { key: "register", label: "Employee Register" },
];

// Group By (Employee Register): current department, the department's HOD, the reporting manager.
export const PEOPLE_GROUP_KEYS = ["employee", "department", "hod", "manager"] as const;
export type PeopleGroup = (typeof PEOPLE_GROUP_KEYS)[number];
export const PEOPLE_GROUP_LABEL: Record<PeopleGroup, string> = { employee: "Employee", department: "Department", hod: "Head of department", manager: "Reporting manager" };

// Columns (each list sorts by its own; the server sorts, then pages).
export const PEOPLE_SORTS = [
  "name",
  "department",
  "designation",
  "manager",
  "people",
  "raised",
  "raised_open",
  "raised_overdue",
  "decisions",
  "waiting",
  "approvals_overdue",
  "tasks_assigned",
  "tasks_completed",
  "tasks_completed_before",
  "tasks_open",
  "tasks_overdue",
  "on_time",
  "completion",
  "info_published",
  "ack_rate",
  "acks_pending",
  "actions_open",
  "actions_overdue",
  "tickets_open",
  "tickets_overdue",
] as const;
export type PeopleSort = (typeof PEOPLE_SORTS)[number];

// Workload Distribution: what the assignee ranking is ordered by (always one stated count).
export const WORKLOAD_RANKS = ["tasks_open", "tasks_overdue", "waiting", "acks_pending", "actions_open", "tickets_open"] as const;
export type WorkloadRank = (typeof WORKLOAD_RANKS)[number];
export const WORKLOAD_RANK_LABEL: Record<WorkloadRank, string> = {
  tasks_open: "Open tasks",
  tasks_overdue: "Overdue tasks",
  waiting: "Approval steps waiting",
  acks_pending: "Acknowledgements pending",
  actions_open: "Open meeting actions",
  tickets_open: "Open tickets assigned",
};

export interface PeopleQuery {
  tab: PeopleTab;
  group: PeopleGroup;
  departmentId: number | null; // the person's department today; 0 = none
  rank: WorkloadRank;
  q: string;
  sort: PeopleSort | null;
  dir: "asc" | "desc";
  page: number;
  size: number;
}

export const PEOPLE_QUERY_SPEC: QuerySpec = {
  defaultPeriod: "30d",
  fields: {
    tab: { kind: "enum", param: "tab", values: PEOPLE_TAB_KEYS, fallback: "overview" },
    group: { kind: "enum", param: "group", values: PEOPLE_GROUP_KEYS, fallback: "employee" },
    departmentId: { kind: "id", param: "dept", allowZero: true },
    rank: { kind: "enum", param: "rank", values: WORKLOAD_RANKS, fallback: "tasks_open" },
    q: { kind: "text", param: "q", max: 100 },
    sort: { kind: "enum", param: "sort", values: PEOPLE_SORTS },
    dir: { kind: "dir", param: "dir" },
    page: { kind: "page", param: "page", max: 100_000 },
    size: { kind: "size", param: "size", sizes: PAGE_SIZES, fallback: 25 },
  },
};

// The old Employee board's sort values (v1.12.0) → the new columns (old links and exports keep working).
export const LEGACY_PEOPLE_SORT: Record<string, { sort: PeopleSort; dir: "asc" | "desc" }> = {
  name: { sort: "name", dir: "asc" },
  pending: { sort: "waiting", dir: "desc" },
  overdue: { sort: "approvals_overdue", dir: "desc" },
  tasks_open: { sort: "tasks_open", dir: "desc" },
  tasks_overdue: { sort: "tasks_overdue", dir: "desc" },
  acks_pending: { sort: "acks_pending", dir: "desc" },
};

// Who may see department figures (the old Department board's rule, unchanged):
// My department(s) and Whole organisation.
export const departmentsShown = (scopeKind: string) => scopeKind === "ORGANISATION" || scopeKind === "DEPARTMENT";
