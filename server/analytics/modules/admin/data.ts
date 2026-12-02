import "server-only";
import { comparisonPeriod, indiaToday, resolvePeriod, type CompareMode, type Period } from "@/server/analytics/periods";
import { parseAnalyticsQuery, periodInput } from "@/server/analytics/core/query";
import { istEnd, istStart } from "@/server/analytics/core/context";
import { loadPagedRegister } from "@/server/analytics/core/register";
import { loadInsights, overdueApprovals, type InsightsOptions, type InsightsRange } from "@/lib/db/repositories/insights.repository";
import { dashboardChoices, loadApprovers, loadDepartments, loadRaisers, loadUtilisation } from "@/lib/db/repositories/dashboards.repository";
import { departmentNamesOf, listPendingTaskAges } from "@/lib/db/repositories/workload.repository";
import { aiAdoptionByDepartment, aiByMode, aiByProvider, aiDaily, aiEnabledPeople, aiFailureReasons, aiLimitDays, aiPeople, aiTools, aiTotals, aiWeekHours } from "@/lib/db/repositories/ai-analytics.repository";
import { summarizeWorkload, type WorkloadRow } from "@/server/workload/summary";
import { getSettingValue } from "@/server/settings/values";
import type { DashboardFilter } from "@/server/dashboards/filters";
import { adminQuerySpec, adminTab, nearLimitQuestions, normaliseAdminAddress, typeFilterOf, type AdminQuery, type AdminTab, type AdminTabSpec } from "@/server/analytics/modules/admin/spec";

// v1.107.0 (D-610..D-617; owner's brief §8, Stage 1 audit §3 11 / §8 "v1.107.0",
// audit bug 10): what Admin Intelligence & AI Analytics loads. NO figure is
// worked out here: every number comes from the old pages' own loaders
// (insights.repository loadInsights, dashboards.repository load*,
// workload.repository + server/workload/summary, ai-analytics.repository),
// now given the shared India-time period (server/analytics/periods.ts
// resolvePeriod / comparisonPeriod) and the shared address reader
// (parseAnalyticsQuery) instead of each page's own period rules. Scope: these
// are Admin-area pages (IT team and Super Admin), whole organisation, exactly as
// before; every page checks the Admin area and its own page-access key.
type Query = Record<string, string | undefined>;
export const ORG_SCOPE_LABEL = "Whole organisation";

export interface AdminContext {
  tab: AdminTab;
  spec: AdminTabSpec;
  period: Period | null; // null on Workload (figures are "now")
  previous: Period | null;
  compare: CompareMode;
  explicitPeriod: boolean; // the address names a period (Summary's default windows apply otherwise)
  query: AdminQuery;
  workflowId: number | null; // -1 = custom approvals
  departmentId: number | null;
  choices: { types: { id: number; name: string }[]; departments: { id: number; name: string }[] };
  global: Query; // period, dates, comparison, type, department: every link keeps them
  now: Date;
  today: string;
}

export async function adminContext(tab: AdminTab, raw: Query, now = new Date()): Promise<AdminContext> {
  const spec = adminTab(tab);
  const address = normaliseAdminAddress(tab, raw);
  const querySpec = adminQuerySpec(tab);
  const today = indiaToday(now);
  const period = spec.defaultPeriod ? resolvePeriod(periodInput(address, querySpec), today) : null;
  const compare: CompareMode = address.compare === "LAST_YEAR" ? "LAST_YEAR" : "PREVIOUS";
  const previous = period ? comparisonPeriod(period, compare) : null;
  const query = parseAnalyticsQuery<AdminQuery>(address, querySpec);
  const choices = tab === "ai" ? { types: [], departments: [] } : await dashboardChoices();
  const workflowId = typeFilterOf(query.type, choices.types.map((type) => type.id));
  const departmentId = query.departmentId !== null && choices.departments.some((item) => item.id === query.departmentId) ? query.departmentId : null;
  const global: Query = {
    period: period && address.period ? period.key : undefined,
    from: period?.key === "custom" ? period.from : undefined,
    to: period?.key === "custom" ? period.to : undefined,
    compare: compare === "LAST_YEAR" ? "LAST_YEAR" : undefined,
    type: workflowId === null ? undefined : String(workflowId),
    dept: departmentId === null ? undefined : String(departmentId),
  };
  return { tab, spec, period, previous, compare, explicitPeriod: Boolean(address.period), query: { ...query, departmentId }, workflowId, departmentId, choices, global, now, today };
}

export const rangeOf = (period: Period): InsightsRange => ({ from: istStart(period.from), to: istEnd(period.to) });
export const dashboardFilterOf = (context: AdminContext, period: Period): DashboardFilter => ({ from: period.from, to: period.to, workflowId: context.workflowId, departmentId: context.departmentId });

// ---- Summary ---------------------------------------------------------------------------------
export interface SummaryWindows {
  approved: Period;
  average: Period;
  decisions: Period;
  levels: Period;
  months: Period | null; // null = the last six months (the old window)
}
// With no period in the address each figure keeps its old window (D-612); with one, all use it.
export function summaryWindows(context: AdminContext): SummaryWindows {
  const at = (key: string) => resolvePeriod({ key }, context.today);
  if (context.explicitPeriod && context.period) return { approved: context.period, average: context.period, decisions: context.period, levels: context.period, months: context.period };
  return { approved: at("30d"), average: at("90d"), decisions: at("30d"), levels: at("90d"), months: null };
}

