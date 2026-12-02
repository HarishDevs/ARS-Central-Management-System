import Link from "next/link";
import { notFound } from "next/navigation";
import { Clock, FileBarChart, History, Save } from "lucide-react";
import { requireArea } from "@/server/authorization/guards";
import { canExport, canUseReports, featureOn } from "@/server/settings/features";
import { AnalyticsShell } from "@/features/analytics/shell/AnalyticsShell";
import { ModuleTabs } from "@/features/analytics/shell/ModuleTabs";
import { LinkPager } from "@/features/analytics/grid/Pager";
import { Badge } from "@/features/ui/Display";
import { Hint } from "@/features/ui/Hint";
import { AlertForm, DeleteViewButton, DuplicateViewButton, ScheduleForm, ToggleForm } from "@/features/analytics/ReportForms";
import { GenerateTab } from "@/features/analytics/reports/GenerateTab";
import { CENTRE_TABS, centreHref, type CentreTab } from "@/features/analytics/reports/links";
import { listActiveUserOptions } from "@/lib/db/repositories/admin-users.repository";
import { listReportViews } from "@/lib/db/repositories/analytics-views.repository";
import { personLabel } from "@/lib/people/label";
import { availableScopes, reportScopes } from "@/server/analytics/scope";
import { pageInfo } from "@/server/analytics/core/paging";
import { REPORT, reportsFor } from "@/server/reports/catalogue";
import { listHistory, type HistoryEntry } from "@/server/reports/history";
import { ALERT_METRICS, SEVERITY_LABEL, listAlertRules, listSchedules } from "@/server/reports/schedules";
import { describeSchedule } from "@/server/reports/schedule-time";
import { formatIndiaTime } from "@/server/notifications/security-messages";
import type { AuthenticatedUser } from "@/types/auth";

// v1.108.0 (D-620; owner's brief §9; Stage 1 audit §2 "12 Report Centre"): ONE
// Report Centre at /users/analytics/reports with four tabs (plain links, so only
// the open tab loads): Generate, Saved, Scheduled (with the alerts), History.
// Who: the IT team and the Super Admin (canUseReports, unchanged since v1.7.1);
// downloads, schedules and background exports keep their own checks (Can
// export, the scheduled-reports switch) on the server. It sits in the users
// space under Analytics, so the sidebar (and Classic view's Analytics menu)
// stays and the breadcrumb leads back to Analytics (the v1.101.1 lesson, D-543).
const TABS: { key: CentreTab; label: string; icon: typeof FileBarChart }[] = [
  { key: "generate", label: "Generate", icon: FileBarChart },
  { key: "saved", label: "Saved", icon: Save },
  { key: "scheduled", label: "Scheduled", icon: Clock },
  { key: "history", label: "History", icon: History },
];
const HISTORY_SIZE = 25;
const SOURCE_LABEL: Record<HistoryEntry["source"], string> = { GENERATED: "Downloaded", EXPORTED: "Background export", SCHEDULED: "Scheduled" };
const STATUS_TONE = { DONE: "success", WORKING: "neutral", FAILED: "danger", SKIPPED: "warning", EXPIRED: "neutral" } as const;
const STATUS_LABEL = { DONE: "Done", WORKING: "Being made", FAILED: "Failed", SKIPPED: "Skipped", EXPIRED: "No longer kept" } as const;

