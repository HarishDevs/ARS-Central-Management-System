import { lastDecision, overrideAddApprover, overrideAddStep, overrideChangeRule, overrideForceStatus, overrideHold, overrideMoveStep, overrideRemoveApprover, overrideRemoveStep, overrideRenameStep, overrideReopen, overrideResume, overrideRollback, overrideSkipStep, overrideUndoDecision, restoreTarget } from "@/server/engine";
import { activeWatcherIds, addWatchers, changeRequester, checkDueDay, dropWritten, findLiveAttachment, findVisibleComment, hashFiles, hideComment, removeFile, removeWatcher, renameStepTasks, SaRefusal, setStepDue, stepDue, storeFiles } from "@/server/approvals/sa-modify";
import type { PreparedFile } from "@/server/attachments/service";
import { formatDate } from "@/lib/format/date";
import "server-only";
import { departmentOfUser, mayRaise } from "@/server/approvals/raisers";
import { afterResponse } from "@/lib/http/after-response";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { withTransaction } from "@/lib/db/transaction";
import { getDbPool, type Queryable } from "@/lib/db/client";
import {
  appendEvents,
  countOpenRequests,
  deleteUnusedWorkflow,
  extendDueTimes,
  findPublishedVersion,
  findRequest,
  findWorkflow,
  findWorkflowVersion,
  insertRouteCopy,
  insertRequest,
  insertWorkflow,
  updateWorkflowResubmitPolicy,
  insertWorkflowVersion,
  updateDraftVersion,
  findBySubmissionKey,
  findRecentDuplicate,
  listVersions,
  lockRequest,
  nextRequestNumber,
  publishWorkflowVersion,
  restartTaskClock,
  saveRequestState,
  syncTasks,
  userNames,
  type RequestRecord,
  type WorkflowRecord,
  type ResubmitPolicy,
  isResubmitPolicy,
  type WorkflowVersionRecord,
} from "@/lib/db/repositories/approvals.repository";
import { loadDirectorySnapshot, toDirectory, type DirectorySnapshot } from "@/lib/db/repositories/directory.repository";
import { loadWorkingCalendar } from "@/lib/db/repositories/calendar.repository";
import { checkFormDefinition, parseFormSubmission, type FormField } from "@/server/forms/fields";
import { allSteps, checkDoaAmount, checkDoaForm, compileBuilder, type BuilderSpec } from "@/server/workflows/builder";
import { describeRule } from "@/server/approvals/step-map";
import { compareRoutes } from "@/server/approvals/route-compare";
import { approverFieldKeys, ineligibleChoices, namedApprovers } from "@/server/approvals/approver-rules";
import { approverStatuses } from "@/lib/db/repositories/approvers.repository";
import { loadFieldLookups } from "@/lib/db/repositories/lookups.repository";
import { listUserIdsWithRole } from "@/lib/db/repositories/users.repository";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { deliverOutboxRows } from "@/server/notifications/outbox-sender";
import { messagesForEvents } from "@/server/approvals/messages";
import { answerInformation, askForInformation, changeByApprover, decide, putOnHold, reassignTask, recall, reopen, resolveBlocked, resubmit, resume, simulate, startInstance, validateWorkflow, withdraw, EngineError } from "@/server/engine";
import type { BlockAction, Decision, EngineEvent, EngineResult, FormData as EngineFormData, RestartPolicy, ValidationResult, WorkflowDefinition, WorkflowNode } from "@/server/engine";
import { insertRevision } from "@/lib/db/repositories/revisions.repository";
import { insertSubmissionCheck, updateCommittedAmount } from "@/lib/db/repositories/checks.repository";
import { assessReadiness, type Readiness } from "@/server/approvals/readiness";
import type { InstanceStatus } from "@/server/engine/types";
import { dropOutboxForDeletedRequests, insertOutbox, listStaleOutbox } from "@/lib/db/repositories/outbox.repository";
import type { NotifyInput } from "@/server/notifications/notify";
import { logError } from "@/lib/logging/logger";
import { loadCustomConfig } from "@/server/approvals/custom-config";
import { applyStepPolicy, unavailableFeatures } from "@/server/workflows/step-policy";
import { mayFinishWithoutApprover } from "@/server/workflows/type-settings";
import type { RoleCode } from "@/types/auth";
import { appBaseUrl } from "@/lib/http/app-url";
import { mirrorWorkTasks, type RollbackContext } from "@/server/approvals/work-mirror";
import { defaultRespondBy, respondByOf, syncChangesTask, type ChangesTaskCreated } from "@/server/approvals/changes-task";
import { parseIndiaLocal, respondByProblem, respondByText, toIndiaLocal } from "@/server/approvals/respond-by";
import { withdrawOpenConsultations } from "@/lib/db/repositories/consult.repository";
import { addedApprovers, applyLevelEdits, changedKeys, type LevelEdit } from "@/server/approvals/approver-edit";
import { fitLongText } from "@/lib/richtext/field";

// The multi-level approval service (north star, S2-06, F-11 to F-13). The
// engine decides; this layer loads, locks, saves and tells people.
export type Result<T> = { ok: true; value: T } | { ok: false; code: string; message: string; validation?: ValidationResult; fieldErrors?: Record<string, string>; readiness?: Readiness };

export interface Actor {
  id: number;
  roles: readonly RoleCode[];
}

// A submitted form didn't pass its checks (field → message).
class FormError extends Error {
  constructor(
    readonly fieldErrors: Record<string, string>,
    readonly userMessage = "Check the highlighted fields.",
    readonly readiness?: Readiness,
  ) {
    super("INVALID_FORM");
  }
}

const activeIds = (snapshot: DirectorySnapshot) => new Set(snapshot.users.filter((user) => user.active && !user.isBreakGlass).map((user) => user.id));
const approverIds = (snapshot: DirectorySnapshot) => new Set(snapshot.users.filter((user) => user.active && !user.isBreakGlass && user.approver).map((user) => user.id));

// D-085: a person field that decides an approver takes approver-eligible
// people only. On a resubmit, the person already chosen stays valid.
function approverFieldErrors(definition: WorkflowDefinition, data: EngineFormData, snapshot: DirectorySnapshot, previous?: EngineFormData): Record<string, string> {
  const eligible = approverIds(snapshot);
  const errors: Record<string, string> = {};
  for (const key of approverFieldKeys(definition)) {
    const value = data[key];
    if (typeof value !== "number" || eligible.has(value) || (previous && previous[key] === value)) continue;
    errors[key] = "This person isn't an approver. Choose someone whose designation is ticked as Approver.";
  }
  return errors;
}

// Errors the service raises itself (not from the engine).
class ServiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const isAdmin = (actor: Actor) => actor.roles.includes("IT_ADMIN") || actor.roles.includes("SUPER_ADMIN");
const now = () => new Date().toISOString();

// ---- workflows (F-50) ------------------------------------------------------------
async function validationContext(db: Pick<PoolConnection, "query"> = getDbPool()) {
  const [users] = await db.query<(RowDataPacket & { id: number })[]>("SELECT id FROM users WHERE active = TRUE AND is_break_glass = FALSE");
  const [roles] = await db.query<(RowDataPacket & { code: string })[]>("SELECT code FROM roles WHERE active = TRUE");
  const [departments] = await db.query<(RowDataPacket & { id: number })[]>("SELECT id FROM departments WHERE active = TRUE");
  const [groups] = await db.query<(RowDataPacket & { id: number })[]>("SELECT id FROM approver_groups WHERE active = TRUE");
  const [designations] = await db.query<(RowDataPacket & { id: number })[]>("SELECT id FROM designations WHERE active = TRUE");
  return {
    knownUserIds: users.map((row) => row.id),
    knownRoleCodes: roles.map((row) => row.code),
    knownDepartmentIds: departments.map((row) => row.id),
    knownGroupIds: groups.map((row) => row.id),
    knownDesignationIds: designations.map((row) => row.id),
  };
}

async function nonApproverDesignations(definition: WorkflowDefinition): Promise<string[]> {
  const uses = definition.nodes.flatMap((node) =>
    node.kind === "APPROVAL" && node.mode !== "WORK"
      ? node.approvers.filter((source) => source.type === "DESIGNATION").map((source) => ({ label: node.label, id: (source as { designationId: number }).designationId }))
      : [],
  );
  if (uses.length === 0) return [];
  const [rows] = await getDbPool().query<(RowDataPacket & { id: number; name: string })[]>("SELECT id, name FROM designations WHERE id IN (?) AND is_approver = FALSE", [
    [...new Set(uses.map((use) => use.id))],
  ]);
  const names = new Map(rows.map((row) => [row.id, row.name]));
  return uses.filter((use) => names.has(use.id)).map((use) => `"${use.label}": ${names.get(use.id)} isn't ticked as an approver designation.`);
}

export async function checkWorkflow(definition: WorkflowDefinition, formFieldKeys?: readonly string[]): Promise<ValidationResult> {
  return validateWorkflow(definition, { ...(await validationContext()), ...(formFieldKeys ? { formFieldKeys } : {}) });
}

function canManageWorkflow(actor: Actor, workflow: Pick<WorkflowRecord, "kind" | "ownerUserId">): boolean {
  return workflow.kind === "PREDEFINED" ? isAdmin(actor) : workflow.ownerUserId === actor.id || isAdmin(actor);
}

// What a version holds: the graph (given directly, or compiled from the
// builder, D-056) and the form (D-055).
export interface WorkflowContent {
  definition?: WorkflowDefinition;
  builder?: BuilderSpec;
  form?: FormField[];
}

type ResolvedContent = { definition: WorkflowDefinition; builder: BuilderSpec | null; form: FormField[]; validation: ValidationResult };

// previousNamed: people already named in the version being replaced; they stay valid (D-085).
async function resolveContent(content: WorkflowContent, previousNamed: readonly number[] = []): Promise<Result<ResolvedContent>> {
  const form = content.form ?? [];
  const formProblems = checkFormDefinition(form);
  if (formProblems.length) return { ok: false, code: "INVALID_FORM", message: formProblems.join(" ") };
  let definition = content.definition;
  if (content.builder) {
    const doaProblems = checkDoaForm(content.builder, form);
    if (doaProblems.length) return { ok: false, code: "INVALID_BUILDER", message: doaProblems.join(" ") };
    const compiled = compileBuilder(content.builder);
    if (!compiled.ok) return { ok: false, code: "INVALID_BUILDER", message: compiled.errors.join(" ") };
    definition = compiled.definition;
  }
  if (!definition) return { ok: false, code: "INVALID_WORKFLOW", message: "The workflow has no steps." };
  // People who don't exist are left to the validator (the draft saves, publishing is refused).
  const named = namedApprovers(definition);
  const statuses = await approverStatuses(named);
  const notApprovers = ineligibleChoices(named.filter((id) => statuses.has(id)), previousNamed, statuses);
  if (notApprovers.length) return { ok: false, code: "NOT_APPROVER", message: notApprovers.join(" ") };
  // D-085/D-097: an approval step by designation needs an approver designation.
  const wrongDesignations = await nonApproverDesignations(definition);
  if (wrongDesignations.length) return { ok: false, code: "NOT_APPROVER", message: wrongDesignations.join(" ") };
  const validation = await checkWorkflow(definition, form.map((field) => field.key));
  return { ok: true, value: { definition, builder: content.builder ?? null, form, validation } };
}

export async function createWorkflow(
  input: { code: string; name: string; description?: string; kind: WorkflowRecord["kind"]; requestPrefix: string; resubmitPolicy?: ResubmitPolicy } & WorkflowContent,
  actor: Actor,
): Promise<Result<{ workflowId: number; versionId: number; validation: ValidationResult }>> {
  if (input.kind === "PREDEFINED" && !isAdmin(actor)) return { ok: false, code: "FORBIDDEN", message: "Only the IT team creates predefined approvals." };
  if (!/^[A-Z]{2,6}$/.test(input.requestPrefix)) return { ok: false, code: "INVALID_PREFIX", message: "Use 2 to 6 capital letters for the request prefix, e.g. PUR." };
  if (!/^[A-Z0-9_]{2,50}$/.test(input.code)) return { ok: false, code: "INVALID_CODE", message: "Use 2 to 50 capital letters, numbers or _ for the code, e.g. PURCHASE." };
  const resolved = await resolveContent(input);
  if (!resolved.ok) return resolved;
  const { definition, builder, form, validation } = resolved.value;
  try {
    const ids = await withTransaction(async (connection) => {
      const workflowId = await insertWorkflow(
        {
          code: input.code,
          name: input.name,
          description: input.description ?? null,
          kind: input.kind,
          requestPrefix: input.requestPrefix,
          ownerUserId: input.kind === "CUSTOM" ? actor.id : null,
          createdBy: actor.id,
          resubmitPolicy: input.resubmitPolicy,
        },
        connection,
      );
      const version = await insertWorkflowVersion(workflowId, { definition, form, builder }, actor.id, connection);
      await recordAudit({ actorUserId: actor.id, action: "WORKFLOW_CREATED", entityType: "WORKFLOW", entityId: workflowId, metadata: { code: input.code, kind: input.kind, versionNo: version.versionNo } }, connection);
      return { workflowId, versionId: version.id };
    });
    return { ok: true, value: { ...ids, validation } };
  } catch (error) {
    if ((error as { code?: string })?.code === "ER_DUP_ENTRY") return { ok: false, code: "DUPLICATE_CODE", message: "Another workflow already uses this code." };
    throw error;
  }
}

