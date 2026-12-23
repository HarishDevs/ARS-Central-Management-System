import { achievement, cumulative, FY_MONTH_LABELS as FY_MONTHS, growth, sumTo, type FyFigures, type Measure, type SourceFigures } from "@/server/salesforce/dealer360-performance-math";
import type { PerformanceKey } from "@/server/salesforce/dealer360-performance-config";
import type { Performance } from "@/server/salesforce/dealer360";

// v1.123.0 (D-729..D-733): the review tabs' rows, from one family's figures.
// Pure (unit-tested). Every missing figure is null and shows as "—"; nothing
// divides by zero (achievement / growth return null without a positive base).
// A month still to come is null in every column (empty, never 0).

export type SalesMeasure = "quantity" | "value";
export type SssMeasure = "count" | "quantity";

export const sourceOf = (performance: Performance, key: PerformanceKey): SourceFigures | null => {
  const source = performance.sources.find((item) => item.key === key);
  return source && source.status === "OK" ? source : null;
};
const yearOf = (source: SourceFigures | null, fy: number): FyFigures | null => source?.years.find((year) => year.fy === fy) ?? null;
const q = (measure: Measure | null | undefined) => (measure ? measure.quantity : null);
const v = (measure: Measure | null | undefined) => (measure ? measure.value : null);
const c = (measure: Measure | null | undefined) => (measure ? measure.count : null);
const monthsOf = (year: FyFigures | null, pick: (m: Measure | null) => number | null, future: boolean[]) => FY_MONTHS.map((_, index) => (future[index] ? null : year ? pick(year.months[index] ?? null) : null));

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

// ---------- Sales ----------
export interface SalesYearRow {
  fy: number;
  label: string;
  current: boolean;
  target: number | null;
  dispatchQty: number | null;
  dispatchValue: number | null;
  dispatchCount: number | null;
  invoiceQty: number | null;
  invoiceValue: number | null;
  invoiceCount: number | null;
  achievement: number | null; // invoiced qty ÷ target
  growthQty: number | null; // invoiced qty vs the previous year (like for like for the current one)
  growthValue: number | null;
}
export function salesYearRows(performance: Performance): SalesYearRow[] {
  const targets = sourceOf(performance, "targets");
  const dispatch = sourceOf(performance, "dispatch");
  const invoices = sourceOf(performance, "invoices");
  return performance.years.map((fy) => {
    const t = yearOf(targets, fy);
    const d = yearOf(dispatch, fy);
    const i = yearOf(invoices, fy);
    const before = yearOf(invoices, fy - 1);
    const last = comparableTo(performance, fy);
    const invoiceQty = q(i?.total);
    const invoiceValue = v(i?.total);
    const target = q(t?.total);
    return {
      fy,
      label: (t ?? d ?? i)?.label ?? `FY ${fy}-${String((fy + 1) % 100).padStart(2, "0")}`,
      current: fy === performance.currentFy,
      target,
      dispatchQty: q(d?.total),
      dispatchValue: v(d?.total),
      dispatchCount: c(d?.total),
      invoiceQty,
      invoiceValue,
      invoiceCount: c(i?.total),
      achievement: achievement(invoiceQty, target),
      growthQty: growth(invoiceQty, previousTotal(before, last, (m) => q(m))),
      growthValue: growth(invoiceValue, previousTotal(before, last, (m) => v(m))),
    };
  });
}

export interface SalesMonthRow {
  label: string;
  index: number;
  future: boolean;
  current: boolean;
  target: number | null;
  dispatchQty: number | null;
  dispatchValue: number | null;
  invoiceQty: number | null;
  invoiceValue: number | null;
  achievement: number | null;
  ytdTarget: number | null;
  ytdInvoiceQty: number | null;
  ytdInvoiceValue: number | null;
  ytdDispatchQty: number | null;
  ytdAchievement: number | null;
  prevInvoiceQty: number | null; // the same month, the previous financial year
  prevInvoiceValue: number | null;
}
export function salesMonthRows(performance: Performance, fy: number): SalesMonthRow[] {
  const future = futureMonths(performance, fy);
  const t = yearOf(sourceOf(performance, "targets"), fy);
  const d = yearOf(sourceOf(performance, "dispatch"), fy);
  const i = yearOf(sourceOf(performance, "invoices"), fy);
  const before = yearOf(sourceOf(performance, "invoices"), fy - 1);
  const target = monthsOf(t, q, future);
  const dispatchQty = monthsOf(d, q, future);
  const dispatchValue = monthsOf(d, v, future);
  const invoiceQty = monthsOf(i, q, future);
  const invoiceValue = monthsOf(i, v, future);
  const none = future.map(() => false);
  const prevQty = monthsOf(before, q, none);
  const prevValue = monthsOf(before, v, none);
  const ytdTarget = cumulative(target);
  const ytdInvoiceQty = cumulative(invoiceQty);
  const ytdInvoiceValue = cumulative(invoiceValue);
  const ytdDispatchQty = cumulative(dispatchQty);
  return FY_MONTHS.map((label, index) => ({
    label,
    index,
    future: future[index]!,
    current: fy === performance.currentFy && index === performance.monthIndex,
    target: target[index]!,
    dispatchQty: dispatchQty[index]!,
    dispatchValue: dispatchValue[index]!,
    invoiceQty: invoiceQty[index]!,
    invoiceValue: invoiceValue[index]!,
    achievement: achievement(invoiceQty[index], target[index]),
    ytdTarget: ytdTarget[index]!,
    ytdInvoiceQty: ytdInvoiceQty[index]!,
    ytdInvoiceValue: ytdInvoiceValue[index]!,
    ytdDispatchQty: ytdDispatchQty[index]!,
    ytdAchievement: achievement(ytdInvoiceQty[index], ytdTarget[index]),
    prevInvoiceQty: prevQty[index]!,
    prevInvoiceValue: prevValue[index]!,
  }));
}

