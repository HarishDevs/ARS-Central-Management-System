import { literal, SECRET_FIELD } from "@/server/ai/connectors/salesforce-query";
import { assertSafe, containsLiteral, Dealer360Refused, MAX_OFFSET } from "@/server/salesforce/dealer360-soql";
import { NEVER_FIELDS } from "@/server/salesforce/dealer360-config";
import { fyStartYear, istYearMonth } from "@/server/salesforce/dealer360-analysis";
import { FY_WINDOW } from "@/server/salesforce/dealer360-performance-config";
import { idList } from "@/server/salesforce/dealer360-performance";
import {
  EXECUTIVE,
  HISTORY_ROWS,
  LEAD,
  LIST_PAGE_SIZE,
  ORDER,
  ORDER_STATUS,
  ORDER_STATUS_ORDER,
  SITE_CLOSED,
  VISIT,
  type RecordField,
} from "@/server/salesforce/dealer360-sss-config";

// v1.126.0 (D-759..D-764): Dealer 360's Site Leads, Secondary Orders and
// Executive Performance, the pure part (no Salesforce calls; the loader is
// dealer360-sss-loader.ts). People never write SOQL: filter values are quoted
// literals or checked ids, search text is escaped, every field comes from
// dealer360-sss-config.ts and is used only when the connected user may read it,
// and every query runs WITH USER_MODE. The account ids come from the account
// selector (D-754), already found under the person's scope; OWN also adds the
// owner through the dealer lookup.

export const SF_ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const USER_ID = /^005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const isRecordId = (value: unknown): value is string => typeof value === "string" && SF_ID.test(value);

function name(field: string): string {
  if (!FIELD.test(field) || SECRET_FIELD.test(field) || NEVER_FIELDS.includes(field)) throw new Dealer360Refused("A protected field was about to be read; the query was stopped.");
  return field;
}
function path(text: string): string {
  const parts = text.split(".");
  if (parts.length > 3) throw new Dealer360Refused("A protected field was about to be read; the query was stopped.");
  parts.forEach(name);
  return text;
}
const recordIdList = (ids: readonly string[]) => {
  const unique = [...new Set(ids)].filter(isRecordId);
  if (!unique.length) throw new Dealer360Refused("Not a record id.");
  return `(${unique.slice(0, 200).map((id) => `'${id}'`).join(", ")})`;
};

// ---------- the filters (D-763) ----------
// Period: one financial year (?fy=2026), every date (?fy=all or nothing on the
// list tabs), or a date range (?from=YYYY-MM-DD&to=…, which wins over fy).
export type Period = { kind: "all" } | { kind: "fy"; fy: number } | { kind: "range"; from: string | null; to: string | null };
export interface SssFilters {
  period: Period;
  status: string | null; // a secondary order's or a site lead's status
  siteStatus: string | null; // a site lead's site status
  executive: string | null; // an Executive (Employee__c) id, or "none" = not assigned
  mde: string | null; // secondary orders' MDE/BD
  site: string | null; // secondary orders of one site lead
  q: string; // search (number / site name)
  page: number;
}
const MAX_PAGE = Math.floor(MAX_OFFSET / LIST_PAGE_SIZE) + 1;
const clean = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max) : "");
const validDay = (value: string) => DAY.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? value : null;

export function parseSssFilters(params: Record<string, string | string[] | undefined>, now: Date, defaultPeriod: "all" | "fy" = "all"): SssFilters {
  const one = (key: string) => {
    const value = params[key];
    return Array.isArray(value) ? value[0] : value;
  };
  const { year, month } = istYearMonth(now);
  const current = fyStartYear(year, month);
  const from = validDay(clean(one("from"), 10));
  const to = validDay(clean(one("to"), 10));
  const fyText = clean(one("fy"), 6);
  const fy = Number.parseInt(fyText, 10);
  let period: Period;
  if (from || to) period = { kind: "range", from, to: to && from && to < from ? from : to };
  else if (fyText === "all") period = { kind: "all" };
  else if (Number.isInteger(fy) && fy >= current - (FY_WINDOW - 1) && fy <= current) period = { kind: "fy", fy };
  else period = defaultPeriod === "fy" ? { kind: "fy", fy: current } : { kind: "all" };
  const id = (key: string) => {
    const value = clean(one(key), 18);
    return value === "none" ? "none" : isRecordId(value) ? value : null;
  };
  const page = Number.parseInt(one("p") ?? "1", 10);
  return {
    period,
    status: clean(one("status"), 60) || null,
    siteStatus: clean(one("sstatus"), 60) || null,
    executive: id("exec"),
    mde: id("mde"),
    site: (() => {
      const value = id("site");
      return value === "none" ? null : value;
    })(),
    q: clean(one("q"), 60),
    page: Number.isFinite(page) ? Math.min(MAX_PAGE, Math.max(1, page)) : 1,
  };
}

