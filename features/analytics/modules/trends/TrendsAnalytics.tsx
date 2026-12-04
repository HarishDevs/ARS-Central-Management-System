import Link from "next/link";
import { reportCentreLinks } from "@/server/reports/register-reports";
import { canUseReports } from "@/server/settings/features";
import { GitCompareArrows, History, LineChart as LineIcon, TrendingUp } from "lucide-react";
import { formatDate } from "@/lib/format/date";
import { AnalyticsPicker } from "@/features/analytics/AnalyticsPicker";
import { DataGrid, type GridRow } from "@/features/analytics/grid/DataGrid";
import { GroupedBars } from "@/features/analytics/charts/Composition";
import { LineChart } from "@/features/analytics/Charts";
import { ChartFrame } from "@/features/analytics/charts/ChartFrame";
import { AnalyticsShell } from "@/features/analytics/shell/AnalyticsShell";
import { ModuleTabs } from "@/features/analytics/shell/ModuleTabs";
import { FilterToolbar, type FilterField } from "@/features/analytics/shell/FilterToolbar";
import { FilterChips, type FilterChip } from "@/features/analytics/shell/FilterChips";
import { ExportMenu, exportHref as moduleExportHref } from "@/features/analytics/shell/ExportMenu";
import { SavedViewMenu } from "@/features/analytics/shell/SavedViewMenu";
import { EmptyState, NotEnoughHistory, Unavailable } from "@/features/analytics/states/States";
import { firstDataIndex } from "@/features/analytics/modules/executive/ExecutiveAnalytics";
import { BOARDS, monthLabel, type BoardKey } from "@/server/analytics/center";
import { indiaToday, PERIOD_LABEL, type PeriodKey } from "@/server/analytics/periods";
import type { Viewer } from "@/server/analytics/scope";
import { analyticsHref } from "@/server/analytics/core/legacy";
import { moduleHref } from "@/server/analytics/core/query";
import { modulePath, type AnalyticsBase, type ModuleKey } from "@/server/analytics/core/registry";
import { cleanViewQuery, viewTarget } from "@/server/analytics/core/views";
import { TEAM_RULE } from "@/server/analytics/core/team";
import { MODULE_SINCE } from "@/server/analytics/dictionary";
import type { AnalyticsView } from "@/lib/db/repositories/analytics-views.repository";
import { departmentsShown } from "@/server/analytics/modules/executive/spec";
import type { MonthPoint } from "@/server/analytics/modules/executive/data";
import { defaultMeasure, loadComparative, loadForecast, loadHistorical, monthsWithData, trendsContext, type ComparisonRow, type TrendsContext } from "@/server/analytics/modules/trends/data";
import { changeOf, COMPARE_BASES, COMPARE_BASIS_LABEL, DEPARTMENT_MEASURE_LABEL, DEPARTMENT_MEASURES, HISTORY_LENGTHS, monthRange, TRENDS_QUERY_SPEC, TRENDS_TABS, type Change, type DepartmentMeasure, type TrendsTab } from "@/server/analytics/modules/trends/spec";

// v1.106.0 (D-600..D-603; owner's Analytics brief §7 "09 Trends & Forecasts",
// Stage 1 audit §8 "v1.106.0"): Trends & Forecasts on the shared Analytics
// foundation, in three pages (Historical Performance, Comparative Analysis,
// Forecasting) under one Apply-based filter bar. Replaces the Analytics
// Center's Trends board (TD-071 retired for this module). Every number is the
// module's own figure (server/analytics/modules/trends/data.ts) and opens the
// module's register for that month or period. Months before a module's first
// record are "Not enough historical data available", never 0; the forecast is
// the documented straight line, never machine learning. Only the active page loads.
type Query = Record<string, string | undefined>;

const TAB_ICON: Record<TrendsTab, typeof History> = { historical: History, comparative: GitCompareArrows, forecast: TrendingUp };
const count = (value: number) => value.toLocaleString("en-IN");
const pct = (value: number | null) => (value === null ? "—" : `${value.toLocaleString("en-IN", { maximumFractionDigits: 1 })}%`);
const MODULE_COLOR: Record<string, string> = { approvals: "--color-chart-1", tasks: "--color-chart-3", information: "--color-chart-4", meetings: "--color-chart-6", tickets: "--color-chart-5" };
const MODULE_MARKER: Record<string, "circle" | "square" | "diamond"> = { approvals: "circle", tasks: "square", information: "diamond", meetings: "circle", tickets: "square" };
const MODULE_DASH: Record<string, string | undefined> = { approvals: undefined, tasks: "6 3", information: "2 3", meetings: "8 3 2 3", tickets: "4 4" };
const MODULE_NAME: Record<string, string> = { approvals: "Requests", tasks: "Tasks", information: "Information", meetings: "Meetings", tickets: "Tickets" };
const CREATED_VIEW: Record<string, string> = { approvals: "raised", tasks: "created", information: "published", meetings: "scheduled", tickets: "raised" };
const DONE_VIEW: Record<string, string> = { approvals: "decided", tasks: "completed", meetings: "held", tickets: "completed" };
const CREATED_WORD: Record<string, string> = { approvals: "raised", tasks: "created", information: "published", meetings: "scheduled", tickets: "raised" };
const DONE_WORD: Record<string, string> = { approvals: "completed (decided)", tasks: "completed", meetings: "held", tickets: "completed by IT" };

