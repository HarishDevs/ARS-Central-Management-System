import Link from "next/link";
import { reportCentreLinks } from "@/server/reports/register-reports";
import { canUseReports } from "@/server/settings/features";
import { AlertOctagon, BadgeCheck, ClipboardList, FileSearch, History, Inbox, LayoutDashboard, ListChecks, ShieldAlert, UserX, Wrench } from "lucide-react";
import { formatDate, formatDateTime } from "@/lib/format/date";
import { AnalyticsPicker } from "@/features/analytics/AnalyticsPicker";
import { DataGrid } from "@/features/analytics/grid/DataGrid";
import { ServerRegister, type RegisterColumn } from "@/features/analytics/grid/ServerRegister";
import { Donut } from "@/features/analytics/charts/Composition";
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
import { QualityIssueActions, RunChecksButton } from "@/features/analytics/modules/quality/QualityActions";
import { BOARDS, monthLabel, type BoardKey } from "@/server/analytics/center";
import { bucketLabel, PERIOD_LABEL, type PeriodKey } from "@/server/analytics/periods";
import type { Viewer } from "@/server/analytics/scope";
import { analyticsHref } from "@/server/analytics/core/legacy";
import { moduleHref } from "@/server/analytics/core/query";
import { modulePath, type AnalyticsBase } from "@/server/analytics/core/registry";
import { cleanViewQuery, viewTarget } from "@/server/analytics/core/views";
import type { AnalyticsView } from "@/lib/db/repositories/analytics-views.repository";
import { loadIssueRegister, loadQualityHistory, loadQualityOverview, loadTracking, qualityChoices, qualityContext, type IssueEventRow, type IssueRow, type QualityContext } from "@/server/analytics/modules/quality/data";
import { QUALITY_CHECK_FIX, QUALITY_CHECK_LABEL } from "@/server/analytics/modules/quality/labels";
import {
  DATE_VIEW_LABEL,
  DATE_VIEWS,
  EVENT_LABEL,
  EVENT_TYPES,
  QUALITY_CHECK_KEYS,
  QUALITY_MODULES,
  QUALITY_QUERY_SPEC,
  QUALITY_TABS,
  SEVERITIES,
  SEVERITY_LABEL,
  STATUS_FILTER_LABEL,
  STATUS_FILTERS,
  STATUS_LABEL,
  type IssueSort,
  type QualityTab,
  type Severity,
} from "@/server/analytics/modules/quality/spec";

// v1.106.0 (D-604..D-609; owner's Analytics brief §7 "10 Data Quality
// Management", Stage 1 audit §8 "v1.106.0"): Data Quality on the shared
// Analytics foundation, in four pages (Quality Overview, Issue Register,
// Assignment & Tracking, Quality History) under one Apply-based filter bar.
// Replaces the Analytics Center's Data quality board (TD-071 retired for this
// module): the 14 checks and their definitions are unchanged; each record they
// find is an issue IT can assign, comment on, mark fixed, verify and reopen.
// Organisation-wide, for the people who had the old board (D-607). Only the
// active page loads.
type Query = Record<string, string | undefined>;

const TAB_ICON: Record<QualityTab, typeof LayoutDashboard> = { overview: LayoutDashboard, issues: ClipboardList, tracking: ListChecks, history: History };
const count = (value: number) => value.toLocaleString("en-IN");
const SEVERITY_COLOR: Record<Severity, string> = { CRITICAL: "--color-danger-600", HIGH: "--color-warning-600", MEDIUM: "--color-chart-4", LOW: "--color-chart-7" };
const SEVERITY_BADGE: Record<Severity, string> = { CRITICAL: "bg-danger-50 text-danger-600", HIGH: "bg-warning-50 text-warning-600", MEDIUM: "bg-primary-50 text-primary-700", LOW: "bg-surface-muted text-ink-muted" };
const STATUS_BADGE: Record<string, string> = { OPEN: "bg-warning-50 text-warning-600", REOPENED: "bg-danger-50 text-danger-600", FIXED: "bg-primary-50 text-primary-700", VERIFIED: "bg-success-50 text-success-600" };
const Card = ChartFrame;
const checkLabel = (key: string) => QUALITY_CHECK_LABEL[key] ?? key;

