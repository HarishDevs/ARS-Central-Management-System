import type { QuerySpec } from "@/server/analytics/core/query";
import { PAGE_SIZES } from "@/server/analytics/core/paging";

// v1.106.0 (D-604..D-609; owner's Analytics brief §7 "10 Data Quality
// Management", Stage 1 audit §3 10, §5 "Proposed severity defaults", §7 M1, §8
// "v1.106.0"): the Data Quality module's address on the shared filter engine
// and its pure rules. Four pages (tabs): Quality Overview, Issue Register,
// Assignment & Tracking, Quality History. The 14 checks are the Analytics
// Center's (lib/db/repositories/analytics-center.repository.ts qualityCheckSql,
// definitions unchanged); this file adds what the issue register needs: a
// severity per check, the issue statuses and the moves between them, and the
// link to each record. Pure and import-free (apart from the page sizes).
export const QUALITY_TAB_KEYS = ["overview", "issues", "tracking", "history"] as const;
export type QualityTab = (typeof QUALITY_TAB_KEYS)[number];
export const QUALITY_TABS: { key: QualityTab; label: string }[] = [
  { key: "overview", label: "Quality Overview" },
  { key: "issues", label: "Issue Register" },
  { key: "tracking", label: "Assignment & Tracking" },
  { key: "history", label: "Quality History" },
];

// The 14 checks, in the order of the old Data quality board (keys unchanged).
export const QUALITY_CHECK_KEYS = [
  "req_no_pending",
  "req_closed_no_time",
  "req_inactive_approver",
  "task_no_due",
  "task_done_no_time",
  "task_inactive_assignee",
  "task_no_department",
  "info_no_recipients",
  "info_no_publish_time",
  "info_bad_dates",
  "info_ack_before_publish",
  "info_expired_pending",
  "people_no_department",
  "people_no_manager",
] as const;
export type QualityCheckKey = (typeof QUALITY_CHECK_KEYS)[number];

// Severity per check: the Stage 1 audit's proposed defaults (§5), adopted as
// they stand (D-605). A severity describes the check, not one record.
export const SEVERITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const SEVERITY_LABEL: Record<Severity, string> = { CRITICAL: "Critical", HIGH: "High", MEDIUM: "Medium", LOW: "Low" };
export const CHECK_SEVERITY: Record<QualityCheckKey, Severity> = {
  req_no_pending: "CRITICAL",
  req_inactive_approver: "CRITICAL",
  task_inactive_assignee: "HIGH",
  info_no_recipients: "HIGH",
  info_expired_pending: "HIGH",
  req_closed_no_time: "HIGH",
  task_done_no_time: "MEDIUM",
  info_no_publish_time: "MEDIUM",
  info_ack_before_publish: "MEDIUM",
  info_bad_dates: "MEDIUM",
  task_no_department: "MEDIUM",
  people_no_department: "MEDIUM",
  task_no_due: "LOW",
  people_no_manager: "LOW",
};
export const isCheckKey = (value: string): value is QualityCheckKey => (QUALITY_CHECK_KEYS as readonly string[]).includes(value);

export const QUALITY_MODULES = ["Approvals", "Tasks", "Information", "People"] as const;
export type QualityModule = (typeof QUALITY_MODULES)[number];

// Issue statuses (owner: open / fixed / verified / reopened). Assignment is
// separate from the status (an issue can be open and assigned).
export const ISSUE_STATUSES = ["OPEN", "REOPENED", "FIXED", "VERIFIED"] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];
export const STATUS_LABEL: Record<IssueStatus, string> = { OPEN: "Open", REOPENED: "Reopened", FIXED: "Fixed (to verify)", VERIFIED: "Verified" };
export const UNRESOLVED: readonly IssueStatus[] = ["OPEN", "REOPENED"];

// The register's status filter: "unresolved" (Open + Reopened) is the default.
export const STATUS_FILTERS = ["unresolved", "OPEN", "REOPENED", "FIXED", "VERIFIED", "all"] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];
export const STATUS_FILTER_LABEL: Record<StatusFilter, string> = { unresolved: "Open and reopened", OPEN: "Open", REOPENED: "Reopened", FIXED: "Fixed (to verify)", VERIFIED: "Verified", all: "Every status" };
export const statusesOf = (filter: StatusFilter): readonly IssueStatus[] => (filter === "all" ? ISSUE_STATUSES : filter === "unresolved" ? UNRESOLVED : [filter]);

// Which dates the period applies to in the register: none (the current
// position), or the date detected / fixed / verified.
export const DATE_VIEWS = ["now", "detected", "fixed", "verified"] as const;
export type DateView = (typeof DATE_VIEWS)[number];
export const DATE_VIEW_LABEL: Record<DateView, string> = { now: "Any date (current position)", detected: "Detected in the period", fixed: "Fixed in the period", verified: "Verified in the period" };

