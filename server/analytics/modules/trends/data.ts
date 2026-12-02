import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { approvalCountsByDepartment } from "@/lib/db/repositories/analytics-approvals.repository";
import { taskCountsByDepartment } from "@/lib/db/repositories/analytics-tasks.repository";
import type { Viewer } from "@/server/analytics/scope";
import { indiaToday, type Period } from "@/server/analytics/periods";
import { analyticsContext, istEnd, istStart, type AnalyticsContext } from "@/server/analytics/core/context";
import { parseAnalyticsQuery } from "@/server/analytics/core/query";
import { MODULE_SINCE } from "@/server/analytics/dictionary";
import { approvalContext, loadOverview as loadApprovalOverview } from "@/server/analytics/modules/approvals/data";
import { loadOverview as loadTaskOverview, taskBoardContext } from "@/server/analytics/modules/tasks/data";
import { loadOverview as loadInfoOverview } from "@/server/analytics/modules/information/data";
import { loadOverview as loadMeetingOverview } from "@/server/analytics/modules/meetings/data";
import { loadOverview as loadTicketOverview } from "@/server/analytics/modules/tickets/data";
import { executiveAccess, loadDepartmentRows, loadMonthly, moduleContexts, type DepartmentRow, type ExecutiveAccess, type ExecutiveContext, type ModuleSeries, type MonthPoint } from "@/server/analytics/modules/executive/data";
import { departmentsShown, EXECUTIVE_QUERY_SPEC, monthHasHistory, type ExecutiveQuery } from "@/server/analytics/modules/executive/spec";
import {
  averageMiss,
  backTest,
  changeOf,
  comparisonWindows,
  forecastFrom,
  historyWindowEnds,
  monthRange,
  TRENDS_QUERY_SPEC,
  type BackTestRow,
  type Change,
  type DepartmentMeasure,
  type Forecast,
  type TrendsQuery,
} from "@/server/analytics/modules/trends/spec";

// v1.106.0 (D-600..D-603; owner's Analytics brief §7 "09 Trends & Forecasts",
// Stage 1 audit §8 "v1.106.0"): what Trends & Forecasts loads, page by page.
// Like Executive, Trends works out NO figure of its own:
//  - monthly series: Executive's loadMonthly (each module's own trend loader
//    for a twelve-month custom period), one call per twelve months (12 / 24 / 36);
//  - comparisons: each module's own loadOverview for each of the two periods;
//  - department figures: the module registers' own conditions counted by
//    department (approvalCountsByDepartment, taskCountsByDepartment);
//  - forecasts: the existing straight line (forecastNext) over those series.
// Months before a module's first record are null ("Not enough historical data
// available"), never 0. Scope as everywhere: resolved on the server (My team =
// the whole reporting line, D-538).
type Query = Record<string, string | undefined>;

export interface TrendsContext extends AnalyticsContext<TrendsQuery> {
  viewer: Viewer;
  access: ExecutiveAccess;
  global: Query; // scope, period, comparison: what every module link carries
}

export async function trendsContext(viewer: Viewer, raw: Query, now = new Date()): Promise<TrendsContext> {
  const base = await analyticsContext<TrendsQuery>(viewer, raw, TRENDS_QUERY_SPEC, now);
  const access = await executiveAccess(viewer, base.scope.kind);
  const global: Query = {
    scope: base.scope.kind,
    period: base.period.key,
    from: base.period.key === "custom" ? base.period.from : undefined,
    to: base.period.key === "custom" ? base.period.to : undefined,
    compare: base.compare === "LAST_YEAR" ? "LAST_YEAR" : undefined,
  };
  return { ...base, viewer, access, global };
}

// Executive's loaders take an Executive context: the same viewer, scope,
// modules and time, with the period ending where the window ends.
function asExecutive(context: TrendsContext, periodTo: string = context.period.to): ExecutiveContext {
  return {
    scope: context.scope,
    scopes: context.scopes,
    period: { ...context.period, to: periodTo },
    previous: context.previous,
    compare: context.compare,
    query: parseAnalyticsQuery<ExecutiveQuery>({}, EXECUTIVE_QUERY_SPEC),
    now: context.now,
    viewer: context.viewer,
    access: context.access,
    global: context.global,
    management: false,
  };
}

