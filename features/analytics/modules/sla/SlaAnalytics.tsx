import { formatDate, formatDateTime } from "@/lib/format/date";
import { reportCentreLinks } from "@/server/reports/register-reports";
import { canUseReports } from "@/server/settings/features";
import Link from "next/link";
import { CheckCircle2, ClipboardList, Gauge, Hourglass, LayoutDashboard, LineChart as LineIcon, Percent, ShieldAlert, Timer, TriangleAlert } from "lucide-react";
import { AnalyticsPicker } from "@/features/analytics/AnalyticsPicker";
import { BarList, LineChart } from "@/features/analytics/Charts";
import { ChartFrame } from "@/features/analytics/charts/ChartFrame";
import { Donut, type Slice } from "@/features/analytics/charts/Composition";
import { DataGrid, type GridRow } from "@/features/analytics/grid/DataGrid";
import { ServerRegister, type RegisterColumn } from "@/features/analytics/grid/ServerRegister";
import { KpiTile } from "@/features/analytics/kpi/KpiTile";
import { AnalyticsShell } from "@/features/analytics/shell/AnalyticsShell";
import { ModuleTabs } from "@/features/analytics/shell/ModuleTabs";
import { FilterToolbar, type FilterField } from "@/features/analytics/shell/FilterToolbar";
import { FilterChips, type FilterChip } from "@/features/analytics/shell/FilterChips";
import { ExportMenu, exportHref as moduleExportHref } from "@/features/analytics/shell/ExportMenu";
import { SavedViewMenu } from "@/features/analytics/shell/SavedViewMenu";
import { NotEnoughHistory, Unavailable } from "@/features/analytics/states/States";
import { BOARDS, monthLabel, type BoardKey } from "@/server/analytics/center";
import { PERIOD_LABEL, type PeriodKey } from "@/server/analytics/periods";
import type { Viewer } from "@/server/analytics/scope";
import { analyticsHref } from "@/server/analytics/core/legacy";
import { moduleHref } from "@/server/analytics/core/query";
import { modulePath, type AnalyticsBase } from "@/server/analytics/core/registry";
import { cleanViewQuery, viewTarget } from "@/server/analytics/core/views";
import { TEAM_RULE } from "@/server/analytics/core/team";
import { MODULE_SINCE } from "@/server/analytics/dictionary";
import type { AnalyticsView } from "@/lib/db/repositories/analytics-views.repository";
import { loadBreachRegister, loadSlaChoices, loadSlaCounts, loadSlaOverview, loadSlaTrends, slaContext, type ModuleSla, type SlaContext, type SlaGroupRow, type SlaRow } from "@/server/analytics/modules/sla/data";
import { addCounts, breaches, compliance, durationText, emptyCounts, recordPath, SLA_DATE_BASIS, SLA_DUE_TEXT, SLA_TIME_BASIS, TIME_BASIS_TEXT, type StateCounts } from "@/server/analytics/modules/sla/rules";
import {
  priorityLabel,
  SEVERITY_KEYS,
  SEVERITY_LABEL,
  SLA_COMPARE_KEYS,
  SLA_COMPARE_LABEL,
  SLA_MODULE_LABEL,
  SLA_MODULE_SHORT,
  SLA_QUERY_SPEC,
  SLA_STATE_LABEL,
  SLA_TABS,
  SLA_VIEW_KEYS,
  SLA_VIEW_LABEL,
  type SlaModule,
  type SlaSort,
  type SlaTab,
  type SlaView,
} from "@/server/analytics/modules/sla/spec";

// v1.105.0 (D-582..D-586; owner's Analytics brief §7 "08 SLA & Compliance",
// Stage 1 audit §8 "v1.105.0"): SLA & Compliance on the shared Analytics
// foundation, four tabs under one Apply-based filter bar. Replaces the
// Analytics Center's SLA board (TD-071 retired for it). Compliance is shown per
// module, only where due rules and timestamps exist; Information reads "Not
// available". Working-hours SLAs (approval steps) are labelled apart from
// calendar ones. The overall figure is a labelled count-weighted rate.
// Every number opens the Breach Register with the same filters; every
// register row opens the record. Only the active tab loads.
type Query = Record<string, string | undefined>;

