import "server-only";
import { API_VERSION, salesforceGet } from "@/server/ai/connectors/salesforce-auth";
import { describeObject, QueryRefused } from "@/server/ai/connectors/salesforce-query";
import { logError } from "@/lib/logging/logger";
import {
  buildExecutiveNamesSoql,
  buildHistorySoql,
  buildLeadCountSoql,
  buildLeadDetailSoql,
  buildLeadListSoql,
  buildLeadOrdersSoql,
  buildLeadSummarySoql,
  buildOrderCountSoql,
  buildOrderDetailSoql,
  buildOrderListSoql,
  buildOrderSummarySoql,
  buildSiteVisitsSoql,
  buildVisitSummarySoql,
  derivedTimeline,
  executiveIdsOf,
  executiveNamesOf,
  executiveRows,
  historyTimeline,
  isRecordId,
  leadQuantities,
  nameExecutives,
  readableRecordFields,
  rowOf,
  sortTimeline,
  summaryRowsOf,
  visitCountsOf,
  type ExecutiveName,
  type ExecutiveRow,
  type LeadQuantities,
  type RecordRow,
  type SssFilters,
  type SummaryRow,
  type TimelineEvent,
} from "@/server/salesforce/dealer360-sss";
import {
  DETAIL_ORDERS,
  DETAIL_VISITS,
  EXECUTIVE,
  LEAD,
  LEAD_DETAIL_FIELDS,
  LEAD_HISTORY_FIELDS,
  LEAD_LIST_FIELDS,
  LIST_PAGE_SIZE,
  ORDER,
  ORDER_DETAIL_FIELDS,
  ORDER_HISTORY_FIELDS,
  ORDER_LIST_FIELDS,
  VISIT,
  VISIT_FIELDS,
  type RecordField,
} from "@/server/salesforce/dealer360-sss-config";
import { MAX_OFFSET } from "@/server/salesforce/dealer360-soql";

// v1.126.0 (D-759..D-764): the Site Leads, Secondary Orders and Executive
// Performance reads, after the account itself was found (so the person's scope
// is already checked) and for the account selector's ids (D-754). Each read is
// kept in the same 3-minute memory cache as the account (never the database)
// and renewed by Refresh. A hidden object or field is "not readable" and is
// said so on the page; a failing read says "couldn't be read", never fails the
// page or the other parts.

export type Cache = <T>(part: string, load: () => Promise<T>) => Promise<T>;
const path = (soql: string) => `/services/data/${API_VERSION}/query?q=${encodeURIComponent(soql)}`;
const recordsOf = async (soql: string) => ((await salesforceGet(path(soql))) as { records?: Record<string, unknown>[] }).records ?? [];
const totalOf = async (soql: string) => Number(((await salesforceGet(path(soql))) as { totalSize?: number }).totalSize ?? 0);

export type PartStatus = "OK" | "NOT_READABLE" | "UNAVAILABLE";
export interface Column {
  name: string;
  label: string;
  kind: RecordField["kind"];
}
const columnsOf = (fields: readonly RecordField[]): Column[] => fields.map(({ name, label, kind }) => ({ name, label, kind }));

export interface Context {
  ids: string[]; // the selected account(s)
  hierarchy: string[]; // the account and every sub-account offered (a detail opens if it belongs to any of them)
  ownerId: string | null;
  cache: Cache;
  idsKey: string;
}

// The readable fields of an object (null = the object can't be read), cached with the account.
export function fieldsOf(cache: Cache, object: string): Promise<Set<string> | null> {
  return cache(`describe:${object}`, async () => {
    try {
      return (await describeObject(object)).map((field) => field.name);
    } catch (error) {
      if (error instanceof QueryRefused) return null;
      throw error;
    }
  }).then((names) => (names ? new Set(names) : null));
}

