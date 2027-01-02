import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { createWorkflow, publishVersion, setWorkflowResubmitPolicy, submitRequest } from "@/server/approvals/service";
import { isResubmitPolicy, type ResubmitPolicy } from "@/lib/approvals/resumption";
import type { WorkflowDefinition } from "@/server/engine";
import type { FormField } from "@/server/forms/fields";
import { can } from "@/server/assets/permissions";
import { syncAssetApproval, type LinkKind } from "@/server/assets/approval-sync";
import type { AssetActor } from "@/server/assets/context";

// v1.128.0 (D-783, owner: "use the approval engine ... create workflow
// templates, don't build a new approval system"): transfers, retirements,
// write-offs, disposals and depreciation periods are approved by ordinary
// PREDEFINED approval types in the CMS engine. IT Assets creates them once
// (IT Assets -> Settings -> Set up approval types) with a sensible default
// route; IT can change each route freely in Admin -> Workflows like any other
// type (any number of levels, any approvers). The asset side waits for the
// request's outcome (approval-sync.ts) and is applied exactly once.

export const APPROVAL_TYPES: Record<LinkKind, { code: string; name: string; prefix: string; description: string; route: { label: string; role: string }[] }> = {
  TRANSFER: { code: "ASSET_TRANSFER", name: "IT asset transfer", prefix: "AST", description: "Raised from IT Assets when an asset moves to another person, department or location.", route: [{ label: "IT Assets admin", role: "ASSET_IT_ADMIN" }] },
  RETIRE: { code: "ASSET_RETIRE", name: "IT asset retirement", prefix: "ASR", description: "Raised from IT Assets to take an asset out of service.", route: [{ label: "Management", role: "ASSET_MANAGEMENT" }] },
  WRITE_OFF: { code: "ASSET_WRITE_OFF", name: "IT asset write-off", prefix: "ASW", description: "Raised from IT Assets to write off a missing asset.", route: [{ label: "Finance", role: "ASSET_FINANCE" }, { label: "Management", role: "ASSET_MANAGEMENT" }] },
  DISPOSE: { code: "ASSET_DISPOSE", name: "IT asset disposal", prefix: "ASD", description: "Raised from IT Assets to dispose of a retired asset (sale, scrap, donation, buy-back, e-waste).", route: [{ label: "Finance", role: "ASSET_FINANCE" }, { label: "Management", role: "ASSET_MANAGEMENT" }] },
  DEPRECIATION: { code: "ASSET_DEPRECIATION", name: "IT asset depreciation period", prefix: "ASP", description: "Raised from IT Assets by Finance to approve and lock a month's book depreciation.", route: [{ label: "Management", role: "ASSET_MANAGEMENT" }] },
};

const FORM: FormField[] = [
  { key: "asset", label: "Asset(s) / period", type: "TEXT", required: true },
  { key: "details", label: "Details", type: "LONG_TEXT", required: true },
  { key: "amount", label: "Amount (₹, if any)", type: "NUMBER", required: false },
  { key: "link", label: "Open in IT Assets", type: "TEXT", required: false },
];

function defaultRoute(steps: { label: string; role: string }[]): WorkflowDefinition {
  const nodes: WorkflowDefinition["nodes"] = [{ id: "start", kind: "START", label: "Start" }];
  const edges: WorkflowDefinition["edges"] = [];
  let previous = "start";
  steps.forEach((step, index) => {
    const id = `level${index + 1}`;
    nodes.push({ id, kind: "APPROVAL", label: step.label, approvers: [{ type: "ROLE", roleCode: step.role }], completion: { type: "ANY_ONE" } });
    edges.push({ id: `e${index + 1}`, from: previous, to: id });
    previous = id;
  });
  nodes.push({ id: "end", kind: "END", label: "End" });
  edges.push({ id: `e${steps.length + 1}`, from: previous, to: "end" });
  return { nodes, edges };
}

export async function workflowIdFor(kind: LinkKind): Promise<number | null> {
  const [rows] = await getDbPool().query<(RowDataPacket & { id: number })[]>(
    `SELECT d.id FROM workflow_definitions d WHERE d.code = ? AND d.active = TRUE
       AND EXISTS (SELECT 1 FROM workflow_versions v WHERE v.workflow_id = d.id AND v.status = 'PUBLISHED')`,
    [APPROVAL_TYPES[kind].code],
  );
  return rows[0]?.id ?? null;
}

export async function approvalTypesStatus(): Promise<{ kind: LinkKind; code: string; name: string; workflowId: number | null; resubmitPolicy: ResubmitPolicy }[]> {
  const kinds = Object.keys(APPROVAL_TYPES) as LinkKind[];
  return Promise.all(
    kinds.map(async (kind) => {
      const workflowId = await workflowIdFor(kind);
      // v1.132.0 (D-861): each type's Approval resumption behaviour.
      const [rows] = workflowId ? await getDbPool().query<(RowDataPacket & { resubmit_policy: string })[]>("SELECT resubmit_policy FROM workflow_definitions WHERE id = ?", [workflowId]) : [[]];
      const stored = rows[0]?.resubmit_policy;
      return { kind, code: APPROVAL_TYPES[kind].code, name: APPROVAL_TYPES[kind].name, workflowId, resubmitPolicy: isResubmitPolicy(stored) ? stored : ("BEGINNING" as const) };
    }),
  );
}

