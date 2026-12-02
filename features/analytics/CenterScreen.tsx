import { formatDate } from "@/lib/format/date";
import { ClientSortTable } from "@/features/ui/ClientSortTable";
import { DateRangeField } from "@/features/ui/DateRangeField";
import { TicketBoard } from "@/features/analytics/TicketBoard";
import Link from "next/link";
import { ListToolbar } from "@/features/ui/ListToolbar";
import { PhoneFold } from "@/features/analytics/PhoneFold";
import { isMobileLayout } from "@/server/ui/layout-mode";
import { BarChart3 } from "lucide-react";
import { FitPages } from "@/features/analytics/FitPages";
import { PageHeader } from "@/features/shell/PageHeader";
import { Hint } from "@/features/ui/Hint";
import { AnalyticsPicker } from "@/features/analytics/AnalyticsPicker";
import { LineChart } from "@/features/analytics/Charts";
import { BOARDS, type BoardAccess, forecastNext, monthLabel, type BoardKey } from "@/server/analytics/center";
import { comparisonPeriod, indiaToday, PERIOD_LABEL, resolvePeriod, type CompareMode, type PeriodKey } from "@/server/analytics/periods";
import type { Scope, Viewer } from "@/server/analytics/scope";
import { formatIndiaTime } from "@/server/notifications/security-messages";
import {
  approvalSummary,
  infoSummary,
  monthlyActivity,
  qualityChecks,
  taskSummary,
} from "@/lib/db/repositories/analytics-center.repository";
import { ListPage } from "@/features/ui/ListPage";
import { analyticsHref } from "@/server/analytics/core/legacy";
import { modulePath, moduleOfBoard } from "@/server/analytics/core/registry";
import { cleanViewQuery, viewTarget } from "@/server/analytics/core/views";
import { MODULE_QUERY_SPECS } from "@/server/analytics/modules/specs";
import { withParams } from "@/server/analytics/query";
import { SavedViewMenu } from "@/features/analytics/shell/SavedViewMenu";
import type { AnalyticsView } from "@/lib/db/repositories/analytics-views.repository";

// v1.12.0 (D-156): the Analytics Center's boards other than Approval
// analytics (which keeps its own screen). Everything is aggregated on the
// server for the viewer's scope; nothing here loads raw records into the
// browser. Each number is defined in the metric dictionary.
type Base = "/users/analytics" | "/admin/insights/analytics";
type Query = Record<string, string | undefined>;

// v1.101.0 (D-534): a board link goes straight to its module address
// (/users/analytics/<module>), the board itself never travels as ?board=.
export function boardHref(base: Base, query: Query, changes: Query): string {
  return analyticsHref(base, { ...query, ...changes });
}

// v1.12.1 (owner): the dashboard and whose numbers are chosen from
// dropdowns. Scope, period and comparison carry over between dashboards.
export function BoardPicker({ base, board, boards, soon = [], query, scopes, scope }: { base: Base; board: BoardKey; boards: readonly BoardKey[]; soon?: readonly BoardKey[]; query: Query; scopes: Scope[]; scope: Scope }) {
  const carry = { scope: scope.kind, period: query.period, from: query.from, to: query.to, compare: query.compare };
  return (
    <AnalyticsPicker
      boards={BOARDS.filter((item) => boards.includes(item.key) || soon.includes(item.key)).map((item) => ({ value: item.key, label: item.label, href: boardHref(base, carry, { board: item.key }), disabled: !boards.includes(item.key) }))}
      board={board}
      scopes={scopes.map((item) => ({ value: item.kind, label: item.label, href: boardHref(base, { ...carry, board }, { scope: item.kind }) }))}
      scope={scope.kind}
    />
  );
}


const pct = (value: number | null) => (value === null ? "—" : `${value}%`);
const day = (iso: string) => formatDate(iso);

function Section({ title, children, note }: { title: string; children: React.ReactNode; note?: string }) {
  return (
    <section aria-label={title} className="mb-8">
      {/* D-179: how a section is worked out is a hover hint on its title. */}
      <h2 className="mb-3 flex items-center gap-1.5 text-body font-semibold">
        {title}
        <Hint text={note} align="start" />
      </h2>
      {children}
    </section>
  );
}