export async function addDraftVersion(workflowId: number, content: WorkflowContent, actor: Actor): Promise<Result<{ versionId: number; versionNo: number; validation: ValidationResult }>> {
  const workflow = await findWorkflow(workflowId);
  if (!workflow || !canManageWorkflow(actor, workflow)) return { ok: false, code: "NOT_FOUND", message: "Workflow not found." };
  const latest = (await listVersions(workflowId))[0];
  const resolved = await resolveContent(content, latest ? namedApprovers(latest.definition) : []);
  if (!resolved.ok) return resolved;
  const { definition, builder, form, validation } = resolved.value;
  const version = await withTransaction(async (connection) => {
    const created = await insertWorkflowVersion(workflowId, { definition, form, builder }, actor.id, connection);
    await recordAudit({ actorUserId: actor.id, action: "WORKFLOW_VERSION_CREATED", entityType: "WORKFLOW", entityId: workflowId, metadata: { versionNo: created.versionNo } }, connection);
    return created;
  });
  return { ok: true, value: { versionId: version.id, versionNo: version.versionNo, validation } };
}

// D-241 (Q-026): the editor's working draft. Saving (by hand or by the
// editor's autosave) writes into the open draft, guarded by its revision so
// two editors can't overwrite each other; with no open draft it makes one.
// It never publishes: that stays publishVersion, asked for separately.
export type DraftSave = { versionId: number; versionNo: number; revision: number; created: boolean; validation: ValidationResult };
export async function saveWorkingDraft(
  workflowId: number,
  content: WorkflowContent,
  actor: Actor,
  seen: { versionId: number | null; revision: number },
  options: { autosave: boolean } = { autosave: false },
): Promise<Result<DraftSave>> {
  const workflow = await findWorkflow(workflowId);
  if (!workflow || !canManageWorkflow(actor, workflow)) return { ok: false, code: "NOT_FOUND", message: "Workflow not found." };
  const latest = (await listVersions(workflowId))[0];
  const stale = { ok: false as const, code: "CONFLICT", message: "Someone else saved or published this workflow since you opened it. Reload to see their version; your changes are kept in this browser." };
  const open = latest?.status === "DRAFT" ? latest : null;
  // The editor saw a draft that is no longer the open one, or no draft when there is one now.
  if ((open?.id ?? null) !== seen.versionId && !(open === null && seen.versionId === null)) return stale;
  const resolved = await resolveContent(content, latest ? namedApprovers(latest.definition) : []);
  if (!resolved.ok) return resolved;
  const { definition, builder, form, validation } = resolved.value;
  const saved = await withTransaction(async (connection) => {
    if (open) {
      const revision = await updateDraftVersion(open.id, { definition, form, builder }, seen.revision, connection);
      if (revision === null) return null;
      await recordAudit({ actorUserId: actor.id, action: "WORKFLOW_DRAFT_SAVED", entityType: "WORKFLOW", entityId: workflowId, metadata: { versionNo: open.versionNo, revision, autosave: options.autosave } }, connection);
      return { versionId: open.id, versionNo: open.versionNo, revision, created: false };
    }
    const created = await insertWorkflowVersion(workflowId, { definition, form, builder }, actor.id, connection);
    await recordAudit({ actorUserId: actor.id, action: "WORKFLOW_VERSION_CREATED", entityType: "WORKFLOW", entityId: workflowId, metadata: { versionNo: created.versionNo, autosave: options.autosave } }, connection);
    return { versionId: created.id, versionNo: created.versionNo, revision: 0, created: true };
  });
  if (!saved) return stale;
  return { ok: true, value: { ...saved, validation } };
}

export async function validateVersion(versionId: number): Promise<ValidationResult | null> {
  const version = await findWorkflowVersion(versionId);
  return version ? checkWorkflow(version.definition, version.form.map((field) => field.key)) : null;
}

// A version with validation errors can never be published (P3-04).
// v1.132.0 (D-861): an approval type's "Approval resumption behaviour".
// IT (IT Admin / Super Admin) only, checked here; the caller may already have
// checked a module permission (IT Assets' manage_settings). Only requests
// submitted afterwards take it (each request keeps its own, D-862). Audited
// with the value before and after.
export async function setWorkflowResubmitPolicy(workflowId: number, policy: unknown, actor: Actor): Promise<Result<{ before: ResubmitPolicy; after: ResubmitPolicy; changed: boolean }>> {
  if (!isAdmin(actor)) return { ok: false, code: "FORBIDDEN", message: "Not found." };
  if (!isResubmitPolicy(policy)) return { ok: false, code: "VALIDATION", message: "Choose the Approval resumption behaviour.", fieldErrors: { resubmitPolicy: "Choose the Approval resumption behaviour." } };
  const workflow = await findWorkflow(workflowId);
  if (!workflow || workflow.kind !== "PREDEFINED") return { ok: false, code: "NOT_FOUND", message: "Approval type not found." };
  const before = await withTransaction(async (connection) => {
    const previous = await updateWorkflowResubmitPolicy(workflowId, policy, connection);
    if (previous !== null && previous !== policy) {
      await recordAudit({ actorUserId: actor.id, action: "WORKFLOW_RESUBMIT_POLICY_CHANGED", entityType: "WORKFLOW", entityId: workflowId, metadata: { code: workflow.code, before: previous, after: policy } }, connection);
    }
    return previous;
  });
  if (before === null) return { ok: false, code: "NOT_FOUND", message: "Approval type not found." };
  return { ok: true, value: { before, after: policy, changed: before !== policy } };
}

export async function publishVersion(versionId: number, actor: Actor): Promise<Result<{ versionNo: number }>> {
  const version = await findWorkflowVersion(versionId);
  const workflow = version ? await findWorkflow(version.workflowId) : null;
  if (!version || !workflow || !canManageWorkflow(actor, workflow)) return { ok: false, code: "NOT_FOUND", message: "Workflow not found." };
  if (version.status !== "DRAFT") return { ok: false, code: "NOT_DRAFT", message: "Only a draft can be published." };
  const validation = await checkWorkflow(version.definition, version.form.map((field) => field.key));
  if (!validation.valid) return { ok: false, code: "INVALID_WORKFLOW", message: "Fix the errors before publishing.", validation };
  const published = await withTransaction(async (connection) => {
    if (!(await publishWorkflowVersion(version.id, workflow.id, actor.id, connection))) return false;
    await recordAudit({ actorUserId: actor.id, action: "WORKFLOW_PUBLISHED", entityType: "WORKFLOW", entityId: workflow.id, metadata: { versionNo: version.versionNo } }, connection);
    return true;
  });
  if (!published) return { ok: false, code: "NOT_DRAFT", message: "Someone else just published or replaced this version. Reload the page." };
  return { ok: true, value: { versionNo: version.versionNo } };
}

// Test mode (P3-05, F-50): the stages and the names that would approve,
// for sample form values and a sample requester. Nothing is saved.
export interface SimulationView {
  outcome: "APPROVED" | "BLOCKED";
  stages: { label: string; rule: string; people: string[] }[][];
  skipped: string[];
  // #11: why each step was skipped and which way each choice went.
  skippedReasons: string[];
  branches: string[];
  blocked: string[];
  formErrors: Record<string, string>;
  // #11: the same sample through the live version, and who a publish affects.
  comparison: { liveVersionNo: number; same: boolean; notes: string[] } | null;
  impact: { versionNo: number; isLive: boolean; openRequests: number } | null;
}

type RouteView = Omit<SimulationView, "formErrors" | "comparison" | "impact">;

async function simulateDefinition(definition: WorkflowDefinition, requesterId: number, formData: EngineFormData, directory: ReturnType<typeof toDirectory>, mayFinish = false): Promise<RouteView> {
  // DR-02: test mode shows the HOD step a request with every level skipped gets.
  const result = simulate(definition, { requesterId, formData, now: now(), mayFinishWithoutApprover: mayFinish }, directory);
  const names = await userNames([...new Set(result.stages.flat().flatMap((step) => step.approverIds))]);
  const nodes = new Map(definition.nodes.map((node) => [node.id, node.label]));
  const edges = new Map(definition.edges.map((edge) => [edge.id, edge]));
  return {
    outcome: result.outcome,
    stages: result.stages.map((stage) =>
      stage.map((step) => ({
        label: step.label,
        rule: describeRule(step.completion, step.approverIds.length),
        people: step.approverIds.map((id) => names.get(id) ?? `User #${id}`),
      })),
    ),
    skipped: result.skipped.map((step) => step.label),
    skippedReasons: result.skipped.map((step) => `${step.label}: ${step.reason}`),
    branches: result.branches.map((branch) => {
      const target = edges.get(branch.edgeId)?.to;
      return `${nodes.get(branch.nodeId) ?? branch.nodeId}: went to ${(target && nodes.get(target)) ?? "the next step"}${branch.isDefault ? " (no rule matched, so the default path)" : ""}`;
    }),
    blocked: result.blocked.map((step) => `${step.label}: ${step.reason}`),
  };
}

export async function simulateVersion(versionId: number, input: { requesterId: number; fields: Record<string, string | undefined> }): Promise<SimulationView | null> {
  const version = await findWorkflowVersion(versionId);
  if (!version) return null;
  const snapshot = await loadDirectorySnapshot();
  const active = new Set(snapshot.users.filter((user) => user.active && !user.isBreakGlass).map((user) => user.id));
  const lookups = await loadFieldLookups();
  const parsed = parseFormSubmission(version.form, input.fields, active, lookups);
  // Test mode still runs with the values that are fine, so the IT team sees the effect of each field.
  const directory = toDirectory(snapshot);
  const workflow = await findWorkflow(version.workflowId);
  const mayFinish = workflow ? mayFinishWithoutApprover(workflow) : false;
  const route = await simulateDefinition(version.definition, input.requesterId, parsed.data, directory, mayFinish);
  const live = await findPublishedVersion(version.workflowId);
  let comparison: SimulationView["comparison"] = null;
  if (live && live.id !== version.id) {
    const liveRoute = await simulateDefinition(live.definition, input.requesterId, parseFormSubmission(live.form, input.fields, active, lookups).data, directory, mayFinish);
    comparison = { liveVersionNo: live.versionNo, ...compareRoutes(route, liveRoute) };
  }
  const impact = { versionNo: version.versionNo, isLive: live?.id === version.id, openRequests: await countOpenRequests(version.workflowId) };
  return { ...route, formErrors: parsed.ok ? {} : parsed.errors, comparison, impact };
}

// ---- requests (F-11, F-12, F-13) --------------------------------------------------------
interface Changed {
  request: RequestRecord;
  events: EngineEvent[];
  requesterName: string;
  outboxIds: number[];
}

function engineFailure(error: unknown): Result<never> {
  if (error instanceof EngineError || error instanceof ServiceError || error instanceof SaRefusal) return { ok: false, code: error.code, message: error.message };
  throw error;
}

async function requesterName(id: number, db: Pick<PoolConnection, "query">): Promise<string> {
  const [rows] = await db.query<(RowDataPacket & { name: string })[]>("SELECT name FROM users WHERE id = ?", [id]);
  return rows[0]?.name ?? "Someone";
}

// Notifications (D-QA-06): worked out inside the action's transaction and
// written to the outbox with it, sent right after the commit. If the process
// dies first, the job runner sends what's left. A failed send never undoes
// the action.
async function prepareMessages(
  change: { request: RequestRecord; events: EngineEvent[]; requesterName: string; nodes?: readonly WorkflowNode[]; changesTask?: ChangesTaskCreated | null },
  db: Pick<PoolConnection, "query">,
): Promise<NotifyInput[]> {
  const blocked = change.events.some((event) => event.type === "NODE_BLOCKED");
  const adminIds = blocked ? await listUserIdsWithRole("IT_ADMIN", db) : [];
  const nodes: readonly WorkflowNode[] = change.nodes ?? (await findWorkflowVersion(change.request.workflowVersionId, db))?.definition.nodes ?? [];
  const labelOf = (nodeId: string) => nodes.find((node) => node.id === nodeId)?.label ?? nodeId;
  const isWorkStep = (nodeId: string) => nodes.some((node) => node.id === nodeId && node.kind === "APPROVAL" && node.mode === "WORK");
  const [followers] = await db.query<(RowDataPacket & { user_id: number })[]>(
    "SELECT c.user_id FROM request_collaborators c JOIN users u ON u.id = c.user_id WHERE c.request_id = ? AND c.removed_at IS NULL AND u.active = TRUE",
    [change.request.id],
  );
  return messagesForEvents(
    change.events,
    { id: change.request.id, requestNo: change.request.requestNo, title: change.request.title, requesterId: change.request.requesterId, requesterName: change.requesterName },
    { baseUrl: appBaseUrl(), adminIds, labelOf, isWorkStep, collaboratorIds: followers.map((row) => row.user_id), changesTask: change.changesTask ?? null },
  );
}

export async function queueMessages(change: { request: RequestRecord; events: EngineEvent[]; requesterName: string; nodes?: readonly WorkflowNode[]; changesTask?: ChangesTaskCreated | null }, db: Pick<PoolConnection, "query">): Promise<number[]> {
  return insertOutbox(change.request.id, await prepareMessages(change, db), db);
}

// Send outbox rows; each is claimed first so it is sent by one sender only.
// D-243: the sending rules live in server/notifications/outbox-sender.ts.
export async function deliverOutbox(ids: readonly number[]): Promise<number> {
  return deliverOutboxRows(ids);
}

// Job runner: whatever the in-process sender didn't finish.
export async function runOutbox(): Promise<{ outboxSent: number; outboxDropped: number }> {
  const outboxDropped = await dropOutboxForDeletedRequests();
  return { outboxSent: await deliverOutbox(await listStaleOutbox(200)), outboxDropped };
}

// v1.50.2: sent just after the answer, so a slow provider can't make a saved
// decision look failed (the job runner retries anything unsent).
async function announce(changed: Changed): Promise<void> {
  await afterResponse("approval messages", () => deliverOutbox(changed.outboxIds));
}

// FN5 amendment of an approved request (see server/approvals/amendments.ts).
export interface AmendmentInput {
  originalId: number;
  reason: string;
  basePaise: number | null;
  effective: EngineFormData; // the values being amended (typed)
  // DR-05 (owner, 2 Nov 2026): why an expired approval is being amended (required then).
  expiredReason?: string;
}
export interface AmendmentChange {
  key: string;
  from: unknown;
  to: unknown;
}

