import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { runAsAutomation } from "@/lib/automation/context";
import * as autoRepo from "@/lib/db/repositories/automations.repository";
import type { RuleRecord, StepOutcome } from "@/lib/db/repositories/automations.repository";
import * as sfRepo from "@/lib/db/repositories/salesforce-rules.repository";
import * as fieldsRepo from "@/lib/db/repositories/fields.repository";
import { findTask } from "@/lib/db/repositories/tasks.repository";
import { systemUserId } from "@/lib/db/repositories/intake-forms.repository";
import { getConnection } from "@/lib/db/repositories/salesforce.repository";
import { findUserById } from "@/lib/db/repositories/users.repository";
import { logError } from "@/lib/logging/logger";
import { automationMessages } from "@/server/modules/messages";
import type { TaskActor } from "@/server/modules/tasks";
import { getSettingValue } from "@/server/settings/values";
import { API_VERSION, salesforceGet, SalesforceUnavailable } from "@/server/ai/connectors/salesforce-auth";
import { redactSecrets } from "@/server/ai/providers";
import { personFieldsOf, ruleFieldMap } from "@/server/salesforce/rules-describe";
import {
  checkSalesforceTrigger,
  dueDayFrom,
  formatValue,
  pollSoql,
  priorityFor,
  readFields,
  renderTemplate,
  SF_DESCRIPTION_MAX,
  SF_ID,
  SF_PAGE_SIZE,
  SF_PAGES_PER_CHECK,
  SF_TASKS_PER_CHECK,
  SF_TITLE_MAX,
  SfRuleRefused,
  stampFieldOf,
  stampLiteral,
  valueOf,
  type SalesforceTrigger,
  type SfField,
  type SfFieldMap,
} from "@/server/salesforce/rules-soql";
import { addSystemComment, ownerActorFor, ownerMayRun, OWNER_LOST, pauseRule, runRule, tell } from "@/server/work/automation-engine";
import { describeTrigger, hourWindow, RUNS_PER_HOUR } from "@/server/work/automation-rules";
import { addWorkDays } from "@/server/work/schedule";
import { workCalendar } from "@/server/work/schedule-service";
import { indiaDay } from "@/server/work/rules";
import * as work from "@/server/work/service";
import { setFieldValue } from "@/server/work/fields-service";
import * as repo from "@/lib/db/repositories/work.repository";

// v1.130.0 (D-824..D-826): the Salesforce trigger at run time. The job runner
// (every 5 minutes) checks each published, switched-on Salesforce rule whose
// check is due (every 5–60 minutes, the rule's choice): it reads the records
// that match the rule's conditions and changed since the last record it
// handled (SystemModstamp, else LastModifiedDate, keyset-paged by time + Id,
// at most 5 queries of 200 records and 200 new tasks a check), READ-ONLY and
// as the Salesforce integration user (WITH USER_MODE: Salesforce's own
// sharing and field security for that user). For each record it has not seen,
// it makes exactly one task (claim row + unique key, so concurrent checks can
// never make two), mapped from the record, in the rule's project as the
// rule's owner (normal project visibility then applies), then runs the rule's
// own steps and paths on it, logged in the rule's run history (record Id and
// object only, never field values). A linked record that changes and still
// matches gets a comment on its task if the rule asks for one (once per
// change). Salesforce errors back off (5 minutes doubling, at most 6 hours;
// 1 hour when Salesforce needs reconnecting); the builder shows the error.
const db = () => getDbPool();
const LEASE_MS = 4 * 60 * 1000;
const MAX_RULES_PER_PASS = 20;
const PASS_BUDGET_MS = 45_000;
const BACKOFF_BASE_MS = 5 * 60 * 1000;
const BACKOFF_MAX_MS = 6 * 60 * 60 * 1000;
export const RULES_SETTING = "ai.salesforce.rules";

// The Super Admin's switch (default ON) and a live connection.
export async function salesforceRulesSwitch(): Promise<boolean> {
  return ((await getSettingValue(RULES_SETTING).catch(() => null)) ?? "ON") !== "OFF";
}
export async function salesforceRulesLive(): Promise<{ on: boolean; connected: boolean; instanceUrl: string | null }> {
  const [on, connection] = await Promise.all([salesforceRulesSwitch(), getConnection().catch(() => null)]);
  return { on, connected: connection?.status === "CONNECTED" && Boolean(connection.instanceUrl), instanceUrl: connection?.instanceUrl ?? null };
}

