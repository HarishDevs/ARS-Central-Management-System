import Link from "next/link";
import { redirect, notFound } from "next/navigation";
import { Download, FileBarChart } from "lucide-react";
import type { AuthenticatedUser } from "@/types/auth";
import { BackgroundExportForm, SaveViewForm, ScheduleForm, UpdateReportViewForm } from "@/features/analytics/ReportForms";
import { ColumnPicker } from "@/features/analytics/reports/ColumnPicker";
import { DateRangeField } from "@/features/ui/DateRangeField";
import { SortHead } from "@/features/admin/SortHead";
import { listActiveUserOptions } from "@/lib/db/repositories/admin-users.repository";
import { listViews, ownView } from "@/lib/db/repositories/analytics-views.repository";
import { dashboardChoices } from "@/lib/db/repositories/dashboards.repository";
import { personLabel } from "@/lib/people/label";
import { formatPeriod } from "@/lib/format/date";
import { PERIOD_LABEL, type PeriodKey } from "@/server/analytics/periods";
import { MODULE_QUERY_SPECS } from "@/server/analytics/modules/specs";
import { reportGroup, type Cell, type Column, type ReportDefinition } from "@/server/reports/catalogue";
import { cleanQuery, runReport } from "@/server/reports/run";
import { isNumeric, readShape, shapeParams } from "@/server/reports/shape";
import { filterFields, shownParams, type FilterField } from "@/server/reports/filters";
import { parseColumnSort } from "@/server/lists/sorting";
import { formatIndiaTime } from "@/server/notifications/security-messages";
import { centreHref, REPORT_CENTRE } from "@/features/analytics/reports/links";

// v1.108.0 (D-620..D-624; owner's brief §9 P1–P3): Generate = 1 pick a report,
// 2 filters, 3 columns, 4 preview (with downloads, background export, save and
// schedule). Every step is a GET address, so Back / Forward and links work; the
// report runs through runReport (scope re-resolved for the person, the module's
// own gate, the column choice applied to the report's own rows).
const PREVIEW = 200;

function show(cell: Cell, column: Column): string {
  if (cell === null || cell === "") return "—";
  if (column.kind === "datetime" && typeof cell === "string") return formatIndiaTime(new Date(cell));
  if (typeof cell === "number") return column.kind === "percent" ? `${cell.toLocaleString("en-IN", { maximumFractionDigits: 1 })}%` : cell.toLocaleString("en-IN", { maximumFractionDigits: 1 });
  return String(cell);
}

function Step({ n, title, children, testid }: { n: number; title: string; children: React.ReactNode; testid: string }) {
  return (
    <section aria-labelledby={`step-${n}`} className="card mb-5 min-w-0 px-4 py-4 sm:px-5" data-testid={testid}>
      <h2 id={`step-${n}`} className="mb-3 font-semibold">
        <span className="mr-2 inline-flex h-6 w-6 items-center justify-center rounded-full bg-primary-solid text-caption text-on-solid">{n}</span>
        {title}
      </h2>
      {children}
    </section>
  );
}