// Executive ids into names: one query per set of ids (Employee_Name__c only).
export async function executiveNames(cache: Cache, ids: readonly string[]): Promise<Map<string, ExecutiveName>> {
  const wanted = [...new Set(ids.filter(isRecordId))].sort();
  if (!wanted.length) return new Map();
  try {
    const readable = await fieldsOf(cache, EXECUTIVE.object);
    if (!readable || !readable.has(EXECUTIVE.name)) return new Map();
    const records = await cache(`execs:${wanted.join(",")}`, () => recordsOf(buildExecutiveNamesSoql(wanted, readable)));
    return executiveNamesOf(records);
  } catch (error) {
    logError("dealer 360 executive names failed", error, { operation: "executives" });
    return new Map();
  }
}

// ---------------- Site Leads ----------------
export interface LeadSummary {
  rows: SummaryRow[];
  executives: { id: string; name: string | null }[];
}
export interface SiteLeadList {
  status: PartStatus;
  columns: Column[];
  rows: RecordRow[];
  total: number;
  page: number;
  pages: number;
  capped: boolean;
  summary: LeadSummary | null;
}
export interface SiteLeadDetail {
  status: PartStatus | "NOT_FOUND";
  lead: RecordRow | null;
  fields: Column[];
  quantities: LeadQuantities | null;
  orders: { status: PartStatus; columns: Column[]; rows: RecordRow[]; more: boolean };
  visits: { status: PartStatus; columns: Column[]; rows: RecordRow[] };
  timeline: { events: TimelineEvent[]; history: boolean };
}

const pagesOf = (total: number) => Math.max(1, Math.ceil(Math.min(total, MAX_OFFSET + LIST_PAGE_SIZE) / LIST_PAGE_SIZE));
const filterKey = (filters: SssFilters) => JSON.stringify(filters);

async function summaryNames(cache: Cache, rows: SummaryRow[], key: "executive" | "mde"): Promise<{ id: string; name: string | null }[]> {
  const ids = [...new Set(rows.map((row) => row[key]).filter((id): id is string => id !== null))];
  const names = await executiveNames(cache, ids);
  return ids.map((id) => ({ id, name: names.get(id)?.name ?? null })).sort((a, b) => String(a.name ?? "~").localeCompare(String(b.name ?? "~")));
}

export async function loadSiteLeads(context: Context, filters: SssFilters): Promise<SiteLeadList> {
  const { cache, ids, ownerId, idsKey } = context;
  const empty: SiteLeadList = { status: "NOT_READABLE", columns: [], rows: [], total: 0, page: filters.page, pages: 1, capped: false, summary: null };
  try {
    const readable = await fieldsOf(cache, LEAD.object);
    if (!readable || !readable.has(LEAD.account)) return empty;
    const fields = readableRecordFields(LEAD_LIST_FIELDS, readable);
    const key = `${idsKey}:${filterKey(filters)}`;
    const [records, total, summaryRecords] = await Promise.all([
      cache(`leads:${key}`, () => recordsOf(buildLeadListSoql(ids, filters, fields, readable, ownerId))),
      cache(`leads-count:${key}`, () => totalOf(buildLeadCountSoql(ids, filters, readable, ownerId))),
      cache(`leads-summary:${idsKey}:${filterKey({ ...filters, status: null, siteStatus: null, q: "", page: 1 })}`, () => recordsOf(buildLeadSummarySoql(ids, filters, readable, ownerId))),
    ]);
    const rows = records.map((record) => rowOf(record, fields)).filter((row): row is RecordRow => row !== null);
    const names = await executiveNames(cache, executiveIdsOf(rows, fields));
    const summaryRows = summaryRowsOf(summaryRecords, "lead");
    const reachable = Math.min(total, MAX_OFFSET + LIST_PAGE_SIZE);
    return {
      status: "OK",
      columns: columnsOf(fields),
      rows: nameExecutives(rows, fields, names),
      total,
      page: filters.page,
      pages: pagesOf(total),
      capped: total > reachable,
      summary: { rows: summaryRows, executives: await summaryNames(cache, summaryRows, "executive") },
    };
  } catch (error) {
    logError("dealer 360 site leads failed", error, { operation: "site-leads" });
    return { ...empty, status: "UNAVAILABLE" };
  }
}

