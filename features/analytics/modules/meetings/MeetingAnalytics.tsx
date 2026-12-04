import { formatDate, formatDateTime, formatMonth } from "@/lib/format/date";
import { reportCentreLinks } from "@/server/reports/register-reports";
import { canUseReports } from "@/server/settings/features";
import Link from "next/link";
import { AlarmClock, CalendarCheck, CalendarClock, CalendarX, CheckCircle2, ClipboardList, Clock, FileCheck2, FileClock, Gauge, Hourglass, LayoutDashboard, ListChecks, PlayCircle, Timer, UserCheck, UserX, Users } from "lucide-react";
import { AnalyticsPicker } from "@/features/analytics/AnalyticsPicker";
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
import { BOARDS, type BoardKey } from "@/server/analytics/center";
import { PERIOD_LABEL, type PeriodKey } from "@/server/analytics/periods";
import type { Viewer } from "@/server/analytics/scope";
import { analyticsHref } from "@/server/analytics/core/legacy";
import { moduleHref } from "@/server/analytics/core/query";
import { modulePath, type AnalyticsBase } from "@/server/analytics/core/registry";
import { cleanViewQuery, viewTarget } from "@/server/analytics/core/views";
import { TEAM_RULE } from "@/server/analytics/core/team";
import { MODULE_SINCE } from "@/server/analytics/dictionary";
import type { AnalyticsView } from "@/lib/db/repositories/analytics-views.repository";
import type { ActionRegisterRow, MeetingGroupRow, MeetingRegisterRow, OwnerRow } from "@/lib/db/repositories/analytics-meetings.repository";
import { FOLLOW_UP_LABEL, MEETING_STATUSES, STATUS_LABEL } from "@/server/meetings/rules";
import { loadActionRegister, loadActions, loadChoices, loadMeetingRegister, loadOverview, loadOwners, loadPerformance, meetingBoardContext, type MeetingBoardContext } from "@/server/analytics/modules/meetings/data";
import {
  ACTION_PERIOD_VIEWS,
  ACTION_VIEW_KEYS,
  ACTION_VIEW_LABEL,
  AGEING_VIEWS,
  MEETING_LISTS,
  MEETING_PERIOD_VIEWS,
  MEETING_QUERY_SPEC,
  MEETING_TABS,
  MEETING_TICK_LABEL,
  MEETING_VIEW_KEYS,
  MEETING_VIEW_LABEL,
  meetingRate,
  type ActionRegisterSort,
  type ActionView,
  type MeetingList,
  type MeetingRegisterSort,
  type MeetingTab,
  type MeetingTick,
  type MeetingView,
  type OwnerRegisterSort,
} from "@/server/analytics/modules/meetings/spec";

// v1.103.0 (D-562, D-563; owner's Analytics brief §7 "05 Meeting Analytics",
// Stage 1 audit §3 05, bug 9): Meeting Analytics on the shared Analytics
// foundation, in four tabs (Overview, Meeting Performance, Attendance &
// Actions, Meeting Register) under one Apply-based filter bar. Replaces the
// v1.52.0 Meetings board (MeetingBoard.tsx, retired; TD-071 for this module).
// Every figure is an SQL aggregate (analytics-meetings.repository.ts); this
// file only formats. Every count with records behind it opens the register
// (meetings, action items or action owners) with exactly those records.
type Query = Record<string, string | undefined>;

const TAB_ICON: Record<MeetingTab, typeof LayoutDashboard> = { overview: LayoutDashboard, performance: Gauge, actions: ListChecks, register: ClipboardList };
const LIST_LABEL: Record<MeetingList, string> = { meetings: "Meetings", actions: "Action items", owners: "Action owners" };
const STATUS_COLOR: Record<string, string> = { SCHEDULED: "--color-chart-1", IN_PROGRESS: "--color-chart-4", AWAITING_MOM: "--color-chart-3", MOM_SUBMITTED: "--color-chart-2", MOM_RETURNED: "--color-chart-5", MOM_APPROVED: "--color-chart-6", CLOSED: "--color-chart-7", CANCELLED: "--color-chart-8" };
const count = (value: number) => value.toLocaleString("en-IN");
const pct = (value: number | null) => (value === null ? "—" : `${value}%`);
const minutes = (value: number | null) => (value === null ? "—" : `${value} min`);
const when = (value: Date | null) => formatDateTime(value, { empty: "—" });

type Drill = (view: MeetingView, changes?: Query) => string;
type ActionDrill = (view: ActionView, changes?: Query) => string;

