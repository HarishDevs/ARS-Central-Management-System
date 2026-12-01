import "server-only";
import { loadAging, loadApproverLoad, loadBreakdown, loadKpis, loadNow, loadSla, loadSteps, loadTrend, type AnalyticsFilter } from "@/lib/db/repositories/analytics.repository";
import { loadDueSoon, loadFilterChoices, loadHeatmap, loadHistory, loadQuality, loadStatusMix } from "@/lib/db/repositories/analytics-more.repository";
import { approvalRegister, loadApproverPerformance, loadCohort, loadDecisionTimes, loadDepartmentResponse, loadHoldTimes, type ApprovalRegisterRow } from "@/lib/db/repositories/analytics-approvals.repository";
import { dashboardChoices } from "@/lib/db/repositories/dashboards.repository";
import { findStuckRequests } from "@/server/ops/stuck";
import type { Viewer } from "@/server/analytics/scope";
import { readFilter } from "@/server/analytics/query";
import { analyticsContext, type AnalyticsContext } from "@/server/analytics/core/context";
import { loadPagedRegister, type RegisterPage } from "@/server/analytics/core/register";
import { APPROVAL_QUERY_SPEC, type ApprovalQuery, type ApprovalView } from "@/server/analytics/modules/approvals/spec";

// v1.102.0 (D-544, D-545): what the Approval Analytics module loads, tab by
// tab, on the shared foundation. The context comes from analyticsContext (the
// scope resolved from the viewer's own scopes, whatever the address says; the
// period with the module default, Last 30 days); the approval filters are read
// by the existing readFilter (v1.7.0) against the real type and department
// choices, so the numbers are worked out exactly as before. Every tab reuses the
// existing loaders (analytics.repository, analytics-more.repository); the new
// figures (funnel cohort, decision-time distribution and median, time on hold,
// department response, approver performance, the paged register) are in
// analytics-approvals.repository.ts. Only the active tab's loader runs.
type Query = Record<string, string | undefined>;

export interface ApprovalContext extends AnalyticsContext<ApprovalQuery> {
  viewer: Viewer;
  filter: AnalyticsFilter;
  carried: Record<string, string>; // the approval filters as address parameters (scope, period, compare included)
  choices: Awaited<ReturnType<typeof dashboardChoices>>;
}

export async function approvalContext(viewer: Viewer, raw: Query, now = new Date()): Promise<ApprovalContext> {
  const base = await analyticsContext<ApprovalQuery>(viewer, raw, APPROVAL_QUERY_SPEC, now);
  const choices = await dashboardChoices();
  const { filter, carried } = readFilter(raw, { scope: base.scope, period: base.period, typeIds: choices.types.map((type) => type.id), departmentIds: choices.departments.map((department) => department.id) });
  return { ...base, viewer, filter, carried, choices };
}

const orgOf = { kind: "ORGANISATION" as const, label: "Whole organisation" };
const teamLike = (context: ApprovalContext) => context.scope.kind === "TEAM" || context.scope.kind === "DEPARTMENT";

// --- Overview ---------------------------------------------------------------------------
export async function loadOverview(context: ApprovalContext) {
  const { scope, viewer, filter, previous } = context;
  const before = { ...filter, period: previous };
  const orgFilter = { period: filter.period, workflowId: filter.workflowId, departmentId: null };
  const [kpis, kpisBefore, now, cohort, cohortBefore, quality, qualityBefore, trend, statusMix, byType, byDepartment, due, stuck, orgKpis, orgQuality] = await Promise.all([
    loadKpis(scope, viewer, filter),
    loadKpis(scope, viewer, filter, previous),
    loadNow(scope, viewer, filter),
    loadCohort(scope, viewer, filter),
    loadCohort(scope, viewer, before),
    loadQuality(scope, viewer, filter),
    loadQuality(scope, viewer, filter, previous),
    loadTrend(scope, viewer, filter),
    loadStatusMix(scope, viewer, filter),
    loadBreakdown("type", scope, viewer, filter),
    scope.kind === "ORGANISATION" ? loadBreakdown("department", scope, viewer, filter) : Promise.resolve([]),
    loadDueSoon(scope, viewer, filter),
    scope.kind === "ORGANISATION" ? findStuckRequests().catch(() => "failed" as const) : Promise.resolve(null),
    // B04: organisation figures for comparison (rates and times only, never records).
    teamLike(context) ? loadKpis(orgOf, viewer, orgFilter) : Promise.resolve(null),
    teamLike(context) ? loadQuality(orgOf, viewer, orgFilter) : Promise.resolve(null),
  ]);
  return { kpis, kpisBefore, now, cohort, cohortBefore, quality, qualityBefore, trend, statusMix, byType, byDepartment, due, stuck, orgKpis, orgQuality };
}
export type ApprovalOverview = Awaited<ReturnType<typeof loadOverview>>;