// ---------- SSS (secondary sales) ----------
export interface SssYearRow {
  fy: number;
  label: string;
  current: boolean;
  orders: number | null;
  orderQty: number | null;
  orderValue: number | null;
  leads: number | null;
  leadQty: number | null; // the leads' estimated steel requirement
  converted: number | null;
  convertedPct: number | null; // converted ÷ leads created
  convertedQty: number | null;
  growthOrderQty: number | null;
  growthOrders: number | null;
  growthLeads: number | null;
  statuses: { status: string; count: number }[]; // site leads, largest first
}
export function sssYearRows(performance: Performance): SssYearRow[] {
  const secondary = sourceOf(performance, "secondary");
  const leads = sourceOf(performance, "leads");
  return performance.years.map((fy) => {
    const s = yearOf(secondary, fy);
    const l = yearOf(leads, fy);
    const sBefore = yearOf(secondary, fy - 1);
    const lBefore = yearOf(leads, fy - 1);
    const last = comparableTo(performance, fy);
    const leadCount = c(l?.total);
    const converted = l ? (l.total.converted ?? null) : null;
    return {
      fy,
      label: (s ?? l)?.label ?? `FY ${fy}-${String((fy + 1) % 100).padStart(2, "0")}`,
      current: fy === performance.currentFy,
      orders: c(s?.total),
      orderQty: q(s?.total),
      orderValue: v(s?.total),
      leads: leadCount,
      leadQty: q(l?.total),
      converted,
      convertedPct: achievement(converted, leadCount),
      convertedQty: l ? (l.total.convertedQuantity ?? null) : null,
      growthOrderQty: growth(q(s?.total), previousTotal(sBefore, last, (m) => q(m))),
      growthOrders: growth(c(s?.total), previousTotal(sBefore, last, (m) => c(m))),
      growthLeads: growth(leadCount, previousTotal(lBefore, last, (m) => c(m))),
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
  orderQty: number | null;
  orderValue: number | null;
  prevOrders: number | null;
  prevOrderQty: number | null;
  leads: number | null;
  leadQty: number | null;
  converted: number | null;
  convertedQty: number | null;
  convertedPct: number | null;
  prevLeads: number | null;
  prevLeadQty: number | null;
  ytdOrderQty: number | null;
  ytdOrders: number | null;
  ytdLeads: number | null;
}
export function sssMonthRows(performance: Performance, fy: number): SssMonthRow[] {
  const future = futureMonths(performance, fy);
  const none = future.map(() => false);
  const s = yearOf(sourceOf(performance, "secondary"), fy);
  const l = yearOf(sourceOf(performance, "leads"), fy);
  const sBefore = yearOf(sourceOf(performance, "secondary"), fy - 1);
  const lBefore = yearOf(sourceOf(performance, "leads"), fy - 1);
  const orders = monthsOf(s, c, future);
  const orderQty = monthsOf(s, q, future);
  const orderValue = monthsOf(s, v, future);
  const leads = monthsOf(l, c, future);
  const converted = monthsOf(l, (m) => (m ? (m.converted ?? null) : null), future);
  const prevOrders = monthsOf(sBefore, c, none);
  const prevOrderQty = monthsOf(sBefore, q, none);
  const prevLeads = monthsOf(lBefore, c, none);
  const leadQty = monthsOf(l, q, future);
  const convertedQty = monthsOf(l, (m) => (m ? (m.convertedQuantity ?? null) : null), future);
  const prevLeadQty = monthsOf(lBefore, q, none);
  const ytdOrderQty = cumulative(orderQty);
  const ytdOrders = cumulative(orders);
  const ytdLeads = cumulative(leads);
  return FY_MONTHS.map((label, index) => ({
    label,
    index,
    future: future[index]!,
    current: fy === performance.currentFy && index === performance.monthIndex,
    orders: orders[index]!,
    orderQty: orderQty[index]!,
    orderValue: orderValue[index]!,
    prevOrders: prevOrders[index]!,
    prevOrderQty: prevOrderQty[index]!,
    leads: leads[index]!,
    leadQty: leadQty[index]!,
    converted: converted[index]!,
    convertedQty: convertedQty[index]!,
    convertedPct: achievement(converted[index], leads[index]),
    prevLeads: prevLeads[index]!,
    prevLeadQty: prevLeadQty[index]!,
    ytdOrderQty: ytdOrderQty[index]!,
    ytdOrders: ytdOrders[index]!,
    ytdLeads: ytdLeads[index]!,
  }));
}

// ---------- shared formatting ----------
const plain = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const whole = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
export const EMPTY = "—";
export const fmtQty = (value: number | null | undefined) => (value === null || value === undefined ? EMPTY : plain.format(value));
export const fmtCount = (value: number | null | undefined) => (value === null || value === undefined ? EMPTY : whole.format(value));
export const fmtMoney = (value: number | null | undefined) => (value === null || value === undefined ? EMPTY : rupees.format(value));
export const fmtPct = (value: number | null | undefined) => (value === null || value === undefined ? EMPTY : `${plain.format(Math.round(value * 10) / 10)}%`);
export const fmtGrowth = (value: number | null | undefined) => (value === null || value === undefined ? EMPTY : `${value > 0 ? "+" : value < 0 ? "−" : ""}${plain.format(Math.abs(Math.round(value * 10) / 10))}%`);
