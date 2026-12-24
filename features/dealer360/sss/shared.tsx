import Link from "next/link";
import { DateField } from "@/features/ui/DateField";
import { formatDate, formatDateTime } from "@/lib/format/date";
import { EMPTY, fmtCount, fmtQty, fyName } from "@/features/dealer360/performance/model";
import { dealer360Href } from "@/features/dealer360/views";
import type { Column } from "@/server/salesforce/dealer360-sss-loader";
import type { CellValue, RecordRow, SssFilters } from "@/server/salesforce/dealer360-sss";
import type { Dealer360View } from "@/server/salesforce/dealer360";

// v1.126.0 (D-760..D-763): the list tabs' shared pieces: a cell's text, the
// filter bar (a plain GET form: works without JavaScript, every filter in the
// address so a view can be shared and Back works), a distribution bar list,
// and the record field list of a detail.

export function cellText(value: CellValue | undefined, kind: Column["kind"]): string {
  if (value === null || value === undefined || value === "") return EMPTY;
  if (kind === "number" || kind === "currency" || kind === "percent") return typeof value === "number" ? fmtQty(value) : String(value);
  if (kind === "date") return formatDate(String(value)) || String(value);
  if (kind === "datetime") return formatDateTime(String(value)) || String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

// The filter state as URL parameters (to build links that keep it).
export function filterParams(filters: SssFilters): Record<string, string | null> {
  const period = filters.period;
  return {
    fy: period.kind === "fy" ? String(period.fy) : period.kind === "all" ? "all" : null,
    from: period.kind === "range" ? period.from : null,
    to: period.kind === "range" ? period.to : null,
    status: filters.status,
    sstatus: filters.siteStatus,
    exec: filters.executive,
    mde: filters.mde,
    site: filters.site,
    q: filters.q || null,
  };
}
export function tabHref(id: string, view: Dealer360View, sub: string, filters: SssFilters | null, extra: Record<string, string | number | null | undefined> = {}): string {
  const { fy, ...rest } = filters ? filterParams(filters) : { fy: null };
  return dealer360Href(id, view, { sub, fy }, { ...rest, ...extra });
}
export function periodText(filters: SssFilters): string {
  const p = filters.period;
  if (p.kind === "all") return "All dates";
  if (p.kind === "fy") return `${fyName(p.fy)} (April–March)`;
  return `${p.from ? formatDate(p.from) : "the start"} to ${p.to ? formatDate(p.to) : "today"}`;
}

export interface FilterOption {
  value: string;
  label: string;
}
export function FilterBar({
  id,
  view,
  sub,
  filters,
  years,
  statuses,
  siteStatuses,
  executives,
  mdes,
  search,
  testid,
  keep = {},
}: {
  id: string;
  view: Dealer360View;
  sub: string;
  filters: SssFilters;
  years: number[];
  statuses?: FilterOption[];
  siteStatuses?: FilterOption[];
  executives?: FilterOption[];
  mdes?: FilterOption[];
  search?: string; // the search box's label
  testid: string;
  keep?: Record<string, string | null>;
}) {
  const p = filters.period;
  const fyValue = p.kind === "fy" ? String(p.fy) : p.kind === "all" ? "all" : "";
  const select = (name: string, label: string, value: string | null, options: FilterOption[], any: string) => (
    <label className="flex flex-col gap-1 text-caption text-ink-muted">
      {label}
      <select name={name} defaultValue={value ?? ""} className="field-input field-compact w-auto max-w-[14rem]" data-testid={`${testid}-${name}`}>
        <option value="">{any}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <form method="get" className="d360-noprint card mb-4 flex flex-wrap items-end gap-x-4 gap-y-3 px-4 py-3" role="search" aria-label="Filters" data-testid={testid}>
      <input type="hidden" name="view" value={view} />
      {sub !== "self" && <input type="hidden" name="sub" value={sub} />}
      {Object.entries(keep).map(([name, value]) => (value ? <input key={name} type="hidden" name={name} value={value} /> : null))}
      <label className="flex flex-col gap-1 text-caption text-ink-muted">
        Financial year
        <select name="fy" defaultValue={fyValue} className="field-input field-compact w-auto" data-testid={`${testid}-fy`}>
          <option value="all">All dates</option>
          {p.kind === "range" && <option value="">Date range below</option>}
          {years.map((year) => (
            <option key={year} value={String(year)}>
              {fyName(year)}
            </option>
          ))}
        </select>
      </label>
      <span className="flex flex-col gap-1 text-caption text-ink-muted">
        <label htmlFor={`${testid}-from`}>From</label>
        <DateField id={`${testid}-from`} name="from" label="From" defaultValue={p.kind === "range" ? (p.from ?? "") : ""} compact testId={`${testid}-from`} />
      </span>
      <span className="flex flex-col gap-1 text-caption text-ink-muted">
        <label htmlFor={`${testid}-to`}>To</label>
        <DateField id={`${testid}-to`} name="to" label="To" defaultValue={p.kind === "range" ? (p.to ?? "") : ""} compact testId={`${testid}-to`} />
      </span>
      {statuses && select("status", "Status", filters.status, statuses, "Any status")}
      {siteStatuses && select("sstatus", "Site status", filters.siteStatus, siteStatuses, "Any site status")}
      {executives && select("exec", "Sales executive", filters.executive, executives, "Any executive")}
      {mdes && select("mde", "MDE/BD", filters.mde, mdes, "Any MDE/BD")}
      {search && (
        <label className="flex flex-col gap-1 text-caption text-ink-muted">
          {search}
          <input type="search" name="q" defaultValue={filters.q} maxLength={60} className="field-input field-compact w-48" data-testid={`${testid}-q`} />
        </label>
      )}
      <span className="flex gap-2">
        <button type="submit" className="btn-primary min-h-11" data-testid={`${testid}-apply`}>
          Apply
        </button>
        <Link href={dealer360Href(id, view, { sub }, { fy: view === "executives" ? null : "all" })} className="btn-secondary inline-flex min-h-11 items-center" data-testid={`${testid}-clear`}>
          Clear
        </Link>
      </span>
      <p className="w-full text-caption text-ink-muted">A date range, when given, is used instead of the financial year.</p>
    </form>
  );
}

// A horizontal bar list (one series: no legend needed; the count is printed on every bar).
export function BarList({ items, label, testid, href }: { items: { value: string | null; count: number; required?: number }[]; label: string; testid: string; href?: (value: string | null) => string | null }) {
  const max = Math.max(0, ...items.map((item) => item.count));
  if (!items.length) return <p className="text-label text-ink-muted">Nothing for these filters.</p>;
  return (
    <ul className="space-y-2" aria-label={label} data-testid={testid}>
      {items.map((item) => {
        const text = item.value ?? "Not set";
        const link = href?.(item.value) ?? null;
        return (
          <li key={text} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 text-label" data-testid={`${testid}-item`}>
            <span className="truncate text-ink-muted" title={text}>
              {link ? (
                <Link href={link} className="link" scroll={false}>
                  {text}
                </Link>
              ) : (
                text
              )}
            </span>
            <span className="h-3 min-w-0" aria-hidden="true">
              <span className="block h-3 rounded-r-[4px]" style={{ width: `${max ? Math.max(2, (item.count / max) * 100) : 0}%`, background: "var(--color-chart-1)" }} />
            </span>
            <span className="whitespace-nowrap font-medium tabular-nums">
              {fmtCount(item.count)}
              {item.required !== undefined && <span className="ml-2 font-normal text-ink-muted">{fmtQty(item.required)} MT</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function RecordFields({ row, columns, testid }: { row: RecordRow; columns: Column[]; testid: string }) {
  return (
    <dl className="grid gap-x-8 md:grid-cols-2" data-testid={testid}>
      {columns.map((column) => {
        const text = cellText(row.values[column.name], column.kind);
        return (
          <div key={column.name} className="flex min-w-0 items-baseline justify-between gap-3 border-b border-line py-2">
            <dt className="text-label text-ink-muted">{column.label}</dt>
            <dd className={`min-w-0 max-w-[60%] text-right text-label font-medium [overflow-wrap:anywhere] ${text === EMPTY ? "font-normal text-ink-faint" : ""}`}>{text}</dd>
          </div>
        );
      })}
    </dl>
  );
}

export function StatTile({ label, value, note, testid }: { label: string; value: string; note?: React.ReactNode; testid: string }) {
  return (
    <div className="card min-w-0 px-3 py-3 sm:px-4" data-testid={testid}>
      <p className="text-caption font-medium text-ink-muted">{label}</p>
      <p className="text-stat font-semibold tabular-nums">{value}</p>
      {note && <div className="text-caption text-ink-muted">{note}</div>}
    </div>
  );
}
