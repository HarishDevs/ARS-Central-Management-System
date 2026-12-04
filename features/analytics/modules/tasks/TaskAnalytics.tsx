import { formatDate } from "@/lib/format/date";
import { reportCentreHref, reportCentreLinks } from "@/server/reports/register-reports";
import { canUseReports } from "@/server/settings/features";
import Link from "next/link";
import { AlarmClock, Ban, CalendarClock, CalendarDays, CheckCircle2, ClipboardList, Gauge, Hourglass, LayoutDashboard, Lock, Percent, PlusCircle, RefreshCcw, Timer, Users, XCircle } from "lucide-react";
import { AnalyticsPicker } from "@/features/analytics/AnalyticsPicker";
import { TaskPriorityPill } from "@/features/ui/ChoicePill";
import { DataGrid, type GridRow } from "@/features/analytics/grid/DataGrid";
import { ServerRegister, type RegisterColumn } from "@/features/analytics/grid/ServerRegister";
import { Donut, type Slice } from "@/features/analytics/charts/Composition";
import { BarList, LineChart, hoursText } from "@/features/analytics/Charts";
import { ChartFrame } from "@/features/analytics/charts/ChartFrame";
import { KpiTile } from "@/features/analytics/kpi/KpiTile";
import { AnalyticsShell } from "@/features/analytics/shell/AnalyticsShell";
import { ModuleTabs } from "@/features/analytics/shell/ModuleTabs";
import { FilterToolbar, type FilterField } from "@/features/analytics/shell/FilterToolbar";
import { FilterChips, type FilterChip } from "@/features/analytics/shell/FilterChips";
import { ExportMenu, exportHref as moduleExportHref } from "@/features/analytics/shell/ExportMenu";
import { SavedViewMenu } from "@/features/analytics/shell/SavedViewMenu";
import { Unavailable } from "@/features/analytics/states/States";
import { BOARDS, monthLabel, type BoardKey } from "@/server/analytics/center";
import { bucketLabel, PERIOD_LABEL, type PeriodKey } from "@/server/analytics/periods";
import type { Viewer } from "@/server/analytics/scope";
import { analyticsHref } from "@/server/analytics/core/legacy";
import { moduleHref } from "@/server/analytics/core/query";
import { modulePath, type AnalyticsBase } from "@/server/analytics/core/registry";
import { cleanViewQuery, viewTarget } from "@/server/analytics/core/views";
import { TEAM_RULE } from "@/server/analytics/core/team";
import type { AnalyticsView } from "@/lib/db/repositories/analytics-views.repository";
import type { TaskRegisterRow, WorkloadRow } from "@/lib/db/repositories/analytics-tasks.repository";
import type { RegisterPage } from "@/server/analytics/core/register";
import { loadChoices, loadDelivery, loadOverview, loadRegister, loadWorkload, taskBoardContext, type TaskBoardContext } from "@/server/analytics/modules/tasks/data";
import {
  daysOf,
  PERIOD_VIEWS,
  TASK_PRIORITY_KEYS,
  TASK_QUERY_SPEC,
  TASK_STATUS_KEYS,
  TASK_TABS,
  TASK_VIEW_KEYS,
  TASK_VIEW_LABEL,
  type TaskRegisterSort,
  type TaskTab,
  type TaskView,
  type TaskWorkloadSort,
} from "@/server/analytics/modules/tasks/spec";

// v1.102.0 (D-547; owner's Analytics brief §7 "03 Task Analytics", Stage 1
// audit §3 03): Task Analytics on the shared Analytics foundation, in four
// tabs (Overview, Delivery Performance, Workload & Capacity, Task Register)
// under one Apply-based filter bar. Replaces the Analytics Center's Tasks
// board (TD-071 for this module). The figures are the Analytics Center's task
// definitions (taskBoard, taskTrend), narrowed by the filters; every number
// with records behind it opens the Task Register with exactly those tasks.
// Only the active tab loads data; everything is in the address.
type Query = Record<string, string | undefined>;

const TAB_ICON: Record<TaskTab, typeof LayoutDashboard> = { overview: LayoutDashboard, delivery: Gauge, workload: Users, register: ClipboardList };
const STATUS_LABEL: Record<string, string> = { OPEN: "Not started", IN_PROGRESS: "In progress", BLOCKED: "Blocked", COMPLETED: "Completed", CANCELLED: "Cancelled" };
const PRIORITY_LABEL: Record<string, string> = { LOW: "Low", NORMAL: "Normal", HIGH: "High", URGENT: "Urgent" };
const PRIORITY_COLOR: Record<string, string> = { LOW: "--color-chart-7", NORMAL: "--color-chart-1", HIGH: "--color-chart-3", URGENT: "--color-chart-5" };
const TIMELY_LABEL = { on_time: "Completed by the due date", late: "Completed late" } as const;
const day = (value: Date | string | null) => formatDate(value, { empty: "—" });
const count = (value: number) => value.toLocaleString("en-IN");
const pct = (value: number | null) => (value === null ? "—" : `${value}%`);
const trendLabel = (label: string) => (label.length === 7 ? monthLabel(label) : formatDate(label, { year: "never" }));