export async function MeetingAnalytics({ base, boards, soon, query, viewer, canExport, views }: { base: AnalyticsBase; boards: readonly BoardKey[]; soon: readonly BoardKey[]; query: Query; viewer: Viewer; canExport: boolean; views: AnalyticsView[] }) {
  const context = await meetingBoardContext(viewer, { ...query, scope: query.scope ?? (base === "/admin/insights/analytics" ? "ORGANISATION" : undefined) });
  const { scope, scopes, period, previous, query: mq, meetingScope } = context;
  const choices = await loadChoices(context);
  const tab = mq.tab;
  const path = modulePath(base, "meetings");

  // The address: the module-wide part (kept by every link), then the list part.
  const global: Query = {
    scope: scope.kind,
    period: period.key,
    from: period.key === "custom" ? period.from : undefined,
    to: period.key === "custom" ? period.to : undefined,
    compare: context.compare === "LAST_YEAR" ? "LAST_YEAR" : undefined,
    mscope: mq.everything && context.management ? "all" : undefined,
    mtype: mq.typeId ? String(mq.typeId) : undefined,
    dept: mq.departmentId === null ? undefined : String(mq.departmentId),
    coord: mq.coordinatorId ? String(mq.coordinatorId) : undefined,
    size: mq.size !== 10 ? String(mq.size) : undefined,
  };
  const listPart: Query =
    tab === "register"
      ? {
          list: mq.list !== "meetings" ? mq.list : undefined,
          view: mq.list === "meetings" && mq.view !== "scheduled" ? mq.view : undefined,
          aview: mq.list === "actions" && mq.actionView !== "created" ? mq.actionView : undefined,
          mstatus: mq.list === "meetings" ? (mq.status ?? undefined) : undefined,
          tick: mq.list === "meetings" ? (mq.tick ?? undefined) : undefined,
          owner: mq.list === "actions" && mq.ownerId ? String(mq.ownerId) : undefined,
          q: mq.q || undefined,
          sort: mq.sort ?? undefined,
          dir: mq.sort && mq.dir === "desc" ? "desc" : undefined,
        }
      : { q: mq.q || undefined, sort: mq.sort ?? undefined, dir: mq.sort && mq.dir === "desc" ? "desc" : undefined };
  const carry: Query = { ...global, tab: tab === "overview" ? undefined : tab, ...listPart };
  const href = (changes: Query) => moduleHref(path, carry, changes);
  const tabHref = (key: MeetingTab) => moduleHref(path, { ...global, tab: key === "overview" ? undefined : key });
  // A drill-down opens the Register with the same scope, period and filters (brief §10).
  const drill: Drill = (view, changes = {}) => moduleHref(path, { ...global, tab: "register", view: view === "scheduled" ? undefined : view }, changes);
  const drillActions: ActionDrill = (view, changes = {}) => moduleHref(path, { ...global, tab: "register", list: "actions", aview: view === "created" ? undefined : view }, changes);
  const exportHref = (kind: string, format: "csv" | "xlsx") => moduleExportHref("meetings", carry, kind, format);
  // v1.109.0 (TD-108): IT also get the same list in the Report Centre (background, up to 50,000 rows).
  const reportHref = canExport ? reportCentreLinks("meetings", carry, await canUseReports(viewer)) : undefined;
  const registerKind = mq.list === "actions" ? { kind: "actions", label: "Action items" } : mq.list === "owners" ? { kind: "owners", label: "Action owners" } : { kind: "register", label: "Meeting register" };
  const exportKinds: Record<MeetingTab, { kind: string; label: string }[]> = {
    overview: [],
    performance: [],
    actions: [{ kind: "owners", label: "Action owners" }],
    register: [registerKind],
  };

  const nameOf = (list: { id: number; name: string }[], id: number | null) => list.find((item) => item.id === id)?.name ?? String(id);
  const chipList: (FilterChip | null)[] = [
    mq.typeId ? { key: "mtype", label: `Meeting type: ${nameOf(choices.types, mq.typeId)}`, removeHref: href({ mtype: undefined, page: undefined }) } : null,
    mq.departmentId !== null ? { key: "dept", label: `Organising department: ${mq.departmentId === 0 ? "No department" : nameOf(choices.departments, mq.departmentId)}`, removeHref: href({ dept: undefined, page: undefined }) } : null,
    mq.coordinatorId ? { key: "coord", label: `Coordinator: ${nameOf(choices.coordinators, mq.coordinatorId)}`, removeHref: href({ coord: undefined, page: undefined }) } : null,
    tab === "register" && mq.list === "meetings" && mq.status ? { key: "mstatus", label: `Status: ${STATUS_LABEL[mq.status]}`, removeHref: href({ mstatus: undefined, page: undefined }) } : null,
    tab === "register" && mq.list === "meetings" && mq.tick ? { key: "tick", label: MEETING_TICK_LABEL[mq.tick], removeHref: href({ tick: undefined, page: undefined }) } : null,
    tab === "register" && mq.list === "actions" && mq.ownerId ? { key: "owner", label: "One responsible person", removeHref: href({ owner: undefined, page: undefined }) } : null,
  ];
  const chips = chipList.filter((chip): chip is FilterChip => Boolean(chip));
  const activeCount = chips.length + (period.key !== "30d" ? 1 : 0);
  const resetHref = moduleHref(path, { tab: tab === "overview" ? undefined : tab, mscope: global.mscope });
  const fields: FilterField[] = [
    { id: "mf-type", name: "mtype", label: "Meeting type", icon: "form", all: "All meeting types", value: global.mtype ?? "", options: choices.types.map((item) => ({ value: String(item.id), label: item.name })) },
    { id: "mf-dept", name: "dept", label: "Organising department", icon: "department", all: "All departments", value: global.dept ?? "", options: [{ value: "0", label: "No department" }, ...choices.departments.map((item) => ({ value: String(item.id), label: item.name }))] },
    { id: "mf-coord", name: "coord", label: "Coordinator", icon: "person", all: "Anyone", value: global.coord ?? "", options: choices.coordinators.map((item) => ({ value: String(item.id), label: item.name })) },
    ...(tab === "register" && mq.list === "meetings" ? [{ id: "mf-status", name: "mstatus", label: "Status", icon: "status" as const, all: "Any status", value: listPart.mstatus ?? "", options: MEETING_STATUSES.map((key) => ({ value: key, label: STATUS_LABEL[key] })) }] : []),
  ];
  const periods = (Object.keys(PERIOD_LABEL) as PeriodKey[]).map((key) => ({ value: key, label: PERIOD_LABEL[key] }));
  const scopeChoices = scopes.filter((item) => item.kind !== "APPROVALS" && item.kind !== "TASKS").map((item) => ({ value: item.kind, label: item.kind === "MINE" ? "Mine (I own, coordinate, scheduled or attend)" : item.label }));
  const meta = BOARDS.find((item) => item.key === "meetings")!;
  const viewQuery = cleanViewQuery({ ...carry }, MEETING_QUERY_SPEC);
  const scopeText = meetingScope.all
    ? "Every meeting in the organisation."
    : scope.kind === "TEAM"
      ? `Meetings you or anyone below you in the reporting line (all levels) own, coordinate, scheduled or attend. ${TEAM_RULE}`
      : scope.kind === "DEPARTMENT"
        ? "Meetings of the departments you head, and meetings their people are on."
        : "Meetings you own, coordinate, scheduled or attend.";
  const everythingHref = context.management ? moduleHref(path, { ...carry, mscope: mq.everything ? undefined : "all", page: undefined }) : null;

  return (
    <AnalyticsShell
      base={base}
      module="meetings"
      title="Meeting Analytics"
      description={meta.what}
      meta={`${meetingScope.all ? "Every meeting" : scope.label} · ${period.key === "custom" ? period.label : `${period.label}: ${formatDate(period.from)} – ${formatDate(period.to)}`} · compared with ${formatDate(previous.from)} – ${formatDate(previous.to)} · India time (UTC+5:30)`}
      refreshedAt={context.now}
      refreshHref={href({})}
      refreshNote="Figures are worked out when the page opens. Period figures count the meetings whose scheduled start falls in the period; “now” figures (open action items) ignore the period. Meetings in the bin, and action items whose task is in the Super Admin bin, are never counted."
      actions={
        <>
          <AnalyticsPicker boards={BOARDS.filter((item) => boards.includes(item.key) || soon.includes(item.key)).map((item) => ({ value: item.key, label: item.label, href: analyticsHref(base, { board: item.key, scope: scope.kind, period: query.period, from: query.from, to: query.to, compare: query.compare }), disabled: !boards.includes(item.key) }))} board="meetings" scope={scope.kind} compact />
          <Link href={`${base}/metrics#m_scheduled`} className="link text-label">
            How these are worked out
          </Link>
          <SavedViewMenu target={viewTarget("meetings")} views={views} hrefOf={(saved) => moduleHref(path, saved)} query={viewQuery} />
          {canExport && exportKinds[tab].length > 0 && <ExportMenu items={exportKinds[tab]} href={exportHref} reportHref={reportHref} testid="meeting-export-menu" />}
        </>
      }
      filters={
        <>
          <FilterToolbar
            id="meeting-filters"
            label="Filter meeting analytics"
            action={path}
            keep={{ tab: tab === "overview" ? undefined : tab, list: listPart.list, view: listPart.view, aview: listPart.aview, tick: listPart.tick, owner: listPart.owner, compare: global.compare, size: global.size, mscope: global.mscope }}
            scopes={scopeChoices}
            scope={scope.kind}
            periods={periods}
            period={period.key}
            from={period.from}
            to={period.to}
            fields={fields}
            activeCount={activeCount}
            resetHref={resetHref}
            testid="meeting-filter-bar"
            prefix="mf"
          />
          <FilterChips chips={chips} resetHref={resetHref} />
        </>
      }
      tabs={<ModuleTabs label="Meeting analytics sections" testid="meeting-tabs" tabTestId={(key) => `meeting-tab-${key}`} active={tab} tabs={MEETING_TABS.map((item) => ({ key: item.key, label: item.label, href: tabHref(item.key), icon: TAB_ICON[item.key] }))} />}
    >
      <div data-testid="meeting-analytics" data-tab={tab}>
        <p className="mb-4 text-caption text-ink-muted" data-testid="meeting-scope-note">
          {scopeText} On-time figures are the Coordinator&apos;s ticks in the MOM. Times are calendar time.
          {everythingHref && (
            <>
              {" "}
              <Link href={everythingHref} className="link" data-testid="meeting-mscope">
                {mq.everything ? "Show my scope only" : "Show all meetings (Management)"}
              </Link>
            </>
          )}
        </p>
        {tab === "overview" && <Overview context={context} drill={drill} drillActions={drillActions} />}
        {tab === "performance" && <Performance context={context} drill={drill} />}
        {tab === "actions" && <Actions context={context} href={href} drill={drill} drillActions={drillActions} />}
        {tab === "register" && <RegisterTab context={context} href={href} path={path} />}
      </div>
    </AnalyticsShell>
  );
}

