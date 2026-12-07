import Link from "next/link";
import { LineChart, type Series } from "@/features/analytics/Charts";
import { EmptyState } from "@/features/ui/Display";
import { formatDate } from "@/lib/format/date";
import { DESK_AHEAD_DAYS, DESK_CHIPS, DESK_KINDS, DESK_LABEL, DESK_PAST_DAYS, deskChipHref, deskListHref, type DeskChip, type DeskKind } from "@/server/approvals/desk";
import type { PendingOverview } from "@/server/approvals/pending-overview";

// v1.115.0 (D-675..D-682; owner 7 Dec 2026): "Waiting at my end" on Approval
// Management (Classic → Approvals), replacing the v1.113 pending matrix.
// Chips (All, Pending, Hold, Changes requested) with their counts choose the
// numbers; the matrix has the requester's department in rows and the
// priority in columns, a Total row and column; every number (not under All)
// opens the list that holds exactly those items. Then a chart of the same
// items by due date. Server component; the chip is in the address (?kind=).
const count = (value: number) => value.toLocaleString("en-IN");

// Fixed categorical order of the validated chart tokens (light and dark), one per kind.
const KIND_SERIES: Record<DeskKind, Series> = {
  pending: { key: "pending", label: "Pending", colorVar: "--color-chart-1", marker: "circle" },
  hold: { key: "hold", label: "Hold", colorVar: "--color-chart-2", marker: "square", dash: "6 3" },
  changes: { key: "changes", label: "Changes requested", colorVar: "--color-chart-3", marker: "diamond", dash: "2 3" },
};
const NOUN: Record<DeskChip, string> = { all: "waiting at your end", pending: "pending with you", hold: "on hold at your step", changes: "sent back by you, with the requester" };

function Cell({ value, href, label, strong }: { value: number; href: string | null; label: string; strong?: boolean }) {
  const text = count(value);
  const cls = `tabular-nums ${strong ? "font-semibold" : ""}`;
  if (!href || value === 0) return <span className={`${cls} ${value === 0 ? "text-ink-faint" : ""}`}>{text}</span>;
  return (
    <Link href={href} className={`link ${cls}`} aria-label={`${text} ${label}. Open the list`} data-testid="pending-matrix-link">
      {text}
    </Link>
  );
}

