import { formatDate } from "@/lib/format/date";
import { reportCentreLinks } from "@/server/reports/register-reports";
import { canUseReports } from "@/server/settings/features";
import Link from "next/link";
import { Activity, AlarmClock, Briefcase, Building2, CheckCircle2, ClipboardList, Contact, FileText, Gauge, LayoutDashboard, Percent, Scale, UserCheck, Users } from "lucide-react";
import { AnalyticsPicker } from "@/features/analytics/AnalyticsPicker";
import { BarList } from "@/features/analytics/Charts";
import { ChartFrame } from "@/features/analytics/charts/ChartFrame";
import { DataGrid, type GridRow } from "@/features/analytics/grid/DataGrid";
import { ServerRegister, type RegisterColumn } from "@/features/analytics/grid/ServerRegister";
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
import type { AnalyticsView } from "@/lib/db/repositories/analytics-views.repository";
import { departmentChoices, loadPeopleRows, loadWorkforce, loadWorkload, peopleContext, registerOf, type PeopleContext } from "@/server/analytics/modules/people/data";
import { ackRate, avgDecisionHours, completionRate, MIN_RANK_VOLUME, onTimeRate, type GroupRow, type PersonRow } from "@/server/analytics/modules/people/rules";
import { PEOPLE_GROUP_KEYS, PEOPLE_GROUP_LABEL, PEOPLE_QUERY_SPEC, PEOPLE_TABS, WORKLOAD_RANK_LABEL, WORKLOAD_RANKS, type PeopleGroup, type PeopleSort, type PeopleTab } from "@/server/analytics/modules/people/spec";

// v1.105.0 (D-578..D-581; owner's Analytics brief §7 "07 People & Departments",
// Stage 1 audit §8 "v1.105.0"): People & Departments on the shared Analytics
// foundation, five tabs under one Apply-based filter bar. Merges the Analytics
// Center's Employee and Department boards (TD-071 retired for both). Every
// per-person number is the module's own count for that person and opens the
// module's register with that person (or department) and the same scope and
// period; group figures are sums of their people. Modules stay in separate
// columns and are never added into a score. Only the active tab loads.
type Query = Record<string, string | undefined>;

const TAB_ICON: Record<PeopleTab, typeof LayoutDashboard> = { overview: LayoutDashboard, employees: UserCheck, departments: Building2, workload: Scale, register: Contact };
const count = (value: number) => value.toLocaleString("en-IN");
const pct = (value: number | null) => (value === null ? "—" : `${value.toLocaleString("en-IN", { maximumFractionDigits: 1 })}%`);
const hours = (value: number | null) => (value === null ? "—" : `${value.toLocaleString("en-IN", { maximumFractionDigits: 1 })} h`);

// The links into the modules (the same scope, period and comparison).
interface Links {
  self: (changes: Query) => string;
  tab: (tab: PeopleTab, changes?: Query) => string;
  tasks: (view: string, changes?: Query) => string;
  approvals: (changes: Query) => string;
  info: (changes: Query) => string;
  meetings: (changes: Query) => string;
  tickets: (changes: Query) => string;
}

