import {
  ALL_DETAIL_FIELDS,
  NEVER_FIELDS,
  type AccountField,
  type FieldKind,
} from "@/server/salesforce/dealer360-config";
import {
  assertSafe,
  Dealer360Refused,
  isAccountId,
  type FieldValue,
} from "@/server/salesforce/dealer360-soql";
import { SECRET_FIELD } from "@/server/ai/connectors/salesforce-query";

// v1.122.0 (D-720..D-727): Dealer 360 Overview, the analysis of one dealer.
// Pure (no Salesforce calls): the server loader is dealer360-insights.ts.
//  - KPI maths: Target Achievement % = Actual ÷ Target (never ÷ 0), Year to
//    Year Growth from the field, or computed from the two actuals (labelled
//    computed), credit used = Ledger Balance ÷ Credit Limit.
//  - The month-by-month chart: Indian financial year (April to March), from the
//    dealer's Salesforce invoices (Invoice__c, linked by Dealer / Distributor),
//    summed by month in Salesforce (GROUP BY), cancelled invoices left out.
//  - Recent Activity: Account field history (AccountHistory), only for fields
//    Dealer 360 already shows; KYC, credentials and VAN are never asked for. If
//    history can't be read, events are derived from the account's own dates.

// ---------- numbers ----------
export const num = (value: FieldValue | undefined): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

// Actual ÷ Target as a percentage; null when either is missing or Target isn't positive.
export function achievementPercent(
  actual: number | null,
  target: number | null,
): number | null {
  if (actual === null || target === null || target <= 0) return null;
  return (actual / target) * 100;
}

// Year to Year Growth: Salesforce's own field when it has a value; otherwise
// (Current Year Actual − Previous Year Actual) ÷ Previous Year Actual, marked
// computed. Null when neither can be worked out (no previous actual, or 0).
export function yearGrowth(
  field: number | null,
  currentActual: number | null,
  previousActual: number | null,
): { value: number; computed: boolean } | null {
  if (field !== null) return { value: field, computed: false };
  if (currentActual === null || previousActual === null || previousActual <= 0)
    return null;
  return {
    value: ((currentActual - previousActual) / previousActual) * 100,
    computed: true,
  };
}

// Ledger Balance as a share of the Credit Limit (0..∞; the bar is capped at 100).
export function creditUsedPercent(
  ledger: number | null,
  limit: number | null,
): number | null {
  if (ledger === null || limit === null || limit <= 0) return null;
  return (Math.max(0, ledger) / limit) * 100;
}

// ---------- the Indian financial year (April to March), in India time ----------
export const FY_MONTHS = [
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
  "Jan",
  "Feb",
  "Mar",
] as const;
const IST_MS = 5.5 * 60 * 60 * 1000;

// Year and month (1..12) of an instant in India time.
export function istYearMonth(now: Date): { year: number; month: number } {
  const ist = new Date(now.getTime() + IST_MS);
  return { year: ist.getUTCFullYear(), month: ist.getUTCMonth() + 1 };
}
// The calendar year the financial year containing (year, month) starts in.
export const fyStartYear = (year: number, month: number): number =>
  month >= 4 ? year : year - 1;
