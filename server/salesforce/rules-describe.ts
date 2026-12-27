import "server-only";
import { API_VERSION, salesforceGet, SalesforceUnavailable } from "@/server/ai/connectors/salesforce-auth";
import { listObjects, SECRET_FIELD } from "@/server/ai/connectors/salesforce-query";
import { kindOf, SF_NAME, SfRuleRefused, type SfField } from "@/server/salesforce/rules-soql";

// v1.130.0 (D-823): what Salesforce rules may read, from Salesforce's live
// describe as the integration user (the one OAuth connection), cached for 10
// minutes per object. The same denylist as Pico Bot (SECRET_FIELD: passwords,
// session ids, tokens, Aadhaar, PAN, bank and KYC details, date of birth) and
// no encrypted fields: such a field is never offered, read, shown or stored.
const CACHE_MS = 10 * 60 * 1000;
const cache = new Map<string, { at: number; value: { label: string; fields: SfField[] } }>();
export function clearRuleDescribeCache(): void {
  cache.clear();
}

interface RawField {
  name?: string;
  label?: string;
  type?: string;
  filterable?: boolean;
  referenceTo?: string[];
  relationshipName?: string | null;
  picklistValues?: { value?: string; label?: string; active?: boolean }[];
}
export const isSecretField = (name: string, label: string): boolean => SECRET_FIELD.test(name) || SECRET_FIELD.test(label);

export function toRuleFields(raw: readonly RawField[]): SfField[] {
  return raw
    .filter((field) => field.name && SF_NAME.test(field.name) && !isSecretField(field.name, String(field.label ?? "")) && String(field.type ?? "").toLowerCase() !== "encryptedstring" && kindOf(String(field.type ?? "")) !== null)
    .map((field) => ({
      name: field.name!,
      label: String(field.label ?? field.name),
      type: String(field.type ?? "").toLowerCase(),
      filterable: field.filterable !== false,
      referenceTo: (field.referenceTo ?? []).filter((item) => SF_NAME.test(item)),
      relationshipName: field.relationshipName && SF_NAME.test(field.relationshipName) ? field.relationshipName : null,
      picklist: (field.picklistValues ?? []).filter((item) => item.active !== false && typeof item.value === "string").slice(0, 200).map((item) => ({ value: String(item.value), label: String(item.label ?? item.value) })),
    }));
}

// One object's readable fields (refused when it doesn't exist or can't be queried).
export async function describeForRules(object: string, fetchImpl?: typeof fetch): Promise<{ label: string; fields: SfField[] }> {
  if (!SF_NAME.test(object)) throw new SfRuleRefused("Choose an object.");
  const hit = cache.get(object);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  let result: { label?: string; queryable?: boolean; fields?: RawField[] };
  try {
    result = (await salesforceGet(`/services/data/${API_VERSION}/sobjects/${object}/describe`, fetchImpl)) as typeof result;
  } catch (error) {
    if (error instanceof SalesforceUnavailable && /NOT_FOUND|HTTP 404/.test(error.message)) throw new SfRuleRefused(`The object ${object} doesn't exist in Salesforce or the integration user can't see it.`);
    throw error;
  }
  if (!result.queryable) throw new SfRuleRefused(`The integration user can't read ${object}.`);
  const value = { label: String(result.label ?? object), fields: toRuleFields(result.fields ?? []) };
  cache.set(object, { at: Date.now(), value });
  return value;
}
export async function ruleFieldMap(object: string, fetchImpl?: typeof fetch): Promise<Map<string, SfField>> {
  return new Map((await describeForRules(object, fetchImpl)).fields.map((field) => [field.name, field]));
}

// The objects the integration user can read (cached in salesforce-query.ts).
export async function ruleObjects(search: string, fetchImpl?: typeof fetch): Promise<{ name: string; label: string }[]> {
  return (await listObjects(search.slice(0, 80), fetchImpl)).slice(0, 300);
}

// For the assignee: on a lookup to a non-User object (e.g. Executive,
// Employee__c), the related record's email field and its employee-code field,
// if it has them (first email-type field; a field labelled "Employee Code").
export async function personFieldsOf(object: string, fetchImpl?: typeof fetch): Promise<{ email: string | null; code: string | null }> {
  const { fields } = await describeForRules(object, fetchImpl);
  const email = fields.find((field) => field.type === "email")?.name ?? null;
  const code = fields.find((field) => field.name !== "Name" && /employee[\s_]*code/i.test(`${field.label} ${field.name}`))?.name ?? (fields.find((field) => field.name === "Name" && /code/i.test(field.label)) ? "Name" : null);
  return { email, code };
}