export async function PeopleAnalytics({ base, boards, soon, query, viewer, canExport, views }: { base: AnalyticsBase; boards: readonly BoardKey[]; soon: readonly BoardKey[]; query: Query; viewer: Viewer; canExport: boolean; views: AnalyticsView[] }) {
  const context = await peopleContext(viewer, { ...query, scope: query.scope ?? (base === "/admin/insights/analytics" ? "ORGANISATION" : undefined) });
  const { scope, scopes, period, previous, query: pq, global } = context;
  // Department Performance needs the Department board (My department(s) / Whole organisation).
  const departmentTab = boards.includes("departments");
  const tab: PeopleTab = pq.tab === "departments" && !departmentTab ? "overview" : pq.tab;
  const path = modulePath(base, "people");
  const choices = await departmentChoices(context);

  const listPart: Query = {
    group: tab === "register" && pq.group !== "employee" ? pq.group : undefined,
    rank: tab === "workload" && pq.rank !== "tasks_open" ? pq.rank : undefined,
    q: pq.q || undefined,
    sort: pq.sort ?? undefined,
    dir: pq.sort && pq.dir === "desc" ? "desc" : undefined,
    size: pq.size !== 25 ? String(pq.size) : undefined,
  };
  const carry: Query = { ...global, tab: tab === "overview" ? undefined : tab, ...listPart };
  const moduleBase: Query = { scope: global.scope, period: global.period, from: global.from, to: global.to, compare: global.compare };
  const deptOnly = pq.departmentId;
  const links: Links = {
    self: (changes) => moduleHref(path, carry, changes),
    tab: (key, changes = {}) => moduleHref(path, { ...global, tab: key === "overview" ? undefined : key }, changes),
    tasks: (view, changes = {}) => moduleHref(modulePath(base, "tasks"), { ...moduleBase, tab: "register", view: view === "created" ? undefined : view, dept: deptOnly === null ? undefined : String(deptOnly) }, changes),
    approvals: (changes) => moduleHref(modulePath(base, "approvals"), moduleBase, changes),
    info: (changes) => moduleHref(modulePath(base, "information"), moduleBase, changes),
    meetings: (changes) => moduleHref(modulePath(base, "meetings"), moduleBase, changes),
    tickets: (changes) => moduleHref(modulePath(base, "tickets"), moduleBase, changes),
  };
  const exportHref = (kind: string, format: "csv" | "xlsx") => moduleExportHref("people", carry, kind, format);
  // v1.109.0 (TD-108): IT also get the same list in the Report Centre (background, up to 50,000 rows).
  const reportHref = canExport ? reportCentreLinks("people", carry, await canUseReports(viewer)) : undefined;
  const exportKinds: Record<PeopleTab, { kind: string; label: string }[]> = {
    overview: [{ kind: "employees", label: "Employee performance" }],
    employees: [{ kind: "employees", label: "Employee performance" }],
    departments: context.departmentsAllowed ? [{ kind: "departments", label: "Department performance" }] : [],
    workload: [{ kind: "employees", label: "Employee performance" }],
    register: [{ kind: "register", label: `Employee register (${PEOPLE_GROUP_LABEL[pq.group].toLowerCase()})` }],
  };

  const departmentName = deptOnly === null ? null : deptOnly === 0 ? "No department" : (choices.find((item) => item.id === deptOnly)?.name ?? "one department");
  const chipList: (FilterChip | null)[] = [
    departmentName ? { key: "dept", label: `Department (now): ${departmentName}`, removeHref: links.self({ dept: undefined, page: undefined }) } : null,
    tab === "register" && pq.group !== "employee" ? { key: "group", label: `Grouped by: ${PEOPLE_GROUP_LABEL[pq.group]}`, removeHref: links.self({ group: undefined, page: undefined, sort: undefined }) } : null,
    tab === "workload" && pq.rank !== "tasks_open" ? { key: "rank", label: `Ranked by: ${WORKLOAD_RANK_LABEL[pq.rank]}`, removeHref: links.self({ rank: undefined }) } : null,
    context.compare === "LAST_YEAR" ? { key: "compare", label: "Compared with: same period last year", removeHref: links.self({ compare: undefined }) } : null,
  ];
  const chips = chipList.filter((chip): chip is FilterChip => Boolean(chip));
  const activeCount = chips.length + (period.key !== "30d" ? 1 : 0);
  const resetHref = moduleHref(path, { scope: scope.kind, tab: tab === "overview" ? undefined : tab });
  const fields: FilterField[] = [
    { id: "pf-dept", name: "dept", label: "Department (now)", icon: "department", all: "All departments", value: global.dept ?? "", options: [{ value: "0", label: "No department" }, ...choices.map((item) => ({ value: String(item.id), label: item.name }))] },
    ...(tab === "register" ? [{ id: "pf-group", name: "group", label: "Group by", icon: "group" as const, value: pq.group, options: PEOPLE_GROUP_KEYS.map((key) => ({ value: key, label: PEOPLE_GROUP_LABEL[key] })) }] : []),
    ...(tab === "workload" ? [{ id: "pf-rank", name: "rank", label: "Rank by", icon: "status" as const, value: pq.rank, options: WORKLOAD_RANKS.map((key) => ({ value: key, label: WORKLOAD_RANK_LABEL[key] })) }] : []),
  ];
  const periods = (Object.keys(PERIOD_LABEL) as PeriodKey[]).map((key) => ({ value: key, label: PERIOD_LABEL[key] }));
  const scopeChoices = scopes.filter((item) => item.kind !== "APPROVALS" && item.kind !== "TASKS").map((item) => ({ value: item.kind, label: item.kind === "MINE" ? "Me only" : item.label }));
  const viewQuery = cleanViewQuery({ ...carry }, PEOPLE_QUERY_SPEC);
  const rows = await loadPeopleRows(context);

  return (
    <AnalyticsShell
      base={base}
      module="people"
      title="People & Departments"
      description="Each person's and each department's work, module by module: requests, approval steps, tasks, information, meeting actions and tickets, kept in separate columns."
      meta={`${scope.label} · ${period.key === "custom" ? period.label : `${period.label}: ${formatDate(period.from)} – ${formatDate(period.to)}`} · compared with ${formatDate(previous.from)} – ${formatDate(previous.to)} · India time (UTC+5:30)`}
      refreshedAt={context.now}
      refreshHref={links.self({})}
      refreshNote="Figures are worked out when the page opens. Period columns use each record's own date (raised, created, completed, decided or published); “now” columns ignore the period. People count by their department and reporting manager today."
      actions={
        <>
          <AnalyticsPicker boards={BOARDS.filter((item) => boards.includes(item.key) || soon.includes(item.key)).map((item) => ({ value: item.key, label: item.label, href: analyticsHref(base, { board: item.key, scope: scope.kind, period: query.period, from: query.from, to: query.to, compare: query.compare }), disabled: !boards.includes(item.key) }))} board={tab === "departments" ? "departments" : "employees"} scope={scope.kind} compact />
          <Link href={`${base}/metrics#p_headcount`} className="link text-label">
            How these are worked out
          </Link>
          <SavedViewMenu target={viewTarget("people")} views={views} hrefOf={(saved) => moduleHref(path, saved)} query={viewQuery} />
          {canExport && exportKinds[tab].length > 0 && <ExportMenu items={exportKinds[tab]} href={exportHref} reportHref={reportHref} testid="people-export-menu" />}
        </>
      }
      filters={
        <>
          <FilterToolbar
            id="people-filters"
            label="Filter people analytics"
            action={path}
            keep={{ tab: tab === "overview" ? undefined : tab, compare: global.compare, size: listPart.size, q: listPart.q, sort: listPart.sort, dir: listPart.dir }}
            scopes={scopeChoices}
            scope={scope.kind}
            periods={periods}
            period={period.key}
            from={period.from}
            to={period.to}
            fields={fields}
            activeCount={activeCount}
            resetHref={resetHref}
            testid="people-filter-bar"
            prefix="pf"
          />
          <FilterChips chips={chips} resetHref={resetHref} />
        </>
      }
      tabs={<ModuleTabs label="People analytics sections" testid="people-tabs" tabTestId={(key) => `people-tab-${key}`} active={tab} tabs={PEOPLE_TABS.filter((item) => item.key !== "departments" || departmentTab).map((item) => ({ key: item.key, label: item.label, href: links.tab(item.key), icon: TAB_ICON[item.key] }))} />}
    >
      <div data-testid="people-analytics" data-tab={tab}>
        <p className="mb-4 text-caption text-ink-muted">
          {scope.kind === "TEAM" ? `${TEAM_RULE} ` : ""}People count by their department and reporting manager today (no history of moves is stored). Approvals, tasks, information, meetings and tickets are separate columns, never added into one score: these are workload and delivery indicators, not productivity ratings.
        </p>
        {tab === "overview" && <Overview context={context} rows={rows} links={links} />}
        {tab === "employees" && <Employees context={context} rows={rows} links={links} />}
        {tab === "departments" && <Departments context={context} rows={rows} links={links} />}
        {tab === "workload" && <Workload context={context} rows={rows} links={links} />}
        {tab === "register" && <Register context={context} rows={rows} links={links} />}
      </div>
    </AnalyticsShell>
  );
}