const OPEN_STATUSES = ["IN_PROGRESS", "ON_HOLD", "CHANGES_REQUIRED"];

async function checkAmendment(amendment: AmendmentInput, data: EngineFormData, form: readonly FormField[], connection: Pick<PoolConnection, "query">): Promise<AmendmentChange[]> {
  const [original] = await connection.query<(RowDataPacket & { status: string; deleted_at: Date | null; archived_at: Date | null })[]>("SELECT status, deleted_at, archived_at FROM approval_requests WHERE id = ? FOR UPDATE", [amendment.originalId]);
  // v1.94.0 (D-456): an archived request is read-only, so it isn't amended either.
  if (!original[0] || original[0].deleted_at || original[0].archived_at || original[0].status !== "APPROVED") throw new FormError({ amendment: "Only an approved request can be amended." }, "Only an approved request can be amended.");
  const [open] = await connection.query<(RowDataPacket & { request_no: string })[]>(
    `SELECT r.request_no FROM request_amendments a JOIN approval_requests r ON r.id = a.amendment_id
     WHERE a.original_id = ? AND r.deleted_at IS NULL AND r.status IN (?) LIMIT 1 FOR UPDATE`,
    [amendment.originalId, OPEN_STATUSES],
  );
  if (open[0]) throw new FormError({ amendment: `Amendment ${open[0].request_no} is still in progress. Wait for its decision, or withdraw it.` }, "An amendment is already in progress.");
  const changes: AmendmentChange[] = [];
  for (const field of form) {
    if (field.type === "SECTION") continue;
    const keys = field.type === "LINE_ITEMS" ? [field.key, `${field.key}__lines`] : [field.key];
    if (keys.some((key) => JSON.stringify(data[key] ?? null) !== JSON.stringify(amendment.effective[key] ?? null))) changes.push({ key: field.key, from: amendment.effective[field.key] ?? null, to: data[field.key] ?? null });
  }
  if (!changes.length) throw new FormError({ amendment: "Nothing has changed. Change at least one value." }, "Nothing has changed.");
  return changes;
}

class AlreadySubmitted extends Error {
  constructor(
    readonly requestId: number,
    readonly requestNo: string,
    readonly status: InstanceStatus,
  ) {
    super("already submitted");
  }
}

export async function submitRequest(
  // FN1: attachmentCount (files with the submit), acknowledged (warnings
  // confirmed; allowDuplicate is the older name), overrideReason (why a
  // possible duplicate isn't one).
  // v1.94.0 (D-458): onBehalfBy = the Super Admin raising it for `actor` (the
  // requester, whose rules all apply: who may raise the type, no self-approval).
  input: { workflowId: number; title: string; fields: Record<string, string | undefined>; submissionKey?: string | null; allowDuplicate?: boolean; acknowledged?: boolean; overrideReason?: string; attachmentCount?: number; isCustom?: boolean; amendment?: AmendmentInput; onBehalfBy?: number | null },
  actor: Actor,
): Promise<Result<{ requestId: number; requestNo: string; status: string; repeated?: boolean }>> {
  // D-QA-01: the same form sent again (retry after a timeout) → the request it already made.
  if (input.submissionKey) {
    const earlier = await findBySubmissionKey(actor.id, input.submissionKey);
    if (earlier) return { ok: true, value: { requestId: earlier.id, requestNo: earlier.requestNo, status: earlier.status, repeated: true } };
  }
  const workflow = await findWorkflow(input.workflowId);
  if (!workflow || !workflow.active) return { ok: false, code: "NOT_FOUND", message: "This approval type isn't available." };
  // v1.9.0 (D-147): types limited to some departments or people (amendments
  // and custom approvals are the requester's own, so they aren't limited).
  if (workflow.kind === "PREDEFINED" && !input.amendment && !mayRaise(workflow.settings, { id: actor.id, roles: actor.roles, departmentId: await departmentOfUser(actor.id) })) {
    return { ok: false, code: "NOT_FOUND", message: "This approval type isn't available to you." };
  }
  if (workflow.kind === "CUSTOM" && workflow.ownerUserId !== actor.id) return { ok: false, code: "NOT_FOUND", message: "This approval type isn't available." };
  const version = await findPublishedVersion(workflow.id);
  if (!version) return { ok: false, code: "NOT_PUBLISHED", message: "This approval type has no published version yet." };
  const title = input.title.trim();

  let changed: Changed;
  try {
    changed = await withTransaction(async (connection) => {
      // FN1: the readiness service is the authority, inside this transaction
      // (it locks the type and the budget row, so two submits can't both
      // pass a duplicate or budget check).
      const assessed = await assessReadiness(
        { workflow, version, title: input.title, fields: input.fields, attachmentCount: input.attachmentCount ?? 0, requester: actor, isCustom: input.isCustom, amendment: input.amendment ? { originalId: input.amendment.originalId, basePaise: input.amendment.basePaise } : undefined },
        { db: connection, lock: true, approverFieldErrors: (definition, data, snap) => approverFieldErrors(definition, data, snap) },
      );
      // A copy of this submit (same key) that got the type lock first wins;
      // read it with a locking read, past this transaction's snapshot.
      if (input.submissionKey) {
        const [copies] = await connection.query<(RowDataPacket & { id: number; request_no: string; status: InstanceStatus })[]>(
          "SELECT id, request_no, status FROM approval_requests WHERE requester_id = ? AND submission_key = ? LIMIT 1 FOR SHARE",
          [actor.id, input.submissionKey],
        );
        if (copies[0]) throw new AlreadySubmitted(copies[0].id, copies[0].request_no, copies[0].status);
      }
      const readiness = assessed.readiness;
      const blocking = readiness.items.filter((item) => item.severity === "BLOCKING");
      if (blocking.length) {
        const fieldErrors: Record<string, string> = {};
        for (const item of blocking) fieldErrors[item.field ?? "readiness"] ??= item.message;
        throw new FormError(fieldErrors, blocking.some((item) => item.field) ? "Check the highlighted fields." : blocking[0]!.message, readiness);
      }
      const confirmed = Boolean(input.acknowledged || input.allowDuplicate);
      if (readiness.needsConfirmation && !confirmed) {
        const warnings = readiness.items.filter((item) => item.severity === "WARNING");
        const onlyRecent = warnings.every((item) => item.code === "RECENT_DUPLICATE");
        const message = onlyRecent ? warnings[0]!.message.replace("confirm and submit again", "tick “This is a separate request” and submit again") : "Please review the warnings below, confirm, and submit again.";
        throw new FormError({ allowDuplicate: message }, message, readiness);
      }
      const reason = (input.overrideReason ?? "").trim();
      if (readiness.needsReason && reason.length < 5) {
        throw new FormError({ overrideReason: "Say why this isn't a duplicate (at least 5 characters)." }, "Say why this isn't a duplicate.", readiness);
      }
      // FN5: one amendment at a time, of a request that is still approved,
      // and it must change something.
      const changes = input.amendment ? await checkAmendment(input.amendment, assessed.data, version.form, connection) : null;
      const snapshot = await loadDirectorySnapshot(connection);
      const parsed = { data: assessed.data };
      const formData = parsed.data;
      // DR-02: only a predefined type IT ticked may finish with no human approval.
      const result = startInstance(version.definition, { requesterId: actor.id, formData, now: now(), mayFinishWithoutApprover: mayFinishWithoutApprover(workflow) }, toDirectory(snapshot));
      const requestNo = await nextRequestNumber(workflow.requestPrefix, connection);
      const id = await insertRequest({ requestNo, workflowVersionId: version.id, requesterId: actor.id, title, formData, state: result.state, submissionKey: input.submissionKey ?? null }, connection);
      await syncTasks(id, result.state, version.definition.nodes, connection, await loadWorkingCalendar(connection));
      await appendEvents(id, [{ type: "SUBMITTED", requestNo }, ...result.events], actor.id, connection);
      // v1.94.0 (D-458): "Created by Super Admin on behalf of X" on the timeline and in the audit log.
      const onBehalf: EngineEvent[] = input.onBehalfBy ? [{ type: "CREATED_ON_BEHALF", actorId: input.onBehalfBy, onBehalfOf: actor.id }] : [];
      if (input.onBehalfBy) {
        await connection.query("UPDATE approval_requests SET created_on_behalf_by = ? WHERE id = ?", [input.onBehalfBy, id]);
        await appendEvents(id, onBehalf, input.onBehalfBy, connection);
        await recordAudit({ actorUserId: input.onBehalfBy, action: "REQUEST_CREATED_ON_BEHALF", entityType: "REQUEST", entityId: id, onBehalfOfUserId: actor.id, metadata: { requestNo } }, connection);
      }
      await mirrorWorkTasks(id, connection); // D-269: work steps in Task Management; D-273: after the events (background work is read from them)
      await recordAudit({ actorUserId: actor.id, action: "REQUEST_SUBMITTED", entityType: "REQUEST", entityId: id, metadata: { requestNo, workflowVersionId: version.id } }, connection); // SEC-12 (v1.10.0)
      await insertRevision(id, result.state.round, title, formData, actor.id, connection);
      await insertSubmissionCheck(id, readiness, { acknowledged: confirmed, overrideReason: reason || null }, connection);
      if (readiness.needsReason) await recordAudit({ actorUserId: actor.id, action: "DUPLICATE_WARNING_OVERRIDDEN", entityType: "REQUEST", entityId: id, metadata: { reason } }, connection);
      if (input.amendment && changes) {
        await connection.query("INSERT INTO request_amendments (original_id, amendment_id, reason, changes_json, base_paise, created_by) VALUES (?, ?, ?, ?, ?, ?)", [
          input.amendment.originalId,
          id,
          input.amendment.reason,
          JSON.stringify(changes),
          input.amendment.basePaise,
          actor.id,
        ]);
        await recordAudit({ actorUserId: actor.id, action: "AMENDMENT_SUBMITTED", entityType: "REQUEST", entityId: input.amendment.originalId, metadata: { amendmentId: id, requestNo, fields: changes.map((change) => change.key) } }, connection);
        // DR-05: the reason for amending an expired approval goes on its history.
        if (input.amendment.expiredReason) {
          await appendEvents(input.amendment.originalId, [{ type: "EXPIRED_REUSED", actorId: actor.id, kind: "AMENDMENT", reason: input.amendment.expiredReason, newRequestId: id, newRequestNo: requestNo }], actor.id, connection);
          await recordAudit({ actorUserId: actor.id, action: "EXPIRED_APPROVAL_AMENDED", entityType: "REQUEST", entityId: input.amendment.originalId, metadata: { amendmentId: id, requestNo, reason: input.amendment.expiredReason } }, connection);
        }
      }
      const request: RequestRecord = {
        id,
        requestNo,
        workflowVersionId: version.id,
        requesterId: actor.id,
        title,
        formData,
        status: result.state.status,
        round: result.state.round,
        state: result.state,
        stateVersion: 1,
        resubmitPolicy: workflow.resubmitPolicy ?? "BEGINNING", // v1.132.0 (D-862): the same value insertRequest captured
      };
      const change = { request, events: [...result.events, ...onBehalf], requesterName: await requesterName(actor.id, connection) };
      return { ...change, outboxIds: await queueMessages(change, connection) };
    });
  } catch (error) {
    if (error instanceof FormError) return { ok: false, code: error.fieldErrors.allowDuplicate ? "POSSIBLE_DUPLICATE" : "INVALID_FORM", message: error.userMessage, fieldErrors: error.fieldErrors, readiness: error.readiness };
    // Two copies of the same form racing: the unique key let one through.
    if (error instanceof AlreadySubmitted) return { ok: true, value: { requestId: error.requestId, requestNo: error.requestNo, status: error.status, repeated: true } };
    if ((error as { code?: string })?.code === "ER_DUP_ENTRY" && input.submissionKey) {
      const earlier = await findBySubmissionKey(actor.id, input.submissionKey);
      if (earlier) return { ok: true, value: { requestId: earlier.id, requestNo: earlier.requestNo, status: earlier.status, repeated: true } };
    }
    return engineFailure(error);
  }
  await announce(changed);
  return { ok: true, value: { requestId: changed.request.id, requestNo: changed.request.requestNo, status: changed.request.status } };
}

type StepContext = { version: WorkflowVersionRecord; snapshot: DirectorySnapshot };
// definition (v1.124.0, D-736): the step changed this request's own route; it is
// kept as the request's route copy in the same transaction.
type Step = (request: RequestRecord, definition: WorkflowDefinition, directory: ReturnType<typeof toDirectory>, extra: StepContext) => EngineResult & { formData?: Record<string, unknown>; definition?: WorkflowDefinition };

// One locked read-modify-write for every action on an existing request.
// D-248: optional checks before the change and work after it, in the same
// transaction (a resubmit's readiness checks and its budget amount).
interface MutateHooks {
  check?: (request: RequestRecord, version: WorkflowVersionRecord, connection: PoolConnection) => Promise<void>;
  afterSave?: (request: RequestRecord, connection: PoolConnection) => Promise<void>;
}

// v1.57.6 (D-347): the statuses a request ends in.
const FINAL_STATUSES: ReadonlySet<string> = new Set(["APPROVED", "REJECTED", "CANCELLED"]);

