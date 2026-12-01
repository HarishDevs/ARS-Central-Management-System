import { formatDate } from "@/lib/format/date";
import { requireFeature } from "@/server/settings/feature-guard";
import Link from "next/link";
import { DateRangeField } from "@/features/ui/DateRangeField";
import { ListToolbar } from "@/features/ui/ListToolbar";
import { PhoneFold } from "@/features/analytics/PhoneFold";
import { isMobileLayout } from "@/server/ui/layout-mode";
import { BarChart3 } from "lucide-react";
import { FitPages } from "@/features/analytics/FitPages";
import { redirect } from "next/navigation";
import { boardOfModule, modulePath, type ModuleKey } from "@/server/analytics/core/registry";
import { analyticsHref, legacyAnalyticsHref } from "@/server/analytics/core/legacy";
import { viewTarget } from "@/server/analytics/core/views";
import { canExport } from "@/server/settings/features";
import { BoardPicker, CenterScreen } from "@/features/analytics/CenterScreen";
import { boardsFor, soonBoards, type BoardKey } from "@/server/analytics/center";
import { hasModule } from "@/server/modules/modules";
import { requireArea } from "@/server/authorization/guards";
import { PageHeader } from "@/features/shell/PageHeader";
import { Hint } from "@/features/ui/Hint";
import { PersonSelect } from "@/features/ui/PersonSelect";
import { personLabel } from "@/lib/people/label";
import { BarList, Heatmap, KpiCard, LineChart, StackedBar, hoursText } from "@/features/analytics/Charts";
import { resolveScope } from "@/server/analytics/scope";
import { bucketLabel, comparisonPeriod, indiaToday, PERIOD_LABEL, resolvePeriod, type PeriodKey } from "@/server/analytics/periods";
import { AGING_BUCKETS, SLA_LABEL, share } from "@/server/analytics/semantics";
import { loadAging, loadApproverLoad, loadBreakdown, loadKpis, loadNow, loadSla, loadSteps, loadTrend } from "@/lib/db/repositories/analytics.repository";
import { loadDueSoon, loadFilterChoices, loadHeatmap, loadHistory, loadQuality, loadStatusMix, type DrillKind } from "@/lib/db/repositories/analytics-more.repository";
import { dashboardChoices } from "@/lib/db/repositories/dashboards.repository";
import { findStuckRequests } from "@/server/ops/stuck";
import { ErrorState } from "@/features/ui/States";
import { formatIndiaTime } from "@/server/notifications/security-messages";
import { listViews } from "@/lib/db/repositories/analytics-views.repository";
import { openedPlainly } from "@/server/lists/views";
import { SavedViews, SaveViewForm } from "@/features/analytics/ReportForms";
import { readFilter, SLA_FILTER_LABEL, STATUS_FILTER_LABEL, withParams } from "@/server/analytics/query";
import { guardAnalyticsRate } from "@/server/analytics/rate";
import { ListPage } from "@/features/ui/ListPage";
// v1.7.1: the same screens in My approvals (/users/analytics) and in the
// Admin space (/admin/insights/analytics), so opening Analytics never changes space.
export type AnalyticsBase = "/users/analytics" | "/admin/insights/analytics";