// The period as the inclusive day range it covers (null = open), India dates.
export function periodDays(period: Period): { from: string | null; to: string | null } {
  if (period.kind === "all") return { from: null, to: null };
  if (period.kind === "fy") return { from: `${period.fy}-04-01`, to: `${period.fy + 1}-03-31` };
  return { from: period.from, to: period.to };
}
function dateClauses(field: string, kind: "date" | "datetime", period: Period): string[] {
  const { from, to } = periodDays(period);
  const out: string[] = [];
  if (kind === "datetime") {
    if (from) out.push(`${name(field)} >= ${from}T00:00:00+05:30`);
    if (to) out.push(`${name(field)} <= ${to}T23:59:59+05:30`);
  } else {
    if (from) out.push(`${name(field)} >= ${from}`);
    if (to) out.push(`${name(field)} <= ${to}`);
  }
  return out;
}
function ownerClause(relation: string, ownerId: string | null): string[] {
  if (ownerId === null) return [];
  if (!USER_ID.test(ownerId)) throw new Dealer360Refused("Unexpected Salesforce user id.");
  return [`${path(relation)}.OwnerId = '${ownerId}'`];
}
const idFilter = (field: string, value: string | null, readable: ReadonlySet<string>) => (value && readable.has(field) ? [value === "none" ? `${name(field)} = null` : `${name(field)} = '${value}'`] : []);

// ---------- columns ----------
// The configured fields this connected user may read; a lookup's display path
// only when its own field is readable (and, if named, the related field too).
export function readableRecordFields(fields: readonly RecordField[], readable: ReadonlySet<string>, related: Record<string, ReadonlySet<string> | null> = {}): RecordField[] {
  return fields.filter((field) => {
    if (!readable.has(field.name) || SECRET_FIELD.test(field.name) || SECRET_FIELD.test(field.label)) return false;
    if (field.needs) return Boolean(related[field.needs.object]?.has(field.needs.field));
    return true;
  });
}
export function recordColumns(fields: readonly RecordField[]): string[] {
  const out = new Set<string>(["Id"]);
  for (const field of fields) {
    out.add(name(field.name));
    if (field.kind === "lookup" && field.relation) out.add(path(field.relation));
  }
  return [...out];
}

export type CellValue = string | number | boolean | null;
export interface RecordRow {
  id: string;
  values: Record<string, CellValue>; // by field name; a lookup = its display value, an executive = its id (named later)
}
// One record as plain values (only configured fields; nothing else Salesforce returned).
export function rowOf(record: Record<string, unknown>, fields: readonly RecordField[]): RecordRow | null {
  if (!isRecordId(record.Id)) return null;
  const values: Record<string, CellValue> = {};
  for (const field of fields) {
    let raw: unknown = record[field.name];
    if (field.kind === "lookup" && field.relation) {
      raw = field.relation.split(".").reduce<unknown>((value, part) => (value && typeof value === "object" ? (value as Record<string, unknown>)[part] : undefined), record);
    }
    values[field.name] = raw === undefined || raw === null || raw === "" ? null : typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean" ? raw : String(raw);
  }
  return { id: record.Id as string, values };
}

