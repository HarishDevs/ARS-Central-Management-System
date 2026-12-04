import { formatDate } from "@/lib/format/date";
import { reportCentreLinks } from "@/server/reports/register-reports";
import { canUseReports } from "@/server/settings/features";
import Link from "next/link";
import {
  AlarmClock,
  BellRing,
  Building2,
  CalendarCheck,
  CheckCircle2,
  ClipboardList,
  FilePlus2,
  Hourglass,
  LayoutDashboard,
  LineChart as LineIcon,
  ListChecks,
  Megaphone,
  Percent,
  PlusCircle,
  Siren,
  Ticket,
} from "lucide-react";
import { AnalyticsPicker } from "@/features/analytics/AnalyticsPicker";
import { ComingSoonCard } from "@/features/ui/ComingSoon";
import { DataGrid, type GridRow } from "@/features/analytics/grid/DataGrid";
import { ServerRegister, type RegisterColumn } from "@/features/analytics/grid/ServerRegister";
import { GroupedBars } from "@/features/analytics/charts/Composition";
import { BarList, LineChart } from "@/features/analytics/Charts";
import { ChartFrame } from "@/features/analytics/charts/ChartFrame";
import { KpiTile } from "@/features/analytics/kpi/KpiTile";
import { AnalyticsShell } from "@/features/analytics/shell/AnalyticsShell";
import { ModuleTabs } from "@/features/analytics/shell/ModuleTabs";
import { FilterToolbar, type FilterField } from "@/features/analytics/shell/FilterToolbar";
import { FilterChips, type FilterChip } from "@/features/analytics/shell/FilterChips";
import { ExportMenu, exportHref as moduleExportHref } from "@/features/analytics/shell/ExportMenu";
import { SavedViewMenu } from "@/features/analytics/shell/SavedViewMenu";
import { EmptyState, NotEnoughHistory, Unavailable } from "@/features/analytics/states/States";
import { ExecutiveLayoutEditor } from "@/features/analytics/modules/executive/ExecutiveLayoutEditor";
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
import { executiveContext, loadAttention, loadDepartmentPeople, loadDepartmentRows, loadExecutiveOverview, loadExecutiveTrends, type DepartmentRow, type ExecutiveContext, type ExecutiveTrends, type ModuleSeries, type MonthPoint } from "@/server/analytics/modules/executive/data";
import type { AttentionRow } from "@/server/analytics/modules/executive/rules";
import {
  ATTENTION_MODULE_KEYS,
  ATTENTION_MODULE_LABEL,
  DELAY_BAND_LABEL,
  DELAY_BANDS,
  DEPARTMENT_RANK_LABEL,
  DEPARTMENT_RANKS,
  departmentsShown,
  EXECUTIVE_QUERY_SPEC,
  EXECUTIVE_TABS,
  EXECUTIVE_WIDGETS,
  growth,
  share,
  type AttentionSort,
  type DepartmentRank,
  type ExecutiveTab,
  type ExecutiveWidget,
} from "@/server/analytics/modules/executive/spec";

// v1.104.0 (D-569..D-575; owner's Analytics brief §7 "01 Executive
// Intelligence", Stage 1 audit §8 "v1.104.0"): Executive Intelligence on the
// shared Analytics foundation, in four pages (Executive Overview, Department
// Comparison, Management Attention, Executive Trends) under one Apply-based
// filter bar. Replaces the Analytics Center's Overview board (TD-071 retired for
// this module). Every number is the module's own figure for the same scope and
// period (server/analytics/modules/executive/data.ts) and opens that module's
// register with the same filters; attention rows open the record itself.
// Modules are never added together (Stage 1 audit Q4). Only the active page loads.
type Query = Record<string, string | undefined>;

const TAB_ICON: Record<ExecutiveTab, typeof LayoutDashboard> = { overview: LayoutDashboard, departments: Building2, attention: Siren, trends: LineIcon };
const count = (value: number) => value.toLocaleString("en-IN");
const pct = (value: number | null) => (value === null ? "—" : `${value.toLocaleString("en-IN", { maximumFractionDigits: 1 })}%`);
const trendLabel = (label: string) => (label.length === 7 ? monthLabel(label) : formatDate(label, { year: "never" }));
const MODULE_COLOR: Record<string, string> = { approvals: "--color-chart-1", tasks: "--color-chart-3", information: "--color-chart-4", meetings: "--color-chart-6", tickets: "--color-chart-5" };
const MODULE_MARKER: Record<string, "circle" | "square" | "diamond"> = { approvals: "circle", tasks: "square", information: "diamond", meetings: "circle", tickets: "square" };
const MODULE_DASH: Record<string, string | undefined> = { approvals: undefined, tasks: "6 3", information: "2 3", meetings: "8 3 2 3", tickets: "4 4" };

// The links into the modules (the same scope, period and comparison).
interface Links {
  module: (module: ModuleKey, changes: Query) => string;
  approvals: (view: string, changes?: Query) => string;
  tasks: (view: string, changes?: Query) => string;
  info: (changes: Query) => string;
  meetings: (changes: Query) => string;
  tickets: (view: string, changes?: Query) => string;
  self: (changes: Query) => string;
  tab: (tab: ExecutiveTab, changes?: Query) => string;
}

