import { achievement, averageOfWholeMonths, cumulative, FY_MONTH_LABELS as FY_MONTHS, growth, sumTo, wholeMonthsOf, type FyFigures, type Measure, type SourceFigures } from "@/server/salesforce/dealer360-performance-math";
import type { PerformanceKey } from "@/server/salesforce/dealer360-performance-config";
import type { Performance } from "@/server/salesforce/dealer360";

// v1.123.0 (D-729..D-733), v1.126.0 (D-755, D-756, D-758): the review tabs'
// rows. Pure (unit-tested). QUANTITY ONLY (owner, 24 Dec 2026: "Show Only
// Quantity not the Value in any Performance"): Target (Dealer Targets) vs
// Actual (invoices mapped to a Dealer Target, Total Line Items Quantity), and
// the secondary orders' required vs converted quantity. Every missing figure is
// null and shows as "—"; nothing divides by zero (achievement / growth return
// null without a positive base). A month still to come is null (empty, never 0).

export const sourceOf = (performance: Performance, key: PerformanceKey): SourceFigures | null => {
  const source = performance.sources.find((item) => item.key === key);
  return source && source.status === "OK" ? source : null;
};
const yearOf = (source: SourceFigures | null, fy: number): FyFigures | null => source?.years.find((year) => year.fy === fy) ?? null;
const q = (measure: Measure | null | undefined) => (measure ? measure.quantity : null);
const c = (measure: Measure | null | undefined) => (measure ? measure.count : null);
const conv = (measure: Measure | null | undefined) => (measure ? (measure.convertedQuantity ?? null) : null);
const monthsOf = (year: FyFigures | null, pick: (m: Measure | null) => number | null, future: boolean[]) => FY_MONTHS.map((_, index) => (future[index] ? null : year ? pick(year.months[index] ?? null) : null));
export const fyName = (fy: number) => `FY ${fy}-${String((fy + 1) % 100).padStart(2, "0")}`;

// Months to come in a financial year (only the current one has any).
export function futureMonths(performance: Pick<Performance, "currentFy" | "monthIndex">, fy: number): boolean[] {
  return FY_MONTHS.map((_, index) => fy === performance.currentFy && index > performance.monthIndex);
}
// The comparable part of the previous year: all of it, or for the current
// year the same months to date (like for like).
const comparableTo = (performance: Pick<Performance, "currentFy" | "monthIndex">, fy: number) => (fy === performance.currentFy ? performance.monthIndex : 11);
function previousTotal(year: FyFigures | null, lastIndex: number, pick: (m: Measure | null) => number | null): number | null {
  if (!year) return null;
  const values = year.months.map((month) => pick(month));
  if (values.every((value) => value === null)) return null;
  return sumTo(values, lastIndex);
}

// ---------- Sales: Target vs Actual ----------
export interface SalesYearRow {
  fy: number;
  label: string;
  current: boolean;
  target: number | null;
  actual: number | null;
  invoices: number | null; // how many invoices make the actual
  achievement: number | null; // actual ÷ target
  averageMonthly: number | null; // actual of the whole months ÷ their number (D-756)
  wholeMonths: number;
  previousActual: number | null; // the previous year (same months for the current one)
  growth: number | null; // actual vs previousActual
}
export function salesYearRows(performance: Performance): SalesYearRow[] {
  const targets = sourceOf(performance, "targets");
  const invoices = sourceOf(performance, "invoices");
  return performance.years.map((fy) => {
    const t = yearOf(targets, fy);
    const i = yearOf(invoices, fy);
    const before = yearOf(invoices, fy - 1);
    const last = comparableTo(performance, fy);
    const actual = q(i?.total);
    const target = q(t?.total);
    const previousActual = previousTotal(before, last, (m) => q(m));
    const whole = wholeMonthsOf(fy, performance.currentFy, performance.monthIndex);
    return {
      fy,
      label: (t ?? i)?.label ?? fyName(fy),
      current: fy === performance.currentFy,
      target,
      actual,
      invoices: c(i?.total),
      achievement: achievement(actual, target),
      averageMonthly: i ? averageOfWholeMonths(i.months.map((m) => q(m)), whole) : null,
      wholeMonths: whole,
      previousActual,
      growth: growth(actual, previousActual),
    };
  });
}

