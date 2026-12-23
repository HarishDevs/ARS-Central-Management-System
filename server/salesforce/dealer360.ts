import "server-only";
import { getConnection } from "@/lib/db/repositories/salesforce.repository";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { API_VERSION, salesforceGet, SalesforceUnavailable } from "@/server/ai/connectors/salesforce-auth";
import { describeObject, QueryRefused, salesforceUserIdFor } from "@/server/ai/connectors/salesforce-query";
import { salesforceScopeOf, type SalesforceScope } from "@/server/ai/chat-access";
import { overLimit } from "@/server/security/limits";
import { logError } from "@/lib/logging/logger";
import { formatTime } from "@/lib/format/date";
import { ACCOUNT_SECTIONS, ALL_DETAIL_FIELDS, LIST_FIELDS, type FieldKind } from "@/server/salesforce/dealer360-config";
import { loadInsights, type Insights } from "@/server/salesforce/dealer360-insights";
import { FAMILY_SOURCES, PERFORMANCE_SOURCES, PERFORMANCE_UNIT, type PerformanceFamily } from "@/server/salesforce/dealer360-performance-config";
import { aggregateRowsOf, availableYears, buildPerformanceSoql, figuresOf, fyWindow, sourceReadable, unavailableFigures, type SourceFigures } from "@/server/salesforce/dealer360-performance";
import {
  buildCountSoql,
  buildDetailSoql,
  buildFacetSoql,
  buildListSoql,
  Dealer360Refused,
  distinctValues,
  isAccountId,
  lightningUrl,
  MAX_OFFSET,
  PAGE_SIZE,
  readableFields,
  valuesOf,
  type FieldValue,
  type ListQuery,
} from "@/server/salesforce/dealer360-soql";

// v1.120.0 (D-707..D-713): Dealer 360, Salesforce Accounts read LIVE.
//  - Who: the person's Salesforce scope, the same rule as Pico Bot's Salesforce
//    data (salesforceScopeOf: Super Admin = ALL; otherwise the per-person
//    setting). NONE = no access (page hidden, API 403). OWN = only accounts
//    whose owner is the person's Salesforce user (matched by email); ALL = all
//    accounts the connected Salesforce user may see.
//  - Nothing is stored in the database. Answers are kept in memory for a few
//    minutes (per scope and owner), to spare Salesforce's API limit.
//  - Fields: dealer360-config.ts only, minus those the connected user can't
//    read (describe). KYC is never requested (D-709).
//  - The Super Admin's Connect / Disconnect (Connections → Salesforce) is the
//    switch: when it isn't connected, Dealer 360 says so and reads nothing.
//  - Opening an account is audited (DEALER360_ACCOUNT_VIEWED: the account id
//    only, never its data). At most 30 Salesforce-backed requests a minute a person.
export const CACHE_MS = 3 * 60 * 1000;
const OWNER_MS = 5 * 60 * 1000;
const MAX_CACHE = 300;
export const PER_MINUTE = 30;
// v1.121.0 (D-719): Refresh skips the cache; at most one Refresh per person every 5 s.
export const REFRESH_COOLDOWN_MS = 5 * 1000;

export type Dealer360Code = "NO_ACCESS" | "NOT_CONNECTED" | "UNAVAILABLE" | "NOT_FOUND" | "RATE_LIMITED" | "NOT_MATCHED";
export type Dealer360Result<T> = { ok: true; value: T } | { ok: false; code: Dealer360Code; message: string };

export const CODE_STATUS: Record<Dealer360Code, number> = { NO_ACCESS: 403, NOT_CONNECTED: 503, UNAVAILABLE: 503, NOT_FOUND: 404, RATE_LIMITED: 429, NOT_MATCHED: 403 };

export interface Dealer360Person {
  id: number;
  email: string;
  roles: readonly string[];
  salesforceScope?: SalesforceScope;
}

export interface ListColumn {
  name: string;
  label: string;
  kind: FieldKind;
}

