import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import * as autoRepo from "@/lib/db/repositories/automations.repository";
import type { RuleRecord, RunRecord } from "@/lib/db/repositories/automations.repository";
import { findTask } from "@/lib/db/repositories/tasks.repository";
import * as repo from "@/lib/db/repositories/work.repository";
import * as fieldsRepo from "@/lib/db/repositories/fields.repository";
import { findUserById } from "@/lib/db/repositories/users.repository";
import { insertOutbox } from "@/lib/db/repositories/outbox.repository";
import { afterResponse } from "@/lib/http/after-response";
import { deliverOutbox } from "@/server/approvals/service";
import { automationMessages } from "@/server/modules/messages";
import type { Queryable } from "@/lib/db/client";
import { appBaseUrl } from "@/lib/http/app-url";
import { decryptSecret, encryptSecret } from "@/lib/security/encryption";
import type { TaskActor } from "@/server/modules/tasks";
import { featureOn } from "@/server/settings/features";
import { projectAbilities, type WorkViewer } from "@/server/work/access";
import { mayCustomise } from "@/server/work/custom-fields";
import { loadSetting } from "@/server/work/holiday-store";
import { rightsOn, workViewer } from "@/server/work/task-access";
import {
  allSteps,
  AUTOMATION_LIMITS_KEY,
  checkRule,
  definitionSchema,
  describeTrigger,
  EMPTY_DEFINITION,
  parseAutomationLimits,
  RULE_NAME_MAX,
  type AutomationLimits,
  type CheckContext,
  type FieldInfo,
  type RuleDefinition,
  type RuleProblem,
} from "@/server/work/automation-rules";
import { namesFor, OWNER_LOST, ownerMayRun, runManually, type RunResult } from "@/server/work/automation-engine";
import { newWebhookSecret, newWebhookToken } from "@/server/work/automation-webhook";
import type { SfField } from "@/server/salesforce/rules-soql";
import { salesforceRulesLive } from "@/server/work/salesforce-engine";
import { builderInfo, fieldsFor, isSalesforceDef, onPublished, salesforceOf, SF_NOT_CONNECTED, SF_OWNERS_ONLY, SF_SWITCHED_OFF, type SalesforceBuilderInfo } from "@/server/work/salesforce-rules";

// v1.68.0 (D-380, PM phase D part 2): project automations, the builder side.
// Every operation checks the "pm_automations" switch and who may do it on the
// server (deny by default). Builders: the project's owners and editors (only
// owners with "Only admins customise"; the D-371 mayCustomise). Owners and
// editors see the list and run logs; "Run on this task" is for the project's
// owners and editors. A rule always acts with its owner's rights.
type Result<T = undefined> = { ok: true; value: T; message?: string } | { ok: false; message: string; problems?: RuleProblem[] };
const fail = (message: string, problems?: RuleProblem[]): { ok: false; message: string; problems?: RuleProblem[] } => ({ ok: false, message, problems });
const NOT_FOUND = "Not found.";
const OFF = "Project automations aren't switched on yet.";
const db = () => getDbPool();
export const webhookUrl = (token: string) => `${appBaseUrl()}/api/webhooks/automations/${token}`;

export async function automationsOn(actor: { roles: readonly string[] }): Promise<boolean> {
  return featureOn("pm_automations", actor).catch(() => false);
}
export async function automationLimits(): Promise<AutomationLimits> {
  return parseAutomationLimits(await loadSetting(AUTOMATION_LIMITS_KEY).catch(() => null));
}

