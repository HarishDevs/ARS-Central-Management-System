import "server-only";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { logError } from "@/lib/logging/logger";
import { AssetError, appendEvent, documentNumber, label, lockAsset, transition } from "@/server/assets/core";
import { queueAssetMessages, type AssetMessage } from "@/server/assets/notify";

// v1.128.0 (D-783): what happens on the asset side when an IT Assets
// approval request finishes. Called inside the approval engine's own
// transaction (server/approvals/service.ts: submit and every change), and
// by the assetApprovals automation as a backstop for any other path (a Super
// Admin override, a deletion). Idempotent: applied_at marks the one time the
// asset side was applied. A failure on the asset side never undoes the
// approval decision: it runs inside a savepoint and is recorded as FAILED
// (business reason) or left for the backstop to retry (unexpected error).

export type LinkKind = "TRANSFER" | "RETIRE" | "WRITE_OFF" | "DISPOSE" | "DEPRECIATION";

type LinkRow = RowDataPacket & { request_id: number; kind: LinkKind; ref_id: number; outcome: string | null; applied_at: Date | null; status: string; request_no: string; requester_id: number };

class BusinessFailure extends Error {}

export async function syncAssetApproval(requestId: number, actorId: number | null, conn: PoolConnection): Promise<void> {
  const [rows] = await conn.query<LinkRow[]>(
    `SELECT l.request_id, l.kind, l.ref_id, l.outcome, l.applied_at, r.status, r.request_no, r.requester_id
       FROM asset_approval_links l JOIN approval_requests r ON r.id = l.request_id
      WHERE l.request_id = ? FOR UPDATE`,
    [requestId],
  );
  const link = rows[0];
  if (!link || link.applied_at) return;
  const final = link.status === "APPROVED" || link.status === "REJECTED" || link.status === "CANCELLED" ? link.status : null;
  if (!final) {
    // Back in progress (reopened / rolled back) before anything was applied: wait again.
    if (link.outcome) await conn.query("UPDATE asset_approval_links SET outcome = NULL WHERE request_id = ?", [requestId]);
    return;
  }
  const by = actorId ?? link.requester_id;
  await conn.query("SAVEPOINT asset_apply");
  try {
    const messages = final === "APPROVED" ? await apply(link, by, conn) : await close(link, final, by, conn);
    await conn.query("UPDATE asset_approval_links SET outcome = ?, applied_at = UTC_TIMESTAMP() WHERE request_id = ?", [final, requestId]);
    await queueAssetMessages(messages, conn);
    await conn.query("RELEASE SAVEPOINT asset_apply");
  } catch (error) {
    await conn.query("ROLLBACK TO SAVEPOINT asset_apply");
    if (error instanceof BusinessFailure || error instanceof AssetError) {
      await markFailed(link, error.message, conn);
      await conn.query("UPDATE asset_approval_links SET outcome = ?, applied_at = UTC_TIMESTAMP() WHERE request_id = ?", [final, requestId]);
      await queueAssetMessages([{ eventType: "ASSET_APPROVAL_OUTCOME", userId: link.requester_id, title: `${link.request_no} approved, but the asset change could not be applied`, message: `${error.message} Nothing was changed on the asset. Raise a new request once the asset is in the right state.`, path: "/users/it-assets" }], conn);
      return;
    }
    logError("IT Assets: applying an approval failed (the backstop will retry)", error);
  }
}

async function markFailed(link: LinkRow, reason: string, conn: PoolConnection): Promise<void> {
  const text = reason.slice(0, 500);
  if (link.kind === "TRANSFER") await conn.query("UPDATE asset_transfers SET status = 'FAILED', failure_reason = ? WHERE id = ?", [text, link.ref_id]);
  else if (link.kind === "RETIRE" || link.kind === "WRITE_OFF") await conn.query("UPDATE asset_retirements SET status = 'FAILED', failure_reason = ? WHERE id = ?", [text, link.ref_id]);
  else if (link.kind === "DISPOSE") await conn.query("UPDATE asset_disposals SET status = 'CANCELLED' WHERE id = ?", [link.ref_id]);
  else await conn.query("UPDATE asset_dep_periods SET status = 'REJECTED' WHERE id = ?", [link.ref_id]);
}