type Drill = (view: TaskView, changes?: Query) => string;

export async function TaskAnalytics({ base, boards, soon, query, viewer, canExport, views }: { base: AnalyticsBase; boards: readonly BoardKey[]; soon: readonly BoardKey[]; query: Query; viewer: Viewer; canExport: boolean; views: AnalyticsView[] }) {
  const context = await taskBoardContext(viewer, { ...query, scope: query.scope ?? (base === "/admin/insights/analytics" ? "ORGANISATION" : undefined) });
  const { scope, scopes, period, previous, query: tq } = context;
  const choices = await loadChoices(context);
  const tab = tq.tab;
  const path = modulePath(base, "tasks");

  // The address: the module-wide part (kept by every link), then the list part.
  const global: Query = {
    scope: scope.kind,
    period: period.key,
    from: period.key === "custom" ? period.from : undefined,
    to: period.key === "custom" ? period.to : undefined,
    compare: context.compare === "LAST_YEAR" ? "LAST_YEAR" : undefined,
    prio: tq.priority ?? undefined,
    ttype: tq.typeId ? String(tq.typeId) : undefined,
    dept: tq.departmentId === null ? undefined : String(tq.departmentId),
    assignee: tq.assigneeId ? String(tq.assigneeId) : undefined,
    size: tq.size !== 10 ? String(tq.size) : undefined,
  };
  const listPart: Query = {
    view: tab === "register" && tq.view !== "created" ? tq.view : undefined,
    tstatus: tab === "register" ? (tq.status ?? undefined) : undefined,
    timely: tab === "register" ? (tq.timely ?? undefined) : undefined,
    q: tq.q || undefined,
    sort: tq.sort ?? undefined,
    dir: tq.sort && tq.dir === "desc" ? "desc" : undefined,
  };
  const carry: Query = { ...global, tab: tab === "overview" ? undefined : tab, ...listPart };
  const href = (changes: Query) => moduleHref(path, carry, changes);
  const tabHref = (key: TaskTab) => moduleHref(path, { ...global, tab: key === "overview" ? undefined : key });
  // A drill-down opens the Register with the same scope, period and filters (brief §10).
  const drill: Drill = (view, changes = {}) => moduleHref(path, { ...global, tab: "register", view: view === "created" ? undefined : view }, changes);
  const exportHref = (kind: string, format: "csv" | "xlsx") => moduleExportHref("tasks", carry, kind, format);
  // v1.109.0 (TD-108): IT also get the same list in the Report Centre (background, up to 50,000 rows).
  const reportHref = canExport ? reportCentreLinks("tasks", carry, await canUseReports(viewer)) : undefined;
  const exportKinds: Record<TaskTab, { kind: string; label: string }[]> = {
    overview: [],
    delivery: [],
    workload: [{ kind: "workload", label: "Workload by assignee" }],
    register: [{ kind: "register", label: "Task register" }],
  };

  const nameOf = (list: { id: number; name: string }[], id: number | null) => list.find((item) => item.id === id)?.name ?? String(id);
  const chipList: (FilterChip | null)[] = [
    tq.priority ? { key: "prio", label: `Priority: ${PRIORITY_LABEL[tq.priority]}`, removeHref: href({ prio: undefined, page: undefined }) } : null,
    tq.typeId ? { key: "ttype", label: `Task type: ${nameOf(choices.types, tq.typeId)}`, removeHref: href({ ttype: undefined, page: undefined }) } : null,
    tq.departmentId !== null ? { key: "dept", label: `Assignee's department: ${tq.departmentId === 0 ? "No department" : nameOf(choices.departments, tq.departmentId)}`, removeHref: href({ dept: undefined, page: undefined }) } : null,
    tq.assigneeId ? { key: "assignee", label: `Assignee: ${nameOf(choices.assignees, tq.assigneeId)}`, removeHref: href({ assignee: undefined, page: undefined }) } : null,
    tab === "register" && tq.status ? { key: "tstatus", label: `Status: ${STATUS_LABEL[tq.status]}`, removeHref: href({ tstatus: undefined, page: undefined }) } : null,
    tab === "register" && tq.timely ? { key: "timely", label: TIMELY_LABEL[tq.timely], removeHref: href({ timely: undefined, page: undefined }) } : null,
  ];
  const chips = chipList.filter((chip): chip is FilterChip => Boolean(chip));
  const activeCount = chips.length + (period.key !== "30d" ? 1 : 0);
  const resetHref = moduleHref(path, { tab: tab === "overview" ? undefined : tab });
  const fields: FilterField[] = [
    { id: "kf-prio", name: "prio", label: "Priority", icon: "priority", all: "All priorities", value: global.prio ?? "", options: TASK_PRIORITY_KEYS.map((key) => ({ value: key, label: PRIORITY_LABEL[key]! })) },
    { id: "kf-type", name: "ttype", label: "Task type", icon: "form", all: "All task types", value: global.ttype ?? "", options: choices.types.map((item) => ({ value: String(item.id), label: item.name })) },
    { id: "kf-dept", name: "dept", label: "Assignee's department", icon: "department", all: "All departments", value: global.dept ?? "", options: [{ value: "0", label: "No department" }, ...choices.departments.map((item) => ({ value: String(item.id), label: item.name }))] },
    { id: "kf-assignee", name: "assignee", label: "Assignee", icon: "person", all: "Anyone", value: global.assignee ?? "", options: choices.assignees.map((item) => ({ value: String(item.id), label: item.name })) },
    ...(tab === "register" ? [{ id: "kf-status", name: "tstatus", label: "Status", icon: "status" as const, all: "Any status", value: listPart.tstatus ?? "", options: TASK_STATUS_KEYS.map((key) => ({ value: key, label: STATUS_LABEL[key]! })) }] : []),
  ];
  const periods = (Object.keys(PERIOD_LABEL) as PeriodKey[]).map((key) => ({ value: key, label: PERIOD_LABEL[key] }));
  const scopeChoices = scopes.filter((item) => item.kind !== "APPROVALS").map((item) => ({ value: item.kind, label: item.kind === "MINE" ? "Mine (assigned to or created by me)" : item.label }));
  const meta = BOARDS.find((item) => item.key === "tasks")!;
  const viewQuery = cleanViewQuery({ ...carry }, TASK_QUERY_SPEC);

  return (
    <AnalyticsShell
      base={base}
      module="tasks"
      title="Task Analytics"
      description={meta.what}
      meta={`${scope.label} · ${period.key === "custom" ? period.label : `${period.label}: ${formatDate(period.from)} – ${formatDate(period.to)}`} · compared with ${formatDate(previous.from)} – ${formatDate(previous.to)} · India time (UTC+5:30)`}
      refreshedAt={context.now}
      refreshHref={href({})}
      refreshNote="Figures are worked out when the page opens. Period figures use each task's own date (created, completed, cancelled or the event's date); “now” figures ignore the period. Tasks in the Super Admin bin are never counted."
      actions={
        <>
          <AnalyticsPicker boards={BOARDS.filter((item) => boards.includes(item.key) || soon.includes(item.key)).map((item) => ({ value: item.key, label: item.label, href: analyticsHref(base, { board: item.key, scope: scope.kind, period: query.period, from: query.from, to: query.to, compare: query.compare }), disabled: !boards.includes(item.key) }))} board="tasks" scope={scope.kind} compact />
          <Link href={`${base}/metrics#x_tasks_created`} className="link text-label">
            How these are worked out
          </Link>
          <SavedViewMenu target={viewTarget("tasks")} views={views} hrefOf={(saved) => moduleHref(path, saved)} query={viewQuery} />
          {canExport && <ExportMenu items={exportKinds[tab]} href={exportHref} reportHref={reportHref} testid="task-export-menu" />}
        </>
      }
      filters={
        <>
          <FilterToolbar
            id="task-filters"
            label="Filter task analytics"
            action={path}
            keep={{ tab: tab === "overview" ? undefined : tab, view: listPart.view, timely: listPart.timely, compare: global.compare, size: global.size }}
            scopes={scopeChoices}
            scope={scope.kind}
            periods={periods}
            period={period.key}
            from={period.from}
            to={period.to}
            fields={fields}
            activeCount={activeCount}
            resetHref={resetHref}
            testid="task-filter-bar"
            prefix="kf"
          />
          <FilterChips chips={chips} resetHref={resetHref} />
        </>
      }
      tabs={<ModuleTabs label="Task analytics sections" testid="task-tabs" tabTestId={(key) => `task-tab-${key}`} active={tab} tabs={TASK_TABS.map((item) => ({ key: item.key, label: item.label, href: tabHref(item.key), icon: TAB_ICON[item.key] }))} />}
    >
      <div data-testid="task-analytics" data-tab={tab}>
        <p className="mb-4 text-caption text-ink-muted">
          {scope.kind === "TEAM" ? `${TEAM_RULE} ` : ""}Tasks count by the assignee (in My requests: assigned to or created by you). Subtasks count as tasks, and each occurrence of a recurring task counts on its own. Times are calendar time, not working hours.
        </p>
        {tab === "overview" && <Overview context={context} drill={drill} />}
        {tab === "delivery" && <Delivery context={context} drill={drill} />}
        {tab === "workload" && <Workload context={context} href={href} drill={drill} />}
        {tab === "register" && <RegisterTab context={context} href={href} path={path} carry={carry} />}
      </div>
    </AnalyticsShell>
  );
}

