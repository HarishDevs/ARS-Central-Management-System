import "server-only";
import { getConnection } from "@/lib/db/repositories/salesforce.repository";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { API_VERSION, salesforceGet, SalesforceUnavailable } from "@/server/ai/connectors/salesforce-auth";
import { describeObject, QueryRefused, salesforceUserIdFor } from "@/server/ai/connectors/salesforce-query";
import { salesforceScopeOf, type SalesforceScope } from "@/server/ai/chat-access";
import { overLimit } from "@/server/security/limits";
import { logError } from "@/lib/logging/logger";
import { ACCOUNT_SECTIONS, LIST_FIELDS, type FieldKind } from "@/server/salesforce/dealer360-config";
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
}

export interface AccountDetail {
  id: string;
  name: string;
  scope: "OWN" | "ALL";
  salesforceUrl: string | null;
  sections: { key: string; title: string; fields: { name: string; label: string; kind: FieldKind; wide: boolean; value: FieldValue }[] }[];
}

// ---------- the short in-memory cache (never the database) ----------
const cache = new Map<string, { at: number; value: unknown }>();
async function cached<T>(key: string, ms: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ms) return hit.value as T;
  const value = await load();
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value as string);
  cache.set(key, { at: Date.now(), value });
  return value;
}
export function clearDealer360CacheForTests(): void {
  cache.clear();
}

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

export async function listAccounts(person: Dealer360Person, input: ListQuery): Promise<Dealer360Result<AccountListPage>> {
  try {
    const context = await contextFor(person);
    if (!context.ok) return context;
    const { scope, ownerId, readable, key } = context.value;
    const listKey = `${key}:list:${JSON.stringify(input)}`;
    const [page, total, facets] = await Promise.all([
      cached(listKey, CACHE_MS, async () => ((await salesforceGet(query(buildListSoql(input, readable, ownerId)))) as { records?: Record<string, unknown>[] }).records ?? []),
      cached(`${key}:count:${JSON.stringify({ ...input, page: 0 })}`, CACHE_MS, async () => Number(((await salesforceGet(query(buildCountSoql(input, readable, ownerId)))) as { totalSize?: number }).totalSize ?? 0)),
      cached(`${key}:facets`, CACHE_MS * 3, async () => {
        const soql = buildFacetSoql(readable, ownerId);
        const records = soql ? (((await salesforceGet(query(soql))) as { records?: Record<string, unknown>[] }).records ?? []) : [];
        return {
          categories: distinctValues(records, (record) => record.Customer_category__c),
          statuses: distinctValues(records, (record) => record.Status__c),
          regions: distinctValues(records, (record) => (record.Region__r as { Name?: unknown } | null)?.Name),
        };
      }),
    ]);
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
      },
    };
  } catch (error) {
    return failure(error, "list");
  }
}

export async function getAccount(person: Dealer360Person & { sessionId?: string | null }, id: string): Promise<Dealer360Result<AccountDetail>> {
  if (!isAccountId(id)) return { ok: false, code: "NOT_FOUND", message: "That account wasn't found." };
  try {
    const context = await contextFor(person);
    if (!context.ok) return context;
    const { scope, ownerId, readable, key, instanceUrl } = context.value;
    const record = await cached(`${key}:detail:${id}`, CACHE_MS, async () => (((await salesforceGet(query(buildDetailSoql(id, readable, ownerId)))) as { records?: Record<string, unknown>[] }).records ?? [])[0] ?? null);
    // OWN: an account someone else owns is "not found", never "not yours" (nothing is confirmed).
    if (!record) return { ok: false, code: "NOT_FOUND", message: "That account wasn't found, or it isn't one you can see." };
    const sections = ACCOUNT_SECTIONS.map((section) => {
      const fields = readableFields(section.fields, readable);
      const values = valuesOf(record, fields);
      return { key: section.key, title: section.title, fields: fields.map((field) => ({ name: field.name, label: field.label, kind: field.kind, wide: Boolean(field.wide), value: values[field.name] ?? null })) };
    }).filter((section) => section.fields.length > 0);
    const name = typeof record.Name === "string" && record.Name.trim() ? record.Name.trim() : "Account";
    await recordAudit({ actorUserId: person.id, action: "DEALER360_ACCOUNT_VIEWED", entityType: "SALESFORCE_ACCOUNT", entityId: id, sessionId: person.sessionId ?? null, metadata: { scope } }).catch((error) => logError("dealer 360 audit failed", error));
    return { ok: true, value: { id, name, scope, salesforceUrl: lightningUrl(instanceUrl, id, process.env.E2E_LOCAL_HTTP === "1"), sections } };
  } catch (error) {
    return failure(error, "detail");
  }
}
