"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { assetActionActor } from "@/server/assets/context";
import { createAsset, discardDraft, updateAsset, type AssetInput } from "@/server/assets/register";
import { acknowledgeHandover, changeStatus } from "@/server/assets/movements";
import { addAssetDocuments } from "@/server/assets/documents";
import { viewableAsset } from "@/server/assets/profile";
import { findAssetIdByTag } from "@/lib/db/repositories/assets.repository";
import { can } from "@/server/assets/permissions";
import { readFiles } from "@/server/modules/upload";
import { discardStaged, type StagedFile } from "@/server/modules/files";
import { overLimit } from "@/server/security/limits";
import { logError } from "@/lib/logging/logger";
import type { ActionResult } from "@/lib/http/action-result";

// v1.128.0 (WORKER A1): the IT Assets register and profile actions. Each
// checks the session, the module switch and (where one applies) the
// capability here; the service checks the capability again, under a lock,
// against the asset's latest state. Anything not allowed is "Not found.".

const NOT_FOUND: ActionResult = { ok: false, message: "Not found." };
const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};
const idOf = (value: string): number | null => (/^\d{1,10}$/.test(value.trim()) ? Number(value.trim()) : null);

const INPUT_FIELDS = [
  "categoryId", "name", "description", "brandId", "modelId", "serialNo", "partNo", "condition", "hostname", "macAddress", "ipAddress", "operatingSystem",
  "vendorId", "poNumber", "invoiceNo", "invoiceDate", "purchaseDate", "purchaseCost", "capitalizedCost", "warrantyStart", "warrantyEnd", "warrantyTerms",
  "locationId", "departmentId", "initialStatus", "depMethod", "usefulLifeMonths", "wdvRatePercent", "residualValue", "proRata", "depStartDate",
  "openingAccumulatedDep", "openingAsOf", "notes",
] as const satisfies readonly (keyof AssetInput)[];

// The form's fields as the service's input. Fields the form didn't send stay
// undefined. The "fitted to" asset is typed as its Asset ID.
async function inputFrom(formData: FormData): Promise<{ input: AssetInput; parentError: string | null }> {
  const input: AssetInput = { categoryId: text(formData, "categoryId"), name: text(formData, "name") };
  const fields = input as unknown as Record<string, string | undefined>;
  for (const key of INPUT_FIELDS) if (formData.has(key)) fields[key] = text(formData, key);
  const specs: Record<string, string> = {};
  for (const [key, value] of formData.entries()) if (key.startsWith("spec_") && typeof value === "string") specs[key.slice(5)] = value;
  input.specs = specs;
  let parentError: string | null = null;
  const parentTag = text(formData, "parentAssetTag").trim();
  if (parentTag) {
    const parentId = await findAssetIdByTag(parentTag);
    if (parentId) input.parentAssetId = String(parentId);
    else parentError = "No asset has this Asset ID.";
  } else input.parentAssetId = "";
  return { input, parentError };
}