async function historyEvents(cache: Cache, object: string, parents: Map<string, string>, fields: Record<string, string>, kind: "lead" | "order"): Promise<TimelineEvent[] | null> {
  if (!parents.size) return [];
  try {
    const readable = await fieldsOf(cache, object);
    if (!readable || !["ParentId", "Field", "OldValue", "NewValue", "CreatedDate"].every((name) => readable.has(name))) return null;
    const ids = [...parents.keys()].sort();
    const records = await cache(`history:${object}:${ids.join(",")}`, () => recordsOf(buildHistorySoql(object, ids, fields)));
    return historyTimeline(records, fields, parents, kind);
  } catch {
    return null; // history not switched on, not readable, or Salesforce busy: the records' own dates still make the timeline
  }
}

export async function loadSiteLead(context: Context, leadId: string): Promise<SiteLeadDetail> {
  const { cache, hierarchy, ownerId } = context;
  const blank: SiteLeadDetail = { status: "NOT_READABLE", lead: null, fields: [], quantities: null, orders: { status: "NOT_READABLE", columns: [], rows: [], more: false }, visits: { status: "NOT_READABLE", columns: [], rows: [] }, timeline: { events: [], history: false } };
  try {
    const readable = await fieldsOf(cache, LEAD.object);
    if (!readable || !readable.has(LEAD.account)) return blank;
    const fields = readableRecordFields(LEAD_DETAIL_FIELDS, readable);
    const record = (await cache(`lead:${leadId}:${context.idsKey}`, () => recordsOf(buildLeadDetailSoql(leadId, hierarchy, fields, ownerId))))[0];
    const raw = record ? rowOf(record, fields) : null;
    if (!raw) return { ...blank, status: "NOT_FOUND" };
    // Its secondary orders (with this dealer's accounts) and its visits.
    const orders = await (async () => {
      try {
        const orderReadable = await fieldsOf(cache, ORDER.object);
        if (!orderReadable || !orderReadable.has(ORDER.site) || !orderReadable.has(ORDER.account)) return { status: "NOT_READABLE" as const, fields: [] as RecordField[], rows: [] as RecordRow[], more: false };
        const orderFields = readableRecordFields(ORDER_LIST_FIELDS, orderReadable);
        const rows = (await cache(`lead-orders:${leadId}:${context.idsKey}`, () => recordsOf(buildLeadOrdersSoql(leadId, hierarchy, orderFields, ownerId, DETAIL_ORDERS + 1)))).map((item) => rowOf(item, orderFields)).filter((row): row is RecordRow => row !== null);
        return { status: "OK" as const, fields: orderFields, rows: rows.slice(0, DETAIL_ORDERS), more: rows.length > DETAIL_ORDERS };
      } catch (error) {
        logError("dealer 360 site lead orders failed", error, { operation: "lead-orders" });
        return { status: "UNAVAILABLE" as const, fields: [] as RecordField[], rows: [] as RecordRow[], more: false };
      }
    })();
    const visits = await (async () => {
      try {
        const visitReadable = await fieldsOf(cache, VISIT.object);
        if (!visitReadable || !visitReadable.has(VISIT.site) || !visitReadable.has(VISIT.date)) return { status: "NOT_READABLE" as const, fields: [] as RecordField[], rows: [] as RecordRow[] };
        const visitFields = readableRecordFields(VISIT_FIELDS, visitReadable);
        const rows = (await cache(`lead-visits:${leadId}`, () => recordsOf(buildSiteVisitsSoql(leadId, visitFields, DETAIL_VISITS)))).map((item) => rowOf(item, visitFields)).filter((row): row is RecordRow => row !== null);
        return { status: "OK" as const, fields: visitFields, rows };
      } catch (error) {
        logError("dealer 360 site lead visits failed", error, { operation: "lead-visits" });
        return { status: "UNAVAILABLE" as const, fields: [] as RecordField[], rows: [] as RecordRow[] };
      }
    })();
    const names = await executiveNames(cache, [...executiveIdsOf([raw], fields), ...executiveIdsOf(orders.rows, orders.fields), ...executiveIdsOf(visits.rows, visits.fields)]);
    const refs = new Map<string, string>([[raw.id, String(raw.values.Name ?? "")]]);
    const orderRefs = new Map(orders.rows.map((row) => [row.id, String(row.values.Name ?? "")] as const));
    const [leadHistory, orderHistory] = await Promise.all([historyEvents(cache, LEAD.history, refs, LEAD_HISTORY_FIELDS, "lead"), historyEvents(cache, ORDER.history, orderRefs, ORDER_HISTORY_FIELDS, "order")]);
    const events = sortTimeline([...derivedTimeline(raw, orders.rows, visits.rows), ...(leadHistory ?? []), ...(orderHistory ?? [])]);
    return {
      status: "OK",
      lead: nameExecutives([raw], fields, names)[0]!,
      fields: columnsOf(fields),
      quantities: leadQuantities(raw, orders.rows),
      orders: { status: orders.status, columns: columnsOf(orders.fields), rows: nameExecutives(orders.rows, orders.fields, names), more: orders.more },
      visits: { status: visits.status, columns: columnsOf(visits.fields), rows: nameExecutives(visits.rows, visits.fields, names) },
      timeline: { events, history: leadHistory !== null || orderHistory !== null },
    };
  } catch (error) {
    logError("dealer 360 site lead failed", error, { operation: "site-lead" });
    return { ...blank, status: "UNAVAILABLE" };
  }
}