async function mutate(requestId: number, actor: Actor, step: Step, hooks: MutateHooks = {}): Promise<Result<{ status: string }>> {
  let changed: Changed;
  try {
    changed = await withTransaction(async (connection) => {
      const request = await lockRequest(requestId, connection);
      if (!request) throw new ServiceError("NOT_FOUND", "Request not found.");
      const version = await findWorkflowVersion(request.workflowVersionId, connection);
      if (!version) throw new Error(`workflow version ${request.workflowVersionId} missing`);
      const snapshot = await loadDirectorySnapshot(connection);
      if (hooks.check) await hooks.check(request, version, connection);
      const result = step(request, version.definition, toDirectory(snapshot), { version, snapshot });
      if (!(await saveRequestState(request.id, request.stateVersion, result.state, result.formData ?? null, connection))) {
        throw new ServiceError("CONFLICT", "Someone else just changed this request. Reload and try again.");
      }
      // v1.124.0 (D-736): a changed route becomes the request's own copy (the type's version is untouched).
      const definition = result.definition ?? version.definition;
      if (result.definition) await insertRouteCopy(request.id, version, result.definition, actor.id, connection);
      if (hooks.afterSave) await hooks.afterSave(request, connection);
      // v1.57.6 (D-347, owner): "withdraw on close": advice still asked on a request that has now ended is withdrawn, in this transaction.
      if (FINAL_STATUSES.has(result.state.status)) await withdrawOpenConsultations(request.id, connection);
      const calendar = await loadWorkingCalendar(connection);
      await syncTasks(request.id, result.state, definition.nodes, connection, calendar);
      await appendEvents(request.id, result.events, actor.id, connection);
      // RD-03: a new round keeps what was submitted in it (and, for a
      // request from before v1.6.0, what the previous round had).
      if (result.state.round > request.round) {
        await insertRevision(request.id, request.round, request.title, request.formData, request.requesterId, connection);
        await insertRevision(request.id, result.state.round, request.title, result.formData ?? request.formData, actor.id, connection);
      }
      await afterChange(request.id, result.events, definition.nodes, actor, connection, calendar);
      // D-269: work steps in Task Management, after afterChange has moved due times (QA-WF-02).
      // v1.121.0 (D-716): after a Super Admin rollback / undo, work is carried over, kept or noted.
      await mirrorWorkTasks(request.id, connection, rollbackContext(result.events, actor.id));
      // v1.127.0 (D-765): the requester's "Make changes" task follows the request (made, moved, closed or cancelled).
      const changesTask = await syncChangesTask(request.id, connection, { actorId: actor.id, events: result.events });
      // v1.128.0 (D-783): an IT Assets approval (transfer, retirement, write-off, disposal, depreciation
      // period) applies its asset side once, in this transaction, when the request finishes.
      if (FINAL_STATUSES.has(result.state.status) || FINAL_STATUSES.has(request.status)) {
        const { syncAssetApproval } = await import("@/server/assets/approval-sync");
        await syncAssetApproval(request.id, actor.id, connection);
      }
      const change = {
        request: { ...request, state: result.state, status: result.state.status, round: result.state.round, stateVersion: request.stateVersion + 1 },
        events: result.events,
        requesterName: await requesterName(request.requesterId, connection),
        nodes: definition.nodes,
        changesTask,
      };
      return { ...change, outboxIds: await queueMessages(change, connection) };
    });
  } catch (error) {
    if (error instanceof FormError) return { ok: false, code: error.fieldErrors.allowDuplicate ? "POSSIBLE_DUPLICATE" : "INVALID_FORM", message: error.userMessage, fieldErrors: error.fieldErrors };
    return engineFailure(error);
  }
  await announce(changed);
  return { ok: true, value: { status: changed.request.status } };
}

// v1.121.0 (D-716): what the work mirror needs to know about a rollback in this change.
function rollbackContext(events: readonly EngineEvent[], actorId: number): RollbackContext | undefined {
  const event = events.find((item) => item.type === "ROLLED_BACK" || item.type === "DECISION_UNDONE");
  if (!event || (event.type !== "ROLLED_BACK" && event.type !== "DECISION_UNDONE")) return undefined;
  return { actorId, reason: event.reason, rolledBackKeys: event.type === "ROLLED_BACK" ? event.rolledBackTaskIds : [event.taskId] };
}

const LIFECYCLE_AUDIT = { PUT_ON_HOLD: "REQUEST_PUT_ON_HOLD", WITHDRAWN: "REQUEST_WITHDRAWN", REOPENED: "REQUEST_REOPENED", RESUBMITTED: "REQUEST_RESUBMITTED" } as const;

// Bookkeeping every change shares:
// - decisions also go to the audit log (audit gap: they were timeline-only);
// - a handover restarts the response clock for the new person (R-07);
// - time on hold doesn't count against the response time.
async function afterChange(
  requestId: number,
  events: readonly EngineEvent[],
  nodes: readonly WorkflowNode[],
  actor: Actor,
  db: Pick<PoolConnection, "query">,
  calendar: Awaited<ReturnType<typeof loadWorkingCalendar>>,
): Promise<void> {
  for (const event of events) {
    if (event.type === "TASK_DECIDED") {
      await recordAudit(
        { actorUserId: actor.id, action: "REQUEST_DECIDED", entityType: "REQUEST", entityId: requestId, onBehalfOfUserId: event.onBehalfOf ?? null, metadata: { decision: event.decision, step: event.nodeId, task: event.taskId } },
        db,
      );
    } else if (event.type === "BLOCK_RESOLVED") {
      await recordAudit({ actorUserId: actor.id, action: "REQUEST_UNBLOCKED", entityType: "REQUEST", entityId: requestId, metadata: { step: event.nodeId, how: event.action, userIds: event.userIds ?? [], reason: event.reason } }, db);
    } else if (event.type === "RESUMED") {
      if (event.heldSince) await extendDueTimes(requestId, (Date.now() - new Date(event.heldSince).getTime()) / 1000, db);
      await recordAudit({ actorUserId: actor.id, action: "REQUEST_RESUMED", entityType: "REQUEST", entityId: requestId }, db);
    } else if (event.type === "PUT_ON_HOLD" || event.type === "WITHDRAWN" || event.type === "REOPENED" || event.type === "RESUBMITTED") {
      // SEC-12 (v1.10.0, audit AUD-12): the lifecycle changes are in the
      // central audit log too, not only on the request's timeline.
      await recordAudit({ actorUserId: actor.id, action: LIFECYCLE_AUDIT[event.type], entityType: "REQUEST", entityId: requestId }, db);
    } else if (event.type === "INFO_ANSWERED") {
      // EN-05: waiting for the answer doesn't count against the response time.
      await extendDueTimes(requestId, (Date.now() - new Date(event.heldSince).getTime()) / 1000, db);
      await recordAudit({ actorUserId: actor.id, action: "REQUEST_INFO_ANSWERED", entityType: "REQUEST", entityId: requestId, metadata: { askedBy: event.askedBy } }, db);
    } else if (event.type === "INFO_REQUESTED") {
      await recordAudit({ actorUserId: actor.id, action: "REQUEST_INFO_REQUESTED", entityType: "REQUEST", entityId: requestId, metadata: { step: event.nodeId } }, db);
    } else if (event.type === "DETAILS_CHANGED") {
      // v1.59.0 (D-357): an approver changed the values and/or the levels to come.
      await recordAudit(
        { actorUserId: actor.id, action: "REQUEST_DETAILS_CHANGED", entityType: "REQUEST", entityId: requestId, onBehalfOfUserId: event.onBehalfOf ?? null, metadata: { step: event.nodeId, fields: event.fieldKeys, levelsChanged: event.levelsChanged, round: event.round, reason: event.reason } },
        db,
      );
    } else if (event.type === "ROLLED_BACK") {
      // v1.121.0 (D-714, D-718): Super Admin rolled it back to a step.
      await recordAudit(
        { actorUserId: actor.id, action: "REQUEST_ROLLED_BACK", entityType: "REQUEST", entityId: requestId, metadata: { step: event.nodeId, from: event.fromStatus, round: event.round, reason: event.reason, rolledBack: event.rolledBackTaskIds, withdrawn: event.withdrawnTaskIds } },
        db,
      );
    } else if (event.type === "DECISION_UNDONE") {
      // v1.121.0 (D-715, D-718): Super Admin undid the last decision.
      await recordAudit(
        { actorUserId: actor.id, action: "REQUEST_DECISION_UNDONE", entityType: "REQUEST", entityId: requestId, metadata: { step: event.nodeId, task: event.taskId, decision: event.decision, decidedBy: event.decidedBy, from: event.fromStatus, round: event.round, reason: event.reason, withdrawn: event.withdrawnTaskIds } },
        db,
      );
    } else if (event.type === "RECALLED") {
      await recordAudit({ actorUserId: actor.id, action: "REQUEST_RECALLED", entityType: "REQUEST", entityId: requestId, metadata: { reason: event.reason, closedTasks: event.closedTaskIds } }, db);
    } else if (event.type === "TASK_REASSIGNED") {
      await recordAudit(
        { actorUserId: actor.id, action: event.byApprover ? "TASK_DELEGATED" : "TASK_HANDED_OVER", entityType: "REQUEST", entityId: requestId, metadata: { task: event.taskId, from: event.fromId, to: event.toId, reason: event.reason ?? null } },
        db,
      );
    }
  }
  const reassigned = events.filter((event) => event.type === "TASK_REASSIGNED").map((event) => (event as { taskId: string }).taskId);
  await restartTaskClock(requestId, reassigned, nodes, db, calendar);
}

const context = (request: RequestRecord) => ({ requesterId: request.requesterId, formData: request.formData as EngineFormData, now: now() });

// v1.90.0 (D-429): `expectedStateVersion` (bulk Approve): the request as the
// person's page showed it; checked under the request's lock, so a request that
// changed since (another decision, changed details, a resubmission) is refused
// as stale instead of being approved unseen.
// v1.114.0: a decision comment, hold reason, question or answer may be
// formatted (rich HTML); whichever path calls in, it is sanitised here
// (the actions also check the 2,000-character limit on the words).
const safeNote = (value: string | undefined) => (value ? fitLongText(value, 2000) || undefined : undefined);

// v1.127.0 (D-766): respondBy (India "YYYY-MM-DDTHH:mm") = when the requester
// should respond by, asked for with changes. Required where the person can give
// it (the dialog sends it, prefilled); undefined = a channel that can't collect a
// date: the default is used and the history says so. Must be in the future.
export async function decideTask(input: { requestId: number; taskKey: string; decision: Decision; comment?: string; expectedStateVersion?: number; respondBy?: string }, actor: Actor): Promise<Result<{ status: string }>> {
  let respondBy: { respondBy?: string; respondByDefault?: boolean } = {};
  if (input.decision === "REQUEST_CHANGES") {
    const now = new Date();
    if (input.respondBy === undefined) {
      respondBy = { respondBy: parseIndiaLocal(await defaultRespondBy(now))!.toISOString(), respondByDefault: true };
    } else {
      const at = parseIndiaLocal(input.respondBy);
      const problem = respondByProblem(at, now);
      if (problem) return { ok: false, code: "INVALID_FORM", message: problem, fieldErrors: { respondBy: problem } };
      respondBy = { respondBy: at!.toISOString() };
    }
  }
  return mutate(
    input.requestId,
    actor,
    (request, definition, directory) => decide(definition, request.state, { taskId: input.taskKey, actorId: actor.id, decision: input.decision, comment: safeNote(input.comment), ...respondBy }, context(request), directory),
    input.expectedStateVersion === undefined
      ? {}
      : {
          check: async (request) => {
            if (request.stateVersion !== input.expectedStateVersion) throw new ServiceError("STALE", "Changed since you loaded the page: open it to review.");
          },
        },
  );
}

export function holdTask(input: { requestId: number; taskKey: string; reason?: string }, actor: Actor) {
  return mutate(input.requestId, actor, (request, _definition, directory) =>
    putOnHold(request.state, { taskId: input.taskKey, actorId: actor.id, reason: safeNote(input.reason) }, context(request), directory),
  );
}

export function resumeRequest(requestId: number, actor: Actor) {
  return mutate(requestId, actor, (request, _definition, directory) => resume(request.state, { actorId: actor.id, isAdmin: isAdmin(actor), requesterId: request.requesterId }, directory));
}

// Only the requester resubmits, on the same request number (G-04). New
// field values, if given, are checked against the request's form version.
export async function resubmitRequest(input: { requestId: number; fields?: Record<string, string | undefined>; policy?: RestartPolicy }, actor: Actor) {
  const lookups = input.fields ? await loadFieldLookups() : undefined;
  const result = await mutate(input.requestId, actor, (request, definition, directory, { version, snapshot }) => {
    if (request.requesterId !== actor.id) throw new EngineError("NOT_AUTHORISED", "Only the person who raised the request can resubmit it.");
    // D-101 → v1.132.0 (D-862): the Approval resumption behaviour the request
    // was submitted with (read under the request's row lock), never the
    // type's current value, so editing the type doesn't move requests in flight.
    const policy: RestartPolicy = input.policy ?? request.resubmitPolicy;
    let formData = request.formData as EngineFormData;
    if (input.fields) {
      const parsed = parseFormSubmission(version.form, input.fields, activeIds(snapshot), lookups);
      if (!parsed.ok) throw new FormError(parsed.errors);
      const doaErrors = { ...checkDoaAmount(version.builder, parsed.data), ...approverFieldErrors(version.definition, parsed.data, snapshot, request.formData as EngineFormData) };
      if (Object.keys(doaErrors).length) throw new FormError(doaErrors);
      formData = parsed.data;
    }
    // DR-09 (owner, 2 Nov 2026; supersedes D-147's restart from the
    // beginning): new values that change the route restart it from the
    // earliest step whose routing outcome differs (the engine works it out
    // and records ROUTE_CHANGED on the history), so a level they now need
    // can't stay skipped and earlier approvals that still stand are kept.
    const result = resubmit(definition, request.state, policy, { requesterId: request.requesterId, formData, now: now() }, directory, input.fields ? { previousFormData: request.formData as EngineFormData } : {});
    return { ...result, formData: input.fields ? formData : undefined };
  }, input.fields ? { check: (request, version, connection) => resubmitChecks(request, version, input.fields!, actor, connection), afterSave: (request, connection) => syncBudgetAmount(request.id, connection) } : {});
  return result;
}

