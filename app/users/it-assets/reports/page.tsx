import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Download } from "lucide-react";
import { PageHeader } from "@/features/shell/PageHeader";
import { Breadcrumbs, EmptyState, Pagination } from "@/features/ui/Display";
import { cellLabel } from "@/features/ui/ListPage";
import { PersonSelect } from "@/features/ui/PersonSelect";
import { DateRangeField } from "@/features/ui/DateRangeField";
import { assetPage } from "@/server/assets/context";
import { listAudits } from "@/server/assets/audits";
import { ASSET_REPORT_MAX_ROWS, fyChoices, parseReportFilter, reportsFor, runAssetReport } from "@/server/assets/reports";
import { canExport } from "@/server/settings/features";
import { listCategories, listDepartmentsBasic, listSimple } from "@/lib/db/repositories/assets.repository";
import { listActiveUserOptions } from "@/lib/db/repositories/admin-users.repository";
import { personLabel } from "@/lib/people/label";
import { formatDate, formatDateTime } from "@/lib/format/date";

export const metadata: Metadata = { title: "Asset reports" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §15, module 26): the IT Assets reports. Each report runs on
// the server within the viewer's scope; money columns appear only for
// financial viewers and network columns only for infrastructure viewers (they
// are removed before the page is drawn or a file is made). Exports (CSV,
// Excel, PDF) go through /api/it-assets/reports/<key>, rate-limited and
// recorded in the audit log.
const PAGE_SIZE = 50;
const PASS = ["from", "to", "category", "department", "location", "status", "person", "holder", "days", "audit", "fy", "q", "disposed"] as const;

