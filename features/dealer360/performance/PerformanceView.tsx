"use client";

import { useEffect, useMemo, useState } from "react";
import { CalendarRange, CircleCheck, FileText, Gauge, Printer, Target, TrendingUp, Users } from "lucide-react";
import { KpiTile } from "@/features/analytics/kpi/KpiTile";
import { formatDateTime } from "@/lib/format/date";
import { ColumnChart, type ColumnSeries } from "@/features/dealer360/performance/ColumnChart";
import { Growth } from "@/features/dealer360/Growth";
import { D360Card as Card, ReviewTable } from "@/features/dealer360/ui";
import { EMPTY, fmtCount, fmtMt, fmtPct, fmtQty, fyName, salesMonthRows, salesYearRows, sssMonthRows, sssYearRows } from "@/features/dealer360/performance/model";
import type { Performance } from "@/server/salesforce/dealer360";
import type { SourceFigures } from "@/server/salesforce/dealer360-performance-math";

// v1.123.0 (D-728..D-734), v1.126.0 (D-755, D-758): the Yearly Performance and
// Monthly Performance tabs of a dealer's account. QUANTITY ONLY (owner, 24 Dec
// 2026): Target (Dealer Targets) vs Actual (invoices mapped to a Dealer Target,
// Total Line Items Quantity), achievement %, growth against the previous year
// (green ▲ / red ▼), and the secondary orders (required vs converted MT) with
// site leads. A financial-year selector scopes everything below it (kept in the
// address as ?fy=); every figure is for the account selector's choice (Self,
// All or one sub-account). Print / Save as PDF prints the tab with a header.
type View = "yearly" | "monthly";

const SOURCE_NAME: Record<SourceFigures["key"], string> = {
  targets: "Dealer Targets",
  invoices: "Invoices (Actual)",
  secondary: "Secondary Orders",
  leads: "Site Leads",
};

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

const TITLE: Record<View, string> = { yearly: "Yearly Performance", monthly: "Monthly Performance" };

