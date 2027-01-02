"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/http/action-result";
import { assetActionActor } from "@/server/assets/context";
import type { AssetCapability } from "@/server/assets/permissions";
import type { AssetResult } from "@/server/assets/core";
import { deleteMaster, saveBrand, saveCategory, saveLocation, saveModel, setMasterActive, type MasterKind } from "@/server/assets/masters";
import { deleteVendor, saveVendor } from "@/server/assets/vendors";
import { assetIdByTag, cancelMaintenance, closeMaintenance, openMaintenance, retryMaintenanceTicket, startRepair, updateMaintenance } from "@/server/assets/maintenance";
import { addContractAssets, removeContractAsset, saveContract } from "@/server/assets/contracts";
import { assignSeat, releaseSeat, saveLicence } from "@/server/assets/licences";
import { saveAssetSettings, SETTING_FIELDS } from "@/server/assets/settings";
import { setAssetTypeResumption, setUpApprovalTypes } from "@/server/assets/approvals";
import { previewImport, readImportFile, reverseBatch, runImport } from "@/server/assets/import";

// v1.128.0 (worker B): the server actions of the IT Assets operations pages
// (masters, vendors, maintenance, warranty & AMC, licences, settings, import).
// Each finds the signed-in person through assetActionActor (session, IT
// Assets switched on, the capability where one is needed); the services
// check the capability again (and the scope) before doing anything.
const NOT_FOUND: ActionResult = { ok: false, message: "Not found." };
const actorCan = (capability?: AssetCapability) => assetActionActor(capability);

const text = (form: FormData, key: string): string => {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
};
const raw = (form: FormData, key: string): string => {
  const value = form.get(key);
  return typeof value === "string" ? value : "";
};
const id = (form: FormData, key: string): number | null => {
  const value = text(form, key);
  return /^\d{1,10}$/.test(value) && Number(value) > 0 ? Number(value) : null;
};
const flag = (form: FormData, key: string): boolean => ["on", "true", "1", "yes"].includes(text(form, key).toLowerCase());

function answer<T>(result: AssetResult<T>, data?: (value: T) => Record<string, unknown>): ActionResult {
  if (!result.ok) return { ok: false, message: result.message || "Not found.", ...(result.fieldErrors ? { fieldErrors: result.fieldErrors } : {}) };
  return { ok: true, message: result.message ?? "Saved.", ...(data ? { data: data(result.value) } : {}) };
}
const refresh = (...paths: string[]) => {
  for (const path of paths) revalidatePath(path);
};

// ---------------------------------------------------------------- masters
const MASTERS = "/users/it-assets/masters";

export async function saveCategoryAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("manage_masters");
  if (!actor) return NOT_FOUND;
  const result = await saveCategory(
    id(form, "id"),
    {
      code: text(form, "code"),
      name: text(form, "name"),
      idPrefix: text(form, "idPrefix"),
      isAccessory: flag(form, "isAccessory"),
      isConsumable: flag(form, "isConsumable"),
      specFields: raw(form, "specFields"),
      depMethod: text(form, "depMethod"),
      usefulLifeMonths: text(form, "usefulLifeMonths"),
      wdvRatePercent: text(form, "wdvRatePercent"),
      residualPercent: text(form, "residualPercent"),
      proRata: text(form, "proRata"),
      capitaliseMin: text(form, "capitaliseMin"),
      lowStockLevel: text(form, "lowStockLevel"),
    },
    actor,
  );
  if (result.ok) refresh(MASTERS);
  return answer(result, (value) => ({ id: value.id }));
}

export async function saveBrandAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("manage_masters");
  if (!actor) return NOT_FOUND;
  const result = await saveBrand(id(form, "id"), text(form, "name"), actor);
  if (result.ok) refresh(MASTERS);
  return answer(result);
}

export async function saveModelAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("manage_masters");
  if (!actor) return NOT_FOUND;
  const result = await saveModel(id(form, "id"), { brandId: id(form, "brandId"), categoryId: id(form, "categoryId"), name: text(form, "name"), specDefaults: raw(form, "specDefaults") }, actor);
  if (result.ok) refresh(MASTERS);
  return answer(result);
}