// v1.132.0 (D-861): the IT Assets admin sets each of the five types' Approval
// resumption behaviour (these are the module's approval types; IT's own
// screen for custom approvals is Admin -> Set-up -> Custom approval).
export async function setAssetTypeResumption(kind: unknown, policy: unknown, actor: AssetActor): Promise<{ ok: boolean; message: string }> {
  if (!can(actor, "manage_settings")) return { ok: false, message: "Not found." };
  if (typeof kind !== "string" || !(kind in APPROVAL_TYPES)) return { ok: false, message: "Approval type not found." };
  const workflowId = await workflowIdFor(kind as LinkKind);
  if (!workflowId) return { ok: false, message: "Set up this approval type first." };
  const engineActor = { id: actor.id, roles: [...actor.roles.filter((role) => role === "SUPER_ADMIN" || role === "IT_ADMIN" || role === "USER"), "IT_ADMIN"] as ("USER" | "IT_ADMIN" | "SUPER_ADMIN")[] };
  const result = await setWorkflowResubmitPolicy(workflowId, policy, engineActor);
  if (!result.ok) return { ok: false, message: result.message };
  const name = APPROVAL_TYPES[kind as LinkKind].name;
  return { ok: true, message: result.value.changed ? `${name}: saved. Requests submitted from now on follow it; requests already submitted keep their own.` : `${name}: no change.` };
}

// Creates and publishes whichever of the five types don't exist yet. The
// engine's createWorkflow needs an IT actor; an IT Assets admin (or the Super
// Admin) sets them up on the module's behalf (D-783), recorded in the audit log.
export async function setUpApprovalTypes(actor: AssetActor): Promise<{ ok: boolean; message: string; created: string[] }> {
  if (!can(actor, "manage_settings")) return { ok: false, message: "You can't set up approval types.", created: [] };
  const created: string[] = [];
  const engineActor = { id: actor.id, roles: [...actor.roles.filter((role) => role === "SUPER_ADMIN" || role === "IT_ADMIN" || role === "USER"), "IT_ADMIN"] as ("USER" | "IT_ADMIN" | "SUPER_ADMIN")[] };
  for (const kind of Object.keys(APPROVAL_TYPES) as LinkKind[]) {
    if (await workflowIdFor(kind)) continue;
    const type = APPROVAL_TYPES[kind];
    const [existing] = await getDbPool().query<(RowDataPacket & { id: number })[]>("SELECT id FROM workflow_definitions WHERE code = ?", [type.code]);
    if (existing[0]) return { ok: false, message: `An approval type with code ${type.code} exists but has no published version. Publish it in Admin -> Workflows.`, created };
    const made = await createWorkflow({ code: type.code, name: type.name, description: type.description, kind: "PREDEFINED", requestPrefix: type.prefix, definition: defaultRoute(type.route), form: FORM }, engineActor);
    if (!made.ok) return { ok: false, message: `${type.name}: ${made.message}`, created };
    const published = await publishVersion(made.value.versionId, engineActor);
    if (!published.ok) return { ok: false, message: `${type.name}: ${published.message}`, created };
    created.push(type.name);
  }
  await recordAudit({ actorUserId: actor.id, action: "ASSET_APPROVAL_TYPES_SET_UP", entityType: "ASSET_SETTINGS", entityId: null, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { created } });
  return { ok: true, message: created.length ? `Set up: ${created.join(", ")}.` : "All five approval types are already set up.", created };
}

const SOURCE_TABLE: Record<LinkKind, string> = { TRANSFER: "asset_transfers", RETIRE: "asset_retirements", WRITE_OFF: "asset_retirements", DISPOSE: "asset_disposals", DEPRECIATION: "asset_dep_periods" };

// Raises the approval request for an asset action already saved as pending,
// links it, and applies at once if the route finished without a decision.
// On failure the pending row is cancelled so it doesn't block the asset.
export async function raiseAssetApproval(
  kind: LinkKind,
  refId: number,
  request: { title: string; asset: string; details: string; amount?: string | null; path: string },
  actor: AssetActor,
): Promise<{ ok: true; requestId: number; requestNo: string } | { ok: false; message: string }> {
  const table = SOURCE_TABLE[kind];
  const cancel = async (reason: string) => {
    if (kind === "DEPRECIATION") await getDbPool().query(`UPDATE ${table} SET status = 'DRAFT' WHERE id = ? AND request_id IS NULL`, [refId]);
    else await getDbPool().query(`UPDATE ${table} SET status = 'CANCELLED'${kind === "DISPOSE" ? "" : ", failure_reason = ?"} WHERE id = ? AND request_id IS NULL`, kind === "DISPOSE" ? [refId] : [reason.slice(0, 500), refId]);
  };
  const workflowId = await workflowIdFor(kind);
  if (!workflowId) {
    await cancel("approval type not set up");
    return { ok: false, message: `The "${APPROVAL_TYPES[kind].name}" approval type isn't set up yet. Ask the IT Assets admin (IT Assets -> Settings -> Set up approval types).` };
  }
  const submitted = await submitRequest(
    {
      workflowId,
      title: request.title.slice(0, 200),
      fields: { asset: request.asset.slice(0, 200), details: request.details.slice(0, 2000), amount: request.amount ?? undefined, link: request.path },
      submissionKey: `asset-${kind.toLowerCase()}-${refId}`,
      acknowledged: true,
    },
    { id: actor.id, roles: actor.roles as never },
  );
  if (!submitted.ok) {
    await cancel(submitted.message);
    return { ok: false, message: `The approval request couldn't be raised: ${submitted.message}` };
  }
  const requestId = submitted.value.requestId;
  await withTransaction(async (conn) => {
    await conn.query("INSERT IGNORE INTO asset_approval_links (request_id, kind, ref_id) VALUES (?, ?, ?)", [requestId, kind, refId]);
    await conn.query(`UPDATE ${table} SET request_id = ? WHERE id = ? AND request_id IS NULL`, [requestId, refId]);
  });
  await withTransaction((conn) => syncAssetApproval(requestId, null, conn));
  return { ok: true, requestId, requestNo: submitted.value.requestNo };
}