const Card = ChartFrame;
const compareText = (context: PeopleContext) => (context.compare === "LAST_YEAR" ? "same period last year" : "previous period");
const linked = (value: number, href: string | null, testid?: string, className = "") =>
  value > 0 && href ? (
    <Link href={href} className={`link tabular-nums ${className}`} data-testid={testid}>
      {count(value)}
    </Link>
  ) : (
    <span className="tabular-nums">{count(value)}</span>
  );

// --- Workforce Overview -------------------------------------------------------------------------
async function Overview({ context, rows, links }: { context: PeopleContext; rows: PersonRow[]; links: Links }) {
  const data = await loadWorkforce(context, rows);
  const { totals: t, departments } = data;
  const { access } = context;
  const against = compareText(context);
  return (
    <div className="space-y-5">
      <section aria-label="Workforce now and in the period" className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="people-kpis">
        <KpiTile metric="p_headcount" icon={Users} tint="blue" label="Total employees" value={count(data.headcount)} href={links.tab("register")} testid="kpi-headcount" note="Active accounts in the scope" />
        <KpiTile metric="p_active_period" icon={Activity} tint="green" label="Active in the period" value={count(data.activeInPeriod)} href={links.tab("employees")} testid="kpi-active" note="Raised, decided, completed, published or acknowledged something" />
        <KpiTile metric="p_with_open_work" icon={Briefcase} tint="amber" label="With open work now" value={count(data.withOpenWork)} href={links.tab("workload")} testid="kpi-with-work" note="Any open task, step, acknowledgement, action or ticket" />
        {access.task && <KpiTile metric="p_avg_open_tasks" icon={Gauge} tint="blue" label="Average open tasks" value={data.avgOpenTasks === null ? "—" : String(data.avgOpenTasks)} href={links.tasks("open")} testid="kpi-avg-open" note={`${count(t.tasksOpen)} open tasks ÷ ${count(data.headcount)} employees`} />}
        {access.task && <KpiTile metric="x_tasks_overdue" icon={AlarmClock} tint="red" label="Overdue tasks" value={count(t.tasksOverdue)} href={links.tasks("overdue")} testid="kpi-tasks-overdue" note="Open and past the due date (Task Analytics)" />}
        {access.approval && <KpiTile metric="overdue_tasks" icon={AlarmClock} tint="red" label="Approval steps overdue" value={count(t.approvalsOverdue)} href={links.approvals({ tab: "approvers" })} testid="kpi-steps-overdue" note={`${count(t.waiting)} steps waiting (Approver Performance)`} />}
        {access.task && <KpiTile metric="x_task_completion" icon={Percent} tint="green" label="Task completion rate" value={pct(completionRate(t))} href={links.tasks("created")} testid="kpi-completion" note="Of the tasks created in the period (not cancelled); one rate for everyone, not an average of people's rates" />}
        {access.task && <KpiTile metric="x_tasks_completed" icon={CheckCircle2} tint="green" label="Tasks completed" value={count(t.tasksCompleted)} href={links.tasks("completed")} testid="kpi-tasks-completed" compare={{ now: t.tasksCompleted, before: t.tasksCompletedBefore, against }} />}
      </section>
      {access.task || access.approval || access.meeting || access.ticket ? (
        <p className="text-caption text-ink-muted" data-testid="people-overdue-note">
          Overdue work is shown per module, never added up: {[access.task ? `${count(t.tasksOverdue)} tasks` : null, access.approval ? `${count(t.approvalsOverdue)} approval steps` : null, access.meeting ? `${count(t.actionsOverdue)} meeting actions` : null, access.ticket ? `${count(t.ticketsOverdue)} tickets` : null].filter(Boolean).join(" · ")} overdue now.
        </p>
      ) : null}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <BarList
          title="Department performance: tasks completed in the period"
          rows={departments.filter((row) => row.figures.tasksCompleted + row.figures.tasksOpen > 0).map((row) => ({ label: row.label, value: row.figures.tasksCompleted, href: row.id !== null ? links.tasks("completed", { dept: String(row.id) }) : undefined, note: `${count(row.figures.tasksOpen)} open · ${count(row.figures.tasksOverdue)} overdue · completion ${pct(completionRate(row.figures))}` }))}
          empty="No tasks in this period."
        />
        <BarList title="Workforce distribution: employees by department" rows={departments.filter((row) => row.people > 0).map((row) => ({ label: row.label, value: row.people, href: links.tab("register", { dept: String(row.id ?? 0) }), note: `${count(row.members - row.people)} inactive with figures` }))} empty="No people in this scope." />
        <BarList title="Workload distribution: employees by open tasks" rows={data.bands.map((band) => ({ label: band.label, value: band.people }))} empty="No people in this scope." />
        <BarList
          title={`Ranked by task on-time rate (people with ${MIN_RANK_VOLUME}+ tasks completed with a due date)`}
          unit="percent"
          rows={data.topOnTime.map((row) => ({ label: row.label, value: onTimeRate(row.figures), href: links.tasks("completed", { assignee: String(row.id), timely: "on_time" }), note: `${count(row.figures.tasksOnTime)} of ${count(row.figures.tasksOnTime + row.figures.tasksLate)} by the due date (partial: the due date each task has now)` }))}
          empty={`Nobody completed ${MIN_RANK_VOLUME} or more tasks with a due date in this period, so no ranking is shown.`}
        />
      </div>
    </div>
  );
}

