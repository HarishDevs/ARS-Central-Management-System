import { z } from "zod";
import { TASK_PRIORITIES } from "@/server/modules/settings";

// v1.130.0 (D-822..D-828; owner 27 Dec 2026: "in Projects use Salesforce
// Connectors to read … and create tasks in the projects based on the
// Conditions"). Pure: the definition of the project-rule trigger "A Salesforce
// record matches conditions", the condition → SOQL builder and the task
// templates. Used by the builder (inline problems), the server (which checks
// everything again against Salesforce's live describe) and the engine.
// READ-ONLY: nothing here (or anywhere in this release) writes to Salesforce.
// Every name that reaches a query matches SF_NAME and is a field the describe
// offered (never a SECRET_FIELD); every value is typed by the field's type and
// quoted with soqlString / soqlLike, so nothing a person types becomes SOQL.

export const SF_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;
export const SF_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;
export const SF_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})$/;

// ---- limits ------------------------------------------------------------------------------------
export const SF_MAX_CONDITIONS = 10;
export const SF_MAX_IN_VALUES = 50;
export const SF_VALUE_MAX = 200;
export const SF_MAX_FIELD_MAP = 20;
export const SF_MAX_PRIORITY_MAP = 20;
export const SF_MAX_PANEL_FIELDS = 8;
export const SF_TITLE_MAX = 200;
export const SF_DESCRIPTION_MAX = 4000;
export const SF_EVERY_MIN = 5;
export const SF_EVERY_MAX = 60;
export const SF_EVERY_DEFAULT = 15;
export const SF_PAGE_SIZE = 200; // records per query
export const SF_PAGES_PER_CHECK = 5; // queries per rule per check
export const SF_TASKS_PER_CHECK = 200; // new tasks per rule per check (the rest wait for the next check)

// ---- field kinds and operators -----------------------------------------------------------------
export type SfFieldKind = "text" | "picklist" | "multipicklist" | "number" | "boolean" | "date" | "datetime" | "reference" | "id";
// Salesforce describe types → what a condition can do with them. Anything else
// (base64, address, location, encryptedstring, anyType, complexvalue …) is never offered.
export function kindOf(type: string): SfFieldKind | null {
  switch (type.toLowerCase()) {
    case "string":
    case "textarea":
    case "email":
    case "phone":
    case "url":
    case "combobox":
      return "text";
    case "picklist":
      return "picklist";
    case "multipicklist":
      return "multipicklist";
    case "double":
    case "currency":
    case "percent":
    case "int":
    case "long":
      return "number";
    case "boolean":
      return "boolean";
    case "date":
      return "date";
    case "datetime":
      return "datetime";
    case "reference":
      return "reference";
    case "id":
      return "id";
    default:
      return null;
  }
}

export const SF_OPS = ["EQ", "NE", "CONTAINS", "GT", "LT", "EMPTY", "NOT_EMPTY", "IN", "NEXT_DAYS", "LAST_DAYS"] as const;
export type SfOp = (typeof SF_OPS)[number];
export const SF_OP_LABEL: Record<SfOp, string> = {
  EQ: "equals",
  NE: "does not equal",
  CONTAINS: "contains",
  GT: "is greater than / after",
  LT: "is less than / before",
  EMPTY: "is empty",
  NOT_EMPTY: "is not empty",
  IN: "is one of (list)",
  NEXT_DAYS: "is within the next N days",
  LAST_DAYS: "is within the last N days",
};
export function opsForKind(kind: SfFieldKind): SfOp[] {
  switch (kind) {
    case "text":
    case "picklist":
      return ["EQ", "NE", "CONTAINS", "IN", "EMPTY", "NOT_EMPTY"];
    case "multipicklist":
      return ["CONTAINS", "EMPTY", "NOT_EMPTY"];
    case "number":
      return ["EQ", "NE", "GT", "LT", "IN", "EMPTY", "NOT_EMPTY"];
    case "boolean":
      return ["EQ"];
    case "date":
    case "datetime":
      return ["EQ", "NE", "GT", "LT", "NEXT_DAYS", "LAST_DAYS", "EMPTY", "NOT_EMPTY"];
    case "reference":
    case "id":
      return ["EQ", "NE", "IN", "EMPTY", "NOT_EMPTY"];
  }
}
export const sfOpNeedsValue = (op: SfOp) => op !== "EMPTY" && op !== "NOT_EMPTY";

