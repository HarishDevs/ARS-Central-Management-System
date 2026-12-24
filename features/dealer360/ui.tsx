import Link from "next/link";
import { EMPTY } from "@/features/dealer360/performance/model";

// v1.123.0 (D-733), v1.126.0: the Dealer 360 tabs' shared pieces: a card, a
// review table (first column sticky on a phone, figures right-aligned, the
// highlighted row marked in words as well), a notice for a source Salesforce
// hides or couldn't answer, and the list tabs' pager. Server-safe (no hooks).

export function D360Card({ title, subtitle, children, testid, aside, className = "" }: { title: string; subtitle?: React.ReactNode; children: React.ReactNode; testid: string; aside?: React.ReactNode; className?: string }) {
  return (
    <section aria-labelledby={`${testid}-title`} className={`d360-card card mb-4 min-w-0 px-4 py-4 sm:px-5 ${className}`} data-testid={testid}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <h2 id={`${testid}-title`} className="text-subhead font-semibold">
            {title}
          </h2>
          {subtitle && <p className="text-caption text-ink-muted">{subtitle}</p>}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

export type Col<R> = { key: string; label: string; cell: (row: R) => string; node?: (row: R) => React.ReactNode; align?: "left" | "right" };
export function ReviewTable<R extends { key: string; label: React.ReactNode; mark?: string | null; highlight?: boolean; muted?: boolean }>({ caption, columns, rows, testid }: { caption: string; columns: Col<R>[]; rows: R[]; testid: string }) {
  return (
    <div role="region" aria-label={caption} tabIndex={0} className="overflow-x-auto rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-600">
      <table className="data-table d360-table" data-testid={testid}>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col" className="sticky left-0 z-[1] bg-surface">
              {columns[0]?.label}
            </th>
            {columns.slice(1).map((column) => (
              <th key={column.key} scope="col" className={`whitespace-nowrap ${column.align === "left" ? "text-left" : "text-right"}`}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className={row.highlight ? "bg-primary-50" : undefined} data-current={row.highlight ? "true" : undefined} data-testid={`${testid}-row`}>
              <th scope="row" className={`sticky left-0 z-[1] whitespace-nowrap font-medium ${row.highlight ? "bg-primary-50" : "bg-surface"}`}>
                {row.label}
                {row.mark && <span className="ml-1.5 text-caption font-normal text-ink-muted">({row.mark})</span>}
              </th>
              {columns.slice(1).map((column) => {
                const text = column.cell(row);
                return (
                  <td key={column.key} className={`whitespace-nowrap tabular-nums ${column.align === "left" ? "text-left" : "text-right"} ${text === EMPTY || row.muted ? "text-ink-faint" : ""}`}>
                    {column.node && !row.muted ? column.node(row) : text}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// A part Salesforce hides ("not readable") or couldn't answer just now.
export function PartNotice({ status, what, testid }: { status: "OK" | "NOT_READABLE" | "UNAVAILABLE" | "NOT_FOUND"; what: string; testid: string }) {
  if (status === "OK") return null;
  const text =
    status === "NOT_READABLE"
      ? `${what}: Salesforce doesn't let ARS read these. IT can give the Salesforce integration user read access.`
      : status === "NOT_FOUND"
        ? `${what}: not found for this dealer, or not one you can see.`
        : `${what}: couldn't be read from Salesforce just now. Try Refresh in a few minutes.`;
  return (
    <p role="status" className="mb-4 rounded-md border border-warning-600/30 bg-warning-50 px-4 py-3 text-label" data-testid={testid} data-status={status}>
      {text}
    </p>
  );
}

// "Not in Salesforce": a figure the owner asked for that Salesforce has no field for (the Q-number says what is open).
export function NotInSalesforce({ q }: { q: string }) {
  return (
    <span className="text-caption font-normal text-ink-muted" title={`Not in Salesforce (${q})`} data-testid="d360-not-in-salesforce">
      not in Salesforce
    </span>
  );
}

export function Pager({ page, pages, total, href, testid, noun }: { page: number; pages: number; total: number; href: (page: number) => string; testid: string; noun: string }) {
  if (total === 0) return null;
  return (
    <nav aria-label={`${noun} pages`} className="mt-3 flex flex-wrap items-center justify-between gap-2 text-label" data-testid={testid}>
      <span className="text-ink-muted" data-testid={`${testid}-summary`}>
        Page {page} of {pages} · {new Intl.NumberFormat("en-IN").format(total)} {noun}
      </span>
      <span className="flex gap-2">
        {page > 1 ? (
          <Link href={href(page - 1)} scroll={false} className="btn-secondary inline-flex min-h-11 items-center" rel="prev" data-testid={`${testid}-prev`}>
            Previous
          </Link>
        ) : null}
        {page < pages ? (
          <Link href={href(page + 1)} scroll={false} className="btn-secondary inline-flex min-h-11 items-center" rel="next" data-testid={`${testid}-next`}>
            Next
          </Link>
        ) : null}
      </span>
    </nav>
  );
}
