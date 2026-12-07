import { formatDate } from "@/lib/format/date";
import { reportCentreHref, reportCentreLinks } from "@/server/reports/register-reports";
import { canUseReports } from "@/server/settings/features";
import Link from "next/link";
import { AlarmClock, CheckCircle2, ClipboardList, Clock3, FilePlus2, Gauge, Hourglass, LayoutDashboard, PauseCircle, Percent, RefreshCcw, Timer, Undo2, UserCheck, Users, Waypoints, XCircle } from "lucide-react";
import { AnalyticsPicker } from "@/features/analytics/AnalyticsPicker";
import { RequestStatusPill } from "@/features/requests/StatusPill";
import { DataGrid, type GridRow } from "@/features/analytics/grid/DataGrid";
import { ServerRegister, type RegisterColumn } from "@/features/analytics/grid/ServerRegister";
import { Donut, StackedRows, type Slice } from "@/features/analytics/charts/Composition";
import { BarList, Heatmap, LineChart, StackedBar, hoursText } from "@/features/analytics/Charts";
import { ChartFrame } from "@/features/analytics/charts/ChartFrame";
import { KpiTile } from "@/features/analytics/kpi/KpiTile";
import { AnalyticsShell } from "@/features/analytics/shell/AnalyticsShell";
import { ModuleTabs } from "@/features/analytics/shell/ModuleTabs";
import { FilterToolbar, type FilterField } from "@/features/analytics/shell/FilterToolbar";
import { FilterChips, type FilterChip } from "@/features/analytics/shell/FilterChips";
import { ExportLinks, ExportMenu, exportHref as moduleExportHref } from "@/features/analytics/shell/ExportMenu";
import { SavedViews, SaveViewForm } from "@/features/analytics/ReportForms";
import { ErrorPanel } from "@/features/analytics/states/States";
import { Bookmark } from "lucide-react";
import { BOARDS, type BoardKey } from "@/server/analytics/center";
import { bucketLabel, PERIOD_LABEL, type PeriodKey } from "@/server/analytics/periods";
import type { Viewer } from "@/server/analytics/scope";
import { AGING_BUCKETS, SLA_LABEL, share } from "@/server/analytics/semantics";
import { SLA_FILTER_LABEL, STATUS_FILTER_LABEL } from "@/server/analytics/query";
import { analyticsHref, legacyAnalyticsHref } from "@/server/analytics/core/legacy";
import { moduleHref } from "@/server/analytics/core/query";
import { modulePath, type AnalyticsBase } from "@/server/analytics/core/registry";
import { TEAM_RULE } from "@/server/analytics/core/team";
import { EXPORT_MAX_ROWS } from "@/server/analytics/core/export";
import type { AnalyticsView } from "@/lib/db/repositories/analytics-views.repository";
import type { ApprovalRegisterRow } from "@/lib/db/repositories/analytics-approvals.repository";
import { DECISION_BANDS } from "@/server/analytics/modules/approvals/rules";
import { priorityLabel } from "@/server/approvals/pending-matrix";
import { personNameInScope } from "@/lib/db/repositories/analytics-information.repository";
import { approvalContext, loadApprovers, loadChoices, loadOverview, loadRegister, loadResponse, loadWaiting, type ApprovalContext } from "@/server/analytics/modules/approvals/data";
import { APPROVAL_REGISTER_SORTS, APPROVAL_TABS, APPROVAL_VIEW_KEYS, APPROVAL_VIEW_LABEL, PERIOD_VIEWS, type ApprovalRegisterSort, type ApprovalTab, type ApprovalView } from "@/server/analytics/modules/approvals/spec";
import type { InstanceStatus } from "@/server/engine/types";

// v1.102.0 (D-544, D-545; owner's Analytics brief §7 "02 Approval Analytics",
// Stage 1 audit §3 02): Approval Analytics on the shared Analytics foundation,
// in five tabs (Overview, Response Times, Where Requests Wait, Approver
// Performance, Request Register) under one Apply-based filter bar. Replaces the
// approvals body of AnalyticsScreen (TD-071 for this module). The figures keep
// their v1.7.0 definitions (analytics.repository, analytics-more.repository);
// every number with records behind it opens the Request Register (server-side
// pages, no 500-row cap) with exactly those requests. The approval filters, the
// DASHBOARD saved views and the Admin "Reports and alerts" link are kept. Only
// the active tab loads data; everything is in the address.
type Query = Record<string, string | undefined>;
type Drill = (view: ApprovalView, changes?: Query) => string;

const TAB_ICON: Record<ApprovalTab, typeof LayoutDashboard> = { overview: LayoutDashboard, response: Timer, waiting: Waypoints, approvers: UserCheck, register: ClipboardList };
const STATUS_COLOR: Record<string, string> = { IN_PROGRESS: "--color-chart-1", ON_HOLD: "--color-chart-3", CHANGES_REQUIRED: "--color-chart-4", APPROVED: "--color-success-600", REJECTED: "--color-error-600", CANCELLED: "--color-border-strong" };
const count = (value: number) => value.toLocaleString("en-IN");
const pct = (value: number | null) => (value === null ? "—" : `${value}%`);
const day = (value: Date | string | null) => formatDate(value, { empty: "—" });
const days = (hours: number) => Math.floor(hours / 24);