export async function ExecutiveAnalytics({ base, boards, soon, query, viewer, canExport, views }: { base: AnalyticsBase; boards: readonly BoardKey[]; soon: readonly BoardKey[]; query: Query; viewer: Viewer; canExport: boolean; views: AnalyticsView[] }) {
  const context = await executiveContext(viewer, { ...query, scope: query.scope ?? (base === "/admin/insights/analytics" ? "ORGANISATION" : undefined) });
  const { scope, scopes, period, previous, query: eq, global } = context;
  const tab = eq.tab;
  const path = modulePath(base, "executive");

  const listPart: Query =
    tab === "attention"
      ? { amod: eq.module ?? undefined, delay: eq.delay ?? undefined, q: eq.q || undefined, sort: eq.sort ?? undefined, dir: eq.sort && eq.dir === "desc" ? "desc" : undefined, size: eq.size !== 10 ? String(eq.size) : undefined }
      : tab === "departments"
        ? { rank: eq.rank !== "task_completion" ? eq.rank : undefined, expand: eq.expand === null ? undefined : String(eq.expand) }
        : {};
  const carry: Query = { ...global, tab: tab === "overview" ? undefined : tab, ...listPart };
  const self = (changes: Query) => moduleHref(path, carry, changes);
  const into = (module: ModuleKey, changes: Query) => moduleHref(modulePath(base, module), { ...global }, changes);
  const links: Links = {
    module: into,
    approvals: (view, changes = {}) => into("approvals", { tab: "register", view: view === "raised" ? undefined : view, ...changes }),
    tasks: (view, changes = {}) => into("tasks", { tab: "register", view: view === "created" ? undefined : view, ...changes }),
    info: (changes) => into("information", { tab: "register", ...changes }),
    meetings: (changes) => into("meetings", { tab: "register", ...changes }),
    tickets: (view, changes = {}) => into("tickets", { tab: "register", view: view === "raised" ? undefined : view, ...changes }),
    self,
    tab: (key, changes = {}) => moduleHref(path, { ...global, tab: key === "overview" ? undefined : key }, changes),
  };
  const exportHref = (kind: string, format: "csv" | "xlsx") => moduleExportHref("executive", carry, kind, format);
  // v1.109.0 (TD-108): IT also get the same list in the Report Centre (background, up to 50,000 rows).
  const reportHref = canExport ? reportCentreLinks("executive", carry, await canUseReports(viewer)) : undefined;
  const showDepartments = departmentsShown(scope.kind);
  const exportKinds: Record<ExecutiveTab, { kind: string; label: string }[]> = {
    overview: showDepartments ? [{ kind: "departments", label: "Department performance" }] : [],
    departments: showDepartments ? [{ kind: "departments", label: "Department performance" }] : [],
    attention: [{ kind: "attention", label: "Management attention" }],
    trends: [],
  };

  const chips: FilterChip[] = [
    ...(tab === "attention" && eq.module ? [{ key: "amod", label: `Module: ${ATTENTION_MODULE_LABEL[eq.module]}`, removeHref: self({ amod: undefined, page: undefined }) }] : []),
    ...(tab === "attention" && eq.delay ? [{ key: "delay", label: DELAY_BAND_LABEL[eq.delay], removeHref: self({ delay: undefined, page: undefined }) }] : []),
    ...(tab === "departments" && eq.rank !== "task_completion" ? [{ key: "rank", label: `Ranked by: ${DEPARTMENT_RANK_LABEL[eq.rank]}`, removeHref: self({ rank: undefined }) }] : []),
  ];
  const activeCount = chips.length + (period.key !== "30d" ? 1 : 0);
  const resetHref = moduleHref(path, { tab: tab === "overview" ? undefined : tab });
  const modulesShown = ATTENTION_MODULE_KEYS.filter((key) => context.access[({ APPROVALS: "approval", TASKS: "task", PROJECTS: "project", TICKETS: "ticket", MEETINGS: "meeting" } as const)[key]]);
  const fields: FilterField[] = [
    ...(tab === "attention"
      ? [
          { id: "ef-module", name: "amod", label: "Module", icon: "category" as const, all: "Every module", value: eq.module ?? "", options: modulesShown.map((key) => ({ value: key, label: ATTENTION_MODULE_LABEL[key] })) },
          { id: "ef-delay", name: "delay", label: "Delay", icon: "status" as const, all: "Any delay", value: eq.delay ?? "", options: DELAY_BANDS.map((key) => ({ value: key, label: DELAY_BAND_LABEL[key] })) },
        ]
      : []),
    ...(tab === "departments" && showDepartments ? [{ id: "ef-rank", name: "rank", label: "Rank departments by", icon: "group" as const, value: eq.rank, options: DEPARTMENT_RANKS.map((key) => ({ value: key, label: DEPARTMENT_RANK_LABEL[key] })) }] : []),
  ];
  const periods = (Object.keys(PERIOD_LABEL) as PeriodKey[]).map((key) => ({ value: key, label: PERIOD_LABEL[key] }));
  const scopeChoices = scopes.map((item) => ({ value: item.kind, label: item.label }));
  const viewQuery = cleanViewQuery({ ...carry }, EXECUTIVE_QUERY_SPEC);

  return (
    <AnalyticsShell
      base={base}
      module="executive"
      title="Executive Intelligence"
      description="The organisation at a glance: each module's own figures side by side, departments compared, what needs management attention today, and twelve-month trends."
      meta={`${scope.label} · ${period.key === "custom" ? period.label : `${period.label}: ${formatDate(period.from)} – ${formatDate(period.to)}`} · compared with ${formatDate(previous.from)} – ${formatDate(previous.to)} · India time (UTC+5:30)`}
      refreshedAt={context.now}
      refreshHref={self({})}
      refreshNote="Figures are worked out when the page opens, by each module's own loader: a figure here is always the module's figure for the same view and period. Period figures use each record's own date; “now” figures ignore the period. Records in the Super Admin bin are never counted."
      actions={
        <>
          <AnalyticsPicker boards={BOARDS.filter((item) => boards.includes(item.key) || soon.includes(item.key)).map((item) => ({ value: item.key, label: item.label, href: analyticsHref(base, { board: item.key, scope: scope.kind, period: query.period, from: query.from, to: query.to, compare: query.compare }), disabled: !boards.includes(item.key) }))} board="overview" scope={scope.kind} compact />
          <Link href={`${base}/metrics#e_attention_items`} className="link text-label">
            How these are worked out
          </Link>
          <SavedViewMenu target={viewTarget("executive")} views={views} hrefOf={(saved) => moduleHref(path, saved)} query={viewQuery} />
          {canExport && <ExportMenu items={exportKinds[tab]} href={exportHref} reportHref={reportHref} testid="executive-export-menu" />}
        </>
      }
      filters={
        <>
          <FilterToolbar
            id="executive-filters"
            label="Filter executive analytics"
            action={path}
            keep={{ tab: tab === "overview" ? undefined : tab, compare: global.compare, size: listPart.size, expand: listPart.expand }}
            scopes={scopeChoices}
            scope={scope.kind}
            periods={periods}
            period={period.key}
            from={period.from}
            to={period.to}
            fields={fields}
            activeCount={activeCount}
            resetHref={resetHref}
            testid="executive-filter-bar"
            prefix="ef"
          />
          <FilterChips chips={chips} resetHref={resetHref} />
        </>
      }
      tabs={<ModuleTabs label="Executive sections" testid="executive-tabs" tabTestId={(key) => `executive-tab-${key}`} active={tab} tabs={EXECUTIVE_TABS.map((item) => ({ key: item.key, label: item.label, href: links.tab(item.key), icon: TAB_ICON[item.key] }))} />}
    >
      <div data-testid="executive-analytics" data-tab={tab}>
        <p className="mb-4 text-caption text-ink-muted">
          {scope.kind === "TEAM" ? `${TEAM_RULE} ` : ""}Each module keeps its own figures: requests, tasks, information, meetings and tickets are never added into one total. Every number opens the module&apos;s register with the same scope and period.
        </p>
        {tab === "overview" && <Overview context={context} links={links} soon={soon} />}
        {tab === "departments" && <Departments context={context} links={links} />}
        {tab === "attention" && <Attention context={context} links={links} />}
        {tab === "trends" && <Trends context={context} links={links} />}
      </div>
    </AnalyticsShell>
  );
}

const Card = ChartFrame;
const against = (context: ExecutiveContext) => (context.compare === "LAST_YEAR" ? "same period last year" : "previous period");
const cmp = (now: number | null, before: number | null, text: string) => (now !== null && before !== null ? { now, before, against: text } : undefined);