// One field of an object, as the describe gives it (secrets already removed).
export interface SfField {
  name: string;
  label: string;
  type: string;
  filterable: boolean;
  referenceTo: string[];
  relationshipName: string | null;
  picklist: { value: string; label: string }[];
}
export type SfFieldMap = ReadonlyMap<string, SfField>;

// ---- the definition (stored in the rule's trigger) ---------------------------------------------
const nameSchema = z.string().regex(SF_NAME);
const idSchema = z.number().int().positive().max(9_999_999_999);
export const sfConditionSchema = z.object({
  field: nameSchema,
  op: z.enum(SF_OPS),
  value: z.string().max(SF_VALUE_MAX).nullable().optional(),
  values: z.array(z.string().max(SF_VALUE_MAX)).max(SF_MAX_IN_VALUES).optional(),
});
export type SfCondition = z.infer<typeof sfConditionSchema>;
const priority = z.enum(TASK_PRIORITIES as unknown as [string, ...string[]]);
export const salesforceTriggerSchema = z.object({
  object: nameSchema.nullable(),
  match: z.enum(["ALL", "ANY"]),
  conditions: z.array(sfConditionSchema).max(SF_MAX_CONDITIONS),
  onlyNew: z.boolean(), // only records created or changed after the rule was first published
  everyMinutes: z.number().int().min(SF_EVERY_MIN).max(SF_EVERY_MAX),
  onChange: z.enum(["NOTHING", "COMMENT"]), // a linked record changes and still matches
  title: z.string().max(SF_TITLE_MAX),
  description: z.string().max(SF_DESCRIPTION_MAX),
  dueField: nameSchema.nullable().optional(), // a date / date-time field of the record
  dueDays: z.number().int().min(0).max(365).nullable().optional(), // N working days after the task is made (also the fallback)
  priorityField: nameSchema.nullable().optional(),
  priorityMap: z.array(z.object({ value: z.string().max(SF_VALUE_MAX), priority })).max(SF_MAX_PRIORITY_MAP).optional(),
  priorityDefault: priority.optional(),
  sectionId: idSchema.nullable().optional(),
  fieldMap: z.array(z.object({ fieldId: idSchema, sfField: nameSchema })).max(SF_MAX_FIELD_MAP).optional(),
  assigneeField: nameSchema.nullable().optional(),
  fallbackUserId: idSchema.nullable().optional(), // null = the rule's owner
  panelFields: z.array(nameSchema).max(SF_MAX_PANEL_FIELDS).optional(),
});
export type SalesforceTrigger = z.infer<typeof salesforceTriggerSchema>;
export const NEW_SALESFORCE_TRIGGER: SalesforceTrigger = { object: null, match: "ALL", conditions: [], onlyNew: true, everyMinutes: SF_EVERY_DEFAULT, onChange: "NOTHING", title: "", description: "", dueField: null, dueDays: 3, priorityField: null, priorityMap: [], sectionId: null, fieldMap: [], assigneeField: null, fallbackUserId: null, panelFields: [] };

