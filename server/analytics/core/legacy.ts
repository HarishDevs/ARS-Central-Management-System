import { isModuleKey, moduleOfBoard, type ModuleKey } from "@/server/analytics/core/registry";

// v1.101.0 (D-535; owner's brief rule 15, "existing Analytics URLs keep working
// or redirect"): the old Analytics addresses (/users/analytics?board=<key>&…, and
// the Admin mirror) map to the module addresses. Pure, so every old board and
// filter combination is unit-tested (tests/analytics/legacy-redirect.test.ts).
//  - ?board=<key> → that board's module; employees / departments → people with
//    ?tab=employees | departments.
//  - no board, but approval filters (type, department, status, approver, step,
//    sla, aging): Approval analytics, as before (AnalyticsScreen v1.12.0 rule).
//  - nothing, or an unknown board → Executive (the old Overview).
// Every other parameter is kept as it was (scope, period, from, to, compare,
// ticket filters, mscope, q, sort, page …); the module re-validates them all.
export const APPROVAL_FILTERS = ["type", "department", "status", "approver", "step", "sla", "aging"] as const;
type Query = Record<string, string | undefined>;

export function legacyAnalyticsTarget(query: Query): { module: ModuleKey; query: Record<string, string> } {
  const rest: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) if (key !== "board" && value !== undefined && value !== "") rest[key] = value;
  const board = query.board;
  let target: ModuleKey;
  if (board) {
    target = moduleOfBoard(board) ?? "executive";
    if (board === "employees" || board === "departments") rest.tab = board;
  } else if (APPROVAL_FILTERS.some((key) => query[key])) {
    target = "approvals";
  } else {
    target = "executive";
  }
  return { module: target, query: rest };
}

const queryString = (query: Record<string, string | undefined>) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null && value !== "") params.set(key, value);
  const text = params.toString();
  return text ? `?${text}` : "";
};

export function legacyAnalyticsHref(base: string, query: Query): string {
  const target = legacyAnalyticsTarget(query);
  return `${base}/${target.module}${queryString(target.query)}`;
}

// An Analytics link built the old way (a `board` among the parameters) goes
// straight to the module address, without a redirect. A link without `board`
// stays where it is (base is then a module address already).
export function analyticsHref(base: string, params: Query): string {
  if (params.board) return legacyAnalyticsHref(base, params);
  return `${base}${queryString(params)}`;
}

// The module address of a path segment, or null (the page answers 404).
export const moduleFromSegment = (segment: string): ModuleKey | null => (isModuleKey(segment) ? segment : null);