// The department filter of each module register: requests by the raiser's
// department (the Approval module honours it in Whole organisation, and a
// single-department HOD's scope is that department already), tasks by the
// assignee's department (0 = none).
function departmentLinks(context: ExecutiveContext, links: Links, row: DepartmentRow) {
  const single = context.scope.kind === "DEPARTMENT" && (context.scope.departmentIds?.length ?? 0) === 1;
  const requests = row.id > 0 && (context.scope.kind === "ORGANISATION" || single) ? (view: string) => links.approvals(view, context.scope.kind === "ORGANISATION" ? { department: String(row.id) } : {}) : null;
  const tasks = (view: string) => links.tasks(view, { dept: String(row.id) });
  return { requests, tasks };
}
const pctLink = (value: number | null, href: string | undefined) => (value !== null && href ? <Link href={href} className="link tabular-nums">{pct(value)}</Link> : pct(value));
const cellLink = (value: number | null, href: string | null, testid?: string, className = "") => (value === null ? "—" : value > 0 && href ? <Link href={href} className={`link tabular-nums ${className}`} data-testid={testid}>{count(value)}</Link> : count(value));

// --- Executive Overview ----------------------------------------------------------------
// D-307 (owner): modules not given yet are shown locked ("coming soon"), as on the old overview.
const SOON_TITLE: Partial<Record<BoardKey, string>> = { approvals: "Approvals", tasks: "Tasks", information: "Information", meetings: "Meeting Management", tickets: "Ticketing" };

