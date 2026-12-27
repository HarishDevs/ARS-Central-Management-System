import "server-only";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { userBasics } from "@/lib/db/repositories/assets.repository";
import { AssetError, appendEvent, asResult, documentNumber, label, lockAsset, lockAssets, transition, type AssetResult, type LockedAsset } from "@/server/assets/core";
import { ALLOCATABLE, type LifecycleAction } from "@/server/assets/lifecycle";
import { can } from "@/server/assets/permissions";
import { queueAssetMessages, sendQueued, type AssetMessage } from "@/server/assets/notify";
import type { AssetActor } from "@/server/assets/context";

// v1.128.0 (spec §8): allocation, acknowledgement, return, inspection and
// the manual status steps. Each runs in one transaction with the assets
// locked; the database refuses a second open allocation of the same asset
// (asset_allocations.open_asset_id is unique), so of two simultaneous
// allocations exactly one wins and the other gets a clear message.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CONDITIONS = ["NEW", "GOOD", "FAIR", "POOR", "DAMAGED"] as const;
type Condition = (typeof CONDITIONS)[number];

async function openAllocation(assetId: number, conn: PoolConnection): Promise<{ id: number; userId: number; handoverId: number | null } | null> {
  const [rows] = await conn.query<(RowDataPacket & { id: number; user_id: number; handover_id: number | null })[]>("SELECT id, user_id, handover_id FROM asset_allocations WHERE asset_id = ? AND end_at IS NULL FOR UPDATE", [assetId]);
  return rows[0] ? { id: rows[0].id, userId: rows[0].user_id, handoverId: rows[0].handover_id } : null;
}

export interface AllocateInput {
  assetIds: number[];
  userId: number;
  departmentId?: number | null;
  locationId?: number | null;
  expectedReturnOn?: string | null;
  note?: string | null;
}

// Give one or more assets (and accessories) to one person; one handover
// document for all of them, which the person acknowledges.
export async function allocateAssets(input: AllocateInput, actor: AssetActor, conn?: PoolConnection): Promise<AssetResult<{ handoverId: number; handoverNo: string }>> {
  if (!can(actor, "move")) return { ok: false, code: "FORBIDDEN", message: "You can't allocate assets." };
  const ids = [...new Set(input.assetIds)].filter((id) => Number.isInteger(id) && id > 0);
  if (!ids.length) return { ok: false, code: "INVALID", message: "Choose at least one asset.", fieldErrors: { assetIds: "Choose at least one asset." } };
  if (ids.length > 50) return { ok: false, code: "INVALID", message: "Allocate at most 50 assets at a time." };
  if (input.expectedReturnOn && !DATE_RE.test(input.expectedReturnOn)) return { ok: false, code: "INVALID", message: "Use a real expected return date.", fieldErrors: { expectedReturnOn: "Use a real date." } };
  let outbox: number[] = [];
  const work = async (c: PoolConnection) => {
    const person = await userBasics(input.userId, c);
    if (!person || !person.active) throw new AssetError("INVALID", "Choose an active employee.", { userId: "Choose an active employee." });
    const [exits] = await c.query<RowDataPacket[]>("SELECT 1 FROM asset_exit_clearances WHERE user_id = ? AND status = 'OPEN'", [person.id]);
    if (exits.length) throw new AssetError("STATE", `${person.name} has an open exit clearance: assets can't be given to them.`);
    const locked = await lockAssets(ids, c);
    const assets: LockedAsset[] = [];
    for (const id of ids) {
      const asset = locked.get(id);
      if (!asset || asset.deleted) throw new AssetError("NOT_FOUND", "An asset you chose no longer exists.");
      if (asset.isDraft) throw new AssetError("STATE", `${label(asset)} is still a draft.`);
      if (!ALLOCATABLE.includes(asset.status)) throw new AssetError("STATE", `${label(asset)} is ${asset.status.replace(/_/g, " ").toLowerCase()}, so it can't be allocated. It may have just been allocated by someone else.`);
      if (await openAllocation(asset.id, c)) throw new AssetError("STATE", `${label(asset)} is already allocated.`);
      assets.push(asset);
    }
    const departmentId = input.departmentId ?? person.departmentId;
    const handoverNo = await documentNumber("HND", c);
    const [handover] = await c.query<ResultSetHeader>("INSERT INTO asset_handovers (handover_no, kind, user_id, issued_by, note) VALUES (?, 'ISSUE', ?, ?, ?)", [handoverNo, person.id, actor.id, input.note?.slice(0, 1000) ?? null]);
    for (const asset of assets) {
      const locationId = input.locationId ?? asset.locationId;
      await c.query<ResultSetHeader>(
        "INSERT INTO asset_allocations (asset_id, user_id, department_id, location_id, handover_id, start_at, expected_return_on, allocated_by, note) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?, ?, ?)",
        [asset.id, person.id, departmentId, locationId, handover.insertId, input.expectedReturnOn ?? null, actor.id, input.note?.slice(0, 500) ?? null],
      );
      await transition(asset, "ALLOCATE", actor, c, {
        set: { custodian_user_id: person.id, department_id: departmentId, location_id: locationId },
        summary: `Allocated to ${person.name} (handover ${handoverNo})`,
        payload: { userId: person.id, handoverNo, departmentId, locationId },
      });
    }
    const messages: AssetMessage[] = [
      {
        eventType: "ASSET_HANDOVER",
        userId: person.id,
        title: `Please acknowledge ${assets.length === 1 ? label(assets[0]!) : `${assets.length} assets`}`,
        message: `${actor.name} has issued ${assets.map((a) => label(a)).join(", ")} to you (handover ${handoverNo}). Please check and acknowledge receipt in IT Assets.`,
        path: `/users/it-assets/mine?handover=${handover.insertId}`,
      },
    ];
    outbox = await queueAssetMessages(messages, c);
    return { handoverId: handover.insertId, handoverNo };
  };
  const result = await asResult(() => (conn ? work(conn) : withTransaction(work)));
  // Inside a caller's transaction the rows aren't committed yet: the outbox automation delivers them (5 min).
  if (result.ok && !conn) await sendQueued(outbox);
  return result;
}