// ---- quoting -----------------------------------------------------------------------------------
export class SfRuleRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SfRuleRefused";
  }
}
// A SOQL string literal: every character SOQL treats specially is escaped
// (backslash first), control characters are dropped.
export function soqlString(value: string): string {
  if (value.length > SF_VALUE_MAX) throw new SfRuleRefused("A condition value is too long.");
  const clean = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  return `'${clean.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t")}'`;
}
// A LIKE pattern "contains": % and _ in the value are matched literally.
export function soqlLike(value: string): string {
  const quoted = soqlString(value);
  return `'%${quoted.slice(1, -1).replace(/%/g, "\\%").replace(/_/g, "\\_")}%'`;
}
const DAY = /^\d{4}-\d{2}-\d{2}$/;
function numberLiteral(value: string): string {
  const text = value.trim();
  if (!/^-?\d{1,15}(\.\d{1,8})?$/.test(text)) throw new SfRuleRefused("Enter a number.");
  return String(Number(text));
}
function dayLiteral(value: string): string {
  if (!DAY.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) throw new SfRuleRefused("Choose a date.");
  return value;
}
// A calendar day in India time as a UTC range, for date-time fields.
const IST_MS = 330 * 60 * 1000;
export function istDay(day: string): { start: string; end: string } {
  const start = Date.parse(`${dayLiteral(day)}T00:00:00Z`) - IST_MS;
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
  return { start: iso(start), end: iso(start + 86_400_000) };
}
export function stampLiteral(value: string): string {
  if (!SF_STAMP.test(value)) throw new SfRuleRefused("Unexpected Salesforce time.");
  const ms = Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  if (!Number.isFinite(ms)) throw new SfRuleRefused("Unexpected Salesforce time.");
  return new Date(ms).toISOString();
}
const daysOf = (value: string | null | undefined) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 365) throw new SfRuleRefused("Enter a number of days from 1 to 365.");
  return n;
};

// ---- one condition → SOQL ----------------------------------------------------------------------
export function conditionClause(condition: SfCondition, field: SfField | undefined): string {
  if (!field || !SF_NAME.test(condition.field) || field.name !== condition.field) throw new SfRuleRefused(`The field ${condition.field.slice(0, 80)} isn't available.`);
  if (!field.filterable) throw new SfRuleRefused(`Salesforce can't filter on ${field.label}.`);
  const kind = kindOf(field.type);
  if (!kind) throw new SfRuleRefused(`${field.label} can't be used in a condition.`);
  if (!opsForKind(kind).includes(condition.op)) throw new SfRuleRefused(`“${SF_OP_LABEL[condition.op]}” doesn't work with ${field.label}.`);
  const f = field.name;
  const value = condition.value ?? "";
  const typed = (raw: string): string => {
    switch (kind) {
      case "number":
        return numberLiteral(raw);
      case "boolean":
        if (raw !== "true" && raw !== "false") throw new SfRuleRefused("Choose yes or no.");
        return raw;
      case "date":
        return dayLiteral(raw);
      default:
        if (!raw.trim()) throw new SfRuleRefused("Enter a value.");
        return soqlString(raw);
    }
  };
  switch (condition.op) {
    case "EMPTY":
      return `${f} = null`;
    case "NOT_EMPTY":
      return `${f} != null`;
    case "NEXT_DAYS":
      return `(${f} = TODAY OR ${f} = NEXT_N_DAYS:${daysOf(value)})`;
    case "LAST_DAYS":
      return `${f} = LAST_N_DAYS:${daysOf(value)}`;
    case "CONTAINS":
      if (!value.trim()) throw new SfRuleRefused("Enter the text to look for.");
      return kind === "multipicklist" ? `${f} INCLUDES (${soqlString(value)})` : `${f} LIKE ${soqlLike(value)}`;
    case "IN": {
      const values = (condition.values ?? []).map((item) => item.trim()).filter(Boolean);
      if (!values.length) throw new SfRuleRefused("Add at least one value to the list.");
      if (values.length > SF_MAX_IN_VALUES) throw new SfRuleRefused(`At most ${SF_MAX_IN_VALUES} values.`);
      return `${f} IN (${[...new Set(values)].map(typed).join(", ")})`;
    }
    case "EQ":
    case "NE":
    case "GT":
    case "LT": {
      if (kind === "datetime") {
        const { start, end } = istDay(value);
        if (condition.op === "EQ") return `(${f} >= ${start} AND ${f} < ${end})`;
        if (condition.op === "NE") return `(${f} < ${start} OR ${f} >= ${end})`;
        return condition.op === "GT" ? `${f} >= ${end}` : `${f} < ${start}`;
      }
      const symbol = { EQ: "=", NE: "!=", GT: ">", LT: "<" }[condition.op];
      return `${f} ${symbol} ${typed(value)}`;
    }
  }
}