export async function saveLocationAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("manage_masters");
  if (!actor) return NOT_FOUND;
  const result = await saveLocation(id(form, "id"), { code: text(form, "code"), name: text(form, "name"), kind: text(form, "kind"), parentId: id(form, "parentId"), address: text(form, "address") }, actor);
  if (result.ok) refresh(MASTERS);
  return answer(result);
}

const KINDS: MasterKind[] = ["category", "brand", "model", "location"];
export async function masterStateAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("manage_masters");
  if (!actor) return NOT_FOUND;
  const kind = text(form, "kind") as MasterKind;
  const target = id(form, "id");
  if (!KINDS.includes(kind) || !target) return NOT_FOUND;
  const step = text(form, "step");
  const result = step === "delete" ? await deleteMaster(kind, target, actor) : await setMasterActive(kind, target, step === "activate", actor);
  if (result.ok) refresh(MASTERS);
  return answer(result);
}

// ---------------------------------------------------------------- vendors
export async function saveVendorAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("manage_masters");
  if (!actor) return NOT_FOUND;
  const vendorId = id(form, "id");
  const result = await saveVendor(
    vendorId,
    {
      code: text(form, "code"),
      name: text(form, "name"),
      services: form.getAll("services").map((value) => String(value)),
      contactName: text(form, "contactName"),
      email: text(form, "email"),
      phone: text(form, "phone"),
      gstin: text(form, "gstin"),
      address: text(form, "address"),
      notes: text(form, "notes"),
      active: vendorId === null ? true : flag(form, "active"),
    },
    actor,
  );
  if (result.ok) refresh("/users/it-assets/vendors", `/users/it-assets/vendors/${result.value.id}`);
  return answer(result, (value) => ({ id: value.id }));
}

export async function deleteVendorAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("manage_masters");
  if (!actor) return NOT_FOUND;
  const vendorId = id(form, "id");
  if (!vendorId) return NOT_FOUND;
  const result = await deleteVendor(vendorId, actor);
  if (result.ok) {
    refresh("/users/it-assets/vendors");
    return { ok: true, message: "Vendor deleted.", data: { redirected: true, to: "/users/it-assets/vendors" } };
  }
  return answer(result);
}

// ---------------------------------------------------------------- maintenance
const MAINT = "/users/it-assets/maintenance";

// Anyone may report a problem on an asset in their scope; the service decides.
export async function openMaintenanceAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan();
  if (!actor) return NOT_FOUND;
  const assetId = id(form, "assetId");
  if (!assetId) return NOT_FOUND;
  const result = await openMaintenance(
    {
      assetId,
      kind: text(form, "kind") || "REPAIR",
      complaint: text(form, "complaint"),
      technician: text(form, "technician") || null,
      vendorId: id(form, "vendorId"),
      scheduledOn: text(form, "scheduledOn") || null,
      dueOn: text(form, "dueOn") || null,
      sendForRepair: flag(form, "sendForRepair"),
    },
    actor,
  );
  if (!result.ok) return answer(result);
  refresh(MAINT, `/users/it-assets/${assetId}`);
  // The record opens; the message (including a ticket problem) is shown there.
  return { ok: true, message: result.message, data: { redirected: true, to: `${MAINT}/${result.value.id}?opened=1` } };
}