// ---- Historical Performance ---------------------------------------------------------------------
export interface HistorySeries {
  months: string[];
  window: { from: string; to: string };
  series: ModuleSeries[];
  backlog: { requests: MonthPoint[] | null; tasks: MonthPoint[] | null };
}

// 12, 24 or 36 months ending with the period's last month (this month when
// the period runs into the future), each module from its own monthly loader.
export async function loadHistory(context: TrendsContext, months: number, today: string = indiaToday(context.now), end: string = context.period.to > today ? today : context.period.to): Promise<HistorySeries> {
  const ends = historyWindowEnds(end, months);
  const parts = await Promise.all(ends.map((to) => loadMonthly(asExecutive(context, to), today, true)));
  const first = parts[0]!;
  const series: ModuleSeries[] = first.series.map((item) => ({
    key: item.key,
    label: item.label,
    created: parts.flatMap((part) => part.series.find((entry) => entry.key === item.key)?.created ?? []),
    completed: item.completed ? parts.flatMap((part) => part.series.find((entry) => entry.key === item.key)?.completed ?? []) : null,
  }));
  const joined = (pick: (part: (typeof parts)[number]) => MonthPoint[] | null) => (pick(first) ? parts.flatMap((part) => pick(part) ?? []) : null);
  return {
    months: parts.flatMap((part) => part.months),
    window: { from: first.window.from, to: parts[parts.length - 1]!.window.to },
    series,
    backlog: { requests: joined((part) => part.backlog.requests), tasks: joined((part) => part.backlog.tasks) },
  };
}

// How many months of the window have data, per module (the "only where data
// exists" note), and the first month with data.
export function monthsWithData(points: readonly MonthPoint[]): number {
  return points.filter((point) => point.value !== null).length;
}

// Department trends: one count per department and month (the module
// register's own condition), for the departments the viewer may compare
// (Whole organisation; My department(s)). Months before the module's first
// record: null.
export interface DepartmentTrend {
  measure: DepartmentMeasure;
  months: string[];
  rows: { id: number; name: string; values: (number | null)[] }[];
  since: string;
}

const MEASURE_MODULE: Record<DepartmentMeasure, "tasks" | "approvals"> = { tasks_created: "tasks", tasks_completed: "tasks", requests_raised: "approvals", requests_completed: "approvals" };

export function defaultMeasure(access: ExecutiveAccess): DepartmentMeasure | null {
  return access.task ? "tasks_created" : access.approval ? "requests_raised" : null;
}