// The person acknowledges receipt (only the person the handover is for).
export async function acknowledgeHandover(handoverId: number, note: string | null, actor: AssetActor): Promise<AssetResult> {
  let outbox: number[] = [];
  const result = await asResult(() =>
    withTransaction(async (conn) => {
      const [rows] = await conn.query<(RowDataPacket & { id: number; handover_no: string; user_id: number; issued_by: number; acknowledged_at: Date | null; kind: string })[]>(
        "SELECT id, handover_no, user_id, issued_by, acknowledged_at, kind FROM asset_handovers WHERE id = ? FOR UPDATE",
        [handoverId],
      );
      const handover = rows[0];
      if (!handover || handover.user_id !== actor.id) throw new AssetError("NOT_FOUND", "Handover not found.");
      if (handover.acknowledged_at) return undefined; // already done: the same answer twice is fine
      await conn.query("UPDATE asset_handovers SET acknowledged_at = UTC_TIMESTAMP(), ack_note = ?, ack_ip = ? WHERE id = ?", [note?.slice(0, 500) ?? null, actor.ipAddress, handover.id]);
      const [assets] = await conn.query<(RowDataPacket & { asset_id: number })[]>("SELECT asset_id FROM asset_allocations WHERE handover_id = ?", [handover.id]);
      for (const row of assets) await appendEvent(row.asset_id, { type: "ACKNOWLEDGED", summary: `Receipt acknowledged by ${actor.name} (handover ${handover.handover_no})`, actorId: actor.id, payload: { handoverNo: handover.handover_no, note } }, conn);
      await recordAudit({ actorUserId: actor.id, action: "ASSET_HANDOVER_ACKNOWLEDGED", entityType: "ASSET_HANDOVER", entityId: handover.id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { handoverNo: handover.handover_no } }, conn);
      outbox = await queueAssetMessages([{ eventType: "ASSET_ACKNOWLEDGED", userId: handover.issued_by, title: `Handover ${handover.handover_no} acknowledged`, message: `${actor.name} acknowledged receipt of handover ${handover.handover_no}.`, path: `/users/it-assets/register?holder=${actor.id}` }], conn);
      return undefined;
    }),
  );
  if (result.ok) await sendQueued(outbox);
  return result;
}

export interface ReturnInput {
  assetIds: number[];
  condition: string;
  reason: string;
  note?: string | null;
  exitClearanceId?: number | null;
}
const REASONS = ["NOT_NEEDED", "REPLACEMENT", "EXIT", "TRANSFER", "REPAIR", "OTHER"] as const;

