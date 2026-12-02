import type { QuerySpec } from "@/server/analytics/core/query";
import type { Period } from "@/server/analytics/periods";
import { comparisonPeriod } from "@/server/analytics/periods";
import { FORECAST_MIN_MONTHS, forecastNext } from "@/server/analytics/center";

// v1.106.0 (D-600..D-603; owner's Analytics brief §7 "09 Trends & Forecasts",
// Stage 1 audit §3 09 and §8 "v1.106.0"): the Trends & Forecasts module's
// address on the shared filter engine, and its pure rules. Three pages (tabs):
// Historical Performance, Comparative Analysis and Forecasting. Trends works
// out no figure of its own: every monthly value is the module's own trend
// loader (through Executive's loadMonthly, the same loaders Executive Trends
// uses) and every comparison is the module's own overview for each period.
// The forecast is the Analytics Center's existing 12-month straight line
// (forecastNext, unchanged: the documented baseline), never machine learning.
export const TRENDS_TAB_KEYS = ["historical", "comparative", "forecast"] as const;
export type TrendsTab = (typeof TRENDS_TAB_KEYS)[number];
export const TRENDS_TABS: { key: TrendsTab; label: string }[] = [
  { key: "historical", label: "Historical Performance" },
  { key: "comparative", label: "Comparative Analysis" },
  { key: "forecast", label: "Forecasting" },
];

// How far back the history goes (owner: 12 / 24 / 36 months, only where data exists).
export const HISTORY_LENGTHS = ["12", "24", "36"] as const;
export type HistoryLength = (typeof HISTORY_LENGTHS)[number];

// What Comparative Analysis compares (D-601).
export const COMPARE_BASES = ["period", "month", "quarter", "fy"] as const;
export type CompareBasis = (typeof COMPARE_BASES)[number];
export const COMPARE_BASIS_LABEL: Record<CompareBasis, string> = {
  period: "The period chosen, against its comparison",
  month: "Last month against the month before",
  quarter: "Last quarter against the quarter before",
  fy: "This financial year to date against the same dates last year",
};

// Department trends: which count per department and month.
export const DEPARTMENT_MEASURES = ["tasks_created", "tasks_completed", "requests_raised", "requests_completed"] as const;
export type DepartmentMeasure = (typeof DEPARTMENT_MEASURES)[number];
export const DEPARTMENT_MEASURE_LABEL: Record<DepartmentMeasure, string> = {
  tasks_created: "Tasks created (assignee's department)",
  tasks_completed: "Tasks completed (assignee's department)",
  requests_raised: "Requests raised (raiser's department)",
  requests_completed: "Requests completed (raiser's department)",
};

export interface TrendsQuery {
  tab: TrendsTab;
  months: HistoryLength;
  basis: CompareBasis;
  measure: DepartmentMeasure | null;
}

export const TRENDS_QUERY_SPEC: QuerySpec = {
  defaultPeriod: "30d",
  fields: {
    tab: { kind: "enum", param: "tab", values: TRENDS_TAB_KEYS, fallback: "historical" },
    months: { kind: "enum", param: "months", values: HISTORY_LENGTHS, fallback: "12" },
    basis: { kind: "enum", param: "basis", values: COMPARE_BASES, fallback: "period" },
    measure: { kind: "enum", param: "dmeasure", values: DEPARTMENT_MEASURES },
  },
};

const iso = (date: Date) => date.toISOString().slice(0, 10);
const monthStart = (year: number, month: number) => iso(new Date(Date.UTC(year, month - 1, 1)));
const monthEndOf = (year: number, month: number) => iso(new Date(Date.UTC(year, month, 0)));

// The period-end dates of the 12-month windows that make up 12 / 24 / 36
// months ending with `end` (oldest first). Each window is read by the module
// loaders as a custom period (custom periods stop at two years, so 36 months
// are three windows).
export function historyWindowEnds(end: string, months: number): string[] {
  const [year, month] = end.split("-").map(Number) as [number, number];
  const out: string[] = [];
  for (let index = months / 12 - 1; index >= 1; index -= 1) {
    const date = new Date(Date.UTC(year, month - 1 - 12 * index, 1));
    out.push(monthEndOf(date.getUTCFullYear(), date.getUTCMonth() + 1));
  }
  out.push(end);
  return out;
}

// Absolute and % change, one rule for every comparison on the page (D-601):
// diff = now − before; percent = diff ÷ before × 100, one decimal, and none
// when before is 0 (a change from nothing has no percentage). Rates (percent
// figures) change in points: no percentage of a percentage.
export interface Change {
  diff: number;
  percent: number | null;
}
export function changeOf(now: number | null, before: number | null): Change | null {
  if (now === null || before === null) return null;
  const diff = Math.round((now - before) * 10) / 10;
  return { diff, percent: before === 0 ? null : Math.round(((now - before) / before) * 1000) / 10 };
}