export async function ApprovalAnalytics({ base, boards, soon, query, viewer, canExport, views, isAdmin }: { base: AnalyticsBase; boards: readonly BoardKey[]; soon: readonly BoardKey[]; query: Query; viewer: Viewer; canExport: boolean; views: AnalyticsView[]; isAdmin: boolean }) {
  const context = await approvalContext(viewer, { ...query, scope: query.scope ?? (base === "/admin/insights/analytics" ? "ORGANISATION" : undefined) });
  const { scope, scopes, period, previous, query: aq, carried, choices } = context;
  const filterChoices = await loadChoices(context);
  // v1.105.0 (D-580): People & Departments opens the register with one raiser; the chip names them (people the viewer may see).
  const raiserName = context.filter.requesterId ? await personNameInScope(context.scope, viewer, context.filter.requesterId) : null;
  const tab = aq.tab;
  const path = modulePath(base, "approvals");

  // The address: the approval filters (as v1.7.0 carried them), then the list part.
  const global: Query = { ...carried, size: aq.size !== 10 ? String(aq.size) : undefined };
  const listPart: Query = {
    view: tab === "register" && aq.view !== "raised" ? aq.view : undefined,
    q: aq.q || undefined,
    sort: aq.sort ?? undefined,
    dir: aq.sort && aq.dir === "desc" ? "desc" : undefined,
  };
  const carry: Query = { ...global, tab: tab === "overview" ? undefined : tab, ...listPart };
  const href = (changes: Query) => moduleHref(path, carry, changes);
  const tabHref = (key: ApprovalTab) => moduleHref(path, { ...global, tab: key === "overview" ? undefined : key });
  // A drill-down opens the Request Register with the same scope, period and filters (brief §10).
  const drill: Drill = (view, changes = {}) => moduleHref(path, { ...global, tab: "register", view: view === "raised" ? undefined : view }, changes);
  const exportHref = (kind: string, format: "csv" | "xlsx") => moduleExportHref("approvals", carry, kind, format);
  // v1.109.0 (TD-108): IT also get the same list in the Report Centre (background, up to 50,000 rows).
  const reportHref = canExport ? reportCentreLinks("approvals", carry, await canUseReports(viewer)) : undefined;
  const exportKinds: Record<ApprovalTab, { kind: string; label: string }[]> = {
    overview: [],
    response: [{ kind: "steps", label: "Approval steps" }],
    waiting: [{ kind: "steps", label: "Approval steps" }],
    approvers: [{ kind: "approvers", label: "Approver performance" }],
    register: [{ kind: "register", label: "Request register" }],
  };

  const typeName = (id: string) => (id === "-1" ? "Custom approvals" : (choices.types.find((type) => String(type.id) === id)?.name ?? id));
  const chipList: (FilterChip | null)[] = [
    carried.type ? { key: "type", label: `Approval type: ${typeName(carried.type)}`, removeHref: href({ type: undefined, page: undefined }) } : null,
    carried.department ? { key: "department", label: `Raiser's department: ${carried.department === "none" ? "No department" : (choices.departments.find((item) => String(item.id) === carried.department)?.name ?? carried.department)}`, removeHref: href({ department: undefined, page: undefined }) } : null,
    // v1.113.0 (D-655): from the pending approvals matrix (Approval Management).
    carried.priority ? { key: "priority", label: `Priority: ${priorityLabel(carried.priority)}`, removeHref: href({ priority: undefined, page: undefined }) } : null,
    context.filter.status ? { key: "status", label: `Status now: ${STATUS_FILTER_LABEL[context.filter.status]}`, removeHref: href({ status: undefined, page: undefined }) } : null,
    context.filter.requesterId ? { key: "raiser", label: `Raised by: ${raiserName ?? "one person"}`, removeHref: href({ raiser: undefined, page: undefined }) } : null,
    context.filter.approverId ? { key: "approver", label: `Approver: ${filterChoices.approvers.find((person) => person.id === context.filter.approverId)?.name ?? "one approver"}`, removeHref: href({ approver: undefined, page: undefined }) } : null,
    context.filter.step ? { key: "step", label: `Step: ${context.filter.step}`, removeHref: href({ step: undefined, page: undefined }) } : null,
    context.filter.sla ? { key: "sla", label: `Response time: ${SLA_FILTER_LABEL[context.filter.sla]}`, removeHref: href({ sla: undefined, page: undefined }) } : null,
    context.filter.aging ? { key: "aging", label: `Open for: ${AGING_BUCKETS.find((bucket) => bucket.key === context.filter.aging)?.label}`, removeHref: href({ aging: undefined, page: undefined }) } : null,
    context.compare === "LAST_YEAR" ? { key: "compare", label: "Compared with: same period last year", removeHref: href({ compare: undefined }) } : null,
  ];
  const chips = chipList.filter((chip): chip is FilterChip => Boolean(chip));
  const activeCount = chips.length + (period.key !== "30d" ? 1 : 0);
  const resetHref = moduleHref(path, { scope: scope.kind, tab: tab === "overview" ? undefined : tab });
  const fields: FilterField[] = [
    { id: "af-compare", name: "compare", label: "Compare with", icon: "period", value: context.compare, options: [{ value: "PREVIOUS", label: period.key === "this_month" || period.key === "last_month" ? "Previous month" : "Previous period" }, { value: "LAST_YEAR", label: "Same period last year" }] },
    { id: "af-type", name: "type", label: "Approval type", icon: "form", all: "All types", value: carried.type ?? "", options: [{ value: "-1", label: "Custom approvals" }, ...choices.types.map((type) => ({ value: String(type.id), label: type.name }))] },
    // v1.113.0 (D-658): the department narrows in every scope; the field shows in the organisation scope or once one is chosen.
    ...(scope.kind === "ORGANISATION" || carried.department ? [{ id: "af-department", name: "department", label: "Raiser's department", icon: "department" as const, all: "All departments", value: carried.department ?? "", options: [...choices.departments.map((item) => ({ value: String(item.id), label: item.name })), { value: "none", label: "No department" }] }] : []),
    { id: "af-status", name: "status", label: "Status now", icon: "status", all: "Any", value: carried.status ?? "", options: Object.entries(STATUS_FILTER_LABEL).map(([value, label]) => ({ value, label })) },
    { id: "af-approver", name: "approver", label: "Approver", icon: "person", all: "Anyone", value: carried.approver ?? "", options: filterChoices.approvers.map((person) => ({ value: String(person.id), label: person.departmentName ? `${person.name} - ${person.loginId} (${person.departmentName})` : `${person.name} - ${person.loginId}` })) },
    { id: "af-step", name: "step", label: "Step", icon: "group", all: "Any", value: carried.step ?? "", options: filterChoices.steps.map((step) => ({ value: step, label: step })) },
    { id: "af-sla", name: "sla", label: "Response time", icon: "status", all: "Any", value: carried.sla ?? "", options: Object.entries(SLA_FILTER_LABEL).map(([value, label]) => ({ value, label })) },
    { id: "af-aging", name: "aging", label: "Open for", icon: "period", all: "Any age", value: carried.aging ?? "", options: AGING_BUCKETS.map((bucket) => ({ value: bucket.key, label: bucket.label })) },
  ];
  const periods = (Object.keys(PERIOD_LABEL) as PeriodKey[]).map((key) => ({ value: key, label: PERIOD_LABEL[key] }));
  const scopeChoices = scopes.filter((item) => item.kind !== "TASKS").map((item) => ({ value: item.kind, label: item.label }));
  const meta = BOARDS.find((item) => item.key === "approvals")!;
  // B07 (D-122) → v1.102.0: the DASHBOARD saved views, with every approval filter and the tab.
  const viewQuery = Object.fromEntries(Object.entries({ ...carried, tab: tab === "overview" ? undefined : tab, view: listPart.view }).filter((entry): entry is [string, string] => Boolean(entry[1])));

  return (
    <AnalyticsShell
      base={base}
      module="approvals"
      title="Approval Analytics"
      description={meta.what}
      meta={`${scope.label} · ${period.key === "custom" ? period.label : `${period.label}: ${formatDate(period.from)} – ${formatDate(period.to)}`} · compared with ${formatDate(previous.from)} – ${formatDate(previous.to)} · India time (UTC+5:30)`}
      refreshedAt={context.now}
      refreshHref={href({})}
      refreshNote="Live figures, worked out when the page opens. Raised counts by the date raised; approved, rejected and withdrawn by the closing date; decisions by the decision date; “now” figures ignore the period. Deleted requests are never counted."
      actions={
        <>
          <AnalyticsPicker boards={BOARDS.filter((item) => boards.includes(item.key) || soon.includes(item.key)).map((item) => ({ value: item.key, label: item.label, href: analyticsHref(base, { board: item.key, scope: scope.kind, period: query.period, from: query.from, to: query.to, compare: query.compare }), disabled: !boards.includes(item.key) }))} board="approvals" scope={scope.kind} compact />
          <Link href={`${base}/metrics#raised`} className="link text-label">
            How these are worked out
          </Link>
          <details className="relative" data-testid="saved-view-menu">
            <summary className="btn-secondary btn-compact cursor-pointer list-none">
              <Bookmark aria-hidden="true" className="h-4 w-4" /> Saved views{views.length ? ` (${views.length})` : ""}
            </summary>
            <div className="absolute right-0 z-popover mt-1 w-[min(22rem,calc(100vw-2rem))] space-y-3 rounded-md border border-line bg-surface p-3 shadow-lg">
              {views.length ? <SavedViews views={views.map((view) => ({ id: view.id, name: view.name, href: legacyAnalyticsHref(base, { board: "approvals", ...view.query }), mine: view.mine, shared: view.shared, isDefault: view.isDefault, ownerName: view.ownerName }))} /> : <p className="text-label text-ink-muted">No saved views yet.</p>}
              <SaveViewForm target="DASHBOARD" query={viewQuery} />
            </div>
          </details>
          {isAdmin && (
            <Link href="/admin/insights/reports" className="link text-label" data-testid="approval-reports-link">
              Reports and alerts
            </Link>
          )}
          {canExport && <ExportMenu items={exportKinds[tab]} href={exportHref} reportHref={reportHref} testid="approval-export-menu" />}
        </>
      }
      filters={
        <>
          <FilterToolbar
            id="approval-filters"
            label="Filter approval analytics"
            action={path}
            keep={{ tab: tab === "overview" ? undefined : tab, view: listPart.view, size: global.size, priority: carried.priority }}
            scopes={scopeChoices}
            scope={scope.kind}
            periods={periods}
            period={period.key}
            from={period.from}
            to={period.to}
            fields={fields}
            activeCount={activeCount}
            resetHref={resetHref}
            testid="approval-filter-bar"
            prefix="af"
          />
          <FilterChips chips={chips} resetHref={resetHref} />
        </>
      }
      tabs={<ModuleTabs label="Approval analytics sections" testid="approval-tabs" tabTestId={(key) => `approval-tab-${key}`} active={tab} tabs={APPROVAL_TABS.map((item) => ({ key: item.key, label: item.label, href: tabHref(item.key), icon: TAB_ICON[item.key] }))} />}
    >
      <div data-testid="approval-analytics" data-tab={tab}>
        <p className="mb-4 text-caption text-ink-muted">
          {scope.kind === "TEAM" ? `${TEAM_RULE} ` : ""}Requests and approval tasks are counted separately (a request can wait on several approvers). Decision and turnaround times are calendar time; response times (due, overdue, in time) are working hours and pause while a request is on hold.
        </p>
        {tab === "overview" && <Overview context={context} drill={drill} />}
        {tab === "response" && <Response context={context} drill={drill} />}
        {tab === "waiting" && <Waiting context={context} drill={drill} />}
        {tab === "approvers" && <Approvers context={context} drill={drill} exportLinks={canExport ? (format) => exportHref("approvers", format) : null} />}
        {tab === "register" && <RegisterTab context={context} href={href} path={path} carry={carry} />}
      </div>
    </AnalyticsShell>
  );
}