export function backoffMs(failures: number, message: string): number {
  if (/reconnect/i.test(message)) return 60 * 60 * 1000;
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, Math.min(10, failures)));
}

const queryPath = (soql: string) => `/services/data/${API_VERSION}/query?q=${encodeURIComponent(soql)}`;

// ---- the assignee --------------------------------------------------------------------------
interface PersonFields {
  email: string | null;
  code: string | null;
  user: boolean; // the lookup points at Salesforce Users (their Email)
}
// The extra related fields the assignee needs: a User lookup's Email; for
// another object (Executive / Employee__c) its email field, its employee-code
// field and its Name (the employee code in this org, D-757).
export async function assigneeReads(def: SalesforceTrigger, fields: SfFieldMap, fetchImpl?: typeof fetch): Promise<{ select: string[]; person: PersonFields | null }> {
  const field = def.assigneeField ? fields.get(def.assigneeField) : undefined;
  if (!field) return { select: [], person: null };
  if (field.type !== "reference" || !field.relationshipName) return { select: [field.name], person: null };
  const rel = field.relationshipName;
  if (field.referenceTo.includes("User")) return { select: [field.name, `${rel}.Email`, `${rel}.Name`], person: { email: "Email", code: null, user: true } };
  const target = field.referenceTo[0];
  if (!target) return { select: [field.name], person: null };
  const found = await personFieldsOf(target, fetchImpl).catch(() => ({ email: null, code: null }));
  return { select: [field.name, `${rel}.Name`, ...(found.email ? [`${rel}.${found.email}`] : []), ...(found.code && found.code !== "Name" ? [`${rel}.${found.code}`] : [])], person: { email: found.email, code: found.code, user: false } };
}

async function userBy(column: "email" | "login_id", value: string): Promise<number | null> {
  const [rows] = await db().query<RowDataPacket[]>(`SELECT id FROM users WHERE LOWER(${column}) = LOWER(?) AND active = TRUE AND is_system = FALSE LIMIT 2`, [value.trim().slice(0, 190)]);
  return rows.length === 1 ? Number(rows[0]!.id) : null;
}
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// A CMS user from the record: an email matches the user's email; an employee
// code (or text) matches the user's User ID. Exactly one active person, or none.
export async function resolveAssignee(def: SalesforceTrigger, record: Readonly<Record<string, unknown>>, fields: SfFieldMap, person: PersonFields | null): Promise<{ userId: number | null; tried: string[] }> {
  const field = def.assigneeField ? fields.get(def.assigneeField) : undefined;
  if (!field) return { userId: null, tried: [] };
  const candidates: { kind: "email" | "code"; value: string }[] = [];
  const push = (kind: "email" | "code", value: unknown) => {
    if (typeof value === "string" && value.trim()) candidates.push({ kind: EMAIL.test(value.trim()) ? "email" : kind, value: value.trim() });
  };
  if (field.type === "reference" && field.relationshipName) {
    const related = record[field.relationshipName];
    const rel = related && typeof related === "object" ? (related as Record<string, unknown>) : null;
    if (rel && person) {
      if (person.email) push("email", rel[person.email]);
      if (person.code && person.code !== "Name") push("code", rel[person.code]);
      if (!person.user) push("code", rel.Name);
    }
  } else push("code", record[field.name]);
  for (const candidate of candidates) {
    const id = await userBy(candidate.kind === "email" ? "email" : "login_id", candidate.value);
    if (id) return { userId: id, tried: [] };
  }
  return { userId: null, tried: candidates.map((candidate) => candidate.value) };
}

// ---- a record's value for a project field -----------------------------------------------------
function fieldValueFor(projectField: { type: string; options: { id: number; name: string; archived: boolean }[] }, raw: unknown, sfField: SfField | undefined): unknown {
  if (raw === null || raw === undefined || raw === "") return undefined;
  switch (projectField.type) {
    case "NUMBER": {
      const n = typeof raw === "number" ? raw : Number(raw);
      return Number.isFinite(n) ? n : undefined;
    }
    case "DATE": {
      const day = dueDayFrom({ dueField: sfField?.name ?? null } as SalesforceTrigger, { [sfField?.name ?? ""]: raw }, new Map(sfField ? [[sfField.name, sfField]] : []));
      return day ?? undefined;
    }
    case "SELECT": {
      const text = String(raw).trim().toLowerCase();
      return projectField.options.find((option) => !option.archived && option.name.trim().toLowerCase() === text)?.id;
    }
    default:
      return formatValue(raw, sfField).slice(0, 500) || undefined;
  }
}