// --- Columns shared by Employee Performance, Department Performance and the Register -------------
type Col = RegisterColumn<GroupRow>;
function figureColumns(context: PeopleContext, links: Links, who: (row: GroupRow) => { person?: number; dept?: number } | null): Col[] {
  const { access } = context;
  const personOf = (row: GroupRow) => who(row);
  const tasks = (view: string, extra: Query = {}) => (row: GroupRow) => {
    const w = personOf(row);
    if (!w) return null;
    return links.tasks(view, { ...(w.person ? { assignee: String(w.person) } : {}), ...(w.dept !== undefined ? { dept: String(w.dept) } : {}), ...extra });
  };
  const cols: (Col | null)[] = [
    access.approval ? { key: "raised", label: "Requests raised", numeric: true, cell: (row) => linked(row.figures.raised, ((w) => (w?.person ? links.approvals({ tab: "register", view: "raised", raiser: String(w.person) }) : w?.dept !== undefined && context.scope.kind === "ORGANISATION" && w.dept > 0 ? links.approvals({ tab: "register", view: "raised", department: String(w.dept) }) : null))(personOf(row))) } : null,
    access.approval ? { key: "decisions", label: "Decisions", numeric: true, cell: (row) => linked(row.figures.decisions, ((w) => (w?.person ? links.approvals({ tab: "approvers", approver: String(w.person) }) : null))(personOf(row))) } : null,
    access.approval ? { key: "waiting", label: "Steps waiting", numeric: true, cell: (row) => linked(row.figures.waiting, ((w) => (w?.person ? links.approvals({ tab: "register", view: "pending", approver: String(w.person) }) : null))(personOf(row))) } : null,
    access.approval ? { key: "approvals_overdue", label: "Steps overdue", numeric: true, cell: (row) => linked(row.figures.approvalsOverdue, ((w) => (w?.person ? links.approvals({ tab: "register", view: "overdue", approver: String(w.person) }) : null))(personOf(row)), undefined, "font-semibold text-danger-600") } : null,
    access.task ? { key: "tasks_assigned", label: "Tasks assigned", numeric: true, cell: (row) => linked(row.figures.tasksAssigned, tasks("created")(row)) } : null,
    access.task ? { key: "tasks_completed", label: "Tasks completed", numeric: true, cell: (row) => linked(row.figures.tasksCompleted, tasks("completed")(row), row.group === "employee" ? `person-${row.id}-tasks-completed` : `dept-${row.id ?? 0}-tasks-completed`) } : null,
    access.task ? { key: "tasks_open", label: "Tasks open", numeric: true, cell: (row) => linked(row.figures.tasksOpen, tasks("open")(row)) } : null,
    access.task ? { key: "tasks_overdue", label: "Tasks overdue", numeric: true, cell: (row) => linked(row.figures.tasksOverdue, tasks("overdue")(row), undefined, "font-semibold text-danger-600") } : null,
    access.task ? { key: "on_time", label: "On time", numeric: true, cell: (row) => <span className="tabular-nums">{pct(onTimeRate(row.figures))}</span> } : null,
    access.information ? { key: "info_published", label: "Info published", numeric: true, cell: (row) => linked(row.figures.infoPublished, ((w) => (w?.person ? links.info({ tab: "register", view: "published", sender: String(w.person) }) : null))(personOf(row))) } : null,
    access.information ? { key: "acks_pending", label: "Acks pending", numeric: true, cell: (row) => linked(row.figures.acksPending, ((w) => (w?.person ? links.info({ tab: "register", list: "recipients", basis: "received", rview: "pending", rperson: String(w.person) }) : w?.dept !== undefined ? links.info({ tab: "register", list: "recipients", basis: "received", rview: "pending", rdept: String(w.dept) }) : null))(personOf(row))) } : null,
    access.meeting ? { key: "actions_open", label: "Meeting actions open", numeric: true, cell: (row) => linked(row.figures.actionsOpen, ((w) => (w?.person ? links.meetings({ tab: "actions", aview: "now_open", owner: String(w.person) }) : null))(personOf(row))) } : null,
    access.ticket ? { key: "tickets_open", label: "Tickets open", numeric: true, cell: (row) => linked(row.figures.ticketsOpen, ((w) => (w?.person ? links.tickets({ tab: "register", view: "open", assignee: String(w.person) }) : null))(personOf(row))) } : null,
  ];
  return cols.filter((col): col is Col => col !== null);
}