async function Overview({ context, links, soon }: { context: ExecutiveContext; links: Links; soon: readonly BoardKey[] }) {
  const data = await loadExecutiveOverview(context);
  const text = against(context);
  const a = data.approvals?.overview;
  const t = data.tasks;
  const i = data.information;
  const m = data.meetings;
  const k = data.tickets;
  const modules = [
    a && { key: "approvals", label: "Requests", created: a.kpis.raised, completed: a.kpis.approved + a.kpis.rejected, open: a.now.openRequests, overdue: a.now.overdueRequests },
    t && { key: "tasks", label: "Tasks", created: t.now.createdInPeriod, completed: t.now.completedInPeriod, open: t.open, overdue: t.now.overdue },
    m && { key: "meetings", label: "Meetings", created: m.overview.now.scheduled, completed: m.overview.now.held, open: m.actionsOpen, overdue: m.actionsOverdue },
    k && { key: "tickets", label: "Tickets", created: k.now.raised, completed: k.now.completed, open: k.openNow, overdue: k.overdueNow },
  ].filter((row): row is { key: string; label: string; created: number; completed: number; open: number; overdue: number } => Boolean(row));
  const departments = data.departments ?? [];
  return (
    <div className="space-y-5">
      <section aria-label="Executive figures" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4" data-testid="executive-kpis">
        {a && (
          <>
            <KpiTile metric="raised" icon={FilePlus2} tint="blue" label="Requests raised" value={count(a.kpis.raised)} href={links.approvals("raised")} testid="kpi-requests-raised" note="Submitted in the period" compare={cmp(a.kpis.raised, a.kpisBefore.raised, text)} />
            <KpiTile metric="x_approvals_completed" icon={CheckCircle2} tint="green" label="Requests completed" value={count(a.kpis.approved + a.kpis.rejected)} href={links.approvals("decided")} testid="kpi-requests-completed" note="Approved or rejected in the period" compare={cmp(a.kpis.approved + a.kpis.rejected, a.kpisBefore.approved + a.kpisBefore.rejected, text)} />
            <KpiTile metric="open_requests" icon={Hourglass} tint="amber" label="Open requests" value={count(a.now.openRequests)} href={links.approvals("open")} testid="kpi-requests-open" note="Now, whenever raised" />
            <KpiTile metric="overdue_requests" icon={AlarmClock} tint="red" label="Overdue requests" value={count(a.now.overdueRequests)} href={links.approvals("overdue")} testid="kpi-requests-overdue" note="With an approval step past its response time (working hours)" />
          </>
        )}
        {t && (
          <>
            <KpiTile metric="x_tasks_created" icon={PlusCircle} tint="blue" label="Tasks created" value={count(t.now.createdInPeriod)} href={links.tasks("created")} testid="kpi-tasks-created" compare={cmp(t.now.createdInPeriod, t.then.createdInPeriod, text)} />
            <KpiTile metric="x_tasks_completed" icon={CheckCircle2} tint="green" label="Tasks completed" value={count(t.now.completedInPeriod)} href={links.tasks("completed")} testid="kpi-tasks-completed" compare={cmp(t.now.completedInPeriod, t.then.completedInPeriod, text)} />
            <KpiTile metric="x_tasks_open" icon={Hourglass} tint="amber" label="Open tasks" value={count(t.open)} href={links.tasks("open")} testid="kpi-tasks-open" note="Now" />
            <KpiTile metric="x_tasks_overdue" icon={AlarmClock} tint="red" label="Overdue tasks" value={count(t.now.overdue)} href={links.tasks("overdue")} testid="kpi-tasks-overdue" note="Open and past the due date" />
          </>
        )}
        {i && (
          <>
            <KpiTile metric="x_info_published" icon={Megaphone} tint="blue" label="Information published" value={count(i.now.published)} href={links.info({})} testid="kpi-info-published" compare={cmp(i.now.published, i.then.published, text)} />
            <KpiTile metric="i2_ack_pending" icon={BellRing} tint="amber" label="Acknowledgement pending" value={count(i.recipients.pending)} href={links.info({ list: "recipients", rview: "pending" })} testid="kpi-ack-pending" note={`Of ${count(i.recipients.eligible)} asked, on records published in the period`} compare={cmp(i.recipients.pending, i.recipientsBefore.pending, text)} />
          </>
        )}
        {a && <KpiTile metric="x_approval_completion" icon={Percent} tint="green" label="Request completion rate" value={pct(a.cohort.completionRate)} href={links.approvals("raised")} testid="kpi-request-completion" note={`${count(a.cohort.decided)} of ${count(a.cohort.raised - a.cohort.withdrawn)} raised (not withdrawn) decided`} compare={cmp(a.cohort.completionRate, a.cohortBefore.completionRate, text)} />}
        {t && <KpiTile metric="x_task_completion" icon={Percent} tint="green" label="Task completion rate" value={pct(t.now.completionRate)} href={links.tasks("created")} testid="kpi-task-completion" note="Of the tasks created in the period (not cancelled)" compare={cmp(t.now.completionRate, t.then.completionRate, text)} />}
      </section>
      {!a && !t && !i && <EmptyState>None of the modules with figures here is switched on for you.</EmptyState>}
      {soon.length > 0 && context.scope.kind !== "TASKS" && (
        <Card title="Coming soon" note="Modules not switched on for you yet. Their figures appear here once IT switches them on." testid="executive-coming-soon">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="analytics-coming-soon">
            {soon.map((key) => (
              <ComingSoonCard key={key} title={SOON_TITLE[key] ?? key} lines={3} />
            ))}
          </div>
        </Card>
      )}

      <Card title="Critical attention" note="What is late now, from each module's own figures. Each line opens its records. Management Attention lists every overdue record with its owner." testid="executive-critical">
        <ul className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
          {a && <Critical icon={AlarmClock} label="Overdue approvals" value={a.now.overdueRequests} note={`${count(a.now.overdueTasks)} approval step${a.now.overdueTasks === 1 ? "" : "s"} past their response time`} href={links.approvals("overdue")} testid="critical-approvals" />}
          {t && <Critical icon={ClipboardList} label="Overdue tasks" value={t.now.overdue} note="Open tasks past their due date" href={links.tasks("overdue")} testid="critical-tasks" />}
          {data.approvals && <Critical icon={Siren} label="SLA breaches: approval steps" value={data.approvals.breached} note="Outstanding steps past their response time (the list shows their requests)" href={links.approvals("pending", { sla: "BREACHED" })} testid="critical-sla" />}
          {k && <Critical icon={Ticket} label="SLA breaches: tickets" value={k.overdueNow} note="Open tickets past the Target date, else the Required date" href={links.tickets("overdue")} testid="critical-tickets" />}
          {m && <Critical icon={ListChecks} label="Pending MOM actions" value={m.actionsOpen} note={`${count(m.actionsOverdue)} past their due date`} href={links.meetings({ list: "actions", aview: "now_open" })} testid="critical-mom" />}
          {i && <Critical icon={BellRing} label="Pending acknowledgements" value={i.recipients.pending} note="On records published in the period" href={links.info({ list: "recipients", rview: "pending" })} testid="critical-acks" />}
          {data.departments && <Critical icon={Building2} label="Departments requiring attention" value={data.alerts.length} metric="e_departments_attention" note={data.alerts.length ? data.alerts.map((alert) => alert.text).join(" ") : "None: no department has twice the median open work"} href={links.tab("departments")} testid="critical-departments" />}
        </ul>
        <p className="mt-3 text-label">
          <Link href={links.tab("attention")} className="link" data-testid="critical-all-attention">
            See every overdue record in Management Attention →
          </Link>
        </p>
      </Card>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title="Module-wise performance" note="Each module's own figures for the period (created and completed) and now (open and overdue). Meetings: scheduled / held, and MOM action items open / overdue now. Tickets: completed by IT. The modules are side by side, never added together." testid="executive-modules">
          {modules.length ? (
            <>
              <GroupedBars
                title="Module-wise performance"
                labels={modules.map((row) => row.label)}
                series={[
                  { key: "created", label: "Created in the period", colorVar: "--color-chart-1" },
                  { key: "completed", label: "Completed in the period", colorVar: "--color-chart-3" },
                  { key: "open", label: "Open now", colorVar: "--color-chart-4" },
                  { key: "overdue", label: "Overdue now", colorVar: "--color-chart-5" },
                ]}
                values={{ created: modules.map((row) => row.created), completed: modules.map((row) => row.completed), open: modules.map((row) => row.open), overdue: modules.map((row) => row.overdue) }}
                empty="Nothing in this period."
                head="Module"
              />
              {/* v1.104.1 (D-577): 24 px targets with room between them (axe target-size, WCAG 2.2). */}
              <p className="mt-2 flex flex-wrap gap-x-4 gap-y-2 text-label">
                {modules.map((row) => (
                  <Link key={row.key} href={links.module(row.key as ModuleKey, {})} className="link inline-flex min-h-6 items-center">
                    Open {row.label} analytics
                  </Link>
                ))}
              </p>
            </>
          ) : (
            <EmptyState>No module with figures is switched on for you.</EmptyState>
          )}
        </Card>
        <MonthlyActivity series={data.monthly.series} months={data.monthly.months} testid="executive-monthly" />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {a && (
          <div data-testid="executive-requests-trend">
            <LineChart
              title="Requests: raised and completed"
              help="Approval Analytics' own trend: raised by the date submitted, completed (approved or rejected) by the closing date."
              labels={a.trend.points.map((point) => trendLabel(point.key))}
              series={[
                { key: "raised", label: "Raised", colorVar: "--color-primary-600", marker: "circle" },
                { key: "decided", label: "Completed", colorVar: "--color-success-600", marker: "square", dash: "6 3" },
              ]}
              values={{ raised: a.trend.points.map((point) => point.raised), decided: a.trend.points.map((point) => point.approved + point.rejected) }}
              empty="No requests raised or completed in this period."
            />
          </div>
        )}
        {t && (
          <div data-testid="executive-tasks-trend">
            <LineChart
              title="Tasks: created and completed"
              help="Task Analytics' own trend: created by the date created, completed by the completion date."
              labels={t.trend.labels.map(trendLabel)}
              series={[
                { key: "created", label: "Created", colorVar: "--color-primary-600", marker: "circle" },
                { key: "completed", label: "Completed", colorVar: "--color-success-600", marker: "square", dash: "6 3" },
              ]}
              values={{ created: t.trend.created, completed: t.trend.completed }}
              empty="No tasks created or completed in this period."
            />
          </div>
        )}
      </div>

      {data.departments ? (
        <>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card title="Department completion comparison" note="Each department's completion rate for the period: requests by the raiser's department (decided of those raised, not withdrawn), tasks by the assignee's department (completed of those created, not cancelled). Departments with nothing raised or created show —." testid="executive-dept-completion">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {a && <BarList title="Request completion rate" unit="percent" rows={departments.filter((row) => row.requests && row.requests.raised > 0).map((row) => ({ label: row.name, value: row.requests!.completionRate, href: departmentLinks(context, links, row).requests?.("raised") }))} empty="No requests raised in the period." />}
                {t && <BarList title="Task completion rate" unit="percent" rows={departments.filter((row) => row.tasks && row.tasks.created > 0).map((row) => ({ label: row.name, value: row.tasks!.completionRate, href: departmentLinks(context, links, row).tasks("created") }))} empty="No tasks created in the period." />}
              </div>
            </Card>
            <Card title="Department overdue ranking" note="Overdue now, most first: requests with an approval step past its response time (by the raiser's department) and tasks past their due date (by the assignee's department), kept apart." testid="executive-dept-overdue">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {a && <BarList title="Overdue requests" rows={departments.filter((row) => (row.requests?.overdue ?? 0) > 0).sort((x, y) => y.requests!.overdue - x.requests!.overdue).slice(0, 10).map((row) => ({ label: row.name, value: row.requests!.overdue, href: departmentLinks(context, links, row).requests?.("overdue") }))} empty="No overdue requests." />}
                {t && <BarList title="Overdue tasks" rows={departments.filter((row) => (row.tasks?.overdue ?? 0) > 0).sort((x, y) => y.tasks!.overdue - x.tasks!.overdue).slice(0, 10).map((row) => ({ label: row.name, value: row.tasks!.overdue, href: departmentLinks(context, links, row).tasks("overdue") }))} empty="No overdue tasks." />}
              </div>
            </Card>
          </div>
          <Card title="Department performance" note="Requests by the raiser's department, tasks by the assignee's department (today). Raised / created and completed: in the period; open and overdue: now. Each number opens the module register with that department." testid="executive-department-table" action={<Link href={links.tab("departments")} className="link text-label">Compare departments →</Link>}>
            <DepartmentTable context={context} links={links} rows={departments} />
          </Card>
        </>
      ) : (
        <Card title="Departments" note="Department figures are shown for Whole organisation and My department(s).">
          <Unavailable title="Department comparison" why="Choose My department(s) or Whole organisation (if you have them) to compare departments. In this view the figures above cover your own records or your team." />
        </Card>
      )}
    </div>
  );
}

