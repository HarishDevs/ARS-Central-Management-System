import type { Metadata } from "next";
import Link from "next/link";
import { Download, Lock } from "lucide-react";
import { PageHeader } from "@/features/shell/PageHeader";
import { Badge, Breadcrumbs, Card, EmptyState } from "@/features/ui/Display";
import { cellLabel } from "@/features/ui/ListPage";
import { inr } from "@/features/assets/AssetParts";
import { ComputePeriodForm, SubmitPeriodForm } from "@/features/assets/finance/FinanceForms";
import { assetPage } from "@/server/assets/context";
import { todayIndia } from "@/server/assets/core";
import { can } from "@/server/assets/permissions";
import { assetSchedule, listPeriods, periodEntries, type PeriodRow } from "@/server/assets/finance";
import { monthOf } from "@/server/assets/depreciation";
import { parseMoney, toDecimal } from "@/server/assets/money";
import { currentFyStart, financialSummary, fyChoices, parseReportFilter, runAssetReport } from "@/server/assets/reports";
import { canExport } from "@/server/settings/features";
import { findAssetIdByTag, getAsset } from "@/lib/db/repositories/assets.repository";
import { formatDateTime, formatMonth } from "@/lib/format/date";

export const metadata: Metadata = { title: "Depreciation" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §10, modules 18-19): book depreciation. Financial viewers
// only. Finance computes a month, checks the entries (regular charges and
// any adjustments, with their notes) and sends it for approval through the
// approval engine; an approved month is locked and never recalculated.
const TABS = { periods: "Months", schedule: "Schedule", asset: "One asset", summary: "Financial summary" } as const;
type Tab = keyof typeof TABS;
const STATUS: Record<PeriodRow["status"], { label: string; tone: "neutral" | "warning" | "success" | "danger" }> = { DRAFT: { label: "Computed (draft)", tone: "neutral" }, PENDING_APPROVAL: { label: "Waiting for approval", tone: "warning" }, LOCKED: { label: "Approved, locked", tone: "success" }, REJECTED: { label: "Rejected: compute again", tone: "danger" } };
const sum = (values: string[]) => toDecimal(values.reduce((total, value) => total + (parseMoney(value) ?? 0n), 0n));

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { actor } = await assetPage("view_financial");
  const query = await searchParams;
  const tab: Tab = query.tab && query.tab in TABS ? (query.tab as Tab) : query.asset ? "asset" : "periods";
  const compute = can(actor, "depreciation");
  const exportable = await canExport(actor);
  const thisMonth = monthOf(todayIndia());
  const tabHref = (key: Tab) => `/users/it-assets/finance?tab=${key}`;

  return (
    <>
      <Breadcrumbs items={[{ href: "/users/it-assets", label: "IT Assets" }, { label: "Depreciation" }]} />
      <PageHeader title="Depreciation" description="Book (accounting) depreciation of IT assets: each asset's method, life, residual value and start date come from the asset (Finance can change them). Tax depreciation is a separate book and isn't calculated here." />
      <p className="mb-4 flex items-start gap-2 rounded-md border border-line bg-surface-muted px-3 py-2 text-label text-ink-muted" data-testid="lock-note">
        <Lock aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" /> Approved months are locked and never recalculated. If an asset&apos;s cost or depreciation settings change later, the difference posts as an adjustment (with a note) in the next month computed. Months are computed and approved in order.
      </p>
      <nav aria-label="Depreciation views" className="mb-4 flex flex-wrap gap-x-1 border-b border-line">
        {(Object.keys(TABS) as Tab[]).map((key) => (
          <Link key={key} href={tabHref(key)} aria-current={tab === key ? "page" : undefined} className={`-mb-px border-b-2 px-3 py-2 text-label ${tab === key ? "border-primary-600 font-semibold text-primary-700" : "border-transparent text-ink-muted hover:text-ink"}`}>
            {TABS[key]}
          </Link>
        ))}
      </nav>
      {tab === "periods" && <Periods periodParam={query.period} compute={compute} exportable={exportable} thisMonth={thisMonth} />}
      {tab === "schedule" && <Schedule query={query} exportable={exportable} actor={actor} />}
      {tab === "asset" && <AssetView assetParam={query.asset ?? ""} exportable={exportable} />}
      {tab === "summary" && <Summary actor={actor} />}
    </>
  );
}