function Badge({ className, children, testid }: { className: string; children: React.ReactNode; testid?: string }) {
  return (
    <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-caption font-medium ${className}`} data-testid={testid}>
      {children}
    </span>
  );
}

interface Links {
  self: (changes: Query) => string;
  tab: (tab: QualityTab, changes?: Query) => string;
  issues: (changes: Query) => string; // the Issue Register with these filters (the others cleared)
  track: (issueId: number) => string;
  approvals: string;
}

export async function QualityAnalytics({ base, boards, soon, query, viewer, canExport, views }: { base: AnalyticsBase; boards: readonly BoardKey[]; soon: readonly BoardKey[]; query: Query; viewer: Viewer; canExport: boolean; views: AnalyticsView[] }) {
  const context = await qualityContext(viewer, query);
  const { period, previous, query: dq, global } = context;
  const tab = dq.tab;
  const path = modulePath(base, "quality");
  const filterPart: Query = {
    check: dq.check ?? undefined,
    qmod: dq.module ?? undefined,
    sev: dq.severity ?? undefined,
    st: tab === "issues" && dq.status !== "unresolved" ? dq.status : undefined,
    dview: tab === "issues" && dq.dview !== "now" ? dq.dview : undefined,
    dept: dq.departmentId === null ? undefined : String(dq.departmentId),
    assignee: tab === "issues" && dq.assigneeId !== null ? String(dq.assigneeId) : undefined,
    ev: tab === "history" ? (dq.event ?? undefined) : undefined,
    issue: tab === "tracking" && dq.issue ? String(dq.issue) : undefined,
    q: tab === "issues" || tab === "history" ? dq.q || undefined : undefined,
    sort: tab === "issues" ? (dq.sort ?? undefined) : undefined,
    dir: (tab === "issues" && dq.sort && dq.dir === "desc") || (tab === "history" && dq.dir === "asc") ? dq.dir : undefined,
    size: dq.size !== 25 ? String(dq.size) : undefined,
  };
  const carry: Query = { ...global, tab: tab === "overview" ? undefined : tab, ...filterPart };
  const links: Links = {
    self: (changes) => moduleHref(path, carry, changes),
    tab: (key, changes = {}) => moduleHref(path, { ...global, tab: key === "overview" ? undefined : key }, changes),
    issues: (changes) => moduleHref(path, { ...global, tab: "issues" }, changes),
    track: (issueId) => moduleHref(path, { ...global, tab: "tracking" }, { issue: String(issueId) }),
    approvals: modulePath(base, "approvals"),
  };
  const choices = await qualityChoices();
  const chips: FilterChip[] = [
    ...(dq.check ? [{ key: "check", label: `Check: ${checkLabel(dq.check)}`, removeHref: links.self({ check: undefined, page: undefined }) }] : []),
    ...(dq.module ? [{ key: "qmod", label: `Module: ${dq.module}`, removeHref: links.self({ qmod: undefined, page: undefined }) }] : []),
    ...(dq.severity ? [{ key: "sev", label: `Severity: ${SEVERITY_LABEL[dq.severity]}`, removeHref: links.self({ sev: undefined, page: undefined }) }] : []),
    ...(tab === "issues" && dq.status !== "unresolved" ? [{ key: "st", label: `Status: ${STATUS_FILTER_LABEL[dq.status]}`, removeHref: links.self({ st: undefined, page: undefined }) }] : []),
    ...(tab === "issues" && dq.dview !== "now" ? [{ key: "dview", label: DATE_VIEW_LABEL[dq.dview], removeHref: links.self({ dview: undefined, page: undefined }) }] : []),
    ...(dq.departmentId !== null ? [{ key: "dept", label: `Department: ${dq.departmentId === 0 ? "No department" : (choices.departments.find((item) => item.id === dq.departmentId)?.name ?? dq.departmentId)}`, removeHref: links.self({ dept: undefined, page: undefined }) }] : []),
    ...(tab === "issues" && dq.assigneeId !== null ? [{ key: "assignee", label: `Assigned to: ${dq.assigneeId === 0 ? "nobody" : (choices.assignees.find((item) => item.id === dq.assigneeId)?.name ?? dq.assigneeId)}`, removeHref: links.self({ assignee: undefined, page: undefined }) }] : []),
    ...(tab === "history" && dq.event ? [{ key: "ev", label: `Event: ${EVENT_LABEL[dq.event]}`, removeHref: links.self({ ev: undefined, page: undefined }) }] : []),
  ];
  const activeCount = chips.length + (period.key !== "30d" ? 1 : 0);
  const resetHref = moduleHref(path, { tab: tab === "overview" ? undefined : tab });
  const listTab = tab === "issues" || tab === "history";
  const fields: FilterField[] = listTab
    ? [
        { id: "qf-check", name: "check", label: "Check", icon: "category", all: "Every check", value: dq.check ?? "", options: QUALITY_CHECK_KEYS.map((key) => ({ value: key, label: checkLabel(key) })) },
        { id: "qf-module", name: "qmod", label: "Module", icon: "form", all: "Every module", value: dq.module ?? "", options: QUALITY_MODULES.map((key) => ({ value: key, label: key })) },
        { id: "qf-severity", name: "sev", label: "Severity", icon: "priority", all: "Any severity", value: dq.severity ?? "", options: SEVERITIES.map((key) => ({ value: key, label: SEVERITY_LABEL[key] })) },
        { id: "qf-dept", name: "dept", label: "Department", icon: "department", all: "Every department", value: dq.departmentId === null ? "" : String(dq.departmentId), options: [...choices.departments.map((item) => ({ value: String(item.id), label: item.name })), { value: "0", label: "No department" }] },
        ...(tab === "issues"
          ? ([
              { id: "qf-status", name: "st", label: "Status", icon: "status", value: dq.status, options: STATUS_FILTERS.map((key) => ({ value: key, label: STATUS_FILTER_LABEL[key] })) },
              { id: "qf-dview", name: "dview", label: "Dates", icon: "period", value: dq.dview, options: DATE_VIEWS.map((key) => ({ value: key, label: DATE_VIEW_LABEL[key] })) },
              { id: "qf-assignee", name: "assignee", label: "Assigned to", icon: "person", all: "Anyone", value: dq.assigneeId === null ? "" : String(dq.assigneeId), options: [{ value: "0", label: "Nobody (unassigned)" }, ...choices.assignees.map((item) => ({ value: String(item.id), label: item.name }))] },
            ] satisfies FilterField[])
          : [{ id: "qf-event", name: "ev", label: "Event", icon: "status", all: "Every event", value: dq.event ?? "", options: EVENT_TYPES.map((key) => ({ value: key, label: EVENT_LABEL[key] })) } satisfies FilterField]),
      ]
    : [];
  const periods = (Object.keys(PERIOD_LABEL) as PeriodKey[]).map((key) => ({ value: key, label: PERIOD_LABEL[key] }));
  const exportHref = (kind: string, format: "csv" | "xlsx") => moduleExportHref("quality", carry, kind, format);
  // v1.109.0 (TD-108): IT also get the same list in the Report Centre (background, up to 50,000 rows).
  const reportHref = canExport ? reportCentreLinks("quality", carry, await canUseReports(viewer)) : undefined;
  const exportKinds: Record<QualityTab, { kind: string; label: string }[]> = {
    overview: [{ kind: "issues", label: "Open issues" }],
    issues: [{ kind: "issues", label: "Issue register (these filters)" }],
    tracking: [],
    history: [{ kind: "history", label: "Issue history (these filters)" }],
  };
  const viewQuery = cleanViewQuery({ ...carry, issue: undefined }, QUALITY_QUERY_SPEC);

  return (
    <AnalyticsShell
      base={base}
      module="quality"
      title="Data Quality"
      description="Records with missing or inconsistent data: the 14 checks, and each record they find as an issue IT assigns, fixes at the source, verifies and follows up."
      meta={`Whole organisation · ${period.key === "custom" ? period.label : `${period.label}: ${formatDate(period.from)} – ${formatDate(period.to)}`} · compared with ${formatDate(previous.from)} – ${formatDate(previous.to)} · India time (UTC+5:30)`}
      refreshedAt={context.now}
      refreshHref={links.self({})}
      refreshNote="The check counts are worked out when the page opens. The issues are recorded by the check run (daily, and Run checks now): between runs a count and its open issues can differ. Period figures use each issue's detected, fixed or verified date."
      actions={
        <>
          <AnalyticsPicker boards={BOARDS.filter((item) => boards.includes(item.key) || soon.includes(item.key)).map((item) => ({ value: item.key, label: item.label, href: analyticsHref(base, { board: item.key, period: query.period, from: query.from, to: query.to, compare: query.compare }), disabled: !boards.includes(item.key) }))} board="quality" scope="ORGANISATION" compact />
          <Link href={`${base}/metrics#dq_open`} className="link text-label">
            How these are worked out
          </Link>
          <SavedViewMenu target={viewTarget("quality")} views={views} hrefOf={(saved) => moduleHref(path, saved)} query={viewQuery} />
          {canExport && context.allowed && <ExportMenu reportHref={reportHref} items={exportKinds[tab]} href={(kind, format) => (tab === "overview" ? moduleExportHref("quality", { ...global, tab: "issues" }, kind, format) : exportHref(kind, format))} testid="quality-export-menu" />}
        </>
      }
      filters={
        <>
          <FilterToolbar
            id="quality-filters"
            label="Filter data quality"
            action={path}
            keep={{ tab: tab === "overview" ? undefined : tab, compare: global.compare, size: filterPart.size, issue: filterPart.issue }}
            scopes={[{ value: "ORGANISATION", label: "Whole organisation" }]}
            scope="ORGANISATION"
            periods={periods}
            period={period.key}
            from={period.from}
            to={period.to}
            fields={fields}
            activeCount={activeCount}
            resetHref={resetHref}
            testid="quality-filter-bar"
            prefix="qf"
          />
          <FilterChips chips={chips} resetHref={resetHref} />
        </>
      }
      tabs={<ModuleTabs label="Data quality sections" testid="quality-tabs" tabTestId={(key) => `quality-tab-${key}`} active={tab} tabs={QUALITY_TABS.map((item) => ({ key: item.key, label: item.label, href: links.tab(item.key), icon: TAB_ICON[item.key] }))} />}
    >
      <div data-testid="quality-analytics" data-tab={tab}>
        {!context.allowed ? (
          <Unavailable title="Data Quality" why="It is for the IT team (the Whole organisation view)." />
        ) : (
          <>
            {tab === "overview" && <Overview context={context} links={links} />}
            {tab === "issues" && <Issues context={context} links={links} />}
            {tab === "tracking" && <Tracking context={context} links={links} />}
            {tab === "history" && <HistoryPage context={context} links={links} />}
          </>
        )}
      </div>
    </AnalyticsShell>
  );
}

