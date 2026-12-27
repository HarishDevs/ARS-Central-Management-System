import { divRound, maxPaise, minPaise, type Paise } from "@/server/assets/money";

// v1.128.0 (D-779..D-781): book (accounting) depreciation. Tax depreciation
// is a different book and is not built (Q-059). Pure, no floats, no
// statutory constants: every rate, life, residual and pro-rata rule comes
// from the asset (copied from its category, editable by Finance).
//
// Rules (docs/specs/it-assets-v1128-design.md §4, hand-checked in
// tests/assets/depreciation.test.ts):
// - The financial year starts in fyStartMonth (default 4 = April; India FY April-March).
// - Start: the depreciation start date; with a carried-in opening (opening
//   accumulated depreciation as of a date) the schedule starts the day after
//   that date (MONTH pro-rata: the month after that date's month).
// - SLM: the depreciable amount (starting book value - residual) is spread
//   evenly over the remaining life, cumulatively rounded: the charge for step
//   i is round(D * (i+1) / N) - round(D * i / N), so the total is exactly D
//   and the last step needs no separate true-up. MONTH pro-rata: N = remaining
//   whole months, the month of start counts in full and the month of disposal
//   not at all. DAY pro-rata: N = remaining days of life; a month's charge
//   covers the days in use in that month (disposal day excluded).
// - WDV: charge = book value at the start of the financial year (or the
//   starting value, if the asset started within that year) x annual rate,
//   x 1/12 per month (MONTH) or x days in use / days in the financial year
//   (DAY). The useful life does not stop WDV; the residual floor does.
// - Residual floor: no charge ever takes the book value below the residual value.
// - Every charge is rounded to the paisa, half away from zero.

export type DepMethod = "SLM" | "WDV" | "NONE";
export type ProRata = "DAY" | "MONTH";

export interface DepParams {
  method: DepMethod;
  cost: Paise; // capitalised cost
  residual: Paise;
  lifeMonths: number;
  wdvRate: bigint | null; // percent x 10,000
  proRata: ProRata;
  depStart: string; // YYYY-MM-DD
  openingAccum: Paise; // carried in
  openingAsOf: string | null; // YYYY-MM-DD
  disposedOn: string | null; // YYYY-MM-DD: no depreciation from this day
  fyStartMonth: number; // 1..12
}

export interface MonthRow {
  month: string; // YYYY-MM
  fy: string; // FY2026-27
  daysInUse: number;
  opening: Paise;
  charge: Paise;
  closing: Paise;
  accumulated: Paise; // carried-in + all charges to the end of this month
}

export interface YearRow {
  fy: string;
  opening: Paise;
  charge: Paise;
  closing: Paise;
  accumulated: Paise;
}

// ---- dates (UTC, day precision) ----
const DAY_MS = 86_400_000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_RE = /^(\d{4})-(\d{2})$/;

export function parseDay(value: string): number {
  const match = DATE_RE.exec(value);
  if (!match) throw new Error(`bad date ${value}`);
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (new Date(ms).toISOString().slice(0, 10) !== value) throw new Error(`bad date ${value}`);
  return ms / DAY_MS;
}
export const dayText = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 10);
export const monthOf = (date: string): string => date.slice(0, 7);
export function monthIndex(month: string): number {
  const match = MONTH_RE.exec(month);
  if (!match) throw new Error(`bad month ${month}`);
  return Number(match[1]) * 12 + Number(match[2]) - 1;
}
export const monthText = (index: number): string => `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
export const firstDay = (month: string): number => parseDay(`${month}-01`);
export const nextMonthFirstDay = (month: string): number => firstDay(monthText(monthIndex(month) + 1));
export function addMonthsDay(date: string, months: number): number {
  const [y = 0, m = 1, d = 1] = date.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(d, lastDay)) / DAY_MS;
}

// Financial year of a month: label and first/last month index.
export function fyOf(month: string, fyStartMonth: number): { label: string; startIndex: number; endIndex: number } {
  const index = monthIndex(month);
  const year = Math.floor(index / 12);
  const m = (index % 12) + 1;
  const startYear = m >= fyStartMonth ? year : year - 1;
  const startIndex = startYear * 12 + fyStartMonth - 1;
  const label = fyStartMonth === 1 ? `FY${startYear}` : `FY${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
  return { label, startIndex, endIndex: startIndex + 11 };
}
export function daysInFy(month: string, fyStartMonth: number): number {
  const { startIndex } = fyOf(month, fyStartMonth);
  return firstDay(monthText(startIndex + 12)) - firstDay(monthText(startIndex));
}