// ---------- site leads ----------
function leadWhere(ids: readonly string[], filters: SssFilters, readable: ReadonlySet<string>, ownerId: string | null, withStatus = true): string[] {
  const where = [`${name(LEAD.account)} IN ${idList(ids)}`, ...ownerClause(LEAD.accountRelation, ownerId), ...dateClauses(LEAD.date, LEAD.dateKind, filters.period)];
  if (withStatus && filters.status && readable.has(LEAD.status)) where.push(`${LEAD.status} = ${literal(filters.status)}`);
  if (withStatus && filters.siteStatus && readable.has(LEAD.siteStatus)) where.push(filters.siteStatus === "none" ? `${LEAD.siteStatus} = null` : `${LEAD.siteStatus} = ${literal(filters.siteStatus)}`);
  where.push(...idFilter(LEAD.executive, filters.executive, readable));
  if (filters.q) {
    const pattern = containsLiteral(filters.q);
    const searchable = LEAD.search.filter((field) => readable.has(field)).map((field) => `${field} LIKE ${pattern}`);
    if (searchable.length) where.push(`(${searchable.join(" OR ")})`);
  }
  return where;
}
export function buildLeadListSoql(ids: readonly string[], filters: SssFilters, fields: readonly RecordField[], readable: ReadonlySet<string>, ownerId: string | null): string {
  const offset = Math.min((filters.page - 1) * LIST_PAGE_SIZE, MAX_OFFSET);
  return assertSafe(`SELECT ${recordColumns(fields).join(", ")} FROM ${LEAD.object} WHERE ${leadWhere(ids, filters, readable, ownerId).join(" AND ")} WITH USER_MODE ORDER BY CreatedDate DESC, Id DESC LIMIT ${LIST_PAGE_SIZE}${offset ? ` OFFSET ${offset}` : ""}`);
}
export function buildLeadCountSoql(ids: readonly string[], filters: SssFilters, readable: ReadonlySet<string>, ownerId: string | null): string {
  return assertSafe(`SELECT COUNT() FROM ${LEAD.object} WHERE ${leadWhere(ids, filters, readable, ownerId).join(" AND ")} WITH USER_MODE`);
}
// The summary behind the tab's tiles, status distributions and executive
// choices: counts and quantities grouped by status, site status and executive
// (the period and executive filters apply; the status filters don't, so the
// distribution shows every status).
export function buildLeadSummarySoql(ids: readonly string[], filters: SssFilters, readable: ReadonlySet<string>, ownerId: string | null): string {
  const groups = [LEAD.status, LEAD.siteStatus, LEAD.executive].filter((field) => readable.has(field));
  const select = [...groups.map((field) => name(field)), "COUNT(Id) n"];
  if (readable.has(LEAD.required)) select.push(`SUM(${LEAD.required}) req`);
  if (readable.has(LEAD.converted)) select.push(`SUM(${LEAD.converted}) conv`);
  const where = leadWhere(ids, { ...filters, q: "" }, readable, ownerId, false);
  return assertSafe(`SELECT ${select.join(", ")} FROM ${LEAD.object} WHERE ${where.join(" AND ")} WITH USER_MODE${groups.length ? ` GROUP BY ${groups.join(", ")}` : ""}`);
}
export function buildLeadDetailSoql(leadId: string, ids: readonly string[], fields: readonly RecordField[], ownerId: string | null): string {
  if (!isRecordId(leadId)) throw new Dealer360Refused("Not a record id.");
  const where = [`Id = '${leadId}'`, `${LEAD.account} IN ${idList(ids)}`, ...ownerClause(LEAD.accountRelation, ownerId)];
  return assertSafe(`SELECT ${recordColumns(fields).join(", ")} FROM ${LEAD.object} WHERE ${where.join(" AND ")} WITH USER_MODE LIMIT 1`);
}

