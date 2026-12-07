import "server-only";
import { availableScopes, type Scope, type ScopeKind, type Viewer } from "@/server/analytics/scope";
import { featureOn } from "@/server/settings/features";
import { navAccess, isHiddenHref } from "@/server/authorization/page-access";
import { pendingMatrixCounts, pendingTrendRequests } from "@/lib/db/repositories/pending-approvals.repository";
import { buildMatrix, pendingTrend, type PendingMatrix, type TrendPoint } from "@/server/approvals/pending-matrix";
import { logError } from "@/lib/logging/logger";
import type { AuthenticatedUser } from "@/types/auth";

// v1.113.0 (D-655..D-658): what the pending approvals part of Approval
// Management loads. The scope is one of the viewer's own analytics scopes
// (availableScopes: never wider than Approval Analytics gives them); the
// address may only pick among those. Request-level scopes only (Mine, My
// approvals, My team when someone reports to them, My department(s), Whole
// organisation); the default is the widest the viewer has.
export const MATRIX_SCOPE_ORDER: readonly ScopeKind[] = ["ORGANISATION", "DEPARTMENT", "TEAM", "APPROVALS", "MINE"];
export const TREND_DAYS = 30;

export function matrixScopes(scopes: readonly Scope[]): Scope[] {
  return MATRIX_SCOPE_ORDER.map((kind) => scopes.find((scope) => scope.kind === kind)).filter((scope): scope is Scope => Boolean(scope) && !(scope!.kind === "TEAM" && scope!.hasReports === false));
}

export function pickMatrixScope(scopes: readonly Scope[], requested: string | undefined): Scope {
  const usable = matrixScopes(scopes);
  return usable.find((scope) => scope.kind === requested) ?? usable[0] ?? { kind: "MINE", label: "My requests" };
}

// The Request Register behind a cell (department / priority keys from the matrix; null = all).
export function registerHref(scope: ScopeKind, department: string | null, priority: string | null): string {
  const params = new URLSearchParams({ scope, tab: "register", view: "pending_all" });
  if (department) params.set("department", department);
  if (priority) params.set("priority", priority);
  return `/users/analytics/approvals?${params.toString()}`;
}

export interface PendingOverview {
  scope: Scope;
  scopes: Scope[];
  matrix: PendingMatrix;
  trend: TrendPoint[] | null; // null: could not be worked out (logged)
  trendTruncated: boolean;
  linked: boolean; // the viewer may open Approval Analytics (feature on, page not hidden)
}

export async function loadPendingOverview(user: AuthenticatedUser, requested: string | undefined, now = new Date()): Promise<PendingOverview> {
  const viewer: Viewer = { id: user.id, roles: user.roles };
  const all = await availableScopes(viewer);
  const scope = pickMatrixScope(all, requested);
  const [counts, trendData, analytics, access] = await Promise.all([
    pendingMatrixCounts(scope, viewer),
    pendingTrendRequests(scope, viewer, now, TREND_DAYS).catch((error) => {
      logError("pending trend failed", error, { userId: user.id });
      return null;
    }),
    featureOn("analytics", user).catch(() => false),
    navAccess(user),
  ]);
  return {
    scope,
    scopes: matrixScopes(all),
    matrix: buildMatrix(counts),
    trend: trendData ? pendingTrend(trendData.requests, now, TREND_DAYS) : null,
    trendTruncated: trendData?.truncated ?? false,
    linked: analytics && !isHiddenHref("/users/analytics/approvals", access.hidden),
  };
}