const against = (context: QualityContext) => (context.compare === "LAST_YEAR" ? "same period last year" : "previous period");

// --- Quality Overview ----------------------------------------------------------------------
async function Overview({ context, links }: { context: QualityContext; links: Links }) {
  const data = await loadQualityOverview(context);
  if (!data) return null;
  const text = against(context);
  return (
    <div className="space-y-5">
      <div className="card flex flex-wrap items-center justify-between gap-3 px-4 py-3" data-testid="quality-last-run">
        <p className="text-label">
          {data.lastRun ? (
            <>
              Checks last run <strong>{formatDateTime(data.lastRun.at)}</strong> ({data.lastRun.trigger === "CRON" ? "daily run" : "run by IT"}): {count(data.lastRun.found)} record{data.lastRun.found === 1 ? "" : "s"} found.
            </>
          ) : (
            <>The checks haven&apos;t run yet: the issue register fills at the first run (daily, or Run checks now).</>
          )}
        </p>
        <RunChecksButton />
      </div>
      <section aria-label="Data quality figures" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5" data-testid="quality-kpis">
        <KpiTile metric="dq_open" icon={AlertOctagon} tint="red" label="Open issues" value={count(data.totals.open)} href={links.issues({})} testid="kpi-dq-open" note={`${count(data.totals.reopenedNow)} reopened`} />
        {SEVERITIES.map((severity) => (
          <KpiTile key={severity} metric="dq_severity" icon={ShieldAlert} tint={severity === "CRITICAL" ? "red" : severity === "HIGH" ? "amber" : "blue"} label={`${SEVERITY_LABEL[severity]} (open)`} value={count(data.openBySeverity[severity])} href={links.issues({ sev: severity })} testid={`kpi-dq-${severity.toLowerCase()}`} />
        ))}
        <KpiTile metric="dq_fixed" icon={Wrench} tint="blue" label="Fixed, to verify" value={count(data.totals.fixed)} href={links.issues({ st: "FIXED" })} testid="kpi-dq-fixed" />
        <KpiTile metric="dq_verified" icon={BadgeCheck} tint="green" label="Verified" value={count(data.totals.verified)} href={links.issues({ st: "VERIFIED" })} testid="kpi-dq-verified" note={`${count(data.period.verified)} in the period`} />
        <KpiTile metric="dq_detected" icon={FileSearch} tint="amber" label="Detected in the period" value={count(data.period.detected)} href={links.issues({ st: "all", dview: "detected" })} testid="kpi-dq-detected" compare={{ now: data.period.detected, before: data.previous.detected, against: text }} />
        <KpiTile metric="dq_resolved" icon={BadgeCheck} tint="green" label="Fixed in the period" value={count(data.period.fixed)} href={links.issues({ st: "all", dview: "fixed" })} testid="kpi-dq-resolved" compare={{ now: data.period.fixed, before: data.previous.fixed, against: text }} />
        <KpiTile metric="dq_unassigned" icon={UserX} tint="amber" label="Open, nobody assigned" value={count(data.totals.unassigned)} href={links.issues({ assignee: "0" })} testid="kpi-dq-unassigned" />
      </section>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card title="Open issues by severity" note="Each check has one severity (the Stage 1 audit's defaults): Critical, High, Medium, Low. Each part opens its issues." testid="quality-by-severity">
          <Donut title="Open issues by severity" centerLabel="Open issues" slices={SEVERITIES.map((severity) => ({ key: severity, label: SEVERITY_LABEL[severity], value: data.openBySeverity[severity], colorVar: SEVERITY_COLOR[severity], href: links.issues({ sev: severity }) }))} testid="quality-severity-donut" />
        </Card>
        <Card title="Open issues by module" note="Where the records are: Approvals, Tasks, Information, People." testid="quality-by-module">
          <BarList title="Open issues by module" rows={data.openByModule.map((row) => ({ label: row.module, value: row.open, href: links.issues({ qmod: row.module }) }))} empty="No open issues." />
        </Card>
        <Card title="Open issues by department" note="The department each record counts under in Analytics (requests: the raiser's; tasks: the assignee's; information: the sender's; people: their own), today." testid="quality-by-department">
          <BarList title="Open issues by department" rows={data.openByDepartment.slice(0, 12).map((row) => ({ label: row.name, value: row.open, href: links.issues({ dept: String(row.id) }) }))} empty="No open issues." />
        </Card>
      </div>

      <Card title="Quality trend" note="Issues first detected, and issues fixed (by IT, or no longer found by the check run), in the period. History starts with the first check run (2 Dec 2026, migration M1)." testid="quality-trend">
        <LineChart
          title="Detected and fixed"
          labels={data.trend.keys.map((key) => bucketLabel(key, data.trend.grain))}
          series={[
            { key: "detected", label: "Detected", colorVar: "--color-warning-600", marker: "circle" },
            { key: "fixed", label: "Fixed", colorVar: "--color-success-600", marker: "square", dash: "6 3" },
          ]}
          values={{ detected: data.trend.detected, fixed: data.trend.fixed }}
          empty="No issue detected or fixed in this period."
        />
      </Card>

      <Card title="The 14 checks" note="Records found now (worked out when the page opens: the checks' definitions are unchanged) and the issues recorded for each check at the last run. A check with records now but no open issues has new records since the last run. Each check opens its issues; fix each record at the source (Where to fix)." testid="quality-checks">
        <DataGrid
          caption="Data quality checks"
          testid="quality-table"
          columns={[{ label: "Check" }, { label: "Module" }, { label: "Severity" }, { label: "Records now", numeric: true }, { label: "Open issues", numeric: true }, { label: "Fixed, to verify", numeric: true }, { label: "Verified", numeric: true }, { label: "Where to fix" }]}
          rows={data.checks.map((check) => ({
            key: check.key,
            cells: [
              <Link key="c" href={links.issues({ check: check.key, st: "all" })} className="link" data-testid={`check-${check.key}`}>
                {check.label}
              </Link>,
              check.module,
              <Badge key="s" className={SEVERITY_BADGE[check.severity]}>{SEVERITY_LABEL[check.severity]}</Badge>,
              <span key="n" className={`tabular-nums ${check.count > 0 ? "font-semibold text-warning-600" : "text-success-600"}`} data-testid={`check-count-${check.key}`}>{check.count > 0 ? count(check.count) : "✓ 0"}</span>,
              check.openIssues > 0 ? <Link key="o" href={links.issues({ check: check.key })} className="link tabular-nums" data-testid={`check-open-${check.key}`}>{count(check.openIssues)}</Link> : <span key="o" data-testid={`check-open-${check.key}`}>0</span>,
              check.fixedIssues > 0 ? <Link key="f" href={links.issues({ check: check.key, st: "FIXED" })} className="link tabular-nums">{count(check.fixedIssues)}</Link> : "0",
              check.verifiedIssues > 0 ? <Link key="v" href={links.issues({ check: check.key, st: "VERIFIED" })} className="link tabular-nums">{count(check.verifiedIssues)}</Link> : "0",
              <span key="w" className="whitespace-normal text-left">{check.fix}</span>,
            ],
            sort: [check.label, check.module, ["CRITICAL", "HIGH", "MEDIUM", "LOW"].indexOf(check.severity), check.count, check.openIssues, check.fixedIssues, check.verifiedIssues, check.fix],
            search: `${check.label} ${check.module}`,
          }))}
          noun="checks"
          defaultSize={25}
          paged={false}
          minWidth="min-w-[1040px]"
        />
        <p className="mt-3 text-label">
          Approval-specific checks (amendments, overrides, budget warnings, stuck requests) are on{" "}
          <Link href={links.approvals} className="link inline-flex min-h-6 items-center">
            Approval Analytics
          </Link>{" "}
          and Admin → Needs attention.
        </p>
      </Card>
    </div>
  );
}