// Register a new asset (draft or submitted) or save / submit an existing one.
export async function saveAssetAction(_previous: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const assetId = idOf(text(formData, "assetId"));
  const submit = text(formData, "intent") === "submit";
  const actor = await assetActionActor(assetId ? undefined : "register");
  if (!actor) return NOT_FOUND;
  if (assetId && !can(actor, "register") && !can(actor, "depreciation")) return NOT_FOUND;
  if (await overLimit(`asset-save:${actor.id}`, 30)) return { ok: false, message: "That's a lot of saves in a short time. Please wait a little and try again." };
  const { input, parentError } = await inputFrom(formData);
  if (parentError) return { ok: false, message: "Check the highlighted fields.", fieldErrors: { parentAssetId: parentError } };

  let savedId: number;
  let note = "";
  if (!assetId) {
    // Files first (checked and staged), so a refused file doesn't leave a half-made asset.
    const files = await readFiles(formData, ["invoice", "images"]);
    if (!files.ok) return { ok: false, message: files.message, fieldErrors: { documents: files.message } };
    const invoice: StagedFile[] = files.staged.filter((file) => file.fieldKey === "invoice");
    const images: StagedFile[] = files.staged.filter((file) => file.fieldKey === "images");
    try {
      const result = await createAsset(input, actor, { submit });
      if (!result.ok) {
        await discardStaged(files.staged);
        return { ok: false, message: result.message, fieldErrors: result.fieldErrors };
      }
      savedId = result.value.id;
      for (const [purpose, list] of [["INVOICE", invoice], ["IMAGE", images]] as const) {
        if (!list.length) continue;
        const added = await addAssetDocuments(savedId, purpose, list, actor);
        if (!added.ok) note = `&files=${encodeURIComponent(added.message)}`;
      }
    } catch (error) {
      await discardStaged(files.staged);
      logError("saveAssetAction (create) failed", error);
      return { ok: false, message: "Couldn't save the asset. Please try again." };
    }
  } else {
    const rowVersion = Number(text(formData, "rowVersion"));
    if (!Number.isInteger(rowVersion) || rowVersion < 1) return { ok: false, message: "Reload the page and try again." };
    // The editor must be able to see the asset at all (staff do).
    if (!(await viewableAsset(assetId, actor))) return NOT_FOUND;
    try {
      const result = await updateAsset(assetId, input, rowVersion, actor, { submit });
      if (!result.ok) return result.code === "NOT_FOUND" ? NOT_FOUND : { ok: false, message: result.message, fieldErrors: result.fieldErrors };
      savedId = result.value.id;
    } catch (error) {
      logError("saveAssetAction (update) failed", error);
      return { ok: false, message: "Couldn't save the asset. Please try again." };
    }
  }
  revalidatePath("/users/it-assets");
  revalidatePath("/users/it-assets/register");
  redirect(`/users/it-assets/${savedId}?saved=${submit ? "submitted" : assetId ? "saved" : "draft"}${note}`);
}

export async function discardDraftAction(_previous: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const actor = await assetActionActor("register");
  const assetId = idOf(text(formData, "assetId"));
  if (!actor || !assetId) return NOT_FOUND;
  const result = await discardDraft(assetId, actor);
  if (!result.ok) return result.code === "NOT_FOUND" ? NOT_FOUND : { ok: false, message: result.message };
  revalidatePath("/users/it-assets/register");
  redirect("/users/it-assets/register?status=DRAFT&discarded=1");
}

// The manual status steps (each still through the lifecycle table).
export async function changeStatusAction(_previous: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const actor = await assetActionActor("move");
  const assetId = idOf(text(formData, "assetId"));
  if (!actor || !assetId) return NOT_FOUND;
  const result = await changeStatus({ assetId, action: text(formData, "action"), note: text(formData, "note") }, actor);
  if (!result.ok) return result.code === "NOT_FOUND" ? NOT_FOUND : { ok: false, message: result.message, fieldErrors: result.fieldErrors };
  revalidatePath(`/users/it-assets/${assetId}`);
  return { ok: true, message: "Status changed." };
}

// The employee acknowledges receipt (only their own handover; the service checks).
export async function acknowledgeHandoverAction(_previous: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const actor = await assetActionActor();
  const handoverId = idOf(text(formData, "handoverId"));
  if (!actor || !handoverId) return NOT_FOUND;
  if (formData.get("agree") !== "on") return { ok: false, message: "Tick the box to confirm you have received the assets.", fieldErrors: { agree: "Tick to confirm." } };
  const note = text(formData, "note").trim().slice(0, 500) || null;
  const result = await acknowledgeHandover(handoverId, note, actor);
  if (!result.ok) return result.code === "NOT_FOUND" ? NOT_FOUND : { ok: false, message: result.message };
  revalidatePath("/users/it-assets/mine");
  return { ok: true, message: "Receipt acknowledged. Thank you." };
}

// Documents on an asset's profile (invoice, photo, warranty card, other).
export async function uploadAssetDocumentsAction(_previous: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const actor = await assetActionActor("register");
  const assetId = idOf(text(formData, "assetId"));
  if (!actor || !assetId) return NOT_FOUND;
  if (!(await viewableAsset(assetId, actor))) return NOT_FOUND;
  const files = await readFiles(formData, []);
  if (!files.ok) return { ok: false, message: files.message, fieldErrors: { attachments: files.message } };
  const result = await addAssetDocuments(assetId, text(formData, "purpose"), files.staged, actor);
  if (!result.ok) return result.code === "NOT_FOUND" ? NOT_FOUND : { ok: false, message: result.message, fieldErrors: result.fieldErrors };
  revalidatePath(`/users/it-assets/${assetId}`);
  return { ok: true, message: `${result.value.count} file${result.value.count === 1 ? "" : "s"} added.` };
}