const TAB_ICON: Record<SlaTab, typeof LayoutDashboard> = { overview: LayoutDashboard, modules: Gauge, trends: LineIcon, register: ClipboardList };
const count = (value: number) => value.toLocaleString("en-IN");
const pct = (value: number | null) => (value === null ? "—" : `${value.toLocaleString("en-IN", { maximumFractionDigits: 1 })}%`);
const MODULE_COLOR: Record<SlaModule, string> = { approvals: "--color-chart-1", tasks: "--color-chart-3", tickets: "--color-chart-5", meetings: "--color-chart-6" };
const MODULE_MARKER: Record<SlaModule, "circle" | "square" | "diamond"> = { approvals: "circle", tasks: "square", tickets: "diamond", meetings: "circle" };
const MODULE_DASH: Record<SlaModule, string | undefined> = { approvals: undefined, tasks: "6 3", tickets: "4 4", meetings: "8 3 2 3" };
const SEVERITY_CLASS = { high: "text-danger-600 font-semibold", medium: "text-warning-600 font-medium", low: "text-ink-muted" } as const;

type Drill = (view: SlaView, changes?: Query) => string;

export async function SlaAnalytics({ base, boards, soon, query, viewer, canExport, views }: { base: AnalyticsBase; boards: readonly BoardKey[]; soon: readonly BoardKey[]; query: Query; viewer: Viewer; canExport: boolean; views: AnalyticsView[] }) {
  const context = await slaContext(viewer, { ...query, scope: query.scope ?? (base === "/admin/insights/analytics" ? "ORGANISATION" : undefined) });
  const { scope, scopes, period, previous, query: sq, global } = context;
  const tab = sq.tab;
  const path = modulePath(base, "sla");
  const choices = await loadSlaChoices(context);

  const filtersPart: Query = {
    smod: sq.module ?? undefined,
    dept: sq.departmentId === null ? undefined : String(sq.departmentId),
    person: sq.personId ? String(sq.personId) : undefined,
    prio: sq.priority ?? undefined,
  };
  const listPart: Query =
    tab === "register"
      ? { view: sq.view !== "breached" ? sq.view : undefined, sev: sq.severity ?? undefined, q: sq.q || undefined, sort: sq.sort ?? undefined, dir: sq.sort && sq.dir === "desc" ? "desc" : undefined, size: sq.size !== 10 ? String(sq.size) : undefined }
      : tab === "trends"
        ? { by: sq.compare !== "department" ? sq.compare : undefined }
        : {};
  const shared: Query = { ...global, ...filtersPart };
  const carry: Query = { ...shared, tab: tab === "overview" ? undefined : tab, ...listPart };
  const href = (changes: Query) => moduleHref(path, carry, changes);
  const tabHref = (key: SlaTab) => moduleHref(path, { ...shared, tab: key === "overview" ? undefined : key });
  // A drill-down opens the Breach Register with the same scope, period and filters (brief §10).
  const drill: Drill = (view, changes = {}) => moduleHref(path, { ...shared, tab: "register", view: view === "breached" ? undefined : view }, changes);
  const exportHref = (kind: string, format: "csv" | "xlsx") => moduleExportHref("sla", carry, kind, format);
  // v1.109.0 (TD-108): IT also get the same list in the Report Centre (background, up to 50,000 rows).
  const reportHref = canExport ? reportCentreLinks("sla", carry, await canUseReports(viewer)) : undefined;
  const exportKinds: Record<SlaTab, { kind: string; label: string }[]> = {
    overview: [{ kind: "compliance", label: "Module compliance" }],
    modules: [{ kind: "compliance", label: "Module compliance" }],
    trends: [],
    register: [{ kind: "breaches", label: "Breach register" }],
  };

  const nameOf = (list: { id: number; name: string }[], id: number | null) => list.find((item) => item.id === id)?.name ?? "one person";
  const chipList: (FilterChip | null)[] = [
    sq.module ? { key: "smod", label: `Module: ${SLA_MODULE_LABEL[sq.module]}`, removeHref: href({ smod: undefined, page: undefined }) } : null,
    sq.departmentId !== null ? { key: "dept", label: `Department: ${sq.departmentId === 0 ? "No department" : nameOf(choices.departments, sq.departmentId)}`, removeHref: href({ dept: undefined, page: undefined }) } : null,
    sq.personId ? { key: "person", label: `Responsible: ${nameOf(choices.people, sq.personId)}`, removeHref: href({ person: undefined, page: undefined }) } : null,
    sq.priority ? { key: "prio", label: `Priority: ${priorityLabel(sq.module ?? "tasks", sq.priority)}`, removeHref: href({ prio: undefined, page: undefined }) } : null,
    tab === "register" && sq.severity ? { key: "sev", label: `Severity: ${SEVERITY_LABEL[sq.severity]}`, removeHref: href({ sev: undefined, page: undefined }) } : null,
    context.compare === "LAST_YEAR" ? { key: "compare", label: "Compared with: same period last year", removeHref: href({ compare: undefined }) } : null,
  ];
  const chips = chipList.filter((chip): chip is FilterChip => Boolean(chip));
  const activeCount = chips.length + (period.key !== "30d" ? 1 : 0);
  const resetHref = moduleHref(path, { scope: scope.kind, tab: tab === "overview" ? undefined : tab });
  const fields: FilterField[] = [
    { id: "sf-module", name: "smod", label: "Module", icon: "form", all: "Every module", value: filtersPart.smod ?? "", options: context.modules.map((key) => ({ value: key, label: SLA_MODULE_LABEL[key] })) },
    { id: "sf-dept", name: "dept", label: "Department (responsible)", icon: "department", all: "All departments", value: filtersPart.dept ?? "", options: choices.departments.map((item) => ({ value: String(item.id), label: item.name })) },
    { id: "sf-person", name: "person", label: "Responsible person", icon: "person", all: "Anyone", value: filtersPart.person ?? "", options: choices.people.map((item) => ({ value: String(item.id), label: item.name })) },
    ...(tab === "register" ? [{ id: "sf-sev", name: "sev", label: "Severity", icon: "priority" as const, all: "Any severity", value: listPart.sev ?? "", options: SEVERITY_KEYS.map((key) => ({ value: key, label: SEVERITY_LABEL[key] })) }] : []),
    ...(tab === "trends" ? [{ id: "sf-by", name: "by", label: "Compare by", icon: "group" as const, value: sq.compare, options: SLA_COMPARE_KEYS.map((key) => ({ value: key, label: SLA_COMPARE_LABEL[key] })) }] : []),
  ];
  const periods = (Object.keys(PERIOD_LABEL) as PeriodKey[]).map((key) => ({ value: key, label: PERIOD_LABEL[key] }));
  const scopeChoices = scopes.map((item) => ({ value: item.kind, label: item.kind === "MINE" ? "Mine (my requests, my tasks, tickets and meetings)" : item.label }));
  const viewQuery = cleanViewQuery({ ...carry }, SLA_QUERY_SPEC);

  return (
    <AnalyticsShell
      base={base}
      module="sla"
      title="SLA & Compliance"
      description="Records against their due times, module by module: approval steps (working hours), tasks, tickets and meeting MOMs (calendar time)."
      meta={`${scope.label} · ${period.key === "custom" ? period.label : `${period.label}: ${formatDate(period.from)} – ${formatDate(period.to)}`} · compared with ${formatDate(previous.from)} – ${formatDate(previous.to)} · India time (UTC+5:30)`}
      refreshedAt={context.now}
      refreshHref={href({})}
      refreshNote="Figures are worked out when the page opens. Each module counts by its own period date (approval steps decided, tasks completed, tickets raised, meetings scheduled); open records past due or approaching are as of now. Records in the Super Admin bin are never counted."
      actions={
        <>
          <AnalyticsPicker boards={BOARDS.filter((item) => boards.includes(item.key) || soon.includes(item.key)).map((item) => ({ value: item.key, label: item.label, href: analyticsHref(base, { board: item.key, scope: scope.kind, period: query.period, from: query.from, to: query.to, compare: query.compare }), disabled: !boards.includes(item.key) }))} board="sla" scope={scope.kind} compact />
          <Link href={`${base}/metrics#s_overall_compliance`} className="link text-label">
            How these are worked out
          </Link>
          <SavedViewMenu target={viewTarget("sla")} views={views} hrefOf={(saved) => moduleHref(path, saved)} query={viewQuery} />
          {canExport && exportKinds[tab].length > 0 && <ExportMenu items={exportKinds[tab]} href={exportHref} reportHref={reportHref} testid="sla-export-menu" />}
        </>
      }
      filters={
        <>
          <FilterToolbar
            id="sla-filters"
            label="Filter SLA and compliance"
            action={path}
            keep={{ tab: tab === "overview" ? undefined : tab, view: listPart.view, compare: global.compare, size: listPart.size, prio: filtersPart.prio }}
            scopes={scopeChoices}
            scope={scope.kind}
            periods={periods}
            period={period.key}
            from={period.from}
            to={period.to}
            fields={fields}
            activeCount={activeCount}
            resetHref={resetHref}
            testid="sla-filter-bar"
            prefix="sf"
          />
          <FilterChips chips={chips} resetHref={resetHref} />
        </>
      }
      tabs={<ModuleTabs label="SLA and compliance sections" testid="sla-tabs" tabTestId={(key) => `sla-tab-${key}`} active={tab} tabs={SLA_TABS.map((item) => ({ key: item.key, label: item.label, href: tabHref(item.key), icon: TAB_ICON[item.key] }))} />}
    >
      <div data-testid="sla-analytics" data-tab={tab}>
        <p className="mb-4 text-caption text-ink-muted">
          {scope.kind === "TEAM" ? `${TEAM_RULE} ` : ""}Approval steps are measured against their response time in <strong>working hours</strong> (paused while a request is on hold); tasks, tickets and MOMs against their due date in <strong>calendar time</strong>. Breach durations are calendar time. Information has no acknowledgement deadline, so it has no SLA.
        </p>
        {context.modules.length === 0 ? (
          <Unavailable title="SLA compliance" why="None of the modules with due rules (approvals, tasks, tickets, meetings) is given to you in this scope." />
        ) : (
          <>
            {tab === "overview" && <Overview context={context} drill={drill} />}
            {tab === "modules" && <Modules context={context} drill={drill} />}
            {tab === "trends" && <Trends context={context} drill={drill} />}
            {tab === "register" && <RegisterTab context={context} href={href} />}
          </>
        )}
      </div>
    </AnalyticsShell>
  );
}

