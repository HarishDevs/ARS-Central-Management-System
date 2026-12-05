import { formatDate, formatMonth } from "@/lib/format/date";
import { reportCentreLinks } from "@/server/reports/register-reports";
import Link from "next/link";
import { Activity, Archive, BarChart3, CheckCircle2, ClipboardList, Clock, Gauge, Hourglass, LayoutDashboard, RefreshCcw, Star, Ticket, Timer, Zap } from "lucide-react";
import { AnalyticsPicker } from "@/features/analytics/AnalyticsPicker";
import { TicketPriorityBadge, TicketStatusBadge } from "@/features/tickets/TicketParts";
import { DataGrid, type GridRow } from "@/features/analytics/grid/DataGrid";
import { ServerRegister, type RegisterColumn } from "@/features/analytics/grid/ServerRegister";
import { TicketFilterBar } from "@/features/analytics/tickets/TicketFilterBar";
import { Donut, GroupedBars, StackedRows, type Slice } from "@/features/analytics/charts/Composition";
import { ChartFrame } from "@/features/analytics/charts/ChartFrame";
import { KpiTile } from "@/features/analytics/kpi/KpiTile";
import { BackgroundExportForm } from "@/features/analytics/ReportForms";
import { canUseReports } from "@/server/settings/features";
import { AnalyticsShell } from "@/features/analytics/shell/AnalyticsShell";
import { ModuleTabs } from "@/features/analytics/shell/ModuleTabs";
import { FilterChips, type FilterChip } from "@/features/analytics/shell/FilterChips";
import { ExportLinks, ExportMenu, exportHref as moduleExportHref } from "@/features/analytics/shell/ExportMenu";
import { SavedViewMenu } from "@/features/analytics/shell/SavedViewMenu";
import { BOARDS, type BoardKey } from "@/server/analytics/center";
import { PERIOD_LABEL, type PeriodKey } from "@/server/analytics/periods";
import type { Viewer } from "@/server/analytics/scope";
import { analyticsHref } from "@/server/analytics/core/legacy";
import { modulePath, type AnalyticsBase } from "@/server/analytics/core/registry";
import { cleanViewQuery, viewTarget } from "@/server/analytics/core/views";
import { TICKET_QUERY_SPEC } from "@/server/analytics/modules/tickets/spec";
import type { AnalyticsView } from "@/lib/db/repositories/analytics-views.repository";
import { TICKET_PRIORITIES, TICKET_PRIORITY_LABEL } from "@/server/modules/settings";
import { TICKET_STATUSES, TICKET_STATUS_LABEL, type TicketStatus } from "@/server/tickets/rules";
import { ticketScopeText } from "@/server/tickets/analytics-scope";
import { TimeAnalysisTab } from "@/features/analytics/modules/tickets/TimeAnalysis";
import { TIME_PARAMS } from "@/server/analytics/modules/tickets/time";
import { effectiveGroup, loadChoices, loadLive, loadOverview, loadPerformance, loadRegister, loadStatus, ticketBoardContext, type RegisterPage, type TicketBoardContext } from "@/server/analytics/modules/tickets/data";
import {
  ANALYSE_LABEL,
  GROUP_KEYS,
  GROUP_LABEL,
  NA,
  REGISTER_VIEW_LABEL,
  TICKET_TABS,
  ageingDays,
  boardHref,
  durationText,
  groupFilter,
  rateText,
  ratingText,
  type Figures,
  type GroupKey,
  type RegisterSortKey,
  type RegisterViewKey,
  type StatusGroupRow,
  type TicketTab,
} from "@/server/tickets/analytics-board";

// v1.56.0 (D-334) → v1.99.0 (D-506..D-518, owner's Ticket Analytics brief of
// 1 Dec 2026 and mockups 99–105): the Tickets board of Analytics, in five tabs
// (Overview, Status by Department, Performance Analysis, Live Operations,
// Ticket Register) under one filter bar. The scope at the top decides which
// tickets count (server/tickets/analytics-scope.ts, unchanged rules); the
// figures keep their v1.98.0 formulas (server/tickets/analytics-board.ts).
// Everything the board shows is in the address: tab, filters, Group by,
// search, sort, page and page size. Only the active tab's data is loaded.
// v1.101.0 (D-533, D-537): the first module on the shared Analytics foundation,
// at /users/analytics/tickets (and the Admin mirror): AnalyticsShell (breadcrumb,
// header, actions, refresh stamp), the shared FilterToolbar with chips,
// ModuleTabs, KpiTile (direction from the metric dictionary), ChartFrame,
// DataGrid / ServerRegister, the shared Export menu and saved views. The
// numbers are unchanged (tests/integration/v1101-ticket-parity.int.test.ts).
type Query = Record<string, string | undefined>;

const TICKET_PERIODS: PeriodKey[] = ["this_month", "last_month", "7d", "30d", "90d", "this_quarter", "this_year", "custom"];
const TAB_ICON: Record<TicketTab, typeof LayoutDashboard> = { overview: LayoutDashboard, status: BarChart3, performance: Gauge, live: Activity, register: ClipboardList, time: Clock };
const STATUS_COLOR: Record<Exclude<TicketStatus, "CLOSED">, string> = {
  NEW: "--color-chart-1",
  ASSIGNED: "--color-chart-7",
  IN_PROGRESS: "--color-chart-4",
  AWAITING_CONFIRMATION: "--color-chart-3",
  REOPENED: "--color-chart-5",
};
const TIMELY_PARTS = [
  { key: "onTime", label: "On time", colorVar: "--color-success-600" },
  { key: "delay", label: "Delay", colorVar: "--color-warning-600" },
  { key: "overdue", label: "Overdue", colorVar: "--color-error-600" },
  { key: "notDue", label: "Not due", colorVar: "--color-border-strong" },
];
const TIMELY_LABEL = { ON_TIME: "On time", DELAY: "Delay", OVERDUE: "Overdue (due passed)", NOT_DUE: "Not due" } as const;
const day = (value: Date | string | null) => formatDate(value, { empty: "—" });
const count = (value: number) => value.toLocaleString("en-IN");