async function projectAccess(projectId: number, actor: TaskActor) {
  const viewer = await workViewer(actor);
  const found = await repo.projectFor(projectId, viewer);
  if (!found || found.project.isTemplate || found.project.deletedAt) return null;
  const edit = projectAbilities(found.role).edit;
  return { ...found, viewer, see: edit, build: edit && mayCustomise(found.role, found.project.permissions.customise, viewer.isAdmin) };
}
const buildRefusal = (customise: "EDITOR" | "OWNER") => (customise === "OWNER" ? "Only the project's admins (owners) build its automations." : "Only the project's owners and editors build its automations.");
type Access = NonNullable<Awaited<ReturnType<typeof projectAccess>>>;
async function ruleFor(ruleId: number, actor: TaskActor, need: "see" | "build"): Promise<{ error: string } | { rule: RuleRecord; access: Access }> {
  if (!(await automationsOn(actor))) return { error: OFF };
  const rule = await autoRepo.findRule(ruleId);
  if (!rule) return { error: NOT_FOUND };
  const access = await projectAccess(rule.projectId, actor);
  if (!access || !access.see) return { error: NOT_FOUND };
  if (need === "build" && !access.build) return { error: buildRefusal(access.project.permissions.customise) };
  // v1.130.0 (D-826): a Salesforce rule (draft or published) is the project's owners' (and admins') only.
  if (need === "build" && (isSalesforceDef(rule.draft) || isSalesforceDef(rule.published)) && access.role !== "OWNER") return { error: SF_OWNERS_ONLY };
  return { rule, access };
}
const audit = (actor: TaskActor, action: string, ruleId: number, metadata?: Record<string, unknown>) => ({ actorUserId: actor.id, action, entityType: "PROJECT_AUTOMATION", entityId: ruleId, sessionId: actor.sessionId, ipAddress: actor.ipAddress ?? null, metadata: metadata ?? null });

// ---- what the checks need --------------------------------------------------------------------
async function activePeople(): Promise<Set<number>> {
  const [rows] = await db().query<RowDataPacket[]>("SELECT id FROM users WHERE active = TRUE AND is_system = FALSE");
  return new Set(rows.map((row) => Number(row.id)));
}
async function fieldInfo(projectId: number): Promise<FieldInfo[]> {
  return (await fieldsRepo.listFieldDefs(projectId)).map((field) => ({ id: field.id, name: field.name, type: field.type, options: field.options.map((option) => ({ id: option.id, name: option.name, archived: option.archived })) }));
}
async function formIds(projectId: number): Promise<{ id: number; name: string }[]> {
  const [rows] = await db().query<RowDataPacket[]>("SELECT id, name FROM project_forms WHERE project_id = ? AND deleted_at IS NULL ORDER BY id", [projectId]);
  return rows.map((row) => ({ id: Number(row.id), name: String(row.name) }));
}
async function ownerViewer(ownerId: number): Promise<WorkViewer | null> {
  const owner = await findUserById(ownerId);
  if (!owner || !owner.active || owner.isSystem) return null;
  return workViewer({ id: owner.id, roles: owner.roles, modules: owner.modules });
}
// The projects the owner may add tasks to (owner or editor), with sections.
// Only `wanted` are checked when given (publish); else the owner's own projects (the picker).
async function targetProjects(ownerId: number, wanted?: readonly number[]): Promise<Map<number, { name: string; sections: { id: number; name: string }[] }>> {
  const out = new Map<number, { name: string; sections: { id: number; name: string }[] }>();
  const viewer = await ownerViewer(ownerId);
  if (!viewer) return out;
  const ids = wanted ?? (await repo.listVisibleProjects(viewer, { onlyMine: true })).slice(0, 60).map((project) => project.id);
  for (const id of new Set(ids)) {
    const found = await repo.projectFor(id, viewer);
    if (!found || found.project.isTemplate || found.project.archivedAt || !projectAbilities(found.role).edit) continue;
    out.set(id, { name: found.project.name, sections: (await repo.listSections(id)).map((section) => ({ id: section.id, name: section.name })) });
  }
  return out;
}
async function checkContextFor(rule: Pick<RuleRecord, "projectId" | "ownerId">, def: RuleDefinition, salesforceFields?: ReadonlyMap<string, SfField> | null): Promise<CheckContext> {
  const wanted = allSteps(def).filter((step) => step.type === "ADD_TO_PROJECT" && step.projectId).map((step) => step.projectId!);
  const [sections, fields, forms, people, targets, limits] = await Promise.all([repo.listSections(rule.projectId), fieldInfo(rule.projectId), formIds(rule.projectId), activePeople(), targetProjects(rule.ownerId, wanted), automationLimits()]);
  return {
    sectionIds: sections.map((section) => section.id),
    fields,
    formIds: forms.map((form) => form.id),
    activePeople: people,
    targetProjects: new Map([...targets].map(([id, project]) => [id, project.sections.map((section) => section.id)])),
    maxSteps: limits.stepsPerRule,
    salesforceFields: salesforceFields ?? null,
  };
}
export async function problemsFor(rule: Pick<RuleRecord, "projectId" | "ownerId">, name: string, def: RuleDefinition, salesforceFields?: ReadonlyMap<string, SfField> | null): Promise<RuleProblem[]> {
  return checkRule(name, def, await checkContextFor(rule, def, salesforceFields));
}