const Card = ChartFrame;
const compareText = (context: MeetingBoardContext) => (context.compare === "LAST_YEAR" ? "same period last year" : "previous period");
const tickRate = (tick: { yes: number; judged: number }) => meetingRate(tick.yes, tick.judged);

// --- Overview ------------------------------------------------------------------------------
async function Overview({ context, drill, drillActions }: { context: MeetingBoardContext; drill: Drill; drillActions: ActionDrill }) {
  const data = await loadOverview(context);
  const { now, then } = data;
  const against = compareText(context);
  const cmp = (a: number, b: number) => ({ now: a, before: b, against });
  const since = MODULE_SINCE.meetings.slice(0, 7);
  const months = data.months.filter((row) => row.label >= since);
  const cancelledTasks = now.actions - now.actionsConfirmed - now.actionsAwaiting - now.actionsOpen;
  const actionSlices: Slice[] = [
    { key: "confirmed", label: "Confirmed done", value: now.actionsConfirmed, colorVar: "--color-chart-6", href: drillActions("confirmed") },
    { key: "awaiting", label: "Done, awaiting confirmation", value: now.actionsAwaiting, colorVar: "--color-chart-4", href: drillActions("awaiting") },
    { key: "on_track", label: "Open, not overdue", value: now.actionsOpen - now.actionsOverdue, colorVar: "--color-chart-1", href: drillActions("on_track") },
    { key: "overdue", label: "Overdue", value: now.actionsOverdue, colorVar: "--color-chart-5", href: drillActions("overdue") },
    { key: "cancelled", label: "Task cancelled", value: cancelledTasks, colorVar: "--color-chart-8", href: drillActions("cancelled") },
  ];
  return (
    <div className="space-y-5">
      <section aria-label="Meetings in the period" className="grid grid-cols-2 gap-3 lg:grid-cols-5" data-testid="meeting-kpis">
        <KpiTile metric="m_scheduled" icon={CalendarClock} tint="blue" label="Scheduled" value={count(now.scheduled)} href={drill("scheduled")} testid="kpi-scheduled" note="Scheduled start in the period" compare={cmp(now.scheduled, then.scheduled)} />
        <KpiTile metric="m_held" icon={CalendarCheck} tint="green" label="Held" value={count(now.held)} href={drill("held")} testid="kpi-held" compare={cmp(now.held, then.held)} />
        <KpiTile metric="m_cancelled" icon={CalendarX} tint="red" label="Cancelled" value={count(now.cancelled)} href={drill("cancelled")} testid="kpi-cancelled" compare={cmp(now.cancelled, then.cancelled)} />
        <KpiTile metric="m_mom_pending" icon={FileClock} tint="amber" label="MOM pending" value={count(now.momPending)} href={drill("mom_pending")} testid="kpi-mom-pending" note="In progress, waiting, with the Owner or returned" compare={cmp(now.momPending, then.momPending)} />
        <KpiTile metric="m_mom_approved" icon={FileCheck2} tint="green" label="MOM approved" value={count(now.momApproved)} href={drill("mom_approved")} testid="kpi-mom-approved" compare={cmp(now.momApproved, then.momApproved)} />
        <KpiTile metric="m_avg_length" icon={Timer} tint="blue" label="Average length" value={minutes(now.avgMinutes)} href={drill("held")} testid="kpi-avg-length" note={`${now.timedMeetings} held meeting${now.timedMeetings === 1 ? "" : "s"} with an end time`} compare={now.avgMinutes !== null && then.avgMinutes !== null ? cmp(now.avgMinutes, then.avgMinutes) : undefined} />
        <KpiTile metric="m_actions_created" icon={ListChecks} tint="blue" label="Action items created" value={count(now.actions)} href={drillActions("created")} testid="kpi-actions-created" compare={cmp(now.actions, then.actions)} />
        <KpiTile metric="m_actions_done" icon={CheckCircle2} tint="green" label="Action items completed" value={count(now.actionsDone)} href={drillActions("completed")} testid="kpi-actions-done" note={`${now.actionsConfirmed} confirmed · ${now.actionsAwaiting} to confirm`} compare={cmp(now.actionsDone, then.actionsDone)} />
        <KpiTile metric="m_actions_overdue" icon={AlarmClock} tint="red" label="Action items overdue" value={count(now.actionsOverdue)} href={drillActions("overdue")} testid="kpi-actions-overdue" note="Of this period's meetings, past their due date now" compare={cmp(now.actionsOverdue, then.actionsOverdue)} />
      </section>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="xl:col-span-2" data-testid="meeting-trend">
          <LineChart
            title="Meetings by month"
            help={`By the India month of the scheduled start, up to twelve months ending with the period. Meeting data starts on ${formatDate(MODULE_SINCE.meetings)}; earlier months have no history and are not shown.`}
            labels={months.map((row) => formatMonth(row.label))}
            series={[
              { key: "scheduled", label: "Scheduled", colorVar: "--color-primary-600", marker: "circle" },
              { key: "held", label: "Held", colorVar: "--color-success-600", marker: "square", dash: "6 3" },
              { key: "cancelled", label: "Cancelled", colorVar: "--color-error-600", marker: "diamond", dash: "2 3" },
            ]}
            values={{ scheduled: months.map((row) => row.figures.scheduled), held: months.map((row) => row.figures.held), cancelled: months.map((row) => row.figures.cancelled) }}
            empty="Not enough historical data available."
          />
        </div>
        <Card title="Status (period)" note="The meetings scheduled in the period, by where they stand now. Each status opens its meetings." testid="meeting-status">
          <Donut title="Meetings by status" slices={MEETING_STATUSES.map((status) => ({ key: status, label: STATUS_LABEL[status], value: data.status[status] ?? 0, colorVar: STATUS_COLOR[status]!, href: drill("scheduled", { mstatus: status }) })).filter((slice) => slice.value > 0)} centerLabel="Meetings" />
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <BarList title="By organising department" rows={data.byDepartment.map((row) => ({ label: row.label, value: row.figures.scheduled, href: drill("scheduled", { dept: String(row.id ?? 0) }), note: `${row.figures.held} held · ${row.figures.cancelled} cancelled` }))} empty="No meetings in this period." />
        <BarList title="By meeting type" rows={data.byType.map((row) => ({ label: row.label, value: row.figures.scheduled, href: row.id ? drill("scheduled", { mtype: String(row.id) }) : undefined, note: `${row.figures.held} held · ${pct(meetingRate(row.figures.present, row.figures.participants))} attendance` }))} empty="No meetings in this period." />
        <Card title="Action completion" note="The action items of this period's meetings, by where they stand now. Each part opens its action items." testid="meeting-action-completion">
          <Donut title="Action items by state" slices={actionSlices} centerLabel="Actions" />
        </Card>
      </div>
    </div>
  );
}