export async function TicketAnalytics({ base, boards, soon, query, viewer, canExport, views }: { base: AnalyticsBase; boards: readonly BoardKey[]; soon: readonly BoardKey[]; query: Query; viewer: Viewer; canExport: boolean; views: AnalyticsView[] }) {
  const context = await ticketBoardContext(viewer, { ...query, scope: query.scope ?? (base === "/admin/insights/analytics" ? "ORGANISATION" : undefined) });
  const { scope, scopes, period, previous, query: tq } = context;
  const choices = await loadChoices(context);
  const tab = tq.tab;
  const path = modulePath(base, "tickets");

  // The address: the module-wide part (kept by every link), then the list part.
  const global: Query = {
    scope: scope.kind,
    period: period.key,
    from: period.key === "custom" ? period.from : undefined,
    to: period.key === "custom" ? period.to : undefined,
    compare: context.compare === "LAST_YEAR" ? "LAST_YEAR" : undefined,
    cat: tq.categoryId ? String(tq.categoryId) : undefined,
    form: tq.typeId ? String(tq.typeId) : undefined,
    dept: tq.departmentId === null ? undefined : String(tq.departmentId),
    prio: tq.priority ?? undefined,
    group: tq.group ?? undefined,
    size: tq.size !== 10 ? String(tq.size) : undefined,
  };
  const listPart: Query = {
    view: tab === "register" && tq.view !== "raised" ? tq.view : undefined,
    assignee: tq.assigneeId === null ? undefined : String(tq.assigneeId),
    requester: tq.requesterId ? String(tq.requesterId) : undefined,
    tstatus: tq.status ?? undefined,
    timely: tq.timeliness ?? undefined,
    q: tq.q || undefined,
    sort: tq.sort ?? undefined,
    dir: tq.sort && tq.dir === "desc" ? "desc" : undefined,
  };
  // v1.112.0 (D-649): Time Analysis keeps its own drill keys (tview, tband, wd, hr, hb, tsort) in the address too.
  const timePart: Query = tab === "time" ? Object.fromEntries(TIME_PARAMS.map((name) => [name, query[name] || undefined])) : {};
  const carry: Query = { ...global, tab: tab === "overview" ? undefined : tab, ...listPart, ...timePart };
  const href = (changes: Query) => boardHref(path, carry, changes);
  const tabHref = (key: TicketTab) => boardHref(path, { ...global, tab: key === "overview" ? undefined : key }, {});
  // A drill-down opens the Register with the same scope, period and filters (D-513).
  const drill = (view: RegisterViewKey, changes: Query = {}) => boardHref(path, { ...global, tab: "register", view: view === "raised" ? undefined : view }, changes);
  const exportHref = (kind: string, format: "csv" | "xlsx") => moduleExportHref("tickets", carry, kind, format);
  // v1.109.0 (TD-108): IT also get the same list in the Report Centre (background, up to 50,000 rows).
  const reportHref = canExport ? reportCentreLinks("tickets", carry, await canUseReports(viewer)) : undefined;
  const exportKinds: Record<TicketTab, { kind: string; label: string }[]> = {
    overview: [{ kind: "overdue", label: "Overdue tickets" }],
    status: [{ kind: "status", label: "Status table" }],
    performance: [{ kind: "performance", label: "Performance table" }],
    live: [
      { kind: "assignees", label: "Assignees" },
      { kind: "overdue", label: "Overdue tickets" },
    ],
    register: [{ kind: "register", label: "Ticket register" }],
    time: [
      { kind: "time_register", label: "Time register" },
      { kind: "time_employees", label: "Time by employee" },
      { kind: "time_departments", label: "Time by department" },
      { kind: "time_categories", label: "Time by ticket type" },
      { kind: "time_priorities", label: "Priority analysis" },
    ],
  };

  const activeCount = [tq.categoryId, tq.typeId, tq.departmentId !== null ? 1 : null, tq.priority, tq.group, period.key !== "this_month" ? 1 : null, (tab === "register" || tab === "time") && tq.assigneeId !== null ? 1 : null, tab === "register" && tq.status ? 1 : null].filter(Boolean).length;
  const groupTab = tab === "performance" ? "performance" : "status";
  const groupChoices = tab === "live" || tab === "register" || tab === "time" ? null : GROUP_KEYS.map((key) => ({ value: key, label: (tab === "performance" ? ANALYSE_LABEL : GROUP_LABEL)[key] }));
  const periods = [...TICKET_PERIODS, ...((TICKET_PERIODS as string[]).includes(period.key) ? [] : [period.key])].map((key) => ({ value: key, label: PERIOD_LABEL[key] }));
  const meta = BOARDS.find((item) => item.key === "tickets")!;
  const now = context.now;
  const resetHref = boardHref(path, { tab: tab === "overview" ? undefined : tab }, {});
  // The filters in use, as chips; each removes its own filter (back to page 1).
  const nameOf = (list: { id: number; name: string }[], id: number | null) => list.find((item) => item.id === id)?.name ?? String(id);
  const chipList: (FilterChip | false | null | 0 | undefined)[] = [
    tq.categoryId ? { key: "cat", label: `Category: ${nameOf(choices.categories, tq.categoryId)}`, removeHref: href({ cat: undefined, form: undefined, page: undefined }) } : null,
    tq.typeId ? { key: "form", label: `Ticket form: ${nameOf(choices.forms, tq.typeId)}`, removeHref: href({ form: undefined, page: undefined }) } : null,
    tq.departmentId !== null ? { key: "dept", label: `Department: ${tq.departmentId === 0 ? "No department" : nameOf(choices.departments, tq.departmentId)}`, removeHref: href({ dept: undefined, page: undefined }) } : null,
    tq.priority ? { key: "prio", label: `Priority: ${TICKET_PRIORITY_LABEL[tq.priority]}`, removeHref: href({ prio: undefined, page: undefined }) } : null,
    tq.group ? { key: "group", label: `${tab === "performance" ? "Analyse by" : "Group by"}: ${(tab === "performance" ? ANALYSE_LABEL : GROUP_LABEL)[tq.group]}`, removeHref: href({ group: undefined }) } : null,
    (tab === "register" || tab === "time") && tq.assigneeId !== null ? { key: "assignee", label: `${tab === "time" ? "IT employee" : "Assignee"}: ${tq.assigneeId === 0 ? "Not assigned" : nameOf(choices.assignees, tq.assigneeId)}`, removeHref: href({ assignee: undefined, page: undefined }) } : null,
    tab === "register" && tq.status ? { key: "tstatus", label: `Status: ${TICKET_STATUS_LABEL[tq.status]}`, removeHref: href({ tstatus: undefined, page: undefined }) } : null,
    tab === "register" && tq.timeliness ? { key: "timely", label: `Timeliness: ${TIMELY_LABEL[tq.timeliness]}`, removeHref: href({ timely: undefined, page: undefined }) } : null,
  ];
  const chips = chipList.filter((chip): chip is FilterChip => Boolean(chip));
  const viewQuery = cleanViewQuery({ ...carry }, TICKET_QUERY_SPEC);

  return (
    <AnalyticsShell
      base={base}
      module="tickets"
      title="Ticket Analytics"
      description={meta.what}
      meta={`${scope.label} · ${period.key === "custom" ? period.label : `${period.label}: ${formatDate(period.from)} – ${formatDate(period.to)}`} · compared with ${formatDate(previous.from)} – ${formatDate(previous.to)} · India time (UTC+5:30)`}
      refreshedAt={now}
      refreshHref={href({})}
      refreshNote="Figures are worked out when the page opens. Period figures use each ticket's raised date (Twelve months: the raised month and the month IT completed it); now figures ignore the period."
      actions={
        <>
          <AnalyticsPicker boards={BOARDS.filter((item) => boards.includes(item.key) || soon.includes(item.key)).map((item) => ({ value: item.key, label: item.label, href: analyticsHref(base, { board: item.key, scope: scope.kind, period: query.period, from: query.from, to: query.to, compare: query.compare }), disabled: !boards.includes(item.key) }))} board="tickets" scope={scope.kind} compact />
          <Link href={`${base}/metrics#k_raised`} className="link text-label">
            How these are worked out
          </Link>
          <SavedViewMenu target={viewTarget("tickets")} views={views} hrefOf={(saved) => boardHref(path, saved, {})} query={viewQuery} />
          {canExport && <ExportMenu items={exportKinds[tab]} href={exportHref} reportHref={reportHref} testid="ticket-export-menu" />}
        </>
      }
      filters={
        <>
          <TicketFilterBar
            action={path}
            keep={{ tab: tab === "overview" ? undefined : tab, view: listPart.view, compare: global.compare, size: global.size }}
            scopes={ticketScopeChoices(scopes, scope.kind)}
            scope={scope.kind}
            periods={periods}
            period={period.key}
            from={period.from}
            to={period.to}
            categories={choices.categories.map((item) => ({ value: String(item.id), label: item.name }))}
            forms={choices.forms.map((item) => ({ value: String(item.id), label: item.name, categoryId: String(item.categoryId) }))}
            departments={[{ value: "0", label: "No department" }, ...choices.departments.map((item) => ({ value: String(item.id), label: item.name }))]}
            priorities={TICKET_PRIORITIES.map((key) => ({ value: key, label: TICKET_PRIORITY_LABEL[key] }))}
            groups={groupChoices}
            groupLabel={tab === "performance" ? "Analyse by" : "Group by"}
            assignees={tab === "register" || tab === "time" ? choices.assignees.map((item) => ({ value: String(item.id), label: item.name })) : null}
            statuses={tab === "register" ? TICKET_STATUSES.map((key) => ({ value: key, label: TICKET_STATUS_LABEL[key] })) : null}
            values={{ cat: global.cat ?? "", form: global.form ?? "", dept: global.dept ?? "", prio: global.prio ?? "", group: effectiveGroup(tq, groupTab), assignee: listPart.assignee ?? "", tstatus: listPart.tstatus ?? "" }}
            activeCount={activeCount}
            resetHref={resetHref}
            assigneeLabel={tab === "time" ? "IT employee" : undefined}
          />
          <FilterChips chips={chips} resetHref={resetHref} />
        </>
      }
      tabs={<ModuleTabs label="Ticket analytics sections" testid="ticket-tabs" tabTestId={(key) => `ticket-tab-${key}`} active={tab} tabs={TICKET_TABS.map((item) => ({ key: item.key, label: item.label, href: tabHref(item.key), icon: TAB_ICON[item.key] }))} />}
    >
      <div data-testid="ticket-analytics" data-tab={tab}>
        <p className="mb-4 text-caption text-ink-muted">
          {ticketScopeText(context.ticketScope.all, scope.kind)} Period figures count tickets raised in the period; “now” figures ignore the period. First response and Resolution are calendar time.
        </p>
        {tab === "overview" && <Overview context={context} drill={drill} tabHref={tabHref} />}
        {tab === "status" && <StatusTab context={context} drill={drill} exportLinks={canExport ? (format) => exportHref("status", format) : null} />}
        {tab === "performance" && <PerformanceTab context={context} drill={drill} exportLinks={canExport ? (format) => exportHref("performance", format) : null} />}
        {tab === "live" && <LiveTab context={context} href={href} drill={drill} />}
        {tab === "register" && <RegisterTab context={context} href={href} carry={carry} path={path} viewer={viewer} />}
        {tab === "time" && <TimeAnalysisTab context={context} raw={query} path={path} base={{ ...global, tab: "time", assignee: listPart.assignee }} canExport={canExport} exportHref={exportHref} />}
      </div>
    </AnalyticsShell>
  );
}