const Card = ChartFrame;
const compareText = (context: SlaContext) => (context.compare === "LAST_YEAR" ? "same period last year" : "previous period");
function sum(data: Partial<Record<SlaModule, ModuleSla>>): ModuleSla {
  const out: ModuleSla = { counts: emptyCounts(), breachMinutes: 0, severity: { high: 0, medium: 0, low: 0 } };
  for (const item of Object.values(data)) {
    if (!item) continue;
    addCounts(out.counts, item.counts);
    out.breachMinutes += item.breachMinutes;
    out.severity.high += item.severity.high;
    out.severity.medium += item.severity.medium;
    out.severity.low += item.severity.low;
  }
  return out;
}
const avgBreach = (item: { counts: StateCounts; breachMinutes: number }) => (breaches(item.counts) ? item.breachMinutes / breaches(item.counts) : null);
const link = (value: number, href: string, testid?: string, className = "") =>
  value > 0 ? (
    <Link href={href} className={`link tabular-nums ${className}`} data-testid={testid}>
      {count(value)}
    </Link>
  ) : (
    <span className="tabular-nums">0</span>
  );

// --- SLA Overview ---------------------------------------------------------------------------------
async function Overview({ context, drill }: { context: SlaContext; drill: Drill }) {
  const data = await loadSlaOverview(context);
  const all = sum(data.now);
  const before = sum(data.before);
  const c = all.counts;
  const against = compareText(context);
  const rate = compliance(c.WITHIN, c.LATE);
  const rateBefore = compliance(before.counts.WITHIN, before.counts.LATE);
  const modules = Object.keys(data.now) as SlaModule[];
  const states: Slice[] = [
    { key: "WITHIN", label: "Met", value: c.WITHIN, colorVar: "--color-success-600", href: drill("within") },
    { key: "LATE", label: "Done late", value: c.LATE, colorVar: "--color-error-600", href: drill("late") },
    { key: "OVERDUE", label: "Open, past due", value: c.OVERDUE, colorVar: "--color-chart-5", href: drill("overdue") },
    { key: "APPROACHING", label: "Approaching", value: c.APPROACHING, colorVar: "--color-warning-600", href: drill("approaching") },
    { key: "ON_TRACK", label: "Open, within time", value: c.ON_TRACK, colorVar: "--color-chart-1", href: drill("on_track") },
    { key: "PAUSED", label: "Paused (on hold)", value: c.PAUSED, colorVar: "--color-chart-7", href: drill("paused") },
  ];
  return (
    <div className="space-y-5">
      <section aria-label="SLA compliance" className="grid grid-cols-2 gap-3 lg:grid-cols-3" data-testid="sla-kpis">
        <KpiTile metric="s_overall_compliance" icon={Percent} tint="green" label="Overall compliance" value={pct(rate)} href={drill("closed")} testid="kpi-compliance" note={`Count-weighted, ${modules.length > 1 ? "all modules" : "one module"}: ${count(c.WITHIN)} of ${count(c.WITHIN + c.LATE)} done by the due time`} compare={rate !== null && rateBefore !== null ? { now: rate, before: rateBefore, against } : undefined} />
        <KpiTile metric="s_met" icon={CheckCircle2} tint="green" label="Within SLA" value={count(c.WITHIN)} href={drill("within")} testid="kpi-within" note="Done by the due time" compare={{ now: c.WITHIN, before: before.counts.WITHIN, against }} />
        <KpiTile metric="s_approaching" icon={Hourglass} tint="amber" label="Approaching" value={count(c.APPROACHING)} href={drill("approaching")} testid="kpi-approaching" note="Open, due soon (now)" />
        <KpiTile metric="s_breached" icon={ShieldAlert} tint="red" label="Breached" value={count(breaches(c))} href={drill("breached")} testid="kpi-breached" note={`${count(c.LATE)} done late · ${count(c.OVERDUE)} open past due now`} />
        <KpiTile metric="s_breach_duration" icon={Timer} tint="red" label="Average breach" value={durationText(avgBreach(all))} href={drill("breached", { sort: "breach", dir: "desc" })} testid="kpi-breach-duration" note="Calendar time past the due time" />
        <KpiTile metric="s_severity" icon={TriangleAlert} tint="red" label="High-severity breaches" value={count(all.severity.high)} href={drill("breached", { sev: "high" })} testid="kpi-high" note={`${count(all.severity.medium)} medium · ${count(all.severity.low)} low`} />
      </section>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card title="Records by SLA state" note="Every record in the scope with a due time: done in the period, or open now. Each state opens its records." testid="sla-states">
          <Donut title="Records by SLA state" slices={states} centerLabel="Records" />
        </Card>
        <BarList title="Compliance by module" unit="percent" rows={modules.map((module) => ({ label: SLA_MODULE_LABEL[module], value: compliance(data.now[module]!.counts.WITHIN, data.now[module]!.counts.LATE), href: drill("closed", { smod: module }), note: `${TIME_BASIS_TEXT[SLA_TIME_BASIS[module]]} · ${count(breaches(data.now[module]!.counts))} breaches` }))} empty="Nothing done in this period." />
        <BarList
          title="Breaches by department (responsible person's)"
          rows={data.departments
            .filter((row) => breaches(row.counts) > 0)
            .sort((a, b) => breaches(b.counts) - breaches(a.counts))
            .slice(0, 12)
            .map((row) => ({ label: row.label, value: breaches(row.counts), href: drill("breached", { dept: String(row.id ?? 0) }), note: `compliance ${pct(compliance(row.counts.WITHIN, row.counts.LATE))}` }))}
          empty="No breaches in this period."
        />
      </div>
      <Card title="Information" note="Not part of SLA compliance.">
        <Unavailable title="Acknowledgement deadline compliance" why="Not available: information has no acknowledgement deadline. Pending acknowledgements and their age are on Information Analytics." />
      </Card>
    </div>
  );
}