export interface AccountListPage {
  scope: "OWN" | "ALL";
  columns: ListColumn[];
  rows: { id: string; values: Record<string, FieldValue> }[];
  total: number;
  page: number;
  pages: number;
  capped: boolean; // more matches than Salesforce lets us page through
  facets: { categories: string[]; statuses: string[]; regions: string[] };
  fetchedAt: string; // v1.121.0: when these rows were read from Salesforce (also when served from the cache)
  refresh?: RefreshOutcome;
}

// v1.121.0 (D-719): what a Refresh did. REFRESHED = read from Salesforce now;
// COOLDOWN = refreshed a moment ago, the data shown is that; UNAVAILABLE =
// Salesforce couldn't be reached, the earlier data is still shown.
export interface RefreshOutcome {
  status: "REFRESHED" | "COOLDOWN" | "UNAVAILABLE";
  message: string;
}
export interface ReadOptions {
  fresh?: boolean;
}

// v1.123.0 (D-728): the account page's tabs (?view=). The Overview is v1.122.0's
// page; the four performance views read their family of sources.
export const DEALER360_VIEWS = ["overview", "sales-yearly", "sss-yearly", "sales-monthly", "sss-monthly"] as const;
export type Dealer360View = (typeof DEALER360_VIEWS)[number];
export const parseView = (value: string | string[] | undefined): Dealer360View => {
  const one = Array.isArray(value) ? value[0] : value;
  return (DEALER360_VIEWS as readonly string[]).includes(one ?? "") ? (one as Dealer360View) : "overview";
};
export const familyOf = (view: Dealer360View): PerformanceFamily | null => (view === "overview" ? null : view.startsWith("sales") ? "sales" : "sss");
export interface AccountReadOptions extends ReadOptions {
  view?: Dealer360View;
}

// v1.123.0 (D-729..D-732): one family's figures, the last five financial years.
export interface Performance {
  family: PerformanceFamily;
  currentFy: number; // start year of the current financial year
  monthIndex: number; // this month, 0 = April
  years: number[]; // offered in the selector, newest first
  unit: string;
  sources: SourceFigures[];
}

export interface AccountDetail {
  id: string;
  name: string;
  scope: "OWN" | "ALL";
  salesforceUrl: string | null;
  sections: { key: string; title: string; fields: { name: string; label: string; kind: FieldKind; wide: boolean; value: FieldValue }[] }[];
  fetchedAt: string; // v1.121.0
  refresh?: RefreshOutcome;
  // v1.122.0 (D-720..D-727): the Overview: every readable value by API name, and the analysis reads.
  values: Record<string, FieldValue>;
  insights: Insights;
  // v1.123.0 (D-728): the view read, and its figures (performance views only).
  view: Dealer360View;
  performance?: Performance;
}

// ---------- the short in-memory cache (never the database) ----------
const cache = new Map<string, { at: number; value: unknown }>();
type Entry<T> = { value: T; at: number; stale?: true };
// v1.121.0 (D-719): fresh = skip the cached copy, read Salesforce and put the
// answer in its place (so the next person opening the same view gets it too).
// If that read fails and an earlier copy exists, the copy is returned marked
// stale (the page keeps showing it, with a notice).
async function cachedEntry<T>(key: string, ms: number, load: () => Promise<T>, fresh = false): Promise<Entry<T>> {
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < ms) return { value: hit.value as T, at: hit.at };
  let value: T;
  try {
    value = await load();
  } catch (error) {
    if (fresh && hit) return { value: hit.value as T, at: hit.at, stale: true };
    throw error;
  }
  const at = Date.now();
  cache.delete(key);
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value as string);
  cache.set(key, { at, value });
  return { value, at };
}
async function cached<T>(key: string, ms: number, load: () => Promise<T>): Promise<T> {
  return (await cachedEntry(key, ms, load)).value;
}
const lastRefresh = new Map<number, number>();
export function clearDealer360CacheForTests(): void {
  cache.clear();
  lastRefresh.clear();
}