// ---- one check of one rule ------------------------------------------------------------------
export interface CheckResult {
  ok: boolean;
  found: number;
  created: number;
  error: string | null;
}
type Fail = { ok: false; message: string };
class CheckStopped extends Error {}

async function recordProblem(rule: RuleRecord, error: string, firstInRow: boolean) {
  if (!firstInRow) return;
  // The run history shows the first failure of a row; the owner is told once (BR-AUTO-007).
  const runId = await autoRepo.startRun({ automationId: rule.id, version: rule.publishedVersion, key: `sfcheck:${Date.now()}`, triggerLabel: "Salesforce check", taskId: null, taskNo: null, depth: 1, status: "SKIPPED", error });
  if (!runId) return;
  const { firstFailure } = await autoRepo.recordOutcome(rule.id, "FAILED", error);
  const project = await repo.findProject(rule.projectId);
  if (firstFailure && project) await tell([automationMessages.failed({ id: project.id, name: project.name }, rule.ownerId, rule.name, error)]);
}

export interface CheckOptions {
  now?: Date;
  fetchImpl?: typeof fetch;
  ignoreLease?: boolean; // tests: two checks at once
}
export async function checkSalesforceRule(rule: RuleRecord, options: CheckOptions = {}): Promise<CheckResult> {
  const now = options.now ?? new Date();
  const def = rule.published?.trigger?.type === "SALESFORCE_RECORD" ? rule.published.trigger.salesforce : undefined;
  if (!def?.object || !rule.enabled || rule.pausedReason) return { ok: false, found: 0, created: 0, error: "Not published, switched off or paused." };
  const state = await sfRepo.findState(rule.id);
  if (!state) return { ok: false, found: 0, created: 0, error: "Publish the rule again." };
  if (!options.ignoreLease && !(await sfRepo.leaseCheck(rule.id, now, LEASE_MS))) return { ok: true, found: 0, created: 0, error: null };
  const everyMs = def.everyMinutes * 60_000;
  const fail = async (message: string, backoff: boolean): Promise<CheckResult> => {
    const clean = redactSecrets(message).slice(0, 500);
    const wait = backoff ? backoffMs(state.failures, clean) : everyMs;
    await sfRepo.finishCheck(rule.id, { ok: false, error: clean, nextAt: new Date(now.getTime() + Math.max(wait, everyMs)), backoffUntil: new Date(now.getTime() + wait) });
    await recordProblem(rule, clean, state.failures === 0);
    return { ok: false, found: 0, created: 0, error: clean };
  };

  // The owner's rights (as every rule): gone → paused, the people responsible told.
  const actor = await ownerActorFor(rule);
  if (!actor || !(await ownerMayRun(rule))) {
    await pauseRule(rule, `Paused: ${OWNER_LOST}`);
    return fail(`Paused: ${OWNER_LOST}`, false);
  }
  const systemId = await systemUserId();
  if (!systemId) return fail("The system user is missing. Ask IT.", false);

  let found = 0;
  let created = 0;
  try {
    const fields = await ruleFieldMap(def.object, options.fetchImpl);
    const stamp = stampFieldOf(fields);
    if (!stamp) throw new SfRuleRefused("This object has no last-modified time, so changes can't be watched.");
    // Checked again against Salesforce as it is today (a field may have gone or become a secret).
    const projectFields = await fieldsRepo.listFieldDefs(rule.projectId);
    const problem = checkSalesforceTrigger(def, { sectionIds: (await repo.listSections(rule.projectId)).map((section) => section.id), activePeople: new Set([rule.ownerId, ...(def.fallbackUserId ? [def.fallbackUserId] : [])]), projectFields, fields });
    if (problem) throw new SfRuleRefused(problem);
    const assignee = await assigneeReads(def, fields, options.fetchImpl);
    const select = [...new Set([...readFields(def, fields), ...assignee.select])];
    let cursor = state.cursorStamp && state.cursorId ? { stamp: state.cursorStamp, id: state.cursorId } : null;
    const calendar = await workCalendar(db());
    const label = describeTrigger(rule.published!.trigger, { sections: new Map(), people: new Map(), fields: new Map(), projects: new Map(), forms: new Map() });
    pages: for (let page = 0; page < SF_PAGES_PER_CHECK; page += 1) {
      const soql = pollSoql({ object: def.object, select, conditions: def.conditions, match: def.match, stamp, since: def.onlyNew ? state.sinceAt : null, after: cursor, limit: SF_PAGE_SIZE }, fields);
      const result = (await salesforceGet(queryPath(soql), options.fetchImpl)) as { records?: Record<string, unknown>[] };
      const records = result.records ?? [];
      for (const record of records) {
        const id = typeof record.Id === "string" && SF_ID.test(record.Id) ? record.Id : null;
        const at = typeof record[stamp] === "string" ? stampLiteral(String(record[stamp])) : null;
        if (!id || !at) continue;
        found += 1;
        if (created >= SF_TASKS_PER_CHECK) break pages;
        // The rule's hourly cap (as every rule): stop here; the next check carries on.
        const fresh = await autoRepo.findRule(rule.id);
        if (fresh && !hourWindow(fresh.hourStart, fresh.hourRuns, new Date(), RUNS_PER_HOUR).allowed) break pages;
        const made = await handleRecord(rule, def, record, id, at, fields, assignee.person, actor, systemId, calendar, label);
        if (made === "FAILED") throw new CheckStopped("A task couldn't be made; see the run history.");
        if (made === "CREATED") created += 1;
        cursor = { stamp: at, id };
        await sfRepo.saveCursor(rule.id, at, id);
      }
      if (records.length < SF_PAGE_SIZE) break;
    }
  } catch (error) {
    if (error instanceof CheckStopped) return fail(error.message, true);
    if (error instanceof SfRuleRefused) return fail(error.message, true);
    if (error instanceof SalesforceUnavailable) return fail(error.message, true);
    logError(`salesforce rule ${rule.id} check failed`, error);
    return fail("Something went wrong while reading Salesforce.", true);
  }
  await sfRepo.finishCheck(rule.id, { ok: true, found, created, nextAt: new Date(now.getTime() + everyMs) });
  return { ok: true, found, created, error: null };
}

