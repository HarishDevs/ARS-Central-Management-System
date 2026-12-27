import "server-only";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { userBasics } from "@/lib/db/repositories/assets.repository";
import { AssetError, appendEvent, asResult, todayIndia, type AssetResult } from "@/server/assets/core";
import { can } from "@/server/assets/permissions";
import { returnAssets } from "@/server/assets/movements";
import { queueAssetMessages, sendQueued, type AssetMessage } from "@/server/assets/notify";
import { heldBy, type HeldAsset } from "@/server/assets/movements-read";
import type { AssetActor } from "@/server/assets/context";

// v1.128.0 (spec §8 "employee exit clearance"): HR (or IT Assets admin)
// opens a clearance for a leaving employee: one OPEN clearance per person
// (asset_exit_clearances.open_user_id is unique), while it is open nothing
// new can be allocated or transferred to them (movements.ts / requests.ts).
// IT receives everything they hold ("Receive all": returnAssets, reason
// EXIT, linked to the clearance) and their licence seats are released; the
// clearance can be cleared only when they hold nothing. Every step is
// audited and written to each asset's history; the employee and their
// manager are told when it starts and when it is cleared.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CONDITIONS = ["NEW", "GOOD", "FAIR", "POOR", "DAMAGED"] as const;
// Statuses from which a held asset can be received back (lifecycle RETURN).
const RETURNABLE = ["ALLOCATED", "UNDER_REPAIR"];

type ClearanceRow = RowDataPacket & { id: number; user_id: number; status: string; last_working_day: Date | string | null; note: string | null; started_by: number; cleared_by: number | null; cleared_at: Date | null; created_at: Date };

async function lockClearance(id: number, conn: PoolConnection): Promise<ClearanceRow> {
  const [rows] = await conn.query<ClearanceRow[]>("SELECT * FROM asset_exit_clearances WHERE id = ? FOR UPDATE", [id]);
  if (!rows[0]) throw new AssetError("NOT_FOUND", "Exit clearance not found.");
  return rows[0];
}

async function managerOf(userId: number, db: Queryable): Promise<number | null> {
  const [rows] = await db.query<(RowDataPacket & { reporting_manager_id: number | null })[]>("SELECT reporting_manager_id FROM users WHERE id = ?", [userId]);
  const manager = rows[0]?.reporting_manager_id ?? null;
  return manager && manager !== userId ? manager : null;
}

function tell(userId: number, managerId: number | null, title: string, message: string): AssetMessage[] {
  const list: AssetMessage[] = [{ eventType: "ASSET_EXIT_CLEARANCE", userId, title, message, path: "/users/it-assets/mine" }];
  if (managerId) list.push({ eventType: "ASSET_EXIT_CLEARANCE", userId: managerId, title, message, path: "/users/it-assets/team" });
  return list;
}

async function openSeats(userId: number, db: Queryable): Promise<{ id: number; licenseId: number; licenseNo: string; name: string }[]> {
  const [rows] = await db.query<(RowDataPacket & { id: number; license_id: number; license_no: string; name: string })[]>(
    "SELECT la.id, la.license_id, l.license_no, l.name FROM asset_license_assignments la JOIN asset_licenses l ON l.id = la.license_id WHERE la.user_id = ? AND la.released_at IS NULL ORDER BY l.name",
    [userId],
  );
  return rows.map((row) => ({ id: row.id, licenseId: row.license_id, licenseNo: row.license_no, name: row.name }));
}

