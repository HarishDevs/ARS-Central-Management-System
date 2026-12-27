"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/http/action-result";
import { assetActionActor } from "@/server/assets/context";
import type { AssetCapability } from "@/server/assets/permissions";
import type { AssetResult } from "@/server/assets/core";
import { allocateAssets, inspectAsset, returnAssets } from "@/server/assets/movements";
import { requestTransfer } from "@/server/assets/requests";
import { cancelExit, clearExit, receiveAllForExit, releaseExitSeats, startExitClearance } from "@/server/assets/exit";
import { markLabelsPrinted, parseIds } from "@/server/assets/labels";
import { recordScan, type ScanInput } from "@/server/assets/scan";

// v1.128.0 (spec §8, §9): the movements hub, exit clearance, QR labels and
// scanning. Each action finds the signed-in person (IT Assets switched on,
// and the capability where one is needed) through actorCan(); the services
// check the capability again and do the work in one transaction.
const NOT_FOUND: ActionResult = { ok: false, message: "Not found." };

const actorCan = (capability?: AssetCapability) => assetActionActor(capability);

const text = (form: FormData, key: string): string => {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
};
const id = (form: FormData, key: string): number | null => {
  const value = text(form, key);
  return /^\d{1,10}$/.test(value) && Number(value) > 0 ? Number(value) : null;
};
const ids = (form: FormData, key: string): number[] =>
  form
    .getAll(key)
    .map((value) => (typeof value === "string" && /^\d{1,10}$/.test(value) ? Number(value) : 0))
    .filter((value) => value > 0);

function answer<T>(result: AssetResult<T>, success: (value: T) => string, data?: (value: T) => Record<string, unknown>): ActionResult {
  if (!result.ok) return { ok: false, message: result.code === "NOT_FOUND" ? result.message || "Not found." : result.message, ...(result.fieldErrors ? { fieldErrors: result.fieldErrors } : {}) };
  return { ok: true, message: result.message ?? success(result.value), ...(data ? { data: data(result.value) } : {}) };
}

const refresh = (...paths: string[]) => {
  for (const path of ["/users/it-assets/movements", ...paths]) revalidatePath(path);
};

export async function allocateAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("move");
  if (!actor) return NOT_FOUND;
  const userId = id(form, "userId");
  if (!userId) return { ok: false, message: "Choose the employee.", fieldErrors: { userId: "Choose the employee." } };
  const result = await allocateAssets(
    { assetIds: ids(form, "assetId"), userId, departmentId: id(form, "departmentId"), locationId: id(form, "locationId"), expectedReturnOn: text(form, "expectedReturnOn") || null, note: text(form, "note") || null },
    actor,
  );
  if (result.ok) refresh("/users/it-assets/register");
  return answer(result, (value) => `Allocated. Handover ${value.handoverNo} is waiting for the employee's acknowledgement.`, (value) => ({ handoverId: value.handoverId, handoverNo: value.handoverNo }));
}

export async function transferAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("move");
  if (!actor) return NOT_FOUND;
  const assetId = id(form, "assetId");
  if (!assetId) return { ok: false, message: "Choose the asset." };
  const result = await requestTransfer({ assetId, toUserId: id(form, "toUserId"), toDepartmentId: id(form, "toDepartmentId"), toLocationId: id(form, "toLocationId"), reason: text(form, "reason") }, actor);
  if (result.ok) refresh(`/users/it-assets/${assetId}`);
  return answer(result, (value) => `Transfer ${value.transferNo} sent for approval (${value.requestNo}).`, (value) => ({ transferNo: value.transferNo, requestNo: value.requestNo }));
}

export async function returnAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("move");
  if (!actor) return NOT_FOUND;
  const assetIds = ids(form, "assetId");
  if (!assetIds.length) return { ok: false, message: "Tick the assets being returned.", fieldErrors: { assetId: "Tick at least one asset." } };
  const result = await returnAssets({ assetIds, condition: text(form, "condition"), reason: text(form, "reason") || "NOT_NEEDED", note: text(form, "note") || null }, actor);
  if (result.ok) refresh("/users/it-assets/register");
  return answer(result, (value) => `Received (receipt ${value.handoverNo}). ${assetIds.length === 1 ? "It is" : "They are"} now in the inspection queue.`, (value) => ({ handoverNo: value.handoverNo }));
}