// For tickets, My requests, My approvals and My tasks are the same scope (Me: raised by or
// assigned to me), so the bar offers one "Me" (the one in use, else My requests).
function ticketScopeChoices(scopes: { kind: string; label: string }[], current: string) {
  const me = ["MINE", "APPROVALS", "TASKS"];
  const meKind = me.includes(current) ? current : (scopes.find((item) => me.includes(item.kind))?.kind ?? "MINE");
  const order = ["ORGANISATION", "DEPARTMENT", "TEAM"];
  return [
    ...order.flatMap((kind) => scopes.filter((item) => item.kind === kind)).map((item) => ({ value: item.kind, label: item.kind === "ORGANISATION" ? "Everyone" : item.kind === "TEAM" ? "Team" : item.label.replace(/^My departments?$/, (text) => (text.endsWith("s") ? "Departments" : "Department")) })),
    { value: meKind, label: "Me" },
  ];
}

// --- Pieces ---------------------------------------------------------------------
// v1.101.0 (D-533): a card is the shared ChartFrame.
const Card = ChartFrame;

function Mini({ icon: Icon, label, value, note }: { icon: typeof Zap; label: string; value: string; note: string }) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-1 rounded-lg border border-line px-3 py-2.5">
      <Icon aria-hidden="true" className="h-5 w-5 shrink-0 text-primary-600" />
      <p className="text-caption text-ink-muted">{label}</p>
      <p className="text-section font-semibold tabular-nums">{value}</p>
      <p className="text-caption text-ink-muted">{note}</p>
    </div>
  );
}