export async function maintenanceStepAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("maintenance");
  if (!actor) return NOT_FOUND;
  const recordId = id(form, "id");
  if (!recordId) return NOT_FOUND;
  const step = text(form, "step");
  let result: AssetResult<unknown>;
  if (step === "start") result = await startRepair(recordId, actor);
  else if (step === "update")
    result = await updateMaintenance(recordId, { technician: text(form, "technician"), vendorId: id(form, "vendorId"), parts: text(form, "parts"), cost: form.has("cost") ? text(form, "cost") : undefined, downtimeHours: text(form, "downtimeHours"), dueOn: text(form, "dueOn"), scheduledOn: text(form, "scheduledOn") }, actor);
  else if (step === "close") result = await closeMaintenance(recordId, { resolution: text(form, "resolution"), parts: text(form, "parts"), cost: form.has("cost") ? text(form, "cost") : undefined, downtimeHours: text(form, "downtimeHours") }, actor);
  else if (step === "cancel") result = await cancelMaintenance(recordId, text(form, "reason"), actor);
  else if (step === "ticket") result = await retryMaintenanceTicket(recordId, actor);
  else return NOT_FOUND;
  if (result.ok) refresh(MAINT, `${MAINT}/${recordId}`);
  return answer(result);
}

// ---------------------------------------------------------------- contracts
const CONTRACTS = "/users/it-assets/contracts";

export async function saveContractAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("maintenance");
  if (!actor) return NOT_FOUND;
  const contractId = id(form, "id");
  const result = await saveContract(
    contractId,
    { contractNo: text(form, "contractNo"), kind: text(form, "kind"), vendorId: id(form, "vendorId"), startDate: text(form, "startDate"), endDate: text(form, "endDate"), cost: text(form, "cost"), coverage: text(form, "coverage"), visitsPerYear: text(form, "visitsPerYear"), active: contractId === null ? true : flag(form, "active") },
    actor,
  );
  if (result.ok) refresh(CONTRACTS);
  return answer(result, (value) => ({ id: value.id }));
}

export async function contractAssetsAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("maintenance");
  if (!actor) return NOT_FOUND;
  const contractId = id(form, "contractId");
  if (!contractId) return NOT_FOUND;
  const assetId = id(form, "removeAssetId");
  const result = assetId ? await removeContractAsset(contractId, assetId, actor) : await addContractAssets(contractId, raw(form, "tags"), actor);
  if (result.ok) refresh(CONTRACTS);
  return answer(result as AssetResult<unknown>);
}

// ---------------------------------------------------------------- licences
const LICENCES = "/users/it-assets/licences";

export async function saveLicenceAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("licences");
  if (!actor) return NOT_FOUND;
  const licenceId = id(form, "id");
  const result = await saveLicence(
    licenceId,
    {
      kind: text(form, "kind"),
      name: text(form, "name"),
      publisher: text(form, "publisher"),
      vendorId: id(form, "vendorId"),
      licenseType: text(form, "licenseType"),
      seats: text(form, "seats"),
      cost: text(form, "cost"),
      billingCycle: text(form, "billingCycle"),
      startDate: text(form, "startDate"),
      renewalDate: text(form, "renewalDate"),
      autoRenew: flag(form, "autoRenew"),
      ownerUserId: id(form, "ownerUserId"),
      departmentId: id(form, "departmentId"),
      notes: text(form, "notes"),
      status: text(form, "status") || "ACTIVE",
    },
    actor,
  );
  if (!result.ok) return answer(result);
  refresh(LICENCES, `${LICENCES}/${result.value.id}`);
  if (licenceId === null) return { ok: true, message: result.message, data: { redirected: true, to: `${LICENCES}/${result.value.id}` } };
  return answer(result);
}

export async function seatAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("licences");
  if (!actor) return NOT_FOUND;
  const licenceId = id(form, "licenceId");
  if (!licenceId) return NOT_FOUND;
  const release = id(form, "releaseId");
  let result: AssetResult<unknown>;
  if (release) result = await releaseSeat(release, actor);
  else {
    let target: { userId?: number | null; assetId?: number | null };
    if (text(form, "targetKind") === "asset") {
      const assetId = id(form, "assetId") ?? (text(form, "assetTag") ? await assetIdByTag(text(form, "assetTag")) : null);
      if (!assetId) return { ok: false, message: "No asset has this Asset ID.", fieldErrors: { assetTag: "No asset has this Asset ID." } };
      target = { assetId };
    } else {
      const userId = id(form, "userId");
      if (!userId) return { ok: false, message: "Choose the person.", fieldErrors: { userId: "Choose the person." } };
      target = { userId };
    }
    result = await assignSeat(licenceId, target, actor);
  }
  if (result.ok) refresh(LICENCES, `${LICENCES}/${licenceId}`);
  return answer(result);
}