export async function ReportCentre({ searchParams }: { searchParams: Record<string, string | undefined> }) {
  const { user } = await requireArea("users");
  if (!(await canUseReports(user))) notFound();
  const tab: CentreTab = (CENTRE_TABS as readonly string[]).includes(searchParams.tab ?? "") ? (searchParams.tab as CentreTab) : "generate";
  const exporting = await canExport(user);
  const scheduling = exporting && (await featureOn("scheduled_reports", user));
  const scopes = await availableScopes({ id: user.id, roles: user.roles });
  const reports = reportsFor(reportScopes(scopes).map((scope) => scope.kind), { roles: user.roles, modules: user.modules });
  const now = new Date();
  return (
    <AnalyticsShell
      base="/users/analytics"
      module="reports"
      title="Report Centre"
      description="Generate a report, choose its columns, preview it and download it as Excel, CSV or PDF; save it, schedule it by email, and see everything you ran."
      meta="IT team and Super Admin · each report shows only what you may see, worked out when it runs"
      tabs={<ModuleTabs tabs={TABS.map((item) => ({ ...item, href: centreHref({ tab: item.key }) }))} active={tab} label="Report Centre" testid="report-centre-tabs" tabTestId={(key) => `report-tab-${key}`} />}
      refreshedAt={now}
      refreshHref={centreHref({ ...searchParams })}
      refreshNote="Reports are worked out when the page opens; Refresh runs it again."
    >
      <div data-testid="report-centre" data-tab={tab} className="min-w-0">
        {tab === "generate" && <GenerateTab user={user} reports={reports} raw={searchParams} exporting={exporting} scheduling={scheduling} />}
        {tab === "saved" && <SavedTab user={user} reportKeys={reports.map((report) => report.key)} />}
        {tab === "scheduled" && <ScheduledTab user={user} scheduling={scheduling} />}
        {tab === "history" && <HistoryTab user={user} page={Number(searchParams.page) || 1} />}
      </div>
    </AnalyticsShell>
  );
}