async function close(link: LinkRow, outcome: "REJECTED" | "CANCELLED", by: number, conn: PoolConnection): Promise<AssetMessage[]> {
  const table = { TRANSFER: "asset_transfers", RETIRE: "asset_retirements", WRITE_OFF: "asset_retirements", DISPOSE: "asset_disposals", DEPRECIATION: "asset_dep_periods" }[link.kind];
  const status = link.kind === "DEPRECIATION" ? "REJECTED" : outcome;
  await conn.query(`UPDATE ${table} SET status = ? WHERE id = ?`, [status, link.ref_id]);
  const assetId = await assetOf(link, conn);
  if (assetId) await appendEvent(assetId, { type: `${link.kind}_${outcome}`, summary: `${link.kind.replace("_", "-").toLowerCase()} ${outcome.toLowerCase()} (${link.request_no})`, actorId: by, payload: { requestNo: link.request_no } }, conn);
  return [{ eventType: "ASSET_APPROVAL_OUTCOME", userId: link.requester_id, title: `${link.request_no} ${outcome.toLowerCase()}`, message: `Your IT Assets ${link.kind.replace("_", "-").toLowerCase()} request ${link.request_no} was ${outcome.toLowerCase()}. Nothing changed on the asset.`, path: "/users/it-assets" }];
}

async function assetOf(link: LinkRow, conn: PoolConnection): Promise<number | null> {
  if (link.kind === "DEPRECIATION") return null;
  const table = link.kind === "TRANSFER" ? "asset_transfers" : link.kind === "DISPOSE" ? "asset_disposals" : "asset_retirements";
  const [rows] = await conn.query<(RowDataPacket & { asset_id: number })[]>(`SELECT asset_id FROM ${table} WHERE id = ?`, [link.ref_id]);
  return rows[0]?.asset_id ?? null;
}

async function apply(link: LinkRow, by: number, conn: PoolConnection): Promise<AssetMessage[]> {
  const actor = { id: by };
  if (link.kind === "TRANSFER") return applyTransfer(link, actor, conn);
  if (link.kind === "RETIRE" || link.kind === "WRITE_OFF") {
    const [rows] = await conn.query<(RowDataPacket & { asset_id: number; status: string; retire_no: string })[]>("SELECT asset_id, status, retire_no FROM asset_retirements WHERE id = ? FOR UPDATE", [link.ref_id]);
    const row = rows[0];
    if (!row || row.status !== "PENDING_APPROVAL") throw new BusinessFailure("The retirement is no longer waiting for approval.");
    const asset = await lockAsset(row.asset_id, conn);
    if (link.kind === "WRITE_OFF") {
      const [allocations] = await conn.query<(RowDataPacket & { id: number })[]>("SELECT id FROM asset_allocations WHERE asset_id = ? AND end_at IS NULL FOR UPDATE", [asset.id]);
      for (const allocation of allocations) await conn.query("UPDATE asset_allocations SET end_at = UTC_TIMESTAMP(), end_reason = 'WRITTEN_OFF', closed_by = ? WHERE id = ?", [by, allocation.id]);
      await transition(asset, "WRITE_OFF_APPROVED", actor, conn, { set: { custodian_user_id: null, retired_at: new Date() }, summary: `Written off (${row.retire_no}, approved in ${link.request_no})`, payload: { requestNo: link.request_no } });
    } else {
      if (await openAllocationExists(asset.id, conn)) throw new BusinessFailure(`${label(asset)} is allocated to someone: take it back first.`);
      await transition(asset, "RETIRE_APPROVED", actor, conn, { set: { retired_at: new Date() }, summary: `Retired (${row.retire_no}, approved in ${link.request_no})`, payload: { requestNo: link.request_no } });
    }
    await conn.query("UPDATE asset_retirements SET status = 'COMPLETED', completed_at = UTC_TIMESTAMP() WHERE id = ?", [link.ref_id]);
    return [{ eventType: "ASSET_APPROVAL_OUTCOME", userId: link.requester_id, title: `${label(asset)} ${link.kind === "WRITE_OFF" ? "written off" : "retired"}`, message: `${link.request_no} was approved: ${label(asset)} is now retired. It can be disposed of next.`, path: `/users/it-assets/${asset.id}` }];
  }
  if (link.kind === "DISPOSE") {
    const [rows] = await conn.query<(RowDataPacket & { asset_id: number; status: string; disposal_no: string })[]>("SELECT asset_id, status, disposal_no FROM asset_disposals WHERE id = ? FOR UPDATE", [link.ref_id]);
    const row = rows[0];
    if (!row || row.status !== "PENDING_APPROVAL") throw new BusinessFailure("The disposal is no longer waiting for approval.");
    await conn.query("UPDATE asset_disposals SET status = 'APPROVED' WHERE id = ?", [link.ref_id]);
    await appendEvent(row.asset_id, { type: "DISPOSAL_APPROVED", summary: `Disposal ${row.disposal_no} approved (${link.request_no}); complete it with the final value`, actorId: by, payload: { requestNo: link.request_no } }, conn);
    return [{ eventType: "ASSET_APPROVAL_OUTCOME", userId: link.requester_id, title: `Disposal ${row.disposal_no} approved`, message: `${link.request_no} was approved. Record the final value and complete the disposal in IT Assets.`, path: "/users/it-assets/disposals" }];
  }
  // DEPRECIATION: the period locks; its entries never change again.
  const [rows] = await conn.query<(RowDataPacket & { status: string; period_month: string })[]>("SELECT status, period_month FROM asset_dep_periods WHERE id = ? FOR UPDATE", [link.ref_id]);
  const period = rows[0];
  if (!period || period.status !== "PENDING_APPROVAL") throw new BusinessFailure("The depreciation period is no longer waiting for approval.");
  await conn.query("UPDATE asset_dep_periods SET status = 'LOCKED', locked_at = UTC_TIMESTAMP(), row_version = row_version + 1 WHERE id = ?", [link.ref_id]);
  const [assets] = await conn.query<(RowDataPacket & { asset_id: number; charge: string; kind: string })[]>("SELECT asset_id, charge, kind FROM asset_dep_entries WHERE period_id = ?", [link.ref_id]);
  for (const entry of assets) await appendEvent(entry.asset_id, { type: "DEPRECIATION_POSTED", summary: `Depreciation for ${period.period_month} approved and locked (${link.request_no})`, actorId: by, payload: { periodMonth: period.period_month, kind: entry.kind } }, conn);
  return [{ eventType: "ASSET_APPROVAL_OUTCOME", userId: link.requester_id, title: `Depreciation ${period.period_month} locked`, message: `${link.request_no} was approved: depreciation for ${period.period_month} is locked.`, path: "/users/it-assets/finance" }];
}

