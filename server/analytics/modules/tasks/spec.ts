import type { QuerySpec } from "@/server/analytics/core/query";
import { PAGE_SIZES } from "@/server/analytics/core/paging";

// v1.102.0 (D-547; owner's Analytics brief §7 "03 Task Analytics", Stage 1
// audit §3 03): the Task Analytics module's address for the shared filter
// engine. Four tabs; the board-wide filters (priority, task type, the
// assignee's department, assignee) narrow every figure; the register adds a
// view, a status, an on-time / late split, search, sort and paging. Pure.
export const TASK_TAB_KEYS = ["overview", "delivery", "workload", "register"] as const;
export type TaskTab = (typeof TASK_TAB_KEYS)[number];
export const TASK_TABS: { key: TaskTab; label: string }[] = [
  { key: "overview", label: "Overview" },
  { key: "delivery", label: "Delivery Performance" },
  { key: "workload", label: "Workload & Capacity" },
  { key: "register", label: "Task Register" },
];

export const TASK_PRIORITY_KEYS = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;
export type TaskPriorityKey = (typeof TASK_PRIORITY_KEYS)[number];
export const TASK_STATUS_KEYS = ["OPEN", "IN_PROGRESS", "BLOCKED", "COMPLETED", "CANCELLED"] as const;
export type TaskStatusKey = (typeof TASK_STATUS_KEYS)[number];
export const TASK_TIMELY_KEYS = ["on_time", "late"] as const;
export type TaskTimely = (typeof TASK_TIMELY_KEYS)[number];

// The register's lists. Period lists use the record's own date (created,
// completed, cohort cancelled, reopen event); "now" lists ignore the period.
export const TASK_VIEW_KEYS = ["created", "completed", "cancelled", "reopened", "open", "overdue", "due_today", "due_week", "blocked", "no_due", "all"] as const;
export type TaskView = (typeof TASK_VIEW_KEYS)[number];
export const TASK_VIEW_LABEL: Record<TaskView, string> = {
  created: "Created in the period",
  completed: "Completed in the period",
  cancelled: "Created in the period and cancelled",
  reopened: "Reopened in the period",
  open: "Open now",
  overdue: "Overdue now",
  due_today: "Due today",
  due_week: "Due in the next 7 days",
  blocked: "Blocked now",
  no_due: "Open, no due date",
  all: "Every task",
};
export const PERIOD_VIEWS: readonly TaskView[] = ["created", "completed", "cancelled", "reopened"];

// Register columns and the Workload matrix columns (each list sorts by its own).
export const TASK_REGISTER_SORTS = ["number", "title", "project", "assignee", "department", "priority", "status", "created", "due", "completed", "ageing", "overdue"] as const;
export type TaskRegisterSort = (typeof TASK_REGISTER_SORTS)[number];
export const TASK_WORKLOAD_SORTS = ["name", "department", "assigned", "completed", "open", "overdue", "due_today", "blocked", "rate"] as const;
export type TaskWorkloadSort = (typeof TASK_WORKLOAD_SORTS)[number];
const SORT_KEYS = [...new Set<string>([...TASK_REGISTER_SORTS, ...TASK_WORKLOAD_SORTS])];

export interface TaskQuery {
  tab: TaskTab;
  priority: TaskPriorityKey | null;
  typeId: number | null;
  departmentId: number | null; // 0 = no department
  assigneeId: number | null;
  status: TaskStatusKey | null;
  timely: TaskTimely | null;
  view: TaskView;
  q: string;
  sort: string | null;
  dir: "asc" | "desc";
  page: number;
  size: number;
}

export const TASK_QUERY_SPEC: QuerySpec = {
  defaultPeriod: "30d",
  fields: {
    tab: { kind: "enum", param: "tab", values: TASK_TAB_KEYS, fallback: "overview" },
    priority: { kind: "enum", param: "prio", values: TASK_PRIORITY_KEYS },
    typeId: { kind: "id", param: "ttype" },
    departmentId: { kind: "id", param: "dept", allowZero: true },
    assigneeId: { kind: "id", param: "assignee" },
    status: { kind: "enum", param: "tstatus", values: TASK_STATUS_KEYS },
    timely: { kind: "enum", param: "timely", values: TASK_TIMELY_KEYS },
    view: { kind: "enum", param: "view", values: TASK_VIEW_KEYS, fallback: "created" },
    q: { kind: "text", param: "q", max: 100 },
    sort: { kind: "enum", param: "sort", values: SORT_KEYS },
    dir: { kind: "dir", param: "dir" },
    page: { kind: "page", param: "page", max: 100_000 },
    size: { kind: "size", param: "size", sizes: PAGE_SIZES, fallback: 10 },
  },
};

export const isRegisterSort = (value: string | null): value is TaskRegisterSort => (TASK_REGISTER_SORTS as readonly string[]).includes(value ?? "");
export const isWorkloadSort = (value: string | null): value is TaskWorkloadSort => (TASK_WORKLOAD_SORTS as readonly string[]).includes(value ?? "");

// Days, whole, from hours (register ageing and overdue duration). Pure.
export const daysOf = (hours: number | null): number | null => (hours === null ? null : Math.floor(hours / 24));