const personColumn: Col = { key: "name", label: "Employee", cardTitle: true, cell: (row) => (row.active ? row.label : <span>{row.label} <span className="text-caption text-ink-muted">(inactive)</span></span>) };
const departmentColumn: Col = { key: "department", label: "Department", cell: (row) => row.department ?? "No department" };

function SearchBox({ action, keep, value, label, placeholder }: { action: string; keep: Query; value: string; label: string; placeholder: string }) {
  return (
    <form method="get" action={action} role="search" aria-label={label} className="mb-3 flex w-full max-w-sm items-center gap-2">
      {Object.entries(keep).map(([name, item]) => (item ? <input key={name} type="hidden" name={name} value={item} /> : null))}
      <label htmlFor="people-q" className="sr-only">
        {label}
      </label>
      <input id="people-q" name="q" type="search" defaultValue={value} maxLength={100} placeholder={placeholder} className="field-input field-compact" data-testid="people-search" />
      <button type="submit" className="btn-secondary btn-compact whitespace-nowrap">
        Search
      </button>
    </form>
  );
}
const searchKeep = (links: Links): { action: string; keep: Query } => {
  const href = links.self({ q: undefined, page: undefined });
  const [action, search] = href.split("?") as [string, string | undefined];
  return { action, keep: Object.fromEntries(new URLSearchParams(search ?? "").entries()) };
};