export const ISSUE_SORTS = ["id", "check", "module", "record", "department", "severity", "detected", "assignee", "status", "resolved"] as const;
export type IssueSort = (typeof ISSUE_SORTS)[number];

// The actions on an issue (Assignment & Tracking) and the history's events.
export const ISSUE_ACTIONS = ["assign", "comment", "fix", "verify", "reopen"] as const;
export type IssueAction = (typeof ISSUE_ACTIONS)[number];
export const EVENT_TYPES = ["DETECTED", "ASSIGNED", "COMMENTED", "FIXED", "AUTO_FIXED", "VERIFIED", "REOPENED"] as const;
export type IssueEvent = (typeof EVENT_TYPES)[number];
export const EVENT_LABEL: Record<IssueEvent, string> = {
  DETECTED: "Detected",
  ASSIGNED: "Assigned",
  COMMENTED: "Comment",
  FIXED: "Marked fixed",
  AUTO_FIXED: "No longer found (fixed by the check run)",
  VERIFIED: "Verified",
  REOPENED: "Reopened",
};

// Which move is allowed from which status (the server checks it again inside
// the transaction, on the row it locked).
export function canAct(action: IssueAction, status: IssueStatus): boolean {
  switch (action) {
    case "assign":
      return status !== "VERIFIED";
    case "comment":
      return true;
    case "fix":
      return status === "OPEN" || status === "REOPENED";
    case "verify":
      return status === "FIXED";
    case "reopen":
      return status === "FIXED" || status === "VERIFIED";
  }
}

// Where a record is fixed: the record's own page (users open requests, tasks
// and information; people are fixed in Admin → Users).
export function recordPath(entity: string, entityId: number): string {
  switch (entity) {
    case "request":
    case "approval_task":
      return `/users/requests/${entityId}`;
    case "task":
      return `/users/tasks/${entityId}`;
    case "info":
    case "info_recipient":
      return `/users/information/${entityId}`;
    case "user":
      return `/admin/users/${entityId}`;
    default:
      return "/users/analytics/quality";
  }
}

// Who may see the board and act on its issues (D-607): the people the old
// Data quality board was shown to, unchanged: those with the Whole organisation
// view (IT team and Super Admin, boardsFor "quality"). Assignees are those
// same people, so an assigned issue is always one its assignee can open.
export const canUseQuality = (scopes: readonly string[]) => scopes.includes("ORGANISATION");
export const QUALITY_ROLES = ["IT_ADMIN", "SUPER_ADMIN"] as const;

export const NOTE_MAX = 1000;
export function cleanNote(value: unknown): string {
  return typeof value === "string" ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, NOTE_MAX) : "";
}

export interface QualityQuery {
  tab: QualityTab;
  check: QualityCheckKey | null;
  module: QualityModule | null;
  severity: Severity | null;
  status: StatusFilter;
  dview: DateView;
  departmentId: number | null; // 0 = no department
  assigneeId: number | null; // 0 = unassigned
  issue: number | null; // the issue open in Assignment & Tracking
  event: IssueEvent | null; // Quality History: one kind of event
  q: string;
  sort: IssueSort | null;
  dir: "asc" | "desc";
  page: number;
  size: number;
}

export const QUALITY_QUERY_SPEC: QuerySpec = {
  defaultPeriod: "30d",
  fields: {
    tab: { kind: "enum", param: "tab", values: QUALITY_TAB_KEYS, fallback: "overview" },
    check: { kind: "enum", param: "check", values: QUALITY_CHECK_KEYS },
    module: { kind: "enum", param: "qmod", values: QUALITY_MODULES },
    severity: { kind: "enum", param: "sev", values: SEVERITIES },
    status: { kind: "enum", param: "st", values: STATUS_FILTERS, fallback: "unresolved" },
    dview: { kind: "enum", param: "dview", values: DATE_VIEWS, fallback: "now" },
    departmentId: { kind: "id", param: "dept", allowZero: true },
    assigneeId: { kind: "id", param: "assignee", allowZero: true },
    issue: { kind: "id", param: "issue" },
    event: { kind: "enum", param: "ev", values: EVENT_TYPES },
    q: { kind: "text", param: "q", max: 100 },
    sort: { kind: "enum", param: "sort", values: ISSUE_SORTS },
    dir: { kind: "dir", param: "dir" },
    page: { kind: "page", param: "page", max: 100_000 },
    size: { kind: "size", param: "size", sizes: PAGE_SIZES, fallback: 25 },
  },
};