// --- Module Compliance ------------------------------------------------------------------------------
async function Modules({ context, drill }: { context: SlaContext; drill: Drill }) {
  const [now, before] = await Promise.all([loadSlaCounts(context), loadSlaCounts(context, context.previous)]);
  const modules = Object.keys(now) as SlaModule[];
  const against = compareText(context);
  const rows: GridRow[] = modules.map((module) => {
    const c = now[module]!.counts;
    const b = before[module]!.counts;
    const go = (view: SlaView, testid?: string, className = "") => (value: number) => link(value, drill(view, { smod: module }), testid, className);
    return {
      key: module,
      cells: [
        <span key="m" className="font-medium">{SLA_MODULE_LABEL[module]}</span>,
        TIME_BASIS_TEXT[SLA_TIME_BASIS[module]],
        go("within", `sla-${module}-within`)(c.WITHIN),
        go("late", `sla-${module}-late`, "text-danger-600")(c.LATE),
        <span key="r" className="tabular-nums font-semibold">{pct(compliance(c.WITHIN, c.LATE))}</span>,
        <span key="b" className="tabular-nums text-ink-muted">{pct(compliance(b.WITHIN, b.LATE))}</span>,
        go("overdue", `sla-${module}-overdue`, "font-semibold text-danger-600")(c.OVERDUE),
        go("approaching")(c.APPROACHING),
        go("on_track")(c.ON_TRACK),
        module === "approvals" ? go("paused")(c.PAUSED) : "—",
        durationText(avgBreach(now[module]!)),
      ],
      sort: [module, SLA_TIME_BASIS[module], c.WITHIN, c.LATE, compliance(c.WITHIN, c.LATE), compliance(b.WITHIN, b.LATE), c.OVERDUE, c.APPROACHING, c.ON_TRACK, c.PAUSED, avgBreach(now[module]!)],
      search: SLA_MODULE_LABEL[module],
    };
  });
  rows.push({ key: "information", cells: [<span key="m" className="font-medium">Information</span>, "—", "Not available", "—", "—", "—", "—", "—", "—", "—", "—"], sort: ["information", null, null, null, null, null, null, null, null, null, null], search: "Information" });
  return (
    <div className="space-y-5">
      <Card title="Compliance by module" note={`Compliance = met ÷ (met + done late), over the records done in each module's period basis; compared with the ${against}. Open records past due are breaches too (shown beside the rate). Each count opens the Breach Register.`} testid="sla-module-table">
        <DataGrid
          caption="Compliance by module"
          columns={[{ label: "Module" }, { label: "SLA time basis" }, { label: "Met", numeric: true }, { label: "Done late", numeric: true }, { label: "Compliance", numeric: true }, { label: `Compliance, ${against}`, numeric: true }, { label: "Open, past due", numeric: true }, { label: "Approaching", numeric: true }, { label: "Open, within time", numeric: true }, { label: "Paused", numeric: true }, { label: "Average breach", numeric: true }]}
          rows={rows}
          paged={false}
          searchable={false}
          minWidth="min-w-[1100px]"
          dense
        />
      </Card>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {modules.map((module) => (
          <Card key={module} title={SLA_MODULE_LABEL[module]} note={TIME_BASIS_TEXT[SLA_TIME_BASIS[module]]} testid={`sla-module-${module}`}>
            <dl className="grid grid-cols-1 gap-1 text-label sm:grid-cols-[10rem_1fr]">
              <dt className="text-ink-muted">Due time</dt>
              <dd>{SLA_DUE_TEXT[module]}</dd>
              <dt className="text-ink-muted">Period basis</dt>
              <dd>{SLA_DATE_BASIS[module]}</dd>
              <dt className="text-ink-muted">Breaches</dt>
              <dd>
                {link(breaches(now[module]!.counts), drill("breached", { smod: module }))} ({count(now[module]!.severity.high)} high · {count(now[module]!.severity.medium)} medium · {count(now[module]!.severity.low)} low)
              </dd>
            </dl>
          </Card>
        ))}
        <Card title="Information" note="No SLA" testid="sla-module-information">
          <Unavailable title="Acknowledgement deadline compliance" why="Not available: information records have no acknowledgement deadline field." />
        </Card>
      </div>
    </div>
  );
}