// --- Issue Register -----------------------------------------------------------------------
function issueColumns(links: Links): RegisterColumn<IssueRow>[] {
  return [
    {
      key: "id",
      label: "Issue",
      cell: (row) => (
        <Link href={links.track(row.id)} className="link inline-flex min-h-6 items-center font-medium" data-testid="issue-track">
          DQ-{row.id}
        </Link>
      ),
    },
    { key: "check", label: "Check", cardTitle: true, cell: (row) => <span className="block min-w-[14rem] whitespace-normal">{checkLabel(row.check)}</span> },
    { key: "module", label: "Module", cell: (row) => row.module },
    {
      key: "record",
      label: "Record",
      cell: (row) => (
        <span className="block min-w-[12rem]">
          <Link href={row.path} className="link inline-flex min-h-6 items-center font-medium" data-testid="issue-record">
            {row.ref}
          </Link>
          {row.title && <span className="block text-caption text-ink-muted">{row.title}</span>}
        </span>
      ),
    },
    { key: "department", label: "Department", cell: (row) => row.department ?? "No department" },
    { key: "severity", label: "Severity", cell: (row) => <Badge className={SEVERITY_BADGE[row.severity]}>{SEVERITY_LABEL[row.severity]}</Badge> },
    { key: "detected", label: "Detected", className: "whitespace-nowrap", cell: (row) => formatDate(row.detectedAt) },
    { key: "assignee", label: "Assigned to", cell: (row) => row.assignee ?? <span className="text-ink-muted">Nobody</span> },
    { key: "status", label: "Status", cell: (row) => <Badge className={STATUS_BADGE[row.status] ?? ""} testid="issue-status">{STATUS_LABEL[row.status]}{row.reopenCount > 0 ? ` · ${row.reopenCount}×` : ""}</Badge> },
    { key: "resolved", label: "Resolution date", className: "whitespace-nowrap", cell: (row) => (row.fixedAt ? formatDate(row.fixedAt) : "—") },
  ];
}