// --- Employee Performance ------------------------------------------------------------------------
async function Employees({ context, rows, links }: { context: PeopleContext; rows: PersonRow[]; links: Links }) {
  const { query } = context;
  const register = registerOf(rows, "employee", query);
  const against = compareText(context);
  const columns: Col[] = [
    personColumn,
    departmentColumn,
    ...figureColumns(context, links, (row) => (row.id ? { person: row.id } : null)),
    ...(context.access.task ? [{ key: "tasks_completed_before", label: `Completed, ${against}`, numeric: true, cell: (row: GroupRow) => <span className="tabular-nums">{count(row.figures.tasksCompletedBefore)}</span> } satisfies Col] : []),
    ...(context.access.approval ? [{ key: "decisions_avg", label: "Avg decision", numeric: true, sortable: false, cell: (row: GroupRow) => <span className="tabular-nums">{hours(avgDecisionHours(row.figures))}</span> } satisfies Col] : []),
  ];
  const sort = query.sort && columns.some((column) => column.key === query.sort) ? (query.sort as PeopleSort) : null;
  const search = searchKeep(links);
  return (
    <Card title={`Employee performance: ${count(register.page.total)} people`} note="Each person's own records, module by module (approval steps they hold, tasks assigned to them, information they sent or received, meeting actions they own, tickets assigned to them). Each count opens the module's register with that person. Sort any column; the server sorts, then pages." testid="people-employees">
      <SearchBox action={search.action} keep={search.keep} value={query.q} label="Search employees" placeholder="Name, department, designation, manager" />
      <ServerRegister rows={register.rows} rowKey={(row) => row.key} page={register.page} columns={columns} sort={sort} dir={query.dir} size={query.size} searched={Boolean(query.q)} href={links.self} noun="people" minWidth="min-w-[1200px]" testid="employee-table" />
    </Card>
  );
}

// --- Department Performance ----------------------------------------------------------------------
async function Departments({ context, rows, links }: { context: PeopleContext; rows: PersonRow[]; links: Links }) {
  if (!context.departmentsAllowed) {
    return <p className="card px-4 py-6 text-label text-ink-muted" data-testid="people-departments-note">Department performance is for heads of department (their departments) and the IT team. Choose &ldquo;My department&rdquo; or &ldquo;Whole organisation&rdquo; in Scope.</p>;
  }
  const { query } = context;
  const register = registerOf(rows, "department", { ...query, q: query.q });
  const all = register.all;
  const columns: Col[] = [
    { key: "name", label: "Department", cardTitle: true, cell: (row) => row.label },
    { key: "people", label: "People", numeric: true, cell: (row) => <Link href={links.tab("register", { dept: String(row.id ?? 0) })} className="link tabular-nums">{count(row.people)}</Link> },
    ...(context.access.approval ? [{ key: "raised_open", label: "Requests open", numeric: true, cell: (row: GroupRow) => <span className="tabular-nums">{count(row.figures.raisedOpen)}</span> } satisfies Col, { key: "raised_overdue", label: "Requests overdue", numeric: true, cell: (row: GroupRow) => <span className="tabular-nums">{count(row.figures.raisedOverdue)}</span> } satisfies Col] : []),
    ...figureColumns(context, links, (row) => ({ dept: row.id ?? 0 })),
    ...(context.access.task ? [{ key: "completion", label: "Task completion", numeric: true, cell: (row: GroupRow) => <span className="tabular-nums">{pct(completionRate(row.figures))}</span> } satisfies Col] : []),
    ...(context.access.information ? [{ key: "ack_rate", label: "Ack rate", numeric: true, cell: (row: GroupRow) => <span className="tabular-nums">{pct(ackRate(row.figures))}</span> } satisfies Col] : []),
  ];
  const sort = query.sort && columns.some((column) => column.key === query.sort) ? (query.sort as PeopleSort) : null;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {context.access.approval && <BarList title="Requests raised, by department" rows={all.map((row) => ({ label: row.label, value: row.figures.raised, note: `${count(row.figures.raisedOpen)} open · ${count(row.figures.raisedOverdue)} with an overdue step` }))} empty="No requests in this period." />}
        {context.access.task && <BarList title="Tasks completed, by department" rows={all.map((row) => ({ label: row.label, value: row.figures.tasksCompleted, href: links.tasks("completed", { dept: String(row.id ?? 0) }), note: `${count(row.figures.tasksOpen)} open · on time ${pct(onTimeRate(row.figures))}` }))} empty="No tasks in this period." />}
      </div>
      <Card title={`Department performance: ${count(register.page.total)} departments`} note="Each department's people (their department today, Q3): requests by the raiser, approval steps by the approver, tasks by the assignee, information by the sender, acknowledgements by the recipient, meeting actions by the owner, tickets by the assignee. A department's figure is the sum of its people's; its rates are worked out from those sums." testid="people-departments">
        <ServerRegister rows={register.rows} rowKey={(row) => row.key} page={register.page} columns={columns} sort={sort} dir={query.dir} size={query.size} searched={Boolean(query.q)} href={links.self} noun="departments" minWidth="min-w-[1200px]" testid="department-table" />
      </Card>
    </div>
  );
}

