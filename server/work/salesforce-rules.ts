import "server-only";
import { createHash } from "node:crypto";
import * as sfRepo from "@/lib/db/repositories/salesforce-rules.repository";
import * as autoRepo from "@/lib/db/repositories/automations.repository";
import type { RuleDefinition } from "@/server/work/automation-rules";
import { API_VERSION, salesforceGet, SalesforceUnavailable } from "@/server/ai/connectors/salesforce-auth";
import { describeForRules, ruleFieldMap, ruleObjects } from "@/server/salesforce/rules-describe";
import { countSoql, formatValue, recordUrl, SF_ID, SF_NAME, SfRuleRefused, stampFieldOf, valueOf, type SalesforceTrigger, type SfField } from "@/server/salesforce/rules-soql";
import { salesforceRulesLive } from "@/server/work/salesforce-engine";

// v1.130.0 (D-823, D-826, D-827): the Salesforce side of project rules for
// the builder and the task page. Who may build: the project's owners (admins
// count as owners) — stricter than ordinary rules, which editors may build
// (owner: "only project owners or admins"); the Super Admin's switch must be
// on and Salesforce connected. Reads are live, as the integration user,
// through the shared connection; the describe is cached 10 minutes, a task
// panel's record 5 minutes.

export const isSalesforceDef = (def: RuleDefinition | null | undefined): boolean => def?.trigger?.type === "SALESFORCE_RECORD";
export const salesforceOf = (def: RuleDefinition | null | undefined): SalesforceTrigger | undefined => (def?.trigger?.type === "SALESFORCE_RECORD" ? def.trigger.salesforce : undefined);

// The object + conditions + only-new of a version: a change starts the cursor again.
export function definitionHash(sf: SalesforceTrigger): string {
  return createHash("sha256").update(JSON.stringify({ object: sf.object, match: sf.match, conditions: sf.conditions, onlyNew: sf.onlyNew })).digest("hex");
}

export const SF_OWNERS_ONLY = "Only the project's owners (or an admin) build Salesforce rules.";
export const SF_SWITCHED_OFF = "Salesforce rules are switched off by the Super Admin.";
export const SF_NOT_CONNECTED = "Salesforce isn't connected. Ask the Super Admin to connect it.";

export interface SalesforceBuilderInfo {
  offered: boolean; // the switch is on and Salesforce is connected
  canBuild: boolean; // offered, and this person is an owner / admin of the project
  reason: string | null; // why not
  state: { checkedAt: string | null; nextAt: string | null; lastOkAt: string | null; lastError: string | null; backoffUntil: string | null; lastFound: number; lastCreated: number; failures: number } | null;
  linked: number;
}
export async function builderInfo(ruleId: number, projectRole: string | null): Promise<SalesforceBuilderInfo> {
  const live = await salesforceRulesLive();
  const owner = projectRole === "OWNER";
  const offered = live.on && live.connected;
  const reason = !live.on ? SF_SWITCHED_OFF : !live.connected ? SF_NOT_CONNECTED : !owner ? SF_OWNERS_ONLY : null;
  const [state, linked] = await Promise.all([sfRepo.findState(ruleId), sfRepo.countLinks(ruleId)]);
  const iso = (value: Date | null) => value?.toISOString() ?? null;
  return {
    offered,
    canBuild: offered && owner,
    reason,
    state: state ? { checkedAt: iso(state.checkedAt), nextAt: iso(state.nextAt), lastOkAt: iso(state.lastOkAt), lastError: state.lastError, backoffUntil: iso(state.backoffUntil), lastFound: state.lastFound, lastCreated: state.lastCreated, failures: state.failures } : null,
    linked,
  };
}

// The object's fields for the builder and the checks (null when Salesforce can't be read now).
export async function fieldsFor(object: string | null | undefined, fetchImpl?: typeof fetch): Promise<Map<string, SfField> | null> {
  if (!object) return null;
  try {
    return await ruleFieldMap(object, fetchImpl);
  } catch {
    return null;
  }
}

type Out<T> = { ok: true; value: T } | { ok: false; message: string };
const readable = (error: unknown): string => (error instanceof SfRuleRefused || error instanceof SalesforceUnavailable ? error.message : "Salesforce couldn't be read just now. Try again.");

