import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { listAssets, type AssetListItem } from "@/lib/db/repositories/assets.repository";
import { stockLevel, type StockLevel } from "@/features/assets/movements/stock";
import type { AssetActor } from "@/server/assets/context";
import type { AssetStatus } from "@/server/assets/lifecycle";

// v1.128.0 (spec §8, module 10): read models of the movements hub
// (allocate / transfer / return / inspection / stock). Only for people with
// the "move" capability (the page checks it), who see the whole register.

type Row = RowDataPacket & Record<string, unknown>;
const n = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));
const s = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));

// Assets of some statuses (each status a separate listAssets call), merged and sorted by Asset ID.
export async function assetsInStatuses(statuses: AssetStatus[], actor: AssetActor, options: { q?: string; limit?: number } = {}): Promise<{ items: AssetListItem[]; more: boolean }> {
  const limit = options.limit ?? 500;
  const lists = await Promise.all(statuses.map((status) => listAssets({ status, q: options.q }, actor.scope, { pageSize: limit, sort: "tag", dir: "asc" })));
  const items = lists.flatMap((list) => list.items).sort((a, b) => (a.assetTag ?? "").localeCompare(b.assetTag ?? ""));
  return { items: items.slice(0, limit), more: lists.some((list) => list.total > list.items.length) || items.length > limit };
}

// Active people's departments (the allocation's department defaults to the person's).
export async function departmentOfPeople(db: Queryable = getDbPool()): Promise<Record<number, number | null>> {
  const [rows] = await db.query<Row[]>("SELECT id, department_id FROM users WHERE active = TRUE");
  return Object.fromEntries(rows.map((row) => [Number(row.id), n(row.department_id)]));
}

export async function activeLocations(db: Queryable = getDbPool()): Promise<{ id: number; name: string }[]> {
  const [rows] = await db.query<Row[]>("SELECT id, name FROM asset_locations WHERE active = TRUE ORDER BY name");
  return rows.map((row) => ({ id: Number(row.id), name: String(row.name) }));
}

export async function activeDepartments(db: Queryable = getDbPool()): Promise<{ id: number; name: string }[]> {
  const [rows] = await db.query<Row[]>("SELECT id, name FROM departments WHERE active = TRUE ORDER BY name");
  return rows.map((row) => ({ id: Number(row.id), name: String(row.name) }));
}

export interface TransferRow {
  id: number;
  transferNo: string;
  assetId: number;
  assetTag: string | null;
  assetName: string;
  fromUser: string | null;
  toUser: string | null;
  fromDepartment: string | null;
  toDepartment: string | null;
  fromLocation: string | null;
  toLocation: string | null;
  reason: string;
  status: string;
  failureReason: string | null;
  requestId: number | null;
  requestNo: string | null;
  requestedBy: string | null;
  createdAt: Date;
  completedAt: Date | null;
}

export async function listTransfers(filter: { status?: "OPEN" | "DONE" | null; assetId?: number | null } = {}, limit = 50, db: Queryable = getDbPool()): Promise<TransferRow[]> {
  const where: string[] = ["1 = 1"];
  const params: unknown[] = [];
  if (filter.status === "OPEN") where.push("t.status IN ('PENDING_APPROVAL', 'APPROVED')");
  if (filter.status === "DONE") where.push("t.status NOT IN ('PENDING_APPROVAL', 'APPROVED')");
  if (filter.assetId) {
    where.push("t.asset_id = ?");
    params.push(filter.assetId);
  }
  const [rows] = await db.query<Row[]>(
    `SELECT t.id, t.transfer_no, t.asset_id, a.asset_tag, a.name AS asset_name, fu.name AS from_user, tu.name AS to_user, fd.name AS from_department, td.name AS to_department,
            fl.name AS from_location, tl.name AS to_location, t.reason, t.status, t.failure_reason, t.request_id, r.request_no, rb.name AS requested_by, t.created_at, t.completed_at
       FROM asset_transfers t
       JOIN assets a ON a.id = t.asset_id
       LEFT JOIN users fu ON fu.id = t.from_user_id LEFT JOIN users tu ON tu.id = t.to_user_id
       LEFT JOIN departments fd ON fd.id = t.from_department_id LEFT JOIN departments td ON td.id = t.to_department_id
       LEFT JOIN asset_locations fl ON fl.id = t.from_location_id LEFT JOIN asset_locations tl ON tl.id = t.to_location_id
       LEFT JOIN approval_requests r ON r.id = t.request_id
       LEFT JOIN users rb ON rb.id = t.requested_by
      WHERE ${where.join(" AND ")}
      ORDER BY t.id DESC LIMIT ?`,
    [...params, Math.min(limit, 200)],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    transferNo: String(row.transfer_no),
    assetId: Number(row.asset_id),
    assetTag: s(row.asset_tag),
    assetName: String(row.asset_name),
    fromUser: s(row.from_user),
    toUser: s(row.to_user),
    fromDepartment: s(row.from_department),
    toDepartment: s(row.to_department),
    fromLocation: s(row.from_location),
    toLocation: s(row.to_location),
    reason: String(row.reason),
    status: String(row.status),
    failureReason: s(row.failure_reason),
    requestId: n(row.request_id),
    requestNo: s(row.request_no),
    requestedBy: s(row.requested_by),
    createdAt: row.created_at as Date,
    completedAt: (row.completed_at as Date | null) ?? null,
  }));
}