function SpeedCards({ figures }: { figures: Figures }) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" data-testid="ticket-speed">
      <Mini icon={Zap} label="First response" value={durationText(figures.firstResponse)} note="Average · raised → first assigned" />
      <Mini icon={Timer} label="Resolution" value={durationText(figures.resolution)} note="Average · raised → completed by IT" />
      <Mini icon={Star} label="Rating" value={ratingText(figures.rating)} note={`Average · ${count(figures.rated)} rated`} />
    </div>
  );
}

function statusSlices(byStatus: { status: TicketStatus; label: string; count: number }[], drill: (view: RegisterViewKey, changes?: Query) => string): Slice[] {
  return byStatus.map((item) => ({ key: item.status, label: item.label, value: item.count, colorVar: STATUS_COLOR[item.status as Exclude<TicketStatus, "CLOSED">], href: drill("all", { tstatus: item.status }) }));
}

function assigneeRows(rows: { id: number | null; name: string; open: number; overdue: number; awaiting: number }[], drill: (view: RegisterViewKey, changes?: Query) => string): GridRow[] {
  return rows.map((row) => {
    const who = { assignee: String(row.id ?? 0) };
    const linked = (value: number, view: RegisterViewKey, className = "") =>
      value > 0 ? (
        <span>
          <Link href={drill(view, who)} className={`link tabular-nums ${className}`}>
            {value}
          </Link>
        </span>
      ) : (
        <span className="tabular-nums">{value}</span>
      );
    return {
      key: String(row.id ?? "none"),
      cells: [row.name, linked(row.open, "open"), linked(row.overdue, "overdue", "font-semibold text-danger-600"), linked(row.awaiting, "awaiting")],
      sort: [row.name, row.open, row.overdue, row.awaiting],
      search: row.name,
    };
  });
}
const ASSIGNEE_COLUMNS = [{ label: "Assignee" }, { label: "Open", numeric: true }, { label: "Overdue", numeric: true }, { label: "Awaiting confirmation", numeric: true }];