export interface SalesMonthRow {
  label: string;
  index: number;
  future: boolean;
  current: boolean;
  target: number | null;
  actual: number | null;
  achievement: number | null;
  prevActual: number | null; // the same month, the previous financial year
  growth: number | null; // actual vs prevActual
  ytdTarget: number | null;
  ytdActual: number | null;
  ytdAchievement: number | null;
  ytdPrevActual: number | null;
  ytdGrowth: number | null;
}
export function salesMonthRows(performance: Performance, fy: number): SalesMonthRow[] {
  const future = futureMonths(performance, fy);
  const none = future.map(() => false);
  const t = yearOf(sourceOf(performance, "targets"), fy);
  const i = yearOf(sourceOf(performance, "invoices"), fy);
  const before = yearOf(sourceOf(performance, "invoices"), fy - 1);
  const target = monthsOf(t, q, future);
  const actual = monthsOf(i, q, future);
  const prev = monthsOf(before, q, none);
  const ytdTarget = cumulative(target);
  const ytdActual = cumulative(actual);
  const ytdPrev = cumulative(prev.map((value, index) => (future[index] ? null : value)));
  return FY_MONTHS.map((label, index) => ({
    label,
    index,
    future: future[index]!,
    current: fy === performance.currentFy && index === performance.monthIndex,
    target: target[index]!,
    actual: actual[index]!,
    achievement: achievement(actual[index], target[index]),
    prevActual: prev[index]!,
    growth: future[index] ? null : growth(actual[index], prev[index]),
    ytdTarget: ytdTarget[index]!,
    ytdActual: ytdActual[index]!,
    ytdAchievement: achievement(ytdActual[index], ytdTarget[index]),
    ytdPrevActual: ytdPrev[index]!,
    ytdGrowth: growth(ytdActual[index], ytdPrev[index]),
  }));
}

// ---------- Secondary sales: required vs converted, site leads ----------
export interface SssYearRow {
  fy: number;
  label: string;
  current: boolean;
  orders: number | null;
  required: number | null; // secondary orders' required quantity
  converted: number | null; // their converted quantity
  conversionPct: number | null; // converted ÷ required
  growthRequired: number | null;
  leads: number | null;
  leadQty: number | null; // the leads' estimated steel requirement
  convertedLeads: number | null;
  convertedLeadsPct: number | null; // converted leads ÷ leads created
  growthLeads: number | null;
  statuses: { status: string; count: number }[]; // site leads, largest first
}
export function sssYearRows(performance: Performance): SssYearRow[] {
  const secondary = sourceOf(performance, "secondary");
  const leads = sourceOf(performance, "leads");
  return performance.years.map((fy) => {
    const s = yearOf(secondary, fy);
    const l = yearOf(leads, fy);
    const last = comparableTo(performance, fy);
    const leadCount = c(l?.total);
    const convertedLeads = l ? (l.total.converted ?? null) : null;
    return {
      fy,
      label: (s ?? l)?.label ?? fyName(fy),
      current: fy === performance.currentFy,
      orders: c(s?.total),
      required: q(s?.total),
      converted: conv(s?.total),
      conversionPct: achievement(conv(s?.total), q(s?.total)),
      growthRequired: growth(q(s?.total), previousTotal(yearOf(secondary, fy - 1), last, (m) => q(m))),
      leads: leadCount,
      leadQty: q(l?.total),
      convertedLeads,
      convertedLeadsPct: achievement(convertedLeads, leadCount),
      growthLeads: growth(leadCount, previousTotal(yearOf(leads, fy - 1), last, (m) => c(m))),
      statuses: Object.entries(l?.groups ?? {})
        .map(([status, count]) => ({ status, count }))
        .filter((item) => item.count > 0)
        .sort((a, b) => b.count - a.count || a.status.localeCompare(b.status)),
    };
  });
}