// v1.121.0 (D-719): may this person refresh now? Records the refresh when yes.
function refreshAllowed(personId: number): boolean {
  const now = Date.now();
  const last = lastRefresh.get(personId);
  if (last !== undefined && now - last < REFRESH_COOLDOWN_MS) return false;
  if (lastRefresh.size >= MAX_CACHE) lastRefresh.delete(lastRefresh.keys().next().value as number);
  lastRefresh.delete(personId);
  lastRefresh.set(personId, now);
  return true;
}
const COOLDOWN: RefreshOutcome = { status: "COOLDOWN", message: "You just refreshed. This is the latest from Salesforce; wait a few seconds before refreshing again." };
const outcome = (fresh: boolean, stale: boolean, cooling: boolean, fetchedAt: number): RefreshOutcome | undefined =>
  cooling
    ? COOLDOWN
    : !fresh
      ? undefined
      : stale
        ? { status: "UNAVAILABLE", message: `Salesforce can't be reached just now, so this is still the data read at ${formatTime(fetchedAt)}. Try again in a few minutes.` }
        : { status: "REFRESHED", message: "Updated just now · from Salesforce" };

// Is Dealer 360 offered to this person (sidebar, search)? Scope and a connection that isn't switched off.
export async function dealer360Visible(person: Pick<Dealer360Person, "roles" | "salesforceScope">): Promise<boolean> {
  if (salesforceScopeOf(person) === "NONE") return false;
  const connection = await getConnection().catch(() => null);
  return Boolean(connection && connection.status !== "DISCONNECTED");
}

const query = (soql: string) => `/services/data/${API_VERSION}/query?q=${encodeURIComponent(soql)}`;

type Context = { scope: "OWN" | "ALL"; ownerId: string | null; readable: Set<string>; instanceUrl: string; key: string };

async function contextFor(person: Dealer360Person): Promise<Dealer360Result<Context>> {
  const scope = salesforceScopeOf(person);
  if (scope === "NONE") return { ok: false, code: "NO_ACCESS", message: "Salesforce data isn't available to you. Ask IT if you need it." };
  const connection = await getConnection().catch(() => null);
  if (!connection || connection.status === "DISCONNECTED" || !connection.instanceUrl) return { ok: false, code: "NOT_CONNECTED", message: "Salesforce isn't connected right now, so Dealer 360 can't show accounts. IT can connect it in Connections → Salesforce." };
  if (await overLimit(`dealer360:${person.id}`, PER_MINUTE)) return { ok: false, code: "RATE_LIMITED", message: "You're opening accounts very quickly. Wait a minute and try again." };
  const ownerId = scope === "OWN" ? await cached(`owner:${person.email.toLowerCase()}`, OWNER_MS, () => salesforceUserIdFor(person.email)) : null;
  const readable = new Set((await describeObject("Account")).map((field) => field.name));
  return { ok: true, value: { scope, ownerId, readable, instanceUrl: connection.instanceUrl, key: `${scope}:${ownerId ?? "*"}` } };
}