function SearchForm({ action, hidden, value, placeholder, testid }: { action: string; hidden: Query; value: string; placeholder: string; testid: string }) {
  return (
    <form action={action} className="mb-3 flex flex-wrap items-end gap-2" role="search">
      {Object.entries(hidden)
        .filter((entry): entry is [string, string] => Boolean(entry[1]))
        .map(([name, val]) => (
          <input key={name} type="hidden" name={name} value={val} />
        ))}
      <label className="min-w-[14rem] flex-1">
        <span className="field-label">Search</span>
        <input name="q" type="search" defaultValue={value} maxLength={100} placeholder={placeholder} className="field-input field-compact" data-testid={testid} />
      </label>
      <button type="submit" className="btn-secondary btn-compact min-h-6">
        Search
      </button>
    </form>
  );
}

async function Issues({ context, links }: { context: QualityContext; links: Links }) {
  const data = await loadIssueRegister(context);
  const { query } = context;
  const hidden = Object.fromEntries(Object.entries(new URL(links.self({ q: undefined, page: undefined }), "http://x").searchParams));
  return (
    <div className="space-y-4" data-testid="quality-issues">
      <Card title={`Issue register (${count(data.page.total)})`} note="One issue per record a check finds. The record opens where it is fixed; the issue number opens Assignment & Tracking. Resolution date: marked fixed, or no longer found by the check run." testid="quality-register-card">
        <SearchForm action={links.self({}).split("?")[0]!} hidden={hidden} value={query.q} placeholder="Record, title, assignee, department or DQ number" testid="quality-search" />
        <ServerRegister rows={data.rows} rowKey={(row) => row.id} page={data.page} columns={issueColumns(links)} sort={query.sort as IssueSort | null} dir={query.dir} size={query.size} searched={Boolean(query.q)} href={links.self} noun="issues" minWidth="min-w-[1180px]" testid="quality-register" />
      </Card>
    </div>
  );
}

