import Link from "next/link";
import { formatDate } from "@/lib/format/date";
import { moduleHref } from "@/server/analytics/core/query";
import type { Period } from "@/server/analytics/periods";
import type { AdminContext } from "@/server/analytics/modules/admin/data";

// v1.107.0 (D-610..D-614): the small pieces every Admin Intelligence tab shares:
// the links (this tab with changes; Approval Analytics' registers with the same
// period, type and department, Whole organisation), the outcome bars of the old
// dashboards (moved here from features/admin/dashboards/DashboardFrame.tsx,
// unchanged), a search box, and number formats.
type Query = Record<string, string | undefined>;
export const APPROVALS_ADMIN = "/admin/insights/analytics/approvals";

export const count = (value: number) => value.toLocaleString("en-IN");
export const pct = (value: number | null) => (value === null ? "—" : `${value.toLocaleString("en-IN", { maximumFractionDigits: 1 })}%`);
export function hoursText(value: number | null): string {
  if (value === null || Number.isNaN(value)) return "—";
  if (value * 60 < 1) return "under 1 min";
  if (value < 1) return `${Math.round(value * 60)} min`;
  if (value < 48) return `${value.toFixed(1)} h`;
  return `${(value / 24).toFixed(1)} days`;
}
export const periodText = (period: Period) => (period.key === "custom" ? period.label : `${period.label}: ${formatDate(period.from)} – ${formatDate(period.to)}`);

// A period as address parameters (always explicit, so a drill never falls back to another module's default).
export function periodParams(period: Period, compare?: string): Query {
  return { period: period.key, from: period.key === "custom" ? period.from : undefined, to: period.key === "custom" ? period.to : undefined, compare };
}

export interface AdminLinks {
  carry: Query; // this tab's address (filters, list state)
  self: (changes: Query) => string;
  // Approval Analytics (Admin mirror), Whole organisation, with this page's type and department filters.
  approvals: (changes: Query, period?: Period | null) => string;
}

export function adminLinks(context: AdminContext, listPart: Query): AdminLinks {
  const carry: Query = { ...context.global, ...listPart };
  return {
    carry,
    self: (changes) => moduleHref(context.spec.path, carry, changes),
    approvals: (changes, period = context.period) =>
      moduleHref(APPROVALS_ADMIN, { scope: "ORGANISATION", ...(period ? periodParams(period, context.global.compare) : {}), type: context.global.type, department: context.global.dept }, changes),
  };
}

// A count that opens its records (only when it has any).
export const linked = (value: number, href: string | null, testid?: string, className = "") =>
  value > 0 && href ? (
    <Link href={href} className={`link tabular-nums ${className}`} data-testid={testid}>
      {count(value)}
    </Link>
  ) : (
    <span className={`tabular-nums ${className}`}>{count(value)}</span>
  );

export function SearchBox({ links, value, label, placeholder, id }: { links: AdminLinks; value: string; label: string; placeholder: string; id: string }) {
  const href = links.self({ q: undefined, page: undefined });
  const [action, search] = href.split("?") as [string, string | undefined];
  const keep = Object.fromEntries(new URLSearchParams(search ?? "").entries());
  return (
    <form method="get" action={action} role="search" aria-label={label} className="mb-3 flex w-full max-w-sm items-center gap-2">
      {Object.entries(keep).map(([name, item]) => (item ? <input key={name} type="hidden" name={name} value={item} /> : null))}
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <input id={id} name="q" type="search" defaultValue={value} maxLength={100} placeholder={placeholder} className="field-input field-compact" data-testid="admin-search" />
      <button type="submit" className="btn-secondary btn-compact whitespace-nowrap">
        Search
      </button>
    </form>
  );
}

// ---- The old dashboards' bars (F-74), unchanged ------------------------------------------------
const SEGMENTS = [
  { key: "approved", label: "Approved", className: "bg-success-600" },
  { key: "rejected", label: "Rejected", className: "bg-danger-600" },
  { key: "open", label: "Open", className: "bg-warning-600" },
  { key: "withdrawn", label: "Withdrawn", className: "bg-ink-faint" },
] as const;

export function OutcomeLegend() {
  return (
    <p className="mb-2 flex flex-wrap gap-4 text-caption text-ink-muted" aria-hidden="true">
      {SEGMENTS.map((segment) => (
        <span key={segment.key} className="inline-flex items-center gap-1.5">
          <span className={`h-2.5 w-2.5 rounded-sm ${segment.className}`} />
          {segment.label}
        </span>
      ))}
    </p>
  );
}

// How requests ended, as one thin stacked bar; the numbers are in the columns too.
export function OutcomeBar({ approved, rejected, open, withdrawn }: { approved: number; rejected: number; open: number; withdrawn: number }) {
  const total = approved + rejected + open + withdrawn;
  const values = { approved, rejected, open, withdrawn };
  if (total === 0) return <span className="text-caption text-ink-faint">Not used</span>;
  return (
    <div role="img" aria-label={`${approved} approved, ${rejected} rejected, ${open} open, ${withdrawn} withdrawn`} title={`${approved} approved · ${rejected} rejected · ${open} open · ${withdrawn} withdrawn`} className="flex h-2.5 w-32 gap-px overflow-hidden rounded-full bg-surface-muted">
      {SEGMENTS.map((segment) => (values[segment.key] > 0 ? <span key={segment.key} className={segment.className} style={{ width: `${(values[segment.key] / total) * 100}%` }} /> : null))}
    </div>
  );
}