// --- Meeting Performance ----------------------------------------------------------------------
function groupRows(rows: MeetingGroupRow[], filterKey: "coord" | "mtype" | "dept", drill: Drill): GridRow[] {
  return rows.map((row) => {
    const f = row.figures;
    const value = row.id === null ? null : String(row.id);
    const link = (n: number, view: MeetingView) => (n > 0 && value !== null ? <Link key={view} href={drill(view, { [filterKey]: value })} className="link tabular-nums">{count(n)}</Link> : count(n));
    const attendance = meetingRate(f.present, f.participants);
    return {
      key: row.key,
      cells: [row.label, link(f.scheduled, "scheduled"), link(f.held, "held"), pct(tickRate(f.ticks.points)), pct(tickRate(f.ticks.started)), pct(tickRate(f.ticks.ended)), pct(tickRate(f.ticks.mom)), pct(attendance), `${f.actionsDone} of ${f.actions}`, link(f.actionsOverdue, "needs_attention")],
      sort: [row.label, f.scheduled, f.held, tickRate(f.ticks.points), tickRate(f.ticks.started), tickRate(f.ticks.ended), tickRate(f.ticks.mom), attendance, f.actionsDone, f.actionsOverdue],
      search: row.label,
    };
  });
}
const GROUP_HEAD = ["Meetings", "Held", "Points in time", "Started on time", "Ended on time", "MOM in time", "Attendance", "Actions done", "Overdue actions"];