export async function loadSummary(context: AdminContext) {
  const windows = summaryWindows(context);
  const filters = { workflowId: context.workflowId, departmentId: context.departmentId };
  const options: InsightsOptions = { ...filters, approved: rangeOf(windows.approved), average: rangeOf(windows.average), decisions: rangeOf(windows.decisions), levels: rangeOf(windows.levels), months: windows.months ? rangeOf(windows.months) : undefined };
  const before = { approved: comparisonPeriod(windows.approved, context.compare), average: comparisonPeriod(windows.average, context.compare) };
  const { q, sort, dir, page, size } = context.query;
  const [data, previous, overdue] = await Promise.all([
    loadInsights(options),
    loadInsights({ ...filters, approved: rangeOf(before.approved), average: rangeOf(before.average) }),
    loadPagedRegister((offset, limit) => overdueApprovals(filters, { q, sort, dir, offset, limit }), page, size),
  ]);
  return { data, previous: previous.totals, overdue, windows, before };
}

// ---- The four dashboards (the requests raised in the period, D-087) ---------------------------
export async function loadUtilisationTab(context: AdminContext) {
  const [rows, before] = await Promise.all([loadUtilisation(dashboardFilterOf(context, context.period!)), loadUtilisation(dashboardFilterOf(context, context.previous!))]);
  return { rows, before };
}
export async function loadDepartmentsTab(context: AdminContext) {
  const [rows, before] = await Promise.all([loadDepartments(dashboardFilterOf(context, context.period!)), loadDepartments(dashboardFilterOf(context, context.previous!))]);
  return { rows, before };
}
export async function loadApproversTab(context: AdminContext) {
  const [rows, before] = await Promise.all([loadApprovers(dashboardFilterOf(context, context.period!)), loadApprovers(dashboardFilterOf(context, context.previous!))]);
  return { rows, before };
}
export async function loadRaisersTab(context: AdminContext) {
  const [rows, before] = await Promise.all([loadRaisers(dashboardFilterOf(context, context.period!)), loadRaisers(dashboardFilterOf(context, context.previous!))]);
  return { rows, before };
}

// ---- Workload (now) --------------------------------------------------------------------------
export type WorkloadPerson = WorkloadRow & { department: string | null };
export async function loadWorkloadTab(context: AdminContext) {
  const tasks = await listPendingTaskAges();
  const departments = await departmentNamesOf([...new Set(tasks.map((task) => task.approverId))]);
  // The department filter: the person's department today (the same names as the Department column).
  const wanted = context.departmentId === null ? null : (context.choices.departments.find((item) => item.id === context.departmentId)?.name ?? null);
  const kept = wanted === null ? tasks : tasks.filter((task) => departments.get(task.approverId) === wanted);
  const summary = summarizeWorkload(kept);
  const people: WorkloadPerson[] = summary.rows.map((row) => ({ ...row, department: departments.get(row.approverId) ?? null }));
  return { summary, people, tasks: kept };
}

// ---- AI Analytics (AI system figures only) -----------------------------------------------------
export async function aiPrices() {
  const [dailyLimit, priceIn, priceOut] = await Promise.all([
    getSettingValue("ai.daily_questions_per_person").then((value) => Number(value) || 50),
    getSettingValue("ai.price_in_per_million").then((value) => (value ? Number(value) : null)),
    getSettingValue("ai.price_out_per_million").then((value) => (value ? Number(value) : null)),
  ]);
  return { dailyLimit, priceIn, priceOut };
}

export async function loadAiTab(context: AdminContext) {
  const now = rangeOf(context.period!);
  const { q, dir, page, size } = context.query;
  // Group by Department (Top users): ordered by department first, across pages.
  const sort = context.query.sort ?? (context.query.group === "department" ? "department" : null);
  const settings = await aiPrices();
  const [totals, previous, enabled, daily, modes, providers, people, adoption, weekHours, tools, failures, reached, near] = await Promise.all([
    aiTotals(now),
    aiTotals(rangeOf(context.previous!)),
    aiEnabledPeople(),
    aiDaily(now),
    aiByMode(now),
    aiByProvider(now),
    loadPagedRegister((offset, limit) => aiPeople(now, { q, sort, dir, offset, limit }), page, size),
    aiAdoptionByDepartment(now),
    aiWeekHours(now),
    aiTools(now),
    aiFailureReasons(now),
    aiLimitDays(now, settings.dailyLimit),
    aiLimitDays(now, nearLimitQuestions(settings.dailyLimit)),
  ]);
  return { totals, previous, enabled, daily, modes, providers, people, adoption, weekHours, tools, failures, limit: { reached, near, dailyLimit: settings.dailyLimit, nearAt: nearLimitQuestions(settings.dailyLimit) }, priceIn: settings.priceIn, priceOut: settings.priceOut };
}