// --- Assignment & Tracking -------------------------------------------------------------------
function IssueList({ title, rows, links, empty, testid, note }: { title: string; rows: IssueRow[]; links: Links; empty: string; testid: string; note?: string }) {
  return (
    <Card title={title} note={note} testid={testid}>
      {rows.length ? (
        <ul className="divide-y divide-line">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-label">
              <span>
                <Link href={links.track(row.id)} className="link inline-flex min-h-6 items-center font-medium">
                  DQ-{row.id} · {row.ref}
                </Link>
                <span className="block text-caption text-ink-muted">{checkLabel(row.check)}</span>
              </span>
              <Badge className={SEVERITY_BADGE[row.severity]}>{SEVERITY_LABEL[row.severity]}</Badge>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState>{empty}</EmptyState>
      )}
    </Card>
  );
}

function EventList({ events }: { events: IssueEventRow[] }) {
  if (!events.length) return <EmptyState>No history yet.</EmptyState>;
  return (
    <ol className="space-y-2" data-testid="quality-issue-history">
      {events.map((event) => (
        <li key={event.id} className="rounded-md border border-line px-3 py-2 text-label">
          <p className="flex flex-wrap items-center gap-2">
            <strong>{EVENT_LABEL[event.type] ?? event.type}</strong>
            {event.type === "ASSIGNED" && <span>→ {event.assignee ?? "nobody"}</span>}
            <span className="text-caption text-ink-muted">
              {formatDateTime(event.at)} · {event.actor ?? "Check run"}
            </span>
          </p>
          {event.note && <p className="mt-1 whitespace-pre-wrap">{event.note}</p>}
        </li>
      ))}
    </ol>
  );
}