export async function loadDepartmentTrend(context: TrendsContext, given: readonly string[], measure: DepartmentMeasure | null = context.query.measure ?? defaultMeasure(context.access)): Promise<DepartmentTrend | null> {
  if (!departmentsShown(context.scope.kind) || !measure) return null;
  let months = [...given];
  const owner = MEASURE_MODULE[measure];
  if ((owner === "tasks" && !context.access.task) || (owner === "approvals" && !context.access.approval)) return null;
  const since = MODULE_SINCE[owner];
  // Only the months from the module's first record (earlier months have no data, D-600).
  months = months.filter((month) => monthHasHistory(month, since));
  const today = indiaToday(context.now);
  const [t, a] = await Promise.all([owner === "tasks" ? taskBoardContext(context.viewer, context.global, context.now) : null, owner === "approvals" ? approvalContext(context.viewer, context.global, context.now) : null]);
  const counts = await Promise.all(
    months.map(async (month): Promise<Map<number, number> | null> => {
      if (!monthHasHistory(month, since)) return null;
      const range = monthRange(month);
      const to = range.to > today ? today : range.to;
      if (t) {
        const map = await taskCountsByDepartment(t.scope, t.viewer, istStart(range.from), istEnd(to), t.filter);
        return new Map([...map].map(([id, row]) => [id, measure === "tasks_created" ? row.created : row.completed]));
      }
      if (!a) return null;
      const period: Period = { key: "custom", label: month, from: range.from, to };
      const map = await approvalCountsByDepartment(a.scope, a.viewer, { ...a.filter, period });
      return new Map([...map].map(([id, row]) => [id, measure === "requests_raised" ? row.raised : row.decided]));
    }),
  );
  const ids = new Set<number>();
  for (const map of counts) for (const [id, value] of map ?? []) if (value > 0) ids.add(id);
  const named = [...ids].filter((id) => id > 0);
  const names = new Map<number, string>();
  if (named.length) {
    const [rows] = await getDbPool().query<(RowDataPacket & { id: number; name: string })[]>("SELECT id, name FROM departments WHERE id IN (?)", [named]);
    for (const row of rows) names.set(Number(row.id), String(row.name));
  }
  const rows = [...ids]
    .map((id) => ({ id, name: id === 0 ? "No department" : (names.get(id) ?? `Department ${id}`), values: counts.map((map) => (map === null ? null : (map.get(id) ?? 0))) }))
    .sort((left, right) => (left.id === 0 ? 1 : right.id === 0 ? -1 : left.name.localeCompare(right.name)));
  return { measure, months: [...months], rows, since };
}

export interface HistoricalData extends HistorySeries {
  requested: number; // 12 / 24 / 36
  departments: DepartmentTrend | null;
}

export async function loadHistorical(context: TrendsContext, today: string = indiaToday(context.now)): Promise<HistoricalData> {
  const requested = Number(context.query.months);
  const history = await loadHistory(context, requested, today);
  const departments = await loadDepartmentTrend(context, history.months.slice(-12));
  return { ...history, requested, departments };
}

// ---- Comparative Analysis ------------------------------------------------------------------------
export type HistoryState = "full" | "partial" | "none";
// Whether a period has the module's data: none (it ends before the first
// record), partial (it starts before it) or full.
export const historyState = (period: Pick<Period, "from" | "to">, since: string): HistoryState => (period.to < since ? "none" : period.from < since ? "partial" : "full");

export interface ComparisonRow {
  key: string;
  module: "approvals" | "tasks" | "information" | "meetings" | "tickets";
  label: string;
  metric: string; // the dictionary entry
  unit: "count" | "percent";
  now: number | null;
  before: number | null; // null: the comparison period has no data for the module
  change: Change | null;
  state: HistoryState; // of the comparison period
  register: { view: string; extra?: Query } | null; // the register a count opens
}

export interface ComparativeData {
  current: Period;
  previous: Period;
  rows: ComparisonRow[];
  departments: { id: number; name: string; requests: [number, number] | null; requestsRate: [number | null, number | null] | null; tasks: [number, number] | null; tasksRate: [number | null, number | null] | null }[] | null;
}

const rawOf = (context: TrendsContext, period: Period): Query => ({ scope: context.scope.kind, period: "custom", from: period.from, to: period.to });