interface Links {
  self: (changes: Query) => string;
  tab: (tab: TrendsTab, changes?: Query) => string;
  // A module register for a view and an India date range (the same scope).
  register: (module: ModuleKey, view: string, from: string, to: string, extra?: Query) => string;
}

// The change, as a number and a percentage of the earlier figure (one rule, D-601).
export function ChangeText({ change, unit = "count" }: { change: Change | null; unit?: "count" | "percent" }) {
  if (!change) return <span className="text-ink-muted">—</span>;
  const sign = change.diff > 0 ? "+" : change.diff < 0 ? "−" : "";
  const abs = Math.abs(change.diff).toLocaleString("en-IN", { maximumFractionDigits: 1 });
  if (unit === "percent") return <span className="tabular-nums">{change.diff === 0 ? "no change" : `${sign}${abs} pts`}</span>;
  return (
    <span className="tabular-nums">
      {change.diff === 0 ? "no change" : `${sign}${abs}`}
      {change.percent === null ? (change.diff === 0 ? "" : " (from 0)") : ` (${change.percent > 0 ? "+" : ""}${change.percent.toLocaleString("en-IN", { maximumFractionDigits: 1 })}%)`}
    </span>
  );
}

export async function TrendsAnalytics({ base, boards, soon, query, viewer, canExport, views }: { base: AnalyticsBase; boards: readonly BoardKey[]; soon: readonly BoardKey[]; query: Query; viewer: Viewer; canExport: boolean; views: AnalyticsView[] }) {
  const context = await trendsContext(viewer, { ...query, scope: query.scope ?? (base === "/admin/insights/analytics" ? "ORGANISATION" : undefined) });
  const { scope, scopes, period, previous, query: tq, global } = context;
  const tab = tq.tab;
  const path = modulePath(base, "trends");
  const measure = tq.measure ?? defaultMeasure(context.access);
  const showDepartments = departmentsShown(scope.kind);
  const listPart: Query = {
    months: tab === "historical" && tq.months !== "12" ? tq.months : undefined,
    basis: tab === "comparative" && tq.basis !== "period" ? tq.basis : undefined,
    dmeasure: tab !== "comparative" && tq.measure ? tq.measure : undefined,
  };
  const carry: Query = { ...global, tab: tab === "historical" ? undefined : tab, ...listPart };
  const links: Links = {
    self: (changes) => moduleHref(path, carry, changes),
    tab: (key, changes = {}) => moduleHref(path, { ...global, tab: key === "historical" ? undefined : key }, changes),
    register: (module, view, from, to, extra = {}) => moduleHref(modulePath(base, module), { scope: scope.kind, period: "custom", from, to }, { tab: "register", view, ...extra }),
  };
  const chips: FilterChip[] = [
    ...(listPart.months ? [{ key: "months", label: `${tq.months} months`, removeHref: links.self({ months: undefined }) }] : []),
    ...(listPart.basis ? [{ key: "basis", label: `Compare: ${COMPARE_BASIS_LABEL[tq.basis]}`, removeHref: links.self({ basis: undefined }) }] : []),
    ...(listPart.dmeasure && tq.measure ? [{ key: "dmeasure", label: `Departments: ${DEPARTMENT_MEASURE_LABEL[tq.measure]}`, removeHref: links.self({ dmeasure: undefined }) }] : []),
  ];
  const activeCount = chips.length + (period.key !== "30d" ? 1 : 0);
  const resetHref = moduleHref(path, { tab: tab === "historical" ? undefined : tab });
  const measures = DEPARTMENT_MEASURES.filter((key) => (key.startsWith("tasks") ? context.access.task : context.access.approval));
  const fields: FilterField[] = [
    ...(tab === "historical" ? [{ id: "trf-months", name: "months", label: "History", icon: "period" as const, value: tq.months, options: HISTORY_LENGTHS.map((key) => ({ value: key, label: `${key} months` })) }] : []),
    ...(tab === "comparative" ? [{ id: "trf-basis", name: "basis", label: "Compare", icon: "group" as const, value: tq.basis, options: COMPARE_BASES.map((key) => ({ value: key, label: COMPARE_BASIS_LABEL[key] })) }] : []),
    ...(tab !== "comparative" && showDepartments && measures.length ? [{ id: "trf-measure", name: "dmeasure", label: "Department figure", icon: "department" as const, value: measure ?? "", options: measures.map((key) => ({ value: key, label: DEPARTMENT_MEASURE_LABEL[key] })) }] : []),
  ];
  const periods = (Object.keys(PERIOD_LABEL) as PeriodKey[]).map((key) => ({ value: key, label: PERIOD_LABEL[key] }));
  const exportHref = (kind: string, format: "csv" | "xlsx") => moduleExportHref("trends", carry, kind, format);
  // v1.109.0 (TD-108): IT also get the same list in the Report Centre (background, up to 50,000 rows).
  const reportHref = canExport ? reportCentreLinks("trends", carry, await canUseReports(viewer)) : undefined;
  const exportKinds: Record<TrendsTab, { kind: string; label: string }[]> = {
    historical: [{ kind: "monthly", label: `Monthly history (${tq.months} months)` }],
    comparative: [{ kind: "comparative", label: "Comparison" }],
    forecast: [{ kind: "forecast", label: "Forecasts" }],
  };
  const viewQuery = cleanViewQuery({ ...carry }, TRENDS_QUERY_SPEC);

  return (
    <AnalyticsShell
      base={base}
      module="trends"
      title="Trends & Forecasts"
      description="How activity has moved month by month (12, 24 or 36 months, where the data exists), periods compared side by side, and a straight-line estimate for the month in progress."
      meta={`${scope.label} · ${period.key === "custom" ? period.label : `${period.label}: ${formatDate(period.from)} – ${formatDate(period.to)}`} · compared with ${formatDate(previous.from)} – ${formatDate(previous.to)} · India time (UTC+5:30)`}
      refreshedAt={context.now}
      refreshHref={links.self({})}
      refreshNote="Figures are worked out when the page opens, by each module's own loader: a figure here is always the module's figure for the same view and dates. Months before a module's first record have no value, never zero. Records in the Super Admin bin are never counted."
      actions={
        <>
          <AnalyticsPicker boards={BOARDS.filter((item) => boards.includes(item.key) || soon.includes(item.key)).map((item) => ({ value: item.key, label: item.label, href: analyticsHref(base, { board: item.key, scope: scope.kind, period: query.period, from: query.from, to: query.to, compare: query.compare }), disabled: !boards.includes(item.key) }))} board="trends" scope={scope.kind} compact />
          <Link href={`${base}/metrics#tr_change`} className="link text-label">
            How these are worked out
          </Link>
          <SavedViewMenu target={viewTarget("trends")} views={views} hrefOf={(saved) => moduleHref(path, saved)} query={viewQuery} />
          {canExport && <ExportMenu items={exportKinds[tab]} href={exportHref} reportHref={reportHref} testid="trends-export-menu" />}
        </>
      }
      filters={
        <>
          <FilterToolbar
            id="trends-filters"
            label="Filter trends and forecasts"
            action={path}
            keep={{ tab: tab === "historical" ? undefined : tab, compare: global.compare }}
            scopes={scopes.map((item) => ({ value: item.kind, label: item.label }))}
            scope={scope.kind}
            periods={periods}
            period={period.key}
            from={period.from}
            to={period.to}
            fields={fields}
            activeCount={activeCount}
            resetHref={resetHref}
            testid="trends-filter-bar"
            prefix="trf"
          />
          <FilterChips chips={chips} resetHref={resetHref} />
        </>
      }
      tabs={<ModuleTabs label="Trends sections" testid="trends-tabs" tabTestId={(key) => `trends-tab-${key}`} active={tab} tabs={TRENDS_TABS.map((item) => ({ key: item.key, label: item.label, href: links.tab(item.key), icon: TAB_ICON[item.key] }))} />}
    >
      <div data-testid="trends-analytics" data-tab={tab}>
        <p className="mb-4 text-caption text-ink-muted">
          {scope.kind === "TEAM" ? `${TEAM_RULE} ` : ""}Each module keeps its own figures: requests, tasks, information, meetings and tickets are never added into one total. Every count opens the module&apos;s register for the same scope and dates.
        </p>
        {tab === "historical" && <Historical context={context} links={links} />}
        {tab === "comparative" && <Comparative context={context} links={links} />}
        {tab === "forecast" && <ForecastPage context={context} links={links} />}
      </div>
    </AnalyticsShell>
  );
}

