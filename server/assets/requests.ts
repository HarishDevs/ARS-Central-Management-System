import "server-only";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { userBasics } from "@/lib/db/repositories/assets.repository";
import { AssetError, appendEvent, asResult, documentNumber, label, lockAsset, transition, todayIndia, type AssetResult } from "@/server/assets/core";
import { can } from "@/server/assets/permissions";
import { raiseAssetApproval } from "@/server/assets/approvals";
import { assetBookValueOn } from "@/server/assets/finance";
import { formatInr, parseMoney, toDecimal } from "@/server/assets/money";
import type { AssetActor } from "@/server/assets/context";

// v1.128.0 (spec §8, §20, D-783): the asset actions that need approval.
// Each saves a pending row first (one open request per asset and kind: a
// unique index), then raises the approval request in the CMS engine; the
// asset changes only when the request is approved (approval-sync.ts).

const idOf = (value: unknown): number | null => (typeof value === "number" && Number.isInteger(value) && value > 0 ? value : typeof value === "string" && /^\d{1,10}$/.test(value) ? Number(value) : null);

export async function requestTransfer(
  input: { assetId: number; toUserId?: number | null; toDepartmentId?: number | null; toLocationId?: number | null; reason: string },
  actor: AssetActor,
): Promise<AssetResult<{ transferId: number; transferNo: string; requestNo: string }>> {
  if (!can(actor, "move")) return { ok: false, code: "FORBIDDEN", message: "You can't transfer assets." };
  const reason = input.reason.trim();
  if (reason.length < 5) return { ok: false, code: "INVALID", message: "Give the reason (at least 5 characters).", fieldErrors: { reason: "Give the reason." } };
  const toUserId = idOf(input.toUserId);
  const toDepartmentId = idOf(input.toDepartmentId);
  const toLocationId = idOf(input.toLocationId);
  if (!toUserId && !toDepartmentId && !toLocationId) return { ok: false, code: "INVALID", message: "Choose who, or which department or location, it goes to.", fieldErrors: { toUserId: "Choose where it goes." } };
  const saved = await asResult(() =>
    withTransaction(async (conn) => {
      const asset = await lockAsset(input.assetId, conn);
      if (asset.isDraft || !["ALLOCATED", "AVAILABLE", "RESERVED"].includes(asset.status)) throw new AssetError("STATE", `${label(asset)} is ${asset.status.replace(/_/g, " ").toLowerCase()}: only an asset in use or in stock can be transferred.`);
      if (toUserId) {
        const person = await userBasics(toUserId, conn);
        if (!person?.active) throw new AssetError("INVALID", "Choose an active employee.", { toUserId: "Choose an active employee." });
        if (toUserId === asset.custodianUserId) throw new AssetError("INVALID", "It is already with this person.", { toUserId: "It is already with this person." });
        const [exits] = await conn.query<RowDataPacket[]>("SELECT 1 FROM asset_exit_clearances WHERE user_id = ? AND status = 'OPEN'", [toUserId]);
        if (exits.length) throw new AssetError("STATE", `${person.name} has an open exit clearance.`);
      }
      const transferNo = await documentNumber("TRF", conn);
      const [result] = await conn.query<ResultSetHeader>(
        `INSERT INTO asset_transfers (transfer_no, asset_id, from_user_id, to_user_id, from_department_id, to_department_id, from_location_id, to_location_id, reason, requested_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [transferNo, asset.id, asset.custodianUserId, toUserId, asset.departmentId, toDepartmentId, asset.locationId, toLocationId, reason.slice(0, 1000), actor.id],
      );
      await appendEvent(asset.id, { type: "TRANSFER_REQUESTED", summary: `Transfer ${transferNo} asked for: ${reason}`.slice(0, 500), actorId: actor.id, payload: { transferNo, toUserId, toDepartmentId, toLocationId } }, conn);
      await recordAudit({ actorUserId: actor.id, action: "ASSET_TRANSFER_REQUESTED", entityType: "ASSET", entityId: asset.id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { transferNo } }, conn);
      const toName = toUserId ? (await userBasics(toUserId, conn))?.name : null;
      return { transferId: result.insertId, transferNo, assetLabel: label(asset), assetId: asset.id, toName };
    }),
  );
  if (!saved.ok) return saved.code === "CONFLICT" ? { ...saved, message: "A transfer for this asset is already waiting for approval." } : saved;
  const { transferId, transferNo, assetLabel, assetId, toName } = saved.value;
  const raised = await raiseAssetApproval("TRANSFER", transferId, { title: `Transfer ${assetLabel}${toName ? ` to ${toName}` : ""}`, asset: assetLabel, details: `${transferNo}: ${reason}`, path: `/users/it-assets/${assetId}` }, actor);
  if (!raised.ok) return { ok: false, code: "STATE", message: raised.message };
  return { ok: true, value: { transferId, transferNo, requestNo: raised.requestNo }, message: `Transfer ${transferNo} sent for approval (${raised.requestNo}).` };
}

export async function requestRetirement(input: { assetId: number; kind: "RETIRE" | "WRITE_OFF"; reason: string }, actor: AssetActor): Promise<AssetResult<{ retireNo: string; requestNo: string }>> {
  if (!can(actor, "retire")) return { ok: false, code: "FORBIDDEN", message: "You can't retire assets." };
  const reason = input.reason.trim();
  if (reason.length < 5) return { ok: false, code: "INVALID", message: "Give the reason (at least 5 characters).", fieldErrors: { reason: "Give the reason." } };
  const saved = await asResult(() =>
    withTransaction(async (conn) => {
      const asset = await lockAsset(input.assetId, conn);
      const allowed = input.kind === "WRITE_OFF" ? ["MISSING"] : ["AVAILABLE", "DAMAGED"];
      if (asset.isDraft || !allowed.includes(asset.status)) throw new AssetError("STATE", input.kind === "WRITE_OFF" ? `Only a missing asset can be written off; ${label(asset)} is ${asset.status.replace(/_/g, " ").toLowerCase()}.` : `${label(asset)} is ${asset.status.replace(/_/g, " ").toLowerCase()}: only an available or damaged asset can be retired (take it back first).`);
      const retireNo = await documentNumber("RET", conn);
      const [result] = await conn.query<ResultSetHeader>("INSERT INTO asset_retirements (retire_no, asset_id, kind, reason, requested_by) VALUES (?, ?, ?, ?, ?)", [retireNo, asset.id, input.kind, reason.slice(0, 1000), actor.id]);
      await appendEvent(asset.id, { type: `${input.kind}_REQUESTED`, summary: `${input.kind === "WRITE_OFF" ? "Write-off" : "Retirement"} ${retireNo} asked for: ${reason}`.slice(0, 500), actorId: actor.id, payload: { retireNo } }, conn);
      return { id: result.insertId, retireNo, assetLabel: label(asset), assetId: asset.id };
    }),
  );
  if (!saved.ok) return saved.code === "CONFLICT" ? { ...saved, message: "A retirement or write-off for this asset is already waiting for approval." } : saved;
  const raised = await raiseAssetApproval(input.kind, saved.value.id, { title: `${input.kind === "WRITE_OFF" ? "Write off" : "Retire"} ${saved.value.assetLabel}`, asset: saved.value.assetLabel, details: `${saved.value.retireNo}: ${reason}`, path: `/users/it-assets/${saved.value.assetId}` }, actor);
  if (!raised.ok) return { ok: false, code: "STATE", message: raised.message };
  return { ok: true, value: { retireNo: saved.value.retireNo, requestNo: raised.requestNo }, message: `${saved.value.retireNo} sent for approval (${raised.requestNo}).` };
}

const METHODS = ["SALE", "SCRAP", "DONATION", "BUYBACK", "E_WASTE"] as const;

export async function requestDisposal(input: { assetId: number; method: string; proposedValue: string; reason: string; buyer?: string | null; vendorId?: number | null }, actor: AssetActor): Promise<AssetResult<{ disposalNo: string; requestNo: string }>> {
  if (!can(actor, "dispose")) return { ok: false, code: "FORBIDDEN", message: "You can't dispose of assets." };
  const method = input.method.toUpperCase();
  if (!(METHODS as readonly string[]).includes(method)) return { ok: false, code: "INVALID", message: "Choose how it will be disposed of.", fieldErrors: { method: "Choose a method." } };
  const value = parseMoney(input.proposedValue || "0");
  if (value === null || value < 0n) return { ok: false, code: "INVALID", message: "Give the expected value (0 if none).", fieldErrors: { proposedValue: "Use an amount." } };
  const reason = input.reason.trim();
  if (reason.length < 5) return { ok: false, code: "INVALID", message: "Give the reason (at least 5 characters).", fieldErrors: { reason: "Give the reason." } };
  const saved = await asResult(() =>
    withTransaction(async (conn) => {
      const asset = await lockAsset(input.assetId, conn);
      if (asset.status !== "RETIRED") throw new AssetError("STATE", `${label(asset)} must be retired (with approval) before it is disposed of.`);
      const nbv = await assetBookValueOn(asset.id, todayIndia(), conn);
      const disposalNo = await documentNumber("DSP", conn);
      const [result] = await conn.query<ResultSetHeader>(
        "INSERT INTO asset_disposals (disposal_no, asset_id, method, proposed_value, buyer, vendor_id, reason, nbv_at_disposal, requested_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [disposalNo, asset.id, method, toDecimal(value), input.buyer?.trim().slice(0, 200) || null, input.vendorId ?? null, reason.slice(0, 1000), nbv === null ? null : toDecimal(nbv), actor.id],
      );
      await appendEvent(asset.id, { type: "DISPOSAL_REQUESTED", summary: `Disposal ${disposalNo} (${method.toLowerCase().replace("_", "-")}) asked for`, actorId: actor.id, payload: { disposalNo, method } }, conn);
      return { id: result.insertId, disposalNo, assetLabel: label(asset), assetId: asset.id, nbv };
    }),
  );
  if (!saved.ok) return saved.code === "CONFLICT" ? { ...saved, message: "A disposal for this asset is already waiting." } : saved;
  const raised = await raiseAssetApproval(
    "DISPOSE",
    saved.value.id,
    { title: `Dispose of ${saved.value.assetLabel}`, asset: saved.value.assetLabel, details: `${saved.value.disposalNo}: ${method.toLowerCase()}, expected ${formatInr(value)}${saved.value.nbv !== null ? `, book value ${formatInr(saved.value.nbv)}` : ""}. ${reason}`, amount: toDecimal(value), path: "/users/it-assets/disposals" },
    actor,
  );
  if (!raised.ok) return { ok: false, code: "STATE", message: raised.message };
  return { ok: true, value: { disposalNo: saved.value.disposalNo, requestNo: raised.requestNo }, message: `${saved.value.disposalNo} sent for approval (${raised.requestNo}).` };
}

// After approval: the actual value and date. Book value on that date and the
// gain or loss are worked out (DECIMAL), the asset becomes DISPOSED (final).
export async function completeDisposal(input: { disposalId: number; finalValue: string; disposedOn: string; dataWiped: boolean }, actor: AssetActor): Promise<AssetResult<{ gainLoss: string | null }>> {
  if (!can(actor, "dispose")) return { ok: false, code: "FORBIDDEN", message: "You can't complete disposals." };
  const value = parseMoney(input.finalValue || "0");
  if (value === null || value < 0n) return { ok: false, code: "INVALID", message: "Give the final value (0 if none).", fieldErrors: { finalValue: "Use an amount." } };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.disposedOn) || input.disposedOn > todayIndia()) return { ok: false, code: "INVALID", message: "Give the disposal date (today or earlier).", fieldErrors: { disposedOn: "Use a date, today or earlier." } };
  return asResult(() =>
    withTransaction(async (conn) => {
      const [rows] = await conn.query<(RowDataPacket & { asset_id: number; status: string; disposal_no: string; method: string })[]>("SELECT asset_id, status, disposal_no, method FROM asset_disposals WHERE id = ? FOR UPDATE", [input.disposalId]);
      const disposal = rows[0];
      if (!disposal) throw new AssetError("NOT_FOUND", "Disposal not found.");
      if (disposal.status !== "APPROVED") throw new AssetError("STATE", "Only an approved disposal can be completed.");
      if (["SALE", "SCRAP", "BUYBACK", "E_WASTE", "DONATION"].includes(disposal.method) && !input.dataWiped) throw new AssetError("INVALID", "Confirm the data has been wiped before the asset leaves.", { dataWiped: "Confirm the data wipe." });
      const asset = await lockAsset(disposal.asset_id, conn);
      const nbv = await assetBookValueOn(asset.id, input.disposedOn, conn);
      const gainLoss = nbv === null ? null : value - nbv;
      await conn.query("UPDATE asset_disposals SET status = 'COMPLETED', final_value = ?, data_wiped = ?, nbv_at_disposal = ?, gain_loss = ?, completed_by = ?, completed_at = UTC_TIMESTAMP() WHERE id = ?", [
        toDecimal(value),
        input.dataWiped,
        nbv === null ? null : toDecimal(nbv),
        gainLoss === null ? null : toDecimal(gainLoss),
        actor.id,
        input.disposalId,
      ]);
      await transition(asset, "DISPOSE_COMPLETED", actor, conn, {
        set: { disposed_at: new Date(`${input.disposedOn}T06:30:00Z`), disposal_value: toDecimal(value) },
        summary: `Disposed (${disposal.disposal_no}, ${disposal.method.toLowerCase().replace("_", "-")})`,
        payload: { disposalNo: disposal.disposal_no, disposedOn: input.disposedOn },
      });
      return { gainLoss: gainLoss === null ? null : toDecimal(gainLoss) };
    }),
  );
}