// IT receives assets back: the allocation closes (history kept), the asset
// waits for IT's inspection (ALLOCATED -> UNDER_INSPECTION; never straight to AVAILABLE).
export async function returnAssets(input: ReturnInput, actor: AssetActor, conn?: PoolConnection): Promise<AssetResult<{ handoverNo: string }>> {
  if (!can(actor, "move")) return { ok: false, code: "FORBIDDEN", message: "You can't receive returns." };
  const condition = input.condition.toUpperCase() as Condition;
  if (!CONDITIONS.includes(condition)) return { ok: false, code: "INVALID", message: "Choose the condition it came back in.", fieldErrors: { condition: "Choose a condition." } };
  const reason = (input.reason || "NOT_NEEDED").toUpperCase();
  if (!(REASONS as readonly string[]).includes(reason)) return { ok: false, code: "INVALID", message: "Choose a reason." };
  const ids = [...new Set(input.assetIds)];
  if (!ids.length) return { ok: false, code: "INVALID", message: "Choose at least one asset." };
  let outbox: number[] = [];
  const work = async (c: PoolConnection) => {
    const locked = await lockAssets(ids, c);
    let holder: number | null = null;
    const done: LockedAsset[] = [];
    for (const id of ids) {
      const asset = locked.get(id);
      if (!asset || asset.deleted) throw new AssetError("NOT_FOUND", "An asset you chose no longer exists.");
      const allocation = await openAllocation(asset.id, c);
      if (!allocation) throw new AssetError("STATE", `${label(asset)} isn't allocated to anyone.`);
      if (holder !== null && holder !== allocation.userId) throw new AssetError("INVALID", "Return one person's assets at a time.");
      holder = allocation.userId;
      await c.query("UPDATE asset_allocations SET end_at = UTC_TIMESTAMP(), end_reason = ?, closed_by = ? WHERE id = ?", [reason === "EXIT" ? "EXIT" : "RETURNED", actor.id, allocation.id]);
      await c.query(
        "INSERT INTO asset_returns (asset_id, allocation_id, returned_by_user, received_by, returned_at, reported_condition, reason, exit_clearance_id, note) VALUES (?, ?, ?, ?, UTC_TIMESTAMP(), ?, ?, ?, ?)",
        [asset.id, allocation.id, allocation.userId, actor.id, condition, reason, input.exitClearanceId ?? null, input.note?.slice(0, 1000) ?? null],
      );
      await transition(asset, "RETURN", actor, c, { set: { custodian_user_id: null, asset_condition: condition }, summary: `Returned (${condition.toLowerCase()}); waiting for IT's inspection`, payload: { fromUserId: allocation.userId, reason, condition } });
      done.push(asset);
    }
    const handoverNo = await documentNumber("HND", c);
    await c.query("INSERT INTO asset_handovers (handover_no, kind, user_id, issued_by, note, acknowledged_at) VALUES (?, 'RETURN', ?, ?, ?, UTC_TIMESTAMP())", [handoverNo, holder, actor.id, input.note?.slice(0, 1000) ?? null]);
    if (holder !== null) outbox = await queueAssetMessages([{ eventType: "ASSET_RETURNED", userId: holder, title: `Return received: ${done.map((a) => label(a)).join(", ")}`.slice(0, 200), message: `${actor.name} received ${done.map((a) => label(a)).join(", ")} back from you (receipt ${handoverNo}).`, path: "/users/it-assets/mine" }], c);
    return { handoverNo };
  };
  const result = await asResult(() => (conn ? work(conn) : withTransaction(work)));
  // Inside a caller's transaction the rows aren't committed yet: the outbox automation delivers them (5 min).
  if (result.ok && !conn) await sendQueued(outbox);
  return result;
}