// ---------- secondary orders ----------
function orderWhere(ids: readonly string[], filters: SssFilters, readable: ReadonlySet<string>, ownerId: string | null, withStatus = true): string[] {
  const where = [`${name(ORDER.account)} IN ${idList(ids)}`, ...ownerClause(ORDER.accountRelation, ownerId), ...dateClauses(ORDER.date, ORDER.dateKind, filters.period)];
  if (withStatus && filters.status && readable.has(ORDER.status)) where.push(`${ORDER.status} = ${literal(filters.status)}`);
  where.push(...idFilter(ORDER.executive, filters.executive, readable), ...idFilter(ORDER.mde, filters.mde, readable));
  if (filters.site && readable.has(ORDER.site)) where.push(`${ORDER.site} = '${filters.site}'`);
  if (filters.q) where.push(`Name LIKE ${containsLiteral(filters.q)}`);
  return where;
}
export function buildOrderListSoql(ids: readonly string[], filters: SssFilters, fields: readonly RecordField[], readable: ReadonlySet<string>, ownerId: string | null): string {
  const offset = Math.min((filters.page - 1) * LIST_PAGE_SIZE, MAX_OFFSET);
  return assertSafe(`SELECT ${recordColumns(fields).join(", ")} FROM ${ORDER.object} WHERE ${orderWhere(ids, filters, readable, ownerId).join(" AND ")} WITH USER_MODE ORDER BY ${ORDER.date} DESC, Id DESC LIMIT ${LIST_PAGE_SIZE}${offset ? ` OFFSET ${offset}` : ""}`);
}
export function buildOrderCountSoql(ids: readonly string[], filters: SssFilters, readable: ReadonlySet<string>, ownerId: string | null): string {
  return assertSafe(`SELECT COUNT() FROM ${ORDER.object} WHERE ${orderWhere(ids, filters, readable, ownerId).join(" AND ")} WITH USER_MODE`);
}
export function buildOrderSummarySoql(ids: readonly string[], filters: SssFilters, readable: ReadonlySet<string>, ownerId: string | null): string {
  const groups = [ORDER.status, ORDER.executive, ORDER.mde].filter((field) => readable.has(field));
  const select = [...groups.map((field) => name(field)), "COUNT(Id) n"];
  if (readable.has(ORDER.required)) select.push(`SUM(${ORDER.required}) req`);
  if (readable.has(ORDER.converted)) select.push(`SUM(${ORDER.converted}) conv`);
  const where = orderWhere(ids, { ...filters, q: "" }, readable, ownerId, false);
  return assertSafe(`SELECT ${select.join(", ")} FROM ${ORDER.object} WHERE ${where.join(" AND ")} WITH USER_MODE${groups.length ? ` GROUP BY ${groups.join(", ")}` : ""}`);
}
export function buildOrderDetailSoql(orderId: string, ids: readonly string[], fields: readonly RecordField[], ownerId: string | null): string {
  if (!isRecordId(orderId)) throw new Dealer360Refused("Not a record id.");
  const where = [`Id = '${orderId}'`, `${ORDER.account} IN ${idList(ids)}`, ...ownerClause(ORDER.accountRelation, ownerId)];
  return assertSafe(`SELECT ${recordColumns(fields).join(", ")} FROM ${ORDER.object} WHERE ${where.join(" AND ")} WITH USER_MODE LIMIT 1`);
}
// A site lead's secondary orders with the selected account(s), oldest first (the site's story).
export function buildLeadOrdersSoql(leadId: string, ids: readonly string[], fields: readonly RecordField[], ownerId: string | null, limit: number): string {
  if (!isRecordId(leadId)) throw new Dealer360Refused("Not a record id.");
  const where = [`${ORDER.site} = '${leadId}'`, `${ORDER.account} IN ${idList(ids)}`, ...ownerClause(ORDER.accountRelation, ownerId)];
  return assertSafe(`SELECT ${recordColumns(fields).join(", ")} FROM ${ORDER.object} WHERE ${where.join(" AND ")} WITH USER_MODE ORDER BY ${ORDER.date} ASC, Id ASC LIMIT ${limit}`);
}

// ---------- visits ----------
// A site lead's visits and follow-ups, newest first.
export function buildSiteVisitsSoql(leadId: string, fields: readonly RecordField[], limit: number): string {
  if (!isRecordId(leadId)) throw new Dealer360Refused("Not a record id.");
  return assertSafe(`SELECT ${recordColumns(fields).join(", ")} FROM ${VISIT.object} WHERE ${VISIT.site} = '${leadId}' WITH USER_MODE ORDER BY ${VISIT.date} DESC, Id DESC LIMIT ${limit}`);
}
// Visits to the selected account(s) or to their sites, counted per executive.
export function buildVisitSummarySoql(ids: readonly string[], period: Period, readable: ReadonlySet<string>): string {
  if (!readable.has(VISIT.executive) || !readable.has(VISIT.date)) throw new Dealer360Refused("Visits can't be read.");
  const list = idList(ids);
  const who = [readable.has(VISIT.account) ? `${VISIT.account} IN ${list}` : null, readable.has(VISIT.site) ? `${path(VISIT.siteAccount)} IN ${list}` : null].filter(Boolean);
  if (!who.length) throw new Dealer360Refused("Visits can't be read.");
  const where = [`(${who.join(" OR ")})`, ...dateClauses(VISIT.date, "date", period)];
  return assertSafe(`SELECT ${VISIT.executive} ex, COUNT(Id) n FROM ${VISIT.object} WHERE ${where.join(" AND ")} WITH USER_MODE GROUP BY ${VISIT.executive}`);
}