const Card = ChartFrame;
const compareText = (context: TaskBoardContext) => (context.compare === "LAST_YEAR" ? "same period last year" : "previous period");

// --- Overview --------------------------------------------------------------------------
async function Overview({ context, drill }: { context: TaskBoardContext; drill: Drill }) {
  const data = await loadOverview(context);
  const { now, then } = data;
  const against = compareText(context);
  const status: Slice[] = [
    { key: "OPEN", label: "Not started", value: now.status.OPEN ?? 0, colorVar: "--color-chart-1", href: drill("open", { tstatus: "OPEN" }) },
    { key: "IN_PROGRESS", label: "In progress", value: now.status.IN_PROGRESS ?? 0, colorVar: "--color-chart-4", href: drill("open", { tstatus: "IN_PROGRESS" }) },
    { key: "BLOCKED", label: "Blocked", value: now.status.BLOCKED ?? 0, colorVar: "--color-chart-5", href: drill("blocked") },
  ];
  const rateCompare = (a: number | null, b: number | null) => (a !== null && b !== null ? { now: a, before: b, against } : undefined);
  return (
    <div className="space-y-5">
      <section aria-label="Tasks in the period and now" className="grid grid-cols-2 gap-3 lg:grid-cols-5" data-testid="task-kpis">
        <KpiTile metric="x_tasks_created" icon={PlusCircle} tint="blue" label="Created" value={count(now.createdInPeriod)} href={drill("created")} testid="kpi-created" note="Created in the period" compare={{ now: now.createdInPeriod, before: then.createdInPeriod, against }} />
        <KpiTile metric="x_tasks_completed" icon={CheckCircle2} tint="green" label="Completed" value={count(now.completedInPeriod)} href={drill("completed")} testid="kpi-completed" note="Completed in the period" compare={{ now: now.completedInPeriod, before: then.completedInPeriod, against }} />
        <KpiTile metric="x_tasks_open" icon={Hourglass} tint="amber" label="Open now" value={count(data.open)} href={drill("open")} testid="kpi-open" note={`${now.noDueDate} without a due date`} />
        <KpiTile metric="x_tasks_overdue" icon={AlarmClock} tint="red" label="Overdue now" value={count(now.overdue)} href={drill("overdue")} testid="kpi-overdue" note="Open and past the due date" />
        <KpiTile metric="t_due_today" icon={CalendarClock} tint="amber" label="Due today" value={count(now.dueToday)} href={drill("due_today")} testid="kpi-due-today" note="Open, due today (India date)" />
        <KpiTile metric="t_due_week" icon={CalendarDays} tint="blue" label="Due in 7 days" value={count(now.dueWeek)} href={drill("due_week")} testid="kpi-due-week" note="Open, due from now to 7 days ahead" />
        <KpiTile metric="x_task_completion" icon={Percent} tint="green" label="Completion rate" value={pct(now.completionRate)} href={drill("created")} testid="kpi-completion" note="Of the tasks created in the period (not cancelled)" compare={rateCompare(now.completionRate, then.completionRate)} />
        <KpiTile metric="t_cancel_rate" icon={XCircle} tint="red" label="Cancellation rate" value={pct(now.cancellationRate)} href={drill("cancelled")} testid="kpi-cancellation" note={`Of the ${count(now.createdInPeriod)} created in the period`} compare={rateCompare(now.cancellationRate, then.cancellationRate)} />
        <KpiTile metric="t2_reopened_tasks" icon={RefreshCcw} tint="red" label="Reopened" value={count(data.reopenedTasks)} href={drill("reopened")} testid="kpi-reopened" note={`${count(now.reopened)} reopen${now.reopened === 1 ? "" : "s"} in the period`} compare={{ now: data.reopenedTasks, before: data.reopenedBefore, against }} />
        <KpiTile metric="t_blocked" icon={Lock} tint="red" label="Blocked now" value={count(now.blocked.count)} href={drill("blocked")} testid="kpi-blocked" note={now.blocked.avgHours === null ? "Nothing blocked" : `Blocked for ${hoursText(now.blocked.avgHours)} on average`} />
      </section>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card title="Open tasks by status (now)" note="Every open task, whenever it was created. Each status opens its tasks." testid="task-status-now">
          <Donut title="Open tasks by status" slices={status} centerLabel="Open" />
        </Card>
        <div className="xl:col-span-2" data-testid="task-trend">
          <LineChart
            title="Tasks created and completed"
            help="Created: by the India date the task was created. Completed: by the date it was completed. Days for periods up to 62 days, months beyond."
            labels={data.trend.labels.map(trendLabel)}
            series={[
              { key: "created", label: "Created", colorVar: "--color-primary-600", marker: "circle" },
              { key: "completed", label: "Completed", colorVar: "--color-success-600", marker: "square", dash: "6 3" },
            ]}
            values={{ created: data.trend.created, completed: data.trend.completed }}
            empty="No tasks created or completed in this period."
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card title="By assignee's department" note="Open now, overdue now, and completed in the period, by the assignee's department today. Each count opens its tasks." testid="task-by-department">
          <DataGrid caption="Tasks by assignee's department" columns={[{ label: "Department" }, { label: "Open", numeric: true }, { label: "Overdue", numeric: true }, { label: "Completed", numeric: true }]} rows={departmentRows(now.byDepartment, drill)} noun="departments" searchable={false} minWidth="min-w-0" dense />
        </Card>
        <Card title="By priority" note="Open now and completed in the period, by priority. Each bar opens its open tasks." testid="task-by-priority">
          <BarList title="Open tasks by priority" rows={TASK_PRIORITY_KEYS.map((key) => {
            const row = now.byPriority.find((item) => item.label === key);
            return { label: PRIORITY_LABEL[key]!, value: row?.open ?? 0, href: row?.open ? drill("open", { prio: key }) : undefined, note: `${row?.completed ?? 0} completed in the period` };
          })} empty="No tasks." />
        </Card>
        <Card title="By task type" note="Open now, and completed in the period, by task type (the 15 with the most open tasks)." testid="task-by-type">
          <BarList
            title="Open tasks by task type"
            rows={now.byType.map((row) => ({ label: row.label, value: row.open, href: row.open ? drill("open", { ttype: String(row.id) }) : undefined, note: `${row.completed} completed in the period` }))}
            empty="No tasks."
          />
        </Card>
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="Priority distribution (open now)" note="The share of each priority among the open tasks.">
          <Donut title="Open tasks by priority" slices={TASK_PRIORITY_KEYS.map((key) => ({ key, label: PRIORITY_LABEL[key]!, value: now.byPriority.find((item) => item.label === key)?.open ?? 0, colorVar: PRIORITY_COLOR[key]!, href: drill("open", { prio: key }) }))} centerLabel="Open" />
        </Card>
        <Card title="Not counted here" note="What this module can't show from the stored data.">
          <div className="space-y-2">
            <Unavailable title="Unassigned workload" why="Not applicable: a task can't be saved without an assignee, so there is never unassigned work." />
            <Unavailable title="Effort and utilisation" why="Time logs exist on tasks (Tasks & projects), but working hours per person are not recorded, so utilisation isn't worked out." />
          </div>
        </Card>
      </div>
    </div>
  );
}