async function Performance({ context, drill }: { context: MeetingBoardContext; drill: Drill }) {
  const data = await loadPerformance(context);
  const { now, then } = data;
  const against = compareText(context);
  const tickTile = (metric: string, tick: "points" | "started" | "ended" | "mom", label: string, icon: typeof Clock, yes: MeetingTick, testid: string) => {
    const t = now.ticks[tick];
    const before = tickRate(then.ticks[tick]);
    const value = tickRate(t);
    return <KpiTile metric={metric} icon={icon} tint="green" label={label} value={pct(value)} href={drill("scheduled", { tick: yes })} testid={testid} note={`${t.yes} of ${t.judged} answered`} compare={value !== null && before !== null ? { now: value, before, against } : undefined} />;
  };
  const columns = (label: string) => [{ label }, ...GROUP_HEAD.map((head, index) => ({ label: head, numeric: index < 2 || index === 8 }))];
  return (
    <div className="space-y-5">
      <p role="note" className="rounded-md border border-line bg-surface-muted px-3 py-2 text-label" data-testid="meeting-ticks-note">
        On time is what the Coordinator ticked in the MOM (owner, v1.51.2), never worked out from times. A meeting whose tick is unanswered is left out of that rate.
      </p>
      <section aria-label="Meeting performance" className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="meeting-performance-kpis">
        {tickTile("m_started_on_time", "started", "Started on time", PlayCircle, "started_on_time", "kpi-started-on-time")}
        {tickTile("m_ended_on_time", "ended", "Ended on time", CalendarCheck, "ended_on_time", "kpi-ended-on-time")}
        {tickTile("m_points_on_time", "points", "Points shared in time", ClipboardList, "points_on_time", "kpi-points-on-time")}
        {tickTile("m_mom_on_time", "mom", "MOM submitted in time", FileCheck2, "mom_on_time", "kpi-mom-on-time")}
        <KpiTile metric="m_extended" icon={Clock} tint="amber" label="Extended" value={count(now.extended)} href={drill("extended")} testid="kpi-extended" note="Ended after the scheduled end" compare={{ now: now.extended, before: then.extended, against }} />
        <KpiTile metric="m_avg_extension" icon={Hourglass} tint="amber" label="Average extension" value={minutes(now.avgExtension)} href={drill("most_extended")} testid="kpi-avg-extension" note="Of the extended meetings" />
        <KpiTile metric="m_mom_hours" icon={FileClock} tint="blue" label="MOM approval time" value={hoursText(now.momHours)} href={drill("mom_approved")} testid="kpi-mom-hours" note={`Average · ${now.momDecided} MOM${now.momDecided === 1 ? "" : "s"} decided`} compare={now.momHours !== null && then.momHours !== null ? { now: now.momHours, before: then.momHours, against } : undefined} />
        <KpiTile metric="m_points_hours" icon={Timer} tint="blue" label="Points approval time" value={hoursText(now.pointsHours)} testid="kpi-points-hours" note="Average, points sent → Owner's decision" />
      </section>
      <Card title="Coordinator performance" note="Meetings scheduled in the period, by Coordinator. Counts open the meetings." testid="meeting-by-coordinator">
        <DataGrid caption="Meetings by Coordinator" columns={columns("Coordinator")} rows={groupRows(data.byCoordinator, "coord", drill)} noun="coordinators" minWidth="min-w-[880px]" dense />
      </Card>
      <Card title="Meeting type comparison" note="Meetings scheduled in the period, by meeting type." testid="meeting-by-type">
        <DataGrid caption="Meetings by type" columns={columns("Type")} rows={groupRows(data.byType, "mtype", drill)} noun="types" minWidth="min-w-[880px]" dense />
      </Card>
      <Card title="Department performance" note="Meetings scheduled in the period, by organising department (today's department names)." testid="meeting-by-department">
        <DataGrid caption="Meetings by organising department" columns={columns("Department")} rows={groupRows(data.byDepartment, "dept", drill)} noun="departments" minWidth="min-w-[880px]" dense />
      </Card>
      <Card title="Not worked out here" note="What the stored data can't say reliably.">
        <Unavailable title="Points and MOM deadlines from timestamps" why="Not applicable: the owner chose the Coordinator's ticks (v1.51.2); deadline times are not compared automatically." />
      </Card>
    </div>
  );
}