export function Catalogue({ reports }: { reports: ReportDefinition[] }) {
  const groups = new Map<string, ReportDefinition[]>();
  for (const report of reports) groups.set(reportGroup(report), [...(groups.get(reportGroup(report)) ?? []), report]);
  return (
    <Step n={1} title="Pick a report" testid="report-catalogue">
      {[...groups.entries()].map(([group, items]) => (
        <div key={group} className="mb-4">
          <h3 className="mb-2 text-label font-semibold text-ink-muted">{group}</h3>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {items.map((report) => (
              <li key={report.key}>
                <Link href={centreHref({ tab: "generate", report: report.key })} className="card block h-full px-4 py-3 hover:border-primary-600" data-testid={`pick-${report.key}`}>
                  <span className="flex items-center gap-2 font-semibold">
                    <FileBarChart aria-hidden="true" className="h-4 w-4 shrink-0 text-primary-600" />
                    {report.name}
                  </span>
                  <span className="mt-1 block text-label text-ink-muted">{report.description}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </Step>
  );
}

function FilterInput({ field, departments, people }: { field: FilterField; departments: { id: number; name: string }[]; people: { id: number; label: string }[] }) {
  const id = `rf-${field.param}`;
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="field-label">
        {field.label}
      </label>
      {field.kind === "text" ? (
        <input id={id} name={field.param} defaultValue={field.value} maxLength={field.max} className="field-input field-compact w-full" />
      ) : (
        <select id={id} name={field.param} defaultValue={field.value} className="field-input field-compact w-full">
          <option value="">Any</option>
          {field.kind === "select" && field.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          {field.kind === "department" && departments.map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}
          {field.kind === "person" && people.map((person) => <option key={person.id} value={person.id}>{person.label}</option>)}
        </select>
      )}
    </div>
  );
}

export async function GenerateTab({ user, reports, raw, exporting, scheduling }: { user: AuthenticatedUser; reports: ReportDefinition[]; raw: Record<string, string | undefined>; exporting: boolean; scheduling: boolean }) {
  const report = reports.find((item) => item.key === raw.report);
  if (!report) return <Catalogue reports={reports} />;
  const key = report.key;
  const viewer = { id: user.id, roles: user.roles };
  const query = cleanQuery(raw);
  // B07: opened with nothing but the report, your default saved report for it applies.
  const views = await listViews(user.id, key);
  const plain = Object.keys(raw).every((name) => name === "report" || name === "tab");
  const defaultView = plain ? views.find((view) => view.isDefault && Object.keys(view.query).length > 0) : undefined;
  if (defaultView) redirect(centreHref({ tab: "generate", report: key, ...defaultView.query }));
  const ran = await runReport(key, query, viewer);
  if (!ran) notFound();
  const { scope, scopes, filter, result, sourceColumns } = ran;
  const editing = raw.edit && /^\d{1,10}$/.test(raw.edit) ? await ownView(user.id, Number(raw.edit)) : null;
  const edit = editing && editing.target === key ? editing : null;
  const effective: Record<string, string> = { ...(query as Record<string, string>), scope: scope.kind, period: filter.period.key };
  if (filter.period.key === "custom") Object.assign(effective, { from: filter.period.from, to: filter.period.to });
  const shape = readShape(query, sourceColumns);
  const sort = parseColumnSort(raw, result.columns.map((column) => column.key));
  const defaultScope = (scopes.find((item) => item.kind === "ORGANISATION") ?? scopes[scopes.length - 1])!.kind;
  const spec = report.module ? MODULE_QUERY_SPECS[report.module] : null;
  const fields = spec ? filterFields(spec, query) : [];
  const shown = shownParams(fields);
  const needsChoices = !spec || fields.some((field) => field.kind === "department");
  const choices = needsChoices ? await dashboardChoices() : { types: [], departments: [] };
  const people = fields.some((field) => field.kind === "person") ? (await listActiveUserOptions()).map((person) => ({ id: person.id, label: personLabel(person) })) : [];
  const schedulePeople = scheduling ? (await listActiveUserOptions()).filter((person) => person.id !== user.id).map((person) => ({ id: person.id, label: personLabel(person), detail: person.departmentName ?? undefined })) : [];
  // What step 2 carries without showing (the column choice, the sort, module ids with no list).
  const carried = Object.fromEntries(
    Object.entries(effective).filter(([name]) => !["scope", "period", "from", "to"].includes(name) && !(!spec && ["type", "department"].includes(name)) && !shown.has(name)),
  );
  const filterCarry: Record<string, string> = { tab: "generate", report: key, ...carried, ...(edit ? { edit: String(edit.id) } : {}) };
  const pickerCarry: Record<string, string> = Object.fromEntries(
    Object.entries({ tab: "generate", report: key, ...effective, ...(edit ? { edit: String(edit.id) } : {}) }).filter(([name]) => !["cols", "group", "agg", "sortBy", "dir"].includes(name)),
  );
  const resetColumns = centreHref(pickerCarry);
  const download = (format: string) => `/api/reports/${key}?${new URLSearchParams({ ...effective, format }).toString()}`;
  const total = result.rows.length;
  const scopeLabel = result.scopeLabel ?? scope.label;
  const periodLabel = result.periodLabel ?? (report.usesPeriod ? `${filter.period.label} (${formatPeriod(filter.period.from, filter.period.to)})` : "right now");
  const grouped = shape.group !== null || shape.agg !== null;
  const shapeText = [shape.cols ? `${shape.cols.length} of ${sourceColumns.length} columns` : `all ${sourceColumns.length} columns`, shape.group ? `grouped by ${sourceColumns.find((column) => column.key === shape.group)?.label ?? shape.group}` : null, shape.agg ? `aggregation: ${shape.agg}` : null]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-caption text-ink-muted">{reportGroup(report)}</p>
          <h2 className="text-section font-semibold" data-testid="report-name">
            {report.name}
          </h2>
          <p className="text-label text-ink-muted">{report.description}</p>
          {edit && <p className="mt-1 text-label font-semibold text-primary-700" data-testid="editing-note">Editing the saved report &ldquo;{edit.name}&rdquo;: change the filters or columns, then Update saved report.</p>}
        </div>
        <Link href={centreHref({ tab: "generate" })} className="btn-secondary btn-compact" data-testid="change-report">
          Change report
        </Link>
      </div>

      <Step n={2} title="Filters" testid="report-filters">
        <form method="get" action={REPORT_CENTRE} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Object.entries(filterCarry).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          {scopes.length > 1 && (
            <div className="min-w-0">
              <label htmlFor="rf-scope" className="field-label">
                Whose
              </label>
              <select id="rf-scope" name="scope" defaultValue={scope.kind} className="field-input field-compact w-full">
                {scopes.map((item) => (
                  <option key={item.kind} value={item.kind}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          {report.usesPeriod && (
            <>
              <div className="min-w-0">
                <label htmlFor="rf-period" className="field-label">
                  Period
                </label>
                <select id="rf-period" name="period" defaultValue={filter.period.key} className="field-input field-compact w-full">
                  {(Object.keys(PERIOD_LABEL) as PeriodKey[]).map((item) => (
                    <option key={item} value={item}>
                      {PERIOD_LABEL[item]}
                    </option>
                  ))}
                </select>
              </div>
              <DateRangeField id="rf-dates" label="Dates" hint="(custom)" pickerLabel="Custom dates" from={filter.period.from} to={filter.period.to} />
            </>
          )}
          {!spec && (
            <div className="min-w-0">
              <label htmlFor="rf-type" className="field-label">
                Approval type
              </label>
              <select id="rf-type" name="type" defaultValue={query.type ?? ""} className="field-input field-compact w-full">
                <option value="">All types</option>
                <option value="-1">Custom approvals</option>
                {choices.types.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {!spec && scope.kind === "ORGANISATION" && (
            <div className="min-w-0">
              <label htmlFor="rf-department" className="field-label">
                Raiser&apos;s department
              </label>
              <select id="rf-department" name="department" defaultValue={query.department ?? ""} className="field-input field-compact w-full">
                <option value="">All departments</option>
                {choices.departments.map((department) => (
                  <option key={department.id} value={department.id}>
                    {department.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {fields.map((field) => (
            <FilterInput key={field.param} field={field} departments={choices.departments} people={people} />
          ))}
          <div className="flex flex-wrap items-end gap-2 sm:col-span-2 lg:col-span-4">
            <button type="submit" className="btn-primary btn-compact" data-testid="apply-filters">
              Apply
            </button>
            <Link href={centreHref({ tab: "generate", report: key, scope: defaultScope, ...shapeParams(shape), ...(edit ? { edit: String(edit.id) } : {}) })} className="btn-secondary btn-compact">
              Reset
            </Link>
          </div>
        </form>
        {spec && <p className="mt-3 text-caption text-ink-muted">These are the filters of the module&apos;s own register; anything not offered here can be set on its Analytics page and carried in the address. A department filter applies only in the Whole organisation view, as on the module page.</p>}
      </Step>

      <Step n={3} title="Columns" testid="report-columns">
        <ColumnPicker columns={sourceColumns.map((column) => ({ key: column.key, label: column.label, numeric: isNumeric(column) }))} chosen={shape.cols} group={shape.group} agg={shape.agg} carry={pickerCarry} resetHref={resetColumns} />
      </Step>

      <Step n={4} title="Preview" testid="report-preview">
        <dl className="mb-3 grid gap-x-6 gap-y-1 text-label sm:grid-cols-2">
          <div>
            <dt className="inline text-ink-muted">Rows: </dt>
            <dd className="inline font-semibold" data-testid="preview-total">
              {total.toLocaleString("en-IN")}
              {result.truncated ? " (the first 5,000; a background export makes up to 50,000)" : ""}
            </dd>
          </div>
          <div>
            <dt className="inline text-ink-muted">Whose · period: </dt>
            <dd className="inline">
              {scopeLabel} · {periodLabel}
            </dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="inline text-ink-muted">Columns: </dt>
            <dd className="inline" data-testid="preview-shape">
              {shapeText}
              {grouped && result.truncated ? " (totals cover the rows shown only)" : ""}
            </dd>
          </div>
        </dl>
        <div className="mb-4 flex flex-wrap items-start gap-x-6 gap-y-3">
          {!exporting ? (
            <p className="text-caption text-ink-muted">Downloads are limited to people with the Can export permission.</p>
          ) : (
            <div className="flex flex-wrap gap-2" data-testid="report-downloads">
              {(["xlsx", "csv", "pdf"] as const).map((format) => (
                <a key={format} href={download(format)} className="btn-secondary btn-compact inline-flex items-center gap-1.5" download>
                  <Download aria-hidden="true" className="h-4 w-4" />
                  {format === "xlsx" ? "Excel" : format.toUpperCase()}
                </a>
              ))}
            </div>
          )}
          {exporting && <BackgroundExportForm reportKey={key} query={effective} truncated={result.truncated} />}
          {edit ? <UpdateReportViewForm viewId={edit.id} name={edit.name} query={effective} /> : <SaveViewForm target={key} query={effective} />}
          {scheduling && <ScheduleForm reportKey={key} query={effective} people={schedulePeople} />}
        </div>
        <div className="overflow-x-auto rounded-md border border-line" tabIndex={0} role="region" aria-label={`${report.name}: preview`} data-testid="preview-scroller">
          <table className="data-table">
            <caption className="sr-only">{report.name}</caption>
            <SortHead path={REPORT_CENTRE} query={{ ...raw, tab: "generate" }} sort={sort} columns={result.columns.map((column) => ({ key: column.key, label: column.label, className: column.kind === "text" || column.kind === "datetime" || column.kind === "date" ? "" : "text-right" }))} />
            <tbody>
              {result.rows.slice(0, PREVIEW).map((row, index) => (
                <tr key={index}>
                  {row.map((cell, cellIndex) => {
                    const column = result.columns[cellIndex]!;
                    return (
                      <td key={column.key} className={column.kind === "text" || column.kind === "datetime" || column.kind === "date" ? "" : "text-right tabular-nums"}>
                        {show(cell, column)}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {total === 0 && (
                <tr>
                  <td colSpan={result.columns.length} className="text-ink-muted">
                    No rows for these filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-caption text-ink-muted">
          {total > PREVIEW ? `Showing the first ${PREVIEW} of ${total.toLocaleString("en-IN")} rows; downloads include all of them. ` : ""}
          {result.truncated ? "Direct downloads stop at 5,000 rows: use the background export (up to 50,000) or narrow the filters." : ""}
        </p>
      </Step>
    </>
  );
}
