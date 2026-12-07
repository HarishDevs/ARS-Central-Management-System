import Link from "next/link";
import { LineChart, type Series } from "@/features/analytics/Charts";
import { EmptyState } from "@/features/ui/Display";
import { formatDate } from "@/lib/format/date";
import { MAIN_PRIORITIES, priorityKey } from "@/server/approvals/pending-matrix";
import { registerHref, TREND_DAYS, type PendingOverview } from "@/server/approvals/pending-overview";

// v1.113.0 (D-655..D-658; owner 7 Dec 2026): pending approvals by priority
// (rows) and the raiser's department (columns), with a Total row and column,
// under the count cards of Approval Management; every number opens the
// Approval Analytics Request Register with the same scope, department and
// priority (view "pending_all"), so the list holds exactly those requests.
// Then the daily trend of the last 30 India days. Server component. On a
// phone the table scrolls sideways with the priority column kept in view.
const count = (value: number) => value.toLocaleString("en-IN");

// The fixed categorical order of the chart tokens (validated light and dark):
// Total first, then the owner's four priorities highest first.
const TREND_SERIES: Series[] = [
  { key: "total", label: "Total", colorVar: "--color-chart-1", marker: "circle" },
  { key: "Critical", label: "Critical", colorVar: "--color-chart-2", marker: "square", dash: "6 3" },
  { key: "Most Important", label: "Most Important", colorVar: "--color-chart-3", marker: "diamond", dash: "2 3" },
  { key: "Important", label: "Important", colorVar: "--color-chart-4", marker: "circle", dash: "8 3 2 3" },
  { key: "Normal", label: "Normal", colorVar: "--color-chart-5", marker: "square", dash: "1 2" },
];

function Cell({ value, href, linked, label, strong }: { value: number; href: string; linked: boolean; label: string; strong?: boolean }) {
  const text = count(value);
  const cls = `tabular-nums ${strong ? "font-semibold" : ""}`;
  if (!linked || value === 0) return <span className={`${cls} ${value === 0 ? "text-ink-faint" : ""}`}>{text}</span>;
  return (
    <Link href={href} className={`link ${cls}`} aria-label={`${text} pending: ${label}. Open the list`} data-testid="pending-matrix-link">
      {text}
    </Link>
  );
}

export function PendingMatrix({ data, basePath = "/users/menu/approvals" }: { data: PendingOverview; basePath?: string }) {
  const { matrix, scope, scopes, linked } = data;
  const kind = scope.kind;
  const stickyHead = "sticky left-0 z-[2] bg-surface";
  return (
    <section className="space-y-4" aria-labelledby="pending-matrix-title" data-testid="pending-matrix">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="pending-matrix-title" className="font-semibold">
            Pending approvals by priority and department
          </h2>
          <p className="text-label text-ink-muted">
            In progress or on hold now (waiting for an approver), by the raiser&apos;s department. {scope.label}. Each number opens those requests.
          </p>
        </div>
        {scopes.length > 1 && (
          <nav aria-label="Whose requests" className="flex flex-wrap gap-1.5" data-testid="pending-matrix-scopes">
            {scopes.map((item) => (
              <Link
                key={item.kind}
                href={`${basePath}?scope=${item.kind}`}
                aria-current={item.kind === kind ? "page" : undefined}
                className={`rounded-full border px-3 py-1 text-label ${item.kind === kind ? "border-primary-600 bg-primary-50 font-semibold text-primary-700" : "border-line text-ink-muted hover:bg-surface-muted"}`}
              >
                {item.label}
              </Link>
            ))}
          </nav>
        )}
      </div>
      {matrix.total === 0 ? (
        <EmptyState title="Nothing is pending" body={`No request in “${scope.label}” is waiting for an approver now.`} />
      ) : (
        <div className="overflow-x-auto rounded-md border border-line" tabIndex={0} role="region" aria-labelledby="pending-matrix-title">
          <table className="data-table min-w-full" data-testid="pending-matrix-table">
            <caption className="sr-only">Pending approvals: priority in rows, the raiser&apos;s department in columns, with totals</caption>
            <thead>
              <tr>
                <th scope="col" className={`${stickyHead} text-left`}>
                  Priority
                </th>
                {matrix.columns.map((column) => (
                  <th key={column.key} scope="col" className="whitespace-nowrap text-right">
                    {column.label}
                  </th>
                ))}
                <th scope="col" className="text-right font-semibold">
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {matrix.rows.map((row) => (
                <tr key={row.key} data-priority={row.key}>
                  <th scope="row" className={`${stickyHead} whitespace-nowrap text-left font-medium`}>
                    {row.label}
                  </th>
                  {matrix.columns.map((column) => (
                    <td key={column.key} className="text-right">
                      <Cell value={row.cells[column.key] ?? 0} href={registerHref(kind, column.key, row.key)} linked={linked} label={`${row.label}, ${column.label}`} />
                    </td>
                  ))}
                  <td className="text-right">
                    <Cell value={row.total} href={registerHref(kind, null, row.key)} linked={linked} label={`${row.label}, all departments`} strong />
                  </td>
                </tr>
              ))}
              <tr className="border-t-2 border-line" data-priority="total">
                <th scope="row" className={`${stickyHead} text-left font-semibold`}>
                  Total
                </th>
                {matrix.columns.map((column) => (
                  <td key={column.key} className="text-right">
                    <Cell value={matrix.columnTotals[column.key] ?? 0} href={registerHref(kind, column.key, null)} linked={linked} label={`every priority, ${column.label}`} strong />
                  </td>
                ))}
                <td className="text-right">
                  <Cell value={matrix.total} href={registerHref(kind, null, null)} linked={linked} label="every priority, all departments" strong />
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
      <PendingTrend data={data} />
    </section>
  );
}

function PendingTrend({ data }: { data: PendingOverview }) {
  if (!data.trend) return <p className="card px-4 py-3 text-label text-ink-muted">The daily trend could not be worked out just now. Refresh the page to try again.</p>;
  const labels = data.trend.map((point) => formatDate(point.day).replace(/ \d{4}$/, ""));
  const values: Record<string, number[]> = { total: data.trend.map((point) => point.total) };
  for (const name of MAIN_PRIORITIES) values[name] = data.trend.map((point) => point.byPriority[priorityKey(name)] ?? 0);
  return (
    <div data-testid="pending-trend">
      <LineChart
        title={`Pending at the end of each day, last ${TREND_DAYS} days`}
        help="Requests in progress or on hold at the end of each India day (today: now), rebuilt from each request's history (sent back, resubmitted, reopened, approved, rejected, withdrawn). Priority and department are today's values. Other priorities and requests without one are in the Total."
        labels={labels}
        series={TREND_SERIES}
        values={values}
        empty={`Nothing was pending in the last ${TREND_DAYS} days.`}
      />
      {data.trendTruncated && <p className="mt-1 text-caption text-ink-muted">Only the first 20,000 requests are in the trend.</p>}
    </div>
  );
}
