import { AlertTriangle, Archive, Boxes, CalendarClock, FileWarning, IndianRupee, Landmark, PackageCheck, SearchX, TrendingDown, UserCheck, Wrench } from "lucide-react";
import { KpiTile } from "@/features/analytics/kpi/KpiTile";
import { ChartFrame } from "@/features/analytics/charts/ChartFrame";
import { Donut, GroupedBars } from "@/features/analytics/charts/Composition";
import { BarList } from "@/features/analytics/Charts";
import { CONDITION_LABEL, inr } from "@/features/assets/AssetParts";
import { rupees } from "@/features/assets/dashboard/buckets";
import { formatMonth } from "@/lib/format/date";
import type { AssetDashboard } from "@/server/assets/dashboard";

// v1.128.0 (spec §15): the IT Assets dashboard: KPI tiles (each opens the
// register filtered to the records behind it) and the charts, drawn with the
// app's own chart set (hand-built SVG; legends, tooltips and "Show as a
// table" included). Money charts and tiles exist only when the server sent
// them (financial viewers).
const REGISTER = "/users/it-assets/register";
const CONDITION_COLOR: Record<string, string> = { NEW: "--color-chart-1", GOOD: "--color-success-600", FAIR: "--color-chart-3", POOR: "--color-warning-600", DAMAGED: "--color-error-600" };
const count = (value: number) => value.toLocaleString("en-IN");

