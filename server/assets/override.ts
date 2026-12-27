import "server-only";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { AssetError, appendEvent, asResult, label, lockAsset, type AssetResult } from "@/server/assets/core";
import { ASSET_STATUSES, STATUS_LABEL, isStatus, type AssetStatus } from "@/server/assets/lifecycle";

// v1.128.0 (owner's standing rule "Super Admin full control: every
// modification possible from Super Admin → Control"): the IT Assets entry of
// Super Admin → Control. A Super Admin can find any asset (drafts, retired and
// disposed ones too), open it, force its status with a reason, and archive /
// un-archive it. Everything is Super Admin only (anyone else gets "Not
// found."), runs in one transaction with the asset row locked, appends an
// SA_OVERRIDE / SA_ARCHIVED event to the asset's immutable history and writes
// an audit entry.
//
// Not here, on purpose:
//   - the Asset ID never changes (spec §6), not even from Control;
//   - no "Deleted items" bin for assets: the bin's "Delete permanently" would
//     have to delete the asset's immutable history (asset_events, allocations,
//     handovers), which the module never does. A draft is thrown away with
//     Discard draft in IT Assets (soft delete, kept in the history).
//   - approval requests raised by IT Assets (transfer, retire, write-off,
//     dispose, depreciation) are ordinary approval requests: Control's
//     Approvals entry changes them, and the approval engine applies the asset
//     side when they finish (server/approvals/service.ts mutate() →
//     syncAssetApproval).

export interface OverrideActor {
  id: number;
  roles: readonly string[];
  sessionId?: string | null;
  ipAddress?: string | null;
}

const NOT_FOUND = "Not found.";
export const ASSET_REASON_MIN = 10;
const isSuper = (actor: { roles: readonly string[] }) => actor.roles.includes("SUPER_ADMIN");
const refuse = <T>(): AssetResult<T> => ({ ok: false, code: "NOT_FOUND", message: NOT_FOUND });

// Pure: the reason every override needs (kept in the history and the audit log).
export function checkOverrideReason(raw: string): { ok: true; reason: string } | { ok: false; message: string } {
  const reason = (raw ?? "").trim();
  if (reason.length < ASSET_REASON_MIN) return { ok: false, message: `Give a reason of at least ${ASSET_REASON_MIN} characters.` };
  if (reason.length > 500) return { ok: false, message: "Keep the reason under 500 characters." };
  return { ok: true, reason };
}

// Pure: statuses that keep the holder's open allocation. Any other forced
// status closes it (the asset is no longer with that person).
export const KEEPS_ALLOCATION: readonly AssetStatus[] = ["ALLOCATED", "UNDER_REPAIR"];
export const keepsAllocation = (status: AssetStatus) => KEEPS_ALLOCATION.includes(status);
// Statuses in which the asset is out of service (their dates are set on the way in, cleared on the way out).
const OUT_OF_SERVICE: readonly AssetStatus[] = ["RETIRED", "DISPOSED"];

// Pure: what a forced status change does besides the status (for the page's
// "What happens" line and the service). null = refused, with the reason.
export function forcePlan(from: AssetStatus, to: AssetStatus, hasOpenAllocation: boolean): { error: string } | { closeAllocation: boolean; setRetiredAt: boolean; setDisposedAt: boolean; clearOutDates: boolean } {
  if (from === to) return { error: `It is already ${STATUS_LABEL[to].toLowerCase()}.` };
  if (to === "ALLOCATED" && !hasOpenAllocation) return { error: "It isn't allocated to anyone. Set it to Available, then allocate it in IT Assets (with a handover)." };
  return {
    closeAllocation: hasOpenAllocation && !keepsAllocation(to),
    setRetiredAt: to === "RETIRED" || to === "DISPOSED",
    setDisposedAt: to === "DISPOSED",
    clearOutDates: OUT_OF_SERVICE.includes(from) && !OUT_OF_SERVICE.includes(to),
  };
}

// ---- finding assets --------------------------------------------------------------------------
export type AssetControlState = "ANY" | "DRAFT" | "IN_SERVICE" | "OUT" | "ARCHIVED";
export const ASSET_CONTROL_STATES: readonly [AssetControlState, string][] = [
  ["ANY", "Any"],
  ["DRAFT", "Drafts"],
  ["IN_SERVICE", "In service"],
  ["OUT", "Retired or disposed"],
  ["ARCHIVED", "Archived"],
];
export const ASSET_SEARCH_LIMIT = 50;

export interface AssetControlItem {
  id: number;
  assetTag: string | null;
  name: string;
  status: AssetStatus;
  isDraft: boolean;
  categoryName: string;
  serialNo: string | null;
  holderName: string | null;
  archivedAt: Date | null;
  createdAt: Date;
}