// ---- the list (Customize → Automations) -------------------------------------------------------
export interface RuleRow {
  id: number;
  name: string;
  trigger: string;
  published: boolean;
  version: number;
  draftChanged: boolean;
  enabled: boolean;
  paused: string | null;
  ownerName: string;
  lastRunAt: string | null;
  lastResult: string | null;
}
export async function projectRulesFor(projectId: number, actor: TaskActor): Promise<{ rows: RuleRow[]; build: boolean; limit: number } | null> {
  if (!(await automationsOn(actor))) return null;
  const access = await projectAccess(projectId, actor);
  if (!access?.see) return null;
  const [rules, names, limits] = await Promise.all([autoRepo.listProjectRules(projectId), namesFor(projectId), automationLimits()]);
  return {
    build: access.build,
    limit: limits.perProject,
    rows: rules.map((rule) => ({
      id: rule.id,
      name: rule.name,
      trigger: describeTrigger((rule.published ?? rule.draft).trigger, names),
      published: Boolean(rule.published),
      version: rule.publishedVersion,
      draftChanged: rule.draftChanged,
      enabled: rule.enabled,
      paused: rule.pausedReason,
      ownerName: rule.ownerName,
      lastRunAt: rule.lastRunAt?.toISOString() ?? null,
      lastResult: rule.lastResult,
    })),
  };
}

export async function createRule(projectId: number, actor: TaskActor): Promise<Result<{ id: number }>> {
  if (!(await automationsOn(actor))) return fail(OFF);
  const access = await projectAccess(projectId, actor);
  if (!access?.see) return fail(NOT_FOUND);
  if (!access.build) return fail(buildRefusal(access.project.permissions.customise));
  const limits = await automationLimits();
  const id = await withTransaction(async (connection) => {
    await repo.findProject(projectId, connection, true);
    if ((await autoRepo.countProjectRules(projectId, connection)) >= limits.perProject) return null;
    // BR-PROJ-081: a new rule starts as an untitled draft, owned by its creator.
    const ruleId = await autoRepo.insertRule({ projectId, name: "Untitled automation", ownerId: actor.id, draft: EMPTY_DEFINITION, createdBy: actor.id }, connection);
    await repo.appendProjectEvent(projectId, actor.id, "AUTOMATION_ADDED", "Untitled automation", connection);
    await recordAudit(audit(actor, "PROJECT_AUTOMATION_CREATED", ruleId, { projectId }), connection);
    return ruleId;
  });
  if (id === null) return fail(`A project has at most ${limits.perProject} automations (Admin → Task settings).`);
  return { ok: true, value: { id }, message: "Automation added." };
}