// People holding at least one asset now (the Return tab's picker).
export async function holdersNow(db: Queryable = getDbPool()): Promise<{ id: number; label: string; detail?: string; count: number }[]> {
  const [rows] = await db.query<Row[]>(
    `SELECT u.id, u.name, u.login_id, d.name AS department_name, COUNT(*) AS held
       FROM asset_allocations al JOIN users u ON u.id = al.user_id LEFT JOIN departments d ON d.id = u.department_id
      WHERE al.end_at IS NULL GROUP BY u.id, u.name, u.login_id, d.name ORDER BY u.name`,
  );
  return rows.map((row) => ({ id: Number(row.id), label: `${String(row.name)} - ${String(row.login_id)}`, detail: [s(row.department_name), `${Number(row.held)} held`].filter(Boolean).join(" · "), count: Number(row.held) }));
}

export interface HeldAsset {
  allocationId: number;
  assetId: number;
  assetTag: string | null;
  assetName: string;
  categoryName: string;
  status: AssetStatus;
  condition: string;
  serialNo: string | null;
  startAt: Date;
  expectedReturnOn: string | null;
  handoverId: number | null;
  handoverNo: string | null;
  acknowledgedAt: Date | null;
}

// A person's open allocations (what they hold now).
export async function heldBy(userId: number, db: Queryable = getDbPool()): Promise<HeldAsset[]> {
  const [rows] = await db.query<Row[]>(
    `SELECT al.id AS allocation_id, a.id AS asset_id, a.asset_tag, a.name, c.name AS category_name, a.status, a.asset_condition, a.serial_no,
            al.start_at, al.expected_return_on, al.handover_id, h.handover_no, h.acknowledged_at
       FROM asset_allocations al JOIN assets a ON a.id = al.asset_id JOIN asset_categories c ON c.id = a.category_id
       LEFT JOIN asset_handovers h ON h.id = al.handover_id
      WHERE al.user_id = ? AND al.end_at IS NULL
      ORDER BY a.asset_tag`,
    [userId],
  );
  return rows.map((row) => ({
    allocationId: Number(row.allocation_id),
    assetId: Number(row.asset_id),
    assetTag: s(row.asset_tag),
    assetName: String(row.name),
    categoryName: String(row.category_name),
    status: row.status as AssetStatus,
    condition: String(row.asset_condition),
    serialNo: s(row.serial_no),
    startAt: row.start_at as Date,
    expectedReturnOn: row.expected_return_on ? (row.expected_return_on instanceof Date ? row.expected_return_on.toISOString().slice(0, 10) : String(row.expected_return_on).slice(0, 10)) : null,
    handoverId: n(row.handover_id),
    handoverNo: s(row.handover_no),
    acknowledgedAt: (row.acknowledged_at as Date | null) ?? null,
  }));
}

export async function holderOfAsset(assetId: number, db: Queryable = getDbPool()): Promise<number | null> {
  const [rows] = await db.query<Row[]>("SELECT user_id FROM asset_allocations WHERE asset_id = ? AND end_at IS NULL", [assetId]);
  return rows[0] ? Number(rows[0].user_id) : null;
}

export interface InspectionItem {
  assetId: number;
  assetTag: string | null;
  assetName: string;
  categoryName: string;
  status: AssetStatus;
  condition: string;
  why: string; // the latest event's summary: returned, found, repair closed, received…
  whyType: string;
  since: Date;
  hasOpenAllocation: boolean;
}