const like = (q: string) => `%${q.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
type Row = RowDataPacket & Record<string, unknown>;
const toItem = (row: Row): AssetControlItem => ({
  id: Number(row.id),
  assetTag: row.asset_tag === null ? null : String(row.asset_tag),
  name: String(row.name),
  status: isStatus(String(row.status)) ? (String(row.status) as AssetStatus) : "RECEIVED",
  isDraft: Boolean(row.is_draft),
  categoryName: String(row.category_name ?? ""),
  serialNo: row.serial_no === null || row.serial_no === undefined ? null : String(row.serial_no),
  holderName: row.holder_name === null || row.holder_name === undefined ? null : String(row.holder_name),
  archivedAt: (row.archived_at as Date | null) ?? null,
  createdAt: row.created_at as Date,
});

const LIST_SELECT = `SELECT a.id, a.asset_tag, a.name, a.status, a.is_draft, a.serial_no, a.archived_at, a.created_at, c.name AS category_name, u.name AS holder_name
  FROM assets a JOIN asset_categories c ON c.id = a.category_id LEFT JOIN users u ON u.id = a.custodian_user_id`;

export async function searchAssetsForControl(
  filter: { q?: string; status?: string | null; state?: AssetControlState },
  actor: { roles: readonly string[] },
  db: Queryable = getDbPool(),
): Promise<AssetControlItem[]> {
  if (!isSuper(actor)) return [];
  const where = ["a.deleted_at IS NULL"];
  const params: unknown[] = [];
  const q = (filter.q ?? "").trim().slice(0, 100);
  if (q) {
    where.push("(a.asset_tag LIKE ? OR a.name LIKE ? OR a.serial_no LIKE ? OR u.name LIKE ?)");
    params.push(like(q), like(q), like(q), like(q));
  }
  if (filter.status && isStatus(filter.status)) {
    where.push("a.status = ? AND a.is_draft = FALSE");
    params.push(filter.status);
  }
  const state = filter.state ?? "ANY";
  if (state === "DRAFT") where.push("a.is_draft = TRUE");
  if (state === "IN_SERVICE") where.push("a.is_draft = FALSE AND a.status NOT IN ('RETIRED', 'DISPOSED') AND a.archived_at IS NULL");
  if (state === "OUT") where.push("a.is_draft = FALSE AND a.status IN ('RETIRED', 'DISPOSED') AND a.archived_at IS NULL");
  if (state === "ARCHIVED") where.push("a.archived_at IS NOT NULL");
  const [rows] = await db.query<Row[]>(`${LIST_SELECT} WHERE ${where.join(" AND ")} ORDER BY a.id DESC LIMIT ${ASSET_SEARCH_LIMIT}`, params);
  return rows.map(toItem);
}

// ---- one asset -------------------------------------------------------------------------------
export interface AssetControlDetail extends AssetControlItem {
  rowVersion: number;
  locationName: string | null;
  departmentName: string | null;
  warrantyEnd: string | null;
  openAllocation: { id: number; userName: string; since: Date; expectedReturnOn: string | null } | null;
  openRequests: { kind: string; requestId: number; requestNo: string }[];
  recentOverrides: { at: Date; summary: string; actorName: string | null }[];
}

const dateText = (value: unknown): string | null => (value instanceof Date ? value.toISOString().slice(0, 10) : value ? String(value).slice(0, 10) : null);

export async function loadAssetForControl(id: number, actor: { roles: readonly string[] }, db: Queryable = getDbPool()): Promise<AssetControlDetail | null> {
  if (!isSuper(actor) || !Number.isInteger(id) || id <= 0) return null;
  const [rows] = await db.query<Row[]>(
    `SELECT a.id, a.asset_tag, a.name, a.status, a.is_draft, a.serial_no, a.archived_at, a.created_at, a.row_version, a.warranty_end,
            c.name AS category_name, u.name AS holder_name, l.name AS location_name, d.name AS department_name
       FROM assets a JOIN asset_categories c ON c.id = a.category_id LEFT JOIN users u ON u.id = a.custodian_user_id
       LEFT JOIN asset_locations l ON l.id = a.location_id LEFT JOIN departments d ON d.id = a.department_id
      WHERE a.id = ? AND a.deleted_at IS NULL`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  const [allocations] = await db.query<Row[]>(
    "SELECT al.id, al.start_at, al.expected_return_on, u.name AS user_name FROM asset_allocations al JOIN users u ON u.id = al.user_id WHERE al.asset_id = ? AND al.end_at IS NULL LIMIT 1",
    [id],
  );
  const open = allocations[0];
  const [requests] = await db.query<Row[]>(
    `SELECT l.kind, r.id AS request_id, r.request_no FROM asset_approval_links l JOIN approval_requests r ON r.id = l.request_id
      WHERE l.applied_at IS NULL AND r.deleted_at IS NULL AND r.status IN ('IN_PROGRESS', 'ON_HOLD', 'CHANGES_REQUIRED')
        AND ((l.kind = 'TRANSFER' AND l.ref_id IN (SELECT id FROM asset_transfers WHERE asset_id = ?))
          OR (l.kind IN ('RETIRE', 'WRITE_OFF') AND l.ref_id IN (SELECT id FROM asset_retirements WHERE asset_id = ?))
          OR (l.kind = 'DISPOSE' AND l.ref_id IN (SELECT id FROM asset_disposals WHERE asset_id = ?)))
      ORDER BY r.id LIMIT 10`,
    [id, id, id],
  );
  const [events] = await db.query<Row[]>(
    "SELECT e.created_at, e.summary, u.name AS actor_name FROM asset_events e LEFT JOIN users u ON u.id = e.actor_id WHERE e.asset_id = ? AND e.event_type LIKE 'SA\\_%' ORDER BY e.id DESC LIMIT 10",
    [id],
  );
  return {
    ...toItem(row),
    rowVersion: Number(row.row_version),
    locationName: row.location_name ? String(row.location_name) : null,
    departmentName: row.department_name ? String(row.department_name) : null,
    warrantyEnd: dateText(row.warranty_end),
    openAllocation: open ? { id: Number(open.id), userName: String(open.user_name), since: open.start_at as Date, expectedReturnOn: dateText(open.expected_return_on) } : null,
    openRequests: requests.map((r) => ({ kind: String(r.kind), requestId: Number(r.request_id), requestNo: String(r.request_no) })),
    recentOverrides: events.map((e) => ({ at: e.created_at as Date, summary: String(e.summary), actorName: e.actor_name ? String(e.actor_name) : null })),
  };
}

// ---- force status ----------------------------------------------------------------------------
async function openAllocationRow(assetId: number, conn: PoolConnection): Promise<{ id: number; userId: number } | null> {
  const [rows] = await conn.query<(RowDataPacket & { id: number; user_id: number })[]>("SELECT id, user_id FROM asset_allocations WHERE asset_id = ? AND end_at IS NULL FOR UPDATE", [assetId]);
  return rows[0] ? { id: rows[0].id, userId: rows[0].user_id } : null;
}

export async function forceAssetStatus(
  id: number,
  input: { status: string; reason: string; expectedVersion?: number | null },
  actor: OverrideActor,
): Promise<AssetResult<{ from: AssetStatus; to: AssetStatus; allocationClosed: boolean }>> {
  if (!isSuper(actor)) return refuse();
  const checked = checkOverrideReason(input.reason);
  if (!checked.ok) return { ok: false, code: "INVALID", message: checked.message, fieldErrors: { reason: checked.message } };
  if (!isStatus(input.status)) return { ok: false, code: "INVALID", message: "Choose one of the statuses.", fieldErrors: { status: "Choose a status." } };
  const to = input.status;
  const reason = checked.reason;
  return asResult(
    () =>
      withTransaction(async (conn) => {
        const asset = await lockAsset(id, conn).catch((error: unknown) => {
          if (error instanceof AssetError) throw new AssetError("NOT_FOUND", NOT_FOUND);
          throw error;
        });
        if (input.expectedVersion != null && input.expectedVersion !== asset.rowVersion) throw new AssetError("CONFLICT", "Someone else just changed this asset. Reload and try again.");
        if (asset.isDraft) throw new AssetError("STATE", `${label(asset)} is still a draft: it has no status yet. Submit it in IT Assets first.`);
        const [archived] = await conn.query<(RowDataPacket & { archived_at: Date | null })[]>("SELECT archived_at FROM assets WHERE id = ?", [id]);
        if (archived[0]?.archived_at) throw new AssetError("STATE", "It is archived (read-only). Un-archive it first.");
        const allocation = await openAllocationRow(asset.id, conn);
        const plan = forcePlan(asset.status, to, allocation !== null);
        if ("error" in plan) throw new AssetError("STATE", plan.error, { status: plan.error });
        const from = asset.status;
        if (plan.closeAllocation && allocation) {
          // asset_allocations.end_reason is an ENUM without SA_OVERRIDE; CORRECTION is the
          // existing value for "closed by a correction". The event below says it was Super Admin.
          await conn.query("UPDATE asset_allocations SET end_at = UTC_TIMESTAMP(), end_reason = 'CORRECTION', closed_by = ?, note = ? WHERE id = ?", [actor.id, `Super Admin override: ${reason}`.slice(0, 500), allocation.id]);
        }
        const set: Record<string, unknown> = { status: to };
        if (plan.closeAllocation) set.custodian_user_id = null;
        if (plan.clearOutDates) Object.assign(set, { retired_at: null, disposed_at: null });
        // THE ONE DELIBERATE EXCEPTION to "assets.status is written only by
        // transition()" (server/assets/core.ts): a Super Admin override from
        // Control sets any of the 13 statuses, outside the transition table,
        // with a mandatory reason, an SA_OVERRIDE event and an audit entry.
        await conn.query(
          `UPDATE assets SET ${Object.keys(set)
            .map((column) => `\`${column}\` = ?`)
            .join(", ")}${plan.setRetiredAt ? ", retired_at = COALESCE(retired_at, UTC_TIMESTAMP())" : ""}${plan.setDisposedAt ? ", disposed_at = COALESCE(disposed_at, UTC_TIMESTAMP())" : ""}, row_version = row_version + 1, updated_by = ? WHERE id = ?`,
          [...Object.values(set), actor.id, asset.id],
        );
        const payload = { reason, allocationClosed: plan.closeAllocation, ...(plan.closeAllocation && allocation ? { allocationId: allocation.id, fromUserId: allocation.userId } : {}) };
        await appendEvent(asset.id, { type: "SA_OVERRIDE", summary: `Super Admin set the status from ${STATUS_LABEL[from]} to ${STATUS_LABEL[to]}: ${reason}`, actorId: actor.id, fromStatus: from, toStatus: to, payload }, conn);
        await recordAudit(
          { actorUserId: actor.id, action: "SUPERADMIN_ASSET_OVERRIDE", entityType: "ASSET", entityId: asset.id, sessionId: actor.sessionId ?? null, ipAddress: actor.ipAddress ?? null, metadata: { assetTag: asset.assetTag, from, to, ...payload } },
          conn,
        );
        return { from, to, allocationClosed: plan.closeAllocation };
      }),
    `Status set to ${STATUS_LABEL[to]}. The asset's history shows it as changed by Super Admin.`,
  );
}