function departmentRows(rows: { id: number; label: string; open: number; overdue: number; completed: number }[], drill: Drill): GridRow[] {
  return rows.map((row) => {
    // "No department" (id 0) and the named departments open their tasks (the assignee's department today).
    // v1.109.0 (TD-080 closed): by the department's id, so two departments with one name keep their own link.
    const dept = { dept: String(row.id) };
    const cell = (value: number, view: TaskView, className = "") => (value > 0 && dept ? <Link key={view} href={drill(view, dept)} className={`link tabular-nums ${className}`}>{count(value)}</Link> : count(value));
    return { key: `d${row.id}`, cells: [row.label, cell(row.open, "open"), cell(row.overdue, "overdue", "font-semibold text-danger-600"), cell(row.completed, "completed")], sort: [row.label, row.open, row.overdue, row.completed], search: row.label };
  });
}

// --- Delivery Performance --------------------------------------------------------------------
async function Delivery({ context, drill }: { context: TaskBoardContext; drill: Drill }) {
  const data = await loadDelivery(context);
  const { now, then, history, historyBefore } = data;
  const against = compareText(context);
  const labels = history.trend.points.map((point) => bucketLabel(point.key, history.trend.grain));
  return (
    <div className="space-y-5">
      <p role="note" className="rounded-md border border-line bg-surface-muted px-3 py-2 text-label" data-testid="task-delivery-partial">
        <strong>Partial:</strong> on time and late use the due date each task has <em>now</em>. When a due date was moved, the earlier one isn&apos;t used; see Due-date changes.
      </p>
      <section aria-label="Delivery against due dates" className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="task-delivery-kpis">
        <KpiTile metric="t2_completed_on_time" icon={CheckCircle2} tint="green" label="Completed by the due date" value={count(now.delivery.onTime)} href={drill("completed", { timely: "on_time" })} testid="kpi-on-time" note={`${pct(now.delivery.onTimeRate)} of ${count(now.delivery.timed)} with a due date · ${now.delivery.untimed} had none`} compare={{ now: now.delivery.onTime, before: then.delivery.onTime, against }} />
        <KpiTile metric="t2_completed_late" icon={AlarmClock} tint="red" label="Completed late" value={count(now.delivery.late)} href={drill("completed", { timely: "late" })} testid="kpi-late" compare={{ now: now.delivery.late, before: then.delivery.late, against }} />
        <KpiTile metric="t_days_late" icon={Hourglass} tint="amber" label="Average days late" value={now.delivery.avgDaysLate === null ? "—" : String(now.delivery.avgDaysLate)} testid="kpi-days-late" note="Tasks completed after their due date" />
        <KpiTile metric="t_duration" icon={Timer} tint="blue" label="Time to complete (median)" value={hoursText(now.duration.median)} testid="kpi-median" note={`90th percentile ${now.duration.p90 === null ? "needs 10+ tasks" : hoursText(now.duration.p90)} · average ${hoursText(now.duration.avg)} · ${now.duration.count} completed`} />
        <KpiTile metric="t2_due_changes" icon={CalendarDays} tint="amber" label="Due-date changes" value={count(history.dueChanges)} testid="kpi-due-changes" note={`${count(now.postponed)} moved later`} compare={{ now: history.dueChanges, before: historyBefore.dueChanges, against }} />
        <KpiTile metric="t_reassigned" icon={Users} tint="blue" label="Reassignments" value={count(now.reassigned)} testid="kpi-reassigned" compare={{ now: now.reassigned, before: then.reassigned, against }} />
        <KpiTile metric="t2_blocked_hours" icon={Ban} tint="red" label="Time blocked (average)" value={hoursText(history.blockedAvgHours)} testid="kpi-blocked-time" note={history.blockedIntervals ? `${history.blockedIntervals} blocked spell${history.blockedIntervals === 1 ? "" : "s"} ended · ${hoursText(history.blockedTotalHours)} in all (partial)` : "No blocked spell ended in the period"} />
        <KpiTile metric="t_on_time" icon={Percent} tint="green" label="On-time rate" value={pct(now.delivery.onTimeRate)} testid="kpi-on-time-rate" note="Partial: the due date each task has now" compare={now.delivery.onTimeRate !== null && then.delivery.onTimeRate !== null ? { now: now.delivery.onTimeRate, before: then.delivery.onTimeRate, against } : undefined} />
      </section>
      <div data-testid="task-on-time-trend">
        <LineChart
          title="Completed on time and late"
          help="Tasks with a due date, by the India date of completion. Partial: the due date each task has now."
          labels={labels}
          series={[
            { key: "onTime", label: "By the due date", colorVar: "--color-success-600", marker: "circle" },
            { key: "late", label: "Late", colorVar: "--color-error-600", marker: "diamond", dash: "6 3" },
          ]}
          values={{ onTime: history.trend.points.map((point) => point.onTime), late: history.trend.points.map((point) => point.late) }}
          empty="No tasks with a due date were completed in this period."
        />
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title="Delivery by priority" note="Tasks completed in the period, and the share completed by the due date (partial)." testid="task-delivery-priority">
          <DataGrid
            caption="Delivery by priority"
            columns={[{ label: "Priority" }, { label: "Completed", numeric: true }, { label: "By the due date", numeric: true }]}
            rows={TASK_PRIORITY_KEYS.map((key) => {
              const row = now.byPriority.find((item) => item.label === key);
              const completed = row?.completed ?? 0;
              return { key, cells: [PRIORITY_LABEL[key]!, completed ? <Link key="c" href={drill("completed", { prio: key })} className="link tabular-nums">{count(completed)}</Link> : "0", pct(row?.onTimeRate ?? null)], sort: [TASK_PRIORITY_KEYS.indexOf(key), completed, row?.onTimeRate ?? null], search: key };
            })}
            paged={false}
            searchable={false}
            minWidth="min-w-0"
            dense
          />
        </Card>
        <Card title="Delivery by assignee's department" note="Tasks completed in the period by the assignee's department today, and the share by the due date (partial)." testid="task-delivery-department">
          <DataGrid
            caption="Delivery by department"
            columns={[{ label: "Department" }, { label: "Completed", numeric: true }, { label: "By the due date", numeric: true }]}
            rows={now.byDepartment.map((row) => ({ key: row.label, cells: [row.label, count(row.completed), pct(row.onTimeRate)], sort: [row.label, row.completed, row.onTimeRate], search: row.label }))}
            noun="departments"
            searchable={false}
            minWidth="min-w-0"
            dense
          />
        </Card>
      </div>
    </div>
  );
}