export function whereClause(conditions: readonly SfCondition[], match: "ALL" | "ANY", fields: SfFieldMap): string | null {
  if (!conditions.length) return null;
  if (conditions.length > SF_MAX_CONDITIONS) throw new SfRuleRefused(`At most ${SF_MAX_CONDITIONS} conditions.`);
  const parts = conditions.map((condition) => conditionClause(condition, fields.get(condition.field)));
  return parts.length === 1 ? parts[0]! : `(${parts.join(match === "ANY" ? " OR " : " AND ")})`;
}

// ---- the queries the engine sends -----------------------------------------------------------
export interface PollQuery {
  object: string;
  select: readonly string[]; // field names or Relationship.Field (one level)
  conditions: readonly SfCondition[];
  match: "ALL" | "ANY";
  stamp: "SystemModstamp" | "LastModifiedDate";
  since: string | null; // only-new: changed after this moment
  after: { stamp: string; id: string } | null; // keyset cursor: the last record handled
  limit: number;
}
const SELECT_ITEM = /^[A-Za-z][A-Za-z0-9_]{0,79}(?:\.[A-Za-z][A-Za-z0-9_]{0,79})?$/;
export function pollSoql(query: PollQuery, fields: SfFieldMap): string {
  if (!SF_NAME.test(query.object)) throw new SfRuleRefused("Choose an object.");
  if (!fields.has(query.stamp)) throw new SfRuleRefused("This object has no last-modified time, so changes can't be watched.");
  for (const item of query.select) {
    if (!SELECT_ITEM.test(item)) throw new SfRuleRefused("Unexpected field name.");
    if (!item.includes(".") && !fields.has(item)) throw new SfRuleRefused(`The field ${item} isn't available.`);
  }
  const select = [...new Set(["Id", query.stamp, ...query.select])];
  const where: string[] = [];
  const conditions = whereClause(query.conditions, query.match, fields);
  if (conditions) where.push(conditions);
  if (query.since) where.push(`${query.stamp} > ${stampLiteral(query.since)}`);
  if (query.after) {
    if (!SF_ID.test(query.after.id)) throw new SfRuleRefused("Unexpected Salesforce id.");
    const at = stampLiteral(query.after.stamp);
    where.push(`(${query.stamp} > ${at} OR (${query.stamp} = ${at} AND Id > '${query.after.id}'))`);
  }
  const limit = Math.max(1, Math.min(SF_PAGE_SIZE, Math.floor(query.limit)));
  return `SELECT ${select.join(", ")} FROM ${query.object}${where.length ? ` WHERE ${where.join(" AND ")}` : ""} WITH USER_MODE ORDER BY ${query.stamp} ASC, Id ASC LIMIT ${limit}`;
}
// "Check now" in the builder: how many records match today (a number only).
export function countSoql(object: string, conditions: readonly SfCondition[], match: "ALL" | "ANY", fields: SfFieldMap, since: string | null, stamp: PollQuery["stamp"] = "SystemModstamp"): string {
  if (!SF_NAME.test(object)) throw new SfRuleRefused("Choose an object.");
  const where: string[] = [];
  const conditionText = whereClause(conditions, match, fields);
  if (conditionText) where.push(conditionText);
  if (since && fields.has(stamp)) where.push(`${stamp} > ${stampLiteral(since)}`);
  return `SELECT COUNT() FROM ${object}${where.length ? ` WHERE ${where.join(" AND ")}` : ""} WITH USER_MODE`;
}
// The watched time field: SystemModstamp, else LastModifiedDate.
export function stampFieldOf(fields: SfFieldMap): PollQuery["stamp"] | null {
  return fields.has("SystemModstamp") ? "SystemModstamp" : fields.has("LastModifiedDate") ? "LastModifiedDate" : null;
}