// --- Attendance & Actions -----------------------------------------------------------------------
async function Actions({ context, href, drill, drillActions }: { context: MeetingBoardContext; href: (changes: Query) => string; drill: Drill; drillActions: ActionDrill }) {
  const data = await loadActions(context);
  const { now, then, ageing, owners } = data;
  const against = compareText(context);
  const attendance = meetingRate(now.present, now.participants);
  const attendanceBefore = meetingRate(then.present, then.participants);
  const unmarked = now.participants - now.present - now.absent;
  const ageingRows: GridRow[] = AGEING_VIEWS.map((view) => ({
    key: view,
    cells: [ACTION_VIEW_LABEL[view], ageing[view] > 0 ? <Link key={view} href={drillActions(view)} className="link tabular-nums">{count(ageing[view])}</Link> : "0"],
    sort: [AGEING_VIEWS.indexOf(view), ageing[view]],
    search: view,
  }));
  const who = (row: OwnerRow) => ({ owner: String(row.id) });
  const link = (value: number, target: string, className = "") => (value > 0 ? <Link href={target} className={`link tabular-nums ${className}`}>{count(value)}</Link> : <span className="tabular-nums">0</span>);
  const ownerColumns: RegisterColumn<OwnerRow>[] = [
    { key: "name", label: "Person", cardTitle: true, cell: (row) => row.name },
    { key: "owner_department", label: "Department", cell: (row) => row.department ?? "No department" },
    { key: "open", label: "Open", numeric: true, cell: (row) => link(row.open, drillActions("now_open", who(row))) },
    { key: "overdue", label: "Overdue", numeric: true, cell: (row) => link(row.overdue, drillActions("now_overdue", who(row)), "font-semibold text-danger-600") },
    { key: "to_confirm", label: "Waiting confirmation", numeric: true, cell: (row) => link(row.toConfirm, drillActions("to_confirm", who(row))) },
  ];
  const sort = context.query.sort && ownerColumns.some((column) => column.key === context.query.sort) ? (context.query.sort as OwnerRegisterSort) : null;
  return (
    <div className="space-y-5">
      <section aria-label="Attendance and action items" className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="meeting-actions-kpis">
        <KpiTile metric="m_attendance" icon={Users} tint="green" label="Attendance" value={pct(attendance)} href={drill("held")} testid="kpi-attendance" note={`${now.present} present of ${now.participants} invited (held meetings)`} compare={attendance !== null && attendanceBefore !== null ? { now: attendance, before: attendanceBefore, against } : undefined} />
        <KpiTile metric="m_present_absent" icon={UserCheck} tint="green" label="Present" value={count(now.present)} href={drill("held")} testid="kpi-present" note="Present or late" />
        <KpiTile metric="m_present_absent" icon={UserX} tint="red" label="Absent" value={count(now.absent)} href={drill("held")} testid="kpi-absent" note={`Absent or excused · ${unmarked} not marked`} />
        <KpiTile metric="m_actions_created" icon={ListChecks} tint="blue" label="Action items created" value={count(now.actions)} href={drillActions("created")} testid="kpi-actions-created" compare={{ now: now.actions, before: then.actions, against }} />
        <KpiTile metric="m_actions_done" icon={CheckCircle2} tint="green" label="Completed" value={count(now.actionsDone)} href={drillActions("completed")} testid="kpi-actions-done" compare={{ now: now.actionsDone, before: then.actionsDone, against }} />
        <KpiTile metric="m_actions_awaiting" icon={Hourglass} tint="amber" label="Awaiting confirmation" value={count(now.actionsAwaiting)} href={drillActions("awaiting")} testid="kpi-actions-awaiting" />
        <KpiTile metric="m_actions_open" icon={Clock} tint="amber" label="Open" value={count(now.actionsOpen)} href={drillActions("open")} testid="kpi-actions-open" note="Not done, not cancelled" />
        <KpiTile metric="m_actions_overdue" icon={AlarmClock} tint="red" label="Overdue" value={count(now.actionsOverdue)} href={drillActions("overdue")} testid="kpi-actions-overdue" compare={{ now: now.actionsOverdue, before: then.actionsOverdue, against }} />
      </section>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section aria-label="Open action items by age (now)" className="card min-w-0 px-4 py-3" data-testid="meeting-action-ageing">
          <h2 className="mb-1 font-semibold">Open action items by age (now)</h2>
          <p className="mb-2 text-caption text-ink-muted">Every action item still open today in any meeting in scope (the period doesn&apos;t apply). The five rows add up to {count(AGEING_VIEWS.reduce((sum, view) => sum + ageing[view], 0))}.</p>
          <DataGrid caption="Open action items by age" columns={[{ label: "Age" }, { label: "Actions", numeric: true }]} rows={ageingRows} searchable={false} paged={false} minWidth="auto" dense />
        </section>
        <BarList title="Present and absent (held meetings)" rows={[{ label: "Present or late", value: now.present, href: drill("held") }, { label: "Absent or excused", value: now.absent, href: drill("held") }, { label: "Not marked", value: unmarked }]} empty="No meetings held in this period." />
      </div>
      <Card title={`Action owners: ${count(owners.page.total)}`} note="Every person with an action item open now (any meeting in scope). Sorted by overdue, then open, unless you sort a column. Counts open the action items behind them." testid="meeting-action-owners">
        <SearchBox path={hrefPath(href)} carry={href} value={context.query.q} placeholder="Person's name or User ID" label="Search action owners" />
        <ServerRegister rows={owners.rows} rowKey={(row) => row.id} page={owners.page} columns={ownerColumns} sort={sort} dir={context.query.dir} size={context.query.size} searched={Boolean(context.query.q)} href={href} noun="people" minWidth="min-w-[560px]" testid="meeting-owner-register" />
      </Card>
    </div>
  );
}

const hrefPath = (href: (changes: Query) => string) => href({}).split("?")[0]!;