// 0 = April … 11 = March.
export const fyIndex = (month: number): number => (month + 8) % 12;
export const fyLabel = (startYear: number): string =>
  `FY ${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;

export interface MonthTotal {
  year: number;
  month: number; // 1..12
  quantity: number;
}

export interface MonthlySeries {
  labels: string[]; // Apr … Mar
  currentLabel: string; // FY 2026-27
  previousLabel: string; // FY 2025-26
  current: (number | null)[]; // null = a month still to come
  previous: (number | null)[];
  currentTotal: number;
  previousTotal: number;
  previousSamePeriod: number; // the previous year up to the same month (like for like)
}

// Monthly totals into the two financial years. A month with no invoices is 0;
// a month of the current year still to come is null (the line stops there).
// Totals outside the two years are ignored.
export function bucketByFinancialYear(
  rows: readonly MonthTotal[],
  now: Date,
): MonthlySeries {
  const today = istYearMonth(now);
  const fy = fyStartYear(today.year, today.month);
  const elapsed = fyIndex(today.month); // months before this one in the current year
  const current: (number | null)[] = FY_MONTHS.map((_, index) =>
    index <= elapsed ? 0 : null,
  );
  const previous: (number | null)[] = FY_MONTHS.map(() => 0);
  for (const row of rows) {
    if (
      !Number.isInteger(row.year) ||
      !Number.isInteger(row.month) ||
      row.month < 1 ||
      row.month > 12 ||
      !Number.isFinite(row.quantity)
    )
      continue;
    const start = fyStartYear(row.year, row.month);
    const index = fyIndex(row.month);
    if (start === fy && current[index] !== null)
      current[index] = round2((current[index] ?? 0) + row.quantity);
    else if (start === fy - 1)
      previous[index] = round2((previous[index] ?? 0) + row.quantity);
  }
  const sum = (values: readonly (number | null)[]) =>
    round2(values.reduce<number>((total, value) => total + (value ?? 0), 0));
  return {
    labels: [...FY_MONTHS],
    currentLabel: fyLabel(fy),
    previousLabel: fyLabel(fy - 1),
    current,
    previous,
    currentTotal: sum(current),
    previousTotal: sum(previous),
    previousSamePeriod: sum(previous.slice(0, elapsed + 1)),
  };
}
const round2 = (value: number) => Math.round(value * 100) / 100;

// ---------- the invoice source (D-721) ----------
// Which Invoice__c fields make the monthly series. Quantity in metric tonnes
// (Total Weight in MT); the owner can switch it (Q-045).
export const INVOICE_SOURCE = {
  object: "Invoice__c",
  account: "Dealer_Distributor__c",
  accountRelation: "Dealer_Distributor__r",
  date: "Invoice_Date__c",
  quantity: "Total_Weight_in_MT__c",
  status: "Status__c",
  cancelled: "Canceled",
  unit: "MT",
} as const;
const USER_ID = /^005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;

// Can the monthly query run with what the connected user may read?
export function invoiceSourceReadable(readable: ReadonlySet<string>): boolean {
  return [
    INVOICE_SOURCE.account,
    INVOICE_SOURCE.date,
    INVOICE_SOURCE.quantity,
  ].every((name) => readable.has(name));
}

// One aggregate query: this account's invoices in the two financial years,
// summed by calendar year and month in Salesforce. Only dates and a quantity
// are read; nothing else from an invoice (never its PAN / GST / bank details).
export function buildMonthlySoql(
  accountId: string,
  now: Date,
  readable: ReadonlySet<string>,
  ownerId: string | null,
): string {
  if (!isAccountId(accountId)) throw new Dealer360Refused("Not an account id.");
  if (ownerId !== null && !USER_ID.test(ownerId))
    throw new Dealer360Refused("Unexpected Salesforce user id.");
  const { year, month } = istYearMonth(now);
  const fy = fyStartYear(year, month);
  const {
    account,
    accountRelation,
    date,
    quantity,
    status,
    cancelled,
    object,
  } = INVOICE_SOURCE;
  const where = [
    `${account} = '${accountId}'`,
    `${date} >= ${fy - 1}-04-01`,
    `${date} <= ${fy + 1}-03-31`,
  ];
  if (readable.has(status)) where.push(`${status} != '${cancelled}'`);
  if (ownerId !== null) where.push(`${accountRelation}.OwnerId = '${ownerId}'`);
  for (const name of [account, date, quantity, status])
    if (SECRET_FIELD.test(name))
      throw new Dealer360Refused(
        "A protected field was about to be read; the query was stopped.",
      );
  return assertSafe(
    `SELECT CALENDAR_YEAR(${date}) calYear, CALENDAR_MONTH(${date}) calMonth, SUM(${quantity}) qty FROM ${object} WHERE ${where.join(" AND ")} WITH USER_MODE GROUP BY CALENDAR_YEAR(${date}), CALENDAR_MONTH(${date})`,
  );
}

export function monthTotalsOf(
  records: readonly Record<string, unknown>[],
): MonthTotal[] {
  return records
    .map((record) => ({
      year: Number(record.calYear),
      month: Number(record.calMonth),
      quantity:
        record.qty === null || record.qty === undefined
          ? 0
          : Number(record.qty),
    }))
    .filter(
      (row) =>
        Number.isInteger(row.year) &&
        Number.isInteger(row.month) &&
        Number.isFinite(row.quantity),
    );
}

// ---------- Recent Activity (D-722) ----------
// Fields whose changes may be shown: those Dealer 360 already shows, minus
// KYC / credentials / VAN (and anything that looks secret), plus "created".
export const HISTORY_LIMIT = 5;
const HISTORY_FETCH = 25;
export function historyFields(readable: ReadonlySet<string>): AccountField[] {
  return ALL_DETAIL_FIELDS.filter(
    (field) =>
      readable.has(field.name) &&
      field.kind !== "executive" && // v1.126.0 (D-757): a lookup's history row names the employee CODE, never shown
      !NEVER_FIELDS.includes(field.name) &&
      !SECRET_FIELD.test(field.name) &&
      !SECRET_FIELD.test(field.label),
  );
}

export function buildHistorySoql(
  accountId: string,
  fields: readonly AccountField[],
): string {
  if (!isAccountId(accountId)) throw new Dealer360Refused("Not an account id.");
  // History names a lookup by its relationship (Parent for ParentId).
  const names = [
    "created",
    ...fields.map((field) =>
      field.name === "ParentId" ? "Parent" : field.name,
    ),
  ];
  return assertSafe(
    `SELECT Field, OldValue, NewValue, CreatedDate FROM AccountHistory WHERE AccountId = '${accountId}' AND Field IN (${names.map((name) => `'${name}'`).join(", ")}) WITH USER_MODE ORDER BY CreatedDate DESC LIMIT ${HISTORY_FETCH}`,
  );
}

export interface ActivityEvent {
  at: string | null; // ISO; null = no date recorded
  title: string;
  detail?: string;
}
export interface Activity {
  source: "HISTORY" | "DERIVED";
  events: ActivityEvent[];
}

const SF_ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const isoOf = (text: string) => text.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
const short = (text: string) =>
  text.length > 60 ? `${text.slice(0, 59)}…` : text;

// History rows into events: field label and old → new (lookups by name; the
// row of raw ids Salesforce also writes for a lookup is dropped).
export function historyEvents(
  records: readonly Record<string, unknown>[],
  fields: readonly AccountField[],
  format: (value: FieldValue, kind: FieldKind) => string,
): ActivityEvent[] {
  const byName = new Map(
    fields.map((field) => [
      field.name === "ParentId" ? "Parent" : field.name,
      field,
    ]),
  );
  const events: ActivityEvent[] = [];
  for (const record of records) {
    const name = typeof record.Field === "string" ? record.Field : "";
    const at =
      typeof record.CreatedDate === "string" ? isoOf(record.CreatedDate) : null;
    if (name === "created") {
      events.push({ at, title: "Account created in Salesforce" });
      continue;
    }
    const field = byName.get(name);
    if (!field || NEVER_FIELDS.includes(field.name) || SECRET_FIELD.test(name))
      continue; // never anything else
    const values = [record.OldValue, record.NewValue].map((value) =>
      value === undefined || value === null || value === ""
        ? null
        : typeof value === "string" ||
            typeof value === "number" ||
            typeof value === "boolean"
          ? value
          : null,
    );
    if (
      (field.kind === "lookup" || field.kind === "executive") && // v1.126.0: never an executive's raw id
      values.some((value) => typeof value === "string" && SF_ID.test(value))
    )
      continue;
    const kind: FieldKind = field.kind === "lookup" || field.kind === "executive" ? "text" : field.kind;
    const [from, to] = values.map((value) =>
      short(format(value as FieldValue, kind)),
    );
    events.push({
      at,
      title: `${field.label} changed`,
      detail: `${from} → ${to}`,
    });
    if (events.length >= HISTORY_LIMIT) break;
  }
  return events;
}

// Without history: what the account's own dates say happened, newest first.
export function derivedEvents(
  values: Record<string, FieldValue>,
): ActivityEvent[] {
  const text = (name: string) =>
    typeof values[name] === "string" && String(values[name]).trim()
      ? String(values[name]).trim()
      : null;
  const when = (name: string) => {
    const value = text(name);
    return value ? isoOf(value) : null;
  };
  const events: ActivityEvent[] = [];
  const modified = when("Modified_Date_ERP__c");
  if (modified)
    events.push({
      at: modified,
      title: "Account updated from ERP",
      ...(text("Modified_By_ERP__c")
        ? { detail: `By ${text("Modified_By_ERP__c")}` }
        : {}),
    });
  const login = when("Last_Login__c") ?? when("DMS_Last_Login_Date__c");
  if (login)
    events.push({
      at: login,
      title: "Dealer last signed in",
      ...(text("Login_Status__c")
        ? { detail: `Login status: ${text("Login_Status__c")}` }
        : {}),
    });
  const authorized = when("Last_Authorized_Date__c");
  if (authorized) events.push({ at: authorized, title: "Last authorised" });
  const created = when("Created_Date_ERP__c");
  if (created)
    events.push({
      at: created,
      title: "Account created in ERP",
      ...(text("Created_BY_ERP__c")
        ? { detail: `By ${text("Created_BY_ERP__c")}` }
        : {}),
    });
  events.sort((a, b) => Date.parse(b.at ?? "") - Date.parse(a.at ?? ""));
  const visit = text("Last_Visit_Detail__c");
  if (visit)
    events.push({ at: null, title: "Last visit linked", detail: visit });
  return events.slice(0, HISTORY_LIMIT);
}

// ---------- map (D-723) ----------
export interface Coordinates {
  lat: number;
  lon: number;
}
// A real position only: both numbers, inside the globe, and not 0,0.
export function coordinatesOf(
  lat: FieldValue | undefined,
  lon: FieldValue | undefined,
): Coordinates | null {
  const a = num(lat ?? null);
  const b = num(lon ?? null);
  if (
    a === null ||
    b === null ||
    Math.abs(a) > 90 ||
    Math.abs(b) > 180 ||
    (a === 0 && b === 0)
  )
    return null;
  return { lat: a, lon: b };
}
// OpenStreetMap's embeddable map around a point, with a marker (about 2 km across).
export function osmEmbedUrl({ lat, lon }: Coordinates): string {
  const d = 0.01;
  const bbox = [lon - d, lat - d, lon + d, lat + d]
    .map((value) => value.toFixed(5))
    .join(",");
  return `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(bbox)}&layer=mapnik&marker=${encodeURIComponent(`${lat.toFixed(6)},${lon.toFixed(6)}`)}`;
}
export function googleMapsUrl({ lat, lon }: Coordinates): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${lat.toFixed(6)},${lon.toFixed(6)}`)}`;
}

// ---------- links to related Salesforce records (D-724) ----------
// The org's Lightning address of another record, from the account's own
// (already checked) "Open in Salesforce" address.
const OBJECT = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;
export function relatedRecordUrl(
  accountUrl: string | null,
  object: string,
  id: unknown,
): string | null {
  if (
    !accountUrl ||
    typeof id !== "string" ||
    !SF_ID.test(id) ||
    !OBJECT.test(object)
  )
    return null;
  const match = /^(.*\/lightning\/r\/)Account\/[A-Za-z0-9]+\/view$/.exec(
    accountUrl,
  );
  return match ? `${match[1]}${object}/${id}/view` : null;
}