function Critical({ icon: Icon, label, value, note, href, testid, metric }: { icon: typeof AlarmClock; label: string; value: number; note: string; href: string; testid: string; metric?: string }) {
  return (
    <li className={`rounded-md border px-3 py-2 ${value > 0 ? "border-danger-200 bg-danger-50" : "border-line"}`} data-testid={testid} data-metric={metric}>
      <Link href={href} className="flex items-start gap-2 hover:underline">
        <Icon aria-hidden="true" className={`mt-0.5 h-4 w-4 shrink-0 ${value > 0 ? "text-danger-600" : "text-ink-muted"}`} />
        <span className="min-w-0">
          <span className="block text-label font-medium">
            {label}: <span className="tabular-nums">{count(value)}</span>
          </span>
          <span className="block text-caption text-ink-muted">{note}</span>
        </span>
      </Link>
    </li>
  );
}

function DepartmentTable({ context, links, rows }: { context: ExecutiveContext; links: Links; rows: DepartmentRow[] }) {
  const requests = context.access.approval;
  const tasks = context.access.task;
  const columns = [{ label: "Department" }, ...(requests ? [{ label: "Requests raised", numeric: true }, { label: "Requests completed", numeric: true }, { label: "Requests open", numeric: true }, { label: "Requests overdue", numeric: true }, { label: "Request completion", numeric: true }] : []), ...(tasks ? [{ label: "Tasks created", numeric: true }, { label: "Tasks completed", numeric: true }, { label: "Tasks open", numeric: true }, { label: "Tasks overdue", numeric: true }, { label: "Task completion", numeric: true }] : [])];
  const gridRows: GridRow[] = rows.map((row) => {
    const go = departmentLinks(context, links, row);
    const r = row.requests;
    const t = row.tasks;
    return {
      key: String(row.id),
      cells: [
        row.name,
        ...(requests && r ? [cellLink(r.raised, go.requests?.("raised") ?? null), cellLink(r.decided, go.requests?.("decided") ?? null), cellLink(r.open, go.requests?.("open") ?? null), cellLink(r.overdue, go.requests?.("overdue") ?? null, undefined, "font-semibold text-danger-600"), pct(r.completionRate)] : []),
        ...(tasks && t ? [cellLink(t.created, go.tasks("created"), `dept-${row.id}-tasks-created`), cellLink(t.completed, go.tasks("completed")), cellLink(t.open, go.tasks("open")), cellLink(t.overdue, go.tasks("overdue"), undefined, "font-semibold text-danger-600"), pct(t.completionRate)] : []),
      ],
      sort: [row.name, ...(requests && r ? [r.raised, r.decided, r.open, r.overdue, r.completionRate] : []), ...(tasks && t ? [t.created, t.completed, t.open, t.overdue, t.completionRate] : [])],
      search: row.name,
    };
  });
  return <DataGrid caption="Department performance" columns={columns} rows={gridRows} noun="departments" defaultSize={25} minWidth="min-w-[960px]" />;
}

// The chart starts at the first month any module shown has data (earlier months
// would only be empty); modules that start later break their line until then and
// are named in one "not enough history" note (never drawn as zero).
export function firstDataIndex(lists: readonly (readonly MonthPoint[] | null)[]): number {
  const firsts = lists.filter((list): list is MonthPoint[] => Boolean(list)).map((list) => list.findIndex((point) => point.value !== null)).filter((index) => index >= 0);
  return firsts.length ? Math.min(...firsts) : 0;
}

function HistoryNote({ series, start }: { series: ModuleSeries[]; start: number }) {
  const later = series.filter((item) => item.created.slice(start).some((point) => point.value === null));
  if (!later.length) return null;
  return (
    <div className="mt-2">
      <NotEnoughHistory since={later.map((item) => `${formatDate(MODULE_SINCE[item.key])} (${item.label})`).join(", ")} what="Modules that started later" />
    </div>
  );
}

function MonthlyActivity({ series, months, testid }: { series: ModuleSeries[]; months: string[]; testid: string }) {
  const start = firstDataIndex(series.map((item) => item.created));
  return (
    <Card title="Monthly activity trends" note="Records created each month, by module: requests raised, tasks created, information published, meetings scheduled, tickets raised (each module's own trend). The chart starts at the first month with data; a module that started later has no line before its first record." testid={testid}>
      {series.length ? (
        <>
          <LineChart
            title="Monthly activity by module"
            labels={months.slice(start).map(monthLabel)}
            series={series.map((item) => ({ key: item.key, label: item.label, colorVar: MODULE_COLOR[item.key]!, marker: MODULE_MARKER[item.key]!, dash: MODULE_DASH[item.key] }))}
            values={Object.fromEntries(series.map((item) => [item.key, item.created.slice(start).map((point) => point.value)]))}
            empty="No activity in these twelve months."
          />
          <HistoryNote series={series} start={start} />
        </>
      ) : (
        <EmptyState>No module with monthly figures is switched on for you.</EmptyState>
      )}
    </Card>
  );
}

// --- Department Comparison ----------------------------------------------------------------
function rankValue(row: DepartmentRow, rank: DepartmentRank): number | null {
  switch (rank) {
    case "task_completion":
      return row.tasks?.completionRate ?? null;
    case "request_completion":
      return row.requests?.completionRate ?? null;
    case "overdue":
      return (row.tasks?.overdue ?? 0) + (row.requests?.overdue ?? 0);
    case "open":
      return (row.tasks?.open ?? 0) + (row.requests?.open ?? 0);
  }
}

