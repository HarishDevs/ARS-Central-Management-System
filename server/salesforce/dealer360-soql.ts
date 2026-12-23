import { ACCOUNT_SECTIONS, LIST_FIELDS, NEVER_FIELDS, relationshipName, selectColumns, type AccountField } from "@/server/salesforce/dealer360-config";
import { literal, SECRET_FIELD } from "@/server/ai/connectors/salesforce-query";

// v1.120.0 (D-707..D-713): Dealer 360's SOQL, built only from the field config
// (dealer360-config.ts) and validated input. Pure. People never write SOQL:
// search text is escaped (quotes, backslashes and the LIKE wildcards), filter
// values are quoted literals, record ids are checked by pattern, and OWN scope
// adds OwnerId = the person's matched Salesforce user. Every query runs
// WITH USER_MODE, so Salesforce's own sharing and field security also apply.
export const PAGE_SIZE = 25;
export const MAX_OFFSET = 2000; // Salesforce's OFFSET limit
export const MAX_PAGE = Math.floor(MAX_OFFSET / PAGE_SIZE) + 1;
export const FACET_SAMPLE = 2000;
const ACCOUNT_ID = /^001[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
const USER_ID = /^005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;

export class Dealer360Refused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Dealer360Refused";
  }
}

export const isAccountId = (value: string): boolean => ACCOUNT_ID.test(value);

export interface ListQuery {
  q: string;
  category: string | null;
  status: string | null;
  region: string | null;
  page: number;
}

const clean = (value: unknown, max: number): string => (typeof value === "string" ? value.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max) : "");

// From the address bar (or the API's query string): trimmed, bounded, page 1..MAX_PAGE.
export function parseListQuery(params: Record<string, string | string[] | undefined>): ListQuery {
  const one = (key: string) => {
    const value = params[key];
    return Array.isArray(value) ? value[0] : value;
  };
  const page = Number.parseInt(one("page") ?? "1", 10);
  return {
    q: clean(one("q"), 80),
    category: clean(one("category"), 120) || null,
    status: clean(one("status"), 60) || null,
    region: clean(one("region"), 120) || null,
    page: Number.isFinite(page) ? Math.min(MAX_PAGE, Math.max(1, page)) : 1,
  };
}

// A LIKE pattern for "contains", with \ ' % _ escaped so text is matched literally.
export function containsLiteral(text: string): string {
  const escaped = text.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/%/g, "\\%").replace(/_/g, "\\_");
  return `'%${escaped}%'`;
}

// The configured fields this connected user may read (the rest are skipped).
// KYC, credentials and VAN are dropped even if the describe listed them.
export function readableFields(fields: readonly AccountField[], readable: ReadonlySet<string>): AccountField[] {
  return fields.filter((field) => readable.has(field.name) && !NEVER_FIELDS.includes(field.name) && !SECRET_FIELD.test(field.name) && !SECRET_FIELD.test(field.label));
}

// Last line of defence: a built query naming a KYC or secret field is never sent.
export function assertSafe(soql: string): string {
  for (const name of NEVER_FIELDS) if (new RegExp(`\\b${name}\\b`, "i").test(soql)) throw new Dealer360Refused("A protected field was about to be read; the query was stopped.");
  return soql;
}

function ownerClause(ownerId: string | null): string[] {
  if (ownerId === null) return [];
  if (!USER_ID.test(ownerId)) throw new Dealer360Refused("Unexpected Salesforce user id.");
  return [`OwnerId = '${ownerId}'`];
}

function listWhere(query: ListQuery, readable: ReadonlySet<string>, ownerId: string | null): string {
  const parts = ownerClause(ownerId);
  if (query.q) {
    const pattern = containsLiteral(query.q);
    const searchable = [readable.has("Name") ? `Name LIKE ${pattern}` : null, readable.has("Customer_Code__c") ? `Customer_Code__c LIKE ${pattern}` : null, readable.has("City__c") ? `City__r.Name LIKE ${pattern}` : null].filter(Boolean);
    if (searchable.length) parts.push(`(${searchable.join(" OR ")})`);
  }
  if (query.category && readable.has("Customer_category__c")) parts.push(`Customer_category__c = ${literal(query.category)}`);
  if (query.status && readable.has("Status__c")) parts.push(`Status__c = ${literal(query.status)}`);
  if (query.region && readable.has("Region__c")) parts.push(`Region__r.Name = ${literal(query.region)}`);
  return parts.length ? ` WHERE ${parts.join(" AND ")}` : "";
}

