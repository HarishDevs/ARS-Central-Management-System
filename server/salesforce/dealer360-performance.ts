import { literal, SECRET_FIELD } from "@/server/ai/connectors/salesforce-query";
import { assertSafe, Dealer360Refused, isAccountId } from "@/server/salesforce/dealer360-soql";
import { FY_MONTHS, fyIndex, fyLabel, fyStartYear, istYearMonth } from "@/server/salesforce/dealer360-analysis";
import { FY_WINDOW, type PerformanceSource } from "@/server/salesforce/dealer360-performance-config";
import type { FyFigures, Measure, SourceFigures } from "@/server/salesforce/dealer360-performance-math";
export * from "@/server/salesforce/dealer360-performance-math";

// v1.123.0 (D-728..D-734), v1.126.0 (D-754, D-755): Dealer 360 performance review, the pure part (no
// Salesforce calls; the loader is dealer360.ts). One aggregate query per
// source and account covers the last FY_WINDOW Indian financial years
// (April–March): COUNT and SUM grouped by calendar year and month in
// Salesforce, so the Yearly and Monthly tabs come from the same answer.

const USER_ID = /^005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

// ---------- the financial-year window ----------
export interface FyWindow {
  current: number; // start year of the current financial year (2026 for FY 2026-27)
  first: number; // start year of the oldest one read
  monthIndex: number; // 0 = April … 11 = March: this month in the current year
}
export function fyWindow(now: Date): FyWindow {
  const { year, month } = istYearMonth(now);
  const current = fyStartYear(year, month);
  return { current, first: current - (FY_WINDOW - 1), monthIndex: fyIndex(month) };
}

// ---------- SOQL ----------
// The fields a source needs before it can run at all (the lookup and the date).
export function sourceReadable(source: PerformanceSource, readable: ReadonlySet<string>): boolean {
  return readable.has(source.accountCheck ?? source.account) && readable.has(source.date) && (!source.only || readable.has(source.only.field));
}

function checkName(name: string): string {
  if (!FIELD.test(name) || SECRET_FIELD.test(name)) throw new Dealer360Refused("A protected field was about to be read; the query was stopped.");
  return name;
}
// v1.126.0: a lookup path (Dealer_TargetInvoice__r.Dealer__c): each part a field name.
function checkPath(path: string): string {
  const parts = path.split(".");
  if (parts.length > 3) throw new Dealer360Refused("A protected field was about to be read; the query was stopped.");
  parts.forEach(checkName);
  return path;
}

// v1.126.0 (D-754): the selected account(s) as a SOQL list: ids checked by
// pattern, at least one, never more than MAX_SCOPE_IDS (a parent and its sub-accounts).
export const MAX_SCOPE_IDS = 200;
export function idList(ids: readonly string[]): string {
  const unique = [...new Set(ids)];
  if (!unique.length || unique.length > MAX_SCOPE_IDS || !unique.every(isAccountId)) throw new Dealer360Refused("Not an account id.");
  return `(${unique.map((id) => `'${id}'`).join(", ")})`;
}

// The date column as grouped: a date-time is moved to India time first, so a
// lead created at 00:30 on 1 April counts in April.
const dateExpr = (source: PerformanceSource) => (source.dateKind === "datetime" ? `convertTimezone(${source.date})` : source.date);

// One aggregate SOQL for a source, an account and the window. Only fields the
// connected user may read are used (a missing quantity or value is left out
// and comes back as "—"); OWN adds the account's owner through the lookup.
// v1.126.0 (D-754): for the selected account(s) (Self, one sub-account, or All = the account and its sub-accounts).
export function buildPerformanceSoql(source: PerformanceSource, accountIds: string | readonly string[], now: Date, readable: ReadonlySet<string>, ownerId: string | null): string {
  const ids = idList(typeof accountIds === "string" ? [accountIds] : accountIds);
  if (ownerId !== null && !USER_ID.test(ownerId)) throw new Dealer360Refused("Unexpected Salesforce user id.");
  if (!sourceReadable(source, readable)) throw new Dealer360Refused("This source can't be read.");
  const { current, first } = fyWindow(now);
  const date = checkName(source.date);
  const day = dateExpr(source);
  const from = `${first}-04-01`;
  const to = `${current + 1}-03-31`;
  const where = [`${checkPath(source.account)} IN ${ids}`];
  if (source.dateKind === "datetime") where.push(`${date} >= ${from}T00:00:00+05:30`, `${date} <= ${to}T23:59:59+05:30`);
  else where.push(`${date} >= ${from}`, `${date} <= ${to}`);
  if (source.only && readable.has(source.only.field)) where.push(`${checkName(source.only.field)} = ${literal(source.only.equals)}`);
  if (source.excludeStatus && readable.has(source.excludeStatus.field) && source.excludeStatus.values.length) where.push(`${checkName(source.excludeStatus.field)} NOT IN (${source.excludeStatus.values.map((value) => literal(value)).join(", ")})`);
  if (ownerId !== null) where.push(`${checkPath(source.accountRelation)}.OwnerId = '${ownerId}'`);
  const select = [`CALENDAR_YEAR(${day}) calYear`, `CALENDAR_MONTH(${day}) calMonth`, "COUNT(Id) n"];
  if (source.quantity && readable.has(source.quantity)) select.push(`SUM(${checkName(source.quantity)}) qty`);
  if (source.value && readable.has(source.value)) select.push(`SUM(${checkName(source.value)}) amt`);
  if (source.converted?.quantity && readable.has(source.converted.quantity)) select.push(`SUM(${checkName(source.converted.quantity)}) convQty`);
  else if (source.conversion && readable.has(source.conversion.quantity)) select.push(`SUM(${checkName(source.conversion.quantity)}) convQty`);
  const group = [`CALENDAR_YEAR(${day})`, `CALENDAR_MONTH(${day})`];
  if (source.groupBy && readable.has(source.groupBy)) {
    select.push(`${checkName(source.groupBy)} grp`);
    group.push(source.groupBy);
  }
  return assertSafe(`SELECT ${select.join(", ")} FROM ${checkName(source.object)} WHERE ${where.join(" AND ")} WITH USER_MODE GROUP BY ${group.join(", ")}`);
}

