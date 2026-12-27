import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { findAssetIdByTag, findAssetIdByToken } from "@/lib/db/repositories/assets.repository";
import { inScope } from "@/server/assets/permissions";
import { SCAN_KEY_RE, believableScanTime, parseScanValue } from "@/features/assets/qr/parse";
import type { AssetActor } from "@/server/assets/context";

// v1.128.0 (spec §9, modules 11–12): one scan (camera or typed Asset ID).
// Every scan is logged (asset_scan_log); scan_key is the device's
// idempotency key, so the same scan sent twice (a retry after a network
// error, an offline queue) is stored once and answers the first result.
// The asset's details are returned only to someone who may see the asset
// (IT staff, or the asset is held by them or their reporting tree: the same
// rule as the profile); a scan never returns financial, infrastructure or
// another person's data to anyone else. Reused by audit scanning (WORKER C)
// and the QR landing page (WORKER A1).

export type ScanOutcome = "FOUND" | "NOT_FOUND" | "NOT_ALLOWED";

export interface ScanInput {
  rawValue: string;
  scanKey: string;
  context?: "LOOKUP" | "AUDIT";
  auditId?: number | null;
  scannedAt?: string | Date | null;
}

// The minimum a permitted viewer needs to recognise the asset (no money, no infra).
export interface ScannedAsset {
  id: number;
  assetTag: string | null;
  name: string;
  categoryName: string;
  status: string;
  isDraft: boolean;
  holderName: string | null;
  departmentName: string | null;
  locationName: string | null;
}

export type ScanResult =
  | { ok: true; outcome: ScanOutcome; assetId: number | null; asset: ScannedAsset | null; replay: boolean }
  | { ok: false; code: "INVALID"; message: string };

type AssetRow = RowDataPacket & { id: number; asset_tag: string | null; name: string; category_name: string; status: string; is_draft: number; custodian_user_id: number | null; holder_name: string | null; department_name: string | null; location_name: string | null };

async function scannedAsset(assetId: number, db: Queryable): Promise<{ asset: ScannedAsset; custodianUserId: number | null } | null> {
  const [rows] = await db.query<AssetRow[]>(
    `SELECT a.id, a.asset_tag, a.name, c.name AS category_name, a.status, a.is_draft, a.custodian_user_id, u.name AS holder_name, d.name AS department_name, l.name AS location_name
       FROM assets a JOIN asset_categories c ON c.id = a.category_id
       LEFT JOIN users u ON u.id = a.custodian_user_id LEFT JOIN departments d ON d.id = a.department_id LEFT JOIN asset_locations l ON l.id = a.location_id
      WHERE a.id = ? AND a.deleted_at IS NULL`,
    [assetId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    custodianUserId: row.custodian_user_id,
    asset: { id: row.id, assetTag: row.asset_tag, name: row.name, categoryName: row.category_name, status: row.status, isDraft: Boolean(row.is_draft), holderName: row.holder_name, departmentName: row.department_name, locationName: row.location_name },
  };
}

// May this viewer see this asset? Staff: yes (a draft too); everyone else:
// only a registered asset held by them or someone in their reporting tree.
export function scanVisible(actor: Pick<AssetActor, "scope" | "staff">, asset: { isDraft: boolean; custodianUserId: number | null }): boolean {
  if (actor.staff) return true;
  if (asset.isDraft) return false;
  return inScope(actor.scope, asset.custodianUserId);
}

async function resolve(rawValue: string, db: Queryable): Promise<number | null> {
  const target = parseScanValue(rawValue);
  if (target.kind === "TOKEN") return findAssetIdByToken(target.token, db);
  if (target.kind === "TAG") return findAssetIdByTag(target.tag, db);
  return null;
}

export async function recordScan(input: ScanInput, actor: AssetActor, db: Queryable = getDbPool()): Promise<ScanResult> {
  const rawValue = (input.rawValue ?? "").trim().slice(0, 300);
  if (!rawValue) return { ok: false, code: "INVALID", message: "Nothing was scanned. Scan the label again or type the Asset ID." };
  if (!SCAN_KEY_RE.test(input.scanKey ?? "")) return { ok: false, code: "INVALID", message: "The scan couldn't be recorded. Reload the page and scan again." };
  const context = input.context === "AUDIT" ? "AUDIT" : "LOOKUP";
  const auditId = context === "AUDIT" && Number.isInteger(input.auditId) && (input.auditId ?? 0) > 0 ? input.auditId! : null;
  if (context === "AUDIT" && !auditId) return { ok: false, code: "INVALID", message: "Choose the audit you are scanning for." };

  // A replay (the same scan key from this person): the first answer.
  const earlier = await previous(actor.id, input.scanKey, db);
  if (earlier) return replayed(earlier, actor, db);

  const assetId = await resolve(rawValue, db);
  const found = assetId ? await scannedAsset(assetId, db) : null;
  const outcome: ScanOutcome = !found ? "NOT_FOUND" : scanVisible(actor, { isDraft: found.asset.isDraft, custodianUserId: found.custodianUserId }) ? "FOUND" : "NOT_ALLOWED";
  const scannedAt = believableScanTime(input.scannedAt ?? null);
  try {
    // The asset id is kept for NOT_ALLOWED too (the security trail); it is never shown back for it.
    await db.query("INSERT INTO asset_scan_log (scan_key, asset_id, raw_value, user_id, context, audit_id, outcome, scanned_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
      input.scanKey,
      found ? found.asset.id : null,
      rawValue,
      actor.id,
      context,
      auditId,
      outcome,
      scannedAt,
    ]);
  } catch (error) {
    if ((error as { code?: string })?.code !== "ER_DUP_ENTRY") throw error;
    // Two copies of the same scan arrived together: the one stored first answers.
    const first = await previous(actor.id, input.scanKey, db);
    if (first) return replayed(first, actor, db);
    throw error;
  }
  return outcome === "FOUND" ? { ok: true, outcome, assetId: found!.asset.id, asset: found!.asset, replay: false } : { ok: true, outcome, assetId: null, asset: null, replay: false };
}

