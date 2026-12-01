import "server-only";
import { taskBoard, taskTrend, type TaskBoard } from "@/lib/db/repositories/analytics-center.repository";
import { taskDeliveryHistory, taskFilterChoices, taskFilterCondition, taskRegister, tasksReopened, taskWorkload, type DeliveryHistory, type TaskFilter, type TaskFilterChoices, type TaskRegisterRow, type WorkloadRow } from "@/lib/db/repositories/analytics-tasks.repository";
import { agingBuckets, type AgeBucket } from "@/server/analytics/center";
import type { Viewer } from "@/server/analytics/scope";
import { analyticsContext, istEnd, istStart, type AnalyticsContext } from "@/server/analytics/core/context";
import { loadPagedRegister, type RegisterPage } from "@/server/analytics/core/register";
import { getSettingValue } from "@/server/settings/values";
import { isRegisterSort, isWorkloadSort, TASK_QUERY_SPEC, type TaskQuery, type TaskView } from "@/server/analytics/modules/tasks/spec";

// v1.102.0 (D-547): what the Task Analytics module loads, tab by tab, on the
// shared foundation. The context comes from analyticsContext (the scope
// resolved from the viewer's own scopes, whatever the address says; the period
// with the module default, Last 30 days; the address validated by
// TASK_QUERY_SPEC). Every figure reuses the Analytics Center's task queries
// (taskBoard, taskTrend: same definitions as before, Super Admin bin left out)
// narrowed by the board's filters; the registers page on the server.
type Query = Record<string, string | undefined>;

export interface TaskBoardContext extends AnalyticsContext<TaskQuery> {
  filter: TaskFilter;
  from: Date;
  to: Date;
  buckets: AgeBucket[];
  viewer: Viewer; // who is looking (every loader re-applies their scope)
}

export async function taskBoardContext(viewer: Viewer, raw: Query, now = new Date()): Promise<TaskBoardContext> {
  const base = await analyticsContext<TaskQuery>(viewer, raw, TASK_QUERY_SPEC, now);
  const { query } = base;
  const buckets = agingBuckets(await getSettingValue("analytics.aging_days").catch(() => null));
  return { ...base, filter: { priority: query.priority, typeId: query.typeId, departmentId: query.departmentId, assigneeId: query.assigneeId }, from: istStart(base.period.from), to: istEnd(base.period.to), buckets, viewer };
}

const extraOf = (context: TaskBoardContext) => taskFilterCondition(context.filter);

// --- Overview -----------------------------------------------------------------------
export interface TaskOverview {
  now: TaskBoard;
  then: TaskBoard;
  reopenedTasks: number;
  reopenedBefore: number;
  trend: Awaited<ReturnType<typeof taskTrend>>;
  open: number;
}

export async function loadOverview(context: TaskBoardContext): Promise<TaskOverview> {
  const { scope, period, previous, buckets } = context;
  const viewer = viewerOf(context);
  const extra = extraOf(context);
  const [now, then, trend, reopenedTasks, reopenedBefore] = await Promise.all([
    taskBoard(scope, viewer, period, buckets, extra),
    taskBoard(scope, viewer, previous, buckets, extra),
    taskTrend(scope, viewer, period, extra),
    tasksReopened(scope, viewer, context.from, context.to, context.filter),
    tasksReopened(scope, viewer, istStart(previous.from), istEnd(previous.to), context.filter),
  ]);
  return { now, then, trend, reopenedTasks, reopenedBefore, open: openOf(now) };
}

export const openOf = (board: TaskBoard) => (board.status.OPEN ?? 0) + (board.status.IN_PROGRESS ?? 0) + (board.status.BLOCKED ?? 0);

// --- Delivery Performance ---------------------------------------------------------------
export interface TaskDelivery {
  now: TaskBoard;
  then: TaskBoard;
  history: DeliveryHistory;
  historyBefore: DeliveryHistory;
}

export async function loadDelivery(context: TaskBoardContext): Promise<TaskDelivery> {
  const { scope, period, previous, buckets } = context;
  const viewer = viewerOf(context);
  const extra = extraOf(context);
  const [now, then, history, historyBefore] = await Promise.all([
    taskBoard(scope, viewer, period, buckets, extra),
    taskBoard(scope, viewer, previous, buckets, extra),
    taskDeliveryHistory(scope, viewer, period, context.from, context.to, context.filter),
    taskDeliveryHistory(scope, viewer, previous, istStart(previous.from), istEnd(previous.to), context.filter),
  ]);
  return { now, then, history, historyBefore };
}

// --- Workload & Capacity ------------------------------------------------------------------
export interface TaskWorkloadData {
  board: TaskBoard;
  matrix: RegisterPage<WorkloadRow>;
  topOverdue: WorkloadRow[];
  topOpen: WorkloadRow[];
}

export async function loadWorkloadMatrix(context: TaskBoardContext, size: number = context.query.size, page: number = context.query.page): Promise<RegisterPage<WorkloadRow>> {
  const { query } = context;
  const viewer = viewerOf(context);
  const sort = isWorkloadSort(query.sort) ? query.sort : null;
  return loadPagedRegister((offset, limit) => taskWorkload(context.scope, viewer, { from: context.from, to: context.to, filter: context.filter, q: query.q, sort, dir: query.dir, offset, limit }), page, size);
}

export async function loadWorkload(context: TaskBoardContext): Promise<TaskWorkloadData> {
  const viewer = viewerOf(context);
  const top = (sort: "overdue" | "open") => taskWorkload(context.scope, viewer, { from: context.from, to: context.to, filter: context.filter, q: "", sort, dir: "desc", offset: 0, limit: 10 });
  const [board, matrix, overdue, open] = await Promise.all([taskBoard(context.scope, viewer, context.period, context.buckets, extraOf(context)), loadWorkloadMatrix(context), top("overdue"), top("open")]);
  return { board, matrix, topOverdue: overdue.rows.filter((row) => row.overdue > 0), topOpen: open.rows.filter((row) => row.open > 0) };
}

// --- Task Register ------------------------------------------------------------------------
export async function loadRegister(context: TaskBoardContext, view: TaskView = context.query.view, size: number = context.query.size, page: number = context.query.page): Promise<RegisterPage<TaskRegisterRow>> {
  const { query } = context;
  const viewer = viewerOf(context);
  const sort = isRegisterSort(query.sort) ? query.sort : null;
  return loadPagedRegister(
    (offset, limit) => taskRegister(context.scope, viewer, { view, from: context.from, to: context.to, filter: context.filter, status: query.status, timely: query.timely, q: query.q, sort, dir: query.dir, offset, limit }),
    page,
    size,
  );
}

export async function loadChoices(context: TaskBoardContext): Promise<TaskFilterChoices> {
  return taskFilterChoices(context.scope, viewerOf(context));
}

const viewerOf = (context: TaskBoardContext): Viewer => context.viewer;