// ---- the builder ------------------------------------------------------------------------------
export interface BuilderData {
  rule: RuleRecord;
  projectName: string;
  build: boolean;
  isOwner: boolean;
  ownerCanRun: boolean;
  sections: { id: number; name: string }[];
  fields: FieldInfo[];
  forms: { id: number; name: string }[];
  projects: { id: number; name: string; sections: { id: number; name: string }[] }[];
  problems: RuleProblem[];
  webhookUrl: string | null;
  runs: RunRecord[];
  deliveries: Awaited<ReturnType<typeof autoRepo.listDeliveries>>;
  limits: AutomationLimits;
  // v1.130.0 (D-822): the Salesforce trigger: may it be offered, its check state, the watched object's fields.
  salesforce: SalesforceBuilderInfo;
  salesforceObject: { name: string; label: string; fields: SfField[] } | null;
}
export async function builderData(ruleId: number, actor: TaskActor): Promise<BuilderData | null> {
  const found = await ruleFor(ruleId, actor, "see");
  if ("error" in found) return null;
  const { rule, access } = found;
  // D-392: a builder who saves becomes the owner, so they choose from (and are
  // checked against) their own projects.
  const checkAs = { projectId: rule.projectId, ownerId: access.build ? actor.id : rule.ownerId };
  const sfObject = salesforceOf(rule.draft)?.object ?? null;
  const [sections, fields, forms, targets, runs, deliveries, limits, ownerCanRun, salesforce, sfFields] = await Promise.all([
    repo.listSections(rule.projectId),
    fieldInfo(rule.projectId),
    formIds(rule.projectId),
    targetProjects(checkAs.ownerId),
    autoRepo.listRuns(rule.id),
    autoRepo.listDeliveries(rule.id),
    automationLimits(),
    ownerMayRun(rule),
    builderInfo(rule.id, access.role),
    sfObject ? salesforceRulesLive().then((live) => (live.on && live.connected ? fieldsFor(sfObject) : null)) : Promise.resolve(null),
  ]);
  return {
    rule,
    projectName: access.project.name,
    build: access.build,
    isOwner: rule.ownerId === actor.id,
    ownerCanRun,
    sections: sections.map((section) => ({ id: section.id, name: section.name })),
    fields,
    forms,
    projects: [...targets].filter(([id]) => id !== rule.projectId).map(([id, project]) => ({ id, ...project })),
    problems: await problemsFor(checkAs, rule.name, rule.draft, sfFields),
    webhookUrl: rule.webhookToken ? webhookUrl(rule.webhookToken) : null,
    runs,
    deliveries,
    limits,
    salesforce,
    salesforceObject: sfObject && sfFields ? { name: sfObject, label: sfObject, fields: [...sfFields.values()] } : null,
  };
}

export function readRuleInput(raw: unknown): { ok: true; value: { name: string; draft: RuleDefinition; rowVersion: number } } | { ok: false; message: string } {
  if (!raw || typeof raw !== "object") return { ok: false, message: "Check the rule." };
  const input = raw as Record<string, unknown>;
  const name = typeof input.name === "string" ? input.name.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim() : "";
  if (name.length > RULE_NAME_MAX) return { ok: false, message: `Use ${RULE_NAME_MAX} characters or fewer for the name.` };
  const draft = definitionSchema.safeParse(input.draft);
  if (!draft.success) return { ok: false, message: "Check the rule's cards." };
  const rowVersion = typeof input.rowVersion === "number" && Number.isInteger(input.rowVersion) ? input.rowVersion : -1;
  return { ok: true, value: { name, draft: draft.data, rowVersion } };
}

// D-392 (owner; QA security L-1): a rule acts with its owner's rights, so
// whoever edits or publishes someone else's rule becomes its owner (as with
// Become owner) and the previous owner is told. The draft is then checked
// against the new owner's projects.
async function takeOver(rule: RuleRecord, actor: TaskActor, connection: Queryable, name = rule.name): Promise<number[]> {
  if (rule.ownerId === actor.id) return [];
  await repo.appendProjectEvent(rule.projectId, actor.id, "AUTOMATION_OWNER", name, connection);
  await recordAudit(audit(actor, "PROJECT_AUTOMATION_OWNER", rule.id, { from: rule.ownerId, to: actor.id, by: "EDIT" }), connection);
  const [project, previous] = await Promise.all([repo.findProject(rule.projectId), findUserById(rule.ownerId)]);
  if (!project || !previous?.active) return [];
  return insertOutbox(null, [automationMessages.newOwner({ id: project.id, name: project.name }, previous.id, name, actor.name)], connection);
}
async function sendLater(ids: number[]): Promise<void> {
  if (ids.length) await afterResponse("automation owner notice", () => deliverOutbox(ids));
}
const takenOverNote = (rule: RuleRecord, actor: TaskActor) => (rule.ownerId === actor.id ? "" : " You own this automation now; it acts with your rights.");