// --- Response Times ---------------------------------------------------------------------
export async function loadResponse(context: ApprovalContext) {
  const { scope, viewer, filter, previous } = context;
  const before = { ...filter, period: previous };
  const wide = scope.kind !== "MINE" && scope.kind !== "APPROVALS";
  const [kpis, kpisBefore, times, timesBefore, sla, holds, aging, departments, steps, history] = await Promise.all([
    loadKpis(scope, viewer, filter),
    loadKpis(scope, viewer, filter, previous),
    loadDecisionTimes(scope, viewer, filter),
    loadDecisionTimes(scope, viewer, before),
    loadSla(scope, viewer, filter),
    loadHoldTimes(scope, viewer, filter),
    loadAging(scope, viewer, filter),
    wide ? loadDepartmentResponse(scope, viewer, filter) : Promise.resolve([]),
    scope.kind === "MINE" ? Promise.resolve([]) : loadSteps(scope, viewer, filter),
    loadHistory(scope, viewer, filter),
  ]);
  return { kpis, kpisBefore, times, timesBefore, sla, holds, aging, departments, steps, history };
}
export type ApprovalResponse = Awaited<ReturnType<typeof loadResponse>>;

// --- Where Requests Wait ------------------------------------------------------------------
export async function loadWaiting(context: ApprovalContext) {
  const { scope, viewer, filter } = context;
  const [now, steps, heatmap, aging, longest] = await Promise.all([
    loadNow(scope, viewer, filter),
    scope.kind === "MINE" ? Promise.resolve([]) : loadSteps(scope, viewer, filter),
    scope.kind === "MINE" ? Promise.resolve(null) : loadHeatmap(scope, viewer, filter),
    loadAging(scope, viewer, filter),
    // The ten requests waiting for approvers the longest (since raised).
    approvalRegister(scope, viewer, filter, { view: "pending", q: "", sort: "ageing", dir: "desc", offset: 0, limit: 10 }),
  ]);
  // Waiting by department: the heatmap's rows added up (outstanding tasks now).
  const byDepartment = heatmap ? heatmap.departments.map((department) => ({ name: department, tasks: Object.values(heatmap.cells[department] ?? {}).reduce((sum, value) => sum + value, 0) })) : [];
  return { now, steps, heatmap, aging, longest, byDepartment };
}
export type ApprovalWaiting = Awaited<ReturnType<typeof loadWaiting>>;

// --- Approver Performance -------------------------------------------------------------------
export async function loadApprovers(context: ApprovalContext) {
  const { scope, viewer, filter } = context;
  const [performance, load, history] = await Promise.all([loadApproverPerformance(scope, viewer, filter), loadApproverLoad(scope, viewer, filter), loadHistory(scope, viewer, filter)]);
  return { performance, load, history };
}
export type ApprovalApprovers = Awaited<ReturnType<typeof loadApprovers>>;

// --- Request Register (server-side pages; no 500-row cap, D-545) ------------------------------
export async function loadRegister(context: ApprovalContext, view: ApprovalView = context.query.view, size: number = context.query.size, page: number = context.query.page): Promise<RegisterPage<ApprovalRegisterRow>> {
  const { query } = context;
  return loadPagedRegister((offset, limit) => approvalRegister(context.scope, context.viewer, context.filter, { view, q: query.q, sort: query.sort, dir: query.dir, offset, limit }), page, size);
}

export async function loadChoices(context: ApprovalContext) {
  return loadFilterChoices(context.scope, context.viewer, context.filter);
}