// ---------- history (Salesforce field history, where switched on) ----------
export function buildHistorySoql(object: string, parentIds: readonly string[], fields: Record<string, string>): string {
  const names = Object.keys(fields).map((field) => (field === "created" ? "created" : name(field)));
  return assertSafe(`SELECT ParentId, Field, OldValue, NewValue, CreatedDate FROM ${name(object)} WHERE ParentId IN ${recordIdList(parentIds)} AND Field IN (${names.map((field) => `'${field}'`).join(", ")}) WITH USER_MODE ORDER BY CreatedDate DESC LIMIT ${HISTORY_ROWS}`);
}

// ---------- executives ----------
export function buildExecutiveNamesSoql(ids: readonly string[], readable: ReadonlySet<string>): string {
  if (!readable.has(EXECUTIVE.name)) throw new Dealer360Refused("Executive names can't be read.");
  const select = ["Id", EXECUTIVE.name, ...(readable.has(EXECUTIVE.designation) ? [EXECUTIVE.designation] : [])];
  return assertSafe(`SELECT ${select.join(", ")} FROM ${EXECUTIVE.object} WHERE Id IN ${recordIdList(ids)} WITH USER_MODE LIMIT 200`);
}
export interface ExecutiveName {
  name: string;
  designation: string | null;
}
export function executiveNamesOf(records: readonly Record<string, unknown>[]): Map<string, ExecutiveName> {
  const out = new Map<string, ExecutiveName>();
  for (const record of records) {
    const label = typeof record[EXECUTIVE.name] === "string" ? String(record[EXECUTIVE.name]).trim() : "";
    if (isRecordId(record.Id) && label) out.set(record.Id, { name: label, designation: typeof record[EXECUTIVE.designation] === "string" ? String(record[EXECUTIVE.designation]) : null });
  }
  return out;
}

// ---------- summaries into numbers ----------
const num = (value: unknown): number => {
  const n = Number(value);
  return value === null || value === undefined || value === "" || !Number.isFinite(n) ? 0 : n;
};
const r2 = (value: number) => Math.round(value * 100) / 100;
const textOf = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

export interface SummaryRow {
  status: string | null;
  siteStatus: string | null;
  executive: string | null;
  mde: string | null;
  count: number;
  required: number;
  converted: number;
}
export function summaryRowsOf(records: readonly Record<string, unknown>[], kind: "lead" | "order"): SummaryRow[] {
  return records.map((record) => ({
    status: textOf(record[kind === "lead" ? LEAD.status : ORDER.status]),
    siteStatus: kind === "lead" ? textOf(record[LEAD.siteStatus]) : null,
    executive: isRecordId(record[kind === "lead" ? LEAD.executive : ORDER.executive]) ? (record[kind === "lead" ? LEAD.executive : ORDER.executive] as string) : null,
    mde: kind === "order" && isRecordId(record[ORDER.mde]) ? (record[ORDER.mde] as string) : null,
    count: num(record.n),
    required: num(record.req),
    converted: num(record.conv),
  }));
}

const inList = (list: readonly string[], value: string | null) => value !== null && list.includes(value);