export async function saveRule(ruleId: number, raw: unknown, actor: TaskActor): Promise<Result<{ rowVersion: number; problems: RuleProblem[] }>> {
  const found = await ruleFor(ruleId, actor, "build");
  if ("error" in found) return fail(found.error);
  const input = readRuleInput(raw);
  if (!input.ok) return fail(input.message);
  const { name, draft, rowVersion } = input.value;
  // v1.130.0 (D-826, D-827): a Salesforce trigger only from the project's owners / admins, with the switch on.
  if (isSalesforceDef(draft)) {
    if (found.access.role !== "OWNER") return fail(SF_OWNERS_ONLY);
    if (!(await salesforceRulesLive()).on) return fail(SF_SWITCHED_OFF);
  }
  const takingOver = found.rule.ownerId !== actor.id;
  let outbox: number[] = [];
  const sfFields = isSalesforceDef(draft) ? await fieldsFor(salesforceOf(draft)?.object) : null;
  const saved = await withTransaction(async (connection) => {
    if (!(await autoRepo.saveDraft(ruleId, rowVersion, { name: name || found.rule.name, draft, ...(takingOver ? { ownerId: actor.id } : {}) }, actor.id, connection))) return null;
    await recordAudit(audit(actor, "PROJECT_AUTOMATION_SAVED", ruleId, { steps: allSteps(draft).length }), connection);
    outbox = await takeOver(found.rule, actor, connection, name || found.rule.name);
    return rowVersion + 1;
  });
  if (saved === null) return fail("Someone else changed this automation. Reload the page to see the latest, then try again.");
  await sendLater(outbox);
  return { ok: true, value: { rowVersion: saved, problems: await problemsFor({ projectId: found.rule.projectId, ownerId: actor.id }, name || found.rule.name, draft, sfFields) }, message: `Draft saved.${takenOverNote(found.rule, actor)}` };
}

// Publish: the draft is checked as a whole (with the owner's rights for other
// projects) and becomes the version that runs; only new events use it (BR-AUTO-002).
export async function publishRule(ruleId: number, actor: TaskActor): Promise<Result<{ version: number; secret: string | null }>> {
  const found = await ruleFor(ruleId, actor, "build");
  if ("error" in found) return fail(found.error);
  const { rule } = found;
  // D-392: checked as the rule will run: with the publisher's rights.
  const asPublisher = { ...rule, ownerId: actor.id };
  // v1.130.0 (D-826): a Salesforce rule is checked against Salesforce as it is now (fields, types, secrets).
  let sfFields: ReadonlyMap<string, SfField> | null = null;
  if (isSalesforceDef(rule.draft)) {
    if (found.access.role !== "OWNER") return fail(SF_OWNERS_ONLY);
    const live = await salesforceRulesLive();
    if (!live.on) return fail(SF_SWITCHED_OFF);
    if (!live.connected) return fail(SF_NOT_CONNECTED);
    sfFields = await fieldsFor(salesforceOf(rule.draft)?.object);
    if (!sfFields) return fail("Salesforce couldn't be read to check this rule. Try again in a few minutes.");
  }
  const problems = await problemsFor(asPublisher, rule.name, rule.draft, sfFields);
  if (problems.length) return fail(`Fix ${problems.length === 1 ? "this" : `these ${problems.length} things`} first: ${problems[0]!.message}`, problems);
  if (!(await ownerMayRun(asPublisher))) return fail(`You can't run this automation: ${OWNER_LOST}`);
  let secret: string | null = null;
  let outbox: number[] = [];
  const version = await withTransaction(async (connection) => {
    const locked = await autoRepo.findRule(ruleId, connection, true);
    if (!locked || locked.rowVersion !== rule.rowVersion) return null;
    if (locked.ownerId !== actor.id) {
      await autoRepo.setOwner(ruleId, actor.id, actor.id, connection);
      outbox = await takeOver(locked, actor, connection);
    }
    await autoRepo.publishRule(ruleId, rule.draft, actor.id, connection);
    if (isSalesforceDef(rule.draft)) await onPublished(ruleId, rule.draft, connection);
    // A webhook rule gets its address and secret the first time (the secret is shown once).
    if (rule.draft.trigger?.type === "WEBHOOK" && !locked.webhookToken) {
      secret = newWebhookSecret();
      await autoRepo.setWebhook(ruleId, newWebhookToken(), encryptSecret(secret), actor.id, connection);
    }
    await repo.appendProjectEvent(rule.projectId, actor.id, "AUTOMATION_PUBLISHED", `${rule.name} (version ${locked.publishedVersion + 1})`, connection);
    await recordAudit(audit(actor, "PROJECT_AUTOMATION_PUBLISHED", ruleId, { version: locked.publishedVersion + 1, trigger: rule.draft.trigger?.type }), connection);
    return locked.publishedVersion + 1;
  });
  if (version === null) return fail("Someone else changed this automation. Reload the page, then publish again.");
  await sendLater(outbox);
  const runs = isSalesforceDef(rule.draft) ? "Salesforce is checked within a few minutes (or press Check Salesforce now), then on its schedule." : "It runs on new activity from now on.";
  return { ok: true, value: { version, secret }, message: `Published (version ${version}). ${runs}${takenOverNote(rule, actor)}` };
}