// ---- templates ---------------------------------------------------------------------------------
const PLACEHOLDER = /\{\{\s*([A-Za-z][A-Za-z0-9_]{0,79})\s*\}\}/g;
export function placeholders(template: string): string[] {
  return [...new Set([...template.matchAll(PLACEHOLDER)].map((match) => match[1]!))];
}
// What a reference field shows: its related record's Name, if read.
export const relationNameOf = (field: SfField): string | null => (field.type.toLowerCase() === "reference" && field.relationshipName && SF_NAME.test(field.relationshipName) ? `${field.relationshipName}.Name` : null);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function formatValue(value: unknown, field: SfField | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  const type = field?.type.toLowerCase() ?? "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return Number.isInteger(value) ? value.toLocaleString("en-IN") : value.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  if (typeof value === "object") return "";
  const text = String(value);
  if (type === "date" && DAY.test(text)) {
    const [y, m, d] = text.split("-").map(Number);
    return `${d} ${MONTHS[m! - 1]} ${y}`;
  }
  if (type === "datetime" && SF_STAMP.test(text)) {
    const local = new Date(Date.parse(stampLiteral(text)) + IST_MS);
    return `${local.getUTCDate()} ${MONTHS[local.getUTCMonth()]} ${local.getUTCFullYear()}, ${String(local.getUTCHours()).padStart(2, "0")}:${String(local.getUTCMinutes()).padStart(2, "0")}`;
  }
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}
// A record's value for a field: a reference shows the related record's Name when it was read.
export function valueOf(record: Readonly<Record<string, unknown>>, field: SfField | undefined, name: string): unknown {
  if (field?.type.toLowerCase() === "reference" && field.relationshipName) {
    const related = record[field.relationshipName];
    if (related && typeof related === "object" && typeof (related as { Name?: unknown }).Name === "string") return (related as { Name: string }).Name;
  }
  return record[name];
}
export function renderTemplate(template: string, record: Readonly<Record<string, unknown>>, fields: SfFieldMap, max: number): string {
  const text = template.replace(PLACEHOLDER, (_whole, name: string) => {
    const field = fields.get(name);
    // A record's value is text, never markup: < and > become ‹ › so a description is never taken for HTML.
    return field ? formatValue(valueOf(record, field, name), field).replace(/</g, "‹").replace(/>/g, "›") : "";
  });
  return text.replace(/[ \t]+\n/g, "\n").trim().slice(0, max);
}

// The fields a definition reads from each record (besides Id and the time field).
export function readFields(def: SalesforceTrigger, fields: SfFieldMap): string[] {
  const names = new Set<string>();
  const add = (name: string | null | undefined) => {
    if (!name) return;
    const field = fields.get(name);
    if (!field) return;
    names.add(name);
    const related = relationNameOf(field);
    if (related) names.add(related);
  };
  for (const name of [...placeholders(def.title), ...placeholders(def.description)]) add(name);
  add(def.dueField);
  add(def.priorityField);
  for (const item of def.fieldMap ?? []) add(item.sfField);
  if (def.assigneeField && fields.has(def.assigneeField)) names.add(def.assigneeField);
  return [...names];
}