async function SavedTab({ user, reportKeys }: { user: AuthenticatedUser; reportKeys: string[] }) {
  const views = await listReportViews(user.id, reportKeys);
  if (!views.length)
    return (
      <p className="card px-5 py-4 text-label text-ink-muted" data-testid="saved-empty">
        No saved reports yet. In Generate, pick a report, set its filters and columns, then <strong>Save this view</strong>.
      </p>
    );
  return (
    <ul className="space-y-3" data-testid="saved-reports">
      {views.map((view) => {
        const run = centreHref({ tab: "generate", report: view.target, ...view.query });
        const filters = Object.keys(view.query).filter((name) => !["cols", "group", "agg", "sortBy", "dir"].includes(name)).length;
        return (
          <li key={view.id} className="card flex flex-wrap items-center justify-between gap-3 px-4 py-3" data-testid="saved-report">
            <span className="min-w-0">
              <span className="font-semibold">{view.name}</span>
              <span className="block text-caption text-ink-muted">
                {REPORT[view.target]?.name ?? view.target} · {filters} filter{filters === 1 ? "" : "s"}
                {view.query.cols || view.query.group || view.query.agg ? " · own columns" : ""}
                {view.isDefault ? " · opens by default" : ""}
                {!view.mine ? ` · shared by ${view.ownerName}` : view.shared ? " · shared" : ""}
              </span>
            </span>
            <span className="flex flex-wrap items-center gap-2">
              <Link href={run} className="btn-primary btn-compact">
                Run again<span className="sr-only"> {view.name}</span>
              </Link>
              {view.mine && (
                <Link href={centreHref({ tab: "generate", report: view.target, ...view.query, edit: String(view.id) })} className="btn-secondary btn-compact">
                  Edit<span className="sr-only"> {view.name}</span>
                </Link>
              )}
              <DuplicateViewButton viewId={view.id} name={view.name} />
              {view.mine && <DeleteViewButton viewId={view.id} name={view.name} label="Delete" className="btn-secondary btn-compact text-danger-600" />}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

async function ScheduledTab({ user, scheduling }: { user: AuthenticatedUser; scheduling: boolean }) {
  const viewer = { id: user.id, roles: user.roles };
  const [schedules, alerts, scopes] = await Promise.all([listSchedules(user.id), listAlertRules(user.id), availableScopes(viewer)]);
  const people = scheduling && schedules.length ? (await listActiveUserOptions()).filter((person) => person.id !== user.id).map((person) => ({ id: person.id, label: personLabel(person), detail: person.departmentName ?? undefined })) : [];
  const nameOf = new Map(people.map((person) => [person.id, person.label]));
  const hourText = (hour: number) => `${String(hour).padStart(2, "0")}:00`;
  const metrics = Object.entries(ALERT_METRICS)
    .filter(([, metric]) => metric.scopes.some((kind) => scopes.some((scope) => scope.kind === kind)))
    .map(([key, metric]) => ({ key, label: metric.label, scopes: [...metric.scopes], needsDays: metric.needsDays }));
  return (
    <>
      <section aria-labelledby="schedules" className="card mb-6 px-5 py-4" data-testid="schedules">
        <h2 id="schedules" className="mb-2 font-semibold">
          My scheduled reports
        </h2>
        <p className="mb-2 text-caption text-ink-muted">Daily, weekly, monthly, every financial quarter (April, July, October, January) or once each financial year (April–March), India time. Each run uses the permissions you (and anyone you added) have at that moment.</p>
        {schedules.length === 0 ? (
          <p className="text-label text-ink-muted">
            None yet. In <Link href={centreHref({ tab: "generate" })} className="link">Generate</Link>, open a report and choose &ldquo;Email this to me regularly&rdquo;.
          </p>
        ) : (
          <ul className="divide-y divide-line">
            {schedules.map((schedule) => (
              <li key={schedule.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-label" data-testid="schedule-row">
                <span className="min-w-0">
                  <Link href={centreHref({ tab: "generate", report: schedule.reportKey, ...schedule.query })} className="link font-semibold">
                    {REPORT[schedule.reportKey]?.name ?? schedule.reportKey}
                  </Link>{" "}
                  · {describeSchedule(schedule)} (India time) · {schedule.format.toUpperCase()}
                  <span className="block text-caption text-ink-muted">
                    {schedule.active ? `Next: ${formatIndiaTime(schedule.nextRunAt)}` : "Switched off"}
                    {schedule.lastStatus ? ` · last: ${schedule.lastStatus.toLowerCase()}` : ""}
                    {schedule.failures ? ` · ${schedule.failures} failure${schedule.failures === 1 ? "" : "s"} in a row` : ""}
                    {schedule.recipients.length ? ` · also to ${schedule.recipients.map((personId) => nameOf.get(personId)?.replace(/ \(.*\)$/, "") ?? `#${personId}`).join(", ")}` : ""}
                  </span>
                  {scheduling && (
                    <ScheduleForm
                      people={people}
                      existing={{ id: schedule.id, frequency: schedule.frequency, weekday: schedule.weekday, monthDay: schedule.monthDay, monthOfYear: schedule.monthOfYear, hourIst: schedule.hourIst, format: schedule.format, recipients: schedule.recipients }}
                    />
                  )}
                </span>
                <ToggleForm kind="schedule" id={schedule.id} active={schedule.active} label={REPORT[schedule.reportKey]?.name ?? "schedule"} />
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-caption text-ink-muted">
          Every delivery is listed in <Link href={centreHref({ tab: "history" })} className="link">History</Link>.
        </p>
      </section>

      <section aria-labelledby="alerts-title" id="alerts" className="card px-5 py-4" data-testid="alerts">
        <div className="mb-3 flex items-center gap-1.5">
          <h2 id="alerts-title" className="font-semibold">
            My alerts
          </h2>
          <Hint text="Checked every few minutes. You're told in the app (and by email if you choose) when a number reaches your line, at most once a day while it stays there. Quiet hours hold a warning until they end; a critical alert is sent at once." align="start" />
        </div>
        {alerts.length > 0 && (
          <ul className="mb-4 divide-y divide-line">
            {alerts.map((rule) => {
              const metric = ALERT_METRICS[rule.metric];
              return (
                <li key={rule.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-label">
                  <span className="min-w-0">
                    <span className="font-semibold">{metric ? (metric.needsDays ? metric.label.replace("N", String(rule.param ?? 3)) : metric.label) : rule.metric}</span> · {scopes.find((scope) => scope.kind === rule.scopeKind)?.label ?? rule.scopeKind} · line {rule.threshold}
                    <span className="block text-caption text-ink-muted">
                      {SEVERITY_LABEL[rule.severity]} · {rule.channels === "INBOX" ? "app inbox" : "inbox and email"}
                      {rule.quietStart !== null && rule.quietEnd !== null ? ` · quiet ${hourText(rule.quietStart)}–${hourText(rule.quietEnd)}${rule.severity === "CRITICAL" ? " (critical ignores it)" : ""}` : ""}
                      {" · "}
                      {rule.active ? (rule.firing ? "Over the line now" : "Watching") : "Switched off"}
                      {rule.lastValue !== null ? ` · last value ${rule.lastValue}` : ""}
                      {rule.lastFiredAt ? ` · last told ${formatIndiaTime(rule.lastFiredAt)}` : ""}
                    </span>
                  </span>
                  <ToggleForm kind="alert" id={rule.id} active={rule.active} label={`alert #${rule.id}`} />
                </li>
              );
            })}
          </ul>
        )}
        {!scheduling ? <p className="text-label text-ink-muted">Scheduled reports and alerts are switched off at the moment.</p> : metrics.length ? <AlertForm scopes={scopes.map((scope) => ({ kind: scope.kind, label: scope.label }))} metrics={metrics} /> : <p className="text-label text-ink-muted">No alerts are available for your role yet.</p>}
      </section>
    </>
  );
}

async function HistoryTab({ user, page }: { user: AuthenticatedUser; page: number }) {
  const first = await listHistory(user.id, Math.max(1, page), HISTORY_SIZE);
  const info = pageInfo(first.total, page, HISTORY_SIZE);
  const { entries } = info.page === page ? first : await listHistory(user.id, info.page, HISTORY_SIZE);
  if (!first.total)
    return (
      <p className="card px-5 py-4 text-label text-ink-muted" data-testid="history-empty">
        Nothing yet. Downloads, background exports and scheduled deliveries are listed here.
      </p>
    );
  const pageHrefs = Object.fromEntries(Array.from({ length: info.pages }, (_, index) => [index + 1, centreHref({ tab: "history", page: String(index + 1) })]));
  return (
    <section aria-labelledby="history-title" className="card min-w-0 px-4 py-4 sm:px-5" data-testid="history">
      <h2 id="history-title" className="mb-1 font-semibold">
        Execution history
      </h2>
      <p className="mb-3 text-caption text-ink-muted">Your direct downloads, background exports and scheduled deliveries, newest first. Background exports can be downloaded for 7 days.</p>
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Execution history">
        <table className="data-table">
          <caption className="sr-only">Execution history</caption>
          <thead>
            <tr>
              <th scope="col">Report</th>
              <th scope="col">How</th>
              <th scope="col">Requested by</th>
              <th scope="col">Date</th>
              <th scope="col">Status</th>
              <th scope="col" className="text-right">
                Rows
              </th>
              <th scope="col">Format</th>
              <th scope="col">Download</th>
              <th scope="col">Note</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={`${entry.source}-${entry.id}`} data-testid="history-row" data-source={entry.source}>
                <td>{REPORT[entry.reportKey]?.name ?? entry.reportKey}</td>
                <td>{SOURCE_LABEL[entry.source]}</td>
                <td>{entry.source === "SCHEDULED" ? `${user.name} (scheduled)` : user.name}</td>
                <td className="whitespace-nowrap">{formatIndiaTime(entry.at)}</td>
                <td>
                  <Badge tone={STATUS_TONE[entry.status]}>{STATUS_LABEL[entry.status]}</Badge>
                </td>
                <td className="text-right tabular-nums">{entry.rows === null ? "—" : entry.rows.toLocaleString("en-IN")}</td>
                <td>{entry.format ? (entry.format === "xlsx" ? "Excel" : entry.format.toUpperCase()) : "—"}</td>
                <td>
                  {entry.downloadable ? (
                    <a href={`/api/exports/${entry.id}`} className="link" download>
                      Download
                    </a>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="max-w-xs break-words text-caption text-ink-muted">{entry.message ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {info.pages > 1 && <LinkPager page={info.page} pages={info.pages} first={info.first} last={info.last} total={info.total} noun="runs" size={HISTORY_SIZE} pageHrefs={pageHrefs} sizeHrefs={{}} testid="history-pager" />}
      <p className="mt-3 text-caption text-ink-muted">
        Make a new one from <Link href={centreHref({ tab: "generate" })} className="link">Generate</Link>.
      </p>
    </section>
  );
}