// --- SLA Trends -----------------------------------------------------------------------------------------
async function Trends({ context, drill }: { context: SlaContext; drill: Drill }) {
  const { monthly, groups } = await loadSlaTrends(context);
  const modules = Object.keys(monthly.series) as SlaModule[];
  const labels = monthly.months.map((month) => monthLabel(month));
  const series = modules.map((module) => ({ key: module, label: SLA_MODULE_SHORT[module], colorVar: MODULE_COLOR[module], marker: MODULE_MARKER[module], dash: MODULE_DASH[module] }));
  const rateValues = Object.fromEntries(modules.map((module) => [module, monthly.series[module]!.map((point) => (point.within === null || point.late === null ? null : compliance(point.within, point.late)))]));
  const lateValues = Object.fromEntries(modules.map((module) => [module, monthly.series[module]!.map((point) => point.late)]));
  const earliest = modules.map((module) => MODULE_SINCE[module]).sort()[0];
  const by = context.query.compare;
  const sorted = [...groups].sort((a, b) => breaches(b.counts) - breaches(a.counts) || b.counts.WITHIN + b.counts.LATE - (a.counts.WITHIN + a.counts.LATE) || a.label.localeCompare(b.label, "en-IN"));
  const groupLabel = (row: SlaGroupRow) => (by === "module" ? SLA_MODULE_LABEL[row.label as SlaModule] ?? row.label : by === "priority" ? `${row.module ? SLA_MODULE_SHORT[row.module] : ""}: ${priorityLabel(row.module ?? "tasks", row.label)}` : row.label);
  const groupFilter = (row: SlaGroupRow): Query => (by === "department" ? { dept: String(row.id ?? 0) } : by === "employee" ? (row.id ? { person: String(row.id) } : {}) : by === "module" ? { smod: row.label } : { smod: row.module ?? undefined, prio: row.label });
  const rows: GridRow[] = sorted.map((row) => ({
    key: row.key,
    cells: [groupLabel(row), link(row.counts.WITHIN, drill("within", groupFilter(row))), link(row.counts.LATE, drill("late", groupFilter(row)), undefined, "text-danger-600"), <span key="r" className="tabular-nums font-semibold">{pct(compliance(row.counts.WITHIN, row.counts.LATE))}</span>, link(row.counts.OVERDUE, drill("overdue", groupFilter(row)), undefined, "font-semibold text-danger-600"), link(row.counts.APPROACHING, drill("approaching", groupFilter(row))), durationText(avgBreach(row))],
    sort: [groupLabel(row), row.counts.WITHIN, row.counts.LATE, compliance(row.counts.WITHIN, row.counts.LATE), row.counts.OVERDUE, row.counts.APPROACHING, avgBreach(row)],
    search: groupLabel(row),
  }));
  return (
    <div className="space-y-5">
      {earliest && monthly.months[0]! < earliest.slice(0, 7) && <NotEnoughHistory since={earliest} what="SLA trends" />}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <div data-testid="sla-compliance-trend">
          <LineChart title="Monthly compliance by module (%)" help="Records done each India month (each module's own date): met ÷ (met + done late). A month before a module's first record has no point (not enough history), never 0." labels={labels} series={series} values={rateValues} empty="Nothing done in these twelve months." />
        </div>
        <div data-testid="sla-breach-trend">
          <LineChart title="Breaches by month (done late)" help="Records done after their due time, by the India month they were done (each module's own date). Open breaches have no month yet." labels={labels} series={series} values={lateValues} empty="No breaches in these twelve months." />
        </div>
      </div>
      <Card title={`Comparison by ${SLA_COMPARE_LABEL[by].toLowerCase()} (this period)`} note={by === "employee" ? "By the responsible person (approver, assignee, ticket assignee, meeting Coordinator). Counts, not a ranking of performance: volumes differ, so read the rate together with how many records it covers." : by === "priority" ? "Tasks and tickets have priorities (each module's own scale); approvals and MOMs don't." : by === "department" ? "By the responsible person's department today." : "Each module's own rule and period basis."} testid="sla-comparison">
        <DataGrid caption={`SLA by ${SLA_COMPARE_LABEL[by].toLowerCase()}`} columns={[{ label: SLA_COMPARE_LABEL[by] }, { label: "Met", numeric: true }, { label: "Done late", numeric: true }, { label: "Compliance", numeric: true }, { label: "Open, past due", numeric: true }, { label: "Approaching", numeric: true }, { label: "Average breach", numeric: true }]} rows={rows} noun={by === "employee" ? "people" : "rows"} minWidth="min-w-[760px]" dense />
      </Card>
    </div>
  );
}