export async function loadComparative(context: TrendsContext, today: string = indiaToday(context.now)): Promise<ComparativeData> {
  const { current, previous } = comparisonWindows(context.query.basis, context.period, context.previous, today);
  const executive = asExecutive(context);
  const [now, then] = await Promise.all([moduleContexts(executive, rawOf(context, current)), moduleContexts(executive, rawOf(context, previous))]);
  const both = async <C, R>(a: C | null, b: C | null, load: (value: C) => Promise<R>): Promise<[R, R] | null> => (a && b ? Promise.all([load(a), load(b)]) : null);
  const [approvals, tasks, information, meetings, tickets, deptNow, deptThen] = await Promise.all([
    both(now.approvals, then.approvals, loadApprovalOverview),
    both(now.tasks, then.tasks, loadTaskOverview),
    both(now.information, then.information, loadInfoOverview),
    both(now.meetings, then.meetings, loadMeetingOverview),
    both(now.tickets, then.tickets, loadTicketOverview),
    loadDepartmentRows(executive, now),
    loadDepartmentRows(executive, then),
  ]);
  const rows: ComparisonRow[] = [];
  const add = (module: ComparisonRow["module"], key: string, label: string, metric: string, unit: ComparisonRow["unit"], values: [number | null, number | null], register: ComparisonRow["register"]) => {
    const state = historyState(previous, MODULE_SINCE[module]);
    const before = state === "none" ? null : values[1];
    rows.push({ key, module, label, metric, unit, now: values[0], before, change: changeOf(values[0], before), state, register });
  };
  if (approvals) {
    const [a, b] = approvals;
    add("approvals", "requests_raised", "Requests raised", "raised", "count", [a.kpis.raised, b.kpis.raised], { view: "raised" });
    add("approvals", "requests_completed", "Requests completed (approved or rejected)", "x_approvals_completed", "count", [a.kpis.approved + a.kpis.rejected, b.kpis.approved + b.kpis.rejected], { view: "decided" });
    add("approvals", "request_completion", "Request completion rate", "x_approval_completion", "percent", [a.cohort.completionRate, b.cohort.completionRate], null);
  }
  if (tasks) {
    const [a, b] = tasks;
    add("tasks", "tasks_created", "Tasks created", "x_tasks_created", "count", [a.now.createdInPeriod, b.now.createdInPeriod], { view: "created" });
    add("tasks", "tasks_completed", "Tasks completed", "x_tasks_completed", "count", [a.now.completedInPeriod, b.now.completedInPeriod], { view: "completed" });
    add("tasks", "task_completion", "Task completion rate", "x_task_completion", "percent", [a.now.completionRate, b.now.completionRate], null);
  }
  if (information) {
    const [a, b] = information;
    add("information", "info_published", "Information published", "x_info_published", "count", [a.now.published, b.now.published], { view: "published" });
    add("information", "ack_rate", "Acknowledgement rate", "x_ack_rate", "percent", [a.recipients.ackRate, b.recipients.ackRate], null);
  }
  if (meetings) {
    const [a, b] = meetings;
    add("meetings", "meetings_scheduled", "Meetings scheduled", "m_scheduled", "count", [a.now.scheduled, b.now.scheduled], { view: "scheduled" });
    add("meetings", "meetings_held", "Meetings held", "m_held", "count", [a.now.held, b.now.held], { view: "held" });
  }
  if (tickets) {
    const [a, b] = tickets;
    add("tickets", "tickets_raised", "Tickets raised", "k_raised", "count", [a.now.raised, b.now.raised], { view: "raised" });
    add("tickets", "tickets_completed", "Tickets completed by IT", "k_completed", "count", [a.now.completed, b.now.completed], { view: "completed" });
  }
  let departments: ComparativeData["departments"] = null;
  if (deptNow && deptThen) {
    const before = new Map(deptThen.map((row) => [row.id, row]));
    const ids = new Set<number>([...deptNow.map((row) => row.id), ...deptThen.map((row) => row.id)]);
    const nowMap = new Map(deptNow.map((row) => [row.id, row]));
    departments = [...ids]
      .map((id) => {
        const n: DepartmentRow | undefined = nowMap.get(id);
        const b: DepartmentRow | undefined = before.get(id);
        const name = n?.name ?? b?.name ?? `Department ${id}`;
        const requests = n?.requests || b?.requests ? ([n?.requests?.raised ?? 0, b?.requests?.raised ?? 0] as [number, number]) : null;
        const tasksPair = n?.tasks || b?.tasks ? ([n?.tasks?.created ?? 0, b?.tasks?.created ?? 0] as [number, number]) : null;
        return { id, name, requests, requestsRate: requests ? ([n?.requests?.completionRate ?? null, b?.requests?.completionRate ?? null] as [number | null, number | null]) : null, tasks: tasksPair, tasksRate: tasksPair ? ([n?.tasks?.completionRate ?? null, b?.tasks?.completionRate ?? null] as [number | null, number | null]) : null };
      })
      .filter((row) => (row.requests && (row.requests[0] || row.requests[1])) || (row.tasks && (row.tasks[0] || row.tasks[1])))
      .sort((left, right) => (left.id === 0 ? 1 : right.id === 0 ? -1 : left.name.localeCompare(right.name)));
  }
  return { current, previous, rows, departments };
}