// --- Workload Distribution -----------------------------------------------------------------------
async function Workload({ context, rows, links }: { context: PeopleContext; rows: PersonRow[]; links: Links }) {
  const data = await loadWorkload(context, rows);
  const { access } = context;
  const rankLabel = WORKLOAD_RANK_LABEL[data.rank];
  const matrixColumns = [{ label: "Department" }, { label: "People", numeric: true }, ...(access.task ? [{ label: "Tasks open", numeric: true }, { label: "Tasks overdue", numeric: true }, { label: "Completed in the period", numeric: true }] : []), ...(access.approval ? [{ label: "Steps waiting", numeric: true }, { label: "Steps overdue", numeric: true }] : []), ...(access.information ? [{ label: "Acks pending", numeric: true }] : []), ...(access.meeting ? [{ label: "Actions open", numeric: true }] : []), ...(access.ticket ? [{ label: "Tickets open", numeric: true }] : [])];
  const matrix: GridRow[] = data.departments.map((row) => {
    const f = row.figures;
    const dept = String(row.id ?? 0);
    const cells = [row.label, count(row.people), ...(access.task ? [linked(f.tasksOpen, links.tasks("open", { dept })), linked(f.tasksOverdue, links.tasks("overdue", { dept }), undefined, "font-semibold text-danger-600"), linked(f.tasksCompleted, links.tasks("completed", { dept }))] : []), ...(access.approval ? [count(f.waiting), count(f.approvalsOverdue)] : []), ...(access.information ? [count(f.acksPending)] : []), ...(access.meeting ? [count(f.actionsOpen)] : []), ...(access.ticket ? [count(f.ticketsOpen)] : [])];
    const sort = [row.label, row.people, ...(access.task ? [f.tasksOpen, f.tasksOverdue, f.tasksCompleted] : []), ...(access.approval ? [f.waiting, f.approvalsOverdue] : []), ...(access.information ? [f.acksPending] : []), ...(access.meeting ? [f.actionsOpen] : []), ...(access.ticket ? [f.ticketsOpen] : [])];
    return { key: row.key, cells, sort, search: row.label };
  });
  const rankHref = (row: GroupRow) => {
    const person = String(row.id);
    switch (data.rank) {
      case "tasks_open":
        return links.tasks("open", { assignee: person });
      case "tasks_overdue":
        return links.tasks("overdue", { assignee: person });
      case "waiting":
        return links.approvals({ tab: "register", view: "pending", approver: person });
      case "acks_pending":
        return links.info({ tab: "register", list: "recipients", basis: "received", rview: "pending", rperson: person });
      case "actions_open":
        return links.meetings({ tab: "actions", aview: "now_open", owner: person });
      case "tickets_open":
        return links.tickets({ tab: "register", view: "open", assignee: person });
    }
  };
  const value = (row: GroupRow) => (data.rank === "tasks_open" ? row.figures.tasksOpen : data.rank === "tasks_overdue" ? row.figures.tasksOverdue : data.rank === "waiting" ? row.figures.waiting : data.rank === "acks_pending" ? row.figures.acksPending : data.rank === "actions_open" ? row.figures.actionsOpen : row.figures.ticketsOpen);
  return (
    <div className="space-y-5">
      <p className="text-caption text-ink-muted">Workload is counted per module and never added across modules. Rankings show one stated count; they say where work sits, not how well anyone works.</p>
      <section aria-label="Workload concentration" className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="people-workload-kpis">
        <KpiTile metric="p_concentration" icon={Scale} tint="amber" label={`Held by the top 5: ${rankLabel.toLowerCase()}`} value={pct(data.concentration.share)} testid="kpi-concentration" note={data.concentration.total ? `${count(data.concentration.total)} in all, held by ${count(data.concentration.holders)} people` : "Nobody holds any"} />
        {data.overdue.map((item) => (
          <KpiTile key={item.module} metric={item.module === "tasks" ? "x_tasks_overdue" : item.module === "approvals" ? "overdue_tasks" : item.module === "meetings" ? "p_meeting_actions" : "p_tickets_assigned"} icon={AlarmClock} tint="red" label={item.label} value={count(item.value)} href={item.module === "tasks" ? links.tasks("overdue") : item.module === "approvals" ? links.approvals({ tab: "approvers" }) : item.module === "meetings" ? links.meetings({ tab: "actions", aview: "now_overdue" }) : links.tickets({ tab: "register", view: "overdue" })} testid={`kpi-overdue-${item.module}`} />
        ))}
      </section>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <BarList title={`Assignee ranking: ${rankLabel.toLowerCase()} (top 15)`} rows={data.ranking.map((row) => ({ label: row.label, value: value(row), href: rankHref(row), note: row.department ?? "No department" }))} empty={`Nobody has any ${rankLabel.toLowerCase()}.`} />
        {access.task && <BarList title="Open vs completed tasks, by department" rows={data.departments.filter((row) => row.figures.tasksOpen + row.figures.tasksCompleted > 0).map((row) => ({ label: row.label, value: row.figures.tasksOpen, href: links.tasks("open", { dept: String(row.id ?? 0) }), note: `open now · ${count(row.figures.tasksCompleted)} completed in the period` }))} empty="No tasks." />}
        <BarList title="Overdue distribution, by module (now)" rows={data.overdue.map((item) => ({ label: item.label, value: item.value }))} empty="Nothing overdue." />
      </div>
      <Card title="Department matrix" note="Open and overdue work now, and tasks completed in the period, by the people's department today. Task counts open the Task Register for that department." testid="people-department-matrix">
        <DataGrid caption="Workload by department" columns={matrixColumns} rows={matrix} noun="departments" searchable={false} minWidth="min-w-[880px]" dense />
      </Card>
      <Card title="Employee matrix" note={`Every person in the scope, sorted by ${rankLabel.toLowerCase()} (change it in Rank by). Counts open the module's register with that person.`} testid="people-employee-matrix">
        <EmployeeMatrix context={context} rows={rows} links={links} />
      </Card>
      {access.task && (
        <Card title="Not counted here" note="What the stored data can't show.">
          <Unavailable title="Capacity and utilisation" why="Working hours per person are not recorded, so capacity or utilisation isn't worked out (task time logs exist but aren't a capacity)." />
        </Card>
      )}
    </div>
  );
}