function failure(error: unknown, operation: string): { ok: false; code: Dealer360Code; message: string } {
  if (error instanceof QueryRefused && /couldn't be matched by email/.test(error.message)) return { ok: false, code: "NOT_MATCHED", message: error.message };
  if (error instanceof SalesforceUnavailable) return { ok: false, code: "UNAVAILABLE", message: `Salesforce can't be read just now: ${error.message} Try again in a few minutes.` };
  if (error instanceof QueryRefused || error instanceof Dealer360Refused) return { ok: false, code: "UNAVAILABLE", message: "Salesforce couldn't answer that just now. Try again in a few minutes." };
  // The message is never shown or logged with customer data: only the operation.
  logError("dealer 360 failed", error, { operation });
  return { ok: false, code: "UNAVAILABLE", message: "Salesforce can't be read just now. Try again in a few minutes." };
}

export async function listAccounts(person: Dealer360Person, input: ListQuery, options: ReadOptions = {}): Promise<Dealer360Result<AccountListPage>> {
  try {
    const context = await contextFor(person);
    if (!context.ok) return context;
    const { scope, ownerId, readable, key } = context.value;
    const cooling = options.fresh === true && !refreshAllowed(person.id);
    const fresh = options.fresh === true && !cooling;
    const listKey = `${key}:list:${JSON.stringify(input)}`;
    const [pageEntry, totalEntry, facetsEntry] = await Promise.all([
      cachedEntry(listKey, CACHE_MS, async () => ((await salesforceGet(query(buildListSoql(input, readable, ownerId)))) as { records?: Record<string, unknown>[] }).records ?? [], fresh),
      cachedEntry(`${key}:count:${JSON.stringify({ ...input, page: 0 })}`, CACHE_MS, async () => Number(((await salesforceGet(query(buildCountSoql(input, readable, ownerId)))) as { totalSize?: number }).totalSize ?? 0), fresh),
      // The list's Refresh also refreshes the filter choices.
      cachedEntry(`${key}:facets`, CACHE_MS * 3, async () => {
        const soql = buildFacetSoql(readable, ownerId);
        const records = soql ? (((await salesforceGet(query(soql))) as { records?: Record<string, unknown>[] }).records ?? []) : [];
        return {
          categories: distinctValues(records, (record) => record.Customer_category__c),
          statuses: distinctValues(records, (record) => record.Status__c),
          regions: distinctValues(records, (record) => (record.Region__r as { Name?: unknown } | null)?.Name),
        };
      }, fresh),
    ]);
    const page = pageEntry.value;
    const total = totalEntry.value;
    const facets = facetsEntry.value;
    const fetchedAt = Math.min(pageEntry.at, totalEntry.at);
    const refresh = outcome(fresh, Boolean(pageEntry.stale || totalEntry.stale || facetsEntry.stale), cooling, fetchedAt);
    const fields = readableFields(LIST_FIELDS, readable);
    const reachable = Math.min(total, MAX_OFFSET + PAGE_SIZE);
    return {
      ok: true,
      value: {
        scope,
        columns: fields.map(({ name, label, kind }) => ({ name, label, kind })),
        rows: page.filter((record) => typeof record.Id === "string" && isAccountId(record.Id)).map((record) => ({ id: record.Id as string, values: valuesOf(record, fields) })),
        total,
        page: input.page,
        pages: Math.max(1, Math.ceil(reachable / PAGE_SIZE)),
        capped: total > reachable,
        facets,
        fetchedAt: new Date(fetchedAt).toISOString(),
        ...(refresh ? { refresh } : {}),
      },
    };
  } catch (error) {
    return failure(error, "list");
  }
}

export async function getAccount(person: Dealer360Person & { sessionId?: string | null }, id: string, options: AccountReadOptions = {}): Promise<Dealer360Result<AccountDetail>> {
  if (!isAccountId(id)) return { ok: false, code: "NOT_FOUND", message: "That account wasn't found." };
  const view = options.view ?? "overview";
  const family = familyOf(view);
  try {
    const context = await contextFor(person);
    if (!context.ok) return context;
    const { scope, ownerId, readable, key, instanceUrl } = context.value;
    const cooling = options.fresh === true && !refreshAllowed(person.id);
    const fresh = options.fresh === true && !cooling;
    const entry = await cachedEntry(`${key}:detail:${id}`, CACHE_MS, async () => (((await salesforceGet(query(buildDetailSoql(id, readable, ownerId)))) as { records?: Record<string, unknown>[] }).records ?? [])[0] ?? null, fresh);
    const record = entry.value;
    // OWN: an account someone else owns is "not found", never "not yours" (nothing is confirmed).
    if (!record) return { ok: false, code: "NOT_FOUND", message: "That account wasn't found, or it isn't one you can see." };
    const sections = ACCOUNT_SECTIONS.map((section) => {
      const fields = readableFields(section.fields, readable);
      const values = valuesOf(record, fields);
      return { key: section.key, title: section.title, fields: fields.map((field) => ({ name: field.name, label: field.label, kind: field.kind, wide: Boolean(field.wide), value: values[field.name] ?? null })) };
    }).filter((section) => section.fields.length > 0);
    const name = typeof record.Name === "string" && record.Name.trim() ? record.Name.trim() : "Account";
    const values = valuesOf(record, readableFields(ALL_DETAIL_FIELDS, readable));
    // v1.122.0: same cache, renewed by Refresh. v1.123.0: each part remembers when it was read and whether it is a stale copy.
    let oldest = entry.at;
    let stale = Boolean(entry.stale);
    const partCache = async <T,>(part: string, load: () => Promise<T>): Promise<T> => {
      const got = await cachedEntry(`${key}:${part}`, CACHE_MS, load, fresh);
      oldest = Math.min(oldest, got.at);
      if (got.stale) stale = true;
      return got.value;
    };
    // v1.123.0: the performance views don't read the Overview's chart or history.
    const insights = await loadInsights({ id, ownerId, record, values, readable, instanceUrl, lite: family !== null }, partCache);
    const performance = family ? await loadPerformance(family, id, ownerId, partCache) : undefined;
    const fetchedAt = family ? oldest : entry.at;
    const refresh = outcome(fresh, family ? stale : Boolean(entry.stale), cooling, fetchedAt);
    await recordAudit({ actorUserId: person.id, action: "DEALER360_ACCOUNT_VIEWED", entityType: "SALESFORCE_ACCOUNT", entityId: id, sessionId: person.sessionId ?? null, metadata: { scope, view } }).catch((error) => logError("dealer 360 audit failed", error));
    return {
      ok: true,
      value: { id, name, scope, salesforceUrl: lightningUrl(instanceUrl, id, process.env.E2E_LOCAL_HTTP === "1"), sections, values, insights, view, ...(performance ? { performance } : {}), fetchedAt: new Date(fetchedAt).toISOString(), ...(refresh ? { refresh } : {}) },
    };
  } catch (error) {
    return failure(error, "detail");
  }
}

// v1.123.0 (D-729..D-732): one family's sources, each one aggregate query
// (after the account itself was found, so OWN is already checked; the query
// names the owner as well). A source Salesforce hides is "not readable"; one
// that fails is "unavailable": neither fails the page or the other sources.
async function loadPerformance(family: PerformanceFamily, id: string, ownerId: string | null, cache: <T>(part: string, load: () => Promise<T>) => Promise<T>, now = new Date()): Promise<Performance> {
  const window = fyWindow(now);
  const sources = await Promise.all(
    FAMILY_SOURCES[family].map(async (sourceKey): Promise<SourceFigures> => {
      const source = PERFORMANCE_SOURCES[sourceKey];
      try {
        const fields = await cache(`describe:${source.object}`, async () => {
          try {
            return (await describeObject(source.object)).map((field) => field.name);
          } catch (error) {
            if (error instanceof QueryRefused) return null; // hidden or not queryable: remembered with the account
            throw error;
          }
        });
        if (!fields) return unavailableFigures(source, "NOT_READABLE");
        const readable = new Set(fields);
        if (!sourceReadable(source, readable)) return unavailableFigures(source, "NOT_READABLE");
        const soql = buildPerformanceSoql(source, id, now, readable, ownerId);
        const records = await cache(`perf:${source.key}:${id}:${window.current}`, async () => ((await salesforceGet(query(soql))) as { records?: Record<string, unknown>[] }).records ?? []);
        return figuresOf(source, aggregateRowsOf(records), now, readable);
      } catch (error) {
        logError("dealer 360 performance failed", error, { operation: `performance:${source.key}` });
        return unavailableFigures(source, "UNAVAILABLE");
      }
    }),
  );
  return { family, currentFy: window.current, monthIndex: window.monthIndex, years: availableYears(sources, now), unit: PERFORMANCE_UNIT, sources };
}
