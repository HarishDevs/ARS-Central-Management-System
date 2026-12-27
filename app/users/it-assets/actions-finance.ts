"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/http/action-result";
import { assetActionActor } from "@/server/assets/context";
import type { AssetResult } from "@/server/assets/core";
import { can } from "@/server/assets/permissions";
import { findAssetIdByTag } from "@/lib/db/repositories/assets.repository";
import { approveReconciliation, cancelAudit, createAudit, lookupAuditAsset, recordAuditScan, resolveItem, startAudit, submitAudit, type ScanInput } from "@/server/assets/audits";
import { computePeriod, submitPeriod } from "@/server/assets/finance";
import { completeDisposal, requestDisposal, requestRetirement } from "@/server/assets/requests";

// v1.128.0 (spec §10, §12, §20): physical audits, depreciation periods,
// retire and dispose. Each action finds the signed-in person through
// assetActionActor (session, IT Assets switch, capability where one is
// needed); the services check the capability again, lock and do the work in
// one transaction. Unknown or forbidden ids answer "Not found."
const NOT_FOUND: ActionResult = { ok: false, message: "Not found." };

const text = (form: FormData, key: string): string => {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
};
const id = (form: FormData, key: string): number | null => {
  const value = text(form, key);
  return /^\d{1,10}$/.test(value) && Number(value) > 0 ? Number(value) : null;
};

function answer<T>(result: AssetResult<T>, success: (value: T) => string, data?: (value: T) => Record<string, unknown>): ActionResult {
  if (!result.ok) return { ok: false, message: result.code === "NOT_FOUND" ? result.message || "Not found." : result.message, ...(result.fieldErrors ? { fieldErrors: result.fieldErrors } : {}) };
  return { ok: true, message: result.message ?? success(result.value), ...(data ? { data: data(result.value) } : {}) };
}

// An Asset ID typed (or picked) in a form; a number posted as assetId wins.
async function assetFrom(form: FormData): Promise<number | null> {
  const direct = id(form, "assetId");
  if (direct) return direct;
  const tag = text(form, "assetTag");
  return tag ? findAssetIdByTag(tag) : null;
}

// ---- audits ----
export async function createAuditAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await assetActionActor("audit_manage");
  if (!actor) return NOT_FOUND;
  const result = await createAudit(
    { title: text(form, "title"), locationId: text(form, "locationId") || null, departmentId: text(form, "departmentId") || null, startsOn: text(form, "startsOn"), dueOn: text(form, "dueOn"), auditorIds: form.getAll("auditorIds").filter((value): value is string => typeof value === "string") },
    actor,
  );
  if (result.ok) revalidatePath("/users/it-assets/audits");
  return answer(result, (value) => `Audit ${value.auditNo} created.`, (value) => ({ auditId: value.auditId, redirected: true, to: `/users/it-assets/audits/${value.auditId}` }));
}

export async function startAuditAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await assetActionActor("audit_manage");
  const auditId = id(form, "auditId");
  if (!actor || !auditId) return NOT_FOUND;
  const result = await startAudit(auditId, actor);
  revalidatePath(`/users/it-assets/audits/${auditId}`);
  return answer(result, () => "Audit started.");
}

export async function cancelAuditAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await assetActionActor("audit_manage");
  const auditId = id(form, "auditId");
  if (!actor || !auditId) return NOT_FOUND;
  const result = await cancelAudit(auditId, text(form, "reason"), actor);
  revalidatePath(`/users/it-assets/audits/${auditId}`);
  return answer(result, () => "Audit cancelled.");
}

export async function submitAuditAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await assetActionActor();
  const auditId = id(form, "auditId");
  if (!actor || !auditId) return NOT_FOUND;
  const result = await submitAudit(auditId, actor);
  revalidatePath(`/users/it-assets/audits/${auditId}`);
  return answer(result, () => "Audit submitted.");
}

export async function resolveAuditItemAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await assetActionActor("audit_reconcile");
  const auditId = id(form, "auditId");
  const itemId = id(form, "itemId");
  if (!actor || !auditId || !itemId) return NOT_FOUND;
  const result = await resolveItem({ auditId, itemId, resolution: text(form, "resolution"), note: text(form, "note") || null }, actor);
  revalidatePath(`/users/it-assets/audits/${auditId}`);
  return answer(result, () => "Resolution recorded.");
}

export async function approveReconciliationAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await assetActionActor("audit_reconcile");
  const auditId = id(form, "auditId");
  if (!actor || !auditId) return NOT_FOUND;
  const result = await approveReconciliation(auditId, text(form, "note") || null, actor);
  revalidatePath(`/users/it-assets/audits/${auditId}`);
  return answer(result, () => "Reconciliation approved.");
}