// --- Workload & Capacity -----------------------------------------------------------------------
async function Workload({ context, href, drill }: { context: TaskBoardContext; href: (changes: Query) => string; drill: Drill }) {
  const data = await loadWorkload(context);
  const { board } = data;
  const who = (row: WorkloadRow) => ({ assignee: String(row.id) });
  const link = (value: number, target: string, className = "") => (value > 0 ? <Link href={target} className={`link tabular-nums ${className}`}>{count(value)}</Link> : <span className="tabular-nums">0</span>);
  const columns: RegisterColumn<WorkloadRow>[] = [
    { key: "name", label: "Employee", cardTitle: true, cell: (row) => row.name },
    { key: "department", label: "Department", cell: (row) => row.department ?? "No department" },
    { key: "assigned", label: "Assigned", numeric: true, cell: (row) => <span className="tabular-nums">{count(row.assigned)}</span> },
    { key: "completed", label: "Completed", numeric: true, cell: (row) => link(row.completed, drill("completed", who(row))) },
    { key: "open", label: "Open", numeric: true, cell: (row) => link(row.open, drill("open", who(row))) },
    { key: "overdue", label: "Overdue", numeric: true, cell: (row) => link(row.overdue, drill("overdue", who(row)), "font-semibold text-danger-600") },
    { key: "due_today", label: "Due today", numeric: true, cell: (row) => link(row.dueToday, drill("due_today", who(row))) },
    { key: "blocked", label: "Blocked", numeric: true, cell: (row) => link(row.blocked, drill("blocked", who(row))) },
    { key: "rate", label: "Completion rate", numeric: true, cell: (row) => <span className="tabular-nums">{pct(row.completionRate)}</span> },
  ];
  const sort = context.query.sort && (columns.some((column) => column.key === context.query.sort) ? (context.query.sort as TaskWorkloadSort) : null);
  return (
    <div className="space-y-5">
      <p className="text-caption text-ink-muted">A workload and throughput indicator, not a productivity score: task size, priority and assignment differ. Assigned = open now + completed in the period.</p>
      <Card title={`Employees: ${count(data.matrix.page.total)}`} note="Every assignee with an open task, or a task completed in the period. Sorted by overdue, then open, unless you sort a column. Counts open the tasks behind them." testid="task-workload-matrix">
        <SearchBox path={hrefPath(href)} carry={href} value={context.query.q} placeholder="Employee name or User ID" label="Search employees" />
        <ServerRegister rows={data.matrix.rows} rowKey={(row) => row.id} page={data.matrix.page} columns={columns} sort={sort ?? null} dir={context.query.dir} size={context.query.size} searched={Boolean(context.query.q)} href={href} noun="employees" minWidth="min-w-[880px]" testid="task-workload-register" />
      </Card>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <BarList title="Top overdue assignees" rows={data.topOverdue.map((row) => ({ label: row.name, value: row.overdue, href: drill("overdue", who(row)), note: `${row.open} open` }))} empty="Nothing overdue." />
        <BarList title="Highest open workload" rows={data.topOpen.map((row) => ({ label: row.name, value: row.open, href: drill("open", who(row)), note: `${row.overdue} overdue · ${row.dueToday} due today` }))} empty="No open tasks." />
        <BarList title="Department workload (open now)" rows={board.byDepartment.map((row) => ({ label: row.label, value: row.open, note: `${row.overdue} overdue · ${row.completed} completed in the period` }))} empty="No open tasks." />
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <BarList title="Open tasks by age" rows={context.buckets.map((bucket) => ({ label: bucket.label, value: board.aging[bucket.key] ?? 0 }))} empty="No open tasks." />
        <BarList title="Overdue tasks by time past due" rows={context.buckets.map((bucket) => ({ label: bucket.label, value: board.overdueAging[bucket.key] ?? 0 }))} empty="Nothing overdue." />
        <Card title="Unassigned workload" note="Tasks always have an assignee.">
          <Unavailable title="Unassigned workload" why="Not applicable: a task can't be saved without an assignee (Task Management requires one)." />
        </Card>
      </div>
    </div>
  );
}