type Made = "CREATED" | "SEEN" | "FAILED";
async function handleRecord(
  rule: RuleRecord,
  def: SalesforceTrigger,
  record: Record<string, unknown>,
  id: string,
  at: string,
  fields: SfFieldMap,
  person: PersonFields | null,
  actor: TaskActor,
  systemId: number,
  calendar: Awaited<ReturnType<typeof workCalendar>>,
  label: string,
): Promise<Made> {
  const object = def.object!;
  if (!(await sfRepo.claimRecord(rule.id, object, id, at))) {
    // Already has its task (or another check is making it): exactly one task per record.
    const link = await sfRepo.findLink(rule.id, id);
    if (link?.taskId && (await sfRepo.markSeen(link.id, at)) && def.onChange === "COMMENT") {
      const task = await findTask(link.taskId);
      if (task && !task.deletedAt) await runAsAutomation({ ruleId: rule.id, ruleName: rule.name, ownerId: rule.ownerId, systemId, depth: 1, chain: [rule.id] }, () => addSystemComment(task, `The Salesforce ${object} record ${id} was changed and still matches this rule (“${rule.name}”).`, rule, actor, systemId)).catch((error) => logError("salesforce change comment failed", error));
    }
    return "SEEN";
  }
  const context = { ruleId: rule.id, ruleName: rule.name, ownerId: rule.ownerId, systemId, depth: 1, chain: [rule.id] };
  try {
    const today = indiaDay(new Date());
    const title = renderTemplate(def.title, record, fields, SF_TITLE_MAX) || `Salesforce ${object} ${id}`;
    const body = renderTemplate(def.description, record, fields, SF_DESCRIPTION_MAX - 200);
    const description = `${body}${body ? "\n\n" : ""}From Salesforce: ${object} ${id} (rule “${rule.name}”).`;
    const dueDay = dueDayFrom(def, record, fields) ?? addWorkDays(today, def.dueDays ?? 3, calendar, true);
    const match = await resolveAssignee(def, record, fields, person);
    let assigneeId = match.userId;
    let matched = Boolean(assigneeId) || !def.assigneeField;
    if (!assigneeId) {
      const fallback = def.fallbackUserId ? await findUserById(def.fallbackUserId) : null;
      assigneeId = fallback && fallback.active && !fallback.isSystem ? fallback.id : rule.ownerId;
      if (!def.assigneeField) matched = true;
    }
    const made = await runAsAutomation(context, () =>
      work.quickAddTask({ title, description, priority: priorityFor(def, record, fields), projectId: rule.projectId, sectionId: def.sectionId ?? null, parentId: null, assigneeId, dueDay, mySectionId: null, holidayOk: true }, actor),
    );
    if (!made.ok) {
      await sfRepo.releaseClaim(rule.id, id);
      await recordRecordFailure(rule, id, object, label, (made as Fail).message);
      return "FAILED";
    }
    await sfRepo.setLinkTask(rule.id, id, made.value.id, matched);
    const outcomes: StepOutcome[] = [{ label: `Created ${made.value.taskNo} from Salesforce ${object} ${id}`, ok: true, message: null }];
    const task = await findTask(made.value.id);
    if (!task) return "CREATED";
    // Custom fields mapped from the record (a value that doesn't fit is skipped, and said so).
    if (def.fieldMap?.length) {
      const projectFields = await fieldsRepo.listFieldDefs(rule.projectId);
      const skipped: string[] = [];
      for (const item of def.fieldMap) {
        const target = projectFields.find((field) => field.id === item.fieldId);
        if (!target) continue;
        const value = fieldValueFor(target, valueOf(record, fields.get(item.sfField), item.sfField), fields.get(item.sfField));
        if (value === undefined) continue;
        const set = await runAsAutomation(context, () => setFieldValue(task.id, target.id, value, actor)).catch(() => ({ ok: false as const, message: "failed" }));
        if (!set.ok) skipped.push(target.name);
      }
      outcomes.push({ label: "Set the mapped fields", ok: true, message: skipped.length ? `Skipped (value didn't fit): ${skipped.join(", ")}` : null });
    }
    if (!matched) {
      const who = (await findUserById(assigneeId))?.name ?? "the fallback person";
      const field = fields.get(def.assigneeField!)?.label ?? def.assigneeField;
      await runAsAutomation(context, () => addSystemComment(task, `Assignee not matched: no active ARS-CMS user has the email or employee code from the Salesforce field “${field}”${match.tried.length ? ` (${match.tried.join(", ").slice(0, 200)})` : " (empty)"}, so this task was assigned to ${who}. Reassign it if needed.`, rule, actor, systemId)).catch((error) => logError("salesforce assignee comment failed", error));
      outcomes.push({ label: "Assignee not matched", ok: true, message: `Assigned to ${who}.` });
    }
    await runRule(rule, task, { key: `sf:${id}`, triggerLabel: label, prefix: outcomes });
    return "CREATED";
  } catch (error) {
    logError(`salesforce rule ${rule.id} record failed`, error);
    await sfRepo.releaseClaim(rule.id, id).catch(() => undefined);
    await recordRecordFailure(rule, id, object, label, "Something went wrong while making the task.");
    return "FAILED";
  }
}