// v1.59.0 (D-357, owner: "approver can change the approval details", from the
// Waiting for me table): the approver this request waits on now (or their
// delegate) changes its values and/or the levels after their own, with a
// reason. New values: a new round (earlier approvals stand unless the route
// changes; the open step starts again). New levels (custom requests): a new
// version of the request's own levels; the levels up to theirs never change;
// new approvers follow the usual rules (approver-eligible, active, never the
// requester or the editor). The requester and earlier approvers are told.
let levelSeq = 0;
const freshStepId = () => `a${Date.now().toString(36)}${(levelSeq++ % 1296).toString(36)}`.slice(0, 30);

export async function changeDetailsAsApprover(
  input: { requestId: number; taskKey: string; reason: string; fields?: Record<string, string | undefined>; levels?: readonly LevelEdit[] },
  actor: Actor,
): Promise<Result<{ status: string }>> {
  const reason = input.reason.trim();
  if (reason.length < 3) return { ok: false, code: "COMMENT_REQUIRED", message: "Say why you're changing the details." };
  if (reason.length > 1000) return { ok: false, code: "COMMENT_TOO_LONG", message: "Keep the reason under 1,000 characters." };
  const current = await findRequest(input.requestId);
  const currentVersion = current ? await findWorkflowVersion(current.workflowVersionId) : null;
  if (!current || !currentVersion) return { ok: false, code: "NOT_FOUND", message: "Request not found." };
  const task = current.state.tasks.find((candidate) => candidate.id === input.taskKey);
  if (!task || task.status !== "PENDING") return { ok: false, code: "NOT_AUTHORISED", message: "This approval is no longer waiting for you." };

  // The new levels, worked out (and compiled) before the locked change.
  let levels: { content: ResolvedContent; versionId: number } | null = null;
  if (input.levels) {
    const workflow = await findWorkflow(currentVersion.workflowId);
    if (!workflow || workflow.kind !== "CUSTOM" || !currentVersion.builder) return { ok: false, code: "INVALID_ACTION", message: "This request's levels are set by its approval type, so they can't be changed here." };
    // v1.124.0 (D-740): Super Admin changed this request's steps; rebuilding its levels here would drop that change.
    if (currentVersion.instanceRequestId !== null) return { ok: false, code: "INVALID_ACTION", message: "Super Admin changed this request's steps, so its levels can't be changed here. Ask Super Admin." };
    const applied = applyLevelEdits(currentVersion.builder, task.nodeId, input.levels, freshStepId);
    if (!applied.ok) return { ok: false, code: "INVALID_WORKFLOW", message: applied.message };
    if (applied.changed) {
      const config = await loadCustomConfig();
      const builder = applyStepPolicy(applied.spec, config.policy);
      const unavailable = unavailableFeatures(builder, config.policy);
      if (unavailable.length) return { ok: false, code: "INVALID_WORKFLOW", message: unavailable.join(" ") };
      const own = checkCustomSpec(builder, current.requesterId);
      if (own.length) return { ok: false, code: "SELF_APPROVAL", message: own.join(" ") };
      const resolved = await resolveContent({ builder, form: currentVersion.form });
      if (!resolved.ok) return resolved;
      if (!resolved.value.validation.valid) return { ok: false, code: "INVALID_WORKFLOW", message: resolved.value.validation.errors.map((issue) => issue.message).join(" ") };
      levels = { content: resolved.value, versionId: currentVersion.id };
    }
  }
  const lookups = input.fields ? await loadFieldLookups() : undefined;
  const added = input.levels ? addedApprovers(input.levels) : [];
  return mutate(
    input.requestId,
    actor,
    (request, definition, directory, { version, snapshot }) => {
      if (levels && request.workflowVersionId !== levels.versionId) throw new ServiceError("CONFLICT", "Someone else just changed this request. Reload and try again.");
      const open = request.state.tasks.find((candidate) => candidate.id === input.taskKey);
      const holder = open?.approverId ?? task.approverId;
      for (const userId of levels ? added : []) {
        const person = snapshot.users.find((user) => user.id === userId);
        if (!person || !person.active || person.isBreakGlass) throw new ServiceError("INVALID_APPROVER", "Choose active people as approvers.");
        if (person.approver === false) throw new ServiceError("INVALID_APPROVER", "Choose approvers who can approve (Manager and above).");
        if (userId === request.requesterId) throw new ServiceError("SELF_APPROVAL", "The person who raised the request can't approve it.");
        if (userId === actor.id || userId === holder) throw new ServiceError("INVALID_APPROVER", "Choose someone other than yourself for the levels to come.");
      }
      let formData = request.formData as EngineFormData;
      let fieldKeys: string[] = [];
      if (input.fields) {
        // Files stay as they are: their fields keep the current count.
        const raw: Record<string, string | undefined> = { ...input.fields };
        for (const field of version.form) if (field.type === "ATTACHMENT") raw[field.key] = request.formData[field.key] === undefined || request.formData[field.key] === null ? "" : String(request.formData[field.key]);
        const parsed = parseFormSubmission(version.form, raw, activeIds(snapshot), lookups);
        if (!parsed.ok) throw new FormError(parsed.errors);
        const doaErrors = { ...checkDoaAmount(version.builder, parsed.data), ...approverFieldErrors(version.definition, parsed.data, snapshot, request.formData as EngineFormData) };
        if (Object.keys(doaErrors).length) throw new FormError(doaErrors);
        fieldKeys = changedKeys(request.formData, parsed.data);
        if (fieldKeys.length) formData = parsed.data;
      }
      const labelOf = (key: string) => version.form.find((field) => field.key === key)?.label ?? key;
      const result = changeByApprover(
        levels?.content.definition ?? definition,
        request.state,
        { taskId: input.taskKey, actorId: actor.id, reason, fieldKeys, fieldLabels: fieldKeys.map(labelOf), levelsChanged: Boolean(levels) },
        { requesterId: request.requesterId, formData, now: now() },
        directory,
        fieldKeys.length ? { previousFormData: request.formData as EngineFormData } : {},
      );
      return { ...result, formData: fieldKeys.length ? formData : undefined };
    },
    {
      // New values pass the same blocking checks as a resubmit (duplicates, unique values, budget).
      check: input.fields ? (request, version, connection) => resubmitChecks(request, version, input.fields!, { id: request.requesterId, roles: [] } as unknown as Actor, connection) : undefined,
      afterSave: async (request, connection) => {
        if (levels) {
          const created = await insertWorkflowVersion(currentVersion.workflowId, { definition: levels.content.definition, form: levels.content.form, builder: levels.content.builder }, actor.id, connection);
          await connection.query("UPDATE approval_requests SET workflow_version_id = ? WHERE id = ?", [created.id, request.id]);
        }
        if (input.fields) await syncBudgetAmount(request.id, connection);
      },
    },
  );
}

// D-248 (V181-A1, audit AUD-11): new values on a resubmit pass the same
// blocking checks as a submit: no duplicate where the type forbids them, no
// repeat of a must-be-unique value, and no going over budget under the Block
// policy. (Warnings were confirmed at the first submit; the request itself is
// left out of every check.)
async function resubmitChecks(request: RequestRecord, version: WorkflowVersionRecord, fields: Record<string, string | undefined>, actor: Actor, connection: PoolConnection): Promise<void> {
  const workflow = await findWorkflow(version.workflowId, connection);
  if (!workflow) return;
  const { readiness } = await assessReadiness(
    { workflow, version, title: request.title, fields, attachmentCount: Number.MAX_SAFE_INTEGER, requester: actor, isCustom: workflow.kind === "CUSTOM", excludeRequestId: request.id },
    { db: connection },
  );
  const blocking = readiness.items.filter((item) => item.severity === "BLOCKING" && (item.code === "DUPLICATE" || item.code === "UNIQUE" || item.code === "BUDGET"));
  if (!blocking.length) return;
  const fieldErrors: Record<string, string> = {};
  for (const item of blocking) fieldErrors[item.field ?? "readiness"] ??= item.message;
  throw new FormError(fieldErrors, blocking[0]!.message, readiness);
}

async function syncBudgetAmount(requestId: number, db: Queryable = getDbPool()): Promise<void> {
  const request = await findRequest(requestId, db);
  const version = request ? await findWorkflowVersion(request.workflowVersionId, db) : null;
  const workflow = version ? await findWorkflow(version.workflowId, db) : null;
  if (!request || !workflow?.settings?.budget.enabled) return;
  const amount = request.formData[workflow.settings.budget.amountField];
  // FN5: an amendment counts only its change against the amount it amended.
  const [base] = await db.query<(RowDataPacket & { base_paise: number | null })[]>("SELECT base_paise FROM request_amendments WHERE amendment_id = ?", [requestId]);
  const basePaise = base[0]?.base_paise === null || base[0]?.base_paise === undefined ? 0 : Number(base[0].base_paise);
  await updateCommittedAmount(requestId, typeof amount === "number" ? Math.round(amount * 100) - basePaise : null, db);
}

// ---- v1.6.0: recall, questions, passing an approval on (EN-04, EN-05, EN-07) -----------
// Recall: only the requester, while it is still waiting (BD-1).
export function recallRequest(input: { requestId: number; reason: string }, actor: Actor) {
  return mutate(input.requestId, actor, (request, definition, directory) => {
    if (request.requesterId !== actor.id) throw new EngineError("NOT_AUTHORISED", "Only the person who raised the request can recall it.");
    return recall(definition, request.state, { actorId: actor.id, reason: input.reason }, context(request), directory);
  });
}

// An approver asks the requester a question (BD-2).
export function askForInfo(input: { requestId: number; taskKey: string; question: string }, actor: Actor) {
  return mutate(input.requestId, actor, (request, _definition, directory) => askForInformation(request.state, { taskId: input.taskKey, actorId: actor.id, question: safeNote(input.question) ?? "" }, context(request), directory));
}

export function answerInfo(input: { requestId: number; answer: string }, actor: Actor) {
  return mutate(input.requestId, actor, (request) => answerInformation(request.state, { actorId: actor.id, answer: safeNote(input.answer) ?? "" }, context(request)));
}

// EN-07 (BD-10): the approver (or their delegate) passes their own pending
// approval to a colleague. Approval steps need an approver-eligible person
// (D-085); work steps any active person. Never the requester, never someone
// already on the step, never back to someone who held it this round, and at
// most 3 hand-ons per approval. Immediate; both are told; audited.
export const MAX_HAND_ONS = 3;
export function delegateTask(input: { requestId: number; taskKey: string; toUserId: number; reason: string }, actor: Actor) {
  return mutate(input.requestId, actor, (request, definition, directory, { snapshot }) => {
    const task = request.state.tasks.find((candidate) => candidate.id === input.taskKey);
    if (!task || task.status !== "PENDING") throw new EngineError("INVALID_REASSIGN", "This approval is no longer waiting.");
    if (task.approverId !== actor.id && !directory.canActFor(actor.id, task.approverId)) throw new EngineError("NOT_AUTHORISED", "Only the person this approval is waiting for can pass it on.");
    const reason = input.reason.trim();
    if (reason.length < 3) throw new EngineError("COMMENT_REQUIRED", "Say why you're passing it on.");
    if (input.toUserId === actor.id || input.toUserId === task.approverId) throw new EngineError("INVALID_REASSIGN", "Choose someone else.");
    if ((task.previousApprovers ?? []).includes(input.toUserId)) throw new EngineError("INVALID_REASSIGN", "That person already passed this approval on; it can't go back to them.");
    if ((task.previousApprovers ?? []).length >= MAX_HAND_ONS) throw new EngineError("INVALID_REASSIGN", `This approval has been passed on ${MAX_HAND_ONS} times already. Ask IT to hand it over.`);
    const node = definition.nodes.find((candidate) => candidate.id === task.nodeId);
    const work = node?.kind === "APPROVAL" && node.mode === "WORK";
    const target = snapshot.users.find((user) => user.id === input.toUserId);
    if (!target || !target.active || target.isBreakGlass) throw new EngineError("INVALID_REASSIGN", "Choose an active person.");
    if (!work && target.approver === false) throw new EngineError("INVALID_REASSIGN", "Choose someone who can approve (Manager and above).");
    return reassignTask(request.state, { taskId: task.id, toUserId: input.toUserId, actorId: actor.id, reason, byApprover: true }, context(request), directory);
  });
}

// ---- blocked steps (D-098) ---------------------------------------------------------
// IT moves a step on that found nobody to approve (or no path).
export function resolveBlockedStep(input: { requestId: number; nodeId: string; reason: string } & BlockAction, actor: Actor) {
  return mutate(input.requestId, actor, (request, definition, directory) => {
    if (!isAdmin(actor)) throw new ServiceError("NOT_AUTHORISED", "Only IT can move a blocked step on.");
    const { requestId: _requestId, ...rest } = input;
    void _requestId;
    return resolveBlocked(definition, request.state, { ...rest, actorId: actor.id }, context(request), directory);
  });
}

export function checkCustomSpec(spec: BuilderSpec, requesterId: number): string[] {
  const problems: string[] = [];
  // A DoA matrix belongs to an approval type the IT team owns (D-075).
  if (spec.stages.some((stage) => stage.kind === "DOA")) problems.push("Custom approvals don't use a DoA matrix; pick the levels directly.");
  for (const step of allSteps(spec)) {
    if ((step.type ?? "APPROVE") !== "APPROVE") continue; // work and FYI may be your own
    if (step.approvers.kind === "PEOPLE" && step.approvers.userIds.every((id) => id === requesterId)) {
      problems.push(`"${step.label}": you can't approve your own request. Pick someone else.`);
    }
  }
  return problems;
}