// ---- archive / un-archive ----------------------------------------------------------------------
// Like Control's other modules (D-456): only a finished asset (retired or
// disposed) is archived; an archived asset is read-only for overrides.
export async function archiveAssetForControl(id: number, rawReason: string, actor: OverrideActor, archive = true): Promise<AssetResult> {
  if (!isSuper(actor)) return refuse();
  const checked = checkOverrideReason(rawReason);
  if (!checked.ok) return { ok: false, code: "INVALID", message: checked.message, fieldErrors: { reason: checked.message } };
  const reason = checked.reason;
  return asResult(
    () =>
      withTransaction(async (conn) => {
        const asset = await lockAsset(id, conn).catch((error: unknown) => {
          if (error instanceof AssetError) throw new AssetError("NOT_FOUND", NOT_FOUND);
          throw error;
        });
        const [rows] = await conn.query<(RowDataPacket & { archived_at: Date | null })[]>("SELECT archived_at FROM assets WHERE id = ?", [id]);
        const archivedAt = rows[0]?.archived_at ?? null;
        if (archive) {
          if (archivedAt) throw new AssetError("STATE", "It is already archived.");
          if (asset.isDraft || !OUT_OF_SERVICE.includes(asset.status)) throw new AssetError("STATE", "Only a retired or disposed asset can be archived. Force the status first if it really is out of service.");
          await conn.query("UPDATE assets SET archived_at = UTC_TIMESTAMP(), archived_by = ?, row_version = row_version + 1 WHERE id = ?", [actor.id, id]);
        } else {
          if (!archivedAt) throw new AssetError("STATE", "It isn't archived.");
          await conn.query("UPDATE assets SET archived_at = NULL, archived_by = NULL, row_version = row_version + 1 WHERE id = ?", [id]);
        }
        const type = archive ? "SA_ARCHIVED" : "SA_UNARCHIVED";
        await appendEvent(asset.id, { type, summary: `Super Admin ${archive ? "archived" : "un-archived"} it: ${reason}`, actorId: actor.id, payload: { reason } }, conn);
        await recordAudit(
          { actorUserId: actor.id, action: archive ? "SUPERADMIN_ARCHIVED" : "SUPERADMIN_UNARCHIVED", entityType: "ASSET", entityId: asset.id, sessionId: actor.sessionId ?? null, ipAddress: actor.ipAddress ?? null, metadata: { assetTag: asset.assetTag, reason } },
          conn,
        );
        return undefined;
      }),
    archive ? "Archived." : "Un-archived.",
  );
}

export { ASSET_STATUSES, STATUS_LABEL };