const Card = ChartFrame;
const sum = (points: readonly MonthPoint[]) => points.reduce((total, point) => total + (point.value ?? 0), 0);
const cellLink = (value: number | null, href: string | null, testid?: string) => (value === null ? <span className="text-ink-muted" title="Not enough historical data available">—</span> : value > 0 && href ? <Link href={href} className="link tabular-nums" data-testid={testid}>{count(value)}</Link> : <span className="tabular-nums">{count(value)}</span>);
const clampTo = (to: string, today: string) => (to > today ? today : to);

// --- Historical Performance --------------------------------------------------------------
async function Historical({ context, links }: { context: TrendsContext; links: Links }) {
  const today = indiaToday(context.now);
  const data = await loadHistorical(context, today);
  const { months, series } = data;
  if (!series.length) return <EmptyState>No module with monthly figures is switched on for you.</EmptyState>;
  const start = firstDataIndex(series.map((item) => item.created));
  const shown = months.slice(start);
  const withData = Math.max(0, ...series.map((item) => monthsWithData(item.created)));
  const labels = shown.map(monthLabel);
  const backlogParts = [data.backlog.requests && { key: "requests", label: "Open requests", points: data.backlog.requests, color: "--color-chart-1", marker: "circle" as const }, data.backlog.tasks && { key: "tasks", label: "Open tasks", points: data.backlog.tasks, color: "--color-chart-3", marker: "square" as const, dash: "6 3" }].filter(Boolean) as { key: string; label: string; points: MonthPoint[]; color: string; marker: "circle" | "square"; dash?: string }[];
  const monthRows: GridRow[] = months
    .map((month, index) => ({ month, index }))
    .slice(start)
    .reverse()
    .map(({ month, index }) => {
      const range = monthRange(month);
      const to = clampTo(range.to, today);
      return {
        key: month,
        cells: [
          monthLabel(month),
          ...series.flatMap((item) => [
            cellLink(item.created[index]?.value ?? null, links.register(item.key as ModuleKey, CREATED_VIEW[item.key]!, range.from, to), `month-${month}-${item.key}-created`),
            ...(item.completed ? [cellLink(item.completed[index]?.value ?? null, links.register(item.key as ModuleKey, DONE_VIEW[item.key]!, range.from, to))] : []),
          ]),
        ],
        sort: [month, ...series.flatMap((item) => [item.created[index]?.value ?? null, ...(item.completed ? [item.completed[index]?.value ?? null] : [])])],
        search: monthLabel(month),
      };
    });
  return (
    <div className="space-y-5" data-testid="trends-historical">
      <Card title="History available" note={`The ${data.requested} months ending ${monthLabel(months[months.length - 1] ?? "")} (${formatDate(data.window.from)} – ${formatDate(data.window.to)}), each module from its own monthly figures. Only months with the module's data are shown with a value.`} testid="trends-availability">
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-5">
          {series.map((item) => {
            const have = monthsWithData(item.created);
            return (
              <li key={item.key} className="rounded-md border border-line px-3 py-2 text-label" data-testid={`history-${item.key}`}>
                <p className="font-medium">{item.label}</p>
                <p className="tabular-nums">
                  {have} of {data.requested} months
                </p>
                <p className="text-caption text-ink-muted">since {formatDate(MODULE_SINCE[item.key])}</p>
              </li>
            );
          })}
        </ul>
        {withData < data.requested && (
          <div className="mt-3">
            <NotEnoughHistory since={series.map((item) => `${formatDate(MODULE_SINCE[item.key])} (${item.label})`).join(", ")} what={`Only ${withData} of the ${data.requested} months have data. Earlier months`} />
          </div>
        )}
      </Card>

      <Card title="Monthly activity" note="Records created each month, by module: requests raised, tasks created, information published, meetings scheduled, tickets raised. A module that started later has no line before its first record." testid="trends-monthly">
        <LineChart title="Monthly activity by module" labels={labels} series={series.map((item) => ({ key: item.key, label: item.label, colorVar: MODULE_COLOR[item.key]!, marker: MODULE_MARKER[item.key]!, dash: MODULE_DASH[item.key] }))} values={Object.fromEntries(series.map((item) => [item.key, item.created.slice(start).map((point) => point.value)]))} empty="No activity in these months." />
      </Card>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {series
          .filter((item) => item.completed)
          .map((item) => (
            <Card key={item.key} title={`${item.label}: ${CREATED_WORD[item.key]} and ${DONE_WORD[item.key]}`} note={`${MODULE_NAME[item.key]} each month, from the module's own trend.`} testid={`trends-created-completed-${item.key}`}>
              <LineChart
                title={`${item.label}: created against completed`}
                labels={labels}
                series={[
                  { key: "created", label: `${CREATED_WORD[item.key]![0]!.toUpperCase()}${CREATED_WORD[item.key]!.slice(1)}`, colorVar: "--color-primary-600", marker: "circle" },
                  { key: "completed", label: `${DONE_WORD[item.key]![0]!.toUpperCase()}${DONE_WORD[item.key]!.slice(1)}`, colorVar: "--color-success-600", marker: "square", dash: "6 3" },
                ]}
                values={{ created: item.created.slice(start).map((point) => point.value), completed: item.completed!.slice(start).map((point) => point.value) }}
                empty="Nothing in these months."
              />
            </Card>
          ))}
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title="Backlog trend" note="Open at the end of each month (this month: now). Requests: raised and not yet closed. Tasks: created and not completed or cancelled by then; Partial, a task reopened later counts as closed from its last completion (TD-092)." testid="trends-backlog">
          {backlogParts.length ? (
            <LineChart title="Backlog at month end" labels={labels} series={backlogParts.map((part) => ({ key: part.key, label: part.label, colorVar: part.color, marker: part.marker, dash: part.dash }))} values={Object.fromEntries(backlogParts.map((part) => [part.key, part.points.slice(start).map((point) => point.value)]))} empty="Nothing open in these months." />
          ) : (
            <Unavailable title="Backlog trend" why="Requests and tasks aren't switched on for you." />
          )}
        </Card>
        <Card title="Module performance" note="Over the months shown: created, completed and completed for every 100 created (above 100 the backlog shrank). Information has no completion." testid="trends-module-performance">
          <DataGrid
            caption="Module performance"
            columns={[{ label: "Module" }, { label: "Created", numeric: true }, { label: "Completed", numeric: true }, { label: "Per 100 created", numeric: true }, { label: "Months with data", numeric: true }]}
            rows={series.map((item) => {
              const created = sum(item.created);
              const done = item.completed ? sum(item.completed) : null;
              const per100 = done === null || created === 0 ? null : Math.round((done / created) * 1000) / 10;
              return { key: item.key, cells: [item.label, count(created), done === null ? "—" : count(done), per100 === null ? "—" : per100.toLocaleString("en-IN"), `${monthsWithData(item.created)} of ${data.requested}`], sort: [item.label, created, done, per100, monthsWithData(item.created)], search: item.label };
            })}
            noun="modules"
            searchable={false}
            paged={false}
            minWidth="auto"
          />
        </Card>
      </div>

      <Card title="Month by month" note="Each count opens the module's register for that month (the same scope). — : before the module's first record (not enough historical data)." testid="trends-month-table">
        <DataGrid
          caption="Month by month"
          columns={[{ label: "Month" }, ...series.flatMap((item) => [{ label: `${item.label} ${CREATED_WORD[item.key]}`, numeric: true }, ...(item.completed ? [{ label: `${item.label} ${DONE_WORD[item.key]}`, numeric: true }] : [])])]}
          rows={monthRows}
          noun="months"
          defaultSize={12}
          minWidth="min-w-[1040px]"
        />
      </Card>

      <DepartmentTrendCard context={context} links={links} data={data.departments} measure={data.departments?.measure ?? null} today={today} />
    </div>
  );
}