// The path part of the address (search forms submit to it).
const hrefPath = (href: (changes: Query) => string) => href({}).split("?")[0]!;

function SearchBox({ path, carry, value, placeholder, label }: { path: string; carry: (changes: Query) => string; value: string; placeholder: string; label: string }) {
  const params = new URLSearchParams(carry({ q: undefined, page: undefined }).split("?")[1] ?? "");
  return (
    <form method="get" action={path} role="search" aria-label={label} className="mb-3 flex w-full max-w-sm items-center gap-2">
      {[...params.entries()].map(([name, item]) => (
        <input key={name} type="hidden" name={name} value={item} />
      ))}
      <label htmlFor="task-q" className="sr-only">
        {label}
      </label>
      <input id="task-q" name="q" type="search" defaultValue={value} maxLength={100} placeholder={placeholder} className="field-input field-compact" data-testid="task-search" />
      <button type="submit" className="btn-secondary btn-compact whitespace-nowrap">
        Search
      </button>
    </form>
  );
}

// --- Task Register ----------------------------------------------------------------------------
const COLUMN_LABEL: Record<TaskRegisterSort, string> = {
  number: "Task",
  title: "Title",
  project: "Project",
  assignee: "Assignee",
  department: "Department",
  priority: "Priority",
  status: "Status",
  created: "Created",
  due: "Due",
  completed: "Completed",
  ageing: "Ageing (days)",
  overdue: "Overdue by (days)",
};

