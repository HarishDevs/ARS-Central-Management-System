import type { QuerySpec } from "@/server/analytics/core/query";
import { PAGE_SIZES } from "@/server/analytics/core/paging";
import { AGING_BUCKETS } from "@/server/analytics/semantics";

// v1.102.0 (D-544, D-545; owner's Analytics brief §7 "02 Approval Analytics"):
// the Approval Analytics module's address on the shared filter engine. Five
// tabs. The approval filters keep their v1.7.0 names (type, department, status,
// approver, step, sla, aging), so every old link and saved view (DASHBOARD)
// still opens with the same filters; they are validated again by readFilter
// against the real choices (server/analytics/query.ts). The register adds a
// view (the number it came from), search, sort, page and page size. Pure.
export const APPROVAL_TAB_KEYS = ["overview", "response", "waiting", "approvers", "register"] as const;
export type ApprovalTab = (typeof APPROVAL_TAB_KEYS)[number];
export const APPROVAL_TABS: { key: ApprovalTab; label: string }[] = [
  { key: "overview", label: "Overview" },
  { key: "response", label: "Response Times" },
  { key: "waiting", label: "Where Requests Wait" },
  { key: "approvers", label: "Approver Performance" },
  { key: "register", label: "Request Register" },
];

// The register's lists: the drill-down kinds of v1.7.0 plus decided, reworked and all.
export const APPROVAL_VIEW_KEYS = ["raised", "approved", "rejected", "withdrawn", "decided", "reworked", "sent_back", "open", "pending", "pending_all", "overdue", "awaiting", "paused", "due_today", "due_week", "all"] as const;
export type ApprovalView = (typeof APPROVAL_VIEW_KEYS)[number];
export const APPROVAL_VIEW_LABEL: Record<ApprovalView, string> = {
  raised: "Raised in the period",
  approved: "Approved in the period",
  rejected: "Rejected in the period",
  withdrawn: "Withdrawn in the period",
  decided: "Decided in the period",
  reworked: "Decided in the period after rework",
  sent_back: "Sent back for changes in the period",
  open: "Open now",
  pending: "Waiting for approvers now",
  // v1.113.0 (D-656): the pending approvals matrix's own list (in progress or on hold now).
  pending_all: "Pending a decision now (in progress or on hold)",
  overdue: "With an overdue task now",
  awaiting: "Back with the requester now",
  paused: "On hold now",
  due_today: "With a task due today",
  due_week: "With a task due in the next 7 days",
  all: "Every request",
};
export const PERIOD_VIEWS: readonly ApprovalView[] = ["raised", "approved", "rejected", "withdrawn", "decided", "reworked", "sent_back"];

export const APPROVAL_REGISTER_SORTS = ["request", "title", "type", "raiser", "department", "raised", "status", "approver", "step", "ageing", "due", "closed"] as const;
export type ApprovalRegisterSort = (typeof APPROVAL_REGISTER_SORTS)[number];

export const APPROVAL_STATUSES = ["IN_PROGRESS", "ON_HOLD", "CHANGES_REQUIRED", "APPROVED", "REJECTED", "CANCELLED"] as const;
export const APPROVAL_SLAS = ["WITHIN", "APPROACHING", "BREACHED", "PAUSED", "NOT_CONFIGURED"] as const;

export interface ApprovalQuery {
  tab: ApprovalTab;
  view: ApprovalView;
  q: string;
  sort: ApprovalRegisterSort | null;
  dir: "asc" | "desc";
  page: number;
  size: number;
}

export const APPROVAL_QUERY_SPEC: QuerySpec = {
  defaultPeriod: "30d",
  fields: {
    tab: { kind: "enum", param: "tab", values: APPROVAL_TAB_KEYS, fallback: "overview" },
    // The approval filters (read again by readFilter against the real choices).
    type: { kind: "text", param: "type", max: 12 },
    department: { kind: "id", param: "department" },
    status: { kind: "enum", param: "status", values: APPROVAL_STATUSES },
    approver: { kind: "id", param: "approver" },
    // v1.105.0 (D-580): the raiser (People & Departments opens the register with it).
    raiser: { kind: "id", param: "raiser" },
    step: { kind: "text", param: "step", max: 200 },
    sla: { kind: "enum", param: "sla", values: APPROVAL_SLAS },
    aging: { kind: "enum", param: "aging", values: AGING_BUCKETS.map((bucket) => bucket.key) },
    view: { kind: "enum", param: "view", values: APPROVAL_VIEW_KEYS, fallback: "raised" },
    q: { kind: "text", param: "q", max: 100 },
    sort: { kind: "enum", param: "sort", values: APPROVAL_REGISTER_SORTS },
    dir: { kind: "dir", param: "dir" },
    page: { kind: "page", param: "page", max: 100_000 },
    size: { kind: "size", param: "size", sizes: PAGE_SIZES, fallback: 10 },
  },
};