// Role analytics (Addendum A, D-122; v1.7.0 list B). The scopes offered, and
// every query, depend on who is looking (server/analytics/scope.ts). Numbers
// follow the metric dictionary; "How these are worked out" opens it. Every
// number with a list behind it opens that list with the same filters.
export async function AnalyticsScreen({ searchParams, base, module = "approvals" }: { searchParams: Record<string, string | undefined>; base: AnalyticsBase; module?: ModuleKey }) {
  const { user } = await requireArea("users");
  // v1.72.1 (D-395): a switched-off feature says so (not a 404).
  await requireFeature("analytics", user);
  const viewer = { id: user.id, roles: user.roles };
  const isAdmin = user.roles.includes("IT_ADMIN") || user.roles.includes("SUPER_ADMIN");
  const query = searchParams;
  const path = modulePath(base, module);
  // B07 → v1.101.0 (D-535): the Approvals module keeps the DASHBOARD saved views;
  // opened with no filters, your default view applies (not after Clear on this page).
  // Every other module keeps its own views (target analytics_<module>, D-535).
  const views = await listViews(user.id, viewTarget(module));
  const defaultView = (await openedPlainly(path, query)) ? views.find((view) => view.isDefault && Object.keys(view.query).length > 0) : undefined;
  if (defaultView) redirect(module === "approvals" ? legacyAnalyticsHref(base, { board: "approvals", ...defaultView.query }) : withParams(path, defaultView.query));
  // C04: analytics is query-heavy; a burst of reloads is slowed down.
  const limited = await guardAnalyticsRate(user.id);
  const { scope, scopes } = await resolveScope(query.scope ?? (base === "/admin/insights/analytics" ? "ORGANISATION" : undefined), viewer);
  // v1.12.0 (D-156) → v1.101.0 (D-533): each board has its own address (the module);
  // the board comes from the address, never from a ?board= parameter.
  // D-206 (owner): only the dashboards this person needs, by module and role.
  const allModules = { approval: hasModule(user, "APPROVAL"), task: hasModule(user, "TASK"), information: hasModule(user, "INFORMATION"), meeting: hasModule(user, "MEETING"), ticket: hasModule(user, "TICKET") };
  // D-262 (owner): "My tasks" is about the person's tasks only: the Overview
  // (its Tasks part) and the Tasks dashboard; approval and information numbers
  // don't apply to it, so they aren't shown as zeros.
  const tasksOnly = scope.kind === "TASKS";
  const modules = tasksOnly ? { approval: false, task: true, information: false, meeting: false, ticket: false } : allModules;
  const teamHasReports = scopes.find((item) => item.kind === "TEAM")?.hasReports;
  const kinds = scopes.map((item) => item.kind);
  const boards = tasksOnly ? (["overview", "tasks"] as const).filter((key) => boardsFor({ modules: allModules, scopes: kinds, teamHasReports }).includes(key)) : boardsFor({ modules, scopes: kinds, teamHasReports });
  const requested = boardOfModule(module, query.tab, boards);
  // A dashboard this person can't use (an old link or saved view) opens their first one, keeping scope and period.
  if (!boards.includes(requested as (typeof boards)[number])) {
    const fallback: BoardKey = tasksOnly ? "tasks" : "overview";
    redirect(analyticsHref(base, { board: fallback, scope: query.scope, period: query.period, from: query.from, to: query.to, compare: query.compare }));
  }
  const board = requested as BoardKey;
  // D-307 (owner): dashboards of modules not given yet are listed, locked.
  const soon = tasksOnly ? [] : soonBoards(allModules);
  if (board !== "approvals" && !limited) return <CenterScreen base={base} board={board} boards={boards} soon={soon} modules={modules} query={query} scope={scope} scopes={scopes} viewer={viewer} canExport={await canExport(user)} views={views} />;
  const now = new Date();
  const period = resolvePeriod({ key: query.period, from: query.from, to: query.to }, indiaToday(now));
  const choices = await dashboardChoices();
  const { filter, compare, carried } = readFilter(query, { scope, period, typeIds: choices.types.map((type) => type.id), departmentIds: choices.departments.map((department) => department.id) });
  carried.board = "approvals";
  const previous = comparisonPeriod(period, compare);
  const compareLabel = compare === "LAST_YEAR" ? "same period last year" : period.key === "this_month" || period.key === "last_month" ? "previous month" : "previous period";
  if (limited) {
    return (
      <>
        <PageHeader title="Analytics" meta={scope.label} />
        <p role="alert" className="card px-4 py-3 text-label text-warning-600">
          Analytics was opened many times in the last minute. Wait a minute, then reload the page.
        </p>
      </>
    );
  }
  const benchmarked = scope.kind === "TEAM" || scope.kind === "DEPARTMENT";
  const organisation = { kind: "ORGANISATION" as const, label: "Whole organisation" };
  const orgFilter = { period, workflowId: filter.workflowId, departmentId: null };
  const [kpis, before, current, trend, aging, sla, byType, byDepartment, steps, approvers, stuck, due, quality, qualityBefore, statusMix, history, heatmap, filterChoices, orgKpis, orgQuality] = await Promise.all([
    loadKpis(scope, viewer, filter),
    loadKpis(scope, viewer, filter, previous),
    loadNow(scope, viewer, filter),
    loadTrend(scope, viewer, filter),
    loadAging(scope, viewer, filter),
    loadSla(scope, viewer, filter),
    loadBreakdown("type", scope, viewer, filter),
    scope.kind === "ORGANISATION" ? loadBreakdown("department", scope, viewer, filter) : Promise.resolve([]),
    scope.kind === "MINE" ? Promise.resolve([]) : loadSteps(scope, viewer, filter),
    loadApproverLoad(scope, viewer, filter),
    scope.kind === "ORGANISATION" ? findStuckRequests().catch(() => "failed" as const) : Promise.resolve(null),
    loadDueSoon(scope, viewer, filter),
    loadQuality(scope, viewer, filter),
    loadQuality(scope, viewer, filter, previous),
    loadStatusMix(scope, viewer, filter),
    loadHistory(scope, viewer, filter),
    scope.kind === "MINE" ? Promise.resolve(null) : loadHeatmap(scope, viewer, filter),
    loadFilterChoices(scope, viewer, filter),
    // B04: organisation figures for comparison (rates and times only, never records).
    benchmarked ? loadKpis(organisation, viewer, orgFilter) : Promise.resolve(null),
    benchmarked ? loadQuality(organisation, viewer, orgFilter) : Promise.resolve(null),
  ]);
  const drill = (kind: DrillKind, changes: Record<string, string | null> = {}) => withParams(`${base}/list`, carried, { kind, ...changes });
  const here = (changes: Record<string, string | null>) => withParams(path, Object.fromEntries(Object.entries(carried).filter(([key]) => key !== "board")), changes);
  const approvals = scope.kind === "APPROVALS";
  const day = (iso: string) => formatDate(iso);
  const onTime = share(kpis.onTimeDecisions, kpis.timedDecisions);
  const onTimeBefore = share(before.onTimeDecisions, before.timedDecisions);
  const departmentId = (name: string) => choices.departments.find((department) => department.name === name)?.id ?? null;
  const historyLabels = history.points.map((point) => bucketLabel(point.key, history.grain));

  return (
    <ListPage
      header={
          <PageHeader title="Analytics" icon={BarChart3} meta={`${scope.label} · ${period.label}: ${day(period.from)} – ${day(period.to)} (India time), compared with ${day(previous.from)} – ${day(previous.to)}`}>
            <Link href={`${base}/metrics`} className="link text-label">
              How these are worked out
            </Link>
          </PageHeader>
      }
    >
      <PhoneFold mobile={await isMobileLayout()} summary={`${scope.label} · ${period.label}`}>
      <BoardPicker base={base} board="approvals" boards={boards} soon={soon} query={{ ...query, period: period.key }} scopes={scopes} scope={scope} />

      {/* v1.51.1 (owner): toolbar filters instead of a filter form. */}
      <ListToolbar
        id="analytics-filters"
        path={path}
        label="Filter analytics"
        keep={{ scope: scope.kind }}
        filterCount={[period.key !== "30d", compare !== "PREVIOUS", carried.type, carried.department, carried.status, carried.approver, carried.step, carried.sla, carried.aging].filter(Boolean).length}
        clearHref={`${path}?scope=${scope.kind}`}
        filters={
          <>
          <div>
            <label htmlFor="period" className="field-label">
              Period
            </label>
            <select id="period" name="period" defaultValue={period.key} className="field-input field-compact">
              {(Object.keys(PERIOD_LABEL) as PeriodKey[]).map((key) => (
                <option key={key} value={key}>
                  {PERIOD_LABEL[key]}
                </option>
              ))}
            </select>
          </div>
          {/* v1.89.0 (D-425): one From – To picker (the app's day format) instead of two native date inputs. */}
          <DateRangeField id="period-dates" label="Dates" hint="(custom)" pickerLabel="Custom dates" from={period.from} to={period.to} />
          <div>
            <label htmlFor="compare" className="field-label">
              Compare with
            </label>
            <select id="compare" name="compare" defaultValue={compare} className="field-input field-compact">
              <option value="PREVIOUS">{period.key === "this_month" || period.key === "last_month" ? "Previous month" : "Previous period"}</option>
              <option value="LAST_YEAR">Same period last year</option>
            </select>
          </div>
          <div>
            <label htmlFor="type" className="field-label">
              Approval type
            </label>
            <select id="type" name="type" defaultValue={carried.type ?? ""} className="field-input field-compact">
              <option value="">All types</option>
              <option value="-1">Custom approvals</option>
              {choices.types.map((type) => (
                <option key={type.id} value={type.id}>
                  {type.name}
                </option>
              ))}
            </select>
          </div>
          {scope.kind === "ORGANISATION" && (
            <div>
              <label htmlFor="department" className="field-label">
                Raiser&apos;s department
              </label>
              <select id="department" name="department" defaultValue={carried.department ?? ""} className="field-input field-compact">
                <option value="">All departments</option>
                {choices.departments.map((department) => (
                  <option key={department.id} value={department.id}>
                    {department.name}
                  </option>
                ))}
              </select>
            </div>
          )}
            <div>
              <label htmlFor="status" className="field-label">
                Status now
              </label>
              <select id="status" name="status" defaultValue={carried.status ?? ""} className="field-input field-compact">
                <option value="">Any</option>
                {Object.entries(STATUS_FILTER_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="approver" className="field-label">
                Approver
              </label>
              <PersonSelect
                id="approver"
                name="approver"
                options={filterChoices.approvers.map((person) => ({ id: person.id, label: personLabel(person), detail: person.departmentName ?? undefined }))}
                defaultValue={carried.approver ? Number(carried.approver) : null}
                emptyLabel="Anyone"
                compact
              />
            </div>
            <div>
              <label htmlFor="step" className="field-label">
                Step
              </label>
              <select id="step" name="step" defaultValue={carried.step ?? ""} className="field-input field-compact">
                <option value="">Any</option>
                {filterChoices.steps.map((step) => (
                  <option key={step} value={step}>
                    {step}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="sla" className="field-label">
                Response time
              </label>
              <select id="sla" name="sla" defaultValue={carried.sla ?? ""} className="field-input field-compact">
                <option value="">Any</option>
                {Object.entries(SLA_FILTER_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="aging" className="field-label">
                Open for
              </label>
              <select id="aging" name="aging" defaultValue={carried.aging ?? ""} className="field-input field-compact">
                <option value="">Any age</option>
                {AGING_BUCKETS.map((bucket) => (
                  <option key={bucket.key} value={bucket.key}>
                    {bucket.label}
                  </option>
                ))}
              </select>
            </div>
          </>
        }
      />
      </PhoneFold>

      {/* D-258: the board in pages that each fit the window. */}
      <FitPages label="Analytics">

      <div className="mb-6 flex flex-wrap items-start gap-6">
        <SavedViews views={views.map((view) => ({ id: view.id, name: view.name, href: legacyAnalyticsHref(base, { board: "approvals", ...view.query }), mine: view.mine, shared: view.shared, isDefault: view.isDefault, ownerName: view.ownerName }))} />
        <SaveViewForm target="DASHBOARD" query={carried} />
        {isAdmin && (
          <Link href="/admin/insights/reports" className="link text-label">
            Reports and alerts
          </Link>
        )}
      </div>

      <h2 className="mb-2 text-label font-semibold text-ink-muted">Right now</h2>
      <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {approvals ? (
          <>
            <KpiCard metric="pending_tasks" value={current.pendingTasks} href="/users/queue" note="Waiting for you" />
            <KpiCard metric="overdue_tasks" value={current.overdueTasks} href="/users/queue?filter=overdue" />
            <KpiCard metric="pending_requests" value={current.pendingRequests} href={drill("pending")} />
            <KpiCard metric="paused" value={current.paused} href={drill("paused")} />
          </>
        ) : (
          <>
            <KpiCard metric="open_requests" value={current.openRequests} href={drill("open")} />
            <KpiCard metric="pending_requests" value={current.pendingRequests} href={drill("pending")} note={`${current.pendingTasks.toLocaleString("en-IN")} outstanding approval task${current.pendingTasks === 1 ? "" : "s"}`} />
            <KpiCard metric="overdue_requests" value={current.overdueRequests} href={drill("overdue")} note={`${current.overdueTasks.toLocaleString("en-IN")} overdue task${current.overdueTasks === 1 ? "" : "s"}`} />
            <KpiCard metric="awaiting_requester" value={current.awaitingRequester} href={drill("awaiting")} note={`${current.paused} on hold · ${current.blocked} blocked`} />
          </>
        )}
        <KpiCard metric="due_today" value={due.dueToday} href={drill("due_today")} />
        <KpiCard metric="due_week" value={due.dueWeek} href={drill("due_week")} />
        {/* D-233: a failed check shows as such, not as a missing tile. */}
        {stuck === "failed" ? <ErrorState variant="card" title="Stuck requests" body="This number couldn't be worked out just now. Reload to try again." /> : stuck && <KpiCard metric="stuck" value={stuck.length} href="/admin#attention" />}
      </div>

      <h2 className="mb-2 text-label font-semibold text-ink-muted">{period.label}</h2>
      <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {approvals ? (
          <>
            <KpiCard metric="decisions" value={kpis.decisions} previous={before.decisions} compareLabel={compareLabel} />
            <KpiCard metric="avg_decision_hours" value={kpis.avgDecisionHours} previous={before.avgDecisionHours} lowerIsBetter compareLabel={compareLabel} />
            <KpiCard metric="on_time_rate" value={onTime} previous={onTimeBefore} compareLabel={compareLabel} note={kpis.timedDecisions ? `${kpis.onTimeDecisions} of ${kpis.timedDecisions} with a response time` : "No steps with a response time"} />
            <KpiCard metric="sent_back" value={kpis.sentBack} previous={before.sentBack} href={drill("sent_back")} compareLabel={compareLabel} />
          </>
        ) : (
          <>
            <KpiCard metric="raised" value={kpis.raised} previous={before.raised} href={drill("raised")} compareLabel={compareLabel} />
            <KpiCard metric="approved" value={kpis.approved} previous={before.approved} href={drill("approved")} compareLabel={compareLabel} note={`${kpis.rejected} rejected · ${kpis.withdrawn} withdrawn`} />
            <KpiCard metric="approval_rate" value={kpis.approvalRate} previous={before.approvalRate} compareLabel={compareLabel} />
            <KpiCard metric="avg_cycle_hours" value={kpis.avgCycleHours} previous={before.avgCycleHours} lowerIsBetter compareLabel={compareLabel} />
            <KpiCard metric="on_time_rate" value={onTime} previous={onTimeBefore} compareLabel={compareLabel} />
            <KpiCard metric="sent_back" value={kpis.sentBack} previous={before.sentBack} href={drill("sent_back")} compareLabel={compareLabel} />
            <KpiCard metric="amendments" value={kpis.amendments} previous={before.amendments} compareLabel={compareLabel} />
            <KpiCard metric="budget_warnings" value={kpis.budgetWarnings} previous={before.budgetWarnings} compareLabel={compareLabel} note={`${kpis.duplicateOverrides} possible duplicate${kpis.duplicateOverrides === 1 ? "" : "s"} submitted anyway`} />
          </>
        )}
        <KpiCard metric="median_cycle_hours" value={quality.medianCycleHours} previous={qualityBefore.medianCycleHours} lowerIsBetter compareLabel={compareLabel} />
        <KpiCard metric="first_pass_rate" value={quality.firstPassRate} previous={qualityBefore.firstPassRate} compareLabel={compareLabel} />
        <KpiCard metric="rework_rate" value={quality.reworkRate} previous={qualityBefore.reworkRate} lowerIsBetter compareLabel={compareLabel} />
        <KpiCard metric="withdrawal_rate" value={quality.withdrawalRate} previous={qualityBefore.withdrawalRate} lowerIsBetter compareLabel={compareLabel} href={drill("withdrawn")} />
      </div>

      {orgKpis && orgQuality && (
        <section aria-labelledby="benchmark" className="card mb-6 overflow-x-auto px-4 py-3">
          <h2 id="benchmark" className="flex items-center gap-1.5 font-semibold">
            {scope.label} compared with the whole organisation
            <Hint text="Rates and times only, for the same period and approval type." align="start" />
          </h2>
          <table className="data-table mt-2">
            <thead>
              <tr>
                <th scope="col">Measure</th>
                <th scope="col" className="text-right">
                  {scope.label}
                </th>
                <th scope="col" className="text-right">
                  Whole organisation
                </th>
              </tr>
            </thead>
            <tbody>
              {[
                ["Approval rate", kpis.approvalRate === null ? "—" : `${kpis.approvalRate}%`, orgKpis.approvalRate === null ? "—" : `${orgKpis.approvalRate}%`],
                ["Decided in time", onTime === null ? "—" : `${onTime}%`, share(orgKpis.onTimeDecisions, orgKpis.timedDecisions) === null ? "—" : `${share(orgKpis.onTimeDecisions, orgKpis.timedDecisions)}%`],
                ["Average time to decide a request", hoursText(kpis.avgCycleHours), hoursText(orgKpis.avgCycleHours)],
                ["Typical time (median)", hoursText(quality.medianCycleHours), hoursText(orgQuality.medianCycleHours)],
                ["Approved first time", quality.firstPassRate === null ? "—" : `${quality.firstPassRate}%`, orgQuality.firstPassRate === null ? "—" : `${orgQuality.firstPassRate}%`],
              ].map(([label, mine, org]) => (
                <tr key={label}>
                  <th scope="row" className="font-normal">
                    {label}
                  </th>
                  <td className="text-right tabular-nums">{mine}</td>
                  <td className="text-right tabular-nums">{org}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <div className="mb-6">
        <LineChart
          title="Raised and decided over time"
          labels={trend.points.map((point) => bucketLabel(point.key, trend.grain))}
          series={[
            { key: "raised", label: "Raised", colorVar: "--color-primary-600", marker: "circle" },
            { key: "approved", label: "Approved", colorVar: "--color-success-600", dash: "6 4", marker: "square" },
            { key: "rejected", label: "Rejected", colorVar: "--color-error-600", dash: "2 4", marker: "diamond" },
          ]}
          values={{ raised: trend.points.map((point) => point.raised), approved: trend.points.map((point) => point.approved), rejected: trend.points.map((point) => point.rejected) }}
        />
      </div>

      <div className="mb-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <LineChart
          title="Backlog and overdue"
          help="Open requests, and approval tasks past their due time, at the end of each day, week or month."
          empty="Nothing open in this period."
          labels={historyLabels}
          series={[
            { key: "backlog", label: "Backlog (open)", colorVar: "--color-primary-600", marker: "circle" },
            { key: "overdue", label: "Overdue tasks", colorVar: "--color-error-600", dash: "6 4", marker: "diamond" },
          ]}
          values={{ backlog: history.points.map((point) => point.backlog), overdue: history.points.map((point) => point.overdue) }}
        />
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
          values={{
            approved: history.points.map((point) => point.approved),
            rejected: history.points.map((point) => point.rejected),
            sentBack: history.points.map((point) => point.sentBack),
            breaches: history.points.map((point) => point.breaches),
          }}
        />
      </div>

      <div className="mb-6 grid grid-cols-1 gap-6 lg:grid-cols-3">
        <StackedBar
          title="What became of the requests raised"
          help="Status now of the requests raised in the period."
          parts={[
            { key: "IN_PROGRESS", label: "In progress", value: statusMix.IN_PROGRESS ?? 0, colorVar: "--color-primary-600", href: drill("raised", { status: "IN_PROGRESS" }) },
            { key: "ON_HOLD", label: "On hold", value: statusMix.ON_HOLD ?? 0, colorVar: "--color-warning-600", pattern: true, href: drill("raised", { status: "ON_HOLD" }) },
            { key: "CHANGES_REQUIRED", label: "Changes required", value: statusMix.CHANGES_REQUIRED ?? 0, colorVar: "--color-warning-600", href: drill("raised", { status: "CHANGES_REQUIRED" }) },
            { key: "APPROVED", label: "Approved", value: statusMix.APPROVED ?? 0, colorVar: "--color-success-600", href: drill("raised", { status: "APPROVED" }) },
            { key: "REJECTED", label: "Rejected", value: statusMix.REJECTED ?? 0, colorVar: "--color-error-600", href: drill("raised", { status: "REJECTED" }) },
            { key: "CANCELLED", label: "Withdrawn", value: statusMix.CANCELLED ?? 0, colorVar: "--color-border-strong", href: drill("raised", { status: "CANCELLED" }) },
          ]}
        />
        <StackedBar
          title="Response-time status"
          help="Outstanding tasks now, and tasks decided in the period."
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
        <BarList title="Open requests by age since raised" rows={AGING_BUCKETS.map((bucket) => ({ label: bucket.label, value: aging.sinceSubmission[bucket.key], href: aging.sinceSubmission[bucket.key] ? drill("open", { aging: bucket.key }) : undefined }))} empty="No open requests." />
      </div>

      <div className="mb-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <BarList title="Outstanding tasks by time at the current step" rows={AGING_BUCKETS.map((bucket) => ({ label: bucket.label, value: aging.atCurrentStep[bucket.key] }))} empty="No outstanding tasks." />
        <BarList title="Raised by approval type" rows={byType.map((row) => ({ label: row.name, value: row.raised, href: row.id ? drill("raised", { type: String(row.id) }) : undefined, note: `${row.approved} approved · ${row.rejected} rejected · ${row.open} open · ${hoursText(row.avgCycleHours)} average` }))} />
        {scope.kind === "ORGANISATION" && <BarList title="Raised by department" rows={byDepartment.map((row) => ({ label: row.name, value: row.raised, href: row.id ? drill("raised", { department: String(row.id) }) : undefined, note: `${row.approved} approved · ${row.open} open · ${hoursText(row.avgCycleHours)} average` }))} />}
        {steps.length > 0 && (
          <BarList
            title="Where requests wait (outstanding tasks by step)"
            rows={steps.map((row) => ({ label: `${row.workflow} · ${row.step}`, value: row.pending, href: row.pending ? drill("pending", { step: row.step }) : undefined, note: `${row.decisions} decided · ${hoursText(row.avgDecisionHours)} average · ${row.onTimePercent === null ? "no response time" : `${row.onTimePercent}% in time`}` }))}
          />
        )}
        {approvers.length > 0 && (
          <BarList title="Approver workload (outstanding tasks)" rows={approvers.map((row) => ({ label: row.name, value: row.pending, href: row.pending ? drill("pending", { approver: String(row.id) }) : undefined, note: `${row.overdue} overdue · ${row.decided} decided · ${hoursText(row.avgDecisionHours)} average` }))} />
        )}
      </div>

      {heatmap && (
        <div className="mb-6">
          <Heatmap
            title="Where tasks wait, by department and step"
            help="Outstanding tasks now, by the raiser's department and the step. Darker means more; every cell shows its number."
            rows={heatmap.departments}
            columns={heatmap.steps}
            cells={heatmap.cells}
            cellHref={(department, step) => {
              const id = departmentId(department);
              return drill("pending", { step, ...(scope.kind === "ORGANISATION" && id ? { department: String(id) } : {}) });
            }}
          />
        </div>
      )}

      </FitPages>
      <p className="flex flex-wrap items-center gap-1.5 text-caption text-ink-muted">
        As of {formatIndiaTime(now)}.
        <Link href={here({})} className="link">
          Refresh
        </Link>
        <Hint text="Live figures; deleted requests are never counted." align="start" />
      </p>
    </ListPage>
  );
}