// The secondary-order quantities by lifecycle stage (D-759). Required = every
// order that isn't a draft or cancelled; approved = orders the dealer approved
// (whole required quantity: Salesforce keeps no separate approved quantity,
// Q-051); converted = Conversion Quantity; pending = what approved or waiting
// orders still have to convert (required − converted, never below 0).
export interface OrderTotals {
  orders: number;
  required: number;
  awaitingCount: number;
  awaitingQty: number;
  approvedCount: number;
  approvedQty: number;
  converted: number;
  pending: number;
  rejectedCount: number;
  lostCount: number;
  conversionPct: number | null; // converted ÷ required
}
export function orderTotals(rows: readonly SummaryRow[]): OrderTotals {
  const t: OrderTotals = { orders: 0, required: 0, awaitingCount: 0, awaitingQty: 0, approvedCount: 0, approvedQty: 0, converted: 0, pending: 0, rejectedCount: 0, lostCount: 0, conversionPct: null };
  for (const row of rows) {
    if (inList(ORDER_STATUS.excluded, row.status)) continue;
    t.orders += row.count;
    t.required += row.required;
    t.converted += row.converted;
    if (inList(ORDER_STATUS.awaiting, row.status) || row.status === null) {
      t.awaitingCount += row.count;
      t.awaitingQty += row.required;
    }
    if (inList(ORDER_STATUS.approved, row.status)) {
      t.approvedCount += row.count;
      t.approvedQty += row.required;
    }
    if (inList(ORDER_STATUS.rejected, row.status)) t.rejectedCount += row.count;
    if (inList(ORDER_STATUS.lost, row.status)) t.lostCount += row.count;
    if (!inList(ORDER_STATUS.rejected, row.status) && !inList(ORDER_STATUS.lost, row.status) && !inList(ORDER_STATUS.closed, row.status)) t.pending += Math.max(0, row.required - row.converted);
  }
  for (const key of ["required", "awaitingQty", "approvedQty", "converted", "pending"] as const) t[key] = r2(t[key]);
  t.conversionPct = t.required > 0 ? (t.converted / t.required) * 100 : null;
  return t;
}
// One order's derived quantities (the list's Approved / Pending columns).
export function orderQuantities(status: string | null, required: number | null, converted: number | null): { approved: number | null; pending: number | null } {
  if (inList(ORDER_STATUS.excluded, status)) return { approved: null, pending: null };
  const req = required ?? 0;
  const approved = inList(ORDER_STATUS.approved, status) ? req : 0;
  const open = !inList(ORDER_STATUS.rejected, status) && !inList(ORDER_STATUS.lost, status) && !inList(ORDER_STATUS.closed, status);
  return { approved: r2(approved), pending: open ? r2(Math.max(0, req - (converted ?? 0))) : 0 };
}

export interface LeadTotals {
  leads: number;
  required: number;
  converted: number;
  convertedLeads: number;
  activeSites: number;
  closedSites: number;
  conversionPct: number | null; // converted leads ÷ leads
}
export const isSiteClosed = (siteStatus: string | null) => siteStatus !== null && (SITE_CLOSED as readonly string[]).includes(siteStatus);
export function leadTotals(rows: readonly SummaryRow[]): LeadTotals {
  const t: LeadTotals = { leads: 0, required: 0, converted: 0, convertedLeads: 0, activeSites: 0, closedSites: 0, conversionPct: null };
  for (const row of rows) {
    t.leads += row.count;
    t.required += row.required;
    t.converted += row.converted;
    if (row.status === "Converted") t.convertedLeads += row.count;
    if (isSiteClosed(row.siteStatus)) t.closedSites += row.count;
    else t.activeSites += row.count;
  }
  t.required = r2(t.required);
  t.converted = r2(t.converted);
  t.conversionPct = t.leads > 0 ? (t.convertedLeads / t.leads) * 100 : null;
  return t;
}

// A distribution by one key, largest first, only values Salesforce returned
// ("Not set" for an empty value). D-764: never a status Salesforce didn't send.
export function distribution(rows: readonly SummaryRow[], key: "status" | "siteStatus", order: readonly string[] = []): { value: string | null; count: number; required: number }[] {
  const map = new Map<string | null, { count: number; required: number }>();
  for (const row of rows) {
    const item = map.get(row[key]) ?? { count: 0, required: 0 };
    item.count += row.count;
    item.required = r2(item.required + row.required);
    map.set(row[key], item);
  }
  const rank = (value: string | null) => (value === null ? 999 : order.indexOf(value) === -1 ? 500 : order.indexOf(value));
  return [...map.entries()]
    .map(([value, item]) => ({ value, ...item }))
    .filter((item) => item.count > 0)
    .sort((a, b) => (order.length ? rank(a.value) - rank(b.value) : 0) || b.count - a.count || String(a.value).localeCompare(String(b.value)));
}
export const orderStatusDistribution = (rows: readonly SummaryRow[]) => distribution(rows, "status", ORDER_STATUS_ORDER);