async function Departments({ context, links }: { context: ExecutiveContext; links: Links }) {
  if (!departmentsShown(context.scope.kind)) {
    return <Unavailable title="Department comparison" why="Departments are compared in My department(s) and Whole organisation. Choose one of them in Scope (if you have it); in this view your figures cover your own records or your team." />;
  }
  const expand = context.query.expand;
  const [rows, people] = await Promise.all([loadDepartmentRows(context), expand === null ? Promise.resolve(null) : loadDepartmentPeople(context, expand)]);
  const list = rows ?? [];
  const rank = context.query.rank;
  const ranked = [...list].filter((row) => rankValue(row, rank) !== null).sort((x, y) => (rankValue(y, rank)! - rankValue(x, rank)!) || x.name.localeCompare(y.name));
  const text = against(context);
  const top = [...list].sort((x, y) => (y.tasks?.open ?? 0) + (y.requests?.open ?? 0) - ((x.tasks?.open ?? 0) + (x.requests?.open ?? 0))).slice(0, 10);
  const expanded = expand === null ? null : list.find((row) => row.id === expand);
  const columns = [
    { label: "Department" },
    ...(context.access.approval ? [{ label: "Request completion", numeric: true }, { label: `Was (${text})`, numeric: true }, { label: "Requests open (backlog)", numeric: true }, { label: "Requests overdue %", numeric: true }] : []),
    ...(context.access.task ? [{ label: "Task completion", numeric: true }, { label: `Was (${text})`, numeric: true }, { label: "Tasks open (backlog)", numeric: true }, { label: "Tasks overdue %", numeric: true }] : []),
    { label: "People" },
  ];
  const gridRows: GridRow[] = list.map((row) => {
    const go = departmentLinks(context, links, row);
    const r = row.requests;
    const t = row.tasks;
    const rOver = r ? share(r.overdue, r.open) : null;
    const tOver = t ? share(t.overdue, t.open) : null;
    return {
      key: String(row.id),
      cells: [
        row.name,
        ...(context.access.approval ? [pctLink(r?.completionRate ?? null, go.requests?.("raised")), pct(row.requestsBefore?.completionRate ?? null), cellLink(r?.open ?? null, go.requests?.("open") ?? null), pctLink(rOver, r?.open ? go.requests?.("overdue") : undefined)] : []),
        ...(context.access.task ? [pctLink(t?.completionRate ?? null, t?.created ? go.tasks("created") : undefined), pct(row.tasksBefore?.completionRate ?? null), cellLink(t?.open ?? null, go.tasks("open")), pctLink(tOver, t?.open ? go.tasks("overdue") : undefined)] : []),
        context.access.task ? (
          <Link key="p" href={links.self({ expand: expand === row.id ? undefined : String(row.id) })} className="link" scroll={false} data-testid={`dept-expand-${row.id}`} aria-expanded={expand === row.id}>
            {expand === row.id ? "Hide people" : "Show people"}
          </Link>
        ) : (
          "—"
        ),
      ],
      sort: [row.name, ...(context.access.approval ? [r?.completionRate ?? null, row.requestsBefore?.completionRate ?? null, r?.open ?? null, rOver] : []), ...(context.access.task ? [t?.completionRate ?? null, row.tasksBefore?.completionRate ?? null, t?.open ?? null, tOver] : []), null],
      search: row.name,
    };
  });
  return (
    <div className="space-y-5" data-testid="executive-departments">
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card title={`Ranking: ${DEPARTMENT_RANK_LABEL[rank]}`} note="Change the order with Rank departments by. Completion rates: of what was raised or created in the period. Open and overdue: now, requests and tasks counted separately and shown together only for the order." testid="executive-dept-ranking">
          <BarList
            title={DEPARTMENT_RANK_LABEL[rank]}
            unit={rank === "task_completion" || rank === "request_completion" ? "percent" : "count"}
            rows={ranked.slice(0, 15).map((row, index) => ({ label: `${index + 1}. ${row.name}`, value: rankValue(row, rank), note: rank === "overdue" ? `${row.requests?.overdue ?? 0} requests · ${row.tasks?.overdue ?? 0} tasks` : rank === "open" ? `${row.requests?.open ?? 0} requests · ${row.tasks?.open ?? 0} tasks` : undefined }))}
            empty="No department has figures for this ranking in the period."
          />
        </Card>
        <Card title="Workload distribution (open now)" note="Open requests (raiser's department) and open tasks (assignee's department), the ten departments with the most open work." className="xl:col-span-2" testid="executive-dept-workload">
          <GroupedBars
            title="Open work by department"
            labels={top.map((row) => row.name)}
            series={[...(context.access.approval ? [{ key: "requests", label: "Requests open", colorVar: "--color-chart-1" }] : []), ...(context.access.task ? [{ key: "tasks", label: "Tasks open", colorVar: "--color-chart-3" }] : [])]}
            values={{ requests: top.map((row) => row.requests?.open ?? 0), tasks: top.map((row) => row.tasks?.open ?? 0) }}
            empty="No open work."
            head="Department"
          />
        </Card>
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {(["approval", "task"] as const)
          .filter((key) => context.access[key])
          .map((key) => {
            const requests = key === "approval";
            const name = requests ? "request" : "task";
            return (
              <Card key={key} title={`Period comparison: ${name} completion`} note={`${requests ? "Request" : "Task"} completion rate this period against the ${text}, the ten departments with the most open work. A department with nothing ${requests ? "raised" : "created"} in a period has no bar for it (no rate, not 0%).`} testid={`executive-dept-period-${name}`}>
                <GroupedBars
                  title={`${requests ? "Request" : "Task"} completion rate by department`}
                  labels={top.map((row) => row.name)}
                  series={[
                    { key: "now", label: "This period (%)", colorVar: "--color-chart-3" },
                    { key: "before", label: `${text[0]!.toUpperCase()}${text.slice(1)} (%)`, colorVar: "--color-chart-7" },
                  ]}
                  values={{
                    now: top.map((row) => (requests ? row.requests?.completionRate : row.tasks?.completionRate) ?? 0),
                    before: top.map((row) => (requests ? row.requestsBefore?.completionRate : row.tasksBefore?.completionRate) ?? 0),
                  }}
                  empty={`Nothing ${requests ? "raised" : "created"} in either period.`}
                  head="Department"
                />
              </Card>
            );
          })}
      </div>
      <Card title="Department comparison" note="Completion rates for the period and the comparison period; backlog (open now) and the share of it overdue now, per module. Show people lists the department's people with their tasks (Task Analytics' workload matrix)." testid="executive-dept-compare">
        <DataGrid caption="Department comparison" columns={columns} rows={gridRows} noun="departments" defaultSize={25} minWidth="min-w-[1040px]" />
      </Card>
      {expanded && people && (
        <Card title={`People in ${expanded.name}`} note="Task Analytics' workload matrix for this department: open and overdue now, completed in the period (the 25 with the most open tasks). Each number opens their tasks." testid="executive-dept-people" action={<Link href={links.module("tasks", { tab: "workload", dept: String(expanded.id) })} className="link text-label">Open the full workload →</Link>}>
          {people.length ? (
            <DataGrid
              caption={`People in ${expanded.name}`}
              columns={[{ label: "Employee" }, { label: "Open", numeric: true }, { label: "Overdue", numeric: true }, { label: "Completed", numeric: true }, { label: "Completion rate", numeric: true }]}
              rows={people.map((person) => ({
                key: String(person.id),
                cells: [person.name, cellLink(person.open, links.tasks("open", { assignee: String(person.id), dept: String(expanded.id) })), cellLink(person.overdue, links.tasks("overdue", { assignee: String(person.id), dept: String(expanded.id) }), undefined, "font-semibold text-danger-600"), cellLink(person.completed, links.tasks("completed", { assignee: String(person.id), dept: String(expanded.id) })), pct(person.completionRate)],
                sort: [person.name, person.open, person.overdue, person.completed, person.completionRate],
                search: person.name,
              }))}
              noun="people"
              minWidth="auto"
            />
          ) : (
            <EmptyState>No tasks for this department&apos;s people in this period.</EmptyState>
          )}
        </Card>
      )}
    </div>
  );
}