async function recordRecordFailure(rule: RuleRecord, id: string, object: string, label: string, message: string) {
  const runId = await autoRepo.startRun({ automationId: rule.id, version: rule.publishedVersion, key: `sffail:${id}:${Date.now()}`, triggerLabel: label, taskId: null, taskNo: null, depth: 1 });
  if (!runId) return;
  const error = `No task made for Salesforce ${object} ${id}: ${message}`.slice(0, 500);
  await autoRepo.finishRun(runId, "FAILED", [{ label: `Make a task for Salesforce ${object} ${id}`, ok: false, message }], error);
  await autoRepo.recordOutcome(rule.id, "FAILED", error);
}

// ---- the job runner's pass ------------------------------------------------------------------
export async function runSalesforceRules(now = new Date(), fetchImpl?: typeof fetch): Promise<{ salesforceChecks: number; salesforceTasks: number }> {
  const live = await salesforceRulesLive();
  if (!live.on || !live.connected) return { salesforceChecks: 0, salesforceTasks: 0 };
  const started = Date.now();
  let checks = 0;
  let tasks = 0;
  for (const rule of await autoRepo.liveRulesOfType(["SALESFORCE_RECORD"])) {
    if (checks >= MAX_RULES_PER_PASS || Date.now() - started > PASS_BUDGET_MS) break;
    const state = await sfRepo.findState(rule.id);
    if (!state || (state.nextAt && state.nextAt > now) || (state.backoffUntil && state.backoffUntil > now)) continue;
    const result = await checkSalesforceRule(rule, { now, fetchImpl });
    checks += 1;
    tasks += result.created;
  }
  return { salesforceChecks: checks, salesforceTasks: tasks };
}