export async function discardDraft(ruleId: number, actor: TaskActor): Promise<Result> {
  const found = await ruleFor(ruleId, actor, "build");
  if ("error" in found) return fail(found.error);
  if (!found.rule.published) return fail("There is no published version to go back to.");
  await withTransaction((connection) => autoRepo.discardDraft(ruleId, actor.id, connection));
  return { ok: true, value: undefined, message: "Draft changes discarded." };
}

export async function setRuleEnabled(ruleId: number, on: boolean, actor: TaskActor): Promise<Result> {
  const found = await ruleFor(ruleId, actor, "build");
  if ("error" in found) return fail(found.error);
  await withTransaction(async (connection) => {
    await autoRepo.setEnabled(ruleId, on, actor.id, connection);
    await recordAudit(audit(actor, on ? "PROJECT_AUTOMATION_ENABLED" : "PROJECT_AUTOMATION_DISABLED", ruleId), connection);
  });
  // Switching on again after a pause: allowed once the owner may run it again.
  if (on && found.rule.pausedReason && (await ownerMayRun(found.rule))) await autoRepo.setPaused(ruleId, null);
  return { ok: true, value: undefined, message: on ? "Switched on." : "Switched off: it won't run until switched on again." };
}

// WF-AUTO-06: an owner or editor takes the rule over (it then acts with their rights).
export async function becomeOwner(ruleId: number, actor: TaskActor): Promise<Result> {
  const found = await ruleFor(ruleId, actor, "build");
  if ("error" in found) return fail(found.error);
  if (found.rule.ownerId === actor.id && !found.rule.pausedReason) return fail("You already own this automation.");
  await withTransaction(async (connection) => {
    await autoRepo.setOwner(ruleId, actor.id, actor.id, connection);
    await repo.appendProjectEvent(found.rule.projectId, actor.id, "AUTOMATION_OWNER", found.rule.name, connection);
    await recordAudit(audit(actor, "PROJECT_AUTOMATION_OWNER", ruleId, { from: found.rule.ownerId, to: actor.id }), connection);
  });
  return { ok: true, value: undefined, message: "You own this automation now; it acts with your rights." };
}

export async function duplicateRule(ruleId: number, actor: TaskActor): Promise<Result<{ id: number }>> {
  const found = await ruleFor(ruleId, actor, "build");
  if ("error" in found) return fail(found.error);
  const limits = await automationLimits();
  const { rule } = found;
  const id = await withTransaction(async (connection) => {
    await repo.findProject(rule.projectId, connection, true);
    if ((await autoRepo.countProjectRules(rule.projectId, connection)) >= limits.perProject) return null;
    const copy = await autoRepo.insertRule({ projectId: rule.projectId, name: `${rule.name} (copy)`.slice(0, RULE_NAME_MAX), ownerId: actor.id, draft: rule.draft, createdBy: actor.id }, connection);
    await repo.appendProjectEvent(rule.projectId, actor.id, "AUTOMATION_ADDED", `${rule.name} (copy)`, connection);
    await recordAudit(audit(actor, "PROJECT_AUTOMATION_CREATED", copy, { copyOf: ruleId }), connection);
    return copy;
  });
  if (id === null) return fail(`A project has at most ${limits.perProject} automations (Admin → Task settings).`);
  return { ok: true, value: { id }, message: "Duplicated as a draft (switched on once published)." };
}