function registerColumn(key: TaskRegisterSort): RegisterColumn<TaskRegisterRow> {
  const cell = (row: TaskRegisterRow): React.ReactNode => {
    switch (key) {
      case "number":
        return (
          <Link href={`/users/tasks/${row.id}`} className="link whitespace-nowrap font-medium">
            {row.taskNo}
          </Link>
        );
      case "title":
        return (
          <Link href={`/users/tasks/${row.id}`} className="link">
            {row.title}
          </Link>
        );
      case "project":
        return row.project ? `${row.project}${row.projectCount > 1 ? ` +${row.projectCount - 1}` : ""}` : "—";
      case "assignee":
        return row.assignee;
      case "department":
        return row.department ?? "No department";
      case "priority":
        return <TaskPriorityPill priority={row.priority} showNormal />;
      case "status":
        return STATUS_LABEL[row.status] ?? row.status;
      case "created":
        return day(row.createdAt);
      case "due":
        return day(row.dueAt);
      case "completed":
        return day(row.completedAt);
      case "ageing":
        return <span className="tabular-nums">{daysOf(row.ageHours)}</span>;
      case "overdue": {
        const days = daysOf(row.overdueHours);
        return days === null ? <span className="text-ink-muted">—</span> : <span className="tabular-nums font-semibold text-danger-600">{days}</span>;
      }
    }
  };
  return { key, label: COLUMN_LABEL[key], numeric: key === "ageing" || key === "overdue", cardTitle: key === "title", className: key === "ageing" || key === "overdue" ? "text-right" : key === "title" ? "min-w-[14rem]" : "", cell };
}