// --- Breach Register -------------------------------------------------------------------------------------
const COLUMN_LABEL: Record<SlaSort, string> = {
  ref: "Reference",
  module: "Module",
  title: "Record",
  department: "Department",
  person: "Responsible",
  priority: "Priority",
  due: "Due",
  done: "Actual completion",
  breach: "Breach duration",
  severity: "Severity",
  state: "SLA state",
};
function registerColumn(key: SlaSort): RegisterColumn<SlaRow> {
  const cell = (row: SlaRow): React.ReactNode => {
    switch (key) {
      case "ref":
        return (
          <Link href={recordPath(row.module, row.linkId)} className="link whitespace-nowrap font-medium" data-testid="sla-record">
            {row.ref}
          </Link>
        );
      case "module":
        return SLA_MODULE_SHORT[row.module];
      case "title":
        return row.title;
      case "department":
        return row.department ?? "No department";
      case "person":
        return row.person ?? "Not assigned";
      case "priority":
        return priorityLabel(row.module, row.priority);
      case "due":
        return row.dueAt ? formatDateTime(row.dueAt) : "—";
      case "done":
        return row.doneAt ? formatDateTime(row.doneAt) : <span className="text-ink-muted">Not yet</span>;
      case "breach":
        return row.breachMinutes === null ? <span className="text-ink-muted">—</span> : <span className="tabular-nums">{durationText(row.breachMinutes)}</span>;
      case "severity":
        return row.severity ? <span className={SEVERITY_CLASS[row.severity]}>{SEVERITY_LABEL[row.severity].split(" ")[0]}</span> : "—";
      case "state":
        return (
          <span>
            {SLA_STATE_LABEL[row.state]}
            <span className="block text-caption text-ink-muted">{SLA_TIME_BASIS[row.module] === "working" ? "Working hours" : "Calendar"} · {row.recordStatus.replaceAll("_", " ").toLowerCase()}</span>
          </span>
        );
    }
  };
  return { key, label: COLUMN_LABEL[key], numeric: key === "breach", cardTitle: key === "title", className: key === "title" ? "min-w-[14rem]" : "", cell };
}