export function PendingMatrix({ data, basePath = "/users/menu/approvals" }: { data: PendingOverview; basePath?: string }) {
  const { matrix, chip, counts } = data;
  const href = (department: string | null, priority: string | null) => (chip === "all" ? null : deskListHref(chip, department, priority));
  const stickyHead = "sticky left-0 z-[2] bg-surface";
  return (
    <section className="space-y-4" aria-labelledby="pending-matrix-title" data-testid="pending-matrix" data-kind={chip}>
      <div className="space-y-2">
        <h2 id="pending-matrix-title" className="font-semibold">
          Waiting at my end
        </h2>
        <p className="text-label text-ink-muted">
          What waits for you as an approver, by the requester&apos;s department and priority. Pending: waiting for your decision. Hold: you put it on hold. Changes requested: you sent it back and the requester has not resubmitted yet.
          {chip === "all" ? " Choose a kind to open its list from a number." : " Each number opens those requests."}
        </p>
        <nav aria-label="Which items" className="flex flex-wrap gap-1.5" data-testid="pending-matrix-chips">
          {DESK_CHIPS.map((item) => (
            <Link
              key={item}
              href={deskChipHref(item, basePath)}
              aria-current={item === chip ? "page" : undefined}
              data-kind={item}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-label ${item === chip ? "border-primary-600 bg-primary-50 font-semibold text-primary-700" : "border-line text-ink-muted hover:bg-surface-muted"}`}
            >
              {DESK_LABEL[item]}
              <span className="tabular-nums" data-testid="chip-count">
                {count(counts[item])}
              </span>
            </Link>
          ))}
        </nav>
      </div>
      {matrix.total === 0 ? (
        <EmptyState title={chip === "all" ? "Nothing is waiting at your end" : `Nothing ${NOUN[chip]}`} body={chip === "all" ? "No request is pending with you, on hold at your step, or sent back by you." : "Choose another kind above to see the rest."} />
      ) : (
        <div className="overflow-x-auto rounded-md border border-line" tabIndex={0} role="region" aria-labelledby="pending-matrix-title">
          <table className="data-table min-w-full" data-testid="pending-matrix-table">
            <caption className="sr-only">
              {DESK_LABEL[chip]}: the requester&apos;s department in rows, priority in columns, with totals
            </caption>
            <thead>
              <tr>
                <th scope="col" className={`${stickyHead} text-left`}>
                  Department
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
                <tr key={row.key} data-department={row.key}>
                  <th scope="row" className={`${stickyHead} whitespace-nowrap text-left font-medium`}>
                    {row.label}
                  </th>
                  {matrix.columns.map((column) => (
                    <td key={column.key} className="text-right" data-priority={column.key}>
                      <Cell value={row.cells[column.key] ?? 0} href={href(row.key, column.key)} label={`${NOUN[chip]}: ${row.label}, ${column.label}`} />
                    </td>
                  ))}
                  <td className="text-right" data-priority="total">
                    <Cell value={row.total} href={href(row.key, null)} label={`${NOUN[chip]}: ${row.label}, every priority`} strong />
                  </td>
                </tr>
              ))}
              <tr className="border-t-2 border-line" data-department="total">
                <th scope="row" className={`${stickyHead} text-left font-semibold`}>
                  Total
                </th>
                {matrix.columns.map((column) => (
                  <td key={column.key} className="text-right" data-priority={column.key}>
                    <Cell value={matrix.columnTotals[column.key] ?? 0} href={href(null, column.key)} label={`${NOUN[chip]}: every department, ${column.label}`} strong />
                  </td>
                ))}
                <td className="text-right" data-priority="total">
                  <Cell value={matrix.total} href={href(null, null)} label={`${NOUN[chip]}: every department and priority`} strong />
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
      {data.truncated && <p className="text-caption text-ink-muted">Only the first 5,000 requests of each kind are counted.</p>}
      <DueChart data={data} />
    </section>
  );
}

const plural = (n: number, word: string) => `${count(n)} ${word}${n === 1 ? "" : "s"}`;

function DueChart({ data }: { data: PendingOverview }) {
  const { chart, chip } = data;
  const kinds = chip === "all" ? [...DESK_KINDS] : [chip];
  const series = kinds.map((kind) => KIND_SERIES[kind]);
  const values = Object.fromEntries(kinds.map((kind) => [kind, chart.values[kind]]));
  const labels = chart.days.map((day) => formatDate(day).replace(/ \d{4}$/, ""));
  const tableLabels = chart.days.map((day, index) => `${labels[index]}${index < chart.overdueDays ? " (overdue)" : index === chart.todayIndex ? " (today)" : ""}`);
  const sum = (record: Record<DeskKind, number>) => kinds.reduce((total, kind) => total + record[kind], 0);
  const notes = [
    sum(chart.olderOverdue) ? `${plural(sum(chart.olderOverdue), "item")} overdue by more than ${DESK_PAST_DAYS} days (not drawn)` : null,
    sum(chart.later) ? `${plural(sum(chart.later), "item")} due after ${labels.at(-1)} (not drawn)` : null,
    sum(chart.noDue) ? `No due date: ${count(sum(chart.noDue))}` : null,
  ].filter(Boolean);
  return (
    <div data-testid="pending-trend">
      <LineChart
        title="By due date"
        help={`How many of your items fall due on each day (India time), from the oldest overdue day (at most ${DESK_PAST_DAYS} days back) to ${DESK_AHEAD_DAYS} days ahead. Pending and Hold: the Due date Waiting for me shows (the request's own Due date, else the step's due time). Changes requested: the day the requester should answer by (working days after it was sent back, as in the overdue report). Days before today are shaded as overdue.`}
        labels={labels}
        tableLabels={tableLabels}
        periodHeader="Due on"
        series={series}
        values={values}
        band={chart.overdueDays > 0 ? { from: 0, to: chart.overdueDays - 1, label: "Overdue" } : undefined}
        rule={{ index: chart.todayIndex, label: "Today" }}
        empty={`Nothing ${NOUN[chip]} falls due between ${labels[0]} and ${labels.at(-1)}.`}
      />
      {notes.length > 0 && (
        <p className="mt-1 text-caption text-ink-muted" data-testid="pending-trend-notes">
          {notes.join(" · ")}
        </p>
      )}
    </div>
  );
}