const Card = ChartFrame;
const againstOf = (context: ApprovalContext) => (context.compare === "LAST_YEAR" ? "same period last year" : context.period.key === "this_month" || context.period.key === "last_month" ? "previous month" : "previous period");
const cmp = (now: number | null, before: number | null, against: string) => (now !== null && before !== null ? { now, before, against } : undefined);

// --- Overview ----------------------------------------------------------------------------------
async function Overview({ context, drill }: { context: ApprovalContext; drill: Drill }) {
  const data = await loadOverview(context);
  const { kpis, kpisBefore, now, cohort, quality, qualityBefore } = data;
  const against = againstOf(context);
  const approvals = context.scope.kind === "APPROVALS";
  const trend = data.trend;
  const statusSlices: Slice[] = (["IN_PROGRESS", "ON_HOLD", "CHANGES_REQUIRED", "APPROVED", "REJECTED", "CANCELLED"] as const).map((status) => ({ key: status, label: STATUS_FILTER_LABEL[status], value: data.statusMix[status] ?? 0, colorVar: STATUS_COLOR[status]!, href: drill("raised", { status }) }));
  const onTime = share(kpis.onTimeDecisions, kpis.timedDecisions);
  const orgOnTime = data.orgKpis ? share(data.orgKpis.onTimeDecisions, data.orgKpis.timedDecisions) : null;
  return (
    <div className="space-y-5">
      <section aria-label="Requests in the period and now" className="grid grid-cols-2 gap-3 lg:grid-cols-5" data-testid="approval-kpis">
        <KpiTile metric="raised" icon={FilePlus2} tint="blue" label="Raised" value={count(kpis.raised)} href={drill("raised")} testid="kpi-raised" note="Submitted in the period" compare={{ now: kpis.raised, before: kpisBefore.raised, against }} />
        <KpiTile metric="approved" icon={CheckCircle2} tint="green" label="Approved" value={count(kpis.approved)} href={drill("approved")} testid="kpi-approved" note="Fully approved in the period" compare={{ now: kpis.approved, before: kpisBefore.approved, against }} />
        <KpiTile metric="rejected" icon={XCircle} tint="red" label="Rejected" value={count(kpis.rejected)} href={drill("rejected")} testid="kpi-rejected" note="Rejected in the period" compare={{ now: kpis.rejected, before: kpisBefore.rejected, against }} />
        <KpiTile metric="withdrawn" icon={Undo2} tint="amber" label="Withdrawn" value={count(kpis.withdrawn)} href={drill("withdrawn")} testid="kpi-withdrawn" note="Withdrawn by the requester in the period" compare={{ now: kpis.withdrawn, before: kpisBefore.withdrawn, against }} />
        <KpiTile metric="open_requests" icon={Hourglass} tint="amber" label="Open now" value={count(now.openRequests)} href={drill("open")} testid="kpi-open" note={`${now.paused} on hold · ${now.awaitingRequester} with the requester`} />
        <KpiTile metric="pending_requests" icon={Users} tint="blue" label="Waiting for approvers" value={count(now.pendingRequests)} href={drill("pending")} testid="kpi-waiting" note={`${count(now.pendingTasks)} outstanding approval task${now.pendingTasks === 1 ? "" : "s"}`} />
        <KpiTile metric="x_approval_completion" icon={Percent} tint="green" label="Completion rate" value={pct(cohort.completionRate)} href={drill("raised")} testid="kpi-completion" note={`${count(cohort.decided)} of ${count(cohort.raised - cohort.withdrawn)} raised in the period (not withdrawn) decided`} compare={cmp(cohort.completionRate, data.cohortBefore.completionRate, against)} />
        <KpiTile metric="avg_cycle_hours" icon={Clock3} tint="blue" label="Average turnaround" value={hoursText(kpis.avgCycleHours)} href={drill("decided")} testid="kpi-avg-turnaround" note="Raised → approved or rejected" compare={cmp(kpis.avgCycleHours, kpisBefore.avgCycleHours, against)} />
        <KpiTile metric="median_cycle_hours" icon={Gauge} tint="blue" label="Median turnaround" value={hoursText(quality.medianCycleHours)} href={drill("decided")} testid="kpi-median-turnaround" note="The typical request (middle value)" compare={cmp(quality.medianCycleHours, qualityBefore.medianCycleHours, against)} />
        <KpiTile metric="rework_rate" icon={RefreshCcw} tint="red" label="Rework rate" value={pct(quality.reworkRate)} href={drill("reworked")} testid="kpi-rework" note="Decided requests sent back at least once" compare={cmp(quality.reworkRate, qualityBefore.reworkRate, against)} />
      </section>

      <section aria-label="More measures" className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="approval-more">
        {approvals ? (
          <>
            <KpiTile metric="pending_tasks" icon={UserCheck} tint="blue" label="Waiting for you" value={count(now.pendingTasks)} href="/users/queue" note="Your outstanding approval tasks" />
            <KpiTile metric="overdue_tasks" icon={AlarmClock} tint="red" label="Your overdue tasks" value={count(now.overdueTasks)} href="/users/queue?filter=overdue" note="Past their response time" />
          </>
        ) : (
          <KpiTile metric="overdue_requests" icon={AlarmClock} tint="red" label="With an overdue task" value={count(now.overdueRequests)} href={drill("overdue")} testid="kpi-overdue" note={`${count(now.overdueTasks)} overdue task${now.overdueTasks === 1 ? "" : "s"} · ${now.blocked} blocked`} />
        )}
        <KpiTile metric="due_today" icon={Clock3} tint="amber" label="Task due today" value={count(data.due.dueToday)} href={drill("due_today")} testid="kpi-due-today" />
        <KpiTile metric="due_week" icon={Clock3} tint="blue" label="Task due in 7 days" value={count(data.due.dueWeek)} href={drill("due_week")} testid="kpi-due-week" />
        <KpiTile metric="sent_back" icon={Undo2} tint="amber" label="Sent back" value={count(kpis.sentBack)} href={drill("sent_back")} note="Send-backs in the period (the list shows each request once)" compare={{ now: kpis.sentBack, before: kpisBefore.sentBack, against }} />
        <KpiTile metric="approval_rate" icon={Percent} tint="green" label="Approval rate" value={pct(kpis.approvalRate)} href={drill("decided")} note="Approved ÷ (approved + rejected)" compare={cmp(kpis.approvalRate, kpisBefore.approvalRate, against)} />
        <KpiTile metric="first_pass_rate" icon={CheckCircle2} tint="green" label="Approved first time" value={pct(quality.firstPassRate)} href={drill("approved")} compare={cmp(quality.firstPassRate, qualityBefore.firstPassRate, against)} />
        <KpiTile metric="withdrawal_rate" icon={Undo2} tint="amber" label="Withdrawal rate" value={pct(quality.withdrawalRate)} href={drill("withdrawn")} compare={cmp(quality.withdrawalRate, qualityBefore.withdrawalRate, against)} />
        <KpiTile metric="amendments" icon={FilePlus2} tint="blue" label="Amendments raised" value={count(kpis.amendments)} note={`${kpis.budgetWarnings} budget warning${kpis.budgetWarnings === 1 ? "" : "s"} · ${kpis.duplicateOverrides} possible duplicate${kpis.duplicateOverrides === 1 ? "" : "s"} submitted anyway`} compare={{ now: kpis.amendments, before: kpisBefore.amendments, against }} />
        {data.stuck === "failed" ? <ErrorPanel message="Stuck requests couldn't be worked out just now. Reload to try again." /> : data.stuck && <KpiTile metric="stuck" icon={PauseCircle} tint="red" label="Needs attention" value={count(data.stuck.length)} href="/admin#attention" note="Open requests that can't move on their own" />}
      </section>

      {data.orgKpis && data.orgQuality && (
        <Card title={`${context.scope.label} compared with the whole organisation`} note="Rates and times only, for the same period and approval type." testid="approval-benchmark">
          <DataGrid
            caption="Compared with the whole organisation"
            columns={[{ label: "Measure" }, { label: context.scope.label, numeric: true }, { label: "Whole organisation", numeric: true }]}
            rows={[
              ["Approval rate", pct(kpis.approvalRate), pct(data.orgKpis.approvalRate)],
              ["Decided in time", pct(onTime), pct(orgOnTime)],
              ["Average turnaround", hoursText(kpis.avgCycleHours), hoursText(data.orgKpis.avgCycleHours)],
              ["Median turnaround", hoursText(quality.medianCycleHours), hoursText(data.orgQuality.medianCycleHours)],
              ["Approved first time", pct(quality.firstPassRate), pct(data.orgQuality.firstPassRate)],
            ].map(([label, mine, org]) => ({ key: label!, cells: [label, mine, org], sort: [label!, mine!, org!], search: label! }))}
            paged={false}
            searchable={false}
            minWidth="min-w-0"
            dense
          />
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card title="Approval funnel" note="The requests raised in the period: how many were decided (approved or rejected) and approved by now. Withdrawn and still open are shown beside. Each step opens its requests." testid="approval-funnel" state={cohort.raised ? { kind: "ready" } : { kind: "empty", text: "Nothing raised in this period." }}>
          <BarList
            title="Raised → decided → approved"
            rows={[
              { label: "Raised", value: cohort.raised, href: drill("raised") },
              { label: "Decided", value: cohort.decided, note: cohort.raised ? `${Math.round((cohort.decided / cohort.raised) * 100)}% of raised` : undefined },
              { label: "Approved", value: cohort.approved, href: cohort.approved ? drill("raised", { status: "APPROVED" }) : undefined, note: cohort.decided ? `${Math.round((cohort.approved / cohort.decided) * 100)}% of decided` : undefined },
              { label: "Still open", value: cohort.open },
              { label: "Withdrawn", value: cohort.withdrawn, href: cohort.withdrawn ? drill("raised", { status: "CANCELLED" }) : undefined },
            ]}
          />
        </Card>
        <Card title="Status distribution" note="The status now of the requests raised in the period. Each part opens its requests." testid="approval-status">
          <Donut title="Requests raised in the period, by status now" slices={statusSlices} centerLabel="Raised" />
        </Card>
        <Card title="By approval type" note="Requests raised in the period by approval type (top 25). Each type opens its requests." testid="approval-types">
          <BarList title="Raised by approval type" rows={data.byType.map((row) => ({ label: row.name, value: row.raised, href: row.id ? drill("raised", { type: String(row.id) }) : undefined, note: `${row.approved} approved · ${row.rejected} rejected · ${row.open} open · ${hoursText(row.avgCycleHours)} average` }))} empty="Nothing raised in this period." />
        </Card>
      </div>

      <LineChart
        title="Raised and decided over time"
        help="Raised by the date raised; approved and rejected by the closing date."
        labels={trend.points.map((point) => bucketLabel(point.key, trend.grain))}
        series={[
          { key: "raised", label: "Raised", colorVar: "--color-primary-600", marker: "circle" },
          { key: "approved", label: "Approved", colorVar: "--color-success-600", dash: "6 4", marker: "square" },
          { key: "rejected", label: "Rejected", colorVar: "--color-error-600", dash: "2 4", marker: "diamond" },
        ]}
        values={{ raised: trend.points.map((point) => point.raised), approved: trend.points.map((point) => point.approved), rejected: trend.points.map((point) => point.rejected) }}
      />

      {context.scope.kind === "ORGANISATION" ? (
        <Card title="Department-wise performance" note="Requests raised in the period by the raiser's department (their department now). Each count opens its requests." testid="approval-departments">
          <DataGrid
            caption="Requests by the raiser's department"
            columns={[{ label: "Department" }, { label: "Raised", numeric: true }, { label: "Approved", numeric: true }, { label: "Rejected", numeric: true }, { label: "Open", numeric: true }, { label: "Average turnaround", numeric: true }]}
            rows={data.byDepartment.map((row) => ({
              key: String(row.id ?? "none"),
              cells: [row.name, row.id ? <Link key="r" href={drill("raised", { department: String(row.id) })} className="link tabular-nums">{count(row.raised)}</Link> : count(row.raised), count(row.approved), count(row.rejected), count(row.open), hoursText(row.avgCycleHours)],
              sort: [row.name, row.raised, row.approved, row.rejected, row.open, row.avgCycleHours],
              search: row.name,
            }))}
            noun="departments"
            minWidth="auto"
          />
        </Card>
      ) : (
        <p className="text-caption text-ink-muted">Department-wise performance is shown in the Whole organisation scope (the IT team and the Super Admin).</p>
      )}
    </div>
  );
}

// --- Response Times ------------------------------------------------------------------------------
async function Response({ context, drill }: { context: ApprovalContext; drill: Drill }) {
  const data = await loadResponse(context);
  const { kpis, kpisBefore, times, sla, history } = data;
  const against = againstOf(context);
  const onTime = share(kpis.onTimeDecisions, kpis.timedDecisions);
  const onTimeBefore = share(kpisBefore.onTimeDecisions, kpisBefore.timedDecisions);
  const historyLabels = history.points.map((point) => bucketLabel(point.key, history.grain));
  return (
    <div className="space-y-5">
      <section aria-label="Response times" className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="approval-response-kpis">
        <KpiTile metric="avg_decision_hours" icon={Timer} tint="blue" label="Average decision time" value={hoursText(kpis.avgDecisionHours)} testid="kpi-avg-decision" note={`${count(kpis.decisions)} decisions in the period · calendar time`} compare={cmp(kpis.avgDecisionHours, kpisBefore.avgDecisionHours, against)} />
        <KpiTile metric="a_median_decision_hours" icon={Gauge} tint="blue" label="Median decision time" value={hoursText(times.medianHours)} testid="kpi-median-decision" note="The typical decision (middle value)" compare={cmp(times.medianHours, data.timesBefore.medianHours, against)} />
        <KpiTile metric="on_time_rate" icon={CheckCircle2} tint="green" label="Decided within SLA" value={pct(onTime)} testid="kpi-within-sla" note={kpis.timedDecisions ? `${kpis.onTimeDecisions} of ${kpis.timedDecisions} decisions on steps with a response time` : "No decisions on steps with a response time"} compare={cmp(onTime, onTimeBefore, against)} />
        <KpiTile metric="sla_status" icon={Hourglass} tint="amber" label="Approaching SLA now" value={count(sla.APPROACHING)} href={drill("pending", { sla: "APPROACHING" })} testid="kpi-approaching" note="Outstanding tasks with 75% of their response time used (the list shows their requests)" />
        <KpiTile metric="overdue_tasks" icon={AlarmClock} tint="red" label="Breached SLA now" value={count(sla.BREACHED)} href={drill("pending", { sla: "BREACHED" })} testid="kpi-breached" note="Outstanding tasks past their response time (the list shows their requests)" />
        <KpiTile metric="sla_status" icon={PauseCircle} tint="amber" label="Paused now" value={count(sla.PAUSED)} href={drill("paused", { sla: "PAUSED" })} testid="kpi-paused" note="Tasks on requests on hold: their response time is paused" />
        <KpiTile metric="a_hold_hours" icon={PauseCircle} tint="blue" label="Average time on hold" value={hoursText(data.holds.avgHours)} testid="kpi-hold" note={data.holds.holds ? `${count(data.holds.holds)} hold${data.holds.holds === 1 ? "" : "s"} ended in the period · ${hoursText(data.holds.totalHours)} in all` : "No hold ended in the period"} />
        <KpiTile metric="decisions" icon={UserCheck} tint="blue" label="Decisions made" value={count(kpis.decisions)} testid="kpi-decisions" compare={{ now: kpis.decisions, before: kpisBefore.decisions, against }} />
      </section>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title="Response-time distribution" note="Approval decisions made in the period, by the calendar time from the task reaching the approver to the decision." testid="approval-distribution" state={times.count ? { kind: "ready" } : { kind: "empty", text: "No decisions in this period." }}>
          <BarList title="Decisions by time taken" rows={DECISION_BANDS.map((band) => ({ label: band.label, value: times.bands[band.key] }))} />
        </Card>
        <StackedBar
          title="Response-time status"
          help="Outstanding tasks now, and tasks decided in the period. Approaching = 75% of the response time used. Response times are working hours and pause while on hold."
          parts={[
            { key: "WITHIN", label: SLA_LABEL.WITHIN, value: sla.WITHIN, colorVar: "--color-success-600", href: drill("pending", { sla: "WITHIN" }) },
            { key: "APPROACHING", label: SLA_LABEL.APPROACHING, value: sla.APPROACHING, colorVar: "--color-warning-600", href: drill("pending", { sla: "APPROACHING" }) },
            { key: "BREACHED", label: SLA_LABEL.BREACHED, value: sla.BREACHED, colorVar: "--color-error-600", href: drill("pending", { sla: "BREACHED" }) },
            { key: "PAUSED", label: SLA_LABEL.PAUSED, value: sla.PAUSED, colorVar: "--color-text-secondary", pattern: true, href: drill("paused", { sla: "PAUSED" }) },
            { key: "COMPLETED_WITHIN", label: SLA_LABEL.COMPLETED_WITHIN, value: sla.COMPLETED_WITHIN, colorVar: "--color-success-600", pattern: true },
            { key: "COMPLETED_AFTER", label: SLA_LABEL.COMPLETED_AFTER, value: sla.COMPLETED_AFTER, colorVar: "--color-error-600", pattern: true },
            { key: "NOT_CONFIGURED", label: SLA_LABEL.NOT_CONFIGURED, value: sla.NOT_CONFIGURED, colorVar: "--color-border-strong" },
          ]}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <BarList title="Approval ageing: open requests by age since raised" rows={AGING_BUCKETS.map((bucket) => ({ label: bucket.label, value: data.aging.sinceSubmission[bucket.key], href: data.aging.sinceSubmission[bucket.key] ? drill("open", { aging: bucket.key }) : undefined }))} empty="No open requests." />
        <BarList title="Outstanding tasks by time at the current step" rows={AGING_BUCKETS.map((bucket) => ({ label: bucket.label, value: data.aging.atCurrentStep[bucket.key] }))} empty="No outstanding tasks." />
      </div>

      {data.departments.length > 0 && (
        <Card title="Department-wise response" note="Approval decisions in the period by the raiser's department: average decision time (calendar) and the share decided within the response time." testid="approval-department-response">
          <DataGrid
            caption="Decisions by the raiser's department"
            columns={[{ label: "Department" }, { label: "Decisions", numeric: true }, { label: "Average decision time", numeric: true }, { label: "Decided in time", numeric: true }]}
            rows={data.departments.map((row) => ({ key: String(row.id ?? "none"), cells: [row.name, count(row.decisions), hoursText(row.avgHours), row.timed ? pct(row.onTimeRate) : "No response time"], sort: [row.name, row.decisions, row.avgHours, row.onTimeRate], search: row.name }))}
            noun="departments"
            minWidth="auto"
          />
        </Card>
      )}

      {data.steps.length > 0 && (
        <Card title="Step-wise response" note="Each step (top 25): outstanding tasks now, decisions in the period, the average time to decide and the share in time. Outstanding opens its requests." testid="approval-steps">
          <DataGrid
            caption="Response by step"
            columns={[{ label: "Approval type" }, { label: "Step" }, { label: "Outstanding now", numeric: true }, { label: "Decisions", numeric: true }, { label: "Average time at the step", numeric: true }, { label: "Decided in time", numeric: true }]}
            rows={data.steps.map((row) => ({
              key: `${row.workflow}|${row.step}`,
              cells: [row.workflow, row.step, row.pending ? <Link key="p" href={drill("pending", { step: row.step })} className="link tabular-nums">{count(row.pending)}</Link> : "0", count(row.decisions), hoursText(row.avgDecisionHours), row.onTimePercent === null ? "No response time" : pct(row.onTimePercent)],
              sort: [row.workflow, row.step, row.pending, row.decisions, row.avgDecisionHours, row.onTimePercent],
              search: `${row.workflow} ${row.step}`,
            }))}
            noun="steps"
            minWidth="min-w-[720px]"
          />
        </Card>
      )}

      <LineChart
        title="Decisions and response times passed"
        help="Approval decisions made, and tasks whose response time passed before a decision, in each day, week or month."
        empty="No decisions or passed response times in this period."
        labels={historyLabels}
        series={[
          { key: "approved", label: "Approved", colorVar: "--color-success-600", marker: "square" },
          { key: "rejected", label: "Rejected", colorVar: "--color-error-600", dash: "2 4", marker: "diamond" },
          { key: "sentBack", label: "Sent back", colorVar: "--color-warning-600", dash: "6 4", marker: "circle" },
          { key: "breaches", label: "Response time passed", colorVar: "--color-text-secondary", dash: "1 3", marker: "circle" },
        ]}
        values={{ approved: history.points.map((point) => point.approved), rejected: history.points.map((point) => point.rejected), sentBack: history.points.map((point) => point.sentBack), breaches: history.points.map((point) => point.breaches) }}
      />
    </div>
  );
}

// --- Where Requests Wait ---------------------------------------------------------------------------
async function Waiting({ context, drill }: { context: ApprovalContext; drill: Drill }) {
  const data = await loadWaiting(context);
  const departmentId = (name: string) => context.choices.departments.find((department) => department.name === name)?.id ?? null;
  const org = context.scope.kind === "ORGANISATION";
  const bottleneck = [...data.steps].sort((a, b) => b.pending - a.pending)[0];
  return (
    <div className="space-y-5">
      <section aria-label="Waiting now" className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="approval-waiting-kpis">
        <KpiTile metric="pending_requests" icon={Users} tint="blue" label="Requests waiting" value={count(data.now.pendingRequests)} href={drill("pending")} testid="kpi-waiting" note="Waiting for approvers now" />
        <KpiTile metric="pending_tasks" icon={UserCheck} tint="blue" label="Outstanding tasks" value={count(data.now.pendingTasks)} href={drill("pending")} note="One request can wait on several approvers" />
        <KpiTile metric="overdue_tasks" icon={AlarmClock} tint="red" label="Overdue tasks" value={count(data.now.overdueTasks)} href={drill("overdue")} note={`On ${count(data.now.overdueRequests)} request${data.now.overdueRequests === 1 ? "" : "s"}`} />
        <KpiTile metric="blocked" icon={PauseCircle} tint="red" label="Blocked" value={count(data.now.blocked)} note={bottleneck && bottleneck.pending ? `Biggest bottleneck: ${bottleneck.step} (${bottleneck.pending})` : "No bottleneck now"} />
      </section>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {data.steps.length > 0 ? (
          <BarList title="Current bottlenecks: outstanding tasks by step" rows={[...data.steps].filter((row) => row.pending > 0).sort((a, b) => b.pending - a.pending).map((row) => ({ label: `${row.workflow} · ${row.step}`, value: row.pending, href: drill("pending", { step: row.step }), note: `${hoursText(row.avgDecisionHours)} average at the step · ${row.decisions} decided in the period` }))} empty="Nothing is waiting right now." />
        ) : (
          <p className="card px-4 py-3 text-label text-ink-muted">Steps are shown for My approvals, My team, My department and Whole organisation.</p>
        )}
        <BarList title="Ageing: outstanding tasks by time at the current step" rows={AGING_BUCKETS.map((bucket) => ({ label: bucket.label, value: data.aging.atCurrentStep[bucket.key] }))} empty="No outstanding tasks." />
      </div>

      {data.byDepartment.length > 0 && (
        <BarList title="Waiting by the raiser's department (outstanding tasks)" rows={data.byDepartment.map((row) => {
          const id = departmentId(row.name);
          return { label: row.name, value: row.tasks, href: org && id ? drill("pending", { department: String(id) }) : undefined };
        })} />
      )}

      {data.heatmap && (
        <Heatmap
          title="Where tasks wait, by department and step"
          help="Outstanding tasks now, by the raiser's department and the step. Darker means more; every cell shows its number."
          rows={data.heatmap.departments}
          columns={data.heatmap.steps}
          cells={data.heatmap.cells}
          cellHref={(department, step) => {
            const id = departmentId(department);
            return drill("pending", { step, ...(org && id ? { department: String(id) } : {}) });
          }}
        />
      )}

      <Card title="Longest waiting requests" note="The ten requests waiting for approvers the longest (since raised). View all opens the full list, oldest first." testid="approval-longest" action={<Link href={drill("pending", { sort: "ageing", dir: "desc" })} className="link text-label">View all</Link>}>
        <DataGrid
          caption="Longest waiting requests"
          columns={[{ label: "Request" }, { label: "Approval type" }, { label: "Raised by" }, { label: "Current step" }, { label: "Current approver" }, { label: "Waiting (days)", numeric: true }]}
          rows={data.longest.rows.map((row) => ({
            key: String(row.id),
            cells: [<RequestLink key="r" row={row} />, row.workflowName, row.requesterName, row.currentStep ?? "—", row.currentApprovers ?? "—", days(row.ageHours)],
            sort: [row.requestNo, row.workflowName, row.requesterName, row.currentStep, row.currentApprovers, row.ageHours],
            search: `${row.requestNo} ${row.title} ${row.requesterName}`,
          }))}
          paged={false}
          searchable={false}
          noun="requests"
          minWidth="min-w-[720px]"
        />
      </Card>
    </div>
  );
}

// --- Approver Performance -----------------------------------------------------------------------------
async function Approvers({ context, drill, exportLinks }: { context: ApprovalContext; drill: Drill; exportLinks: ((format: "csv" | "xlsx") => string) | null }) {
  if (context.scope.kind === "MINE" || context.scope.kind === "TASKS") {
    return <p className="card px-4 py-3 text-label text-ink-muted" data-testid="approver-scope-note">Approver performance is shown for My approvals (your own row), My team, My department and Whole organisation. Choose one of those in Scope.</p>;
  }
  const data = await loadApprovers(context);
  const { rows } = data.performance;
  const history = data.history;
  const link = (value: number, view: ApprovalView, approver: number, className = "") =>
    value > 0 ? (
      <span>
        <Link href={drill(view, { approver: String(approver) })} className={`link tabular-nums ${className}`}>
          {count(value)}
        </Link>
      </span>
    ) : (
      <span className="tabular-nums">0</span>
    );
  const gridRows: GridRow[] = rows.map((row) => ({
    key: String(row.id),
    cells: [row.name, row.department ?? "No department", count(row.decisions), count(row.approved), count(row.rejected), count(row.sentBack), link(row.pending, "pending", row.id), link(row.overdue, "overdue", row.id, "font-semibold text-danger-600"), hoursText(row.avgHours), hoursText(row.medianHours), row.timed ? pct(row.onTimeRate) : "No response time"],
    sort: [row.name, row.department, row.decisions, row.approved, row.rejected, row.sentBack, row.pending, row.overdue, row.avgHours, row.medianHours, row.onTimeRate],
    search: `${row.name} ${row.department ?? ""}`,
  }));
  return (
    <div className="space-y-5">
      <Card title="Approver performance" note="Each approver with a decision in the period or a task waiting now. Decisions: approve, reject, send back (by decision date). Pending and overdue: now. Times: calendar hours from the task reaching the approver to the decision. Decided in time: decisions by the due time ÷ decisions on steps with a response time (working hours). A workload and speed indicator, not a quality score." action={<ExportLinks links={exportLinks} />} testid="approver-performance">
        {data.performance.truncated && <p className="mb-2 text-caption text-ink-muted">The 500 approvers with the most decisions are shown; narrow the filters for the rest.</p>}
        <DataGrid
          caption="Approver performance"
          columns={[{ label: "Approver" }, { label: "Department" }, ...["Decisions", "Approved", "Rejected", "Sent back", "Pending", "Overdue", "Average decision time", "Median decision time", "SLA compliance"].map((label) => ({ label, numeric: true }))]}
          rows={gridRows}
          noun="approvers"
          defaultSize={25}
          minWidth="min-w-[1100px]"
          testid="approver-table"
        />
      </Card>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title="Approver ranking: decisions" note="Approvers by the decisions they made in the period (top 15). Volume only, not a measure of quality." testid="approver-ranking">
          <StackedRows
            title="Decisions by approver"
            rows={rows.filter((row) => row.decisions > 0).slice(0, 15).map((row) => ({ label: row.name, values: { approved: row.approved, rejected: row.rejected, sentBack: row.sentBack } }))}
            parts={[
              { key: "approved", label: "Approved", colorVar: "--color-success-600" },
              { key: "rejected", label: "Rejected", colorVar: "--color-error-600" },
              { key: "sentBack", label: "Sent back", colorVar: "--color-warning-600" },
            ]}
            limit={15}
          />
        </Card>
        <BarList title="Approver workload (outstanding tasks now)" rows={data.load.filter((row) => row.pending > 0).map((row) => ({ label: row.name, value: row.pending, href: drill("pending", { approver: String(row.id) }), note: `${row.overdue} overdue · ${row.decided} decided · ${hoursText(row.avgDecisionHours)} average` }))} empty="Nothing is waiting right now." />
      </div>
      <LineChart
        title="Decisions over time"
        help="Approval decisions made in each day, week or month."
        empty="No decisions in this period."
        labels={history.points.map((point) => bucketLabel(point.key, history.grain))}
        series={[
          { key: "approved", label: "Approved", colorVar: "--color-success-600", marker: "square" },
          { key: "rejected", label: "Rejected", colorVar: "--color-error-600", dash: "2 4", marker: "diamond" },
          { key: "sentBack", label: "Sent back", colorVar: "--color-warning-600", dash: "6 4", marker: "circle" },
        ]}
        values={{ approved: history.points.map((point) => point.approved), rejected: history.points.map((point) => point.rejected), sentBack: history.points.map((point) => point.sentBack) }}
      />
    </div>
  );
}

// --- Request Register --------------------------------------------------------------------------------------
async function RegisterTab({ context, href, path, carry }: { context: ApprovalContext; href: (changes: Query) => string; path: string; carry: Query }) {
  const { query } = context;
  const data = await loadRegister(context);
  const searchKeep = Object.entries(carry).filter(([name]) => name !== "q" && name !== "page").filter((entry): entry is [string, string] => Boolean(entry[1]));
  const periodBound = PERIOD_VIEWS.includes(query.view);
  return (
    <Card title={`Request register: ${APPROVAL_VIEW_LABEL[query.view]}`} testid="approval-register" note="Server-side pages: every matching request, no row limit. Period lists use the date in their name; “now” lists ignore the period. Current step, approver and step due are the outstanding tasks of open requests. Ageing: days since raised (for closed requests, raised to closed). Each row opens the request.">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Which requests" className="flex flex-wrap gap-1.5">
          {APPROVAL_VIEW_KEYS.map((view) => (
            <Link key={view} href={href({ view: view === "raised" ? undefined : view, page: undefined })} aria-current={query.view === view ? "page" : undefined} className={`rounded-full border px-3 py-1 text-label ${query.view === view ? "border-primary-600 bg-primary-50 font-semibold text-primary-700" : "border-line text-ink-muted hover:bg-surface-muted"}`} data-testid="register-view">
              {APPROVAL_VIEW_LABEL[view]}
            </Link>
          ))}
        </nav>
        <form method="get" action={path} role="search" aria-label="Search the register" className="flex w-full max-w-sm items-center gap-2">
          {searchKeep.map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <label htmlFor="register-q" className="sr-only">
            Search requests
          </label>
          <input id="register-q" name="q" type="search" defaultValue={query.q} maxLength={100} placeholder="Request number, title or raiser" className="field-input field-compact" data-testid="register-search" />
          <button type="submit" className="btn-secondary btn-compact whitespace-nowrap">
            Search
          </button>
        </form>
      </div>
      <p className="mb-2 text-caption text-ink-muted" role="status" data-testid="register-total">
        {count(data.page.total)} request{data.page.total === 1 ? "" : "s"} · {periodBound ? `${context.period.label} (${formatDate(context.period.from)} – ${formatDate(context.period.to)})` : "right now"}
        {query.view === "sent_back" ? " · a request sent back twice is listed once" : ""}
      </p>
      {data.page.total > EXPORT_MAX_ROWS && (
        <p className="mb-2 text-caption text-ink-muted" data-testid="register-background-note">
          A download from here stops at {count(EXPORT_MAX_ROWS)} rows. For more, open{" "}
          {/* v1.109.0 (TD-079 closed): the same register, with these filters, in the Report Centre. */}
          <Link href={reportCentreHref("approval_register", carry)} className="link">
            Report Centre → Request register (Approval Analytics)
          </Link>{" "}
          (a background file of up to 50,000 rows with these filters; IT and Super Admin).
        </p>
      )}
      <ServerRegister
        rows={data.rows}
        rowKey={(row) => row.id}
        page={data.page}
        columns={APPROVAL_REGISTER_SORTS.map((key) => registerColumn(key))}
        sort={query.sort}
        dir={query.dir}
        size={query.size}
        searched={Boolean(query.q)}
        href={href}
        noun="requests"
        minWidth="min-w-[1280px]"
        testid="approval-register-table"
      />
    </Card>
  );
}

function RequestLink({ row }: { row: ApprovalRegisterRow }) {
  return (
    <Link href={`/users/requests/${row.id}`} className="link whitespace-nowrap font-medium">
      {row.requestNo}
    </Link>
  );
}

const COLUMN_LABEL: Record<ApprovalRegisterSort, string> = {
  request: "Request",
  title: "Title",
  type: "Approval type",
  raiser: "Raised by",
  department: "Department",
  raised: "Raised",
  status: "Status",
  approver: "Current approver",
  step: "Current step",
  ageing: "Ageing (days)",
  due: "Current step due",
  closed: "Closed",
};

function registerColumn(key: ApprovalRegisterSort): RegisterColumn<ApprovalRegisterRow> {
  const cell = (row: ApprovalRegisterRow): React.ReactNode => {
    switch (key) {
      case "request":
        return <RequestLink row={row} />;
      case "title":
        return (
          <Link href={`/users/requests/${row.id}`} className="link">
            {row.title}
          </Link>
        );
      case "type":
        return row.workflowName;
      case "raiser":
        return row.requesterName;
      case "department":
        return row.departmentName ?? "No department";
      case "raised":
        return day(row.submittedAt);
      case "status":
        return <RequestStatusPill status={row.status as InstanceStatus} />;
      case "approver":
        return row.currentApprovers ?? "—";
      case "step":
        return row.currentStep ?? "—";
      case "ageing":
        return <span className="tabular-nums">{days(row.ageHours)}</span>;
      case "due":
        return day(row.stepDueAt);
      case "closed":
        return day(row.closedAt);
    }
  };
  return { key, label: COLUMN_LABEL[key], numeric: key === "ageing", cardTitle: key === "title", className: key === "ageing" ? "text-right" : key === "title" ? "min-w-[14rem]" : "", cell };
}