export async function startExitClearance(input: { userId: number; lastWorkingDay?: string | null; note?: string | null }, actor: AssetActor): Promise<AssetResult<{ clearanceId: number }>> {
  if (!can(actor, "exit_clearance")) return { ok: false, code: "FORBIDDEN", message: "You can't start exit clearances." };
  const lastWorkingDay = input.lastWorkingDay?.trim() || null;
  if (lastWorkingDay && !DATE_RE.test(lastWorkingDay)) return { ok: false, code: "INVALID", message: "Use a real last working day.", fieldErrors: { lastWorkingDay: "Use a real date." } };
  if (!Number.isInteger(input.userId) || input.userId <= 0) return { ok: false, code: "INVALID", message: "Choose the employee who is leaving.", fieldErrors: { userId: "Choose the employee." } };
  let outbox: number[] = [];
  const result = await asResult(() =>
    withTransaction(async (conn) => {
      const person = await userBasics(input.userId, conn);
      if (!person) throw new AssetError("INVALID", "Choose the employee who is leaving.", { userId: "Choose the employee." });
      if (person.id === actor.id) throw new AssetError("INVALID", "You can't run your own exit clearance. Ask a colleague.", { userId: "Not your own." });
      const note = input.note?.trim().slice(0, 1000) || null;
      const [created] = await conn.query<ResultSetHeader>("INSERT INTO asset_exit_clearances (user_id, last_working_day, started_by, note) VALUES (?, ?, ?, ?)", [person.id, lastWorkingDay, actor.id, note]);
      const id = created.insertId;
      const held = await heldBy(person.id, conn);
      for (const asset of held) await appendEvent(asset.assetId, { type: "EXIT_CLEARANCE_STARTED", summary: `Exit clearance started for ${person.name}${lastWorkingDay ? ` (last working day ${lastWorkingDay})` : ""}: to be returned`, actorId: actor.id, payload: { clearanceId: id, userId: person.id } }, conn);
      await recordAudit({ actorUserId: actor.id, action: "ASSET_EXIT_CLEARANCE_STARTED", entityType: "ASSET_EXIT_CLEARANCE", entityId: id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { userId: person.id, lastWorkingDay, held: held.length } }, conn);
      const seats = await openSeats(person.id, conn);
      const what = held.length || seats.length ? `${held.length} asset${held.length === 1 ? "" : "s"} and ${seats.length} licence seat${seats.length === 1 ? "" : "s"} are to be returned to IT.` : "Nothing is recorded against you.";
      outbox = await queueAssetMessages(tell(person.id, await managerOf(person.id, conn), `Exit clearance started for ${person.name}`, `${actor.name} started the IT asset exit clearance for ${person.name}. ${what}`), conn);
      return { clearanceId: id };
    }),
  );
  if (result.ok) await sendQueued(outbox);
  else if (result.code === "CONFLICT") return { ...result, message: "This employee already has an open exit clearance.", fieldErrors: { userId: "Already has an open clearance." } };
  return result;
}

// Receive everything the person holds that can be received, then release
// their licence seats. The assets come back in ONE returnAssets transaction
// (all or nothing, each asset locked, linked to the clearance); the seats in
// a second one. returnAssets runs in its own transaction on purpose: given an
// outer connection it hands its messages to the outbox sender before that
// outer transaction commits, which outside a request (jobs, tests) waits on
// the uncommitted outbox rows (reported to the lead).
export async function receiveAllForExit(input: { clearanceId: number; condition: string; note?: string | null }, actor: AssetActor): Promise<AssetResult<{ received: number; seatsReleased: number; notReceivable: string[] }>> {
  if (!can(actor, "move")) return { ok: false, code: "FORBIDDEN", message: "Only IT (someone who can receive returns) can receive the assets." };
  const condition = (input.condition || "").toUpperCase();
  if (!(CONDITIONS as readonly string[]).includes(condition)) return { ok: false, code: "INVALID", message: "Choose the condition they came back in.", fieldErrors: { condition: "Choose a condition." } };
  const [rows] = await getDbPool().query<ClearanceRow[]>("SELECT * FROM asset_exit_clearances WHERE id = ?", [input.clearanceId]);
  const clearance = rows[0];
  if (!clearance) return { ok: false, code: "NOT_FOUND", message: "Exit clearance not found." };
  if (clearance.status !== "OPEN") return { ok: false, code: "STATE", message: "This exit clearance is closed." };
  const held = await heldBy(clearance.user_id);
  const returnable = held.filter((asset) => RETURNABLE.includes(asset.status));
  const notReceivable = held.filter((asset) => !RETURNABLE.includes(asset.status)).map((asset) => `${asset.assetTag ?? asset.assetName} (${asset.status.replace(/_/g, " ").toLowerCase()})`);
  if (returnable.length) {
    const returned = await returnAssets({ assetIds: returnable.map((asset) => asset.assetId), condition, reason: "EXIT", note: input.note?.trim() || `Exit clearance #${clearance.id}`, exitClearanceId: clearance.id }, actor);
    if (!returned.ok) return returned;
  }
  return asResult(() =>
    withTransaction(async (conn) => {
      const locked = await lockClearance(clearance.id, conn);
      const released = locked.status === "OPEN" ? await releaseSeats(locked, actor, conn) : 0;
      if (!returnable.length && !released) throw new AssetError("STATE", notReceivable.length ? `Nothing can be received here: ${notReceivable.join(", ")}. Settle these first (found, repaired, or written off).` : "They hold nothing: you can clear the exit now.");
      await recordAudit({ actorUserId: actor.id, action: "ASSET_EXIT_RECEIVED", entityType: "ASSET_EXIT_CLEARANCE", entityId: clearance.id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { received: returnable.map((asset) => asset.assetId), seatsReleased: released, notReceivable } }, conn);
      return { received: returnable.length, seatsReleased: released, notReceivable };
    }),
  );
}