function statusRowsOf(rows: StatusGroupRow[], group: GroupKey, drill: (view: RegisterViewKey, changes?: Query) => string): GridRow[] {
  return rows.map((row) => {
    const filter = groupFilter(group, row.group);
    const cell = (value: number, timely?: string, className = "") =>
      value > 0 ? (
        <span>
          <Link href={drill("raised", { ...filter, ...(timely ? { timely } : {}) })} className={`link tabular-nums ${className}`}>
            {value}
          </Link>
        </span>
      ) : (
        <span className="tabular-nums">{value}</span>
      );
    return {
      key: row.group.key,
      cells: [row.group.label, cell(row.total), cell(row.onTime, "ON_TIME"), cell(row.delay, "DELAY", "font-semibold text-warning-600"), cell(row.overdue, "OVERDUE", "font-semibold text-danger-600"), cell(row.notDue, "NOT_DUE"), <RateBar key="rate" value={row.onTimeRate} />],
      sort: [row.group.label, row.total, row.onTime, row.delay, row.overdue, row.notDue, row.onTimeRate],
      search: row.group.label,
    };
  });
}
const statusTotal = (total: StatusGroupRow) => ["Total", count(total.total), count(total.onTime), count(total.delay), count(total.overdue), count(total.notDue), <RateBar key="rate" value={total.onTimeRate} />];
const statusColumns = (group: GroupKey) => [{ label: GROUP_LABEL[group] }, { label: "Total", numeric: true }, { label: "On time", numeric: true }, { label: "Delay", numeric: true }, { label: "Overdue", numeric: true }, { label: "Not due", numeric: true }, { label: "On-time %", numeric: true }];

function RateBar({ value }: { value: number | null }) {
  if (value === null) return <span className="text-ink-muted">{NA}</span>;
  const tone = value >= 75 ? "bg-success-solid" : value >= 50 ? "bg-warning-solid" : "bg-danger-solid";
  return (
    <span className="inline-flex items-center justify-end gap-2">
      <span className="tabular-nums">{rateText(value)}</span>
      <span className="h-1.5 w-14 overflow-hidden rounded-full bg-surface-muted" aria-hidden="true">
        <span className={`block h-full rounded-full ${tone}`} style={{ width: `${Math.min(100, value)}%` }} />
      </span>
    </span>
  );
}