async function RegisterTab({ context, href }: { context: SlaContext; href: (changes: Query) => string }) {
  const { query } = context;
  const data = await loadBreachRegister(context);
  const sort = query.sort && (Object.keys(COLUMN_LABEL) as string[]).includes(query.sort) ? query.sort : null;
  const action = href({ q: undefined, page: undefined });
  const [path, search] = action.split("?") as [string, string | undefined];
  return (
    <Card title={`Breach register: ${SLA_VIEW_LABEL[query.view]}`} testid="sla-register" note="Server-side pages. One row per record against its due time; the reference opens the record. Done = decided, completed, completed by IT, or MOM submitted.">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Which records" className="flex flex-wrap gap-1.5">
          {SLA_VIEW_KEYS.map((view) => (
            <Link key={view} href={href({ view: view === "breached" ? undefined : view, page: undefined })} aria-current={query.view === view ? "page" : undefined} className={`inline-flex min-h-6 items-center rounded-full border px-3 py-1 text-label ${query.view === view ? "border-primary-600 bg-primary-50 font-semibold text-primary-700" : "border-line text-ink-muted hover:bg-surface-muted"}`} data-testid="sla-register-view">
              {SLA_VIEW_LABEL[view]}
            </Link>
          ))}
        </nav>
        <form method="get" action={path} role="search" aria-label="Search the breach register" className="flex w-full max-w-sm items-center gap-2">
          {[...new URLSearchParams(search ?? "").entries()].map(([name, item]) => (
            <input key={name} type="hidden" name={name} value={item} />
          ))}
          <label htmlFor="sla-q" className="sr-only">
            Search the breach register
          </label>
          <input id="sla-q" name="q" type="search" defaultValue={query.q} maxLength={100} placeholder="Reference, record or person" className="field-input field-compact" data-testid="sla-search" />
          <button type="submit" className="btn-secondary btn-compact whitespace-nowrap">
            Search
          </button>
        </form>
      </div>
      <p className="mb-2 text-caption text-ink-muted">
        {formatDate(context.period.from)} – {formatDate(context.period.to)} (India time) for records done; open records as of now. Severity: Low up to 24 hours past due, Medium up to 7 days, High over 7 days.
      </p>
      <ServerRegister rows={data.rows} rowKey={(row) => `${row.module}-${row.recordId}`} page={data.page} columns={(Object.keys(COLUMN_LABEL) as SlaSort[]).map(registerColumn)} sort={sort} dir={query.dir} size={query.size} searched={Boolean(query.q)} href={href} noun="records" minWidth="min-w-[1200px]" testid="sla-register-table" />
    </Card>
  );
}