export function DashboardView({ data }: { data: AssetDashboard }) {
  const s = (status: string) => data.byStatus[status] ?? 0;
  const monthLabels = data.months.map((month) => formatMonth(`${month}-01`, { year: "2-digit", empty: month }));
  const finance = data.finance;
  const conditionTotal = data.conditions.reduce((sum, row) => sum + row.count, 0);
  return (
    <div className="space-y-section">
      <section aria-label="Key figures" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4" data-testid="asset-kpis">
        <KpiTile icon={Boxes} tint="blue" label="Total assets" value={count(data.total)} href={REGISTER} note={data.drafts ? `${data.drafts} draft${data.drafts === 1 ? "" : "s"} not counted` : "Registered, not disposed"} testid="kpi-total" />
        <KpiTile icon={UserCheck} tint="blue" label="Allocated" value={count(s("ALLOCATED"))} href={`${REGISTER}?status=ALLOCATED`} testid="kpi-allocated" />
        <KpiTile icon={PackageCheck} tint="green" label="Available" value={count(s("AVAILABLE"))} href={`${REGISTER}?status=AVAILABLE`} testid="kpi-available" />
        <KpiTile icon={Wrench} tint="amber" label="Under maintenance" value={count(s("UNDER_REPAIR"))} href={`${REGISTER}?status=UNDER_REPAIR`} testid="kpi-repair" />
        <KpiTile icon={AlertTriangle} tint="red" label="Damaged" value={count(s("DAMAGED"))} href={`${REGISTER}?status=DAMAGED`} testid="kpi-damaged" />
        <KpiTile icon={SearchX} tint="red" label="Missing" value={count(s("MISSING"))} href={`${REGISTER}?status=MISSING`} testid="kpi-missing" />
        <KpiTile icon={Archive} tint="amber" label="Retired" value={count(s("RETIRED"))} href={`${REGISTER}?status=RETIRED`} note="Waiting for disposal" testid="kpi-retired" />
        <KpiTile icon={CalendarClock} tint="amber" label="Warranty expiring" value={count(data.warrantyExpiring)} href={`${REGISTER}?warranty=EXPIRING&sortBy=warranty&dir=asc`} note={`In the next ${data.warrantyDays} days`} testid="kpi-warranty" />
        <KpiTile icon={FileWarning} tint="amber" label="AMC expiring" value={count(data.amcExpiring)} href="/users/it-assets/contracts" note={`Contracts ending in the next ${data.amcDays} days`} testid="kpi-amc" />
        {data.unverified > 0 && <KpiTile icon={AlertTriangle} tint="amber" label="Not verified" value={count(data.unverified)} href={`${REGISTER}?unverified=1`} note="Imported without a verified holder or location" testid="kpi-unverified" />}
        {finance && (
          <>
            <KpiTile icon={IndianRupee} tint="blue" label="Purchase value" value={inr(finance.purchaseValue)} href={`${REGISTER}?sortBy=purchased&dir=desc`} testid="kpi-purchase-value" />
            <KpiTile icon={TrendingDown} tint="blue" label="Accumulated depreciation" value={inr(finance.accumulatedDep)} href="/users/it-assets/finance" note="From approved (locked) periods" testid="kpi-accumulated" />
            <KpiTile icon={Landmark} tint="green" label="Net book value" value={inr(finance.netBookValue)} href="/users/it-assets/finance" testid="kpi-nbv" />
          </>
        )}
      </section>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <ChartFrame title="Assets bought by month" note="Registered assets by purchase date, the last twelve months (India time)." testid="chart-purchases">
          <GroupedBars title="Assets bought by month" labels={monthLabels} series={[{ key: "count", label: "Assets bought", colorVar: "--color-chart-1" }]} values={{ count: data.purchasedCount }} empty="No purchases recorded in these twelve months." />
        </ChartFrame>
        {finance && (
          <ChartFrame title="Purchase value by month (₹)" note="Purchase cost of the assets bought each month, in whole rupees." testid="chart-purchase-value">
            <GroupedBars title="Purchase value by month in rupees" labels={monthLabels} series={[{ key: "value", label: "Purchase value (₹)", colorVar: "--color-chart-2" }]} values={{ value: finance.purchasedValue.map(rupees) }} empty="No purchase values recorded in these twelve months." />
          </ChartFrame>
        )}
        <BarList title="Assets by category" rows={data.categories.map((row) => ({ label: row.label, value: row.count, href: row.id ? `${REGISTER}?category=${row.id}` : undefined }))} empty="No assets registered yet." />
        <BarList title="Assets by department" rows={data.departments.map((row) => ({ label: row.label, value: row.count, href: row.id ? `${REGISTER}?department=${row.id}` : undefined }))} empty="No assets registered yet." />
        <BarList title="Assets by location" rows={data.locations.map((row) => ({ label: row.label, value: row.count, href: row.id ? `${REGISTER}?location=${row.id}` : undefined }))} empty="No assets registered yet." />
        <BarList title="Age (from the purchase date)" rows={data.ageing.filter((row) => row.count > 0 || row.key !== "unknown").map((row) => ({ label: row.label, value: row.count }))} empty="No assets registered yet." />
        <ChartFrame title="Condition" note="The condition recorded at the last registration, return or inspection." state={conditionTotal ? { kind: "ready" } : { kind: "empty", text: "No assets registered yet." }} testid="chart-condition">
          <Donut title="Assets by condition" centerLabel="Assets" slices={data.conditions.map((row) => ({ key: row.key, label: CONDITION_LABEL[row.key] ?? row.key, value: row.count, colorVar: CONDITION_COLOR[row.key] ?? "--color-chart-4" }))} />
        </ChartFrame>
        {finance && (
          <ChartFrame title="Maintenance cost by month (₹)" note="Cost of repairs and servicing by the month they closed (open ones by the month opened); cancelled ones are left out." testid="chart-maintenance-cost">
            <GroupedBars title="Maintenance cost by month in rupees" labels={monthLabels} series={[{ key: "cost", label: "Maintenance cost (₹)", colorVar: "--color-chart-3" }]} values={{ cost: finance.maintenanceCost.map(rupees) }} empty="No maintenance costs in these twelve months." />
          </ChartFrame>
        )}
        {finance && (
          <ChartFrame title="Depreciation by month (₹)" note="The total charge of each approved (locked) month. A month not yet approved shows no bar." testid="chart-depreciation">
            <GroupedBars title="Depreciation charge by month in rupees" labels={monthLabels} series={[{ key: "charge", label: "Depreciation (₹)", colorVar: "--color-chart-5" }]} values={{ charge: finance.depreciationCharge.map((value) => rupees(value)) }} empty="No approved depreciation months yet." />
          </ChartFrame>
        )}
      </div>
    </div>
  );
}