// --- Overview ---------------------------------------------------------------------
async function Overview({ context, drill, tabHref }: { context: TicketBoardContext; drill: (view: RegisterViewKey, changes?: Query) => string; tabHref: (tab: TicketTab) => string }) {
  const data = await loadOverview(context);
  const { now, then } = data;
  const group = effectiveGroup(context.query, "status");
  // The summary card follows Group by (Department unless another grouping is chosen).
  const summary = group === "department" ? data.departments : (await loadStatus(context));
  const pctOf = now.raised ? `${Math.round((now.completed / now.raised) * 100)}%` : NA;
  return (
    <div className="space-y-5">
      <section aria-label="Volume" className="grid grid-cols-2 gap-3 lg:grid-cols-5" data-testid="ticket-kpis">
        <KpiTile metric="k_raised" icon={Ticket} tint="blue" label="Tickets raised" value={count(now.raised)} href={drill("raised")} testid="kpi-raised" note="Raised during the selected period" compare={{ now: now.raised, before: then.raised }} />
        <KpiTile metric="k_completed" icon={CheckCircle2} tint="green" label="Completed by IT" value={count(now.completed)} href={drill("completed")} testid="kpi-completed" note={`By the IT completion date · ${pctOf} of those raised · ${now.closed} closed (${now.autoClosed} auto closed)`} compare={{ now: now.completed, before: then.completed }} />
        {/* v1.103.0 (D-564, TD-057): the Ticketing module's closing-date basis, beside Completed by IT (IT completion date), so the two reconcile. */}
        <KpiTile metric="k2_closed_by_date" icon={Archive} tint="blue" label="Closed (by closing date)" value={count(data.closedByDate)} href={drill("closed")} testid="kpi-closed-by-date" note="Closed in the period, whenever raised: the date the Ticket dashboard uses" compare={{ now: data.closedByDate, before: data.closedByDateBefore }} />
        <KpiTile
          metric="k_open_now"
          icon={Hourglass}
          tint="amber"
          label="Open now"
          value={count(data.openNow)}
          href={drill("open")}
          testid="kpi-open"
          note={
            <>
              Current position ·{" "}
              <Link href={drill("overdue")} className="link">
                {data.overdueNow} overdue
              </Link>{" "}
              ·{" "}
              <Link href={drill("awaiting")} className="link">
                {data.awaiting} completed by IT, awaiting confirmation
              </Link>
            </>
          }
        />
        <KpiTile metric="k_reopened" icon={RefreshCcw} tint="red" label="Reopened" value={count(now.reopened)} href={drill("reopened")} testid="kpi-reopened" note="Raised in the period and reopened at least once" compare={{ now: now.reopened, before: then.reopened }} />
      </section>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card title="Speed and satisfaction" note="Tickets raised in the period. First response: raised → first assigned. Resolution: raised → completed by IT (completed tickets only). Calendar time, not working hours. Rating: the latest rating of each rated ticket.">
          <SpeedCards figures={now} />
        </Card>
        <Card title="Open tickets by status (now)" note="Every ticket not closed, whenever it was raised (current position). Awaiting confirmation is completed by IT." testid="ticket-status-now">
          <Donut title="Open tickets by status" slices={statusSlices(data.byStatus, drill)} centerLabel="Open" />
        </Card>
        <Card
          title="Assignees (now) – top 5"
          note="Open tickets now by assignee, sorted by overdue then open. Overdue: past the Target date, or the Required date when there is no Target date."
          testid="ticket-assignees"
          action={
            <Link href={tabHref("live")} className="link text-label">
              View all
            </Link>
          }
        >
          <DataGrid caption="Open tickets by assignee, top 5" columns={[...ASSIGNEE_COLUMNS.slice(0, 3), { label: "Awaiting", numeric: true }]} rows={assigneeRows(data.assignees.slice(0, 5), drill)} paged={false} searchable={false} minWidth="min-w-0" dense />
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title="Twelve months trend" note="Raised: by the month raised. Completed by IT: by the IT completion month (not the closing date; the Ticket dashboard counts by the closing date). Auto closed: of those, closed automatically. India time." testid="ticket-months">
          <GroupedBars
            title="Tickets by month"
            labels={data.months.map((row) => formatMonth(row.month, { year: "2-digit", empty: row.month }))}
            series={[
              { key: "raised", label: "Raised", colorVar: "--color-chart-1" },
              { key: "completed", label: "Completed by IT", colorVar: "--color-chart-3" },
              { key: "autoClosed", label: "Auto closed", colorVar: "--color-chart-4" },
            ]}
            values={{ raised: data.months.map((row) => row.raised), completed: data.months.map((row) => row.completed), autoClosed: data.months.map((row) => row.autoClosed) }}
          />
        </Card>
        <Card
          title={`Status by ${GROUP_LABEL[group].toLowerCase()} – summary`}
          note="Tickets raised in the period. Due: Target date, else the end of the Required date. On time / Delay: completed by IT by / after the due (no due = on time). Overdue: not completed, due passed. Not due: otherwise."
          testid="ticket-status-summary"
          action={
            <Link href={tabHref("status")} className="link text-label">
              View details
            </Link>
          }
        >
          <DataGrid caption={`Status by ${GROUP_LABEL[group].toLowerCase()}`} columns={statusColumns(group).slice(0, 6)} rows={statusRowsOf(summary.rows, group, drill).map((row) => ({ ...row, cells: row.cells.slice(0, 6), sort: row.sort.slice(0, 6) }))} total={statusTotal(summary.total).slice(0, 6)} defaultSize={10} searchable={false} noun="groups" minWidth="min-w-0" dense />
        </Card>
      </div>

      <Card
        title={`Overdue now (top 20 of ${data.overdueCount})`}
        note="Open tickets past their due now: the Target date, or the end of the Required date when there is no Target date (awaiting confirmation is not overdue). The oldest due first. Ageing: calendar days since raised."
        testid="ticket-overdue-now"
        action={
          <Link href={drill("overdue")} className="link text-label">
            View all
          </Link>
        }
      >
        <DataGrid
          caption="Overdue tickets, top 20"
          columns={[{ label: "Ticket number" }, { label: "Title" }, { label: "Category" }, { label: "Priority" }, { label: "Assignee" }, { label: "Due (Target, else Required date)" }, { label: "Ageing (days)", numeric: true }]}
          rows={data.overdueTop.map((row) => ({
            key: String(row.id),
            cells: [
              <Link key="n" href={`/users/tickets/${row.id}`} className="link whitespace-nowrap font-medium">
                {row.ticketNo}
              </Link>,
              <Link key="t" href={`/users/tickets/${row.id}`} className="link">
                {row.title}
              </Link>,
              row.categoryName,
              <TicketPriorityBadge key="p" priority={row.priority} />,
              row.assigneeName ?? "Not assigned",
              day(row.dueAt ?? row.requiredOn),
              ageingDays(row.submittedAt, context.now),
            ],
            sort: [row.ticketNo, row.title, row.categoryName, TICKET_PRIORITIES.indexOf(row.priority), row.assigneeName, row.dueAt?.getTime() ?? (row.requiredOn ? Date.parse(`${row.requiredOn}T23:59:59+05:30`) : null), ageingDays(row.submittedAt, context.now)],
            search: `${row.ticketNo} ${row.title} ${row.categoryName} ${row.assigneeName ?? ""}`,
          }))}
          noun="tickets"
          minWidth="min-w-[720px]"
        />
      </Card>
    </div>
  );
}

// --- Status by Department ------------------------------------------------------------
async function StatusTab({ context, drill, exportLinks }: { context: TicketBoardContext; drill: (view: RegisterViewKey, changes?: Query) => string; exportLinks: ((format: "csv" | "xlsx") => string) | null }) {
  const data = await loadStatus(context);
  const label = GROUP_LABEL[data.group];
  return (
    <Card
      title={`Status by ${label.toLowerCase()}`}
      note="Tickets raised in the period. Due is the Target date, or else the Required date (end of that day). A ticket counts as finished when IT completed it (the work marked done, now awaiting the requester’s confirmation or closed), not when it was closed. On time: completed by IT by the due, or with no due date. Delay: completed by IT after the due. Overdue: not completed and the due has passed. Not due: not completed, due not passed or no due date. On-time %: On time ÷ Total."
      action={<ExportLinks links={exportLinks} />}
      testid="ticket-status-by-department"
    >
      <p className="mb-3 text-caption text-ink-muted">
        Tickets raised from {formatDate(context.period.from)} to {formatDate(context.period.to)}, grouped by {label.toLowerCase()}. A ticket counts as finished when IT completed it, not when it was closed. Every count opens the tickets behind it.
      </p>
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
        <div className="min-w-0 xl:col-span-3">
          <DataGrid caption={`Status by ${label.toLowerCase()}`} columns={statusColumns(data.group)} rows={statusRowsOf(data.rows, data.group, drill)} total={statusTotal(data.total)} noun={label === "Ticket form" ? "forms" : "groups"} testid="ticket-status-table" />
        </div>
        <div className="min-w-0 xl:col-span-2">
          <h3 className="mb-2 text-label font-semibold">{label}-wise status</h3>
          <StackedRows title={`Status by ${label.toLowerCase()}`} rows={data.rows.map((row) => ({ label: row.group.label, values: { onTime: row.onTime, delay: row.delay, overdue: row.overdue, notDue: row.notDue } }))} parts={TIMELY_PARTS} testid="ticket-status-chart" />
        </div>
      </div>
    </Card>
  );
}