// --- Management Attention -------------------------------------------------------------------
const PRIORITY_LABEL: Record<string, string> = { LOW: "Low", NORMAL: "Normal", MEDIUM: "Medium", HIGH: "High", URGENT: "Urgent", CRITICAL: "Critical" };
const PART_LABEL: Record<string, string> = { MOM_ACTIONS: "MOM action", SCHEDULE: "Meeting not conducted", FOLLOW_UPS: "Follow-up point" };

async function Attention({ context, links }: { context: ExecutiveContext; links: Links }) {
  const data = await loadAttention(context);
  const { query } = context;
  const who =
    context.scope.kind === "ORGANISATION"
      ? "everyone's"
      : context.scope.kind === "DEPARTMENT"
        ? "the people in the departments you head"
        : context.scope.kind === "TEAM"
          ? "you and everyone below you in the reporting line (all levels)"
          : "your own";
  const columns: RegisterColumn<AttentionRow>[] = [
    { key: "module", label: "Module", cell: (row) => <span>{ATTENTION_MODULE_LABEL[row.module]}{row.part ? <span className="block text-caption text-ink-muted">{PART_LABEL[row.part] ?? row.part}</span> : null}</span> },
    {
      key: "record",
      label: "Record",
      cardTitle: true,
      cell: (row) => (
        <span className="block min-w-[14rem]">
          <Link href={row.path} className="link font-medium" data-testid="attention-record">
            {row.ref}
          </Link>
          <span className="block text-caption text-ink-muted">{row.title}</span>
        </span>
      ),
    },
    { key: "department", label: "Department", cell: (row) => row.department ?? "No department" },
    { key: "owner", label: "Owner", cell: (row) => (row.delegateFor ? `${row.owner} (delegate for ${row.delegateFor})` : row.owner) },
    { key: "priority", label: "Priority", cell: (row) => (row.priority ? (PRIORITY_LABEL[row.priority] ?? row.priority) : "—") },
    { key: "ageing", label: "Ageing", numeric: true, className: "whitespace-nowrap text-right", cell: (row) => (row.ageDays === null ? "—" : `${row.ageDays} d`) },
    { key: "due", label: "Due", className: "whitespace-nowrap", cell: (row) => (row.dueIsDay ? formatDate(row.dueAt.toISOString().slice(0, 10)) : formatDate(row.dueAt)) },
    { key: "delay", label: "Delay", numeric: true, className: "whitespace-nowrap text-right", cell: (row) => <span className={row.delayDays > 30 ? "font-semibold text-danger-600" : row.delayDays > 7 ? "text-danger-600" : "text-warning-600"}>{row.delayDays === 0 ? "Today" : `${row.delayDays} d`}</span> },
    { key: "status", label: "Current status", cell: (row) => row.status },
    {
      key: "action",
      label: "Action",
      sortable: false,
      cell: (row) => (
        <Link href={row.path} className="btn-secondary btn-compact whitespace-nowrap" data-testid="attention-open">
          Open
        </Link>
      ),
    },
  ];
  return (
    <div className="space-y-5" data-testid="executive-attention">
      <section aria-label="Overdue records by module" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6" data-testid="attention-cards">
        <KpiTile metric="e_attention_items" icon={Siren} tint="red" label="Needs attention" value={count(data.all.total)} href={links.self({ amod: undefined, delay: undefined, page: undefined })} testid="attention-total" note="Overdue today" />
        {ATTENTION_MODULE_KEYS.filter((key) => context.access[({ APPROVALS: "approval", TASKS: "task", PROJECTS: "project", TICKETS: "ticket", MEETINGS: "meeting" } as const)[key]]).map((key) => (
          <KpiTile key={key} icon={key === "TICKETS" ? Ticket : key === "MEETINGS" ? CalendarCheck : key === "APPROVALS" ? FilePlus2 : ClipboardList} tint="amber" label={ATTENTION_MODULE_LABEL[key]} value={count(data.all.byModule[key])} href={links.self({ amod: key, page: undefined })} testid={`attention-${key.toLowerCase()}`} />
        ))}
      </section>
      <div className="flex flex-wrap gap-2 text-label" data-testid="attention-delays">
        {DELAY_BANDS.map((band) => (
          <Link key={band} href={links.self({ delay: query.delay === band ? undefined : band, page: undefined })} className={`rounded-full border px-3 py-1 ${query.delay === band ? "border-primary-600 bg-primary-50 text-primary-700" : "border-line"}`} data-testid={`attention-delay-${band}`}>
            {DELAY_BAND_LABEL[band]}: <span className="tabular-nums">{count(data.all.byDelay[band])}</span>
          </Link>
        ))}
      </div>
      <Card
        title={`Operational priority register (${count(data.shown)})`}
        note={`Overdue today, for ${who} work: the same records as the daily overdue report. The owner is the person who must act (approver, assignee, Coordinator and Meeting Owner, point owner); department = the owner's department today. Ageing: since the record began; delay: India days past due. Each row opens the record.`}
        testid="attention-register-card"
      >
        <form action={links.self({ q: undefined, page: undefined }).split("?")[0]} className="mb-3 flex flex-wrap items-end gap-2" role="search">
          {Object.entries({ ...context.global, tab: "attention", amod: query.module ?? undefined, delay: query.delay ?? undefined, sort: query.sort ?? undefined, dir: query.sort && query.dir === "desc" ? "desc" : undefined, size: query.size !== 10 ? String(query.size) : undefined })
            .filter((entry): entry is [string, string] => Boolean(entry[1]))
            .map(([name, value]) => (
              <input key={name} type="hidden" name={name} value={value} />
            ))}
          <label className="min-w-[14rem] flex-1">
            <span className="field-label">Search</span>
            <input name="q" type="search" defaultValue={query.q} maxLength={100} placeholder="Record, title, owner, department" className="field-input field-compact" data-testid="attention-search" />
          </label>
          <button type="submit" className="btn-secondary btn-compact">
            Search
          </button>
        </form>
        <ServerRegister rows={data.rows} rowKey={(row) => row.key} page={data.page} columns={columns} sort={query.sort as AttentionSort | null} dir={query.dir} size={query.size} searched={Boolean(query.q)} href={links.self} noun="overdue records" minWidth="min-w-[1120px]" testid="attention-register" />
      </Card>
    </div>
  );
}

