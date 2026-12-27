import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { getAsset, type AssetDetail } from "@/lib/db/repositories/assets.repository";
import { can, inScope, redact, type AssetViewer, type AssetScope } from "@/server/assets/permissions";

// v1.128.0 (spec §9 "secure asset profile"): who may open one asset, and the
// small read models of the profile, My assets and the QR landing page. One
// rule everywhere (profile page, QR landing, the asset files route): staff
// (view_all) see every asset; anyone else only an asset held by them or by
// someone in their whole reporting tree. Everything else is "not found".

export interface AssetViewerScope extends AssetViewer {
  scope: AssetScope;
}

export function mayViewAsset(viewer: AssetViewerScope, asset: { custodianUserId: number | null }): boolean {
  return can(viewer, "view_all") || inScope(viewer.scope, asset.custodianUserId);
}

// Purchase paperwork and internal notes are kept from non-staff (the
// compact profile): redact() already removes the financial and infra fields.
const STAFF_ONLY_FIELDS = ["poNumber", "invoiceNo", "invoiceDate", "vendorId", "vendorName", "notes", "createdByName", "importBatchId"] as const;

// redact() for interface types (its generic takes a Record; an interface isn't one to TypeScript).
export function redactRow<T extends object>(viewer: AssetViewer, row: T): T {
  return redact(viewer, row as unknown as Record<string, unknown>) as unknown as T;
}

export function redactForViewer(viewer: AssetViewerScope, asset: AssetDetail): AssetDetail {
  const copy = redactRow(viewer, asset) as AssetDetail & Record<string, unknown>;
  if (!can(viewer, "view_all")) for (const key of STAFF_ONLY_FIELDS) copy[key] = null;
  return copy;
}

// The asset as this viewer may see it, or null (missing, deleted or not theirs).
export async function viewableAsset(id: number, viewer: AssetViewerScope, db: Queryable = getDbPool()): Promise<AssetDetail | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const asset = await getAsset(id, db);
  if (!asset || !mayViewAsset(viewer, asset)) return null;
  return redactForViewer(viewer, asset);
}

export interface MaintenanceRow {
  id: number;
  maintNo: string;
  kind: string;
  complaint: string;
  status: string;
  technician: string | null;
  vendorName: string | null;
  createdAt: Date;
  closedAt: Date | null;
  cost: string | null; // financial viewers only
}

export async function assetMaintenance(assetId: number, viewer: AssetViewer, db: Queryable = getDbPool()): Promise<MaintenanceRow[]> {
  const [rows] = await db.query<(RowDataPacket & Record<string, unknown>)[]>(
    `SELECT m.id, m.maint_no, m.kind, m.complaint, m.status, m.technician, v.name AS vendor_name, m.created_at, m.closed_at, m.cost
       FROM asset_maintenance m LEFT JOIN asset_vendors v ON v.id = m.vendor_id
      WHERE m.asset_id = ? ORDER BY m.created_at DESC, m.id DESC LIMIT 200`,
    [assetId],
  );
  const financial = can(viewer, "view_financial");
  return rows.map((row) => ({
    id: Number(row.id),
    maintNo: String(row.maint_no),
    kind: String(row.kind),
    complaint: String(row.complaint),
    status: String(row.status),
    technician: (row.technician as string | null) ?? null,
    vendorName: (row.vendor_name as string | null) ?? null,
    createdAt: row.created_at as Date,
    closedAt: (row.closed_at as Date | null) ?? null,
    cost: financial && row.cost !== null ? String(row.cost) : null,
  }));
}

export interface HandoverRow {
  id: number;
  handoverNo: string;
  kind: "ISSUE" | "RETURN";
  issuedByName: string | null;
  note: string | null;
  acknowledgedAt: Date | null;
  createdAt: Date;
  assets: { id: number; assetTag: string | null; name: string }[];
}

// One person's handover documents (newest first), with the assets on each.
export async function handoversOf(userId: number, options: { pendingOnly?: boolean } = {}, db: Queryable = getDbPool()): Promise<HandoverRow[]> {
  const [rows] = await db.query<(RowDataPacket & Record<string, unknown>)[]>(
    `SELECT h.id, h.handover_no, h.kind, ib.name AS issued_by_name, h.note, h.acknowledged_at, h.created_at
       FROM asset_handovers h LEFT JOIN users ib ON ib.id = h.issued_by
      WHERE h.user_id = ?${options.pendingOnly ? " AND h.kind = 'ISSUE' AND h.acknowledged_at IS NULL" : ""}
      ORDER BY h.created_at DESC, h.id DESC LIMIT 200`,
    [userId],
  );
  if (!rows.length) return [];
  const ids = rows.map((row) => Number(row.id));
  // Issue documents list their allocations (a return receipt has no allocation link: its PDF lists the assets).
  const [items] = await db.query<(RowDataPacket & { handover_id: number; id: number; asset_tag: string | null; name: string })[]>(
    "SELECT al.handover_id, a.id, a.asset_tag, a.name FROM asset_allocations al JOIN assets a ON a.id = al.asset_id WHERE al.handover_id IN (?) ORDER BY a.asset_tag",
    [ids],
  );
  const byHandover = new Map<number, HandoverRow["assets"]>();
  for (const item of items) {
    const list = byHandover.get(Number(item.handover_id)) ?? [];
    list.push({ id: Number(item.id), assetTag: item.asset_tag, name: item.name });
    byHandover.set(Number(item.handover_id), list);
  }
  return rows.map((row) => ({
    id: Number(row.id),
    handoverNo: String(row.handover_no),
    kind: row.kind === "RETURN" ? "RETURN" : "ISSUE",
    issuedByName: (row.issued_by_name as string | null) ?? null,
    note: (row.note as string | null) ?? null,
    acknowledgedAt: (row.acknowledged_at as Date | null) ?? null,
    createdAt: row.created_at as Date,
    assets: byHandover.get(Number(row.id)) ?? [],
  }));
}

// The QR landing page's minimum: the Asset ID only (nothing about the holder, money or network).
export async function assetTagOnly(id: number, db: Queryable = getDbPool()): Promise<{ assetTag: string | null } | null> {
  const [rows] = await db.query<(RowDataPacket & { asset_tag: string | null })[]>("SELECT asset_tag FROM assets WHERE id = ? AND deleted_at IS NULL", [id]);
  return rows[0] ? { assetTag: rows[0].asset_tag } : null;
}