// --- Performance Analysis ------------------------------------------------------------
async function PerformanceTab({ context, drill, exportLinks }: { context: TicketBoardContext; drill: (view: RegisterViewKey, changes?: Query) => string; exportLinks: ((format: "csv" | "xlsx") => string) | null }) {
  const data = await loadPerformance(context);
  const label = ANALYSE_LABEL[data.group];
  const figuresCells = (row: Figures, link: (view: RegisterViewKey, value: number) => React.ReactNode) => [link("raised", row.raised), count(row.open), link("completed", row.completed), count(row.closed), count(row.autoClosed), link("reopened", row.reopened), durationText(row.firstResponse), durationText(row.resolution), ratingText(row.rating)];
  return (
    <Card
      title={`Performance analysis by ${label.toLowerCase()}`}
      note="Tickets raised in the period. Open = not completed by IT. Closed and Auto closed count the closure itself. First response: raised → first assigned; Resolution: raised → completed by IT; both are averages of calendar time over the tickets that have them. Rating: the average of the latest rating of each rated ticket. Total: worked out from all the tickets (never an average of the rows)."
      action={<ExportLinks links={exportLinks} />}
      testid="ticket-performance"
    >
      <DataGrid
        caption={`Tickets by ${label.toLowerCase()}`}
        columns={[{ label }, ...["Raised", "Open", "Completed by IT", "Closed", "Auto closed", "Reopened", "First response", "Resolution", "Rating"].map((item) => ({ label: item, numeric: true }))]}
        rows={data.rows.map((row) => {
          const filter = groupFilter(data.group, row.group);
          const link = (view: RegisterViewKey, value: number) =>
            value > 0 ? (
              <span>
                <Link href={drill(view, filter)} className="link tabular-nums">
                  {count(value)}
                </Link>
              </span>
            ) : (
              "0"
            );
          return {
            key: row.group.key,
            cells: [row.group.label, ...figuresCells(row, link)],
            sort: [row.group.label, row.raised, row.open, row.completed, row.closed, row.autoClosed, row.reopened, row.firstResponse, row.resolution, row.rating],
            search: row.group.label,
          };
        })}
        total={["Total", ...figuresCells(data.total, (_view, value) => count(value))]}
        noun="groups"
        testid="ticket-performance-table"
        minWidth="min-w-[960px]"
      />
    </Card>
  );
}

// --- Live Operations -------------------------------------------------------------------
async function LiveTab({ context, href, drill }: { context: TicketBoardContext; href: (changes: Query) => string; drill: (view: RegisterViewKey, changes?: Query) => string }) {
  const data = await loadLive(context);
  return (
    <div className="space-y-5">
      <p className="text-caption text-ink-muted">Current position: these figures ignore the period (they use the scope and the category, form, department and priority filters).</p>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card title="Open tickets by status (now)" testid="ticket-status-now" note="Every ticket not closed, whenever it was raised. Each status opens its tickets.">
          <Donut title="Open tickets by status" slices={statusSlices(data.byStatus, drill)} centerLabel="Open" />
        </Card>
        <Card title={`Assignees (now): ${data.assignees.length}`} className="xl:col-span-2" testid="ticket-assignees" note="Every assignee with open tickets, and Not assigned; sorted by overdue, then open. Counts open that person's tickets.">
          <DataGrid caption="Open tickets by assignee" columns={ASSIGNEE_COLUMNS} rows={assigneeRows(data.assignees, drill)} defaultSize={25} noun="assignees" minWidth="min-w-[480px]" testid="ticket-assignees-table" />
        </Card>
      </div>
      <Card title={`Overdue tickets (now): ${count(data.overdue.page.total)}`} testid="ticket-overdue-register" note="Every open ticket past its due: the Target date, or the end of the Required date when there is no Target date (awaiting confirmation is not overdue). Ageing: calendar days since raised.">
        <TicketRegister page={data.overdue} href={href} context={context} columns={["number", "title", "category", "form", "priority", "requester", "department", "assignee", "target", "ageing"]} noun="overdue tickets" />
      </Card>
    </div>
  );
}