// --- Executive Trends ---------------------------------------------------------------------
async function Trends({ context, links }: { context: ExecutiveContext; links: Links }) {
  const data = await loadExecutiveTrends(context, indiaToday(context.now));
  return (
    <div className="space-y-4" data-testid="executive-trends">
      <p className="text-caption text-ink-muted">
        Twelve months ending {monthLabel(data.months[data.months.length - 1] ?? "")} ({formatDate(data.window.from)} – {formatDate(data.window.to)}), each module from its own monthly figures. Months before a module&apos;s first record show no value, never zero. No forecast is made here.
      </p>
      {data.canSave && <ExecutiveLayoutEditor layout={data.layout} version={data.layoutVersion} />}
      {data.layout.length === 0 ? (
        <EmptyState>All widgets are hidden. Open Customise widgets to add them back.</EmptyState>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2" data-testid="executive-widgets">
          {data.layout.map((widget) => (
            <div key={widget.kind} className={widget.size === "full" ? "xl:col-span-2" : ""} data-testid={`widget-${widget.kind}`} data-size={widget.size}>
              <Widget widget={widget} data={data} context={context} links={links} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const monthEnd = (month: string) => {
  const [year, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, m, 0)).toISOString().slice(0, 10);
};
const valueAt = (points: MonthPoint[] | null, index: number) => points?.[index]?.value ?? null;

function Widget({ widget, data, context, links }: { widget: ExecutiveWidget; data: ExecutiveTrends; context: ExecutiveContext; links: Links }) {
  const info = EXECUTIVE_WIDGETS[widget.kind];
  switch (widget.kind) {
    case "monthly_activity":
      return <MonthlyActivity series={data.series} months={data.months} testid="trend-monthly" />;
    case "module_growth": {
      const last = data.months.length - 1;
      return (
        <Card title={info.title} note="Records created in the latest month against the month before, per module (the module's own monthly figures). A month still running is compared as it stands (to date). — when the month before has no data: no estimate is made." testid="trend-growth">
          {data.series.length ? (
            <DataGrid
              caption="Module growth"
              columns={[{ label: "Module" }, { label: monthLabel(data.months[last - 1] ?? ""), numeric: true }, { label: `${monthLabel(data.months[last] ?? "")}${data.window.to < monthEnd(data.months[last] ?? "") ? ` (to ${formatDate(data.window.to, { year: "never" })})` : ""}`, numeric: true }, { label: "Change", numeric: true }]}
              rows={data.series.map((item) => {
                const now = valueAt(item.created, last);
                const before = valueAt(item.created, last - 1);
                const change = growth(now, before);
                return { key: item.key, cells: [<Link key="m" href={links.module(item.key, {})} className="link">{item.label}</Link>, before === null ? "—" : count(before), now === null ? "—" : count(now), change === null ? "—" : `${change > 0 ? "+" : ""}${change}%`], sort: [item.label, before, now, change], search: item.label };
              })}
              noun="modules"
              searchable={false}
              paged={false}
              minWidth="auto"
            />
          ) : (
            <EmptyState>No module with monthly figures is switched on for you.</EmptyState>
          )}
        </Card>
      );
    }
    case "completion_trend": {
      const shown = data.series.filter((item) => item.completed);
      return (
        <Card title={info.title} note="Completed for every 100 created in each month, per module: requests decided ÷ raised, tasks completed ÷ created, meetings held ÷ scheduled, tickets completed by IT ÷ raised. Above 100 the backlog shrank that month. Information has no completion." testid="trend-completion">
          <LineChart
            title="Completed per 100 created"
            labels={data.months.slice(firstDataIndex(shown.map((item) => item.created))).map(monthLabel)}
            series={shown.map((item) => ({ key: item.key, label: item.label, colorVar: MODULE_COLOR[item.key]!, marker: MODULE_MARKER[item.key]!, dash: MODULE_DASH[item.key] }))}
            values={Object.fromEntries(shown.map((item) => [item.key, item.created.map((point, index) => (point.value === null ? null : share(item.completed![index]?.value ?? 0, point.value))).slice(firstDataIndex(shown.map((entry) => entry.created)))]))}
            empty="Nothing created in these twelve months."
          />
        </Card>
      );
    }
    case "backlog_trend": {
      const parts = [data.backlog.requests && { key: "requests", label: "Open requests", points: data.backlog.requests, color: "--color-chart-1", marker: "circle" as const }, data.backlog.tasks && { key: "tasks", label: "Open tasks", points: data.backlog.tasks, color: "--color-chart-3", marker: "square" as const, dash: "6 3" }].filter(Boolean) as { key: string; label: string; points: MonthPoint[]; color: string; marker: "circle" | "square"; dash?: string }[];
      return (
        <Card title={info.title} note="Open at the end of each month (this month: now). Requests: raised and not yet closed (Approval Analytics' backlog). Tasks: created and not completed or cancelled by then; Partial, a task reopened later counts as closed from its last completion." testid="trend-backlog">
          {parts.length ? (
            <LineChart
              title="Backlog at month end"
              labels={data.months.slice(firstDataIndex(parts.map((part) => part.points))).map(monthLabel)}
              series={parts.map((part) => ({ key: part.key, label: part.label, colorVar: part.color, marker: part.marker, dash: part.dash }))}
              values={Object.fromEntries(parts.map((part) => [part.key, part.points.slice(firstDataIndex(parts.map((entry) => entry.points))).map((point) => point.value)]))}
              empty="Nothing open in these twelve months."
            />
          ) : (
            <Unavailable title="Backlog trend" why="Requests and tasks aren't switched on for you." />
          )}
        </Card>
      );
    }
    case "department_comparison": {
      if (!data.departments) return <Card title={info.title} note="Shown for My department(s) and Whole organisation." testid="trend-departments"><Unavailable title="Department comparison" why="Choose My department(s) or Whole organisation in Scope (if you have them)." /></Card>;
      const rows = data.departments.filter((row) => (row.tasks?.created ?? 0) + (row.tasksBefore?.created ?? 0) + (row.requests?.raised ?? 0) + (row.requestsBefore?.raised ?? 0) > 0);
      const text = against(context);
      return (
        <Card title={info.title} note={`Completion rate this period against the ${text}, per department and module (requests by the raiser's department, tasks by the assignee's).`} testid="trend-departments" action={<Link href={links.tab("departments")} className="link text-label">Department Comparison →</Link>}>
          <DataGrid
            caption="Department comparison over time"
            columns={[{ label: "Department" }, ...(context.access.approval ? [{ label: "Requests: this period", numeric: true }, { label: "Before", numeric: true }] : []), ...(context.access.task ? [{ label: "Tasks: this period", numeric: true }, { label: "Before", numeric: true }] : [])]}
            rows={rows.map((row) => ({
              key: String(row.id),
              cells: [row.name, ...(context.access.approval ? [pct(row.requests?.completionRate ?? null), pct(row.requestsBefore?.completionRate ?? null)] : []), ...(context.access.task ? [pct(row.tasks?.completionRate ?? null), pct(row.tasksBefore?.completionRate ?? null)] : [])],
              sort: [row.name, ...(context.access.approval ? [row.requests?.completionRate ?? null, row.requestsBefore?.completionRate ?? null] : []), ...(context.access.task ? [row.tasks?.completionRate ?? null, row.tasksBefore?.completionRate ?? null] : [])],
              search: row.name,
            }))}
            noun="departments"
            minWidth="auto"
          />
        </Card>
      );
    }
  }
}
