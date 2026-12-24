"use client";

import { ColumnChart } from "@/features/dealer360/performance/ColumnChart";
import { fmtQty, fyName, salesMonthRows } from "@/features/dealer360/performance/model";
import type { Performance } from "@/server/salesforce/dealer360";

// v1.126.0 (D-755): the Overview's Dealer Performance chart, quantity only:
// this year's Target and Actual by month and last year's Actual as a dashed
// line. A client component (the chart's formatter is a function).
export function OverviewChart({ sales }: { sales: Performance }) {
  const rows = salesMonthRows(sales, sales.currentFy);
  const thisFy = fyName(sales.currentFy);
  const prevFy = fyName(sales.currentFy - 1);
  return (
    <ColumnChart
      title={`Target and actual by month, ${thisFy}, with ${prevFy} actual, metric tonnes`}
      categories={rows.map((row) => row.label)}
      series={[
        { key: "target", label: "Target", values: rows.map((row) => row.target), colorVar: "--color-chart-1", kind: "bar" },
        { key: "actual", label: `Actual, ${thisFy}`, values: rows.map((row) => row.actual), colorVar: "--color-chart-2", kind: "bar" },
        { key: "prev", label: `Actual, ${prevFy}`, values: rows.map((row) => row.prevActual), colorVar: "--color-text-secondary", kind: "line", dashed: true },
      ]}
      unit="MT"
      format={fmtQty}
      highlight={sales.monthIndex}
      highlightLabel="This month"
      testid="dealer360-chart"
    />
  );
}