function DepartmentTrendCard({ context, links, data, measure, today }: { context: TrendsContext; links: Links; data: Awaited<ReturnType<typeof loadHistorical>>["departments"]; measure: DepartmentMeasure | null; today: string }) {
  if (!departmentsShown(context.scope.kind)) {
    return (
      <Card title="Department trends" testid="trends-departments">
        <Unavailable title="Department trends" why="Departments are compared in My department(s) and Whole organisation. Choose one of them in Scope (if you have it)." />
      </Card>
    );
  }
  if (!data || !measure) return null;
  const tasks = measure.startsWith("tasks");
  const view = measure === "tasks_created" ? "created" : measure === "tasks_completed" ? "completed" : measure === "requests_raised" ? "raised" : "decided";
  const single = context.scope.kind === "DEPARTMENT" && (context.scope.departmentIds?.length ?? 0) === 1;
  const href = (id: number, month: string) => {
    const range = monthRange(month);
    const to = clampTo(range.to, today);
    if (tasks) return links.register("tasks", view, range.from, to, { dept: String(id) });
    if (id > 0 && context.scope.kind === "ORGANISATION") return links.register("approvals", view, range.from, to, { department: String(id) });
    return single && id > 0 ? links.register("approvals", view, range.from, to) : null;
  };
  return (
    <Card title={`Department trends: ${DEPARTMENT_MEASURE_LABEL[measure]}`} note="One count per department and month (the module register's own count for that department and month; department = the person's department today). Change the figure with Department figure in the filters. — : before the module's first record." testid="trends-departments">
      {data.rows.length ? (
        <DataGrid
          caption="Department trends"
          columns={[{ label: "Department" }, ...data.months.map((month) => ({ label: monthLabel(month), numeric: true }))]}
          rows={data.rows.map((row) => ({ key: String(row.id), cells: [row.name, ...row.values.map((value, index) => cellLink(value, href(row.id, data.months[index]!), `dept-${row.id}-${data.months[index]}`))], sort: [row.name, ...row.values], search: row.name }))}
          noun="departments"
          defaultSize={25}
          minWidth="min-w-[1040px]"
        />
      ) : (
        <EmptyState>No department has figures in these months.</EmptyState>
      )}
    </Card>
  );
}