async function releaseSeats(clearance: ClearanceRow, actor: AssetActor, conn: PoolConnection): Promise<number> {
  const seats = await openSeats(clearance.user_id, conn);
  if (!seats.length) return 0;
  await conn.query("UPDATE asset_license_assignments SET released_at = UTC_TIMESTAMP(), released_by = ? WHERE id IN (?) AND released_at IS NULL", [actor.id, seats.map((seat) => seat.id)]);
  await recordAudit({ actorUserId: actor.id, action: "ASSET_EXIT_SEATS_RELEASED", entityType: "ASSET_EXIT_CLEARANCE", entityId: clearance.id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { seats: seats.map((seat) => ({ id: seat.id, license: seat.licenseNo })) } }, conn);
  return seats.length;
}

// Release only the licence seats (HR can do this without receiving assets).
export async function releaseExitSeats(clearanceId: number, actor: AssetActor): Promise<AssetResult<{ released: number }>> {
  if (!can(actor, "exit_clearance") && !can(actor, "licences")) return { ok: false, code: "FORBIDDEN", message: "You can't release licence seats." };
  return asResult(() =>
    withTransaction(async (conn) => {
      const clearance = await lockClearance(clearanceId, conn);
      if (clearance.status !== "OPEN") throw new AssetError("STATE", "This exit clearance is closed.");
      return { released: await releaseSeats(clearance, actor, conn) };
    }),
  );
}

export async function clearExit(input: { clearanceId: number; note?: string | null }, actor: AssetActor): Promise<AssetResult<{ clearedAt: string }>> {
  if (!can(actor, "exit_clearance")) return { ok: false, code: "FORBIDDEN", message: "You can't clear exits." };
  let outbox: number[] = [];
  const result = await asResult(() =>
    withTransaction(async (conn) => {
      const clearance = await lockClearance(input.clearanceId, conn);
      if (clearance.status !== "OPEN") throw new AssetError("STATE", "This exit clearance is already closed.");
      if (clearance.user_id === actor.id) throw new AssetError("FORBIDDEN", "You can't clear your own exit.");
      // Lock the person's open allocations so a return / allocation can't slip in between.
      const [open] = await conn.query<(RowDataPacket & { id: number })[]>("SELECT id FROM asset_allocations WHERE user_id = ? AND end_at IS NULL FOR UPDATE", [clearance.user_id]);
      const seats = await openSeats(clearance.user_id, conn);
      if (open.length || seats.length) {
        const parts = [open.length ? `${open.length} asset${open.length === 1 ? "" : "s"}` : null, seats.length ? `${seats.length} licence seat${seats.length === 1 ? "" : "s"}` : null].filter(Boolean);
        throw new AssetError("STATE", `They still hold ${parts.join(" and ")}. Receive everything first.`);
      }
      const note = input.note?.trim().slice(0, 500) || null;
      await conn.query("UPDATE asset_exit_clearances SET status = 'CLEARED', cleared_by = ?, cleared_at = UTC_TIMESTAMP(), note = CONCAT_WS('\\n', note, ?) WHERE id = ?", [actor.id, note ? `Cleared: ${note}` : null, clearance.id]);
      const [returned] = await conn.query<(RowDataPacket & { asset_id: number })[]>("SELECT DISTINCT asset_id FROM asset_returns WHERE exit_clearance_id = ?", [clearance.id]);
      const person = await userBasics(clearance.user_id, conn);
      for (const row of returned) await appendEvent(row.asset_id, { type: "EXIT_CLEARED", summary: `Exit clearance of ${person?.name ?? "the employee"} cleared`, actorId: actor.id, payload: { clearanceId: clearance.id } }, conn);
      await recordAudit({ actorUserId: actor.id, action: "ASSET_EXIT_CLEARED", entityType: "ASSET_EXIT_CLEARANCE", entityId: clearance.id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { userId: clearance.user_id, returned: returned.length } }, conn);
      outbox = await queueAssetMessages(tell(clearance.user_id, await managerOf(clearance.user_id, conn), `IT asset clearance done for ${person?.name ?? "the employee"}`, `${actor.name} cleared the IT asset exit clearance of ${person?.name ?? "the employee"} on ${todayIndia()}: nothing is held.`), conn);
      return { clearedAt: todayIndia() };
    }),
  );
  if (result.ok) await sendQueued(outbox);
  return result;
}