export async function deleteRule(ruleId: number, actor: TaskActor): Promise<Result> {
  const found = await ruleFor(ruleId, actor, "build");
  if ("error" in found) return fail(found.error);
  await withTransaction(async (connection) => {
    await autoRepo.deleteRule(ruleId, connection);
    await repo.appendProjectEvent(found.rule.projectId, actor.id, "AUTOMATION_DELETED", found.rule.name, connection);
    await recordAudit(audit(actor, "PROJECT_AUTOMATION_DELETED", ruleId, { name: found.rule.name }), connection);
  });
  return { ok: true, value: undefined, message: "Automation deleted. What it already changed stays." };
}

// A new signing secret (the old one stops working); shown once.
export async function newSecret(ruleId: number, actor: TaskActor): Promise<Result<{ secret: string; url: string }>> {
  const found = await ruleFor(ruleId, actor, "build");
  if ("error" in found) return fail(found.error);
  if (found.rule.published?.trigger?.type !== "WEBHOOK" && found.rule.draft.trigger?.type !== "WEBHOOK") return fail("Only a webhook automation has a secret.");
  const secret = newWebhookSecret();
  const token = found.rule.webhookToken ?? newWebhookToken();
  await withTransaction(async (connection) => {
    await autoRepo.setWebhook(ruleId, token, encryptSecret(secret), actor.id, connection);
    await recordAudit(audit(actor, "PROJECT_AUTOMATION_SECRET", ruleId), connection);
  });
  return { ok: true, value: { secret, url: webhookUrl(token) }, message: "New secret made. Copy it now: it isn't shown again." };
}
export function webhookSecretOf(rule: Pick<RuleRecord, "webhookSecretEnc">): string | null {
  if (!rule.webhookSecretEnc) return null;
  try {
    return decryptSecret(rule.webhookSecretEnc);
  } catch {
    return null;
  }
}

// ---- running by hand ("Run on this task") -------------------------------------------------------
export async function manualRulesFor(taskId: number, actor: TaskActor): Promise<{ id: number; name: string; projectName: string }[]> {
  if (!(await automationsOn(actor))) return [];
  const task = await findTask(taskId);
  if (!task || task.deletedAt) return [];
  const viewer = await workViewer(actor);
  if (!(await rightsOn(task, viewer)).view) return [];
  const out: { id: number; name: string; projectName: string }[] = [];
  for (const link of await repo.listTaskProjects(taskId)) {
    const found = await repo.projectFor(link.projectId, viewer);
    if (!found || !projectAbilities(found.role).edit) continue;
    for (const rule of await autoRepo.liveRulesFor([link.projectId], ["MANUAL"])) if (!rule.pausedReason) out.push({ id: rule.id, name: rule.name, projectName: link.projectName });
  }
  return out;
}
export async function runOnTask(ruleId: number, taskId: number, actor: TaskActor): Promise<Result<RunResult>> {
  const found = await ruleFor(ruleId, actor, "see");
  if ("error" in found) return fail(found.error);
  const { rule } = found;
  if (rule.published?.trigger?.type !== "MANUAL" || !rule.enabled) return fail("This automation can't be run by hand.");
  if (rule.pausedReason) return fail("This automation is paused. An owner or editor can choose Become owner to start it again.");
  const task = await findTask(taskId);
  if (!task || task.deletedAt) return fail(NOT_FOUND);
  if (!(await rightsOn(task, found.access.viewer)).view) return fail(NOT_FOUND);
  if (!(await repo.listTaskProjects(taskId)).some((link) => link.projectId === rule.projectId)) return fail("The task isn't in this automation's project.");
  const result = await runManually(rule, task);
  if (result.status === "SUCCEEDED") return { ok: true, value: result, message: `“${rule.name}” ran.` };
  if (result.status === "NONE") return fail("It didn't run (it may be paused or switched off).");
  return { ok: false, message: `“${rule.name}” ${result.status === "SKIPPED" ? "didn't run" : "stopped"}: ${result.error ?? "see its run log."}` };
}