// ---- Forecasting -----------------------------------------------------------------------------
export interface ForecastRow {
  key: string;
  label: string;
  module: "approvals" | "tasks" | "information" | "meetings" | "tickets";
  metric: string;
  kind: "volume" | "backlog";
  forecast: Forecast | null;
  monthsAvailable: number; // complete months with data
  since: string;
  toDate: number | null; // the forecast month so far
  backTest: BackTestRow[];
  averageMiss: number | null;
  register: { view: string } | null; // what "so far" opens
}

export interface ForecastData {
  forecastMonth: string; // the month estimated (the month in progress)
  history: { from: string; to: string; months: string[] }; // complete months considered (36 at most)
  rows: ForecastRow[];
  departments: { measure: DepartmentMeasure; rows: { id: number; name: string; forecast: Forecast | null; monthsAvailable: number }[] } | null;
}

export async function loadForecast(context: TrendsContext, today: string = indiaToday(context.now)): Promise<ForecastData> {
  // 36 months ending this month: the last is the month in progress (the one
  // forecast); the 35 before it are complete and feed the line and the back-test.
  const history = await loadHistory(context, 36, today, today);
  const all = history.months;
  const complete = all.slice(0, -1);
  const forecastMonth = all[all.length - 1]!;
  const rows: ForecastRow[] = [];
  const add = (key: string, label: string, module: ForecastRow["module"], metric: string, kind: ForecastRow["kind"], points: MonthPoint[] | null | undefined, register: ForecastRow["register"]) => {
    if (!points) return;
    const values = points.map((point) => point.value);
    const whole = values.slice(0, -1);
    const tests = backTest(complete, whole);
    rows.push({ key, label, module, metric, kind, forecast: forecastFrom(complete, whole), monthsAvailable: whole.filter((value) => value !== null).length, since: MODULE_SINCE[module], toDate: values[values.length - 1] ?? null, backTest: tests, averageMiss: averageMiss(tests), register });
  };
  const seriesOf = (key: string) => history.series.find((item) => item.key === key);
  add("requests_raised", "Requests raised", "approvals", "f_requests", "volume", seriesOf("approvals")?.created, { view: "raised" });
  add("requests_completed", "Requests completed", "approvals", "f_requests_completed", "volume", seriesOf("approvals")?.completed, { view: "decided" });
  add("tasks_created", "Tasks created", "tasks", "f_tasks", "volume", seriesOf("tasks")?.created, { view: "created" });
  add("tasks_completed", "Tasks completed", "tasks", "f_tasks_completed", "volume", seriesOf("tasks")?.completed, { view: "completed" });
  add("requests_backlog", "Open requests at month end (backlog)", "approvals", "f_backlog", "backlog", history.backlog.requests, null);
  add("tasks_backlog", "Open tasks at month end (backlog)", "tasks", "f_backlog", "backlog", history.backlog.tasks, null);
  // Department workload: tasks created per department (else requests raised), the last 12 complete months.
  const trend = await loadDepartmentTrend(context, complete.slice(-12), context.query.measure ?? defaultMeasure(context.access));
  const departments = trend
    ? {
        measure: trend.measure,
        rows: trend.rows.map((row) => ({ id: row.id, name: row.name, forecast: forecastFrom(trend.months, row.values), monthsAvailable: row.values.filter((value) => value !== null).length })),
      }
    : null;
  return { forecastMonth, history: { from: complete[0]!, to: complete[complete.length - 1]!, months: complete }, rows, departments };
}