function EmployeeMatrix({ context, rows, links }: { context: PeopleContext; rows: PersonRow[]; links: Links }) {
  const { query } = context;
  const sorted = registerOf(rows, "employee", { ...query, sort: query.sort ?? query.rank, dir: query.sort ? query.dir : "desc" });
  const columns: Col[] = [personColumn, departmentColumn, ...figureColumns(context, links, (row) => (row.id ? { person: row.id } : null)).filter((col) => !["raised", "decisions", "info_published", "tasks_assigned", "on_time"].includes(col.key))];
  const sort = query.sort && columns.some((column) => column.key === query.sort) ? (query.sort as PeopleSort) : (columns.some((column) => column.key === query.rank) ? query.rank : null);
  return <ServerRegister rows={sorted.rows} rowKey={(row) => row.key} page={sorted.page} columns={columns} sort={sort} dir={query.sort ? query.dir : "desc"} size={query.size} searched={Boolean(query.q)} href={links.self} noun="people" minWidth="min-w-[900px]" testid="people-workload-register" />;
}

// --- Employee Register --------------------------------------------------------------------------
async function Register({ context, rows, links }: { context: PeopleContext; rows: PersonRow[]; links: Links }) {
  const { query } = context;
  const group: PeopleGroup = query.group;
  const register = registerOf(rows, group, query);
  const lead: Col[] =
    group === "employee"
      ? [
          personColumn,
          departmentColumn,
          { key: "designation", label: "Designation", cell: (row) => row.designation ?? "—" },
          { key: "manager", label: "Reporting manager", cell: (row) => row.manager ?? "—" },
        ]
      : [
          { key: "name", label: PEOPLE_GROUP_LABEL[group], cardTitle: true, cell: (row) => row.label },
          { key: "people", label: "People", numeric: true, cell: (row) => (group === "department" ? <Link href={links.self({ group: undefined, dept: String(row.id ?? 0), page: undefined })} className="link tabular-nums" data-testid="group-people">{count(row.people)}</Link> : <span className="tabular-nums">{count(row.people)}</span>) },
        ];
  const columns: Col[] = [...lead, ...figureColumns(context, links, (row) => (group === "employee" && row.id ? { person: row.id } : group === "department" ? { dept: row.id ?? 0 } : null))];
  const sort = query.sort && columns.some((column) => column.key === query.sort) ? (query.sort as PeopleSort) : null;
  const search = searchKeep(links);
  return (
    <Card title={`Employee register: ${count(register.page.total)} ${group === "employee" ? "people" : "groups"}`} note={group === "employee" ? "Everyone in the scope (active, and inactive people who still have figures), with their department, designation and reporting manager today, and each module's figures. Group by Department, Head of department or Reporting manager to add them up." : `Grouped by ${PEOPLE_GROUP_LABEL[group].toLowerCase()} (today's). A group's figures are the sums of its people's; counts that open a register do so for a department; HOD and manager groups show sums only.`} testid="people-register">
      <SearchBox action={search.action} keep={search.keep} value={query.q} label="Search the register" placeholder={group === "employee" ? "Name, department, designation, manager" : `${PEOPLE_GROUP_LABEL[group]} name`} />
      <ServerRegister rows={register.rows} rowKey={(row) => row.key} page={register.page} columns={columns} sort={sort} dir={query.dir} size={query.size} searched={Boolean(query.q)} href={links.self} noun={group === "employee" ? "people" : "groups"} minWidth="min-w-[1200px]" testid="people-register-table" />
      <p className="mt-2 text-caption text-ink-muted" data-testid="people-register-icons">
        <ClipboardList className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
        Requests by the raiser · decisions and steps by the approver · tasks by the assignee · <FileText className="mx-1 inline h-3.5 w-3.5" aria-hidden="true" />information by the sender, acknowledgements by the recipient · meeting actions by the owner · tickets by the assignee.
      </p>
    </Card>
  );
}