// The inspection queue: assets waiting for IT's check (UNDER_INSPECTION —
// returned, found after missing, out of repair — or RECEIVED, new stock).
export async function inspectionQueue(db: Queryable = getDbPool()): Promise<InspectionItem[]> {
  const [rows] = await db.query<Row[]>(
    `SELECT a.id, a.asset_tag, a.name, c.name AS category_name, a.status, a.asset_condition, a.updated_at,
            (SELECT e.summary FROM asset_events e WHERE e.asset_id = a.id ORDER BY e.id DESC LIMIT 1) AS why,
            (SELECT e.event_type FROM asset_events e WHERE e.asset_id = a.id AND e.to_status = a.status ORDER BY e.id DESC LIMIT 1) AS why_type,
            (SELECT e.created_at FROM asset_events e WHERE e.asset_id = a.id AND e.to_status = a.status ORDER BY e.id DESC LIMIT 1) AS since,
            EXISTS (SELECT 1 FROM asset_allocations al WHERE al.asset_id = a.id AND al.end_at IS NULL) AS has_open
       FROM assets a JOIN asset_categories c ON c.id = a.category_id
      WHERE a.deleted_at IS NULL AND a.is_draft = FALSE AND a.status IN ('UNDER_INSPECTION', 'RECEIVED')
      ORDER BY since IS NULL, since, a.id
      LIMIT 500`,
  );
  return rows.map((row) => ({
    assetId: Number(row.id),
    assetTag: s(row.asset_tag),
    assetName: String(row.name),
    categoryName: String(row.category_name),
    status: row.status as AssetStatus,
    condition: String(row.asset_condition),
    why: s(row.why) ?? "",
    whyType: s(row.why_type) ?? "",
    since: ((row.since as Date | null) ?? (row.updated_at as Date)),
    hasOpenAllocation: Boolean(Number(row.has_open)),
  }));
}

export interface StockRow {
  categoryId: number;
  categoryName: string;
  isConsumable: boolean;
  isAccessory: boolean;
  available: number;
  reserved: number;
  received: number;
  allocated: number;
  lowStockLevel: number | null;
  level: StockLevel;
}

// Stock by category (module 10): consumables are counted the same way (no separate ledger).
export async function stockByCategory(db: Queryable = getDbPool()): Promise<StockRow[]> {
  const [rows] = await db.query<Row[]>(
    `SELECT c.id, c.name, c.is_consumable, c.is_accessory, c.low_stock_level,
            SUM(a.status = 'AVAILABLE') AS available, SUM(a.status = 'RESERVED') AS reserved, SUM(a.status = 'RECEIVED') AS received, SUM(a.status = 'ALLOCATED') AS allocated
       FROM asset_categories c
       LEFT JOIN assets a ON a.category_id = c.id AND a.deleted_at IS NULL AND a.is_draft = FALSE
      WHERE c.active = TRUE
      GROUP BY c.id, c.name, c.is_consumable, c.is_accessory, c.low_stock_level
      ORDER BY c.name`,
  );
  return rows.map((row) => {
    const counts = { available: Number(row.available ?? 0), reserved: Number(row.reserved ?? 0), received: Number(row.received ?? 0) };
    const lowStockLevel = n(row.low_stock_level);
    return {
      categoryId: Number(row.id),
      categoryName: String(row.name),
      isConsumable: Boolean(row.is_consumable),
      isAccessory: Boolean(row.is_accessory),
      ...counts,
      allocated: Number(row.allocated ?? 0),
      lowStockLevel,
      level: stockLevel(counts, lowStockLevel),
    };
  });
}

// Recent handovers issued (the Allocate tab's "recently issued" list).
export async function recentHandovers(limit = 15, db: Queryable = getDbPool()): Promise<{ id: number; handoverNo: string; person: string; issuedBy: string; at: Date; acknowledgedAt: Date | null; assets: number }[]> {
  const [rows] = await db.query<Row[]>(
    `SELECT h.id, h.handover_no, u.name AS person, ib.name AS issued_by, h.created_at, h.acknowledged_at, (SELECT COUNT(*) FROM asset_allocations al WHERE al.handover_id = h.id) AS assets
       FROM asset_handovers h JOIN users u ON u.id = h.user_id JOIN users ib ON ib.id = h.issued_by
      WHERE h.kind = 'ISSUE' ORDER BY h.id DESC LIMIT ?`,
    [limit],
  );
  return rows.map((row) => ({ id: Number(row.id), handoverNo: String(row.handover_no), person: String(row.person), issuedBy: String(row.issued_by), at: row.created_at as Date, acknowledgedAt: (row.acknowledged_at as Date | null) ?? null, assets: Number(row.assets) }));
}