// v1.58.0 (D-351, owner): every column sorts both ways (ClientSortTable).
function Table({ caption, head, rows, testid }: { caption: string; head: string[]; rows: React.ReactNode[][]; testid?: string }) {
  return <ClientSortTable caption={caption} head={head} rows={rows} testid={testid} minWidth="min-w-[640px]" />;
}

export async function CenterScreen({ base, board, boards, soon = [], query, scope, scopes, viewer, canExport, views = [] }: { base: Base; board: Exclude<BoardKey, "approvals" | "tasks" | "overview" | "employees" | "departments" | "sla">; boards: readonly BoardKey[]; soon?: readonly BoardKey[]; modules: BoardAccess["modules"]; query: Query; scope: Scope; scopes: Scope[]; viewer: Viewer; canExport: boolean; views?: AnalyticsView[] }) {
  // v1.99.0 (D-506, D-516) → v1.101.0 (D-533): Tickets is the first module on the shared Analytics shell.
  if (board === "tickets") return <TicketBoard base={base} boards={boards} soon={soon} query={query} viewer={viewer} canExport={canExport} views={views} />;
  const now = new Date();
  const today = indiaToday(now);
  const period = resolvePeriod({ key: query.period, from: query.from, to: query.to }, today);
  const compare: CompareMode = query.compare === "LAST_YEAR" ? "LAST_YEAR" : "PREVIOUS";
  const previous = comparisonPeriod(period, compare);
  const compareLabel = compare === "LAST_YEAR" ? "same period last year" : "previous period";
  const carry: Query = { board, scope: scope.kind, period: period.key, from: query.from, to: query.to, compare: query.compare };
  const meta = BOARDS.find((item) => item.key === board)!;
  const exportHref = (kind: string) => `/api/analytics/export?${new URLSearchParams(Object.entries({ ...carry, kind, base: base === "/admin/insights/analytics" ? "admin" : "users", q: query.q, sort: query.sort }).filter((entry): entry is [string, string] => Boolean(entry[1]))).toString()}`;

  return (
    <ListPage
      header={
          <PageHeader title="Analytics" icon={BarChart3} description={meta.what} meta={`${scope.label} · ${period.label}: ${day(period.from)} – ${day(period.to)}, compared with ${day(previous.from)} – ${day(previous.to)}. India time (UTC+5:30).`}>
            <Link href={`${base}/metrics`} className="link text-label">
              How these are worked out
            </Link>
            {/* v1.101.0 (D-536, audit bug 11): every board keeps saved views. */}
            <SavedViewMenu target={viewTarget(moduleOfBoard(board) ?? "executive")} views={views} hrefOf={(saved) => withParams(modulePath(base, moduleOfBoard(board) ?? "executive"), saved)} query={cleanViewQuery({ ...carry, mscope: query.mscope }, MODULE_QUERY_SPECS[moduleOfBoard(board) ?? "executive"])} />
          </PageHeader>
      }
    >
      <PhoneFold mobile={await isMobileLayout()} summary={`${scope.label} · ${period.label}`}>
      <BoardPicker base={base} board={board} boards={boards} soon={soon} query={query} scopes={scopes} scope={scope} />

      {/* v1.51.1 (owner): toolbar filters instead of a filter form. */}
      <ListToolbar
        id="center-filters"
        path={modulePath(base, moduleOfBoard(board) ?? "executive")}
        label="Filter analytics"
        keep={{ scope: scope.kind, mscope: query.mscope === "all" ? "all" : undefined }}
        filterCount={[period.key !== "30d", compare !== "PREVIOUS"].filter(Boolean).length}
        clearHref={boardHref(base, { board, scope: scope.kind }, {})}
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
        {/* v1.89.0 (D-425): one From – To picker instead of two native date inputs. */}
        <DateRangeField id="period-dates" label="Dates" hint="(custom)" pickerLabel="Custom dates" from={period.from} to={period.to} />
        <div>
          <label htmlFor="compare" className="field-label">
            Compare with
          </label>
          <select id="compare" name="compare" defaultValue={compare} className="field-input field-compact">
            <option value="PREVIOUS">Previous period</option>
            <option value="LAST_YEAR">Same period last year</option>
          </select>
        </div>
          </>
        }
      />
      </PhoneFold>

      {/* D-258: the board in pages that each fit the window. */}
      <FitPages label="Analytics">
      {/* v1.103.0 (TD-071 retired for these two): Information and Meetings are on the shared shell (features/analytics/modules/{information,meetings}). */}
      {board === "trends" && <Trends scope={scope} viewer={viewer} period={period} previous={previous} compareLabel={compareLabel} today={today} exportHref={canExport ? exportHref("monthly") : null} />}
      {board === "quality" && <Quality base={base} carry={carry} scope={scope} viewer={viewer} today={today} />}
      </FitPages>

      <p className="mt-8 flex items-center gap-1.5 text-caption text-ink-muted" data-testid="center-refreshed">
        As of {formatIndiaTime(now)}.
        <Hint text="Figures are worked out when the page opens. Period figures use each record's own date (raised, created, completed, decided, published or acknowledged); “now” figures ignore the period." align="start" />
      </p>
    </ListPage>
  );
}