// ---------- answers into numbers ----------
export interface AggregateRow {
  year: number;
  month: number; // 1..12
  count: number;
  quantity: number | null; // null = not read (field hidden)
  value: number | null;
  convertedQuantity: number | null;
  group: string | null;
}
const numberOrNull = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
export function aggregateRowsOf(records: readonly Record<string, unknown>[]): AggregateRow[] {
  const rows: AggregateRow[] = [];
  for (const record of records) {
    const year = Number(record.calYear);
    const month = Number(record.calMonth);
    if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) continue;
    rows.push({
      year,
      month,
      count: numberOrNull(record.n) ?? 0,
      quantity: "qty" in record ? (numberOrNull(record.qty) ?? 0) : null,
      value: "amt" in record ? (numberOrNull(record.amt) ?? 0) : null,
      convertedQuantity: "convQty" in record ? (numberOrNull(record.convQty) ?? 0) : null,
      group: typeof record.grp === "string" && record.grp.trim() ? record.grp.trim() : null,
    });
  }
  return rows;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const emptyMeasure = (quantity: boolean, value: boolean, converted: boolean, convertedQuantity: boolean): Measure => ({
  count: 0,
  quantity: quantity ? 0 : null,
  value: value ? 0 : null,
  ...(converted ? { converted: 0, convertedQuantity: convertedQuantity ? 0 : null } : {}),
});
function add(into: Measure, row: { count: number; quantity: number | null; value: number | null; converted?: number; convertedQuantity?: number | null }) {
  into.count += row.count;
  if (into.quantity !== null && row.quantity !== null) into.quantity = round2(into.quantity + row.quantity);
  if (into.value !== null && row.value !== null) into.value = round2(into.value + row.value);
  if (into.converted !== undefined) into.converted += row.converted ?? 0;
  if (into.convertedQuantity !== undefined && into.convertedQuantity !== null && row.convertedQuantity != null) into.convertedQuantity = round2(into.convertedQuantity + row.convertedQuantity);
}

// Rows into financial years (newest first) and months (April first). Months of
// the current year still to come are null; rows outside the window are ignored.
export function figuresOf(source: PerformanceSource, rows: readonly AggregateRow[], now: Date, readable: ReadonlySet<string>): SourceFigures {
  const window = fyWindow(now);
  const hasQuantity = Boolean(source.quantity && readable.has(source.quantity));
  const hasValue = Boolean(source.value && readable.has(source.value));
  const converted = Boolean(source.converted && readable.has(source.converted.field));
  const convertedQuantity = Boolean(source.converted?.quantity && readable.has(source.converted.quantity));
  const conversion = Boolean(source.conversion && readable.has(source.conversion.quantity)); // v1.126.0: every record's converted quantity
  const blank = () => emptyMeasure(hasQuantity, hasValue, converted || conversion, convertedQuantity || conversion);
  const years: FyFigures[] = [];
  for (let fy = window.current; fy >= window.first; fy -= 1) {
    years.push({
      fy,
      label: fyLabel(fy),
      months: FY_MONTHS.map((_, index) => (fy === window.current && index > window.monthIndex ? null : blank())),
      total: blank(),
      ...(source.groupBy ? { groups: {} } : {}),
    });
  }
  const convertedValues = new Set(source.converted?.values ?? []);
  for (const row of rows) {
    const fy = fyStartYear(row.year, row.month);
    const year = years.find((item) => item.fy === fy);
    if (!year) continue;
    const month = year.months[fyIndex(row.month)];
    if (!month) continue; // a month to come (a future-dated record) isn't shown
    const isConverted = converted && row.group !== null && convertedValues.has(row.group);
    const part = { count: row.count, quantity: row.quantity, value: row.value, converted: isConverted ? row.count : 0, convertedQuantity: isConverted || conversion ? row.convertedQuantity : 0 };
    add(month, part);
    add(year.total, part);
    if (year.groups) {
      const name = row.group ?? "No status";
      year.groups[name] = (year.groups[name] ?? 0) + row.count;
    }
  }
  return { key: source.key, label: source.label, status: "OK", hasQuantity, hasValue, years };
}

export function unavailableFigures(source: PerformanceSource, status: "NOT_READABLE" | "UNAVAILABLE"): SourceFigures {
  return { key: source.key, label: source.label, status, hasQuantity: false, hasValue: false, years: [] };
}

// The financial years worth offering in the selector: the current one, back
// to the oldest with any figure in any of the sources (at most the window).
export function availableYears(sources: readonly SourceFigures[], now: Date): number[] {
  const window = fyWindow(now);
  let oldest = window.current;
  for (const source of sources)
    for (const year of source.years)
      if (year.total.count > 0 || (year.total.quantity ?? 0) !== 0 || (year.total.value ?? 0) !== 0) oldest = Math.min(oldest, year.fy);
  const out: number[] = [];
  for (let fy = window.current; fy >= oldest; fy -= 1) out.push(fy);
  return out;
}

// The address bar's ?fy= (a start year inside the window), else the current year.
export function parseFy(value: string | string[] | undefined, now: Date): number {
  const window = fyWindow(now);
  const one = Array.isArray(value) ? value[0] : value;
  const n = Number.parseInt(one ?? "", 10);
  return Number.isInteger(n) && n >= window.first && n <= window.current ? n : window.current;
}