async function openAllocationExists(assetId: number, conn: PoolConnection): Promise<boolean> {
  const [rows] = await conn.query<RowDataPacket[]>("SELECT 1 FROM asset_allocations WHERE asset_id = ? AND end_at IS NULL", [assetId]);
  return rows.length > 0;
}

type TransferRow = RowDataPacket & { asset_id: number; transfer_no: string; status: string; from_user_id: number | null; to_user_id: number | null; to_department_id: number | null; to_location_id: number | null; from_department_id: number | null; from_location_id: number | null; reason: string };

// The transfer: checks the asset is still where the request said it was
// (else FAILED, nothing changes), closes the old allocation (TRANSFERRED) and
// opens the new one with a handover for the new holder to acknowledge.
async function applyTransfer(link: LinkRow, actor: { id: number }, conn: PoolConnection): Promise<AssetMessage[]> {
  const [rows] = await conn.query<TransferRow[]>("SELECT * FROM asset_transfers WHERE id = ? FOR UPDATE", [link.ref_id]);
  const transfer = rows[0];
  if (!transfer || transfer.status !== "PENDING_APPROVAL") throw new BusinessFailure("The transfer is no longer waiting for approval.");
  const asset = await lockAsset(transfer.asset_id, conn);
  if (asset.custodianUserId !== transfer.from_user_id) throw new BusinessFailure(`${label(asset)} is no longer with the person named in the transfer.`);
  const messages: AssetMessage[] = [];
  const departmentId = transfer.to_department_id ?? asset.departmentId;
  const locationId = transfer.to_location_id ?? asset.locationId;
  const comparison = { from: { userId: transfer.from_user_id, departmentId: asset.departmentId, locationId: asset.locationId }, to: { userId: transfer.to_user_id ?? transfer.from_user_id, departmentId, locationId } };
  if (transfer.to_user_id && transfer.to_user_id !== transfer.from_user_id) {
    const [people] = await conn.query<(RowDataPacket & { name: string; active: number })[]>("SELECT name, active FROM users WHERE id = ?", [transfer.to_user_id]);
    if (!people[0]?.active) throw new BusinessFailure("The person it was going to is no longer active.");
    const [open] = await conn.query<(RowDataPacket & { id: number })[]>("SELECT id FROM asset_allocations WHERE asset_id = ? AND end_at IS NULL FOR UPDATE", [asset.id]);
    const handoverNo = await documentNumber("HND", conn);
    const [handover] = await conn.query<ResultSetHeader>("INSERT INTO asset_handovers (handover_no, kind, user_id, issued_by, note) VALUES (?, 'ISSUE', ?, ?, ?)", [handoverNo, transfer.to_user_id, actor.id, `Transfer ${transfer.transfer_no}`]);
    if (open[0]) {
      if (asset.status !== "ALLOCATED") throw new BusinessFailure(`${label(asset)} is ${asset.status.replace(/_/g, " ").toLowerCase()}: it can be transferred only while in use or in stock.`);
      await conn.query("UPDATE asset_allocations SET end_at = UTC_TIMESTAMP(), end_reason = 'TRANSFERRED', closed_by = ? WHERE id = ?", [actor.id, open[0].id]);
      await conn.query("INSERT INTO asset_allocations (asset_id, user_id, department_id, location_id, handover_id, start_at, allocated_by, note) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?, ?)", [asset.id, transfer.to_user_id, departmentId, locationId, handover.insertId, actor.id, `Transfer ${transfer.transfer_no}`]);
      await conn.query("UPDATE assets SET custodian_user_id = ?, department_id = ?, location_id = ?, row_version = row_version + 1, updated_by = ? WHERE id = ?", [transfer.to_user_id, departmentId, locationId, actor.id, asset.id]);
      await appendEvent(asset.id, { type: "TRANSFERRED", summary: `Transferred to ${people[0].name} (${transfer.transfer_no}, ${link.request_no}); handover ${handoverNo}`, actorId: actor.id, fromStatus: asset.status, toStatus: asset.status, payload: { ...comparison, transferNo: transfer.transfer_no, requestNo: link.request_no, handoverNo } }, conn);
    } else {
      if (asset.status !== "AVAILABLE" && asset.status !== "RESERVED") throw new BusinessFailure(`${label(asset)} is ${asset.status.replace(/_/g, " ").toLowerCase()}: it can't be given to someone now.`);
      await conn.query("INSERT INTO asset_allocations (asset_id, user_id, department_id, location_id, handover_id, start_at, allocated_by, note) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?, ?)", [asset.id, transfer.to_user_id, departmentId, locationId, handover.insertId, actor.id, `Transfer ${transfer.transfer_no}`]);
      await transition(asset, "ALLOCATE", actor, conn, { set: { custodian_user_id: transfer.to_user_id, department_id: departmentId, location_id: locationId }, summary: `Transferred to ${people[0].name} (${transfer.transfer_no}, ${link.request_no}); handover ${handoverNo}`, payload: { ...comparison, transferNo: transfer.transfer_no, requestNo: link.request_no } });
    }
    messages.push({ eventType: "ASSET_HANDOVER", userId: transfer.to_user_id, title: `Please acknowledge ${label(asset)}`, message: `${label(asset)} has been transferred to you (${transfer.transfer_no}). Please acknowledge receipt in IT Assets.`, path: `/users/it-assets/mine?handover=${handover.insertId}` });
    if (transfer.from_user_id) messages.push({ eventType: "ASSET_TRANSFER", userId: transfer.from_user_id, title: `${label(asset)} transferred`, message: `${label(asset)} has been transferred from you to ${people[0].name} (${transfer.transfer_no}).`, path: "/users/it-assets/mine" });
  } else {
    const open = await openAllocationExists(asset.id, conn);
    if (open) await conn.query("UPDATE asset_allocations SET department_id = ?, location_id = ? WHERE asset_id = ? AND end_at IS NULL", [departmentId, locationId, asset.id]);
    await conn.query("UPDATE assets SET department_id = ?, location_id = ?, row_version = row_version + 1, updated_by = ? WHERE id = ?", [departmentId, locationId, actor.id, asset.id]);
    await appendEvent(asset.id, { type: "TRANSFERRED", summary: `Moved to another department / location (${transfer.transfer_no}, ${link.request_no})`, actorId: actor.id, fromStatus: asset.status, toStatus: asset.status, payload: { ...comparison, transferNo: transfer.transfer_no, requestNo: link.request_no } }, conn);
  }
  await conn.query("UPDATE asset_transfers SET status = 'COMPLETED', completed_at = UTC_TIMESTAMP() WHERE id = ?", [link.ref_id]);
  messages.push({ eventType: "ASSET_APPROVAL_OUTCOME", userId: link.requester_id, title: `Transfer ${transfer.transfer_no} done`, message: `${link.request_no} was approved and ${label(asset)} has been transferred.`, path: `/users/it-assets/${asset.id}` });
  return messages;
}

// The backstop (automation assetApprovals): any finished request whose asset
// side wasn't applied yet (paths outside the engine's mutate, or a retry).
export async function runAssetApprovalBackstop(): Promise<{ applied: number; pending: number }> {
  const [rows] = await getDbPool().query<(RowDataPacket & { request_id: number })[]>(
    "SELECT l.request_id FROM asset_approval_links l JOIN approval_requests r ON r.id = l.request_id WHERE l.applied_at IS NULL AND r.status IN ('APPROVED', 'REJECTED', 'CANCELLED') ORDER BY l.request_id LIMIT 200",
  );
  let applied = 0;
  for (const row of rows) {
    await withTransaction((conn) => syncAssetApproval(row.request_id, null, conn));
    applied += 1;
  }
  const [pending] = await getDbPool().query<(RowDataPacket & { n: number })[]>("SELECT COUNT(*) AS n FROM asset_approval_links WHERE applied_at IS NULL");
  return { applied, pending: Number(pending[0]?.n ?? 0) };
}