type Common = { scope: Scope; viewer: Viewer; period: ReturnType<typeof resolvePeriod>; previous: ReturnType<typeof resolvePeriod>; compareLabel: string };

// v1.104.0 (D-569; TD-071 retired for the Overview): the Executive overview moved to
// Executive Intelligence (features/analytics/modules/executive/ExecutiveAnalytics.tsx).

// v1.105.0 (D-578, D-582; TD-071): the Employee, Department and SLA boards moved to People & Departments
// (features/analytics/modules/people) and SLA & Compliance (features/analytics/modules/sla).

async function Trends({ scope, viewer, period, previous, compareLabel, today, exportHref }: Common & { today: string; exportHref: string | null }) {
  const [monthly, approvals, approvalsBefore, tasks, tasksBefore, info, infoBefore] = await Promise.all([
    monthlyActivity(scope, viewer, today, 24),
    approvalSummary(scope, viewer, period),
    approvalSummary(scope, viewer, previous),
    taskSummary(scope, viewer, period),
    taskSummary(scope, viewer, previous),
    infoSummary(scope, viewer, period),
    infoSummary(scope, viewer, previous),
  ]);
  const last12 = monthly.slice(-12);
  const change = (now: number, then: number) => (then === 0 ? (now === 0 ? "0%" : "new") : `${now >= then ? "+" : ""}${Math.round(((now - then) / then) * 100)}%`);
  const series: [string, number[]][] = [
    ["Requests raised", monthly.map((row) => row.requestsRaised)],
    ["Tasks created", monthly.map((row) => row.tasksCreated)],
    ["Information published", monthly.map((row) => row.infoPublished)],
  ];
  const forecasts = series.map(([label, values]) => [label, forecastNext(values.slice(0, -1))] as const); // whole months only
  return (
    <>
      <Section title={`This period against the ${compareLabel}`}>
        <ul className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="trend-cards">
          {[
            { label: "Requests raised", now: approvals.created, then: approvalsBefore.created },
            { label: "Requests completed", now: approvals.completed, then: approvalsBefore.completed },
            { label: "Tasks completed", now: tasks.completed, then: tasksBefore.completed },
            { label: "Information published", now: info.published, then: infoBefore.published },
          ].map((card) => (
            <li key={card.label} className="card px-4 py-3">
              <p className="text-caption text-ink-muted">{card.label}</p>
              <p className="mt-1 text-stat font-semibold tabular-nums">{card.now.toLocaleString("en-IN")}</p>
              <p className={`text-caption ${card.now > card.then ? "text-success-600" : card.now < card.then ? "text-danger-600" : "text-ink-muted"}`}>
                {change(card.now, card.then)} against {card.then.toLocaleString("en-IN")}
              </p>
            </li>
          ))}
        </ul>
        <Table
          caption="Period comparison"
          head={["Measure", "This period", "Comparison", "Change"]}
          rows={[
            ["Requests raised", approvals.created, approvalsBefore.created, change(approvals.created, approvalsBefore.created)],
            ["Requests completed", approvals.completed, approvalsBefore.completed, change(approvals.completed, approvalsBefore.completed)],
            ["Approval completion rate", pct(approvals.completionRate), pct(approvalsBefore.completionRate), "—"],
            ["Tasks created", tasks.created, tasksBefore.created, change(tasks.created, tasksBefore.created)],
            ["Tasks completed", tasks.completed, tasksBefore.completed, change(tasks.completed, tasksBefore.completed)],
            ["Task completion rate", pct(tasks.completionRate), pct(tasksBefore.completionRate), "—"],
            ["Information published", info.published, infoBefore.published, change(info.published, infoBefore.published)],
            ["Acknowledgement rate", pct(info.ackRate), pct(infoBefore.ackRate), "—"],
          ]}
        />
      </Section>
      <Section title="Last 12 months">
        {exportHref && (
          <p className="mb-2">
            <a href={exportHref} className="link text-label">
              Download 24 months as CSV
            </a>
          </p>
        )}
        <LineChart
          title="Completion over 12 months"
          labels={last12.map((row) => monthLabel(row.month))}
          series={[
            { key: "closed", label: "Requests completed", colorVar: "--color-primary-600", marker: "circle" },
            { key: "tasks", label: "Tasks completed", colorVar: "--color-warning-600", marker: "square", dash: "6 3" },
            { key: "acks", label: "Acknowledgements", colorVar: "--color-success-600", marker: "diamond", dash: "2 3" },
          ]}
          values={{ closed: last12.map((row) => row.requestsClosed), tasks: last12.map((row) => row.tasksCompleted), acks: last12.map((row) => row.acknowledgements) }}
          empty="Nothing completed in the last 12 months."
        />
        <div className="mt-4">
          <Table
            caption="Monthly activity"
            head={["Month", "Requests raised", "Requests completed", "Tasks created", "Tasks completed", "Info published", "Acknowledgements"]}
            rows={last12.map((row) => [monthLabel(row.month), row.requestsRaised, row.requestsClosed, row.tasksCreated, row.tasksCompleted, row.infoPublished, row.acknowledgements])}
          />
        </div>
      </Section>
      <Section title="Next-month estimates" note="A straight-line estimate over the last 12 complete months, with a range. Shown only when there are 12 months of steady history; it is an estimate, not a promise.">
        <ul className="space-y-1 text-label" data-testid="center-forecasts">
          {forecasts.map(([label, forecast]) => (
            <li key={label}>
              <strong>{label}:</strong> {forecast ? `about ${forecast.value} (likely ${forecast.low}–${forecast.high})` : "not enough history yet (needs 12 complete months with activity)."}
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}

async function Quality({ base, carry, scope, viewer, today }: { base: Base; carry: Query; scope: Scope; viewer: Viewer; today: string }) {
  const checks = await qualityChecks(scope, viewer, today);
  return (
    <Section title="Data quality" note="Records with missing or inconsistent data, and where to fix each. These are review indicators, not proof of a mistake.">
      <ul className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="quality-cards">
        {checks.map((check) => (
          <li key={check.key} className={`card border-l-4 px-4 py-3 ${check.count > 0 ? "border-l-warning-600" : "border-l-success-600"}`}>
            <p className="text-caption text-ink-muted">{check.module}</p>
            <p className="mt-0.5 text-label font-medium">{check.label}</p>
            <p className={`mt-1 text-stat font-semibold tabular-nums ${check.count > 0 ? "text-warning-600" : "text-success-600"}`}>{check.count > 0 ? check.count.toLocaleString("en-IN") : "✓ 0"}</p>
          </li>
        ))}
      </ul>
      <Table caption="Data quality checks" testid="quality-table" head={["Check", "Module", "Records", "Where to fix"]} rows={checks.map((check) => [check.label, check.module, check.count, <span key={check.key} className="whitespace-normal text-left">{check.fix}</span>])} />
      <p className="mt-3 text-label">
        Approval-specific checks (amendments, overrides, budget warnings, stuck requests) are on{" "}
        <Link href={boardHref(base, carry, { board: "approvals" })} className="link">
          Approval analytics
        </Link>{" "}
        and Admin → Needs attention.
      </p>
    </Section>
  );
}