function SearchBox({ path, carry, value, placeholder, label }: { path: string; carry: (changes: Query) => string; value: string; placeholder: string; label: string }) {
  const params = new URLSearchParams(carry({ q: undefined, page: undefined }).split("?")[1] ?? "");
  return (
    <form method="get" action={path} role="search" aria-label={label} className="mb-3 flex w-full max-w-sm items-center gap-2">
      {[...params.entries()].map(([name, item]) => (
        <input key={name} type="hidden" name={name} value={item} />
      ))}
      <label htmlFor="meeting-q" className="sr-only">
        {label}
      </label>
      <input id="meeting-q" name="q" type="search" defaultValue={value} maxLength={100} placeholder={placeholder} className="field-input field-compact" data-testid="meeting-search" />
      <button type="submit" className="btn-secondary btn-compact whitespace-nowrap">
        Search
      </button>
    </form>
  );
}

// --- Meeting Register ------------------------------------------------------------------------------
const MEETING_COLUMN: Record<MeetingRegisterSort, string> = {
  number: "Meeting",
  title: "Title",
  type: "Type",
  coordinator: "Coordinator",
  department: "Department",
  scheduled: "Scheduled",
  start: "Started",
  end: "Ended",
  duration: "Length",
  extension: "Extended by",
  attendance: "Attendance",
  status: "MOM status",
  mom_hours: "MOM approval",
  actions: "Actions",
  overdue_actions: "Overdue actions",
};
function meetingColumn(key: MeetingRegisterSort): RegisterColumn<MeetingRegisterRow> {
  const cell = (row: MeetingRegisterRow): React.ReactNode => {
    switch (key) {
      case "number":
        return (
          <Link href={`/users/meetings/${row.id}`} className="link whitespace-nowrap font-medium">
            {row.meetingNo}
          </Link>
        );
      case "title":
        return (
          <Link href={`/users/meetings/${row.id}`} className="link">
            {row.title}
          </Link>
        );
      case "type":
        return row.type;
      case "coordinator":
        return row.coordinator;
      case "department":
        return row.department ?? "No department";
      case "scheduled":
        return when(row.scheduledStart);
      case "start":
        return when(row.actualStart);
      case "end":
        return when(row.actualEnd);
      case "duration":
        return minutes(row.durationMinutes);
      case "extension":
        return row.extensionMinutes > 0 ? <span className="tabular-nums text-warning-600">{row.extensionMinutes} min</span> : <span className="text-ink-muted">—</span>;
      case "attendance":
        return row.attendance === null ? <span className="text-ink-muted">—</span> : `${row.attendance}% (${row.present}/${row.participants})`;
      case "status":
        return STATUS_LABEL[row.status];
      case "mom_hours":
        return hoursText(row.momHours);
      case "actions":
        return <span className="tabular-nums">{row.actions}</span>;
      case "overdue_actions":
        return row.actionsOverdue > 0 ? <span className="tabular-nums font-semibold text-danger-600">{row.actionsOverdue}</span> : <span className="tabular-nums">0</span>;
    }
  };
  const numeric = ["duration", "extension", "actions", "overdue_actions", "mom_hours"].includes(key);
  return { key, label: MEETING_COLUMN[key], numeric, cardTitle: key === "title", className: numeric ? "text-right" : key === "title" ? "min-w-[14rem]" : "", cell };
}

const ACTION_COLUMN: Record<ActionRegisterSort, string> = { meeting: "Meeting", action: "Action item", owner: "Responsible", owner_department: "Department", due: "Due", state: "State", overdue_days: "Overdue by (days)" };
function actionColumn(key: ActionRegisterSort): RegisterColumn<ActionRegisterRow> {
  const cell = (row: ActionRegisterRow): React.ReactNode => {
    switch (key) {
      case "meeting":
        return (
          <Link href={`/users/meetings/${row.meetingId}`} className="link whitespace-nowrap font-medium">
            {row.meetingNo}
          </Link>
        );
      case "action":
        return row.taskId ? (
          <Link href={`/users/tasks/${row.taskId}`} className="link">
            {row.title}
          </Link>
        ) : (
          row.title
        );
      case "owner":
        return row.owner;
      case "owner_department":
        return row.department ?? "No department";
      case "due":
        return formatDate(row.dueAt, { empty: "—" });
      case "state":
        return FOLLOW_UP_LABEL[row.state];
      case "overdue_days":
        return row.overdueDays === null ? <span className="text-ink-muted">—</span> : <span className="tabular-nums font-semibold text-danger-600">{row.overdueDays}</span>;
    }
  };
  return { key, label: ACTION_COLUMN[key], numeric: key === "overdue_days", cardTitle: key === "action", className: key === "overdue_days" ? "text-right" : key === "action" ? "min-w-[14rem]" : "", cell };
}

function Pills<T extends string>({ label, keys, active, labelOf, hrefOf, testid }: { label: string; keys: readonly T[]; active: T; labelOf: (key: T) => string; hrefOf: (key: T) => string; testid: string }) {
  return (
    <nav aria-label={label} className="flex flex-wrap gap-1.5">
      {keys.map((key) => (
        <Link key={key} href={hrefOf(key)} aria-current={active === key ? "page" : undefined} className={`rounded-full border px-3 py-1 text-label ${active === key ? "border-primary-600 bg-primary-50 font-semibold text-primary-700" : "border-line text-ink-muted hover:bg-surface-muted"}`} data-testid={testid}>
          {labelOf(key)}
        </Link>
      ))}
    </nav>
  );
}