// ---------- Executive Performance (D-762) ----------
export interface ExecutiveRow {
  id: string | null; // null = not assigned in Salesforce
  name: string | null;
  designation: string | null;
  leads: number;
  convertedLeads: number;
  activeSites: number;
  closedSites: number;
  orders: number;
  required: number;
  approved: number;
  converted: number;
  pending: number;
  conversionPct: number | null; // converted ÷ required quantity
  visits: number | null; // null = visits can't be read
}
export function executiveRows(leadRows: readonly SummaryRow[], orderRows: readonly SummaryRow[], visits: Map<string | null, number> | null, names: Map<string, ExecutiveName>): ExecutiveRow[] {
  const ids = new Set<string | null>([...leadRows.map((row) => row.executive), ...orderRows.map((row) => row.executive), ...(visits ? [...visits.keys()] : [])]);
  return [...ids]
    .map((id) => {
      const leads = leadTotals(leadRows.filter((row) => row.executive === id));
      const orders = orderTotals(orderRows.filter((row) => row.executive === id));
      const person = id ? names.get(id) : undefined;
      return {
        id,
        name: person?.name ?? null,
        designation: person?.designation ?? null,
        leads: leads.leads,
        convertedLeads: leads.convertedLeads,
        activeSites: leads.activeSites,
        closedSites: leads.closedSites,
        orders: orders.orders,
        required: orders.required,
        approved: orders.approvedQty,
        converted: orders.converted,
        pending: orders.pending,
        conversionPct: orders.conversionPct,
        visits: visits ? (visits.get(id) ?? 0) : null,
      };
    })
    .filter((row) => row.leads + row.orders + (row.visits ?? 0) > 0)
    .sort((a, b) => (a.id === null ? 1 : b.id === null ? -1 : 0) || b.converted - a.converted || b.orders - a.orders || String(a.name).localeCompare(String(b.name)));
}
export function visitCountsOf(records: readonly Record<string, unknown>[]): Map<string | null, number> {
  const out = new Map<string | null, number>();
  for (const record of records) {
    const id = isRecordId(record.ex) ? (record.ex as string) : null;
    out.set(id, (out.get(id) ?? 0) + num(record.n));
  }
  return out;
}

// ---------- the timeline (D-760) ----------
export interface TimelineEvent {
  at: string | null; // ISO
  title: string;
  detail?: string;
  kind: "lead" | "order" | "visit" | "history";
  ref?: string; // the record's number (Name)
}
const isoOf = (text: string) => text.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
const dateText = (value: CellValue | undefined): string | null => (typeof value === "string" && value.trim() ? isoOf(value.trim()) : null);
const qty = (value: CellValue | undefined) => (typeof value === "number" ? `${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(value)} MT` : null);

// Events from the records' own dates (always available).
export function derivedTimeline(lead: RecordRow | null, orders: readonly RecordRow[], visits: readonly RecordRow[]): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  if (lead) {
    const v = lead.values;
    const created = dateText(v.CreatedDate);
    if (created) events.push({ at: created, kind: "lead", title: "Site created", detail: [qty(v[LEAD.required]) ? `Required ${qty(v[LEAD.required])}` : null, typeof v.Status__c === "string" ? `Status ${v.Status__c}` : null].filter(Boolean).join(" · ") || undefined, ref: typeof v.Name === "string" ? v.Name : undefined });
    const conversion = dateText(v.Conversion_Date__c);
    if (conversion) events.push({ at: conversion, kind: "lead", title: "Site converted", detail: qty(v[LEAD.converted]) ? `Final converted ${qty(v[LEAD.converted])}` : undefined, ref: typeof v.Name === "string" ? v.Name : undefined });
  }
  for (const order of orders) {
    const v = order.values;
    const ref = typeof v.Name === "string" ? v.Name : undefined;
    const placed = dateText(v.Order_date__c);
    if (placed) events.push({ at: placed, kind: "order", title: "Secondary order created", detail: qty(v[ORDER.required]) ? `Required ${qty(v[ORDER.required])}` : undefined, ref });
    const asked = dateText(v.Requested_Dealer_Approval_Date__c);
    if (asked) events.push({ at: asked, kind: "order", title: "Sent to the dealer for approval", ref });
    const approved = dateText(v.Approved_Date__c);
    if (approved) events.push({ at: approved, kind: "order", title: "Approved by the dealer", ref });
    if (v.Status__c === "Dealer Rejected") events.push({ at: null, kind: "order", title: "Rejected by the dealer", ref });
    const converted = dateText(v.Conversion_Date__c);
    if (converted) events.push({ at: converted, kind: "order", title: "Converted", detail: qty(v[ORDER.converted]) ? `Converted ${qty(v[ORDER.converted])}` : undefined, ref });
  }
  for (const visit of visits) {
    const v = visit.values;
    const at = dateText(v.Visit_date__c);
    if (at) events.push({ at, kind: "visit", title: `${typeof v.Visit_Type__c === "string" ? v.Visit_Type__c : "Visit"}${typeof v.Visit_Status__c === "string" ? ` (${v.Visit_Status__c})` : ""}`, ref: typeof v.Name === "string" ? v.Name : undefined });
  }
  return events;
}