// The scan screen: what the auditor scanned (no write).
export async function lookupAuditAssetAction(auditId: number, raw: string): Promise<ActionResult> {
  const actor = await assetActionActor(undefined, { change: false });
  if (!actor || !Number.isInteger(auditId) || auditId <= 0) return NOT_FOUND;
  const result = await lookupAuditAsset(auditId, String(raw ?? ""), actor);
  return answer(result, () => "", (value) => ({ ...value }));
}

// One verified scan (also what the offline queue sends; the scan key makes a resend harmless).
export async function auditScanAction(input: ScanInput): Promise<ActionResult> {
  const actor = await assetActionActor();
  if (!actor || !input || !Number.isInteger(input.auditId) || input.auditId <= 0) return NOT_FOUND;
  const result = await recordAuditScan(
    {
      auditId: input.auditId,
      raw: String(input.raw ?? ""),
      scanKey: String(input.scanKey ?? ""),
      scannedAt: typeof input.scannedAt === "string" ? input.scannedAt : null,
      foundLocationId: input.foundLocationId ?? null,
      foundUser: input.foundUser ?? "EXPECTED",
      condition: typeof input.condition === "string" ? input.condition : null,
      note: typeof input.note === "string" ? input.note : null,
    },
    actor,
  );
  return answer(
    result,
    (value) =>
      value.outcome === "NOT_FOUND"
        ? "No asset with that QR code or Asset ID (the scan was logged)."
        : value.outcome === "SUPERSEDED"
          ? `${value.assetLabel ?? "The asset"} was scanned again later, so this older scan was only logged.`
          : `${value.assetLabel}: ${value.outcome === "VERIFIED" ? "verified" : value.outcome === "MISMATCH" ? "mismatch recorded" : "not on the expected list (recorded)"}${value.replay ? " (already sent)" : ""}.`,
    (value) => ({ ...value }),
  );
}

// ---- depreciation ----
export async function computePeriodAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await assetActionActor("depreciation");
  if (!actor) return NOT_FOUND;
  const month = text(form, "month");
  const result = await computePeriod(month, actor);
  revalidatePath("/users/it-assets/finance");
  return answer(
    result,
    (value) => `${month} computed: ${value.assets} asset${value.assets === 1 ? "" : "s"}, total ₹${value.total}${value.adjustments ? `, ${value.adjustments} adjustment${value.adjustments === 1 ? "" : "s"}` : ""}. Check the figures, then send it for approval.`,
    (value) => ({ periodId: value.periodId }),
  );
}

export async function submitPeriodAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await assetActionActor("depreciation");
  const periodId = id(form, "periodId");
  const rowVersion = Number(text(form, "rowVersion"));
  if (!actor || !periodId || !Number.isInteger(rowVersion)) return NOT_FOUND;
  const result = await submitPeriod(periodId, rowVersion, actor);
  revalidatePath("/users/it-assets/finance");
  return answer(result, (value) => `Sent for approval (${value.requestNo}).`);
}

// ---- retire & dispose ----
export async function requestRetirementAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await assetActionActor("retire");
  if (!actor) return NOT_FOUND;
  const assetId = await assetFrom(form);
  if (!assetId) return { ok: false, message: "No asset with that Asset ID.", fieldErrors: { assetTag: "No asset with that Asset ID." } };
  const kind = text(form, "kind") === "WRITE_OFF" ? "WRITE_OFF" : "RETIRE";
  const result = await requestRetirement({ assetId, kind, reason: text(form, "reason") }, actor);
  revalidatePath("/users/it-assets/disposals");
  return answer(result, (value) => `${value.retireNo} sent for approval (${value.requestNo}).`);
}

export async function requestDisposalAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await assetActionActor("dispose");
  if (!actor) return NOT_FOUND;
  const assetId = await assetFrom(form);
  if (!assetId) return { ok: false, message: "No asset with that Asset ID.", fieldErrors: { assetTag: "No asset with that Asset ID." } };
  const result = await requestDisposal({ assetId, method: text(form, "method"), proposedValue: text(form, "proposedValue"), reason: text(form, "reason"), buyer: text(form, "buyer") || null }, actor);
  revalidatePath("/users/it-assets/disposals");
  return answer(result, (value) => `${value.disposalNo} sent for approval (${value.requestNo}).`);
}

export async function completeDisposalAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await assetActionActor("dispose");
  const disposalId = id(form, "disposalId");
  if (!actor || !disposalId) return NOT_FOUND;
  const result = await completeDisposal({ disposalId, finalValue: text(form, "finalValue"), disposedOn: text(form, "disposedOn"), dataWiped: text(form, "dataWiped") === "on" || text(form, "dataWiped") === "true" }, actor);
  revalidatePath("/users/it-assets/disposals");
  const financial = can(actor, "view_financial");
  return answer(result, (value) => (financial && value.gainLoss !== null ? `Disposal completed. Gain / loss on disposal: ₹${value.gainLoss}.` : "Disposal completed: the asset is now disposed."));
}