// IT inspects an asset that came back, came out of repair, or was found:
// PASS -> available again (or back to its holder if an allocation is still
// open), NEEDS_REPAIR -> a maintenance record and UNDER_REPAIR, DAMAGED.
export async function inspectAsset(input: { assetId: number; result: string; condition: string; note?: string | null }, actor: AssetActor): Promise<AssetResult<{ status: string; maintenanceId?: number }>> {
  if (!can(actor, "move")) return { ok: false, code: "FORBIDDEN", message: "You can't inspect assets." };
  const condition = input.condition.toUpperCase() as Condition;
  if (!CONDITIONS.includes(condition)) return { ok: false, code: "INVALID", message: "Choose the condition.", fieldErrors: { condition: "Choose a condition." } };
  const resultCode = input.result.toUpperCase();
  const action: LifecycleAction | null = resultCode === "PASS" ? "INSPECT_PASS" : resultCode === "NEEDS_REPAIR" ? "INSPECT_REPAIR" : resultCode === "DAMAGED" ? "INSPECT_DAMAGED" : null;
  if (!action) return { ok: false, code: "INVALID", message: "Choose the inspection result." };
  if (action === "INSPECT_PASS" && condition === "DAMAGED") return { ok: false, code: "INVALID", message: "A damaged asset can't pass inspection.", fieldErrors: { condition: "A damaged asset can't pass." } };
  return asResult(() =>
    withTransaction(async (conn) => {
      const asset = await lockAsset(input.assetId, conn);
      const allocation = await openAllocation(asset.id, conn);
      let maintenanceId: number | undefined;
      const note = input.note?.trim().slice(0, 1000) || null;
      const status = await transition(asset, action, actor, conn, {
        hasOpenAllocation: Boolean(allocation),
        set: { asset_condition: condition },
        summary: `Inspection: ${resultCode === "PASS" ? "passed" : resultCode === "NEEDS_REPAIR" ? "needs repair" : "damaged"} (${condition.toLowerCase()})${note ? ` — ${note}` : ""}`.slice(0, 500),
        payload: { result: resultCode, condition },
      });
      await conn.query(
        "UPDATE asset_returns SET inspection_result = ?, inspected_by = ?, inspected_at = UTC_TIMESTAMP(), inspection_note = ? WHERE asset_id = ? AND inspection_result IS NULL ORDER BY returned_at DESC LIMIT 1",
        [resultCode, actor.id, note, asset.id],
      );
      if (action === "INSPECT_REPAIR") {
        const maintNo = await documentNumber("MNT", conn);
        const [created] = await conn.query<ResultSetHeader>("INSERT INTO asset_maintenance (maint_no, asset_id, kind, complaint, reported_by, status, status_before, created_by) VALUES (?, ?, 'REPAIR', ?, ?, 'OPEN', 'UNDER_INSPECTION', ?)", [maintNo, asset.id, note ?? "Found at inspection", actor.id, actor.id]);
        maintenanceId = created.insertId;
        await appendEvent(asset.id, { type: "MAINTENANCE_OPENED", summary: `Repair ${maintNo} opened from the inspection`, actorId: actor.id, payload: { maintenanceId, maintNo } }, conn);
      }
      return { status, ...(maintenanceId ? { maintenanceId } : {}) };
    }),
  );
}

// The steps IT takes by hand (each still goes through the transition table).
export const MANUAL_ACTIONS: readonly LifecycleAction[] = ["APPROVE_PURCHASE", "ORDER", "RECEIVE", "SEND_FOR_INSPECTION", "RESERVE", "UNRESERVE", "MARK_DAMAGED", "MARK_MISSING", "FOUND"];

export async function changeStatus(input: { assetId: number; action: string; note: string }, actor: AssetActor): Promise<AssetResult<{ status: string }>> {
  if (!can(actor, "move")) return { ok: false, code: "FORBIDDEN", message: "You can't change an asset's status." };
  const action = input.action as LifecycleAction;
  if (!MANUAL_ACTIONS.includes(action)) return { ok: false, code: "INVALID", message: "That change is made by its own workflow (allocate, return, repair, retire or dispose)." };
  const note = input.note.trim();
  if ((action === "MARK_MISSING" || action === "MARK_DAMAGED") && note.length < 5) return { ok: false, code: "INVALID", message: "Say what happened (at least 5 characters).", fieldErrors: { note: "Say what happened." } };
  return asResult(() =>
    withTransaction(async (conn) => {
      const asset = await lockAsset(input.assetId, conn);
      const status = await transition(asset, action, actor, conn, { summary: note ? `${action.replace(/_/g, " ").toLowerCase()}: ${note}`.slice(0, 500) : undefined, payload: note ? { note } : {} });
      return { status };
    }),
  );
}