// --- Ticket Register -----------------------------------------------------------------------
async function RegisterTab({ context, href, carry, path, viewer }: { context: TicketBoardContext; href: (changes: Query) => string; carry: Query; path: string; viewer: Viewer }) {
  const { query } = context;
  const data = await loadRegister(context);
  // v1.103.0 (D-566): over 5,000 rows, IT (Reports) can have the same list made in the background.
  const background = data.page.total > 5000 && (await canUseReports(viewer)) ? Object.fromEntries(Object.entries(carry).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "" && !["tab", "page", "size"].includes(entry[0]))) : null;
  const searchKeep = Object.entries(carry as Query).filter(([name]) => name !== "q" && name !== "page").filter((entry): entry is [string, string] => Boolean(entry[1]));
  return (
    <Card title={`Ticket register: ${REGISTER_VIEW_LABEL[query.view]}`} testid="ticket-register" note="Server-side pages. Period lists use the date raised; “now” lists ignore the period. Each row opens the ticket.">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Which tickets" className="flex flex-wrap gap-1.5">
          {(Object.keys(REGISTER_VIEW_LABEL) as RegisterViewKey[]).map((view) => (
            <Link key={view} href={href({ view: view === "raised" ? undefined : view, page: undefined })} aria-current={query.view === view ? "page" : undefined} className={`rounded-full border px-3 py-1 text-label ${query.view === view ? "border-primary-600 bg-primary-50 font-semibold text-primary-700" : "border-line text-ink-muted hover:bg-surface-muted"}`} data-testid="register-view">
              {REGISTER_VIEW_LABEL[view]}
            </Link>
          ))}
        </nav>
        <form method="get" action={path} role="search" aria-label="Search the register" className="flex w-full max-w-sm items-center gap-2">
          {searchKeep.map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <label htmlFor="register-q" className="sr-only">
            Search tickets
          </label>
          <input id="register-q" name="q" type="search" defaultValue={query.q} maxLength={100} placeholder="Ticket number, title, requester, assignee" className="field-input field-compact" data-testid="register-search" />
          <button type="submit" className="btn-secondary btn-compact whitespace-nowrap">
            Search
          </button>
        </form>
      </div>
      {(query.timeliness || query.requesterId || query.status || query.assigneeId !== null) && (
        <p className="mb-2 text-caption text-ink-muted" data-testid="register-drill">
          Narrowed to:{" "}
          {[query.timeliness && TIMELY_LABEL[query.timeliness], query.status && TICKET_STATUS_LABEL[query.status], query.assigneeId === 0 ? "Not assigned" : query.assigneeId ? "one assignee" : null, query.requesterId ? "one requester" : null].filter(Boolean).join(" · ")}.{" "}
          <Link href={href({ timely: undefined, tstatus: undefined, assignee: undefined, requester: undefined, page: undefined })} className="link">
            Show all
          </Link>
        </p>
      )}
      {data.page.total > 5000 && (
        <div role="note" className="mb-2 space-y-2 text-caption text-ink-muted" data-testid="ticket-register-cap">
          <p>A direct download of this list stops at 5,000 rows ({count(data.page.total)} here).{background ? " Make the whole list (up to 50,000 rows) in the background:" : " Narrow the filters, or ask IT for a background export (Reports → Ticket register (Analytics))."}</p>
          {background && <BackgroundExportForm reportKey="ticket_register" query={background} truncated />}
        </div>
      )}
      <TicketRegister page={data} href={href} context={context} columns={["number", "title", "category", "form", "priority", "requester", "department", "assignee", "status", "raised", "target", "completed", "closed", "ageing"]} noun="tickets" />
    </Card>
  );
}

const COLUMN_LABEL: Record<RegisterSortKey, string> = {
  number: "Ticket number",
  title: "Title",
  category: "Category",
  form: "Ticket form",
  priority: "Priority",
  requester: "Requester",
  department: "Requester's department",
  assignee: "Assignee",
  status: "Status",
  raised: "Raised",
  target: "Target date",
  completed: "Completed by IT",
  closed: "Closed",
  ageing: "Ageing (days)",
};

type Row = RegisterPage["rows"][number];
// The register's columns for the shared ServerRegister (v1.101.0, D-533).
function registerColumn(key: RegisterSortKey, now: Date): RegisterColumn<Row> {
  const cell = (row: Row): React.ReactNode => {
    switch (key) {
      case "number":
        return (
          <Link href={`/users/tickets/${row.id}`} className="link whitespace-nowrap font-medium">
            {row.ticketNo}
          </Link>
        );
      case "title":
        return (
          <Link href={`/users/tickets/${row.id}`} className="link">
            {row.title}
          </Link>
        );
      case "category":
        return row.categoryName;
      case "form":
        return row.typeName;
      case "priority":
        return <TicketPriorityBadge priority={row.priority} />;
      case "requester":
        return row.requesterName;
      case "department":
        return row.departmentName ?? "No department";
      case "assignee":
        return row.assigneeName ?? "Not assigned";
      case "status":
        return <TicketStatusBadge status={row.status} closeKind={row.closeKind} />;
      case "raised":
        return day(row.submittedAt);
      case "target":
        return day(row.dueAt);
      case "completed":
        return day(row.finishedAt);
      case "closed":
        return day(row.closedAt);
      case "ageing":
        return <span className="tabular-nums">{ageingDays(row.submittedAt, now)}</span>;
    }
  };
  return { key, label: COLUMN_LABEL[key], numeric: key === "ageing", cardTitle: key === "title", className: key === "ageing" ? "text-right" : key === "title" ? "min-w-[14rem]" : "", cell };
}

function TicketRegister({ page, href, context, columns, noun }: { page: RegisterPage; href: (changes: Query) => string; context: TicketBoardContext; columns: RegisterSortKey[]; noun: string }) {
  const { query } = context;
  return (
    <ServerRegister
      rows={page.rows}
      rowKey={(row) => row.id}
      page={page.page}
      columns={columns.map((key) => registerColumn(key, context.now))}
      sort={query.sort}
      dir={query.dir}
      size={query.size}
      searched={Boolean(query.q)}
      href={href}
      noun={noun}
    />
  );
}