type LogRow = RowDataPacket & { asset_id: number | null; outcome: string };
async function previous(userId: number, scanKey: string, db: Queryable): Promise<LogRow | null> {
  const [rows] = await db.query<LogRow[]>("SELECT asset_id, outcome FROM asset_scan_log WHERE user_id = ? AND scan_key = ?", [userId, scanKey]);
  return rows[0] ?? null;
}

async function replayed(row: LogRow, actor: AssetActor, db: Queryable): Promise<ScanResult> {
  const outcome = (["FOUND", "NOT_FOUND", "NOT_ALLOWED"].includes(row.outcome) ? row.outcome : "NOT_FOUND") as ScanOutcome;
  if (outcome !== "FOUND" || !row.asset_id) return { ok: true, outcome, assetId: null, asset: null, replay: true };
  // The details are read again, and only shown if the person may still see the asset.
  const found = await scannedAsset(row.asset_id, db);
  if (!found || !scanVisible(actor, { isDraft: found.asset.isDraft, custodianUserId: found.custodianUserId })) return { ok: true, outcome, assetId: null, asset: null, replay: true };
  return { ok: true, outcome, assetId: found.asset.id, asset: found.asset, replay: true };
}

// The person's own recent scans (the scan page's history). Asset details only
// for scans that found an asset the person may (still) see.
export interface ScanHistoryRow {
  id: number;
  rawValue: string;
  outcome: ScanOutcome;
  context: "LOOKUP" | "AUDIT";
  scannedAt: Date;
  assetId: number | null;
  assetTag: string | null;
  assetName: string | null;
}

export async function listMyScans(actor: AssetActor, limit = 20, db: Queryable = getDbPool()): Promise<ScanHistoryRow[]> {
  const [rows] = await db.query<(RowDataPacket & { id: number; raw_value: string; outcome: string; context: string; scanned_at: Date; asset_id: number | null; asset_tag: string | null; name: string | null; is_draft: number | null; custodian_user_id: number | null })[]>(
    `SELECT s.id, s.raw_value, s.outcome, s.context, s.scanned_at, s.asset_id, a.asset_tag, a.name, a.is_draft, a.custodian_user_id
       FROM asset_scan_log s LEFT JOIN assets a ON a.id = s.asset_id AND a.deleted_at IS NULL
      WHERE s.user_id = ? ORDER BY s.scanned_at DESC, s.id DESC LIMIT ?`,
    [actor.id, Math.min(Math.max(limit, 1), 100)],
  );
  return rows.map((row) => {
    const visible = row.outcome === "FOUND" && row.asset_id !== null && row.name !== null && scanVisible(actor, { isDraft: Boolean(row.is_draft), custodianUserId: row.custodian_user_id });
    return {
      id: row.id,
      // A raw value is what the person scanned or typed themselves.
      rawValue: row.raw_value,
      outcome: (["FOUND", "NOT_FOUND", "NOT_ALLOWED"].includes(row.outcome) ? row.outcome : "NOT_FOUND") as ScanOutcome,
      context: row.context === "AUDIT" ? "AUDIT" : "LOOKUP",
      scannedAt: row.scanned_at,
      assetId: visible ? row.asset_id : null,
      assetTag: visible ? row.asset_tag : null,
      assetName: visible ? row.name : null,
    };
  });
}