export function PerformanceView({
  view,
  performance,
  dealer,
  selection,
  fetchedAt,
  initialFy,
}: {
  view: View;
  performance: { sales: Performance; sss: Performance };
  dealer: { name: string; code: string | null };
  selection: string; // "Self", "All (n accounts)" or the sub-account's name
  fetchedAt: string;
  initialFy: number;
}) {
  const years = useMemo(() => [...new Set([...performance.sales.years, ...performance.sss.years])].sort((a, b) => b - a), [performance]);
  const currentFy = performance.sales.currentFy;
  const [fy, setFy] = useState(years.includes(initialFy) ? initialFy : currentFy);
  const [printedAt, setPrintedAt] = useState<string | null>(null);

  // Keep the year in the address (shareable), without a reload.
  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("view", view);
    if (fy === currentFy) url.searchParams.delete("fy");
    else url.searchParams.set("fy", String(fy));
    url.searchParams.delete("fresh");
    url.searchParams.delete("measure"); // v1.123.0's measure switch is gone (quantity only)
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, [fy, view, currentFy]);

  useEffect(() => {
    const before = () => setPrintedAt(new Date().toISOString());
    window.addEventListener("beforeprint", before);
    return () => window.removeEventListener("beforeprint", before);
  }, []);

  const print = () => {
    setPrintedAt(new Date().toISOString());
    window.setTimeout(() => window.print(), 0);
  };
  const sources = [...performance.sales.sources, ...performance.sss.sources];

  return (
    <div className="d360-print-root" data-testid={`dealer360-view-${view}`}>
      {/* Only on paper / PDF: who, which year, when, and where the figures come from. */}
      <div className="d360-print-header mb-4 hidden border-b border-line pb-3" data-testid="d360-print-header">
        <p className="text-caption text-ink-muted">ARS CMS · Dealer 360 · {TITLE[view]}</p>
        <p className="text-section font-semibold">{dealer.name}</p>
        <p className="text-label">
          Customer code: {dealer.code ?? EMPTY} · Accounts: {selection} · {fyName(fy)} (April–March) · Quantity (MT)
        </p>
        <p className="text-caption text-ink-muted">
          Generated {formatDateTime(printedAt ?? new Date().toISOString())} · Data from Salesforce, last updated {formatDateTime(fetchedAt)}
        </p>
      </div>

      <div className="d360-noprint mb-4 flex flex-wrap items-center gap-x-5 gap-y-3" data-testid="d360-filters">
        <label className="flex items-center gap-2 text-label">
          <span className="text-ink-muted">Financial year</span>
          <select className="field-input field-compact w-auto" value={fy} onChange={(event) => setFy(Number(event.target.value))} data-testid="d360-fy">
            {years.map((year) => (
              <option key={year} value={year}>
                {fyName(year)}
                {year === currentFy ? " (current)" : ""}
              </option>
            ))}
          </select>
        </label>
        <span className="text-label text-ink-muted" data-testid="d360-unit">
          Quantity in metric tonnes (MT)
        </span>
        <button type="button" onClick={print} className="btn-secondary ml-auto inline-flex items-center gap-1.5" data-testid="d360-print">
          <Printer aria-hidden="true" className="h-4 w-4" />
          Print / Save as PDF
        </button>
      </div>

      <SourceNotices sources={sources} />

      {view === "yearly" ? <Yearly performance={performance} fy={fy} /> : <Monthly performance={performance} fy={fy} />}

      <p className="mt-2 text-caption text-ink-muted" data-testid="d360-basis">
        Financial year April–March (India time). Figures are added up in Salesforce and read live; nothing is stored in ARS. Target = Dealer Targets (Target), by start date, drafts left out. Actual = invoices mapped to one of the selected account&apos;s Dealer Targets, Total Line Items Quantity, by invoice date, cancelled left out. Achievement = actual ÷ target. Average monthly sales = actual of the year&apos;s whole months ÷ their number (the month running now isn&apos;t counted). Growth compares the previous year (for the current year, the same months); ▲ green = up, ▼ red = down, — = no previous-year figure. Secondary orders = orders placed with the selected account(s) (not draft, cancelled, dealer-rejected or lost), by order date: required = Quantity in MT, converted = Conversion Quantity.
      </p>
    </div>
  );
}

function AchievementTile({ value, label, note, testid }: { value: number | null; label: string; note: string; testid: string }) {
  const met = value !== null && value >= 100;
  return (
    <KpiTile icon={Gauge} tint={met ? "green" : "blue"} label={label} value={fmtPct(value)} testid={testid}>
      <p className={`text-caption ${met ? "font-medium text-success-600" : "text-ink-muted"}`}>{value === null ? "Needs a target and an actual" : met ? `✓ Target met · ${note}` : note}</p>
    </KpiTile>
  );
}
function GrowthTile({ value, current, what, testid }: { value: number | null; current: boolean; what: string; testid: string }) {
  const tint = value === null ? "blue" : value > 0 ? "green" : value < 0 ? "red" : "blue";
  return (
    <KpiTile icon={TrendingUp} tint={tint} label="Growth vs previous year" value={<Growth value={value} testid={`${testid}-value`} />} testid={testid}>
      <p className="text-caption text-ink-muted">{value === null ? "No previous-year figure" : `${what}${current ? ", same months last year" : ""}`}</p>
    </KpiTile>
  );
}