// ---------------- Secondary Orders ----------------
export interface OrderSummary {
  rows: SummaryRow[];
  executives: { id: string; name: string | null }[];
  mdes: { id: string; name: string | null }[];
}
export interface SecondaryOrderList {
  status: PartStatus;
  columns: Column[];
  rows: RecordRow[];
  total: number;
  page: number;
  pages: number;
  capped: boolean;
  summary: OrderSummary | null;
  siteName: string | null; // the site lead filtered on, by its number
}
export interface SecondaryOrderDetail {
  status: PartStatus | "NOT_FOUND";
  order: RecordRow | null;
  fields: Column[];
  siteId: string | null;
  timeline: { events: TimelineEvent[]; history: boolean };
}

export async function loadSecondaryOrders(context: Context, filters: SssFilters): Promise<SecondaryOrderList> {
  const { cache, ids, ownerId, idsKey } = context;
  const empty: SecondaryOrderList = { status: "NOT_READABLE", columns: [], rows: [], total: 0, page: filters.page, pages: 1, capped: false, summary: null, siteName: null };
  try {
    const readable = await fieldsOf(cache, ORDER.object);
    if (!readable || !readable.has(ORDER.account)) return empty;
    const fields = readableRecordFields(ORDER_LIST_FIELDS, readable);
    const key = `${idsKey}:${filterKey(filters)}`;
    const [records, total, summaryRecords] = await Promise.all([
      cache(`orders:${key}`, () => recordsOf(buildOrderListSoql(ids, filters, fields, readable, ownerId))),
      cache(`orders-count:${key}`, () => totalOf(buildOrderCountSoql(ids, filters, readable, ownerId))),
      cache(`orders-summary:${idsKey}:${filterKey({ ...filters, status: null, q: "", page: 1 })}`, () => recordsOf(buildOrderSummarySoql(ids, filters, readable, ownerId))),
    ]);
    const rows = records.map((record) => rowOf(record, fields)).filter((row): row is RecordRow => row !== null);
    const names = await executiveNames(cache, executiveIdsOf(rows, fields));
    const summaryRows = summaryRowsOf(summaryRecords, "order");
    const siteName = filters.site ? (rows.find((row) => typeof row.values.Site__c === "string")?.values.Site__c as string | undefined) ?? null : null;
    return {
      status: "OK",
      columns: columnsOf(fields),
      rows: nameExecutives(rows, fields, names),
      total,
      page: filters.page,
      pages: pagesOf(total),
      capped: total > Math.min(total, MAX_OFFSET + LIST_PAGE_SIZE),
      summary: { rows: summaryRows, executives: await summaryNames(cache, summaryRows, "executive"), mdes: await summaryNames(cache, summaryRows, "mde") },
      siteName,
    };
  } catch (error) {
    logError("dealer 360 secondary orders failed", error, { operation: "secondary-orders" });
    return { ...empty, status: "UNAVAILABLE" };
  }
}