// The two periods Comparative Analysis compares (D-601). Financial quarters
// (Apr–Jun, Jul–Sep, Oct–Dec, Jan–Mar) and the financial year from 1 April.
export function comparisonWindows(basis: CompareBasis, period: Period, previous: Period, today: string): { current: Period; previous: Period } {
  const [year, month] = today.split("-").map(Number) as [number, number];
  switch (basis) {
    case "period":
      return { current: period, previous };
    case "month": {
      const last = new Date(Date.UTC(year, month - 2, 1));
      const before = new Date(Date.UTC(year, month - 3, 1));
      const ly = last.getUTCFullYear();
      const lm = last.getUTCMonth() + 1;
      const by = before.getUTCFullYear();
      const bm = before.getUTCMonth() + 1;
      return { current: { key: "custom", label: "Last month", from: monthStart(ly, lm), to: monthEndOf(ly, lm) }, previous: { key: "custom", label: "The month before", from: monthStart(by, bm), to: monthEndOf(by, bm) } };
    }
    case "quarter": {
      const startMonth = [1, 4, 7, 10].filter((m) => m <= month).pop()!;
      const lastStart = new Date(Date.UTC(year, startMonth - 1 - 3, 1));
      const beforeStart = new Date(Date.UTC(year, startMonth - 1 - 6, 1));
      const quarter = (start: Date, label: string): Period => {
        const y = start.getUTCFullYear();
        const m = start.getUTCMonth() + 1;
        const end = new Date(Date.UTC(y, m - 1 + 2, 1));
        return { key: "custom", label, from: monthStart(y, m), to: monthEndOf(end.getUTCFullYear(), end.getUTCMonth() + 1) };
      };
      return { current: quarter(lastStart, "Last quarter"), previous: quarter(beforeStart, "The quarter before") };
    }
    case "fy": {
      const fyYear = month >= 4 ? year : year - 1;
      const current: Period = { key: "custom", label: "This financial year to date", from: `${fyYear}-04-01`, to: today };
      return { current, previous: { ...comparisonPeriod(current, "LAST_YEAR"), label: "The same dates last financial year" } };
    }
  }
}

// ---- Forecasting (D-602) ----------------------------------------------------------------------
// The baseline is the Analytics Center's forecastNext, unchanged: a
// least-squares straight line over the last 12 complete months, the estimate
// for the next month, and a range of ± the line's average miss. It needs 12
// complete months with history (and activity in at least 10 of them); until
// then: "Not enough historical data available".
export type Confidence = "High" | "Medium" | "Low";
export interface Forecast {
  value: number;
  low: number;
  high: number;
  confidence: Confidence;
  historyFrom: string; // the first month used (YYYY-MM)
  historyTo: string; // the last month used
}

// The confidence indicator: how wide the range is against the estimate.
// Half the range ≤ 15 % of the estimate: High; ≤ 35 %: Medium; wider: Low.
export function confidenceOf(value: number, low: number, high: number): Confidence {
  const spread = (high - low) / 2 / Math.max(1, value);
  return spread <= 0.15 ? "High" : spread <= 0.35 ? "Medium" : "Low";
}

// The forecast for the month after the last of `months` (complete months,
// oldest first; null = before the module's first record, never used as 0).
export function forecastFrom(months: readonly string[], values: readonly (number | null)[]): Forecast | null {
  const history: number[] = [];
  const used: string[] = [];
  for (let index = values.length - 1; index >= 0 && history.length < FORECAST_MIN_MONTHS; index -= 1) {
    const value = values[index];
    if (value === null || value === undefined) break;
    history.unshift(value);
    used.unshift(months[index]!);
  }
  const result = forecastNext(history);
  if (!result) return null;
  return { ...result, confidence: confidenceOf(result.value, result.low, result.high), historyFrom: used[0]!, historyTo: used[used.length - 1]! };
}

// Actual against forecast, without storing forecasts (Stage 1 audit §7: back-test):
// for each month with 12 complete months of history before it, the forecast
// those 12 months give, against what happened.
export interface BackTestRow {
  month: string;
  forecast: number;
  low: number;
  high: number;
  actual: number;
  miss: number; // actual − forecast
  withinRange: boolean;
}
export function backTest(months: readonly string[], values: readonly (number | null)[]): BackTestRow[] {
  const out: BackTestRow[] = [];
  for (let index = FORECAST_MIN_MONTHS; index < values.length; index += 1) {
    const actual = values[index];
    if (actual === null || actual === undefined) continue;
    const forecast = forecastFrom(months.slice(0, index), values.slice(0, index));
    if (!forecast) continue;
    out.push({ month: months[index]!, forecast: forecast.value, low: forecast.low, high: forecast.high, actual, miss: actual - forecast.value, withinRange: actual >= forecast.low && actual <= forecast.high });
  }
  return out;
}

// Average size of the back-test misses against the actual (mean absolute
// percentage error, months with an actual above 0); null without back-test months.
export function averageMiss(rows: readonly BackTestRow[]): number | null {
  const usable = rows.filter((row) => row.actual > 0);
  if (!usable.length) return null;
  return Math.round((usable.reduce((sum, row) => sum + Math.abs(row.miss) / row.actual, 0) / usable.length) * 1000) / 10;
}

// The month after YYYY-MM.
export function nextMonth(month: string): string {
  const [year, m] = month.split("-").map(Number) as [number, number];
  const date = new Date(Date.UTC(year, m, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

// The first day and the last day of a month (YYYY-MM), for drill-downs.
export function monthRange(month: string): { from: string; to: string } {
  const [year, m] = month.split("-").map(Number) as [number, number];
  return { from: monthStart(year, m), to: monthEndOf(year, m) };
}