export async function submitCustomRequest(
  input: { title: string; builder: BuilderSpec; fields: Record<string, string | undefined>; submissionKey?: string | null; allowDuplicate?: boolean; onBehalfBy?: number | null },
  actor: Actor,
): Promise<Result<{ requestId: number; requestNo: string; status: string; repeated?: boolean }>> {
  if (input.submissionKey) {
    const earlier = await findBySubmissionKey(actor.id, input.submissionKey);
    if (earlier) return { ok: true, value: { requestId: earlier.id, requestNo: earlier.requestNo, status: earlier.status, repeated: true } };
  }
  const title = input.title.trim();
  if (!input.allowDuplicate && title.length >= 3) {
    const duplicate = await findRecentDuplicate({ requesterId: actor.id, title, workflowId: null });
    if (duplicate) {
      const message = `You raised “${title}” as ${duplicate} a few minutes ago. If this is a separate request, tick “This is a separate request” and submit again.`;
      return { ok: false, code: "POSSIBLE_DUPLICATE", message, fieldErrors: { allowDuplicate: message } };
    }
  }
  // v1.8.0: IT's set-up decides the fields and any fixed step options; a
  // fixed option overrides whatever the browser sent.
  const config = await loadCustomConfig();
  const builder = applyStepPolicy(input.builder, config.policy);
  const unavailable = unavailableFeatures(builder, config.policy);
  if (unavailable.length) return { ok: false, code: "INVALID_WORKFLOW", message: unavailable.join(" ") };
  const own = checkCustomSpec(builder, actor.id);
  if (own.length) return { ok: false, code: "SELF_APPROVAL", message: own.join(" ") };
  const resolved = await resolveContent({ builder, form: config.form });
  if (!resolved.ok) return resolved;
  if (!resolved.value.validation.valid) {
    return { ok: false, code: "INVALID_WORKFLOW", message: resolved.value.validation.errors.map((issue) => issue.message).join(" "), validation: resolved.value.validation };
  }
  const created = await createWorkflow(
    {
      code: `CUSTOM_${actor.id}_${Date.now().toString(36).toUpperCase()}`,
      name: input.title.trim().slice(0, 150) || "Custom approval",
      kind: "CUSTOM",
      requestPrefix: "CUS",
      builder,
      form: config.form,
      // v1.132.0 (D-861): IT's Approval resumption behaviour for custom approvals (Admin → Set-up → Custom approval).
      resubmitPolicy: config.resubmitPolicy,
    },
    actor,
  );
  if (!created.ok) return created;
  // R-06: if publishing or submitting fails, the one-off approval type made
  // for it is removed again, so no orphan is left behind.
  const discard = () => withTransaction((connection) => deleteUnusedWorkflow(created.value.workflowId, connection)).catch((error) => logError("custom approval: cleanup failed", error));
  const published = await publishVersion(created.value.versionId, actor);
  if (!published.ok) {
    await discard();
    return published;
  }
  try {
    const submitted = await submitRequest({ workflowId: created.value.workflowId, title: input.title, fields: input.fields, submissionKey: input.submissionKey, allowDuplicate: true, isCustom: true, onBehalfBy: input.onBehalfBy ?? null }, actor);
    if (!submitted.ok || submitted.value.repeated) await discard();
    return submitted;
  } catch (error) {
    await discard();
    throw error;
  }
}

// ---- handover (F-16, D-064) --------------------------------------------------------------
export interface HandoverReport {
  moved: number;
  skipped: { requestNo: string; reason: string }[];
}

// Moves every pending task of `fromUserId` to `toUserId`, one request at a
// time through the normal locked path (timeline, audit, notifications).
export async function handOverPendingTasks(fromUserId: number, toUserId: number, actor: Actor): Promise<Result<HandoverReport>> {
  if (!isAdmin(actor)) return { ok: false, code: "FORBIDDEN", message: "Only IT can hand over approvals." };
  if (fromUserId === toUserId) return { ok: false, code: "SAME_PERSON", message: "Choose someone else." };
  // D-085: whoever takes the approvals over must be an approver.
  const notApprover = ineligibleChoices([toUserId], [], await approverStatuses([toUserId]));
  if (notApprover.length) return { ok: false, code: "NOT_APPROVER", message: notApprover[0]! };
  const [rows] = await getDbPool().query<(RowDataPacket & { request_id: number; request_no: string; task_key: string })[]>(
    `SELECT t.request_id, r.request_no, t.task_key FROM approval_tasks t JOIN approval_requests r ON r.id = t.request_id
     WHERE t.approver_id = ? AND t.status = 'PENDING' AND r.status IN ('IN_PROGRESS', 'ON_HOLD') AND r.deleted_at IS NULL ORDER BY t.id`,
    [fromUserId],
  );
  const report: HandoverReport = { moved: 0, skipped: [] };
  for (const row of rows) {
    const result = await mutate(row.request_id, actor, (request, _definition, directory) =>
      reassignTask(request.state, { taskId: row.task_key, toUserId, actorId: actor.id }, context(request), directory),
    );
    if (result.ok) report.moved += 1;
    else report.skipped.push({ requestNo: row.request_no, reason: result.message });
  }
  await recordAudit({ actorUserId: actor.id, action: "APPROVALS_HANDED_OVER", entityType: "USER", entityId: fromUserId, metadata: { toUserId, moved: report.moved, skipped: report.skipped.length } });
  return { ok: true, value: report };
}

// v1.7.0 (A3): IT moves chosen pending tasks (any approvers) to one person,
// each through the normal locked path, with a result for every item. An
// approval step needs an approver-eligible person (D-085); a work step any
// active person; never the requester, never the person who already holds it.
export const BULK_REASSIGN_MAX = 100;
export type ReassignOutcome = { requestId: number; taskKey: string; requestNo: string | null; ok: boolean; message: string };

export async function bulkReassign(items: readonly { requestId: number; taskKey: string }[], toUserId: number, reason: string, actor: Actor): Promise<Result<ReassignOutcome[]>> {
  if (!isAdmin(actor)) return { ok: false, code: "FORBIDDEN", message: "Only IT can reassign approvals." };
  const why = reason.trim();
  if (why.length < 3) return { ok: false, code: "COMMENT_REQUIRED", message: "Say why they're being moved." };
  const unique = [...new Map(items.map((item) => [`${item.requestId}:${item.taskKey}`, item])).values()].slice(0, BULK_REASSIGN_MAX);
  const outcomes: ReassignOutcome[] = [];
  for (const item of unique) {
    const [rows] = await getDbPool().query<(RowDataPacket & { request_no: string })[]>("SELECT request_no FROM approval_requests WHERE id = ? AND deleted_at IS NULL", [item.requestId]);
    const requestNo = rows[0]?.request_no ?? null;
    if (!requestNo) {
      outcomes.push({ ...item, requestNo, ok: false, message: "Not found." });
      continue;
    }
    try {
      const result = await mutate(item.requestId, actor, (request, definition, directory, { snapshot }) => {
        const task = request.state.tasks.find((candidate) => candidate.id === item.taskKey);
        if (!task || task.status !== "PENDING" || task.round !== request.state.round) throw new EngineError("INVALID_REASSIGN", "No longer waiting.");
        if (!["IN_PROGRESS", "ON_HOLD"].includes(request.state.status)) throw new EngineError("INVALID_REASSIGN", "The request isn't open for approval.");
        if (task.approverId === toUserId) throw new EngineError("INVALID_REASSIGN", "Already with that person.");
        if (request.requesterId === toUserId) throw new EngineError("INVALID_REASSIGN", "That person raised the request.");
        const node = definition.nodes.find((candidate) => candidate.id === task.nodeId);
        const work = node?.kind === "APPROVAL" && node.mode === "WORK";
        const target = snapshot.users.find((user) => user.id === toUserId);
        if (!target || !target.active || target.isBreakGlass) throw new EngineError("INVALID_REASSIGN", "Choose an active person.");
        if (!work && target.approver === false) throw new EngineError("INVALID_REASSIGN", "That person can't approve (Manager and above).");
        return reassignTask(request.state, { taskId: task.id, toUserId, actorId: actor.id, reason: why }, context(request), directory);
      });
      outcomes.push({ ...item, requestNo, ok: result.ok, message: result.ok ? "Moved." : result.message });
    } catch (error) {
      logError("bulk reassign item failed", error, { requestId: item.requestId });
      outcomes.push({ ...item, requestNo, ok: false, message: "Something went wrong with this one. Try it on its own." });
    }
  }
  await recordAudit({ actorUserId: actor.id, action: "APPROVALS_BULK_REASSIGNED", entityType: "USER", entityId: toUserId, metadata: { moved: outcomes.filter((outcome) => outcome.ok).length, failed: outcomes.filter((outcome) => !outcome.ok).length } });
  return { ok: true, value: outcomes };
}

export async function countPendingTasks(userId: number): Promise<number> {
  const [rows] = await getDbPool().query<(RowDataPacket & { total: number })[]>(
    `SELECT COUNT(*) AS total FROM approval_tasks t JOIN approval_requests r ON r.id = t.request_id
     WHERE t.approver_id = ? AND t.status = 'PENDING' AND r.status IN ('IN_PROGRESS', 'ON_HOLD') AND r.deleted_at IS NULL`,
    [userId],
  );
  return Number(rows[0]?.total ?? 0);
}

// ---- withdraw and reopen (F-17, F-29, D-066) ---------------------------------------
export function withdrawRequest(input: { requestId: number; reason?: string }, actor: Actor) {
  return mutate(input.requestId, actor, (request) => {
    if (request.requesterId !== actor.id) throw new ServiceError("NOT_AUTHORISED", "Only the person who raised the request can withdraw it.");
    return withdraw(request.state, { actorId: actor.id, reason: input.reason });
  });
}

export function reopenRequest(input: { requestId: number; reason: string }, actor: Actor) {
  return mutate(input.requestId, actor, (request, definition, directory) => {
    if (!actor.roles.includes("SUPER_ADMIN")) throw new ServiceError("NOT_AUTHORISED", "Only the Super Admin can reopen an approved request.");
    return reopen(definition, request.state, { actorId: actor.id, reason: input.reason }, context(request), directory);
  });
}

// ---- Super Admin logged override (v1.94.0, D-457) ---------------------------------
// Owner (27 Nov 2026): "Super Admin can edit any field, change/skip/add
// approvers at any level, reopen, or force a status; each change needs a
// reason, is shown in the item's timeline as 'Changed by Super Admin', and
// notifies the people involved. Approvals already given stay on record."
// Every change is one locked, version-checked transaction (mutate): the
// SUPER_ADMIN_OVERRIDE event first, then the engine's own events, all
// append-only. Nobody overrides their own request (the engine refuses it), and
// nobody is made an approver of their own request.
export type RequestOverride =
  | { action: "EDIT_FIELDS"; title?: string; fields: Record<string, string | undefined> }
  | { action: "CHANGE_APPROVER"; taskKey: string; toUserId: number }
  | { action: "ADD_APPROVER"; nodeId: string; userId: number }
  | { action: "SKIP_STEP"; nodeId: string }
  | { action: "FORCE_STATUS"; status: "APPROVED" | "REJECTED" | "CANCELLED" }
  | { action: "REOPEN" }
  // v1.121.0 (D-714): back to a step the request reached; a new round from there.
  | { action: "ROLLBACK_TO_STEP"; nodeId: string }
  // v1.121.0 (D-715): undo the last decision; taskKey = the one the page showed.
  | { action: "UNDO_DECISION"; taskKey?: string }
  // v1.124.0 (D-736..D-739): a new approval step on this request's own route.
  | { action: "ADD_STEP"; label: string; userIds: number[]; completion: "ALL" | "ANY_ONE"; position: "BEFORE" | "AFTER"; anchorNodeId: string }
  // v1.125.0 (D-743..D-751): the rest of the set.
  | { action: "REMOVE_STEP"; nodeId: string }
  | { action: "RENAME_STEP"; nodeId: string; label: string }
  | { action: "CHANGE_RULE"; nodeId: string; completion: "ALL" | "ANY_ONE" | "ANY_N"; n?: number }
  | { action: "MOVE_STEP"; nodeId: string; direction: "EARLIER" | "LATER" }
  | { action: "REMOVE_APPROVER"; nodeId: string; userId: number }
  | { action: "SET_STEP_DUE"; nodeId: string; dueOn: string }
  // v1.127.0 (D-766): when the requester should respond by (India "YYYY-MM-DDTHH:mm"); the "Make changes" task's due follows.
  | { action: "SET_RESPOND_BY"; respondBy: string }
  | { action: "CHANGE_REQUESTER"; userId: number }
  // v1.132.0 (D-866): this request's own Approval resumption behaviour (what its next resubmit does).
  | { action: "SET_RESUMPTION"; policy: ResubmitPolicy }
  | { action: "ADD_ATTACHMENT"; files: PreparedFile[] }
  | { action: "REMOVE_ATTACHMENT"; attachmentId: number }
  | { action: "HOLD" }
  | { action: "RESUME" }
  | { action: "RESTORE_TO_PROGRESS" }
  | { action: "ADD_WATCHER"; userIds: number[] }
  | { action: "REMOVE_WATCHER"; userId: number }
  | { action: "HIDE_COMMENT"; commentId: number };

const pendingApproverIds = (state: { tasks: readonly { status: string; approverId: number }[] }) => [...new Set(state.tasks.filter((task) => task.status === "PENDING").map((task) => task.approverId))];
const OWN_REQUEST = "You can't override a request you raised yourself. Ask another Super Admin.";
// v1.124.0 (D-736): ids for a step and connection Super Admin adds (unique within the route).
let routeSeq = 0;
const routeId = (prefix: string) => `${prefix}${Date.now().toString(36)}${(routeSeq++ % 1296).toString(36)}`.slice(0, 30);
const ruleText = (rule: { type: string; n?: number }) => (rule.type === "ALL" ? "all must approve" : rule.type === "ANY_ONE" ? "any one of them" : `any ${rule.n} of them`);
const dayText = (day: string) => formatDate(new Date(`${day}T12:00:00+05:30`));
// Actions whose own event tells people (the generic "Changed by Super Admin" message names nobody extra).
const ROLLING: ReadonlySet<string> = new Set(["ROLLBACK_TO_STEP", "UNDO_DECISION", "RESTORE_TO_PROGRESS"]);