export interface SssMonthRow {
  label: string;
  index: number;
  future: boolean;
  current: boolean;
  orders: number | null;
  required: number | null;
  converted: number | null;
  prevRequired: number | null;
  growthRequired: number | null;
  leads: number | null;
  convertedLeads: number | null;
  prevLeads: number | null;
  ytdRequired: number | null;
  ytdConverted: number | null;
}
export function sssMonthRows(performance: Performance, fy: number): SssMonthRow[] {
  const future = futureMonths(performance, fy);
  const none = future.map(() => false);
  const s = yearOf(sourceOf(performance, "secondary"), fy);
  const l = yearOf(sourceOf(performance, "leads"), fy);
  const sBefore = yearOf(sourceOf(performance, "secondary"), fy - 1);
  const lBefore = yearOf(sourceOf(performance, "leads"), fy - 1);
  const orders = monthsOf(s, c, future);
  const required = monthsOf(s, q, future);
  const converted = monthsOf(s, conv, future);
  const prevRequired = monthsOf(sBefore, q, none);
  const leads = monthsOf(l, c, future);
  const convertedLeads = monthsOf(l, (m) => (m ? (m.converted ?? null) : null), future);
  const prevLeads = monthsOf(lBefore, c, none);
  const ytdRequired = cumulative(required);
  const ytdConverted = cumulative(converted);
  return FY_MONTHS.map((label, index) => ({
    label,
    index,
    future: future[index]!,
    current: fy === performance.currentFy && index === performance.monthIndex,
    orders: orders[index]!,
    required: required[index]!,
    converted: converted[index]!,
    prevRequired: prevRequired[index]!,
    growthRequired: future[index] ? null : growth(required[index], prevRequired[index]),
    leads: leads[index]!,
    convertedLeads: convertedLeads[index]!,
    prevLeads: prevLeads[index]!,
    ytdRequired: ytdRequired[index]!,
    ytdConverted: ytdConverted[index]!,
  }));
}

// ---------- the Overview's tiles (D-756) ----------
export interface OverviewFigures {
  fy: number;
  target: number | null;
  actual: number | null;
  achievement: number | null;
  averageMonthly: number | null;
  wholeMonths: number;
  previousActual: number | null;
  previousAverageMonthly: number | null;
  growth: number | null; // this year to date vs the same months last year
  thisMonthSss: number | null; // secondary orders' required quantity this month
  lastMonthSss: number | null;
}
export function overviewFigures(sales: Performance, sss: Performance): OverviewFigures {
  const row = salesYearRows(sales).find((item) => item.fy === sales.currentFy);
  const prev = salesYearRows(sales).find((item) => item.fy === sales.currentFy - 1);
  const months = sssMonthRows(sss, sss.currentFy);
  const thisMonth = months[sss.monthIndex]?.required ?? null;
  const lastMonth = sss.monthIndex > 0 ? (months[sss.monthIndex - 1]?.required ?? null) : (sssMonthRows(sss, sss.currentFy - 1)[11]?.required ?? null);
  return {
    fy: sales.currentFy,
    target: row?.target ?? null,
    actual: row?.actual ?? null,
    achievement: row?.achievement ?? null,
    averageMonthly: row?.averageMonthly ?? null,
    wholeMonths: row?.wholeMonths ?? 0,
    previousActual: prev?.actual ?? null,
    previousAverageMonthly: prev?.averageMonthly ?? null,
    growth: row?.growth ?? null,
    thisMonthSss: thisMonth,
    lastMonthSss: lastMonth,
  };
}

// ---------- shared formatting ----------
const plain = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const whole = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
export const EMPTY = "—";
export const fmtQty = (value: number | null | undefined) => (value === null || value === undefined ? EMPTY : plain.format(value));
export const fmtMt = (value: number | null | undefined) => (value === null || value === undefined ? EMPTY : `${plain.format(value)} MT`);
export const fmtCount = (value: number | null | undefined) => (value === null || value === undefined ? EMPTY : whole.format(value));
export const fmtMoney = (value: number | null | undefined) => (value === null || value === undefined ? EMPTY : rupees.format(value));
export const fmtPct = (value: number | null | undefined) => (value === null || value === undefined ? EMPTY : `${plain.format(Math.round(value * 10) / 10)}%`);
export const fmtGrowth = (value: number | null | undefined) => (value === null || value === undefined ? EMPTY : `${value > 0 ? "+" : value < 0 ? "−" : ""}${plain.format(Math.abs(Math.round(value * 10) / 10))}%`);