export async function loadSecondaryOrder(context: Context, orderId: string): Promise<SecondaryOrderDetail> {
  const { cache, hierarchy, ownerId } = context;
  const blank: SecondaryOrderDetail = { status: "NOT_READABLE", order: null, fields: [], siteId: null, timeline: { events: [], history: false } };
  try {
    const readable = await fieldsOf(cache, ORDER.object);
    if (!readable || !readable.has(ORDER.account)) return blank;
    const fields = readableRecordFields(ORDER_DETAIL_FIELDS, readable);
    const record = (await cache(`order:${orderId}:${context.idsKey}`, () => recordsOf(buildOrderDetailSoql(orderId, hierarchy, fields, ownerId))))[0];
    const raw = record ? rowOf(record, fields) : null;
    if (!raw) return { ...blank, status: "NOT_FOUND" };
    const names = await executiveNames(cache, executiveIdsOf([raw], fields));
    const history = await historyEvents(cache, ORDER.history, new Map([[raw.id, String(raw.values.Name ?? "")]]), ORDER_HISTORY_FIELDS, "order");
    const siteId = record && isRecordId(record[ORDER.site]) ? (record[ORDER.site] as string) : null;
    return {
      status: "OK",
      order: nameExecutives([raw], fields, names)[0]!,
      fields: columnsOf(fields),
      siteId,
      timeline: { events: sortTimeline([...derivedTimeline(null, [raw], []), ...(history ?? [])]), history: history !== null },
    };
  } catch (error) {
    logError("dealer 360 secondary order failed", error, { operation: "secondary-order" });
    return { ...blank, status: "UNAVAILABLE" };
  }
}

// ---------------- Executive Performance ----------------
export interface ExecutivePerformance {
  leads: PartStatus;
  orders: PartStatus;
  visits: PartStatus;
  rows: ExecutiveRow[];
  leadRows: SummaryRow[];
  orderRows: SummaryRow[];
}
export async function loadExecutivePerformance(context: Context, filters: SssFilters): Promise<ExecutivePerformance> {
  const { cache, ids, ownerId, idsKey } = context;
  const base: SssFilters = { ...filters, status: null, siteStatus: null, executive: null, mde: null, site: null, q: "", page: 1 };
  const key = `${idsKey}:${filterKey(base)}`;
  const part = async <T,>(object: string, need: string, load: (readable: Set<string>) => Promise<T>): Promise<{ status: PartStatus; value: T | null }> => {
    try {
      const readable = await fieldsOf(cache, object);
      if (!readable || !readable.has(need)) return { status: "NOT_READABLE", value: null };
      return { status: "OK", value: await load(readable) };
    } catch (error) {
      logError("dealer 360 executive performance failed", error, { operation: `executives:${object}` });
      return { status: "UNAVAILABLE", value: null };
    }
  };
  const [leads, orders, visits] = await Promise.all([
    part(LEAD.object, LEAD.account, (readable) => cache(`leads-summary:${key}`, () => recordsOf(buildLeadSummarySoql(ids, base, readable, ownerId)))),
    part(ORDER.object, ORDER.account, (readable) => cache(`orders-summary:${key}`, () => recordsOf(buildOrderSummarySoql(ids, base, readable, ownerId)))),
    part(VISIT.object, VISIT.executive, (readable) => cache(`visits-summary:${key}`, () => recordsOf(buildVisitSummarySoql(ids, base.period, readable)))),
  ]);
  const leadRows = summaryRowsOf(leads.value ?? [], "lead");
  const orderRows = summaryRowsOf(orders.value ?? [], "order");
  const visitCounts = visits.value ? visitCountsOf(visits.value) : null;
  const names = await executiveNames(cache, [...leadRows.map((row) => row.executive), ...orderRows.map((row) => row.executive), ...(visitCounts ? [...visitCounts.keys()] : [])].filter((id): id is string => id !== null));
  return { leads: leads.status, orders: orders.status, visits: visits.status, rows: executiveRows(leadRows, orderRows, visitCounts, names), leadRows, orderRows };
}