async function RegisterTab({ context, href, path, carry }: { context: TaskBoardContext; href: (changes: Query) => string; path: string; carry: Query }) {
  const { query } = context;
  const data: RegisterPage<TaskRegisterRow> = await loadRegister(context);
  const periodBound = PERIOD_VIEWS.includes(query.view);
  const sort = query.sort && (Object.keys(COLUMN_LABEL) as string[]).includes(query.sort) ? query.sort : null;
  const narrowed = [query.status && STATUS_LABEL[query.status], query.timely && TIMELY_LABEL[query.timely]].filter(Boolean);
  return (
    <Card title={`Task register: ${TASK_VIEW_LABEL[query.view]}`} testid="task-register" note="Server-side pages. Period lists use the task's own date (created, completed, or the reopen); “now” lists ignore the period. Each row opens the task.">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Which tasks" className="flex flex-wrap gap-1.5">
          {TASK_VIEW_KEYS.map((view) => (
            <Link key={view} href={href({ view: view === "created" ? undefined : view, page: undefined, timely: undefined })} aria-current={query.view === view ? "page" : undefined} className={`rounded-full border px-3 py-1 text-label ${query.view === view ? "border-primary-600 bg-primary-50 font-semibold text-primary-700" : "border-line text-ink-muted hover:bg-surface-muted"}`} data-testid="task-register-view">
              {TASK_VIEW_LABEL[view]}
            </Link>
          ))}
        </nav>
        <SearchBox path={path} carry={href} value={query.q} placeholder="Task number, title, assignee" label="Search the register" />
      </div>
      <p className="mb-2 text-caption text-ink-muted">
        {periodBound ? `${formatDate(context.period.from)} – ${formatDate(context.period.to)} (India time).` : "Right now: the period doesn't apply."}
        {narrowed.length ? (
          <>
            {" "}Narrowed to: {narrowed.join(" · ")}.{" "}
            <Link href={href({ tstatus: undefined, timely: undefined, page: undefined })} className="link">
              Show all
            </Link>
          </>
        ) : null}
      </p>
      {data.page.total > 5000 && (
        <p role="note" className="mb-2 text-caption text-ink-muted" data-testid="task-register-cap">
          A download of this list stops at 5,000 rows. For up to 50,000, open{" "}
          {/* v1.109.0 (TD-079 closed): the same register, with these filters, in the Report Centre. */}
          <Link href={reportCentreHref("task_analytics_register", carry)} className="link">
            Report Centre → Task register (Task Analytics)
          </Link>{" "}
          and make it as a background export (IT and Super Admin).
        </p>
      )}
      <ServerRegister rows={data.rows} rowKey={(row) => row.id} page={data.page} columns={(Object.keys(COLUMN_LABEL) as TaskRegisterSort[]).map(registerColumn)} sort={sort} dir={query.dir} size={query.size} searched={Boolean(query.q)} href={href} noun="tasks" testid="task-register-table" />
    </Card>
  );
}
