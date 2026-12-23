"use client";

import { useEffect, useMemo, useState } from "react";
import { BadgeIndianRupee, CircleCheck, FileText, Gauge, Printer, Target, TrendingUp, Truck, Users } from "lucide-react";
import { KpiTile } from "@/features/analytics/kpi/KpiTile";
import { formatDateTime } from "@/lib/format/date";
import { ColumnChart, type ColumnSeries } from "@/features/dealer360/performance/ColumnChart";
import { VIEW_TABS } from "@/features/dealer360/performance/Tabs";
import {
  EMPTY,
  fmtCount,
  fmtGrowth,
  fmtMoney,
  fmtPct,
  fmtQty,
  salesMonthRows,
  salesYearRows,
  sssMonthRows,
  sssYearRows,
  type SalesMeasure,
  type SssMeasure,
} from "@/features/dealer360/performance/model";
import type { Dealer360View, Performance } from "@/server/salesforce/dealer360";
import type { SourceFigures } from "@/server/salesforce/dealer360-performance-math";

// v1.123.0 (D-728..D-734): one performance review tab of a dealer's account:
// a filter row (financial year, measure, Print / Save as PDF) that scopes
// everything below it, the KPI tiles, the chart(s) and the review table(s).
// All five financial years arrive with the page, so changing the year or the
// measure is instant (no Salesforce call); both are kept in the address
// (?fy=, ?measure=) so the view can be shared or bookmarked.
type View = Exclude<Dealer360View, "overview">;
const fyName = (fy: number) => `FY ${fy}-${String((fy + 1) % 100).padStart(2, "0")}`;

const SOURCE_NAME: Record<SourceFigures["key"], string> = {
  targets: "Dealer Targets",
  dispatch: "Dispatch Orders",
  invoices: "Invoices",
  secondary: "Secondary Orders",
  leads: "Site Leads",
};