// --- Comparative Analysis ----------------------------------------------------------------
function stateNote(row: ComparisonRow): string | null {
  if (row.state === "none") return "Not enough historical data available for the comparison period";
  if (row.state === "partial") return `The comparison period starts before ${formatDate(MODULE_SINCE[row.module])}, the module's first record`;
  return null;
}

async function Comparative({ context, links }: { context: TrendsContext; links: Links }) {
  const today = indiaToday(context.now);
  const data = await loadComparative(context, today);
  const { current, previous } = data;
  const counts = data.rows.filter((row) => row.unit === "count");
  const label = `${formatDate(current.from)} – ${formatDate(current.to)} against ${formatDate(previous.from)} – ${formatDate(previous.to)}`;
  const reg = (row: ComparisonRow, from: string, to: string) => (row.register ? links.register(row.module, row.register.view, from, to, row.register.extra) : null);
  return (
    <div className="space-y-5" data-testid="trends-comparative">
      <p className="text-label" data-testid="trends-compare-periods">
        <strong>{COMPARE_BASIS_LABEL[context.query.basis]}:</strong> {label}.
      </p>
      <Card title="Module comparison" note="Each figure is the module's own for each period. Change: the difference and its percentage of the earlier figure (none from 0); rates change in percentage points. Each count opens the module register for that period." testid="trends-compare-table">
        {data.rows.length ? (
          <DataGrid
            caption="Module comparison"
            columns={[{ label: "Measure" }, { label: "This period", numeric: true }, { label: "Comparison", numeric: true }, { label: "Change", numeric: true }, { label: "Note" }]}
            rows={data.rows.map((row) => ({
              key: row.key,
              cells: [
                row.label,
                row.unit === "percent" ? pct(row.now) : cellLink(row.now, reg(row, current.from, current.to), `compare-${row.key}-now`),
                row.unit === "percent" ? pct(row.before) : cellLink(row.before, reg(row, previous.from, previous.to), `compare-${row.key}-before`),
                <ChangeText key="c" change={row.change} unit={row.unit} />,
                <span key="n" className="block min-w-[12rem] whitespace-normal text-caption text-ink-muted">{stateNote(row) ?? "—"}</span>,
              ],
              sort: [row.label, row.now, row.before, row.change?.diff ?? null, null],
              search: row.label,
            }))}
            noun="measures"
            paged={false}
            minWidth="min-w-[880px]"
          />
        ) : (
          <EmptyState>No module with figures is switched on for you.</EmptyState>
        )}
      </Card>
      {counts.length > 0 && (
        <Card title="Period against period" note="The counts above, side by side." testid="trends-compare-chart">
          <GroupedBars title="This period against the comparison" labels={counts.map((row) => row.label)} series={[{ key: "now", label: "This period", colorVar: "--color-chart-1" }, { key: "before", label: "Comparison", colorVar: "--color-chart-7" }]} values={{ now: counts.map((row) => row.now ?? 0), before: counts.map((row) => row.before ?? 0) }} empty="Nothing in either period." head="Measure" />
        </Card>
      )}
      {data.departments ? (
        <Card title="Department comparison" note="Requests raised (raiser's department) and tasks created (assignee's department) in each period, with the change and each period's completion rate." testid="trends-compare-departments">
          {data.departments.length ? (
            <DataGrid
              caption="Department comparison"
              columns={[
                { label: "Department" },
                ...(context.access.approval ? [{ label: "Requests: this period", numeric: true }, { label: "Comparison", numeric: true }, { label: "Change", numeric: true }, { label: "Completion (this / comparison)", numeric: true }] : []),
                ...(context.access.task ? [{ label: "Tasks: this period", numeric: true }, { label: "Comparison", numeric: true }, { label: "Change", numeric: true }, { label: "Completion (this / comparison)", numeric: true }] : []),
              ]}
              rows={data.departments.map((row) => ({
                key: String(row.id),
                cells: [
                  row.name,
                  ...(context.access.approval ? [row.requests ? count(row.requests[0]) : "—", row.requests ? count(row.requests[1]) : "—", <ChangeText key="r" change={row.requests ? changeOf(row.requests[0], row.requests[1]) : null} />, row.requestsRate ? `${pct(row.requestsRate[0])} / ${pct(row.requestsRate[1])}` : "—"] : []),
                  ...(context.access.task ? [row.tasks ? count(row.tasks[0]) : "—", row.tasks ? count(row.tasks[1]) : "—", <ChangeText key="t" change={row.tasks ? changeOf(row.tasks[0], row.tasks[1]) : null} />, row.tasksRate ? `${pct(row.tasksRate[0])} / ${pct(row.tasksRate[1])}` : "—"] : []),
                ],
                sort: [row.name, ...(context.access.approval ? [row.requests?.[0] ?? null, row.requests?.[1] ?? null, row.requests ? row.requests[0] - row.requests[1] : null, row.requestsRate?.[0] ?? null] : []), ...(context.access.task ? [row.tasks?.[0] ?? null, row.tasks?.[1] ?? null, row.tasks ? row.tasks[0] - row.tasks[1] : null, row.tasksRate?.[0] ?? null] : [])],
                search: row.name,
              }))}
              noun="departments"
              defaultSize={25}
              minWidth="min-w-[1040px]"
            />
          ) : (
            <EmptyState>No department has figures in either period.</EmptyState>
          )}
        </Card>
      ) : (
        <Card title="Department comparison" testid="trends-compare-departments">
          <Unavailable title="Department comparison" why="Departments are compared in My department(s) and Whole organisation. Choose one of them in Scope (if you have it)." />
        </Card>
      )}
    </div>
  );
}