async function Tracking({ context, links }: { context: QualityContext; links: Links }) {
  const data = await loadTracking(context);
  if (!data) return null;
  const issue = data.issue;
  return (
    <div className="space-y-5" data-testid="quality-tracking">
      {context.query.issue && !issue && <EmptyState>That issue doesn&apos;t exist. Choose one below or in the Issue Register.</EmptyState>}
      {issue ? (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          <Card title={`DQ-${issue.id}: ${checkLabel(issue.check)}`} note="The record, where to fix it, and the actions open to you. Every change is kept in the history (and the audit log)." className="xl:col-span-2" testid="quality-issue">
            <dl className="mb-4 grid grid-cols-1 gap-x-6 gap-y-2 text-label sm:grid-cols-2">
              <div>
                <dt className="text-caption text-ink-muted">Record</dt>
                <dd>
                  <Link href={issue.path} className="link inline-flex min-h-6 items-center font-medium" data-testid="quality-issue-record">
                    {issue.ref}
                  </Link>
                  {issue.title && <span className="block text-caption text-ink-muted">{issue.title}</span>}
                </dd>
              </div>
              <div>
                <dt className="text-caption text-ink-muted">Status</dt>
                <dd>
                  <Badge className={STATUS_BADGE[issue.status] ?? ""} testid="quality-issue-status">{STATUS_LABEL[issue.status]}</Badge>
                  {issue.reopenCount > 0 && <span className="ml-2 text-caption text-ink-muted">reopened {issue.reopenCount}×</span>}
                </dd>
              </div>
              <div>
                <dt className="text-caption text-ink-muted">Severity · module · department</dt>
                <dd>
                  {SEVERITY_LABEL[issue.severity]} · {issue.module} · {issue.department ?? "No department"}
                </dd>
              </div>
              <div>
                <dt className="text-caption text-ink-muted">Assigned to</dt>
                <dd data-testid="quality-issue-assignee">{issue.assignee ?? "Nobody"}</dd>
              </div>
              <div>
                <dt className="text-caption text-ink-muted">Detected · last found</dt>
                <dd>
                  {formatDateTime(issue.detectedAt)} · {formatDateTime(issue.lastSeenAt)}
                </dd>
              </div>
              <div>
                <dt className="text-caption text-ink-muted">Resolution · verified</dt>
                <dd>
                  {issue.fixedAt ? `${formatDateTime(issue.fixedAt)} (${issue.fixedBy ?? "check run"})` : "—"} · {issue.verifiedAt ? `${formatDateTime(issue.verifiedAt)} (${issue.verifiedBy})` : "—"}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-caption text-ink-muted">Where to fix</dt>
                <dd>{QUALITY_CHECK_FIX[issue.check] ?? "—"}</dd>
              </div>
            </dl>
            <QualityIssueActions key={`${issue.id}-${issue.version}`} issueId={issue.id} version={issue.version} actions={data.actions} assignees={data.assignees} assignedTo={issue.assigneeId} />
          </Card>
          <Card title="History" note="Newest first. The check run appears as Check run." testid="quality-issue-events">
            <EventList events={data.events} />
          </Card>
        </div>
      ) : (
        <p className="text-label text-ink-muted">Choose an issue (its DQ number) to assign, comment, mark fixed, verify or reopen it.</p>
      )}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <IssueList title="Assigned to me (open)" rows={data.mine} links={links} empty="Nothing open is assigned to you." testid="quality-mine" note="The ten most severe, oldest first." />
        <IssueList title="Open, nobody assigned" rows={data.unassigned} links={links} empty="Every open issue has someone." testid="quality-unassigned" note="The ten most severe, oldest first." />
        <IssueList title="Fixed, waiting for you to verify" rows={data.awaitingVerification} links={links} empty="Nothing waiting for you to verify." testid="quality-to-verify" note="Fixed by someone else or by the check run; oldest first." />
      </div>
      <Card title="Workload by assignee" note="Issues not yet verified, per person. Each number opens their issues." testid="quality-workload">
        {data.workload.length ? (
          <DataGrid
            caption="Workload by assignee"
            columns={[{ label: "Assigned to" }, { label: "Open", numeric: true }, { label: "Fixed, to verify", numeric: true }]}
            rows={data.workload.map((row) => ({
              key: String(row.id),
              cells: [row.name, <Link key="o" href={links.issues({ assignee: String(row.id) })} className="link tabular-nums">{count(row.open)}</Link>, <Link key="f" href={links.issues({ assignee: String(row.id), st: "FIXED" })} className="link tabular-nums">{count(row.fixed)}</Link>],
              sort: [row.name, row.open, row.fixed],
              search: row.name,
            }))}
            noun="people"
            minWidth="auto"
          />
        ) : (
          <EmptyState>No issue is assigned yet.</EmptyState>
        )}
      </Card>
    </div>
  );
}