// ---------------------------------------------------------------- settings
export async function saveAssetSettingsAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("manage_settings");
  if (!actor) return NOT_FOUND;
  const given = Object.fromEntries(SETTING_FIELDS.map((field) => [field, field === "offlineScanning" ? (flag(form, field) ? "ON" : "OFF") : raw(form, field)]));
  const result = await saveAssetSettings(given, actor);
  if (result.ok) refresh("/users/it-assets/settings");
  return answer(result);
}

export async function setUpApprovalTypesAction(): Promise<ActionResult> {
  const actor = await actorCan("manage_settings");
  if (!actor) return NOT_FOUND;
  const result = await setUpApprovalTypes(actor);
  if (result.ok) refresh("/users/it-assets/settings");
  return result.ok ? { ok: true, message: result.message } : { ok: false, message: result.message };
}

// v1.132.0 (D-861): one approval type's Approval resumption behaviour.
export async function saveAssetTypeResumptionAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("manage_settings");
  if (!actor) return NOT_FOUND;
  const result = await setAssetTypeResumption(form.get("kind"), form.get("resubmitPolicy"), actor);
  if (result.ok) refresh("/users/it-assets/settings");
  return result.ok ? { ok: true, message: result.message } : { ok: false, message: result.message, fieldErrors: { resubmitPolicy: result.message } };
}

// ---------------------------------------------------------------- import
// The browser keeps the file and sends it with each step (nothing half-done is stored).
export async function previewImportAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("import");
  if (!actor) return NOT_FOUND;
  const read = await readImportFile(form.get("file"));
  if (!read.ok) return { ok: false, message: read.message, fieldErrors: { file: read.message } };
  const mappingText = raw(form, "mapping");
  let mapping: unknown = null;
  try {
    mapping = mappingText ? JSON.parse(mappingText) : null;
  } catch {
    mapping = null;
  }
  const result = await previewImport({ file: read.file, sheet: Number(text(form, "sheet") || 0) || 0, mapping }, actor);
  if (!result.ok) return answer(result);
  const preview = result.value;
  return {
    ok: true,
    data: {
      fileName: preview.fileName,
      sheets: preview.sheets,
      sheet: preview.sheet,
      header: preview.header,
      mapping: preview.mapping,
      targets: preview.targets,
      counts: preview.plan.counts,
      alreadyImported: preview.alreadyImported,
      rows: preview.plan.rows.map((row) => ({
        line: row.line,
        action: row.action,
        assetTag: row.assetTag,
        name: String(row.values.name ?? ""),
        problems: row.problems.map((problem) => problem.message),
        flags: row.flags,
        assign: row.assignTo !== null,
      })),
    },
  };
}

export async function runImportAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("import");
  if (!actor) return NOT_FOUND;
  const read = await readImportFile(form.get("file"));
  if (!read.ok) return { ok: false, message: read.message };
  let mapping: unknown = null;
  try {
    mapping = JSON.parse(raw(form, "mapping") || "null");
  } catch {
    return { ok: false, message: "The column mapping couldn't be read. Go back a step and try again." };
  }
  const result = await runImport({ file: read.file, sheet: Number(text(form, "sheet") || 0) || 0, mapping }, actor);
  if (result.ok) refresh("/users/it-assets/import", "/users/it-assets/register", "/users/it-assets");
  return answer(result, (value) => ({ ...value }));
}

export async function reverseBatchAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("import");
  if (!actor) return NOT_FOUND;
  const batchId = id(form, "batchId");
  if (!batchId) return NOT_FOUND;
  const result = await reverseBatch(batchId, text(form, "reason"), actor);
  if (result.ok) refresh("/users/it-assets/import", "/users/it-assets/register", "/users/it-assets");
  return answer(result, (value) => ({ status: value.status, reversed: value.reversed, kept: value.kept }));
}
