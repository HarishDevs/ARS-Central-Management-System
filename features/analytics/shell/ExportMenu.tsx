import { Download } from "lucide-react";

// v1.99.0 (D-515) → v1.101.0 (D-533, D-541): the Export menu of an Analytics
// module. Every item downloads through the shared export route
// (/api/analytics/<module>/export) with the page's own address, so the file has
// exactly the filters, scope and period on screen; the server re-checks the
// scope, the Can export permission and the rate limit, and audits the download.
export interface ExportItem {
  kind: string;
  label: string;
}

export function exportHref(module: string, carry: Record<string, string | undefined>, kind: string, format: "csv" | "xlsx"): string {
  const params = new URLSearchParams(Object.entries({ ...carry, kind, format }).filter((entry): entry is [string, string] => Boolean(entry[1])));
  return `/api/analytics/${module}/export?${params.toString()}`;
}

// v1.109.0 (TD-108): `reportHref` (IT and Super Admin only) adds, under a list
// that has a Report Centre register report, "… in the Report Centre": the same
// list made in the background, up to 50,000 rows.
export function ExportMenu({ items, href, testid = "analytics-export-menu", reportHref }: { items: ExportItem[]; href: (kind: string, format: "csv" | "xlsx") => string; testid?: string; reportHref?: (kind: string) => string | null }) {
  if (!items.length) return null;
  return (
    <details className="relative" data-testid={testid}>
      <summary className="btn-secondary btn-compact cursor-pointer list-none">
        <Download aria-hidden="true" className="h-4 w-4" /> Export
      </summary>
      <ul className="absolute right-0 z-popover mt-1 w-72 rounded-md border border-line bg-surface p-1 shadow-lg">
        {items.flatMap((item) =>
          (["csv", "xlsx"] as const).map((format) => (
            <li key={item.kind + format}>
              <a href={href(item.kind, format)} className="block rounded px-2 py-1.5 text-label hover:bg-surface-muted" data-testid={`export-${item.kind}-${format}`}>
                {item.label} ({format === "csv" ? "CSV" : "Excel"})
              </a>
            </li>
          )).concat(
            reportHref?.(item.kind)
              ? [
                  <li key={`${item.kind}report`}>
                    <a href={reportHref(item.kind)!} className="block rounded px-2 py-1.5 text-label hover:bg-surface-muted" data-testid={`export-${item.kind}-report`}>
                      {item.label} in the Report Centre (up to 50,000 rows)
                    </a>
                  </li>,
                ]
              : [],
          ),
        )}
      </ul>
    </details>
  );
}

// A table's own CSV / Excel links (beside its title).
export function ExportLinks({ links }: { links: ((format: "csv" | "xlsx") => string) | null }) {
  if (!links) return null;
  return (
    <span className="inline-flex items-center gap-2 text-label">
      <Download aria-hidden="true" className="h-4 w-4 text-ink-muted" />
      <a href={links("csv")} className="link">
        CSV
      </a>
      <a href={links("xlsx")} className="link">
        Excel
      </a>
    </span>
  );
}