// Where the schedule starts (first day and first month).
export function scheduleStart(params: DepParams): { day: number; month: string } {
  const startDay = parseDay(params.depStart);
  if (!params.openingAsOf) return { day: startDay, month: monthOf(params.depStart) };
  const afterOpening = parseDay(params.openingAsOf) + 1;
  if (params.proRata === "MONTH") {
    const monthAfter = monthText(monthIndex(monthOf(params.openingAsOf)) + 1);
    const month = monthIndex(monthAfter) > monthIndex(monthOf(params.depStart)) ? monthAfter : monthOf(params.depStart);
    return { day: Math.max(startDay, firstDay(month)), month };
  }
  const day = Math.max(startDay, afterOpening);
  return { day, month: monthOf(dayText(day)) };
}

export function validateParams(params: DepParams): string | null {
  if (params.method === "NONE") return null;
  if (params.cost <= 0n) return "The capitalised cost must be more than zero.";
  if (params.residual < 0n || params.residual > params.cost) return "The residual value must be between zero and the capitalised cost.";
  if (params.openingAccum < 0n || params.openingAccum > params.cost - params.residual) return "The opening accumulated depreciation can't be more than the depreciable amount.";
  if (params.method === "SLM" && (!Number.isInteger(params.lifeMonths) || params.lifeMonths < 1 || params.lifeMonths > 600)) return "The useful life must be 1 to 600 months.";
  if (params.method === "WDV" && (params.wdvRate === null || params.wdvRate <= 0n || params.wdvRate > 1000000n)) return "The WDV rate must be more than 0% and at most 100%.";
  if (params.fyStartMonth < 1 || params.fyStartMonth > 12) return "The financial year must start in month 1 to 12.";
  try {
    parseDay(params.depStart);
    if (params.openingAsOf) parseDay(params.openingAsOf);
    if (params.disposedOn) parseDay(params.disposedOn);
  } catch {
    return "A date is not valid.";
  }
  return null;
}