export function buildListSoql(query: ListQuery, readable: ReadonlySet<string>, ownerId: string | null): string {
  const columns = selectColumns(readableFields(LIST_FIELDS, readable));
  const offset = (query.page - 1) * PAGE_SIZE;
  return assertSafe(`SELECT ${columns.join(", ")} FROM Account${listWhere(query, readable, ownerId)} WITH USER_MODE ORDER BY Name ASC, Id ASC LIMIT ${PAGE_SIZE}${offset ? ` OFFSET ${Math.min(offset, MAX_OFFSET)}` : ""}`);
}

export function buildCountSoql(query: ListQuery, readable: ReadonlySet<string>, ownerId: string | null): string {
  return assertSafe(`SELECT COUNT() FROM Account${listWhere(query, readable, ownerId)} WITH USER_MODE`);
}

// The filter choices: one sample of the three filter fields (Customer category
// is a formula, which Salesforce can't group), made distinct here.
export function buildFacetSoql(readable: ReadonlySet<string>, ownerId: string | null): string | null {
  const columns = [readable.has("Customer_category__c") ? "Customer_category__c" : null, readable.has("Status__c") ? "Status__c" : null, readable.has("Region__c") ? "Region__r.Name" : null].filter(Boolean);
  if (!columns.length) return null;
  const where = ownerClause(ownerId);
  return assertSafe(`SELECT ${columns.join(", ")} FROM Account${where.length ? ` WHERE ${where.join(" AND ")}` : ""} WITH USER_MODE LIMIT ${FACET_SAMPLE}`);
}

export function buildDetailSoql(id: string, readable: ReadonlySet<string>, ownerId: string | null): string {
  if (!isAccountId(id)) throw new Dealer360Refused("Not an account id.");
  const columns = selectColumns(readableFields(ACCOUNT_SECTIONS.flatMap((section) => section.fields), readable));
  const where = [`Id = '${id}'`, ...ownerClause(ownerId)];
  return assertSafe(`SELECT ${columns.join(", ")} FROM Account WHERE ${where.join(" AND ")} WITH USER_MODE LIMIT 1`);
}

export type FieldValue = string | number | boolean | null;

// One record as plain values: lookups become the linked record's Name (never
// its id), every other configured field its own value. Only configured fields
// come out, so nothing else Salesforce returned (and never KYC) can leak.
export function valuesOf(record: Record<string, unknown>, fields: readonly AccountField[]): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  for (const field of fields) {
    if (NEVER_FIELDS.includes(field.name)) continue;
    const raw = field.kind === "lookup" ? ((record[relationshipName(field.name)] as { Name?: unknown } | null | undefined)?.Name ?? null) : record[field.name];
    out[field.name] = raw === undefined || raw === null || raw === "" ? null : typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean" ? raw : String(raw);
  }
  return out;
}

export function distinctValues(records: readonly Record<string, unknown>[], pick: (record: Record<string, unknown>) => unknown): string[] {
  const set = new Set<string>();
  for (const record of records) {
    const value = pick(record);
    if (typeof value === "string" && value.trim()) set.add(value.trim());
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

// D-712: "Open in Salesforce": the record in Lightning, on the connection's
// own org. https://acme.my.salesforce.com -> https://acme.lightning.force.com
// (sandboxes keep their "--name.sandbox" part); any other instance address
// opens /lightning/r/… on itself, which Salesforce redirects.
// allowLocal: the end-to-end tests' local Salesforce stand-in (E2E_LOCAL_HTTP only).
export function lightningUrl(instanceUrl: string, id: string, allowLocal = false): string | null {
  if (!isAccountId(id)) return null;
  let url: URL;
  try {
    url = new URL(instanceUrl);
  } catch {
    return null;
  }
  if (allowLocal && url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost")) return `${url.origin}/lightning/r/Account/${id}/view`;
  if (url.protocol !== "https:" || !/\.(salesforce|force)\.com$/.test(url.hostname)) return null;
  const host = url.hostname.replace(/\.my\.salesforce\.com$/, ".lightning.force.com");
  return `https://${host}/lightning/r/Account/${id}/view`;
}