// --- Quality History ---------------------------------------------------------------------
async function HistoryPage({ context, links }: { context: QualityContext; links: Links }) {
  const data = await loadQualityHistory(context);
  if (!data) return null;
  const { query } = context;
  const hidden = Object.fromEntries(Object.entries(new URL(links.self({ q: undefined, page: undefined }), "http://x").searchParams));
  const firstIndex = data.months.detected.findIndex((value) => value !== null);
  const eventColumns: RegisterColumn<IssueEventRow>[] = [
    { key: "at", label: "When", sortable: false, className: "whitespace-nowrap", cell: (row) => formatDateTime(row.at) },
    { key: "issue", label: "Issue", sortable: false, cell: (row) => <Link href={links.track(row.issueId)} className="link inline-flex min-h-6 items-center">DQ-{row.issueId}</Link> },
    { key: "event", label: "Event", sortable: false, cardTitle: true, cell: (row) => <span>{EVENT_LABEL[row.type] ?? row.type}{row.type === "ASSIGNED" ? ` → ${row.assignee ?? "nobody"}` : ""}</span> },
    { key: "check", label: "Check", sortable: false, cell: (row) => <span className="block min-w-[12rem] whitespace-normal">{row.check ? checkLabel(row.check) : ""}</span> },
    { key: "record", label: "Record", sortable: false, cell: (row) => (row.path ? <Link href={row.path} className="link inline-flex min-h-6 items-center">{row.ref}</Link> : row.ref) },
    { key: "by", label: "By", sortable: false, cell: (row) => row.actor ?? <span className="text-ink-muted">Check run</span> },
    { key: "note", label: "Note", sortable: false, cell: (row) => <span className="block min-w-[12rem] whitespace-pre-wrap">{row.note ?? ""}</span> },
  ];
  return (
    <div className="space-y-5" data-testid="quality-history">
      <Card title="Quality trend (12 months)" note="Issues detected, fixed and verified each month. History starts with the first check run (migration M1); earlier months have no data, not zero." testid="quality-history-trend">
        {data.months.since ? (
          <>
            <LineChart
              title="Issues per month"
              labels={data.months.months.slice(Math.max(0, firstIndex)).map(monthLabel)}
              series={[
                { key: "detected", label: "Detected", colorVar: "--color-warning-600", marker: "circle" },
                { key: "fixed", label: "Fixed", colorVar: "--color-success-600", marker: "square", dash: "6 3" },
                { key: "verified", label: "Verified", colorVar: "--color-primary-600", marker: "diamond", dash: "2 3" },
              ]}
              values={{ detected: data.months.detected.slice(Math.max(0, firstIndex)), fixed: data.months.fixed.slice(Math.max(0, firstIndex)), verified: data.months.verified.slice(Math.max(0, firstIndex)) }}
              empty="No issue detected, fixed or verified yet."
            />
            {firstIndex > 0 && (
              <div className="mt-2">
                <NotEnoughHistory since={formatDate(data.months.since)} what="Data quality history" />
              </div>
            )}
          </>
        ) : (
          <NotEnoughHistory since="the first check run" what="Data quality history" />
        )}
      </Card>
      <Card title={`Issue and correction history (${count(data.events.page.total)})`} note="Every change to an issue in the period, newest first: detected, assigned, comments, marked fixed, no longer found, verified, reopened. Choose Event in the filters for one kind (Marked fixed, Verified: the correction history)." testid="quality-events-card">
        <SearchForm action={links.self({}).split("?")[0]!} hidden={hidden} value={query.q} placeholder="Record, note or person" testid="quality-history-search" />
        <ServerRegister rows={data.events.rows} rowKey={(row) => row.id} page={data.events.page} columns={eventColumns} sort={null} dir={query.dir} size={query.size} searched={Boolean(query.q)} href={links.self} noun="events" minWidth="min-w-[1080px]" testid="quality-events" />
      </Card>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title="User activity" note="What each person did to issues in the period." testid="quality-activity">
          {data.activity.length ? (
            <DataGrid
              caption="User activity"
              columns={[{ label: "Person" }, { label: "Assigned", numeric: true }, { label: "Comments", numeric: true }, { label: "Marked fixed", numeric: true }, { label: "Verified", numeric: true }, { label: "Reopened", numeric: true }]}
              rows={data.activity.map((row) => ({ key: row.name, cells: [row.name, count(row.assigned), count(row.commented), count(row.fixed), count(row.verified), count(row.reopened)], sort: [row.name, row.assigned, row.commented, row.fixed, row.verified, row.reopened], search: row.name }))}
              noun="people"
              minWidth="auto"
            />
          ) : (
            <EmptyState>Nobody acted on an issue in this period.</EmptyState>
          )}
        </Card>
        <Card title="Department trends" note="Per department: issues detected and fixed in the period, and open now." testid="quality-departments">
          {data.departments.length ? (
            <DataGrid
              caption="Department trends"
              columns={[{ label: "Department" }, { label: "Detected", numeric: true }, { label: "Fixed", numeric: true }, { label: "Open now", numeric: true }]}
              rows={data.departments.map((row) => ({ key: String(row.id), cells: [row.name, count(row.detected), count(row.fixed), <Link key="o" href={links.issues({ dept: String(row.id) })} className="link tabular-nums">{count(row.open)}</Link>], sort: [row.name, row.detected, row.fixed, row.open], search: row.name }))}
              noun="departments"
              minWidth="auto"
            />
          ) : (
            <EmptyState>No issues yet.</EmptyState>
          )}
        </Card>
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title="Recurring problems: checks" note="Checks whose records came back after they were fixed (times reopened, all time)." testid="quality-recurring-checks">
          {data.recurringChecks.length ? (
            <BarList title="Times reopened by check" rows={data.recurringChecks.map((row) => ({ label: checkLabel(row.check), value: row.reopened, href: links.issues({ check: row.check, st: "all" }), note: `${count(row.issues)} issue${row.issues === 1 ? "" : "s"}` }))} />
          ) : (
            <EmptyState>Nothing has come back after a fix.</EmptyState>
          )}
        </Card>
        <IssueList title="Recurring problems: records" rows={data.recurring} links={links} empty="No issue has been reopened." testid="quality-recurring" note="The issues reopened most often." />
      </div>
      <p className="text-caption text-ink-muted">
        <Inbox aria-hidden="true" className="mr-1 inline h-4 w-4" />
        The history is append-only: nothing in it is ever changed or removed.
      </p>
    </div>
  );
}
