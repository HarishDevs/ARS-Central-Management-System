import { formatDate } from "@/lib/format/date";
import { DateRangeField } from "@/features/ui/DateRangeField";
import { TicketBoard } from "@/features/analytics/TicketBoard";
import Link from "next/link";
import { ListToolbar } from "@/features/ui/ListToolbar";
import { PhoneFold } from "@/features/analytics/PhoneFold";
import { isMobileLayout } from "@/server/ui/layout-mode";
import { BarChart3 } from "lucide-react";
import { PageHeader } from "@/features/shell/PageHeader";
import { Hint } from "@/features/ui/Hint";
import { AnalyticsPicker } from "@/features/analytics/AnalyticsPicker";
import { BOARDS, type BoardAccess, type BoardKey } from "@/server/analytics/center";
import { comparisonPeriod, indiaToday, PERIOD_LABEL, resolvePeriod, type CompareMode, type PeriodKey } from "@/server/analytics/periods";
import type { Scope, Viewer } from "@/server/analytics/scope";
import { formatIndiaTime } from "@/server/notifications/security-messages";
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


const day = (iso: string) => formatDate(iso);





export async function CenterScreen({ base, board, boards, soon = [], query, scope, scopes, viewer, canExport, views = [] }: { base: Base; board: Exclude<BoardKey, "approvals" | "tasks" | "overview" | "employees" | "departments" | "sla" | "trends" | "quality">; boards: readonly BoardKey[]; soon?: readonly BoardKey[]; modules: BoardAccess["modules"]; query: Query; scope: Scope; scopes: Scope[]; viewer: Viewer; canExport: boolean; views?: AnalyticsView[] }) {
  // v1.99.0 (D-506, D-516) → v1.101.0 (D-533): Tickets is the first module on the shared Analytics shell.
  if (board === "tickets") return <TicketBoard base={base} boards={boards} soon={soon} query={query} viewer={viewer} canExport={canExport} views={views} />;
  const now = new Date();
  const today = indiaToday(now);
  const period = resolvePeriod({ key: query.period, from: query.from, to: query.to }, today);
  const compare: CompareMode = query.compare === "LAST_YEAR" ? "LAST_YEAR" : "PREVIOUS";
  const previous = comparisonPeriod(period, compare);
  const carry: Query = { board, scope: scope.kind, period: period.key, from: query.from, to: query.to, compare: query.compare };
  const meta = BOARDS.find((item) => item.key === board)!;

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


      <p className="mt-8 flex items-center gap-1.5 text-caption text-ink-muted" data-testid="center-refreshed">
        As of {formatIndiaTime(now)}.
        <Hint text="Figures are worked out when the page opens. Period figures use each record's own date (raised, created, completed, decided, published or acknowledged); “now” figures ignore the period." align="start" />
      </p>
    </ListPage>
  );
}

// v1.104.0 (D-569; TD-071 retired for the Overview): the Executive overview moved to
// Executive Intelligence (features/analytics/modules/executive/ExecutiveAnalytics.tsx).

// v1.105.0 (D-578, D-582; TD-071): the Employee, Department and SLA boards moved to People & Departments
// (features/analytics/modules/people) and SLA & Compliance (features/analytics/modules/sla).

// v1.106.0 (D-600, D-604; TD-071 retired for these two): Trends & Forecasts and Data
// Quality moved to the shared shell (features/analytics/modules/{trends,quality}).