export async function inspectAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("move");
  if (!actor) return NOT_FOUND;
  const assetId = id(form, "assetId");
  if (!assetId) return NOT_FOUND;
  const result = await inspectAsset({ assetId, result: text(form, "result"), condition: text(form, "condition"), note: text(form, "note") || null }, actor);
  if (result.ok) refresh(`/users/it-assets/${assetId}`);
  return answer(result, (value) => (value.status === "AVAILABLE" ? "Inspection passed: the asset is available." : value.status === "ALLOCATED" ? "Inspection passed: back with its holder." : value.status === "UNDER_REPAIR" ? "Sent for repair: a maintenance record was opened." : "Marked damaged."));
}

export async function startExitAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("exit_clearance");
  if (!actor) return NOT_FOUND;
  const userId = id(form, "userId");
  if (!userId) return { ok: false, message: "Choose the employee who is leaving.", fieldErrors: { userId: "Choose the employee." } };
  const result = await startExitClearance({ userId, lastWorkingDay: text(form, "lastWorkingDay") || null, note: text(form, "note") || null }, actor);
  if (result.ok) refresh("/users/it-assets/exit");
  return answer(result, () => "Exit clearance started. The employee and their manager have been told.", (value) => ({ clearanceId: value.clearanceId }));
}

export async function receiveExitAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("move");
  if (!actor) return { ok: false, message: "Only IT (someone who can receive returns) can receive the assets." };
  const clearanceId = id(form, "clearanceId");
  if (!clearanceId) return NOT_FOUND;
  const result = await receiveAllForExit({ clearanceId, condition: text(form, "condition"), note: text(form, "note") || null }, actor);
  if (result.ok) refresh(`/users/it-assets/exit/${clearanceId}`, "/users/it-assets/exit");
  return answer(result, (value) =>
    [`Received ${value.received} asset${value.received === 1 ? "" : "s"}`, value.seatsReleased ? `released ${value.seatsReleased} licence seat${value.seatsReleased === 1 ? "" : "s"}` : null].filter(Boolean).join(" and ") +
    (value.notReceivable.length ? `. Still to settle: ${value.notReceivable.join(", ")}.` : ". They now wait for IT's inspection."),
  );
}

export async function releaseExitSeatsAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan();
  if (!actor) return NOT_FOUND;
  const clearanceId = id(form, "clearanceId");
  if (!clearanceId) return NOT_FOUND;
  const result = await releaseExitSeats(clearanceId, actor);
  if (result.ok) refresh(`/users/it-assets/exit/${clearanceId}`);
  return answer(result, (value) => (value.released ? `Released ${value.released} licence seat${value.released === 1 ? "" : "s"}.` : "No licence seats were held."));
}

export async function clearExitAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("exit_clearance");
  if (!actor) return NOT_FOUND;
  const clearanceId = id(form, "clearanceId");
  if (!clearanceId) return NOT_FOUND;
  const result = await clearExit({ clearanceId, note: text(form, "note") || null }, actor);
  if (result.ok) refresh(`/users/it-assets/exit/${clearanceId}`, "/users/it-assets/exit");
  return answer(result, () => "Exit cleared. The clearance note is ready to print.");
}

export async function cancelExitAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("exit_clearance");
  if (!actor) return NOT_FOUND;
  const clearanceId = id(form, "clearanceId");
  if (!clearanceId) return NOT_FOUND;
  const result = await cancelExit({ clearanceId, reason: text(form, "reason") }, actor);
  if (result.ok) refresh(`/users/it-assets/exit/${clearanceId}`, "/users/it-assets/exit");
  return answer(result, () => "Exit clearance cancelled.");
}

export async function markLabelsPrintedAction(_previous: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await actorCan("register");
  if (!actor) return NOT_FOUND;
  const result = await markLabelsPrinted(parseIds(text(form, "ids")), actor);
  if (result.ok) revalidatePath("/users/it-assets/labels");
  return answer(result, (value) => `Recorded: ${value.marked} label${value.marked === 1 ? "" : "s"} printed.`);
}

// The scanner page (everyone signed in with IT Assets on). Not a form: the
// client sends the scan with its own idempotency key (a retry is stored once).
export async function recordScanAction(input: ScanInput): Promise<ActionResult> {
  const actor = await actorCan();
  if (!actor) return NOT_FOUND;
  if (!input || typeof input !== "object") return { ok: false, message: "Nothing was scanned." };
  const result = await recordScan({ rawValue: String(input.rawValue ?? ""), scanKey: String(input.scanKey ?? ""), context: "LOOKUP", scannedAt: typeof input.scannedAt === "string" ? input.scannedAt : null }, actor);
  if (!result.ok) return { ok: false, message: result.message };
  return { ok: true, data: { outcome: result.outcome, assetId: result.assetId, asset: result.asset, replay: result.replay } };
}