// Field-history rows into events (only the configured fields; lookups' raw ids dropped).
export function historyTimeline(records: readonly Record<string, unknown>[], fields: Record<string, string>, refs: Map<string, string>, kind: "lead" | "order"): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  for (const record of records) {
    const field = typeof record.Field === "string" ? record.Field : "";
    const label = fields[field];
    if (!label || SECRET_FIELD.test(field)) continue;
    const at = typeof record.CreatedDate === "string" ? isoOf(record.CreatedDate) : null;
    const ref = isRecordId(record.ParentId) ? refs.get(record.ParentId) : undefined;
    if (field === "created") continue; // the record's own created date is already on the timeline
    const show = (value: unknown) => (value === null || value === undefined || value === "" ? "—" : typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value).slice(0, 60) : "—");
    if ([record.OldValue, record.NewValue].some((value) => typeof value === "string" && SF_ID.test(value) && /\d/.test(value))) continue;
    events.push({ at, kind: "history", title: `${kind === "lead" ? "Site" : "Order"}: ${label} changed`, detail: `${show(record.OldValue)} → ${show(record.NewValue)}`, ...(ref ? { ref } : {}) });
  }
  return events;
}
export function sortTimeline(events: TimelineEvent[]): TimelineEvent[] {
  return [...events].sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
}

// A site lead's quantity summary (D-760): required (the lead's estimate),
// ordered, approved, converted (its secondary orders), remaining = required −
// converted (never below 0).
export interface LeadQuantities {
  required: number | null;
  ordered: number;
  approved: number;
  converted: number;
  finalConverted: number | null; // the lead's own Final Converted Qty field
  remaining: number | null;
}
export function leadQuantities(lead: RecordRow, orders: readonly RecordRow[]): LeadQuantities {
  let ordered = 0;
  let approved = 0;
  let converted = 0;
  for (const order of orders) {
    const status = typeof order.values.Status__c === "string" ? order.values.Status__c : null;
    if (inList(ORDER_STATUS.excluded, status)) continue;
    const req = typeof order.values[ORDER.required] === "number" ? (order.values[ORDER.required] as number) : 0;
    const conv = typeof order.values[ORDER.converted] === "number" ? (order.values[ORDER.converted] as number) : 0;
    ordered += req;
    converted += conv;
    if (inList(ORDER_STATUS.approved, status)) approved += req;
  }
  const required = typeof lead.values[LEAD.required] === "number" ? (lead.values[LEAD.required] as number) : null;
  return {
    required,
    ordered: r2(ordered),
    approved: r2(approved),
    converted: r2(converted),
    finalConverted: typeof lead.values[LEAD.converted] === "number" ? (lead.values[LEAD.converted] as number) : null,
    remaining: required === null ? null : r2(Math.max(0, required - converted)),
  };
}

// The executive ids a set of rows names (to look their names up once).
export function executiveIdsOf(rows: readonly RecordRow[], fields: readonly RecordField[]): string[] {
  const out = new Set<string>();
  for (const row of rows) for (const field of fields) if (field.kind === "executive" && isRecordId(row.values[field.name])) out.add(row.values[field.name] as string);
  return [...out];
}
// Executive ids into names in place (an executive whose name can't be read shows "—", never a code or an id).
export function nameExecutives(rows: RecordRow[], fields: readonly RecordField[], names: Map<string, ExecutiveName>): RecordRow[] {
  return rows.map((row) => {
    const values = { ...row.values };
    for (const field of fields) if (field.kind === "executive") values[field.name] = isRecordId(values[field.name]) ? (names.get(values[field.name] as string)?.name ?? null) : null;
    return { ...row, values };
  });
}