// ---- the Salesforce trigger in the builder (v1.130.0, D-822, D-826) ---------------------------------
// Objects, fields and the match count are read for the project's owners /
// admins only, with the switch on and Salesforce connected (deny by default).
const SF_BUILDER_READS_PER_MINUTE = 60;
async function salesforceGate(ruleId: number, actor: TaskActor): Promise<{ error: string } | { rule: RuleRecord }> {
  const found = await ruleFor(ruleId, actor, "build");
  if ("error" in found) return found;
  if (found.access.role !== "OWNER") return { error: SF_OWNERS_ONLY };
  const live = await salesforceRulesLive();
  if (!live.on) return { error: SF_SWITCHED_OFF };
  if (!live.connected) return { error: SF_NOT_CONNECTED };
  // v1.130.0 (D-826): the builder's live Salesforce reads (objects, describe, count, check now), at most 60 a minute per person.
  const { hitRateLimit } = await import("@/lib/db/repositories/jobs.repository");
  if ((await hitRateLimit(`sf-rules:${actor.id}`, 60).catch(() => 0)) > SF_BUILDER_READS_PER_MINUTE) return { error: "Too many Salesforce reads just now. Wait a minute and try again." };
  return { rule: found.rule };
}
export async function salesforceObjects(ruleId: number, search: string, actor: TaskActor): Promise<Result<{ name: string; label: string }[]>> {
  const gate = await salesforceGate(ruleId, actor);
  if ("error" in gate) return fail(gate.error);
  const { objectsFor } = await import("@/server/work/salesforce-rules");
  const result = await objectsFor(search);
  return result.ok ? { ok: true, value: result.value } : fail(result.message);
}
export async function salesforceDescribe(ruleId: number, object: string, actor: TaskActor): Promise<Result<{ label: string; fields: SfField[]; watchable: boolean }>> {
  const gate = await salesforceGate(ruleId, actor);
  if ("error" in gate) return fail(gate.error);
  const { describeFor } = await import("@/server/work/salesforce-rules");
  const result = await describeFor(object);
  return result.ok ? { ok: true, value: result.value } : fail(result.message);
}
export async function salesforceCount(ruleId: number, raw: unknown, actor: TaskActor): Promise<Result<number>> {
  const gate = await salesforceGate(ruleId, actor);
  if ("error" in gate) return fail(gate.error);
  const { salesforceTriggerSchema } = await import("@/server/salesforce/rules-soql");
  const parsed = salesforceTriggerSchema.safeParse(raw);
  if (!parsed.success) return fail("Check the Salesforce conditions.");
  const { countFor } = await import("@/server/work/salesforce-rules");
  const { findState } = await import("@/lib/db/repositories/salesforce-rules.repository");
  const since = (await findState(ruleId))?.sinceAt ?? new Date().toISOString();
  const result = await countFor(parsed.data, since);
  return result.ok ? { ok: true, value: result.value, message: `${result.value.toLocaleString("en-IN")} record${result.value === 1 ? "" : "s"} match now${parsed.data.onlyNew ? " (changed since the rule was first published)" : ""}.` } : fail(result.message);
}
export async function salesforceCheckNow(ruleId: number, actor: TaskActor): Promise<Result> {
  const gate = await salesforceGate(ruleId, actor);
  if ("error" in gate) return fail(gate.error);
  if (!isSalesforceDef(gate.rule.published) || !gate.rule.enabled) return fail("Publish the rule (and switch it on) first.");
  // v1.130.0 (D-824): checked straight away (as the rule's owner, through the same lease as the job runner), at most once a minute.
  const sfRepo = await import("@/lib/db/repositories/salesforce-rules.repository");
  const state = await sfRepo.findState(ruleId);
  if (state?.checkedAt && Date.now() - state.checkedAt.getTime() < 60_000) return fail("It was checked less than a minute ago. Try again shortly.");
  if (state?.backoffUntil && state.backoffUntil.getTime() > Date.now()) return fail("Salesforce had a problem; the rule waits before trying again. See the last error below.");
  const { checkNow } = await import("@/server/work/salesforce-rules");
  await checkNow(ruleId);
  const { checkSalesforceRule } = await import("@/server/work/salesforce-engine");
  const result = await checkSalesforceRule(gate.rule);
  await recordAudit(audit(actor, "PROJECT_AUTOMATION_SF_CHECK_NOW", ruleId));
  if (!result.ok) return fail(result.error ?? "The check didn't finish.");
  return { ok: true, value: undefined, message: `Checked: ${result.found} record${result.found === 1 ? "" : "s"} read, ${result.created} new task${result.created === 1 ? "" : "s"}.` };
}