// ---------------- Yearly ----------------
function Yearly({ performance, fy }: { performance: { sales: Performance; sss: Performance }; fy: number }) {
  const sales = useMemo(() => salesYearRows(performance.sales), [performance.sales]);
  const sss = useMemo(() => sssYearRows(performance.sss), [performance.sss]);
  const row = sales.find((item) => item.fy === fy) ?? sales[0]!;
  const srow = sss.find((item) => item.fy === fy) ?? sss[0]!;
  const ordered = [...sales].reverse(); // oldest first, left to right
  const sOrdered = [...sss].reverse();
  const salesSeries: ColumnSeries[] = [
    { key: "target", label: "Target", values: ordered.map((r) => r.target), colorVar: "--color-chart-1", kind: "bar" },
    { key: "actual", label: "Actual", values: ordered.map((r) => r.actual), colorVar: "--color-chart-2", kind: "bar" },
  ];
  const sssSeries: ColumnSeries[] = [
    { key: "required", label: "Required", values: sOrdered.map((r) => r.required), colorVar: "--color-chart-1", kind: "bar" },
    { key: "converted", label: "Converted", values: sOrdered.map((r) => r.converted), colorVar: "--color-chart-2", kind: "bar" },
  ];
  const maxStatus = Math.max(0, ...srow.statuses.map((item) => item.count));
  return (
    <>
      <h2 className="mb-3 text-section font-semibold">Sales: Target vs Actual</h2>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5" data-testid="d360-kpis">
        <KpiTile icon={Target} tint="blue" label={`Target · ${row.label}`} value={fmtMt(row.target)} testid="d360-kpi-target" />
        <KpiTile icon={FileText} tint="blue" label={`Actual${row.current ? " to date" : ""}`} value={fmtMt(row.actual)} testid="d360-kpi-actual">
          <p className="text-caption text-ink-muted">{fmtCount(row.invoices)} invoices</p>
        </KpiTile>
        <AchievementTile value={row.achievement} label="Achievement" note="Actual ÷ target" testid="d360-kpi-achievement" />
        <KpiTile icon={CalendarRange} tint="blue" label="Average monthly sales" value={fmtMt(row.averageMonthly)} testid="d360-kpi-average">
          <p className="text-caption text-ink-muted">{row.wholeMonths ? `Over ${row.wholeMonths} whole month${row.wholeMonths === 1 ? "" : "s"}` : "No whole month yet"}</p>
        </KpiTile>
        <GrowthTile value={row.growth} current={row.current} what="Actual quantity" testid="d360-kpi-growth" />
      </div>
      <Card title="Target vs Actual by financial year" subtitle="Quantity in metric tonnes" testid="d360-yearly-chart">
        <ColumnChart
          title="Target and actual by financial year, quantity in metric tonnes"
          categories={ordered.map((r) => (r.current ? `${r.label} (to date)` : r.label))}
          series={salesSeries}
          unit="MT"
          format={fmtQty}
          highlight={ordered.findIndex((r) => r.fy === fy)}
          highlightLabel="Selected year"
          emptyNote="No figures"
          categoryHeading="Financial year"
          testid="d360-chart-yearly"
        />
      </Card>
      <Card title="By financial year" subtitle="Achievement = actual ÷ target. Growth = actual against the previous year (the current year against the same months)." testid="d360-yearly-table">
        <ReviewTable
          caption="Target vs actual by financial year"
          testid="d360-table-yearly"
          rows={sales.map((r) => ({ ...r, key: String(r.fy), mark: r.fy === fy ? (r.current ? "selected · to date" : "selected") : r.current ? "to date" : null, highlight: r.fy === fy }))}
          columns={[
            { key: "fy", label: "Financial year", cell: (r) => r.label },
            { key: "t", label: "Target (MT)", cell: (r) => fmtQty(r.target) },
            { key: "a", label: "Actual (MT)", cell: (r) => fmtQty(r.actual) },
            { key: "ach", label: "Achievement", cell: (r) => fmtPct(r.achievement) },
            { key: "avg", label: "Avg monthly (MT)", cell: (r) => fmtQty(r.averageMonthly) },
            { key: "p", label: "Previous year (MT)", cell: (r) => fmtQty(r.previousActual) },
            { key: "g", label: "Growth", cell: (r) => (r.growth === null ? EMPTY : "growth"), node: (r) => <Growth value={r.growth} /> },
          ]}
        />
      </Card>

      <h2 className="mb-3 mt-6 text-section font-semibold">Secondary sales</h2>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5" data-testid="d360-sss-kpis">
        <KpiTile icon={FileText} tint="blue" label={`Secondary orders · ${srow.label}`} value={fmtCount(srow.orders)} testid="d360-kpi-orders">
          <p className="text-caption text-ink-muted">Required {fmtMt(srow.required)}</p>
        </KpiTile>
        <KpiTile icon={CircleCheck} tint="blue" label="Converted" value={fmtMt(srow.converted)} testid="d360-kpi-converted">
          <p className="text-caption text-ink-muted">{fmtPct(srow.conversionPct)} of required</p>
        </KpiTile>
        <KpiTile icon={Users} tint="blue" label="Site leads" value={fmtCount(srow.leads)} testid="d360-kpi-leads">
          <p className="text-caption text-ink-muted">{fmtCount(srow.convertedLeads)} converted ({fmtPct(srow.convertedLeadsPct)})</p>
        </KpiTile>
        <GrowthTile value={srow.growthRequired} current={srow.current} what="Required quantity" testid="d360-kpi-growth-sss" />
        <GrowthTile value={srow.growthLeads} current={srow.current} what="Site leads" testid="d360-kpi-growth-leads" />
      </div>
      <Card title="Secondary orders by financial year" subtitle="Required and converted quantity in metric tonnes" testid="d360-sss-yearly-chart">
        <ColumnChart
          title="Secondary orders' required and converted quantity by financial year, metric tonnes"
          categories={sOrdered.map((r) => (r.current ? `${r.label} (to date)` : r.label))}
          series={sssSeries}
          unit="MT"
          format={fmtQty}
          highlight={sOrdered.findIndex((r) => r.fy === fy)}
          highlightLabel="Selected year"
          emptyNote="No figures"
          categoryHeading="Financial year"
          testid="d360-chart-sss-yearly"
        />
      </Card>
      <Card title={`Site leads by status, ${srow.label}`} subtitle="Leads created in the year, by their status now (the statuses Salesforce has)" testid="d360-sss-status">
        {srow.statuses.length === 0 ? (
          <p className="text-label text-ink-muted">No site leads in this year.</p>
        ) : (
          <ul className="space-y-2" aria-label={`Site leads by status, ${srow.label}`} data-testid="d360-status-list">
            {srow.statuses.map((item) => (
              <li key={item.status} className="grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-3 text-label">
                <span className="truncate text-ink-muted" title={item.status}>
                  {item.status}
                </span>
                <span className="h-3 min-w-0" aria-hidden="true">
                  <span className="block h-3 rounded-r-[4px]" style={{ width: `${Math.max(2, (item.count / maxStatus) * 100)}%`, background: "var(--color-chart-1)" }} />
                </span>
                <span className="font-medium tabular-nums">{fmtCount(item.count)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Secondary sales by financial year" subtitle="Conversion = converted ÷ required. Growth against the previous year (the current year against the same months)." testid="d360-sss-yearly-table">
        <ReviewTable
          caption="Secondary sales by financial year"
          testid="d360-table-sss-yearly"
          rows={sss.map((r) => ({ ...r, key: String(r.fy), mark: r.fy === fy ? (r.current ? "selected · to date" : "selected") : r.current ? "to date" : null, highlight: r.fy === fy }))}
          columns={[
            { key: "fy", label: "Financial year", cell: (r) => r.label },
            { key: "o", label: "Secondary orders", cell: (r) => fmtCount(r.orders) },
            { key: "rq", label: "Required (MT)", cell: (r) => fmtQty(r.required) },
            { key: "cv", label: "Converted (MT)", cell: (r) => fmtQty(r.converted) },
            { key: "cp", label: "Conversion", cell: (r) => fmtPct(r.conversionPct) },
            { key: "g", label: "Growth (required)", cell: (r) => (r.growthRequired === null ? EMPTY : "growth"), node: (r) => <Growth value={r.growthRequired} /> },
            { key: "l", label: "Site leads", cell: (r) => fmtCount(r.leads) },
            { key: "cl", label: "Converted leads", cell: (r) => fmtCount(r.convertedLeads) },
            { key: "lq", label: "Leads' need (MT)", cell: (r) => fmtQty(r.leadQty) },
          ]}
        />
      </Card>
    </>
  );
}

// ---------------- Monthly ----------------
function Monthly({ performance, fy }: { performance: { sales: Performance; sss: Performance }; fy: number }) {
  const rows = useMemo(() => salesMonthRows(performance.sales, fy), [performance.sales, fy]);
  const srows = useMemo(() => sssMonthRows(performance.sss, fy), [performance.sss, fy]);
  const current = fy === performance.sales.currentFy;
  const last = current ? performance.sales.monthIndex : 11;
  const ytd = rows[last]!;
  const sytd = srows[last]!;
  const prevName = fyName(fy - 1);
  const salesSeries: ColumnSeries[] = [
    { key: "target", label: "Target", values: rows.map((r) => r.target), colorVar: "--color-chart-1", kind: "bar" },
    { key: "actual", label: `Actual, ${fyName(fy)}`, values: rows.map((r) => r.actual), colorVar: "--color-chart-2", kind: "bar" },
    { key: "prev", label: `Actual, ${prevName}`, values: rows.map((r) => r.prevActual), colorVar: "--color-text-secondary", kind: "line", dashed: true },
  ];
  const sssSeries: ColumnSeries[] = [
    { key: "required", label: "Required", values: srows.map((r) => r.required), colorVar: "--color-chart-1", kind: "bar" },
    { key: "converted", label: "Converted", values: srows.map((r) => r.converted), colorVar: "--color-chart-2", kind: "bar" },
    { key: "prev", label: `Required, ${prevName}`, values: srows.map((r) => r.prevRequired), colorVar: "--color-text-secondary", kind: "line", dashed: true },
  ];
  return (
    <>
      <h2 className="mb-3 text-section font-semibold">Sales: Target vs Actual, month by month</h2>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="d360-kpis">
        <KpiTile icon={Target} tint="blue" label={`Target${current ? " to date" : ""}`} value={fmtMt(ytd.ytdTarget)} testid="d360-kpi-target" />
        <KpiTile icon={FileText} tint="blue" label={`Actual${current ? " to date" : ""}`} value={fmtMt(ytd.ytdActual)} testid="d360-kpi-actual" />
        <AchievementTile value={ytd.ytdAchievement} label={current ? "Achievement to date" : "Achievement"} note="Actual ÷ target, cumulative" testid="d360-kpi-achievement" />
        <GrowthTile value={ytd.ytdGrowth} current={current} what="Actual quantity" testid="d360-kpi-growth" />
      </div>
      <Card title={`Target vs Actual by month, ${fyName(fy)}`} subtitle={`Quantity in metric tonnes; the dashed line is ${prevName}'s actual${current ? "; months still to come are empty" : ""}.`} testid="d360-monthly-chart">
        <ColumnChart
          title={`Target and actual by month, ${fyName(fy)}, with ${prevName} actual, metric tonnes`}
          categories={rows.map((r) => r.label)}
          series={salesSeries}
          unit="MT"
          format={fmtQty}
          highlight={current ? performance.sales.monthIndex : null}
          highlightLabel="This month"
          testid="d360-chart-monthly"
        />
      </Card>
      <Card title={`By month, ${fyName(fy)}`} subtitle={`Each month and the running total from April (YTD). Growth = the month against the same month of ${prevName}.`} testid="d360-monthly-table">
        <ReviewTable
          caption={`Target vs actual by month, ${fyName(fy)}`}
          testid="d360-table-monthly"
          rows={rows.map((r) => ({ ...r, key: r.label, mark: r.current ? "this month" : null, highlight: r.current, muted: r.future }))}
          columns={[
            { key: "m", label: "Month", cell: (r) => r.label },
            { key: "t", label: "Target (MT)", cell: (r) => fmtQty(r.target) },
            { key: "a", label: "Actual (MT)", cell: (r) => fmtQty(r.actual) },
            { key: "ach", label: "Achievement", cell: (r) => fmtPct(r.achievement) },
            { key: "p", label: `${prevName} (MT)`, cell: (r) => fmtQty(r.prevActual) },
            { key: "g", label: "Growth", cell: (r) => (r.growth === null ? EMPTY : "growth"), node: (r) => <Growth value={r.growth} /> },
            { key: "yt", label: "YTD target (MT)", cell: (r) => fmtQty(r.ytdTarget) },
            { key: "ya", label: "YTD actual (MT)", cell: (r) => fmtQty(r.ytdActual) },
            { key: "yach", label: "YTD achievement", cell: (r) => fmtPct(r.ytdAchievement) },
          ]}
        />
      </Card>

      <h2 className="mb-3 mt-6 text-section font-semibold">Secondary sales, month by month</h2>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="d360-sss-kpis">
        <KpiTile icon={FileText} tint="blue" label={`Required${current ? " to date" : ""}`} value={fmtMt(sytd.ytdRequired)} testid="d360-kpi-required" />
        <KpiTile icon={CircleCheck} tint="blue" label={`Converted${current ? " to date" : ""}`} value={fmtMt(sytd.ytdConverted)} testid="d360-kpi-converted" />
        <KpiTile icon={Gauge} tint="blue" label="Conversion" value={fmtPct(sytd.ytdRequired && sytd.ytdConverted !== null ? (sytd.ytdConverted / sytd.ytdRequired) * 100 : null)} testid="d360-kpi-conversion">
          <p className="text-caption text-ink-muted">Converted ÷ required</p>
        </KpiTile>
        <KpiTile icon={Users} tint="blue" label={`Site leads${current ? " to date" : ""}`} value={fmtCount(srows.slice(0, last + 1).reduce<number>((sum, r) => sum + (r.leads ?? 0), 0))} testid="d360-kpi-leads" />
      </div>
      <Card title={`Secondary orders by month, ${fyName(fy)}`} subtitle={`Required and converted quantity in metric tonnes; the dashed line is ${prevName}'s required quantity.`} testid="d360-sss-monthly-chart">
        <ColumnChart
          title={`Secondary orders' required and converted quantity by month, ${fyName(fy)}, with ${prevName} required, metric tonnes`}
          categories={srows.map((r) => r.label)}
          series={sssSeries}
          unit="MT"
          format={fmtQty}
          highlight={current ? performance.sss.monthIndex : null}
          highlightLabel="This month"
          testid="d360-chart-sss-monthly"
        />
      </Card>
      <Card title={`Secondary sales by month, ${fyName(fy)}`} subtitle="Each month and the running total from April (YTD)." testid="d360-sss-monthly-table">
        <ReviewTable
          caption={`Secondary sales by month, ${fyName(fy)}`}
          testid="d360-table-sss-monthly"
          rows={srows.map((r) => ({ ...r, key: r.label, mark: r.current ? "this month" : null, highlight: r.current, muted: r.future }))}
          columns={[
            { key: "m", label: "Month", cell: (r) => r.label },
            { key: "o", label: "Orders", cell: (r) => fmtCount(r.orders) },
            { key: "rq", label: "Required (MT)", cell: (r) => fmtQty(r.required) },
            { key: "cv", label: "Converted (MT)", cell: (r) => fmtQty(r.converted) },
            { key: "p", label: `${prevName} required (MT)`, cell: (r) => fmtQty(r.prevRequired) },
            { key: "g", label: "Growth", cell: (r) => (r.growthRequired === null ? EMPTY : "growth"), node: (r) => <Growth value={r.growthRequired} /> },
            { key: "l", label: "Site leads", cell: (r) => fmtCount(r.leads) },
            { key: "cl", label: "Converted leads", cell: (r) => fmtCount(r.convertedLeads) },
            { key: "yr", label: "YTD required (MT)", cell: (r) => fmtQty(r.ytdRequired) },
            { key: "yc", label: "YTD converted (MT)", cell: (r) => fmtQty(r.ytdConverted) },
          ]}
        />
      </Card>
    </>
  );
}