async function RegisterTab({ context, href, path }: { context: MeetingBoardContext; href: (changes: Query) => string; path: string }) {
  const { query } = context;
  const list = query.list;
  const periodText = `${formatDate(context.period.from)} – ${formatDate(context.period.to)} (India time, by scheduled start).`;
  const listNav = <Pills label="Which list" keys={MEETING_LISTS} active={list} labelOf={(key) => LIST_LABEL[key]} hrefOf={(key) => href({ list: key === "meetings" ? undefined : key, view: undefined, aview: undefined, mstatus: undefined, tick: undefined, owner: undefined, sort: undefined, dir: undefined, page: undefined })} testid="meeting-register-list" />;
  const capNote = (total: number) =>
    total > 5000 ? (
      <p role="note" className="mb-2 text-caption text-ink-muted" data-testid="meeting-register-cap">
        A download of this list stops at 5,000 rows; narrow the filters or the period for the rest.
      </p>
    ) : null;

  if (list === "owners") {
    const data = await loadOwners(context);
    const sort = query.sort && (["name", "owner_department", "open", "overdue", "to_confirm"] as string[]).includes(query.sort) ? query.sort : null;
    const columns: RegisterColumn<OwnerRow>[] = [
      { key: "name", label: "Person", cardTitle: true, cell: (row) => row.name },
      { key: "owner_department", label: "Department", cell: (row) => row.department ?? "No department" },
      { key: "open", label: "Open", numeric: true, cell: (row) => <span className="tabular-nums">{row.open}</span> },
      { key: "overdue", label: "Overdue", numeric: true, cell: (row) => <span className="tabular-nums">{row.overdue}</span> },
      { key: "to_confirm", label: "Waiting confirmation", numeric: true, cell: (row) => <span className="tabular-nums">{row.toConfirm}</span> },
    ];
    return (
      <Card title="Action owners (now)" testid="meeting-register" note="Every person with an action item open now, in any meeting in scope. Server-side pages.">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          {listNav}
          <SearchBox path={path} carry={href} value={query.q} placeholder="Person's name or User ID" label="Search the register" />
        </div>
        {capNote(data.page.total)}
        <ServerRegister rows={data.rows} rowKey={(row) => row.id} page={data.page} columns={columns} sort={sort} dir={query.dir} size={query.size} searched={Boolean(query.q)} href={href} noun="people" testid="meeting-register-table" />
      </Card>
    );
  }

  if (list === "actions") {
    const data = await loadActionRegister(context);
    const view = query.actionView;
    const sort = query.sort && (Object.keys(ACTION_COLUMN) as string[]).includes(query.sort) ? query.sort : null;
    return (
      <Card title={`Action items: ${ACTION_VIEW_LABEL[view]}`} testid="meeting-register" note="Server-side pages. Period lists: the action items recorded in the MOM of the period's meetings; “now” lists: every action item still open today. Each row opens its meeting or task.">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          {listNav}
          <SearchBox path={path} carry={href} value={query.q} placeholder="Meeting number, action, person" label="Search the register" />
        </div>
        <div className="mb-3">
          <Pills label="Which action items" keys={ACTION_VIEW_KEYS} active={view} labelOf={(key) => ACTION_VIEW_LABEL[key]} hrefOf={(key) => href({ aview: key === "created" ? undefined : key, page: undefined })} testid="meeting-action-view" />
        </div>
        <p className="mb-2 text-caption text-ink-muted">
          {ACTION_PERIOD_VIEWS.includes(view) ? periodText : "Right now: the period doesn't apply."}
          {query.ownerId ? (
            <>
              {" "}One responsible person.{" "}
              <Link href={href({ owner: undefined, page: undefined })} className="link">
                Show everyone
              </Link>
            </>
          ) : null}
        </p>
        {capNote(data.page.total)}
        <ServerRegister rows={data.rows} rowKey={(row) => row.id} page={data.page} columns={(Object.keys(ACTION_COLUMN) as ActionRegisterSort[]).map(actionColumn)} sort={sort} dir={query.dir} size={query.size} searched={Boolean(query.q)} href={href} noun="action items" testid="meeting-register-table" />
      </Card>
    );
  }

  const data = await loadMeetingRegister(context);
  const view = query.view;
  const sort = query.sort && (Object.keys(MEETING_COLUMN) as string[]).includes(query.sort) ? query.sort : null;
  const narrowed = [query.status && STATUS_LABEL[query.status], query.tick && MEETING_TICK_LABEL[query.tick]].filter(Boolean);
  return (
    <Card title={`Meeting register: ${MEETING_VIEW_LABEL[view]}`} testid="meeting-register" note="Server-side pages. Each row opens the meeting.">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        {listNav}
        <SearchBox path={path} carry={href} value={query.q} placeholder="Meeting number, title, Coordinator" label="Search the register" />
      </div>
      <div className="mb-3">
        <Pills label="Which meetings" keys={MEETING_VIEW_KEYS} active={view} labelOf={(key) => MEETING_VIEW_LABEL[key]} hrefOf={(key) => href({ view: key === "scheduled" ? undefined : key, page: undefined, tick: undefined })} testid="meeting-register-view" />
      </div>
      <p className="mb-2 text-caption text-ink-muted">
        {MEETING_PERIOD_VIEWS.includes(view) ? periodText : "Every meeting in scope: the period doesn't apply."}
        {narrowed.length ? (
          <>
            {" "}Narrowed to: {narrowed.join(" · ")}.{" "}
            <Link href={href({ mstatus: undefined, tick: undefined, page: undefined })} className="link">
              Show all
            </Link>
          </>
        ) : null}
      </p>
      {capNote(data.page.total)}
      <ServerRegister rows={data.rows} rowKey={(row) => row.id} page={data.page} columns={(Object.keys(MEETING_COLUMN) as MeetingRegisterSort[]).map(meetingColumn)} sort={sort} dir={query.dir} size={query.size} searched={Boolean(query.q)} href={href} noun="meetings" testid="meeting-register-table" />
    </Card>
  );
}