async function Periods({ periodParam, compute, exportable, thisMonth }: { periodParam?: string; compute: boolean; exportable: boolean; thisMonth: string }) {
  const periods = await listPeriods();
  const selected = periods.find((period) => String(period.id) === periodParam) ?? periods[0] ?? null;
  const entries = selected ? await periodEntries(selected.id) : [];
  const lastLocked = periods.find((period) => period.status === "LOCKED");
  const suggested = lastLocked ? nextMonth(lastLocked.month) : thisMonth;
  return (
    <div className="space-y-6">
      {compute && (
        <Card title="Compute a month" bodyClassName="p-5">
          <ComputePeriodForm months={monthChoices(thisMonth)} defaultMonth={suggested > thisMonth ? thisMonth : suggested} />
        </Card>
      )}
      {periods.length === 0 ? (
        <EmptyState title="No month computed yet" body={compute ? "Compute the first month above." : "Finance computes each month's depreciation; it appears here."} />
      ) : (
        <div className="card table-cards overflow-x-auto">
          <table className="data-table" data-testid="period-list">
            <caption className="sr-only">Depreciation months</caption>
            <thead>
              <tr>
                <th scope="col">Month</th>
                <th scope="col">Financial year</th>
                <th scope="col" className="text-right">
                  Assets
                </th>
                <th scope="col" className="text-right">
                  Total charge
                </th>
                <th scope="col">Status</th>
                <th scope="col">Approval</th>
                <th scope="col">Computed</th>
              </tr>
            </thead>
            <tbody>
              {periods.map((period) => (
                <tr key={period.id} data-testid={`period-${period.month}`}>
                  <td data-card-title {...cellLabel("Month")}>
                    <Link href={`/users/it-assets/finance?period=${period.id}`} className="link font-mono" aria-current={selected?.id === period.id ? "true" : undefined}>
                      {period.month}
                    </Link>
                  </td>
                  <td {...cellLabel("Financial year")}>{period.fy}</td>
                  <td {...cellLabel("Assets")} className="text-right">
                    {period.assetCount}
                  </td>
                  <td {...cellLabel("Total charge")} className="text-right">
                    {inr(period.totalCharge)}
                  </td>
                  <td {...cellLabel("Status")}>
                    <Badge tone={STATUS[period.status].tone}>{STATUS[period.status].label}</Badge>
                  </td>
                  <td {...cellLabel("Approval")}>
                    {period.requestId ? (
                      <Link href={`/users/requests/${period.requestId}`} className="link">
                        {period.requestNo ?? "Open"}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td {...cellLabel("Computed")}>
                    {period.computedAt ? formatDateTime(period.computedAt) : "—"}
                    {period.computedByName && <span className="block text-caption text-ink-muted">{period.computedByName}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {selected && (
        <Card
          title={`${selected.month} entries`}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {compute && selected.status === "DRAFT" && <SubmitPeriodForm periodId={selected.id} rowVersion={selected.rowVersion} month={selected.month} />}
              {exportable && (
                <a href={`/api/it-assets/finance/export?what=period&id=${selected.id}&format=xlsx`} className="btn-secondary btn-compact" data-testid="period-export">
                  <Download aria-hidden="true" className="h-4 w-4" /> Excel
                </a>
              )}
            </div>
          }
          bodyClassName="p-0"
        >
          {selected.status === "LOCKED" && <p className="px-5 pt-4 text-label text-ink-muted">Approved and locked{selected.lockedAt ? ` on ${formatDateTime(selected.lockedAt)}` : ""}: read-only.</p>}
          {selected.status === "PENDING_APPROVAL" && <p className="px-5 pt-4 text-label text-ink-muted">Waiting for approval: it can&apos;t be computed again until the request is decided.</p>}
          {entries.length === 0 ? (
            <p className="p-5 text-label text-ink-muted">No asset depreciated in this month.</p>
          ) : (
            <div className="table-cards overflow-x-auto">
              <table className="data-table" data-testid="period-entries">
                <caption className="sr-only">Entries of {selected.month}</caption>
                <thead>
                  <tr>
                    <th scope="col">Asset</th>
                    <th scope="col">Entry</th>
                    <th scope="col">Method</th>
                    <th scope="col" className="text-right">
                      Opening
                    </th>
                    <th scope="col" className="text-right">
                      Charge
                    </th>
                    <th scope="col" className="text-right">
                      Closing
                    </th>
                    <th scope="col" className="text-right">
                      Accumulated
                    </th>
                    <th scope="col">Note</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry) => (
                    <tr key={`${entry.assetId}-${entry.kind}`}>
                      <td data-card-title {...cellLabel("Asset")}>
                        <Link href={`/users/it-assets/finance?tab=asset&asset=${entry.assetId}`} className="link font-mono">
                          {entry.assetTag}
                        </Link>
                        <span className="block text-caption text-ink-muted">{entry.assetName}</span>
                      </td>
                      <td {...cellLabel("Entry")}>{entry.kind === "ADJUSTMENT" ? <Badge tone="warning">Adjustment</Badge> : entry.kind === "DISPOSAL" ? "Disposal" : "Regular"}</td>
                      <td {...cellLabel("Method")}>{entry.method}</td>
                      <td {...cellLabel("Opening")} className="text-right">
                        {inr(entry.opening)}
                      </td>
                      <td {...cellLabel("Charge")} className="text-right">
                        {inr(entry.charge)}
                      </td>
                      <td {...cellLabel("Closing")} className="text-right">
                        {inr(entry.closing)}
                      </td>
                      <td {...cellLabel("Accumulated")} className="text-right">
                        {inr(entry.accumulated)}
                      </td>
                      <td {...cellLabel("Note")} className="text-caption">
                        {entry.note ?? (entry.kind === "REGULAR" ? `${entry.daysInUse} days in use` : "")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}

// The last 36 months, newest first (months are computed in order; the server says which is next).
function monthChoices(thisMonth: string): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  let [year = 2026, month = 1] = thisMonth.split("-").map(Number);
  for (let i = 0; i < 36; i += 1) {
    const value = `${year}-${String(month).padStart(2, "0")}`;
    out.push({ value, label: formatMonth(`${value}-01`, { month: "long" }) });
    month -= 1;
    if (month === 0) {
      month = 12;
      year -= 1;
    }
  }
  return out;
}

function nextMonth(month: string): string {
  const [year = 0, m = 1] = month.split("-").map(Number);
  return m === 12 ? `${year + 1}-01` : `${year}-${String(m + 1).padStart(2, "0")}`;
}

async function Schedule({ query, exportable, actor }: { query: Record<string, string | undefined>; exportable: boolean; actor: Awaited<ReturnType<typeof assetPage>>["actor"] }) {
  const choices = await fyChoices();
  const fy = query.fy && choices.some((choice) => choice.value === query.fy) ? query.fy : await currentFyStart();
  const ran = await runAssetReport("depreciation", { ...parseReportFilter(query), fy }, actor);
  const rows = ran?.result.rows ?? [];
  const totals = [6, 7, 8, 9, 10].map((index) => sum(rows.map((row) => String(row[index] ?? 0))));
  return (
    <div className="space-y-4">
      <form className="flex flex-wrap items-end gap-3" aria-label="Choose the financial year">
        <input type="hidden" name="tab" value="schedule" />
        <div>
          <label htmlFor="fy" className="field-label">
            Financial year
          </label>
          <select id="fy" name="fy" defaultValue={fy} className="field-input">
            {choices.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className="btn-secondary">
          Show
        </button>
        {exportable && (
          <a href={`/api/it-assets/finance/export?what=schedule&fy=${fy}&format=xlsx`} className="btn-secondary" data-testid="schedule-export">
            <Download aria-hidden="true" className="h-4 w-4" /> Excel
          </a>
        )}
      </form>
      <p className="text-label text-ink-muted">The schedule is the forecast from each asset&apos;s own settings; &quot;posted&quot; is what approved months actually recorded in the year. Monthly figures for one asset are under &quot;One asset&quot;.</p>
      {rows.length === 0 ? (
        <EmptyState title="Nothing depreciates in this year" body="Assets with a capitalised cost, a method and a start date appear here." />
      ) : (
        <div className="card table-cards overflow-x-auto">
          <table className="data-table" data-testid="schedule-table">
            <caption className="sr-only">Depreciation schedule</caption>
            <thead>
              <tr>
                {ran!.result.columns.map((column) => (
                  <th key={column.key} scope="col" className={column.kind === "number" ? "text-right" : undefined}>
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={index}>
                  {row.map((cell, cellIndex) => {
                    const column = ran!.result.columns[cellIndex]!;
                    return (
                      <td key={column.key} {...cellLabel(column.label)} className={column.kind === "number" ? "text-right" : undefined}>
                        {column.kind === "number" && cellIndex >= 5 ? inr(cell === null ? null : Number(cell).toFixed(2)) : (cell ?? "—")}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="font-semibold">
                <td colSpan={6}>Total</td>
                {totals.map((total, index) => (
                  <td key={index} className="text-right">
                    {inr(total)}
                  </td>
                ))}
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}

async function AssetView({ assetParam, exportable }: { assetParam: string; exportable: boolean }) {
  const assetId = /^\d{1,10}$/.test(assetParam) ? Number(assetParam) : assetParam ? await findAssetIdByTag(assetParam) : null;
  const asset = assetId ? await getAsset(assetId) : null;
  const schedule = asset && !asset.isDraft ? await assetSchedule(asset.id) : null;
  return (
    <div className="space-y-4">
      <form className="flex flex-wrap items-end gap-3" aria-label="Choose an asset">
        <input type="hidden" name="tab" value="asset" />
        <div>
          <label htmlFor="asset" className="field-label">
            Asset ID
          </label>
          <input id="asset" name="asset" defaultValue={asset?.assetTag ?? assetParam} className="field-input" placeholder="e.g. ARS-LAP-00012" autoCapitalize="characters" />
        </div>
        <button type="submit" className="btn-secondary">
          Show
        </button>
        {exportable && asset && (
          <a href={`/api/it-assets/finance/export?what=asset&id=${asset.id}&format=xlsx`} className="btn-secondary">
            <Download aria-hidden="true" className="h-4 w-4" /> Excel
          </a>
        )}
      </form>
      {assetParam && !asset && <p className="text-label text-danger-600">No asset with that Asset ID.</p>}
      {asset && schedule && (
        <>
          <p className="text-label">
            <Link href={`/users/it-assets/${asset.id}`} className="link font-mono">
              {asset.assetTag}
            </Link>{" "}
            {asset.name} · {asset.depMethod} · capitalised {inr(asset.capitalizedCost)} · residual {inr(asset.residualValue)} · {asset.depMethod === "WDV" ? `${asset.wdvRatePercent ?? "—"}% a year` : `${asset.usefulLifeMonths ?? "—"} months`} · from {asset.depStartDate ?? "—"}
          </p>
          {!schedule.params ? (
            <EmptyState title="No depreciation for this asset" body="It has no capitalised cost, no start date, or its method is None." />
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              <Card title="Annual" bodyClassName="table-cards overflow-x-auto">
                <table className="data-table" data-testid="asset-annual">
                  <caption className="sr-only">Annual schedule</caption>
                  <thead>
                    <tr>
                      <th scope="col">Year</th>
                      <th scope="col" className="text-right">
                        Opening
                      </th>
                      <th scope="col" className="text-right">
                        Charge
                      </th>
                      <th scope="col" className="text-right">
                        Closing
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {schedule.annual.map((year) => (
                      <tr key={year.fy}>
                        <td {...cellLabel("Year")}>{year.fy}</td>
                        <td {...cellLabel("Opening")} className="text-right">
                          {inr(toDecimal(year.opening))}
                        </td>
                        <td {...cellLabel("Charge")} className="text-right">
                          {inr(toDecimal(year.charge))}
                        </td>
                        <td {...cellLabel("Closing")} className="text-right">
                          {inr(toDecimal(year.closing))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
              <Card title="Posted (computed months)" bodyClassName="table-cards overflow-x-auto">
                {schedule.posted.length === 0 ? (
                  <p className="p-5 text-label text-ink-muted">Nothing computed for this asset yet.</p>
                ) : (
                  <table className="data-table">
                    <caption className="sr-only">Posted entries</caption>
                    <thead>
                      <tr>
                        <th scope="col">Month</th>
                        <th scope="col">Entry</th>
                        <th scope="col" className="text-right">
                          Charge
                        </th>
                        <th scope="col" className="text-right">
                          Closing
                        </th>
                        <th scope="col">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {schedule.posted.map((entry) => (
                        <tr key={`${entry.month}-${entry.kind}`}>
                          <td {...cellLabel("Month")}>{entry.month}</td>
                          <td {...cellLabel("Entry")}>{entry.kind === "ADJUSTMENT" ? "Adjustment" : "Regular"}</td>
                          <td {...cellLabel("Charge")} className="text-right">
                            {inr(entry.charge)}
                          </td>
                          <td {...cellLabel("Closing")} className="text-right">
                            {inr(entry.closing)}
                          </td>
                          <td {...cellLabel("Status")}>{STATUS[entry.status as PeriodRow["status"]]?.label ?? entry.status}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Card>
              <Card title="Monthly" className="lg:col-span-2" bodyClassName="table-cards max-h-[32rem] overflow-auto">
                <table className="data-table" data-testid="asset-monthly">
                  <caption className="sr-only">Monthly schedule</caption>
                  <thead>
                    <tr>
                      <th scope="col">Month</th>
                      <th scope="col" className="text-right">
                        Days
                      </th>
                      <th scope="col" className="text-right">
                        Opening
                      </th>
                      <th scope="col" className="text-right">
                        Charge
                      </th>
                      <th scope="col" className="text-right">
                        Closing
                      </th>
                      <th scope="col" className="text-right">
                        Accumulated
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {schedule.monthly.map((row) => (
                      <tr key={row.month}>
                        <td {...cellLabel("Month")}>{row.month}</td>
                        <td {...cellLabel("Days")} className="text-right">
                          {row.daysInUse}
                        </td>
                        <td {...cellLabel("Opening")} className="text-right">
                          {inr(toDecimal(row.opening))}
                        </td>
                        <td {...cellLabel("Charge")} className="text-right">
                          {inr(toDecimal(row.charge))}
                        </td>
                        <td {...cellLabel("Closing")} className="text-right">
                          {inr(toDecimal(row.closing))}
                        </td>
                        <td {...cellLabel("Accumulated")} className="text-right">
                          {inr(toDecimal(row.accumulated))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            </div>
          )}
        </>
      )}
    </div>
  );
}

async function Summary({ actor }: { actor: Awaited<ReturnType<typeof assetPage>>["actor"] }) {
  const rows = (await financialSummary(actor)) ?? [];
  const keys = ["purchaseCost", "capitalised", "accumulated", "nbv", "maintenance", "disposalValue", "gainLoss"] as const;
  const labels = ["Purchase cost", "Capitalised", "Accumulated depreciation", "Net book value", "Maintenance spent", "Disposal value", "Gain / loss on disposal"];
  return rows.length === 0 ? (
    <EmptyState title="No registered assets yet" />
  ) : (
    <div className="card table-cards overflow-x-auto">
      <table className="data-table" data-testid="financial-summary">
        <caption className="sr-only">Financial summary by category</caption>
        <thead>
          <tr>
            <th scope="col">Category</th>
            <th scope="col" className="text-right">
              Assets
            </th>
            {labels.map((text) => (
              <th key={text} scope="col" className="text-right">
                {text}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.category}>
              <td data-card-title {...cellLabel("Category")}>
                {row.category}
              </td>
              <td {...cellLabel("Assets")} className="text-right">
                {row.assets}
              </td>
              {keys.map((key, index) => (
                <td key={key} {...cellLabel(labels[index]!)} className="text-right">
                  {inr(row[key])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="font-semibold">
            <td>Total</td>
            <td className="text-right">{rows.reduce((total, row) => total + row.assets, 0)}</td>
            {keys.map((key) => (
              <td key={key} className="text-right">
                {inr(sum(rows.map((row) => row[key])))}
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
      <p className="p-4 text-caption text-ink-muted">Accumulated depreciation and book value are as of the last approved month (disposed assets excluded); maintenance counts every repair not cancelled.</p>
    </div>
  );
}