function Card({ title, subtitle, children, testid, aside }: { title: string; subtitle?: string; children: React.ReactNode; testid: string; aside?: React.ReactNode }) {
  return (
    <section aria-labelledby={`${testid}-title`} className="d360-card card mb-4 min-w-0 px-4 py-4 sm:px-5" data-testid={testid}>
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

// A review table: first column sticky on a phone, figures right-aligned, the
// highlighted row (this month / the selected year) marked in words as well.
type Col<R> = { key: string; label: string; cell: (row: R) => string };
function ReviewTable<R extends { key: string; label: string; mark?: string | null; highlight?: boolean; muted?: boolean }>({ caption, columns, rows, testid }: { caption: string; columns: Col<R>[]; rows: R[]; testid: string }) {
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
              <th key={column.key} scope="col" className="whitespace-nowrap text-right">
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
                  <td key={column.key} className={`whitespace-nowrap text-right tabular-nums ${text === EMPTY || row.muted ? "text-ink-faint" : ""}`}>
                    {text}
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

function SourceNotices({ sources }: { sources: SourceFigures[] }) {
  const missing = sources.filter((source) => source.status !== "OK");
  if (!missing.length) return null;
  return (
    <ul className="mb-4 space-y-1 rounded-md border border-warning-600/30 bg-warning-50 px-4 py-3 text-label" role="status" data-testid="d360-source-notices">
      {missing.map((source) => (
        <li key={source.key} data-testid={`d360-source-missing-${source.key}`}>
          <strong>{SOURCE_NAME[source.key]}:</strong>{" "}
          {source.status === "NOT_READABLE" ? "Salesforce doesn't let ARS read these, so they show as —. IT can give the integration user read access." : "couldn't be read from Salesforce just now (shown as —). Try Refresh in a few minutes."}
        </li>
      ))}
    </ul>
  );
}

function Segmented<T extends string>({ label, value, options, onChange, testid }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void; testid: string }) {
  return (
    <fieldset className="flex flex-wrap items-center gap-2" data-testid={testid}>
      <legend className="sr-only">{label}</legend>
      <span aria-hidden="true" className="text-label text-ink-muted">
        {label}
      </span>
      <div className="inline-flex rounded-md border border-line bg-surface p-0.5">
        {options.map((option) => (
          <label
            key={option.value}
            className={`inline-flex min-h-9 cursor-pointer items-center rounded px-3 text-label font-medium has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-primary-600 ${option.value === value ? "bg-primary-solid text-on-solid" : "text-ink-muted hover:bg-surface-muted"}`}
          >
            <input type="radio" className="sr-only" name={testid} value={option.value} checked={option.value === value} onChange={() => onChange(option.value)} />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const SALES_MEASURES: { value: SalesMeasure; label: string }[] = [
  { value: "quantity", label: "Quantity (MT)" },
  { value: "value", label: "Value (₹)" },
];
const SSS_MEASURES: { value: SssMeasure; label: string }[] = [
  { value: "count", label: "Count" },
  { value: "quantity", label: "Quantity (MT)" },
];

export function PerformanceView({
  view,
  performance,
  dealer,
  fetchedAt,
  initialFy,
  initialMeasure,
}: {
  view: View;
  performance: Performance;
  dealer: { name: string; code: string | null };
  fetchedAt: string;
  initialFy: number;
  initialMeasure: string | null;
}) {
  const sales = view.startsWith("sales");
  const [fy, setFy] = useState(performance.years.includes(initialFy) ? initialFy : performance.currentFy);
  const [salesMeasure, setSalesMeasure] = useState<SalesMeasure>(initialMeasure === "value" ? "value" : "quantity");
  const [sssMeasure, setSssMeasure] = useState<SssMeasure>(initialMeasure === "quantity" ? "quantity" : "count");
  const measure = sales ? salesMeasure : sssMeasure;
  const [printedAt, setPrintedAt] = useState<string | null>(null);

  // Keep the year and measure in the address (shareable), without a reload.
  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("view", view);
    if (fy === performance.currentFy) url.searchParams.delete("fy");
    else url.searchParams.set("fy", String(fy));
    if (measure === (sales ? "quantity" : "count")) url.searchParams.delete("measure");
    else url.searchParams.set("measure", measure);
    url.searchParams.delete("fresh");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, [fy, measure, view, sales, performance.currentFy]);

  useEffect(() => {
    const before = () => setPrintedAt(new Date().toISOString());
    window.addEventListener("beforeprint", before);
    return () => window.removeEventListener("beforeprint", before);
  }, []);

  const title = VIEW_TABS.find((tab) => tab.view === view)?.label ?? "Performance";
  const sources = performance.sources;
  const print = () => {
    setPrintedAt(new Date().toISOString());
    window.setTimeout(() => window.print(), 0);
  };

  return (
    <div className="d360-print-root" data-testid={`dealer360-view-${view}`}>
      {/* Only on paper / PDF: who, which year, when, and where the figures come from. */}
      <div className="d360-print-header mb-4 hidden border-b border-line pb-3" data-testid="d360-print-header">
        <p className="text-caption text-ink-muted">ARS CMS · Dealer 360 · {title}</p>
        <p className="text-section font-semibold">{dealer.name}</p>
        <p className="text-label">
          Customer code: {dealer.code ?? EMPTY} · {fyName(fy)} (April–March) · {sales ? SALES_MEASURES.find((m) => m.value === salesMeasure)?.label : SSS_MEASURES.find((m) => m.value === sssMeasure)?.label}
        </p>
        <p className="text-caption text-ink-muted">
          Generated {formatDateTime(printedAt ?? new Date().toISOString())} · Data from Salesforce, last updated {formatDateTime(fetchedAt)}
        </p>
      </div>

      <div className="d360-noprint mb-4 flex flex-wrap items-center gap-x-5 gap-y-3" data-testid="d360-filters">
        <label className="flex items-center gap-2 text-label">
          <span className="text-ink-muted">Financial year</span>
          <select className="field-input field-compact w-auto" value={fy} onChange={(event) => setFy(Number(event.target.value))} data-testid="d360-fy">
            {performance.years.map((year) => (
              <option key={year} value={year}>
                {fyName(year)}
                {year === performance.currentFy ? " (current)" : ""}
              </option>
            ))}
          </select>
        </label>
        {sales ? (
          <Segmented label="Measure" value={salesMeasure} options={SALES_MEASURES} onChange={setSalesMeasure} testid="d360-measure" />
        ) : (
          <Segmented label="Measure" value={sssMeasure} options={SSS_MEASURES} onChange={setSssMeasure} testid="d360-measure" />
        )}
        <button type="button" onClick={print} className="btn-secondary ml-auto inline-flex items-center gap-1.5" data-testid="d360-print">
          <Printer aria-hidden="true" className="h-4 w-4" />
          Print / Save as PDF
        </button>
      </div>

      <SourceNotices sources={sources} />

      {view === "sales-yearly" && <SalesYearly performance={performance} fy={fy} measure={salesMeasure} />}
      {view === "sales-monthly" && <SalesMonthly performance={performance} fy={fy} measure={salesMeasure} />}
      {view === "sss-yearly" && <SssYearly performance={performance} fy={fy} measure={sssMeasure} />}
      {view === "sss-monthly" && <SssMonthly performance={performance} fy={fy} measure={sssMeasure} />}

      <p className="mt-2 text-caption text-ink-muted" data-testid="d360-basis">
        Financial year April–March (India time). Figures are added up in Salesforce and read live; nothing is stored in ARS. {sales ? "Dispatched = Dispatch Orders that went ahead (not draft, waiting for approval, rejected, cancelled or expired), by order start date. Invoiced = invoices by invoice date, cancelled left out; value without GST. Achievement = invoiced quantity ÷ target." : "Secondary orders = orders placed with this dealer as Dealer / Distributor (not draft, cancelled, dealer-rejected or lost), by order date. Site leads = leads tagged to this dealer, by the day they were created; converted % = converted ÷ leads created."} Growth for the current year compares the same months of the previous year.
      </p>
    </div>
  );
}

// ---------------- Yearly · Sales ----------------
function SalesYearly({ performance, fy, measure }: { performance: Performance; fy: number; measure: SalesMeasure }) {
  const rows = useMemo(() => salesYearRows(performance), [performance]);
  const row = rows.find((item) => item.fy === fy) ?? rows[0]!;
  const ordered = [...rows].reverse(); // oldest first, left to right
  const value = measure === "value";
  const series: ColumnSeries[] = value
    ? [
        { key: "dispatch", label: "Dispatched", values: ordered.map((r) => r.dispatchValue), colorVar: "--color-chart-2", kind: "bar" },
        { key: "invoice", label: "Invoiced", values: ordered.map((r) => r.invoiceValue), colorVar: "--color-chart-3", kind: "bar" },
      ]
    : [
        { key: "target", label: "Target", values: ordered.map((r) => r.target), colorVar: "--color-chart-1", kind: "bar" },
        { key: "dispatch", label: "Dispatched", values: ordered.map((r) => r.dispatchQty), colorVar: "--color-chart-2", kind: "bar" },
        { key: "invoice", label: "Invoiced", values: ordered.map((r) => r.invoiceQty), colorVar: "--color-chart-3", kind: "bar" },
      ];
  const growthValue = value ? row.growthValue : row.growthQty;
  return (
    <>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5" data-testid="d360-kpis">
        <KpiTile icon={Target} tint="blue" label={`Target · ${row.label}`} value={row.target === null ? EMPTY : `${fmtQty(row.target)} MT`} testid="d360-kpi-target" />
        <KpiTile icon={Truck} tint="blue" label="Dispatched" value={row.dispatchQty === null ? EMPTY : `${fmtQty(row.dispatchQty)} MT`} testid="d360-kpi-dispatch">
          <p className="text-caption text-ink-muted">
            {fmtMoney(row.dispatchValue)} · {fmtCount(row.dispatchCount)} orders
          </p>
        </KpiTile>
        <KpiTile icon={FileText} tint="blue" label="Invoiced" value={row.invoiceQty === null ? EMPTY : `${fmtQty(row.invoiceQty)} MT`} testid="d360-kpi-invoice">
          <p className="text-caption text-ink-muted">
            {fmtMoney(row.invoiceValue)} · {fmtCount(row.invoiceCount)} invoices
          </p>
        </KpiTile>
        <AchievementTile value={row.achievement} label="Achievement" note="Invoiced ÷ target" testid="d360-kpi-achievement" />
        <GrowthTile value={growthValue} current={row.current} what={value ? "invoiced value" : "invoiced quantity"} testid="d360-kpi-growth" />
      </div>
      <Card title="Target, dispatched and invoiced by financial year" subtitle={value ? "Value in ₹ (targets are set in tonnes, so there is no target here)" : "Quantity in metric tonnes"} testid="d360-sales-yearly-chart">
        <ColumnChart
          title={`Target, dispatched and invoiced by financial year, ${value ? "value in rupees" : "quantity in metric tonnes"}`}
          categories={ordered.map((r) => (r.current ? `${r.label} (to date)` : r.label))}
          series={series}
          unit={value ? "₹" : "MT"}
          format={value ? fmtMoney : fmtQty}
          highlight={ordered.findIndex((r) => r.fy === fy)}
          highlightLabel="Selected year"
          emptyNote="No figures"
          categoryHeading="Financial year"
          testid="d360-chart-sales-yearly"
        />
      </Card>
      <Card title="By financial year" subtitle="Achievement = invoiced quantity ÷ target. Growth = invoiced quantity against the previous year (the current year against the same months)." testid="d360-sales-yearly-table">
        <ReviewTable
          caption="Sales by financial year"
          testid="d360-table-sales-yearly"
          rows={rows.map((r) => ({ ...r, key: String(r.fy), mark: r.fy === fy ? (r.current ? "selected · to date" : "selected") : r.current ? "to date" : null, highlight: r.fy === fy }))}
          columns={[
            { key: "fy", label: "Financial year", cell: (r) => r.label },
            { key: "target", label: "Target (MT)", cell: (r) => fmtQty(r.target) },
            { key: "dq", label: "Dispatched (MT)", cell: (r) => fmtQty(r.dispatchQty) },
            { key: "dv", label: "Dispatched (₹)", cell: (r) => fmtMoney(r.dispatchValue) },
            { key: "dc", label: "Dispatch orders", cell: (r) => fmtCount(r.dispatchCount) },
            { key: "iq", label: "Invoiced (MT)", cell: (r) => fmtQty(r.invoiceQty) },
            { key: "iv", label: "Invoiced (₹)", cell: (r) => fmtMoney(r.invoiceValue) },
            { key: "ic", label: "Invoices", cell: (r) => fmtCount(r.invoiceCount) },
            { key: "ach", label: "Achievement", cell: (r) => fmtPct(r.achievement) },
            { key: "gq", label: "Growth (MT)", cell: (r) => fmtGrowth(r.growthQty) },
            { key: "gv", label: "Growth (₹)", cell: (r) => fmtGrowth(r.growthValue) },
          ]}
        />
      </Card>
    </>
  );
}

function AchievementTile({ value, label, note, testid }: { value: number | null; label: string; note: string; testid: string }) {
  const met = value !== null && value >= 100;
  return (
    <KpiTile icon={Gauge} tint={met ? "green" : "blue"} label={label} value={fmtPct(value)} testid={testid}>
      <p className={`text-caption ${met ? "font-medium text-success-600" : "text-ink-muted"}`}>{value === null ? "Needs a target and figures" : met ? `✓ Target met · ${note}` : note}</p>
    </KpiTile>
  );
}
function GrowthTile({ value, current, what, testid }: { value: number | null; current: boolean; what: string; testid: string }) {
  const up = value !== null && value > 0;
  const down = value !== null && value < 0;
  return (
    <KpiTile icon={TrendingUp} tint={up ? "green" : down ? "amber" : "blue"} label="Growth vs previous year" value={fmtGrowth(value)} testid={testid}>
      <p className={`text-caption ${up ? "font-medium text-success-600" : down ? "font-medium text-warning-600" : "text-ink-muted"}`}>
        {value === null ? "No previous-year figure" : `${up ? "▲" : down ? "▼" : ""} ${what}${current ? ", same months last year" : ""}`.trim()}
      </p>
    </KpiTile>
  );
}

// ---------------- Monthly · Sales ----------------
function SalesMonthly({ performance, fy, measure }: { performance: Performance; fy: number; measure: SalesMeasure }) {
  const rows = useMemo(() => salesMonthRows(performance, fy), [performance, fy]);
  const value = measure === "value";
  const current = fy === performance.currentFy;
  const last = current ? performance.monthIndex : 11;
  const ytd = rows[last]!;
  const prevYtd = rows.slice(0, last + 1).reduce<number | null>((sum, r) => (r.prevInvoiceQty === null ? sum : (sum ?? 0) + r.prevInvoiceQty), null);
  const prevYtdValue = rows.slice(0, last + 1).reduce<number | null>((sum, r) => (r.prevInvoiceValue === null ? sum : (sum ?? 0) + r.prevInvoiceValue), null);
  const prevName = fyName(fy - 1);
  const series: ColumnSeries[] = value
    ? [
        { key: "dispatch", label: "Dispatched", values: rows.map((r) => r.dispatchValue), colorVar: "--color-chart-2", kind: "bar" },
        { key: "invoice", label: "Invoiced", values: rows.map((r) => r.invoiceValue), colorVar: "--color-chart-3", kind: "bar" },
        { key: "prev", label: `Invoiced, ${prevName}`, values: rows.map((r) => r.prevInvoiceValue), colorVar: "--color-text-secondary", kind: "line", dashed: true },
      ]
    : [
        { key: "target", label: "Target", values: rows.map((r) => r.target), colorVar: "--color-chart-1", kind: "bar" },
        { key: "dispatch", label: "Dispatched", values: rows.map((r) => r.dispatchQty), colorVar: "--color-chart-2", kind: "bar" },
        { key: "invoice", label: "Invoiced", values: rows.map((r) => r.invoiceQty), colorVar: "--color-chart-3", kind: "bar" },
        { key: "prev", label: `Invoiced, ${prevName}`, values: rows.map((r) => r.prevInvoiceQty), colorVar: "--color-text-secondary", kind: "line", dashed: true },
      ];
  const growthNow = value ? (ytd.ytdInvoiceValue === null || prevYtdValue === null || prevYtdValue <= 0 ? null : ((ytd.ytdInvoiceValue - prevYtdValue) / prevYtdValue) * 100) : ytd.ytdInvoiceQty === null || prevYtd === null || prevYtd <= 0 ? null : ((ytd.ytdInvoiceQty - prevYtd) / prevYtd) * 100;
  return (
    <>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5" data-testid="d360-kpis">
        <KpiTile icon={Target} tint="blue" label={`Target${current ? " to date" : ""}`} value={ytd.ytdTarget === null ? EMPTY : `${fmtQty(ytd.ytdTarget)} MT`} testid="d360-kpi-target" />
        <KpiTile icon={Truck} tint="blue" label={`Dispatched${current ? " to date" : ""}`} value={ytd.ytdDispatchQty === null ? EMPTY : `${fmtQty(ytd.ytdDispatchQty)} MT`} testid="d360-kpi-dispatch" />
        <KpiTile icon={FileText} tint="blue" label={`Invoiced${current ? " to date" : ""}`} value={ytd.ytdInvoiceQty === null ? EMPTY : `${fmtQty(ytd.ytdInvoiceQty)} MT`} testid="d360-kpi-invoice">
          <p className="text-caption text-ink-muted">{fmtMoney(ytd.ytdInvoiceValue)}</p>
        </KpiTile>
        <AchievementTile value={ytd.ytdAchievement} label={current ? "Achievement to date" : "Achievement"} note="Invoiced ÷ target, cumulative" testid="d360-kpi-achievement" />
        <GrowthTile value={growthNow} current={current} what={value ? "invoiced value" : "invoiced quantity"} testid="d360-kpi-growth" />
      </div>
      <Card title={`Month by month, ${fyName(fy)}`} subtitle={`${value ? "Value in ₹" : "Quantity in metric tonnes"}; the dashed line is ${prevName}'s invoiced ${value ? "value" : "quantity"}${current ? "; months still to come are empty" : ""}.`} testid="d360-sales-monthly-chart">
        <ColumnChart
          title={`Target, dispatched and invoiced by month, ${fyName(fy)}, with ${prevName} invoiced, ${value ? "value in rupees" : "quantity in metric tonnes"}`}
          categories={rows.map((r) => r.label)}
          series={series}
          unit={value ? "₹" : "MT"}
          format={value ? fmtMoney : fmtQty}
          highlight={current ? performance.monthIndex : null}
          highlightLabel="This month"
          testid="d360-chart-sales-monthly"
        />
      </Card>
      <Card title={`By month, ${fyName(fy)}`} subtitle="Each month and the running total from April (YTD). Achievement = invoiced ÷ target." testid="d360-sales-monthly-table">
        <ReviewTable
          caption={`Sales by month, ${fyName(fy)}`}
          testid="d360-table-sales-monthly"
          rows={rows.map((r) => ({ ...r, key: r.label, mark: r.current ? "this month" : null, highlight: r.current, muted: r.future }))}
          columns={[
            { key: "m", label: "Month", cell: (r) => r.label },
            { key: "t", label: "Target (MT)", cell: (r) => fmtQty(r.target) },
            { key: "d", label: "Dispatched (MT)", cell: (r) => fmtQty(r.dispatchQty) },
            { key: "i", label: "Invoiced (MT)", cell: (r) => fmtQty(r.invoiceQty) },
            { key: "iv", label: "Invoiced (₹)", cell: (r) => fmtMoney(r.invoiceValue) },
            { key: "a", label: "Achievement", cell: (r) => fmtPct(r.achievement) },
            { key: "yt", label: "YTD target (MT)", cell: (r) => fmtQty(r.ytdTarget) },
            { key: "yi", label: "YTD invoiced (MT)", cell: (r) => fmtQty(r.ytdInvoiceQty) },
            { key: "ya", label: "YTD achievement", cell: (r) => fmtPct(r.ytdAchievement) },
            { key: "p", label: `${prevName} invoiced (MT)`, cell: (r) => fmtQty(r.prevInvoiceQty) },
          ]}
        />
      </Card>
    </>
  );
}

// ---------------- Yearly · SSS ----------------
function SssYearly({ performance, fy, measure }: { performance: Performance; fy: number; measure: SssMeasure }) {
  const rows = useMemo(() => sssYearRows(performance), [performance]);
  const row = rows.find((item) => item.fy === fy) ?? rows[0]!;
  const ordered = [...rows].reverse();
  const qty = measure === "quantity";
  const series: ColumnSeries[] = qty
    ? [
        { key: "orders", label: "Secondary orders", values: ordered.map((r) => r.orderQty), colorVar: "--color-chart-1", kind: "bar" },
        { key: "leads", label: "Site leads (estimated need)", values: ordered.map((r) => r.leadQty), colorVar: "--color-chart-2", kind: "bar" },
        { key: "converted", label: "Converted site leads", values: ordered.map((r) => r.convertedQty), colorVar: "--color-chart-3", kind: "bar" },
      ]
    : [
        { key: "orders", label: "Secondary orders", values: ordered.map((r) => r.orders), colorVar: "--color-chart-1", kind: "bar" },
        { key: "leads", label: "Site leads", values: ordered.map((r) => r.leads), colorVar: "--color-chart-2", kind: "bar" },
        { key: "converted", label: "Converted site leads", values: ordered.map((r) => r.converted), colorVar: "--color-chart-3", kind: "bar" },
      ];
  const maxStatus = Math.max(0, ...row.statuses.map((item) => item.count));
  return (
    <>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5" data-testid="d360-kpis">
        <KpiTile icon={FileText} tint="blue" label={`Secondary orders · ${row.label}`} value={fmtCount(row.orders)} testid="d360-kpi-orders">
          <p className="text-caption text-ink-muted">{row.orderQty === null ? EMPTY : `${fmtQty(row.orderQty)} MT`} · {fmtMoney(row.orderValue)}</p>
        </KpiTile>
        <KpiTile icon={Users} tint="blue" label="Site leads" value={fmtCount(row.leads)} testid="d360-kpi-leads">
          <p className="text-caption text-ink-muted">{row.leadQty === null ? EMPTY : `${fmtQty(row.leadQty)} MT estimated`}</p>
        </KpiTile>
        <KpiTile icon={CircleCheck} tint="blue" label="Converted site leads" value={fmtCount(row.converted)} testid="d360-kpi-converted">
          <p className="text-caption text-ink-muted">{fmtPct(row.convertedPct)} of leads · {row.convertedQty === null ? EMPTY : `${fmtQty(row.convertedQty)} MT`}</p>
        </KpiTile>
        <GrowthTile value={qty ? row.growthOrderQty : row.growthOrders} current={row.current} what={qty ? "secondary quantity" : "secondary orders"} testid="d360-kpi-growth" />
        <GrowthTile value={row.growthLeads} current={row.current} what="site leads" testid="d360-kpi-growth-leads" />
      </div>
      <Card title="Secondary sales by financial year" subtitle={qty ? "Quantity in metric tonnes" : "Number of orders and leads"} testid="d360-sss-yearly-chart">
        <ColumnChart
          title={`Secondary orders, site leads and converted leads by financial year, ${qty ? "quantity in metric tonnes" : "count"}`}
          categories={ordered.map((r) => (r.current ? `${r.label} (to date)` : r.label))}
          series={series}
          unit={qty ? "MT" : "Count"}
          format={qty ? fmtQty : fmtCount}
          highlight={ordered.findIndex((r) => r.fy === fy)}
          highlightLabel="Selected year"
          emptyNote="No figures"
          categoryHeading="Financial year"
          testid="d360-chart-sss-yearly"
        />
      </Card>
      <Card title={`Site leads by status, ${row.label}`} subtitle="Leads created in the year, by their status now" testid="d360-sss-status">
        {row.statuses.length === 0 ? (
          <p className="text-label text-ink-muted">No site leads in this year.</p>
        ) : (
          <ul className="space-y-2" aria-label={`Site leads by status, ${row.label}`} data-testid="d360-status-list">
            {row.statuses.map((item) => (
              <li key={item.status} className="grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-3 text-label">
                <span className="truncate text-ink-muted" title={item.status}>
                  {item.status}
                </span>
                <span className="h-3 min-w-0" aria-hidden="true">
                  <span className="block h-3 rounded-r-[4px]" style={{ width: `${Math.max(2, (item.count / maxStatus) * 100)}%`, background: "var(--color-chart-2)" }} />
                </span>
                <span className="font-medium tabular-nums">{fmtCount(item.count)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="By financial year" subtitle="Converted % = converted ÷ site leads created. Growth against the previous year (the current year against the same months)." testid="d360-sss-yearly-table">
        <ReviewTable
          caption="Secondary sales by financial year"
          testid="d360-table-sss-yearly"
          rows={rows.map((r) => ({ ...r, key: String(r.fy), mark: r.fy === fy ? (r.current ? "selected · to date" : "selected") : r.current ? "to date" : null, highlight: r.fy === fy }))}
          columns={[
            { key: "fy", label: "Financial year", cell: (r) => r.label },
            { key: "o", label: "Secondary orders", cell: (r) => fmtCount(r.orders) },
            { key: "oq", label: "Secondary (MT)", cell: (r) => fmtQty(r.orderQty) },
            { key: "ov", label: "Secondary (₹)", cell: (r) => fmtMoney(r.orderValue) },
            { key: "go", label: "Growth (MT)", cell: (r) => fmtGrowth(r.growthOrderQty) },
            { key: "l", label: "Site leads", cell: (r) => fmtCount(r.leads) },
            { key: "c", label: "Converted", cell: (r) => fmtCount(r.converted) },
            { key: "cp", label: "Converted %", cell: (r) => fmtPct(r.convertedPct) },
            { key: "cq", label: "Converted (MT)", cell: (r) => fmtQty(r.convertedQty) },
            { key: "gl", label: "Lead growth", cell: (r) => fmtGrowth(r.growthLeads) },
          ]}
        />
      </Card>
    </>
  );
}

// ---------------- Monthly · SSS ----------------
function SssMonthly({ performance, fy, measure }: { performance: Performance; fy: number; measure: SssMeasure }) {
  const rows = useMemo(() => sssMonthRows(performance, fy), [performance, fy]);
  const qty = measure === "quantity";
  const current = fy === performance.currentFy;
  const last = current ? performance.monthIndex : 11;
  const ytd = rows[last]!;
  const prevName = fyName(fy - 1);
  const sumPrev = (pick: (r: (typeof rows)[number]) => number | null) => rows.slice(0, last + 1).reduce<number | null>((sum, r) => (pick(r) === null ? sum : (sum ?? 0) + pick(r)!), null);
  const ytdConverted = rows.slice(0, last + 1).reduce<number | null>((sum, r) => (r.converted === null ? sum : (sum ?? 0) + r.converted), null);
  const prevOrders = qty ? sumPrev((r) => r.prevOrderQty) : sumPrev((r) => r.prevOrders);
  const nowOrders = qty ? ytd.ytdOrderQty : ytd.ytdOrders;
  const orderGrowth = nowOrders === null || prevOrders === null || prevOrders <= 0 ? null : ((nowOrders - prevOrders) / prevOrders) * 100;
  const orderSeries: ColumnSeries[] = [
    { key: "orders", label: `Secondary orders, ${fyName(fy)}`, values: rows.map((r) => (qty ? r.orderQty : r.orders)), colorVar: "--color-chart-1", kind: "bar" },
    { key: "prev", label: `Secondary orders, ${prevName}`, values: rows.map((r) => (qty ? r.prevOrderQty : r.prevOrders)), colorVar: "--color-text-secondary", kind: "line", dashed: true },
  ];
  const leadSeries: ColumnSeries[] = [
    { key: "leads", label: qty ? "Site leads (estimated need)" : "Site leads", values: rows.map((r) => (qty ? r.leadQty : r.leads)), colorVar: "--color-chart-2", kind: "bar" },
    { key: "converted", label: "Converted", values: rows.map((r) => (qty ? r.convertedQty : r.converted)), colorVar: "--color-chart-3", kind: "bar" },
    { key: "prev", label: `Site leads, ${prevName}`, values: rows.map((r) => (qty ? r.prevLeadQty : r.prevLeads)), colorVar: "--color-text-secondary", kind: "line", dashed: true },
  ];
  return (
    <>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5" data-testid="d360-kpis">
        <KpiTile icon={FileText} tint="blue" label={`Secondary orders${current ? " to date" : ""}`} value={fmtCount(ytd.ytdOrders)} testid="d360-kpi-orders" />
        <KpiTile icon={BadgeIndianRupee} tint="blue" label={`Secondary quantity${current ? " to date" : ""}`} value={ytd.ytdOrderQty === null ? EMPTY : `${fmtQty(ytd.ytdOrderQty)} MT`} testid="d360-kpi-order-qty" />
        <KpiTile icon={Users} tint="blue" label={`Site leads${current ? " to date" : ""}`} value={fmtCount(ytd.ytdLeads)} testid="d360-kpi-leads" />
        <KpiTile icon={CircleCheck} tint="blue" label="Converted" value={fmtCount(ytdConverted)} testid="d360-kpi-converted">
          <p className="text-caption text-ink-muted">{ytd.ytdLeads ? fmtPct(ytdConverted === null ? null : (ytdConverted / ytd.ytdLeads) * 100) : EMPTY} of leads</p>
        </KpiTile>
        <GrowthTile value={orderGrowth} current={current} what={qty ? "secondary quantity" : "secondary orders"} testid="d360-kpi-growth" />
      </div>
      <Card title={`Secondary orders by month, ${fyName(fy)}`} subtitle={`${qty ? "Quantity in metric tonnes" : "Number of orders"}; the dashed line is ${prevName}${current ? "; months still to come are empty" : ""}.`} testid="d360-sss-monthly-orders">
        <ColumnChart
          title={`Secondary orders by month, ${fyName(fy)} against ${prevName}, ${qty ? "quantity in metric tonnes" : "count"}`}
          categories={rows.map((r) => r.label)}
          series={orderSeries}
          unit={qty ? "MT" : "Count"}
          format={qty ? fmtQty : fmtCount}
          highlight={current ? performance.monthIndex : null}
          highlightLabel="This month"
          testid="d360-chart-sss-orders"
        />
      </Card>
      <Card title={`Site leads by month, ${fyName(fy)}`} subtitle={`${qty ? "Estimated and converted steel need in metric tonnes" : "Leads created and how many of them are converted"}; the dashed line is ${prevName}.`} testid="d360-sss-monthly-leads">
        <ColumnChart
          title={`Site leads and converted leads by month, ${fyName(fy)} against ${prevName}, ${qty ? "quantity in metric tonnes" : "count"}`}
          categories={rows.map((r) => r.label)}
          series={leadSeries}
          unit={qty ? "MT" : "Count"}
          format={qty ? fmtQty : fmtCount}
          highlight={current ? performance.monthIndex : null}
          highlightLabel="This month"
          testid="d360-chart-sss-leads"
        />
      </Card>
      <Card title={`By month, ${fyName(fy)}`} subtitle="Each month and the running total from April (YTD)." testid="d360-sss-monthly-table">
        <ReviewTable
          caption={`Secondary sales by month, ${fyName(fy)}`}
          testid="d360-table-sss-monthly"
          rows={rows.map((r) => ({ ...r, key: r.label, mark: r.current ? "this month" : null, highlight: r.current, muted: r.future }))}
          columns={[
            { key: "m", label: "Month", cell: (r) => r.label },
            { key: "o", label: "Secondary orders", cell: (r) => fmtCount(r.orders) },
            { key: "oq", label: "Secondary (MT)", cell: (r) => fmtQty(r.orderQty) },
            { key: "ov", label: "Secondary (₹)", cell: (r) => fmtMoney(r.orderValue) },
            { key: "po", label: `${prevName} (MT)`, cell: (r) => fmtQty(r.prevOrderQty) },
            { key: "yo", label: "YTD secondary (MT)", cell: (r) => fmtQty(r.ytdOrderQty) },
            { key: "l", label: "Site leads", cell: (r) => fmtCount(r.leads) },
            { key: "c", label: "Converted", cell: (r) => fmtCount(r.converted) },
            { key: "cp", label: "Converted %", cell: (r) => fmtPct(r.convertedPct) },
            { key: "pl", label: `${prevName} leads`, cell: (r) => fmtCount(r.prevLeads) },
            { key: "yl", label: "YTD site leads", cell: (r) => fmtCount(r.ytdLeads) },
          ]}
        />
      </Card>
    </>
  );
}