// --- Forecasting -----------------------------------------------------------------------
async function ForecastPage({ context, links }: { context: TrendsContext; links: Links }) {
  const today = indiaToday(context.now);
  const data = await loadForecast(context, today);
  const month = monthRange(data.forecastMonth);
  const tested = data.rows.filter((row) => row.backTest.length > 0);
  return (
    <div className="space-y-5" data-testid="trends-forecast">
      <Card title="How the estimates are made" note="The method is fixed and documented; it is a simple statistical baseline, not machine learning." testid="trends-forecast-method">
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-label md:grid-cols-2">
          <div>
            <dt className="text-caption text-ink-muted">Forecast period</dt>
            <dd data-testid="forecast-period">
              {monthLabel(data.forecastMonth)} (the month in progress, {formatDate(month.from)} – {formatDate(month.to)})
            </dd>
          </div>
          <div>
            <dt className="text-caption text-ink-muted">History used</dt>
            <dd>The 12 complete months before it ({monthLabel(data.history.months[data.history.months.length - 12] ?? data.history.from)} – {monthLabel(data.history.to)}); the 36 months up to it are kept for the actual-against-forecast check.</dd>
          </div>
          <div>
            <dt className="text-caption text-ink-muted">Method</dt>
            <dd>A straight line fitted to the 12 monthly figures (least squares), read one month on. The likely range is the line plus or minus its average miss over those months. A simple statistical baseline, not machine learning.</dd>
          </div>
          <div>
            <dt className="text-caption text-ink-muted">Confidence</dt>
            <dd>High when half the range is within 15% of the estimate, Medium within 35%, Low when wider.</dd>
          </div>
          <div className="md:col-span-2">
            <dt className="text-caption text-ink-muted">Assumptions</dt>
            <dd>
              <ul className="list-disc pl-5">
                <li>The recent direction carries on for one more month: no seasons, holidays, year-end or one-off events are allowed for.</li>
                <li>Every one of the 12 months has the module&apos;s data, with activity in at least 10 of them; otherwise no estimate is made.</li>
                <li>Today&apos;s scope and modules apply to every month (department = the person&apos;s department today).</li>
              </ul>
            </dd>
          </div>
        </dl>
      </Card>

      <Card title={`Estimates for ${monthLabel(data.forecastMonth)}`} note="Each estimate is for the whole month in progress; So far this month opens the records counted so far." testid="trends-forecast-table">
        <DataGrid
          caption="Estimates"
          columns={[{ label: "Measure" }, { label: "Estimate", numeric: true }, { label: "Likely range", numeric: true }, { label: "Confidence" }, { label: "History", numeric: true }, { label: "So far this month", numeric: true }, { label: "Average miss (back-test)", numeric: true }]}
          rows={data.rows.map((row) => ({
            key: row.key,
            cells: [
              row.label,
              row.forecast ? <strong key="e" className="tabular-nums" data-testid={`forecast-${row.key}`}>{count(row.forecast.value)}</strong> : <span key="e" className="text-ink-muted" data-testid={`forecast-${row.key}`}>Not enough historical data available</span>,
              row.forecast ? `${count(row.forecast.low)} – ${count(row.forecast.high)}` : "—",
              row.forecast ? row.forecast.confidence : "—",
              `${row.monthsAvailable} complete month${row.monthsAvailable === 1 ? "" : "s"} (needs 12)`,
              row.register ? cellLink(row.toDate, links.register(row.module, row.register.view, month.from, clampTo(month.to, today))) : row.toDate === null ? "—" : count(row.toDate),
              row.averageMiss === null ? "—" : pct(row.averageMiss),
            ],
            sort: [row.label, row.forecast?.value ?? null, row.forecast?.low ?? null, row.forecast?.confidence ?? null, row.monthsAvailable, row.toDate, row.averageMiss],
            search: row.label,
          }))}
          noun="measures"
          paged={false}
          minWidth="min-w-[1040px]"
        />
        {data.rows.every((row) => !row.forecast) && (
          <div className="mt-3">
            <NotEnoughHistory since={data.rows.map((row) => `${formatDate(row.since)} (${row.label})`).filter((value, index, all) => all.indexOf(value) === index).slice(0, 3).join(", ")} what="Estimates need 12 complete months of data. The data starts" />
          </div>
        )}
      </Card>

      <Card title="Actual against forecast" note="For each past month with 12 complete months before it: the estimate those months gave (worked out again, nothing is stored) against what happened." testid="trends-backtest">
        {tested.length ? (
          <DataGrid
            caption="Actual against forecast"
            columns={[{ label: "Measure" }, { label: "Month" }, { label: "Estimate", numeric: true }, { label: "Likely range", numeric: true }, { label: "Actual", numeric: true }, { label: "Miss", numeric: true }, { label: "Within range" }]}
            rows={tested.flatMap((row) => row.backTest.map((test) => ({ key: `${row.key}-${test.month}`, cells: [row.label, monthLabel(test.month), count(test.forecast), `${count(test.low)} – ${count(test.high)}`, count(test.actual), `${test.miss > 0 ? "+" : ""}${count(test.miss)}`, test.withinRange ? "Yes" : "No"], sort: [row.label, test.month, test.forecast, test.low, test.actual, test.miss, test.withinRange ? 1 : 0], search: row.label })))}
            noun="months"
            minWidth="min-w-[880px]"
          />
        ) : (
          <NotEnoughHistory since={formatDate(MODULE_SINCE.approvals)} what="A month can be checked once it has 12 complete months of data before it. The data starts" />
        )}
      </Card>

      {data.departments ? (
        <Card title={`Department workload projection: ${DEPARTMENT_MEASURE_LABEL[data.departments.measure]}`} note="The same straight line per department, over the department's last 12 complete months." testid="trends-forecast-departments">
          {data.departments.rows.length ? (
            <DataGrid
              caption="Department workload projection"
              columns={[{ label: "Department" }, { label: "Estimate", numeric: true }, { label: "Likely range", numeric: true }, { label: "Confidence" }, { label: "History", numeric: true }]}
              rows={data.departments.rows.map((row) => ({ key: String(row.id), cells: [row.name, row.forecast ? count(row.forecast.value) : "Not enough historical data available", row.forecast ? `${count(row.forecast.low)} – ${count(row.forecast.high)}` : "—", row.forecast?.confidence ?? "—", `${row.monthsAvailable} of 12`], sort: [row.name, row.forecast?.value ?? null, row.forecast?.low ?? null, row.forecast?.confidence ?? null, row.monthsAvailable], search: row.name }))}
              noun="departments"
              defaultSize={25}
              minWidth="min-w-[720px]"
            />
          ) : (
            <EmptyState>No department has figures in the last 12 complete months.</EmptyState>
          )}
        </Card>
      ) : (
        <Card title="Department workload projection" testid="trends-forecast-departments">
          <Unavailable title="Department workload projection" why="Departments are compared in My department(s) and Whole organisation. Choose one of them in Scope (if you have it)." />
        </Card>
      )}
      <p className="flex items-center gap-1 text-caption text-ink-muted">
        <LineIcon aria-hidden="true" className="h-4 w-4" /> Estimates are a guide for planning, not a promise or a target.
      </p>
    </div>
  );
}