export async function cancelExit(input: { clearanceId: number; reason: string }, actor: AssetActor): Promise<AssetResult> {
  if (!can(actor, "exit_clearance")) return { ok: false, code: "FORBIDDEN", message: "You can't cancel exit clearances." };
  const reason = (input.reason ?? "").trim();
  if (reason.length < 5) return { ok: false, code: "INVALID", message: "Give the reason (at least 5 characters).", fieldErrors: { reason: "Give the reason." } };
  return asResult(() =>
    withTransaction(async (conn) => {
      const clearance = await lockClearance(input.clearanceId, conn);
      if (clearance.status !== "OPEN") throw new AssetError("STATE", "This exit clearance is already closed.");
      await conn.query("UPDATE asset_exit_clearances SET status = 'CANCELLED', cleared_by = ?, cleared_at = UTC_TIMESTAMP(), note = CONCAT_WS('\\n', note, ?) WHERE id = ?", [actor.id, `Cancelled: ${reason.slice(0, 450)}`, clearance.id]);
      await recordAudit({ actorUserId: actor.id, action: "ASSET_EXIT_CANCELLED", entityType: "ASSET_EXIT_CLEARANCE", entityId: clearance.id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { userId: clearance.user_id, reason } }, conn);
      return undefined;
    }),
  );
}

// ---- read models (the exit pages; exit_clearance capability) ----
export interface ClearanceSummary {
  id: number;
  userId: number;
  personName: string;
  loginId: string;
  departmentName: string | null;
  status: "OPEN" | "CLEARED" | "CANCELLED";
  lastWorkingDay: string | null;
  note: string | null;
  startedBy: string;
  closedBy: string | null;
  closedAt: Date | null;
  createdAt: Date;
  held: number;
}

const day = (value: Date | string | null): string | null => (value === null ? null : value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));
const SUMMARY_SQL = `SELECT x.id, x.user_id, u.name AS person_name, u.login_id, d.name AS department_name, x.status, x.last_working_day, x.note, sb.name AS started_by, cb.name AS closed_by, x.cleared_at, x.created_at,
       (SELECT COUNT(*) FROM asset_allocations al WHERE al.user_id = x.user_id AND al.end_at IS NULL) AS held
  FROM asset_exit_clearances x JOIN users u ON u.id = x.user_id LEFT JOIN departments d ON d.id = u.department_id
  JOIN users sb ON sb.id = x.started_by LEFT JOIN users cb ON cb.id = x.cleared_by`;
type SummaryRow = RowDataPacket & { id: number; user_id: number; person_name: string; login_id: string; department_name: string | null; status: ClearanceSummary["status"]; last_working_day: Date | string | null; note: string | null; started_by: string; closed_by: string | null; cleared_at: Date | null; created_at: Date; held: number };
const toSummary = (row: SummaryRow): ClearanceSummary => ({
  id: row.id,
  userId: row.user_id,
  personName: row.person_name,
  loginId: row.login_id,
  departmentName: row.department_name,
  status: row.status,
  lastWorkingDay: day(row.last_working_day),
  note: row.note,
  startedBy: row.started_by,
  closedBy: row.closed_by,
  closedAt: row.cleared_at,
  createdAt: row.created_at,
  held: Number(row.held),
});

export async function listClearances(state: "OPEN" | "CLOSED", db: Queryable = getDbPool()): Promise<ClearanceSummary[]> {
  const [rows] = await db.query<SummaryRow[]>(`${SUMMARY_SQL} WHERE x.status ${state === "OPEN" ? "= 'OPEN'" : "<> 'OPEN'"} ORDER BY x.id DESC LIMIT 200`);
  return rows.map(toSummary);
}

export interface ClearanceDetail extends ClearanceSummary {
  holding: HeldAsset[];
  seats: { id: number; licenseNo: string; name: string }[];
  returned: { assetId: number; assetTag: string | null; assetName: string; condition: string; returnedAt: Date; receivedBy: string; inspection: string | null }[];
}

export async function getClearance(id: number, db: Queryable = getDbPool()): Promise<ClearanceDetail | null> {
  const [rows] = await db.query<SummaryRow[]>(`${SUMMARY_SQL} WHERE x.id = ?`, [id]);
  const row = rows[0];
  if (!row) return null;
  const [holding, seats, [returned]] = await Promise.all([
    heldBy(row.user_id, db),
    openSeats(row.user_id, db),
    db.query<(RowDataPacket & { asset_id: number; asset_tag: string | null; name: string; reported_condition: string; returned_at: Date; received_by: string; inspection_result: string | null })[]>(
      "SELECT r.asset_id, a.asset_tag, a.name, r.reported_condition, r.returned_at, u.name AS received_by, r.inspection_result FROM asset_returns r JOIN assets a ON a.id = r.asset_id JOIN users u ON u.id = r.received_by WHERE r.exit_clearance_id = ? ORDER BY r.id",
      [id],
    ),
  ]);
  return {
    ...toSummary(row),
    holding,
    seats: seats.map((seat) => ({ id: seat.id, licenseNo: seat.licenseNo, name: seat.name })),
    returned: returned.map((item) => ({ assetId: item.asset_id, assetTag: item.asset_tag, assetName: item.name, condition: item.reported_condition, returnedAt: item.returned_at, receivedBy: item.received_by, inspection: item.inspection_result })),
  };
}