function cell(value: unknown, kind: string): string {
  if (value === null || value === undefined || value === "") return "—";
  if (kind === "date") return formatDate(String(value));
  if (kind === "datetime") return formatDateTime(String(value));
  if (kind === "number" && typeof value === "number") return value.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  return String(value);
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { actor } = await assetPage("reports");
  const query = await searchParams;
  const reports = reportsFor(actor);
  if (!reports.length) notFound();
  const info = reports.find((report) => report.key === query.report) ?? reports[0]!;
  const filter = parseReportFilter(query);
  const has = (key: string) => info.filters.includes(key as never);
  const [ran, exportable, categories, departments, locations, people, audits, years] = await Promise.all([
    runAssetReport(info.key, filter, actor),
    canExport(actor),
    has("category") ? listCategories() : Promise.resolve([]),
    has("department") ? listDepartmentsBasic() : Promise.resolve([]),
    has("location") ? listSimple("asset_locations") : Promise.resolve([]),
    has("person") ? listActiveUserOptions() : Promise.resolve([]),
    has("audit") ? listAudits(actor, {}) : Promise.resolve([]),
    has("fy") ? fyChoices() : Promise.resolve([]),
  ]);
  if (!ran) notFound();
  const { result } = ran;
  const pages = Math.max(1, Math.ceil(result.rows.length / PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Number(query.page) || 1));
  const rows = result.rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const passed = new URLSearchParams();
  for (const key of PASS) {
    const value = query[key];
    if (value) passed.set(key, value);
  }
  const listHref = (nextPage: number) => {
    const params = new URLSearchParams(passed);
    params.set("report", info.key);
    if (nextPage > 1) params.set("page", String(nextPage));
    return `/users/it-assets/reports?${params.toString()}`;
  };
  const exportHref = (format: string) => {
    const params = new URLSearchParams(passed);
    params.set("format", format);
    return `/api/it-assets/reports/${info.key}?${params.toString()}`;
  };
  const extras = [query.q ? ["q", query.q] : null, query.disposed === "1" ? ["disposed", "1"] : null].filter((item): item is [string, string] => Boolean(item));

  return (
    <>
      <Breadcrumbs items={[{ href: "/users/it-assets", label: "IT Assets" }, { label: "Reports" }]} />
      <PageHeader title="Asset reports" description="Choose a report, set the filters and show it. Each report includes only what you may see; exports carry the same rows and columns." />
      <div className="grid gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <nav aria-label="Reports" className="card h-fit p-2">
          <ul className="space-y-0.5" data-testid="report-list">
            {reports.map((report) => (
              <li key={report.key}>
                <Link href={`/users/it-assets/reports?report=${report.key}`} aria-current={report.key === info.key ? "page" : undefined} className={`block rounded-md px-3 py-2 text-label ${report.key === info.key ? "bg-primary-50 font-semibold text-primary-700" : "text-ink hover:bg-surface-muted"}`}>
                  {report.name}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="min-w-0 space-y-4">
          <div>
            <h2 className="text-section">{info.name}</h2>
            <p className="mt-1 text-label text-ink-muted">{info.description}</p>
          </div>
          {info.filters.length > 0 && (
            <form className="card flex flex-wrap items-end gap-3 p-4" aria-label="Filters" data-testid="report-filters">
              <input type="hidden" name="report" value={info.key} />
              {extras.map(([key, value]) => (
                <input key={key} type="hidden" name={key} value={value} />
              ))}
              {has("range") && <DateRangeField id="report-range" label={info.rangeLabel ?? "Dates"} from={filter.from} to={filter.to} />}
              {has("category") && (
                <div>
                  <label htmlFor="category" className="field-label">
                    Category
                  </label>
                  <select id="category" name="category" defaultValue={filter.categoryId ?? ""} className="field-input field-compact">
                    <option value="">All</option>
                    {categories.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {has("department") && (
                <div>
                  <label htmlFor="department" className="field-label">
                    Department
                  </label>
                  <select id="department" name="department" defaultValue={filter.departmentId ?? ""} className="field-input field-compact">
                    <option value="">All</option>
                    {departments.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {has("location") && (
                <div>
                  <label htmlFor="location" className="field-label">
                    Location
                  </label>
                  <select id="location" name="location" defaultValue={filter.locationId ?? ""} className="field-input field-compact">
                    <option value="">All</option>
                    {locations.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {has("status") && info.statuses.length > 0 && (
                <div>
                  <label htmlFor="status" className="field-label">
                    Status
                  </label>
                  <select id="status" name="status" defaultValue={filter.status ?? ""} className="field-input field-compact">
                    <option value="">All</option>
                    {info.statuses.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {has("person") && (
                <div className="min-w-[14rem]">
                  <span className="field-label">Person</span>
                  <PersonSelect name="person" options={people.map((person) => ({ id: person.id, label: personLabel(person), detail: person.departmentName ?? undefined }))} defaultValue={filter.personId} emptyLabel="Anyone" ariaLabel="Person" compact />
                </div>
              )}
              {has("days") && (
                <div>
                  <label htmlFor="days" className="field-label">
                    Idle for at least (days)
                  </label>
                  <input id="days" type="number" name="days" min={1} max={3650} defaultValue={filter.days} className="field-input field-compact w-28" />
                </div>
              )}
              {has("audit") && (
                <div>
                  <label htmlFor="audit" className="field-label">
                    Audit
                  </label>
                  <select id="audit" name="audit" defaultValue={filter.auditId ?? ""} className="field-input field-compact">
                    <option value="">All audits</option>
                    {audits.map((audit) => (
                      <option key={audit.id} value={audit.id}>
                        {audit.auditNo} · {audit.title}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {has("fy") && (
                <div>
                  <label htmlFor="fy" className="field-label">
                    Financial year
                  </label>
                  <select id="fy" name="fy" defaultValue={filter.fy ?? ""} className="field-input field-compact">
                    <option value="">This year</option>
                    {years.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <button type="submit" className="btn-primary btn-compact" data-testid="report-apply">
                Show
              </button>
              <Link href={`/users/it-assets/reports?report=${info.key}`} className="btn-secondary btn-compact">
                Clear
              </Link>
            </form>
          )}
          {query.q && (
            <p className="text-label text-ink-muted">
              Matching &quot;{query.q}&quot; (from the register).{" "}
              <Link href={`/users/it-assets/reports?report=${info.key}`} className="link">
                Show all
              </Link>
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-label text-ink-muted" data-testid="report-count">
              {result.rows.length.toLocaleString("en-IN")} row{result.rows.length === 1 ? "" : "s"}
              {result.truncated ? ` (the first ${ASSET_REPORT_MAX_ROWS.toLocaleString("en-IN")}; narrow the filters)` : ""}
            </p>
            {exportable && result.rows.length > 0 && (
              <div className="flex flex-wrap gap-2">
                <a href={exportHref("csv")} className="btn-secondary btn-compact" data-testid="report-csv">
                  <Download aria-hidden="true" className="h-4 w-4" /> CSV
                </a>
                <a href={exportHref("xlsx")} className="btn-secondary btn-compact" data-testid="report-xlsx">
                  <Download aria-hidden="true" className="h-4 w-4" /> Excel
                </a>
                <a href={exportHref("pdf")} className="btn-secondary btn-compact" data-testid="report-pdf">
                  <Download aria-hidden="true" className="h-4 w-4" /> PDF
                </a>
              </div>
            )}
          </div>
          {result.rows.length === 0 ? (
            <EmptyState title="Nothing to show" body="No rows match these filters." />
          ) : (
            <>
              <div className="card table-cards overflow-x-auto">
                <table className="data-table" data-testid="report-table">
                  <caption className="sr-only">{info.name}</caption>
                  <thead>
                    <tr>
                      {result.columns.map((column) => (
                        <th key={column.key} scope="col" className={column.kind === "number" ? "text-right" : undefined}>
                          {column.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, index) => (
                      <tr key={index}>
                        {row.map((value, cellIndex) => {
                          const column = result.columns[cellIndex]!;
                          return (
                            <td key={column.key} {...cellLabel(column.label)} {...(cellIndex === 0 ? { "data-card-title": true } : {})} className={cellClass(column)}>
                              {cell(value, column.kind)}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination page={page} pages={pages} hrefFor={listHref} />
            </>
          )}
        </div>
      </div>
    </>
  );
}

// Wide reports scroll sideways; a cell keeps a readable width instead of one word per line.
// Numbers and IDs (Asset ID, serial, numbers) stay on one line.
function cellClass(column: { key: string; label: string; kind: string }): string {
  if (column.kind === "number") return "whitespace-nowrap text-right tabular-nums";
  if (/\b(ID|number|no\.?)$/i.test(column.label) || /tag|serial|_no$/i.test(column.key)) return "whitespace-nowrap";
  return "min-w-[9rem]";
}