// The monthly schedule from the start to untilMonth (inclusive). Months
// before the start are not listed. The same function is used to compute a
// period and to forecast, so a posted period always matches the schedule
// unless the asset's parameters changed (then the difference posts as an adjustment).
export function projectSchedule(params: DepParams, untilMonth: string): MonthRow[] {
  if (params.method === "NONE") return [];
  const problem = validateParams(params);
  if (problem) throw new Error(problem);
  const start = scheduleStart(params);
  const startNbv = params.cost - params.openingAccum;
  const depreciable = maxPaise(0n, startNbv - params.residual);
  const disposalDay = params.disposedOn ? parseDay(params.disposedOn) : null;
  const rows: MonthRow[] = [];
  const firstIndex = monthIndex(start.month);
  const lastIndex = monthIndex(untilMonth);
  let opening = startNbv;
  let accumulated = params.openingAccum;
  let fyOpening = startNbv;
  let currentFy = "";

  // SLM set-up.
  const lifeEndDay = addMonthsDay(params.depStart, params.lifeMonths); // exclusive
  const elapsedMonths = firstIndex - monthIndex(monthOf(params.depStart));
  const remainingMonths = params.lifeMonths - elapsedMonths;
  const remainingDays = lifeEndDay - start.day;
  let slmDoneSteps = 0; // months (MONTH) or days (DAY) charged so far

  for (let index = firstIndex; index <= lastIndex; index++) {
    const month = monthText(index);
    const fy = fyOf(month, params.fyStartMonth);
    if (fy.label !== currentFy) {
      currentFy = fy.label;
      fyOpening = opening;
    }
    const monthStart = Math.max(firstDay(month), start.day);
    let monthEnd = nextMonthFirstDay(month); // exclusive
    if (disposalDay !== null) monthEnd = Math.min(monthEnd, disposalDay);
    let daysInUse = Math.max(0, monthEnd - monthStart);
    const disposedThisMonthOrBefore = disposalDay !== null && disposalDay < nextMonthFirstDay(month);
    let charge = 0n;

    if (params.method === "SLM") {
      if (params.proRata === "MONTH") {
        const inLife = slmDoneSteps < remainingMonths;
        const counted = inLife && !disposedThisMonthOrBefore; // none in the month of disposal
        daysInUse = counted ? nextMonthFirstDay(month) - Math.max(firstDay(month), start.day) : 0;
        if (counted && remainingMonths > 0) {
          const n = BigInt(remainingMonths);
          charge = divRound(depreciable * BigInt(slmDoneSteps + 1), n) - divRound(depreciable * BigInt(slmDoneSteps), n);
          slmDoneSteps += 1;
        }
      } else {
        const lifeLimitedEnd = Math.min(monthEnd, lifeEndDay);
        const days = Math.max(0, lifeLimitedEnd - monthStart);
        daysInUse = days;
        if (days > 0 && remainingDays > 0) {
          const n = BigInt(remainingDays);
          charge = divRound(depreciable * BigInt(slmDoneSteps + days), n) - divRound(depreciable * BigInt(slmDoneSteps), n);
          slmDoneSteps += days;
        }
      }
    } else if (params.method === "WDV" && params.wdvRate !== null) {
      if (params.proRata === "MONTH") {
        const counted = !disposedThisMonthOrBefore;
        daysInUse = counted ? nextMonthFirstDay(month) - Math.max(firstDay(month), start.day) : 0;
        if (counted) charge = divRound(fyOpening * params.wdvRate, 12n * 1_000_000n);
      } else if (daysInUse > 0) {
        charge = divRound(fyOpening * params.wdvRate * BigInt(daysInUse), 1_000_000n * BigInt(daysInFy(month, params.fyStartMonth)));
      }
    }

    charge = maxPaise(0n, minPaise(charge, opening - params.residual)); // residual floor
    const closing = opening - charge;
    accumulated += charge;
    rows.push({ month, fy: fy.label, daysInUse, opening, charge, closing, accumulated });
    opening = closing;
  }
  return rows;
}

// Annual (financial-year) totals of a monthly schedule.
export function annualSchedule(rows: readonly MonthRow[]): YearRow[] {
  const years: YearRow[] = [];
  for (const row of rows) {
    const last = years[years.length - 1];
    if (last && last.fy === row.fy) {
      last.charge += row.charge;
      last.closing = row.closing;
      last.accumulated = row.accumulated;
    } else {
      years.push({ fy: row.fy, opening: row.opening, charge: row.charge, closing: row.closing, accumulated: row.accumulated });
    }
  }
  return years;
}

// The book value at the end of a day (for a disposal's gain or loss): the
// schedule to that month with the disposal date set to the next day.
export function bookValueOn(params: DepParams, date: string): { nbv: Paise; accumulated: Paise } {
  if (params.method === "NONE") return { nbv: params.cost - params.openingAccum, accumulated: params.openingAccum };
  const rows = projectSchedule({ ...params, disposedOn: dayText(parseDay(date) + 1) }, monthOf(date));
  const last = rows[rows.length - 1];
  return last ? { nbv: last.closing, accumulated: last.accumulated } : { nbv: params.cost - params.openingAccum, accumulated: params.openingAccum };
}
