import type { PerformanceKey } from "@/server/salesforce/dealer360-performance-config";

// v1.123.0 (D-731): the performance review's maths and figure types. No
// imports with side effects, so the client tabs can use it too.

export const FY_MONTH_LABELS = ["Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec", "Jan", "Feb", "Mar"] as const; // = FY_MONTHS (dealer360-analysis.ts)

// A month's (or a year's) figures. quantity / value null = that field isn't read.
export interface Measure {
  count: number;
  quantity: number | null;
  value: number | null;
  converted?: number; // site leads: how many have the converted status
  convertedQuantity?: number | null;
}
export interface FyFigures {
  fy: number;
  label: string;
  months: (Measure | null)[]; // 12, April first; null = a month still to come
  total: Measure; // the whole year (to date for the current one)
  groups?: Record<string, number>; // site leads by status (count)
}
export interface SourceFigures {
  key: PerformanceKey;
  label: string;
  status: "OK" | "NOT_READABLE" | "UNAVAILABLE";
  hasQuantity: boolean;
  hasValue: boolean;
  years: FyFigures[]; // newest first, one per financial year of the window
}

const round2 = (value: number) => Math.round(value * 100) / 100;

// ---------- the review maths (never ÷ 0; missing → null, shown as "—") ----------
// Achievement % = achieved ÷ target × 100.
export function achievement(achieved: number | null | undefined, target: number | null | undefined): number | null {
  if (achieved === null || achieved === undefined || target === null || target === undefined || !(target > 0) || !Number.isFinite(achieved)) return null;
  return (achieved / target) * 100;
}
// Growth % = (now − before) ÷ before × 100; null without a positive "before".
export function growth(now: number | null | undefined, before: number | null | undefined): number | null {
  if (now === null || now === undefined || before === null || before === undefined || !(before > 0) || !Number.isFinite(now)) return null;
  return ((now - before) / before) * 100;
}
// Running totals (YTD); a month to come stays null.
export function cumulative(values: readonly (number | null)[]): (number | null)[] {
  let total = 0;
  return values.map((value) => {
    if (value === null) return null;
    total = round2(total + value);
    return total;
  });
}
// A year's total up to (and including) a month index, for like-for-like growth.
export function sumTo(values: readonly (number | null)[], lastIndex: number): number {
  return round2(values.slice(0, lastIndex + 1).reduce<number>((sum, value) => sum + (value ?? 0), 0));
}


// v1.126.0 (D-756; owner: "Average of the Whole Months of the selected Year"):
// the average over the year's completed months only. A past year: all twelve.
// The current year: April up to last month (the month running now is not whole
// yet); in April there is no whole month yet, so null ("—"). Months with no
// figure count as 0 (a month with no invoices is a month of zero sales).
export function averageOfWholeMonths(months: readonly (number | null)[], wholeMonths: number): number | null {
  if (!(wholeMonths > 0)) return null;
  const sum = months.slice(0, wholeMonths).reduce<number>((total, value) => total + (value ?? 0), 0);
  return round2(sum / wholeMonths);
}
// How many whole months a financial year has had: 12 for a past year, this month's index for the current one.
export const wholeMonthsOf = (fy: number, currentFy: number, monthIndex: number): number => (fy < currentFy ? 12 : fy === currentFy ? monthIndex : 0);

// v1.126.0 (D-758): growth direction for the arrow (green up, red down, grey level / none).
export type GrowthDirection = "up" | "down" | "flat" | "none";
export const growthDirection = (value: number | null | undefined): GrowthDirection => (value === null || value === undefined ? "none" : value > 0.05 ? "up" : value < -0.05 ? "down" : "flat");