export async function objectsFor(search: string, fetchImpl?: typeof fetch): Promise<Out<{ name: string; label: string }[]>> {
  try {
    return { ok: true, value: await ruleObjects(search, fetchImpl) };
  } catch (error) {
    return { ok: false, message: readable(error) };
  }
}
export async function describeFor(object: string, fetchImpl?: typeof fetch): Promise<Out<{ label: string; fields: SfField[]; watchable: boolean }>> {
  try {
    const described = await describeForRules(object, fetchImpl);
    return { ok: true, value: { ...described, watchable: stampFieldOf(new Map(described.fields.map((field) => [field.name, field]))) !== null } };
  } catch (error) {
    return { ok: false, message: readable(error) };
  }
}
// "Check now" in the builder: how many records match today (a count only, no record is read).
export async function countFor(sf: SalesforceTrigger, since: string | null, fetchImpl?: typeof fetch): Promise<Out<number>> {
  if (!sf.object) return { ok: false, message: "Choose an object first." };
  try {
    const fields = await ruleFieldMap(sf.object, fetchImpl);
    const soql = countSoql(sf.object, sf.conditions, sf.match, fields, sf.onlyNew ? since : null, stampFieldOf(fields) ?? "SystemModstamp");
    const result = (await salesforceGet(`/services/data/${API_VERSION}/query?q=${encodeURIComponent(soql)}`, fetchImpl)) as { totalSize?: number };
    return { ok: true, value: Number(result.totalSize ?? 0) };
  } catch (error) {
    return { ok: false, message: readable(error) };
  }
}

// After a publish of a Salesforce rule (same transaction): its check state.
export async function onPublished(ruleId: number, def: RuleDefinition, connection: Parameters<typeof sfRepo.preparePublished>[4]): Promise<void> {
  const sf = salesforceOf(def);
  if (!sf?.object) return;
  await sfRepo.preparePublished(ruleId, sf.object, definitionHash(sf), new Date().toISOString(), connection);
}
export async function checkNow(ruleId: number): Promise<void> {
  await sfRepo.checkSoon(ruleId);
}

// ---- the linked task's panel --------------------------------------------------------------------
export interface RecordPanel {
  object: string;
  objectLabel: string;
  recordId: string;
  url: string | null;
  rows: { label: string; value: string }[];
  ruleName: string | null;
  assigneeMatched: boolean;
  note: string | null; // why no live fields
}
const PANEL_MS = 5 * 60 * 1000;
const panelCache = new Map<string, { at: number; record: Record<string, unknown> }>();
export function clearPanelCacheForTests(): void {
  panelCache.clear();
}
const DEFAULT_PANEL = ["Name", "Status__c", "StageName", "Status", "OwnerId", "CreatedDate", "LastModifiedDate"];

// Called only for a task the person may see (the task page checks first).
export async function recordPanelFor(taskId: number, fetchImpl?: typeof fetch): Promise<RecordPanel | null> {
  const link = await sfRepo.linkForTask(taskId);
  if (!link || !SF_NAME.test(link.object) || !SF_ID.test(link.recordId)) return null;
  const rule = await autoRepo.findRule(link.automationId);
  const live = await salesforceRulesLive();
  const base: RecordPanel = { object: link.object, objectLabel: link.object, recordId: link.recordId, url: live.instanceUrl ? recordUrl(live.instanceUrl, link.object, link.recordId) : null, rows: [], ruleName: rule?.name ?? null, assigneeMatched: link.assigneeMatched, note: null };
  if (!live.on) return { ...base, note: SF_SWITCHED_OFF };
  if (!live.connected) return { ...base, note: SF_NOT_CONNECTED };
  try {
    const described = await describeForRules(link.object, fetchImpl);
    const fields = new Map(described.fields.map((field) => [field.name, field]));
    const wanted = (salesforceOf(rule?.published)?.panelFields?.length ? salesforceOf(rule?.published)!.panelFields! : DEFAULT_PANEL).filter((name) => fields.has(name)).slice(0, 8);
    if (!wanted.length) return { ...base, objectLabel: described.label };
    const select = [...new Set(wanted.flatMap((name) => {
      const field = fields.get(name)!;
      return field.type === "reference" && field.relationshipName ? [name, `${field.relationshipName}.Name`] : [name];
    }))];
    const key = `${link.object}:${link.recordId}:${select.join(",")}`;
    const hit = panelCache.get(key);
    let record = hit && Date.now() - hit.at < PANEL_MS ? hit.record : null;
    if (!record) {
      const soql = `SELECT ${select.join(", ")} FROM ${link.object} WHERE Id = '${link.recordId}' WITH USER_MODE LIMIT 1`;
      const result = (await salesforceGet(`/services/data/${API_VERSION}/query?q=${encodeURIComponent(soql)}`, fetchImpl)) as { records?: Record<string, unknown>[] };
      record = result.records?.[0] ?? null;
      if (!record) return { ...base, objectLabel: described.label, note: "The record wasn't found in Salesforce (deleted, or the integration user can no longer see it)." };
      panelCache.set(key, { at: Date.now(), record });
      if (panelCache.size > 500) panelCache.delete(panelCache.keys().next().value!);
    }
    const rows = wanted.map((name) => ({ label: fields.get(name)!.label, value: formatValue(valueOf(record!, fields.get(name), name), fields.get(name)) || "—" }));
    return { ...base, objectLabel: described.label, rows };
  } catch (error) {
    return { ...base, note: error instanceof SalesforceUnavailable || error instanceof SfRuleRefused ? error.message : "Salesforce couldn't be read just now." };
  }
}