// ---- mapping a record to the task ---------------------------------------------------------------
export function priorityFor(def: SalesforceTrigger, record: Readonly<Record<string, unknown>>, fields: SfFieldMap): string {
  const fallback = def.priorityDefault ?? "NORMAL";
  if (!def.priorityField) return fallback;
  const raw = valueOf(record, fields.get(def.priorityField), def.priorityField);
  if (raw === null || raw === undefined) return fallback;
  const text = String(raw).trim().toLowerCase();
  return def.priorityMap?.find((item) => item.value.trim().toLowerCase() === text)?.priority ?? fallback;
}
// The due day: the record's date field (a date-time is taken as its India day), else null (the caller adds N working days).
export function dueDayFrom(def: SalesforceTrigger, record: Readonly<Record<string, unknown>>, fields: SfFieldMap): string | null {
  if (!def.dueField) return null;
  const field = fields.get(def.dueField);
  const raw = record[def.dueField];
  if (!field || typeof raw !== "string") return null;
  if (field.type.toLowerCase() === "date" && DAY.test(raw)) return raw;
  if (field.type.toLowerCase() === "datetime" && SF_STAMP.test(raw)) return new Date(Date.parse(stampLiteral(raw)) + IST_MS).toISOString().slice(0, 10);
  return null;
}
// A Salesforce address only (the e2e tests' local stand-in too, when E2E_LOCAL_HTTP is set for the test server).
const sfHost = (url: string) => /^https:\/\/[\w.-]+\.(salesforce|force)\.com$/.test(url) || (process.env.E2E_LOCAL_HTTP === "1" && /^http:\/\/127\.0\.0\.1:\d+$/.test(url));
export const recordUrl = (instanceUrl: string, object: string, id: string): string | null => (sfHost(instanceUrl) && SF_NAME.test(object) && SF_ID.test(id) ? `${instanceUrl}/lightning/r/${object}/${id}/view` : null);

// ---- checks (inline problems; the server checks again with the live describe) ------------------
export interface SfCheckContext {
  sectionIds: readonly number[];
  activePeople: ReadonlySet<number>;
  projectFields: readonly { id: number; type: string }[];
  fields: SfFieldMap | null; // the object's describe, when loaded
}
const DATE_KINDS: readonly SfFieldKind[] = ["date", "datetime"];
export function checkSalesforceTrigger(def: SalesforceTrigger | undefined, ctx: SfCheckContext): string | null {
  if (!def) return "Set up the Salesforce part of this trigger.";
  if (!def.object) return "Choose the Salesforce object to watch.";
  if (!def.title.trim()) return "Write the new task's title (you can use {{Field}} placeholders).";
  if (def.sectionId && !ctx.sectionIds.includes(def.sectionId)) return "Choose a section of this project.";
  if (def.fallbackUserId && !ctx.activePeople.has(def.fallbackUserId)) return "Choose an active person for tasks whose assignee isn't matched.";
  for (const item of def.fieldMap ?? []) if (!ctx.projectFields.some((field) => field.id === item.fieldId && ["TEXT", "NUMBER", "DATE", "SELECT"].includes(field.type))) return "Map record fields to text, number, date or single-choice fields of this project.";
  for (const condition of def.conditions) {
    if (sfOpNeedsValue(condition.op) && condition.op !== "IN" && !(condition.value ?? "").trim()) return "Give every condition a value.";
    if (condition.op === "IN" && !(condition.values ?? []).some((value) => value.trim())) return "Add at least one value to the list.";
  }
  const fields = ctx.fields;
  if (!fields) return null;
  if (!stampFieldOf(fields)) return "This object has no last-modified time, so changes can't be watched.";
  try {
    whereClause(def.conditions, def.match, fields);
  } catch (error) {
    return error instanceof SfRuleRefused ? error.message : "Check the conditions.";
  }
  for (const name of [...placeholders(def.title), ...placeholders(def.description)]) if (!fields.has(name)) return `{{${name}}} isn't a readable field of this object.`;
  if (def.dueField && !DATE_KINDS.includes(kindOf(fields.get(def.dueField)?.type ?? "") as SfFieldKind)) return "The due date field must be a date or date-time field.";
  if (def.priorityField && !fields.has(def.priorityField)) return "Choose a readable field for the priority.";
  if (def.assigneeField) {
    const kind = kindOf(fields.get(def.assigneeField)?.type ?? "");
    if (kind !== "reference" && kind !== "text") return "The assignee field must be a lookup (such as Owner or Executive) or a text / email field.";
  }
  for (const item of def.fieldMap ?? []) if (!fields.has(item.sfField)) return "Map only readable fields of this object.";
  for (const name of def.panelFields ?? []) if (!fields.has(name)) return "Show only readable fields in the task's Salesforce panel.";
  return null;
}