export async function overrideRequest(requestId: number, input: RequestOverride & { reason: string; expectedStateVersion?: number | null }, actor: Actor): Promise<Result<{ status: string }>> {
  if (!actor.roles.includes("SUPER_ADMIN")) return { ok: false, code: "NOT_FOUND", message: "Not found." };
  const reason = input.reason.trim();
  if (reason.length < 5) return { ok: false, code: "COMMENT_REQUIRED", message: "Give a reason of at least 5 characters.", fieldErrors: { reason: "Give a reason of at least 5 characters." } };
  if (reason.length > 500) return { ok: false, code: "COMMENT_TOO_LONG", message: "Keep the reason under 500 characters." };
  const lookups = input.action === "EDIT_FIELDS" ? await loadFieldLookups() : undefined;
  // Read before the lock (the step itself is synchronous): names for the
  // timeline sentence, and what the page pointed at; all checked again under the lock.
  const seen = await findRequest(requestId);
  if (!seen) return { ok: false, code: "NOT_FOUND", message: "Request not found." };
  const watchers = input.action === "ADD_WATCHER" || input.action === "REMOVE_WATCHER" ? await activeWatcherIds(requestId) : [];
  const file = input.action === "REMOVE_ATTACHMENT" ? await findLiveAttachment(requestId, input.attachmentId) : null;
  if (input.action === "REMOVE_ATTACHMENT" && !file) return { ok: false, code: "NOT_FOUND", message: "That file is no longer on the request. Reload the page." };
  const comment = input.action === "HIDE_COMMENT" ? await findVisibleComment(requestId, input.commentId) : null;
  if (input.action === "HIDE_COMMENT" && !comment) return { ok: false, code: "NOT_FOUND", message: "That comment is no longer shown. Reload the page." };
  const hashed = input.action === "ADD_ATTACHMENT" ? hashFiles(input.files) : [];
  if (input.action === "ADD_ATTACHMENT" && hashed.length === 0) return { ok: false, code: "INVALID_ACTION", message: "Choose at least one file." };
  const dueKeys = input.action === "SET_STEP_DUE" ? seen.state.tasks.filter((task) => task.nodeId === input.nodeId && task.round === seen.state.round && task.status === "PENDING").map((task) => task.id) : [];
  const dueBefore = input.action === "SET_STEP_DUE" ? await stepDue(requestId, dueKeys) : null;
  const respondByBefore = input.action === "SET_RESPOND_BY" && seen.state.changesRequested ? await respondByOf(seen.state.changesRequested) : null;
  const names = await userNames([
    ...seen.state.tasks.flatMap((task) => [task.approverId, ...(task.decidedBy ? [task.decidedBy] : [])]),
    seen.requesterId,
    ...("toUserId" in input ? [input.toUserId] : []),
    ...("userId" in input ? [input.userId] : []),
    ...("userIds" in input ? input.userIds : []),
    ...(comment ? [comment.authorId] : []),
  ]);
  let newTitle: string | null = null;
  // Work in the same transaction after the state is saved (rows other than the request's state).
  const post: ((connection: PoolConnection) => Promise<void>)[] = [];
  let auditExtra: Record<string, unknown> = {};
  const written: string[] = [];
  const result = await mutate(
    requestId,
    actor,
    (request, definition, directory, { version, snapshot }) => {
      // Stale-page protection: the request as the panel showed it.
      if (input.expectedStateVersion != null && input.expectedStateVersion !== request.stateVersion) throw new ServiceError("CONFLICT", "Someone else just changed this request. Reload and try again.");
      if (request.requesterId === actor.id) throw new ServiceError("NOT_AUTHORISED", OWN_REQUEST);
      const ctx = context(request);
      const nameOf = (id: number) => names.get(id) ?? `#${id}`;
      const labelOf = (nodeId: string) => definition.nodes.find((node) => node.id === nodeId)?.label ?? nodeId;
      const before = pendingApproverIds(request.state);
      let result: EngineResult & { formData?: Record<string, unknown>; definition?: WorkflowDefinition };
      let summary: string;
      let extra: { before?: Record<string, unknown>; after?: Record<string, unknown> } = {};
      // Who else hears "Changed by Super Admin" (beyond the requester and the approvers waiting before / after).
      let alsoTell: number[] = [];
      const unchanged = (): EngineResult => ({ state: request.state, events: [] });
      const person = (userId: number, what: string) => {
        const target = snapshot.users.find((user) => user.id === userId);
        if (!userId || !target || !target.active || target.isBreakGlass) throw new EngineError("INVALID_ACTION", `Choose an active person${what}.`);
        return target;
      };
      if (input.action === "EDIT_FIELDS") {
        const raw: Record<string, string | undefined> = {};
        for (const field of version.form) {
          const current = request.formData[field.key];
          raw[field.key] = current === undefined || current === null ? "" : typeof current === "object" ? JSON.stringify(current) : String(current);
        }
        // Only values that really changed are parsed again (the rest stay exactly as stored).
        const edited = Object.entries(input.fields).filter(([key, value]) => version.form.some((field) => field.key === key && field.type !== "ATTACHMENT") && raw[key] !== value);
        for (const [key, value] of edited) raw[key] = value;
        const parsed = edited.length ? parseFormSubmission(version.form, raw, activeIds(snapshot), lookups) : ({ ok: true, data: request.formData } as const);
        if (!parsed.ok) throw new FormError(parsed.errors);
        const keys = edited.length ? changedKeys(request.formData, parsed.data) : [];
        const title = input.title === undefined ? request.title : input.title.trim();
        if (title.length < 3 || title.length > 200) throw new FormError({ title: "Give a title of 3 to 200 characters." });
        if (!keys.length && title === request.title) throw new ServiceError("NO_CHANGE", "Nothing was changed.");
        newTitle = title !== request.title ? title : null;
        const labels = keys.map((key) => version.form.find((field) => field.key === key)?.label ?? key);
        summary = `edited ${[...(newTitle ? ["the title"] : []), ...labels].join(", ")} (the route is not re-run)`;
        extra = {
          before: Object.fromEntries([...(newTitle ? [["title", request.title] as const] : []), ...keys.map((key) => [key, request.formData[key] ?? null] as const)]),
          after: Object.fromEntries([...(newTitle ? [["title", title] as const] : []), ...keys.map((key) => [key, parsed.data[key] ?? null] as const)]),
        };
        result = { state: request.state, events: [], formData: keys.length ? parsed.data : undefined };
      } else if (input.action === "CHANGE_APPROVER") {
        const task = request.state.tasks.find((candidate) => candidate.id === input.taskKey);
        if (!task || task.status !== "PENDING") throw new EngineError("INVALID_REASSIGN", "This approval is no longer waiting. Reload the page.");
        const node = definition.nodes.find((candidate) => candidate.id === task.nodeId);
        const work = node?.kind === "APPROVAL" && node.mode === "WORK";
        const target = snapshot.users.find((user) => user.id === input.toUserId);
        if (!target || !target.active || target.isBreakGlass) throw new EngineError("INVALID_REASSIGN", "Choose an active person.");
        if (!work && target.approver === false) throw new EngineError("INVALID_REASSIGN", "Choose someone who can approve (Manager and above).");
        summary = `changed the approver of "${labelOf(task.nodeId)}" from ${nameOf(task.approverId)} to ${nameOf(input.toUserId)}`;
        result = reassignTask(request.state, { taskId: task.id, toUserId: input.toUserId, actorId: actor.id, reason }, ctx, directory);
      } else if (input.action === "ADD_APPROVER") {
        const node = definition.nodes.find((candidate) => candidate.id === input.nodeId);
        const work = node?.kind === "APPROVAL" && node.mode === "WORK";
        const target = snapshot.users.find((user) => user.id === input.userId);
        if (!input.userId) throw new EngineError("INVALID_ACTION", "Choose the person to add.");
        if (!target || !target.active || target.isBreakGlass) throw new EngineError("INVALID_ACTION", "Choose an active person.");
        if (!work && target.approver === false) throw new EngineError("INVALID_ACTION", "Choose someone who can approve (Manager and above).");
        summary = `added ${nameOf(input.userId)} as an approver of "${labelOf(input.nodeId)}"`;
        result = overrideAddApprover(definition, request.state, { nodeId: input.nodeId, userId: input.userId, actorId: actor.id }, ctx, directory);
      } else if (input.action === "ADD_STEP") {
        // D-739: approvers are approver-eligible, active, never the requester.
        for (const userId of new Set(input.userIds)) {
          const target = snapshot.users.find((user) => user.id === userId);
          if (!target || !target.active || target.isBreakGlass) throw new EngineError("INVALID_ACTION", "Choose active people.");
          if (target.approver === false) throw new EngineError("INVALID_ACTION", `${nameOf(userId)} can't approve (Manager and above). Choose someone who can.`);
        }
        const added = overrideAddStep(
          definition,
          request.state,
          { newNodeId: routeId("sa"), edgeId: routeId("se"), label: input.label, approverIds: input.userIds, completion: input.completion, position: input.position, anchorNodeId: input.anchorNodeId, actorId: actor.id, reason },
          ctx,
          directory,
        );
        const event = added.events.find((item) => item.type === "STEP_ADDED");
        const how = input.completion === "ANY_ONE" ? "any one of them approves" : "all of them approve";
        const people = [...new Set(input.userIds)].map(nameOf).join(", ");
        const label = event?.type === "STEP_ADDED" ? event.label : input.label.trim();
        summary =
          input.position === "AFTER"
            ? `added the step "${label}" after "${labelOf(input.anchorNodeId)}" (approvers: ${people}; ${how})`
            : event?.type === "STEP_ADDED" && event.waitingNow
              ? `added the step "${label}" before "${labelOf(input.anchorNodeId)}", which was waiting: it now waits for "${label}" (approvers: ${people}; ${how}), then asks its approvers again`
              : `added the step "${label}" before "${labelOf(input.anchorNodeId)}" (approvers: ${people}; ${how})`;
        extra = { after: { step: added.definition.nodes.find((node) => node.id === event?.nodeId) ?? null, position: input.position, anchor: input.anchorNodeId } };
        auditExtra = { step: input.label.trim(), position: input.position, anchorNodeId: input.anchorNodeId, approverIds: [...new Set(input.userIds)], completion: input.completion };
        result = added;
      } else if (input.action === "REMOVE_STEP") {
        // D-743: it leaves this request's route (unlike a skip).
        const removed = overrideRemoveStep(definition, request.state, { nodeId: input.nodeId, actorId: actor.id, reason }, ctx, directory);
        const event = removed.events.find((item) => item.type === "STEP_REMOVED");
        const waiting = event?.type === "STEP_REMOVED" && (event.wasStatus === "ACTIVE" || event.wasStatus === "BLOCKED");
        summary = `removed the step "${labelOf(input.nodeId)}" from this request's route${waiting ? " (it was waiting: its open approvals were withdrawn and the request moved on; decisions given on it stay on record)" : ""}`;
        extra = { before: { step: definition.nodes.find((node) => node.id === input.nodeId) ?? null } };
        if (event?.type === "STEP_REMOVED") alsoTell = event.withdrawnApproverIds;
        auditExtra = { step: input.nodeId, label: labelOf(input.nodeId) };
        result = removed;
      } else if (input.action === "RENAME_STEP") {
        const renamed = overrideRenameStep(definition, request.state, { nodeId: input.nodeId, label: input.label, actorId: actor.id, reason }, ctx);
        const event = renamed.events[0];
        const to = event?.type === "STEP_RENAMED" ? event.to : input.label.trim();
        summary = `renamed the step "${labelOf(input.nodeId)}" to "${to}"`;
        extra = { before: { label: labelOf(input.nodeId) }, after: { label: to } };
        auditExtra = { step: input.nodeId, from: labelOf(input.nodeId), to };
        post.push((connection) => renameStepTasks(request.id, input.nodeId, to, connection));
        result = renamed;
      } else if (input.action === "CHANGE_RULE") {
        const node = definition.nodes.find((candidate) => candidate.id === input.nodeId);
        const from = node?.kind === "APPROVAL" ? node.completion : { type: "ALL" as const };
        const to = input.completion === "ANY_N" ? { type: "ANY_N" as const, n: input.n ?? 0 } : { type: input.completion };
        const changed = overrideChangeRule(definition, request.state, { nodeId: input.nodeId, completion: to, actorId: actor.id, reason }, ctx, directory);
        const event = changed.events.find((item) => item.type === "STEP_RULE_CHANGED");
        summary = `changed how "${labelOf(input.nodeId)}" decides from ${ruleText(from)} to ${ruleText(to)}${event?.type === "STEP_RULE_CHANGED" && event.completedNow ? " (the approvals already given meet it, so the step is complete)" : ""}`;
        extra = { before: { completion: from }, after: { completion: to } };
        auditExtra = { step: input.nodeId, from, to };
        result = changed;
      } else if (input.action === "MOVE_STEP") {
        const moved = overrideMoveStep(definition, request.state, { nodeId: input.nodeId, direction: input.direction, actorId: actor.id, reason }, ctx, directory);
        const event = moved.events.find((item) => item.type === "STEP_MOVED");
        const other = event?.type === "STEP_MOVED" ? labelOf(event.otherNodeId) : "";
        summary = `moved the step "${labelOf(input.nodeId)}" ${input.direction === "EARLIER" ? "before" : "after"} "${other}"${event?.type === "STEP_MOVED" && event.withdrawnTaskIds.length ? ` ("${other}" waits now; the moved step asks its approvers again when it is reached)` : ""}`;
        if (event?.type === "STEP_MOVED") alsoTell = event.withdrawnApproverIds;
        auditExtra = { step: input.nodeId, direction: input.direction, other: event?.type === "STEP_MOVED" ? event.otherNodeId : null };
        result = moved;
      } else if (input.action === "REMOVE_APPROVER") {
        const removed = overrideRemoveApprover(definition, request.state, { nodeId: input.nodeId, userId: input.userId, actorId: actor.id, reason }, ctx, directory);
        const event = removed.events.find((item) => item.type === "APPROVER_REMOVED");
        summary = `removed ${nameOf(input.userId)} as an approver of "${labelOf(input.nodeId)}"${event?.type === "APPROVER_REMOVED" && event.completedStep ? " (the people left had already approved, so the step is complete)" : ""}`;
        alsoTell = [input.userId];
        auditExtra = { step: input.nodeId, userId: input.userId };
        result = removed;
      } else if (input.action === "SET_STEP_DUE") {
        // D-747: the open approvals of the step waiting now.
        const node = definition.nodes.find((candidate) => candidate.id === input.nodeId);
        const keys = request.state.tasks.filter((task) => task.nodeId === input.nodeId && task.round === request.state.round && task.status === "PENDING").map((task) => task.id);
        if (!node || node.kind !== "APPROVAL" || request.state.nodes[input.nodeId]?.status !== "ACTIVE" || keys.length === 0) throw new EngineError("INVALID_ACTION", "Only a step waiting now has a due date to change. Reload the page.");
        if (!["IN_PROGRESS", "ON_HOLD"].includes(request.state.status)) throw new EngineError("NOT_IN_PROGRESS", "Only an open request's due dates can change.");
        const bad = checkDueDay(input.dueOn);
        if (bad) throw new FormError({ dueOn: bad }, bad);
        summary = `set the due date of "${node.label}" to ${dayText(input.dueOn)}${dueBefore ? ` (was ${formatDate(dueBefore)})` : ""}`;
        extra = { before: { due_at: dueBefore ? dueBefore.toISOString() : null }, after: { due_on: input.dueOn } };
        alsoTell = [...new Set(request.state.tasks.filter((task) => keys.includes(task.id)).map((task) => task.approverId))];
        auditExtra = { step: input.nodeId, dueOn: input.dueOn };
        post.push((connection) => setStepDue(request.id, keys, input.dueOn, connection));
        result = unchanged();
      } else if (input.action === "SET_RESPOND_BY") {
        if (request.state.status !== "CHANGES_REQUIRED" || !request.state.changesRequested) throw new EngineError("INVALID_ACTION", "Only a request waiting for the requester's changes has a respond-by. Reload the page.");
        const at = parseIndiaLocal(input.respondBy);
        const bad = respondByProblem(at, new Date());
        if (bad) throw new FormError({ respondBy: bad }, bad);
        summary = `set the respond-by to ${respondByText(at!)}${respondByBefore ? ` (was ${respondByText(respondByBefore)})` : ""}`;
        extra = { before: { respond_by: respondByBefore ? toIndiaLocal(respondByBefore) : null }, after: { respond_by: input.respondBy } };
        auditExtra = { respondBy: at!.toISOString() };
        const state = structuredClone(request.state);
        state.changesRequested = { ...state.changesRequested!, respondBy: at!.toISOString() };
        delete state.changesRequested.respondByDefault;
        result = { state, events: [] };
      } else if (input.action === "CHANGE_REQUESTER") {
        // D-750: never someone on a step not decided yet, never someone with a standing approval on it (no self-approval).
        person(input.userId, " as the requester");
        if (input.userId === request.requesterId) throw new EngineError("INVALID_ACTION", "They already raised this request.");
        if (input.userId === actor.id) throw new EngineError("INVALID_ACTION", "You can't make yourself the requester (nobody overrides their own request).");
        const approvalNode = (nodeId: string) => definition.nodes.some((node) => node.id === nodeId && node.kind === "APPROVAL" && node.mode !== "WORK");
        const pendingThere = request.state.tasks.some((task) => task.status === "PENDING" && (task.approverId === input.userId) && approvalNode(task.nodeId));
        const namedLater = definition.nodes.some((node) => node.kind === "APPROVAL" && node.mode !== "WORK" && ["WAITING", "ACTIVE", "BLOCKED"].includes(request.state.nodes[node.id]?.status ?? "WAITING") && node.approvers.some((source) => source.type === "USER" && source.userId === input.userId));
        if (pendingThere || namedLater) throw new EngineError("INVALID_ACTION", `${nameOf(input.userId)} is an approver on a step not decided yet. Change that approver first: nobody approves their own request.`);
        const approvedIt = request.state.tasks.some((task) => task.status === "APPROVED" && !task.rolledBack && (task.decidedBy === input.userId || task.approverId === input.userId) && approvalNode(task.nodeId));
        if (approvedIt) throw new EngineError("INVALID_ACTION", `${nameOf(input.userId)} already approved this request. Roll that approval back first: nobody approves their own request.`);
        summary = `changed the requester from ${nameOf(request.requesterId)} to ${nameOf(input.userId)}`;
        extra = { before: { requesterId: request.requesterId }, after: { requesterId: input.userId } };
        alsoTell = [input.userId];
        auditExtra = { from: request.requesterId, to: input.userId };
        post.push((connection) => changeRequester(request.id, request.requesterId, input.userId, connection));
        result = unchanged();
      } else if (input.action === "SET_RESUMPTION") {
        if (!isResubmitPolicy(input.policy)) throw new FormError({ policy: "Choose the Approval resumption behaviour." }, "Choose the Approval resumption behaviour.");
        if (!["IN_PROGRESS", "ON_HOLD", "CHANGES_REQUIRED"].includes(request.state.status)) throw new EngineError("INVALID_ACTION", "Only an open request's resumption behaviour can change.");
        if (input.policy === request.resubmitPolicy) throw new ServiceError("NO_CHANGE", "This request already uses that behaviour.");
        const words = (policy: ResubmitPolicy) => (policy === "BEGINNING" ? "restart from the first approver" : "resume from the requesting approver");
        summary = `changed what happens after a resubmit on this request from "${words(request.resubmitPolicy)}" to "${words(input.policy)}"`;
        extra = { before: { resubmit_policy: request.resubmitPolicy }, after: { resubmit_policy: input.policy } };
        auditExtra = { from: request.resubmitPolicy, to: input.policy };
        const policy = input.policy;
        post.push(async (connection) => {
          await connection.query("UPDATE approval_requests SET resubmit_policy = ? WHERE id = ?", [policy, request.id]);
        });
        result = unchanged();
      } else if (input.action === "ADD_ATTACHMENT") {
        summary = `added ${hashed.length === 1 ? "the file" : "the files"} ${hashed.map((item) => item.name).join(", ")}`;
        extra = { after: { files: hashed.map((item) => ({ name: item.name, sha256: item.sha256, size: item.bytes.length })) } };
        auditExtra = { names: hashed.map((item) => item.name), sha256: hashed.map((item) => item.sha256) };
        post.push(async (connection) => {
          await storeFiles(request.id, request.round, hashed, actor.id, connection, written);
        });
        result = unchanged();
      } else if (input.action === "REMOVE_ATTACHMENT") {
        summary = `removed the file ${file!.name} (hidden; kept in storage and on record)`;
        extra = { before: { attachmentId: file!.id, name: file!.name } };
        alsoTell = [file!.uploadedBy];
        auditExtra = { attachmentId: file!.id, name: file!.name, sha256: file!.sha256 };
        post.push((connection) => removeFile(request.id, file!.id, actor.id, reason, connection));
        result = unchanged();
      } else if (input.action === "HOLD") {
        summary = "put it on hold (nothing new starts waiting until it is resumed)";
        result = overrideHold(request.state, { actorId: actor.id, reason }, ctx);
      } else if (input.action === "RESUME") {
        summary = request.state.hold?.kind === "INFO" ? "resumed it (the question to the requester is closed)" : "resumed it";
        result = overrideResume(request.state, { actorId: actor.id }, ctx, directory);
      } else if (input.action === "RESTORE_TO_PROGRESS") {
        // D-749: a cancelled or rejected request back in progress, from where it stopped (a rollback).
        const target = restoreTarget(definition, request.state);
        if (!target) throw new EngineError("INVALID_ACTION", request.state.status === "CANCELLED" || request.state.status === "REJECTED" ? "It stopped before any step was reached. Reopen it from the first step instead." : "Only a cancelled or rejected request can be restored.");
        result = overrideRollback(definition, request.state, { nodeId: target.nodeId, actorId: actor.id, reason }, ctx, directory);
        summary = `restored it to in progress from "${target.label}" (round ${result.state.round}; earlier decisions stay on record)`;
        extra = { before: { status: request.state.status }, after: { status: result.state.status, step: target.nodeId } };
        auditExtra = { step: target.nodeId, from: request.state.status };
      } else if (input.action === "ADD_WATCHER") {
        const ids = [...new Set(input.userIds)];
        if (ids.length === 0) throw new EngineError("INVALID_ACTION", "Choose at least one person.");
        for (const id of ids) {
          person(id, "");
          if (id === request.requesterId) throw new EngineError("INVALID_ACTION", `${nameOf(id)} raised the request.`);
        }
        const fresh = ids.filter((id) => !watchers.includes(id));
        if (fresh.length === 0) throw new ServiceError("NO_CHANGE", "They already follow this request.");
        summary = `added ${fresh.map(nameOf).join(", ")} as ${fresh.length === 1 ? "a watcher" : "watchers"} (they see it, comment and are told how it goes; they never approve)`;
        alsoTell = fresh;
        auditExtra = { userIds: fresh };
        post.push(async (connection) => {
          await addWatchers(request.id, fresh, actor.id, connection);
        });
        result = unchanged();
      } else if (input.action === "REMOVE_WATCHER") {
        if (!watchers.includes(input.userId)) throw new EngineError("INVALID_ACTION", "That person doesn't follow this request. Reload the page.");
        summary = `removed ${nameOf(input.userId)} as a watcher`;
        alsoTell = [input.userId];
        auditExtra = { userId: input.userId };
        post.push((connection) => removeWatcher(request.id, input.userId, actor.id, connection));
        result = unchanged();
      } else if (input.action === "HIDE_COMMENT") {
        summary = `hid a comment by ${nameOf(comment!.authorId)} (never deleted; Super Admin still sees it)`;
        alsoTell = [comment!.authorId];
        auditExtra = { commentId: comment!.id, authorId: comment!.authorId };
        post.push((connection) => hideComment(request.id, comment!.id, actor.id, reason, connection));
        result = unchanged();
      } else if (input.action === "SKIP_STEP") {
        summary = `skipped the step "${labelOf(input.nodeId)}"`;
        result = overrideSkipStep(definition, request.state, { nodeId: input.nodeId, actorId: actor.id }, ctx, directory);
      } else if (input.action === "FORCE_STATUS") {
        summary = `set the status to ${input.status === "APPROVED" ? "Approved" : input.status === "REJECTED" ? "Rejected" : "Cancelled"}`;
        result = overrideForceStatus(definition, request.state, { status: input.status, actorId: actor.id, reason }, ctx, directory);
      } else if (input.action === "ROLLBACK_TO_STEP") {
        result = overrideRollback(definition, request.state, { nodeId: input.nodeId, actorId: actor.id, reason }, ctx, directory);
        summary = `rolled it back to "${labelOf(input.nodeId)}" (round ${result.state.round}; earlier decisions stay on record, marked rolled back)`;
        extra = { before: { status: request.state.status, round: request.state.round }, after: { status: result.state.status, round: result.state.round, step: input.nodeId } };
      } else if (input.action === "UNDO_DECISION") {
        const last = lastDecision(request.state);
        result = overrideUndoDecision(definition, request.state, { actorId: actor.id, reason, ...(input.taskKey ? { taskId: input.taskKey } : {}) }, ctx, directory);
        const verb = last?.status === "APPROVED" ? (definition.nodes.find((node) => node.id === last.nodeId && node.kind === "APPROVAL" && node.mode === "WORK") ? "Marked done" : "Approved") : last?.status === "REJECTED" ? "Rejected" : "Sent back for changes";
        summary = last ? `undid ${nameOf(last.decidedBy ?? last.approverId)}'s decision (${verb}) at "${labelOf(last.nodeId)}"; they decide again` : "undid the last decision";
        extra = { before: { status: request.state.status, decision: last?.status ?? null, task: last?.id ?? null }, after: { status: result.state.status } };
      } else {
        summary = "reopened it from the first step (a new round; earlier decisions stay on record)";
        result = overrideReopen(definition, request.state, { actorId: actor.id, reason }, ctx, directory);
      }
      // v1.121.0 (D-717): a rollback / undo / restore tells people through its own
      // event (who is told what differs), so the generic message names nobody.
      const rolling = ROLLING.has(input.action);
      // v1.124.0 (D-741): an added step tells the requester (this message) and the
      // approvers it withdrew; its new approvers get the usual "Approval needed".
      const added = result.events.find((event) => event.type === "STEP_ADDED");
      const askedNow = new Set(result.events.flatMap((event) => (event.type === "TASK_CREATED" ? [event.approverId] : [])));
      // v1.125.0 (D-752): a change that makes a step wait for people tells them with
      // the usual "Approval needed" only; the others hear "Changed by Super Admin".
      const notifyIds = rolling
        ? []
        : added?.type === "STEP_ADDED"
          ? added.withdrawnApproverIds.filter((id) => !askedNow.has(id))
          : [...new Set([...before, ...pendingApproverIds(result.state), ...alsoTell])].filter((id) => !askedNow.has(id));
      const override: EngineEvent = { type: "SUPER_ADMIN_OVERRIDE", actorId: actor.id, action: input.action, reason, summary, notifyIds, ...extra };
      return { ...result, events: [override, ...result.events] };
    },
    {
      afterSave: async (request, connection) => {
        if (newTitle) await connection.query("UPDATE approval_requests SET title = ? WHERE id = ?", [newTitle, request.id]);
        for (const work of post) await work(connection);
        await recordAudit({ actorUserId: actor.id, action: "REQUEST_SUPER_ADMIN_OVERRIDE", entityType: "REQUEST", entityId: request.id, metadata: { requestNo: request.requestNo, override: input.action, reason, ...auditExtra } }, connection);
      },
    },
  );
  if (!result.ok) await dropWritten(written);
  return result;
}
