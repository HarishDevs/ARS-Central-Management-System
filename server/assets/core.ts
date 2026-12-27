import "server-only";
import { randomBytes } from "node:crypto";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { canTransition, isStatus, nextStatus, ACTION_LABEL, type AssetStatus, type LifecycleAction } from "@/server/assets/lifecycle";

// v1.128.0: the shared building blocks every IT Assets service uses inside
// its transaction: row locks, the lifecycle transition (the only code that
// writes assets.status), the immutable history, number series and settings.

export class AssetError extends Error {
  constructor(
    public readonly code: "NOT_FOUND" | "INVALID" | "CONFLICT" | "FORBIDDEN" | "STATE",
    message: string,
    public readonly fieldErrors?: Record<string, string>,
  ) {
    super(message);
  }
}

export type AssetResult<T = undefined> = { ok: true; value: T; message?: string } | { ok: false; code: AssetError["code"]; message: string; fieldErrors?: Record<string, string> };

// Runs a service body and turns an AssetError (or a duplicate-key race) into a result.
export async function asResult<T>(work: () => Promise<T>, message?: string): Promise<AssetResult<T>> {
  try {
    return { ok: true, value: await work(), ...(message ? { message } : {}) };
  } catch (error) {
    if (error instanceof AssetError) return { ok: false, code: error.code, message: error.message, ...(error.fieldErrors ? { fieldErrors: error.fieldErrors } : {}) };
    if ((error as { code?: string })?.code === "ER_DUP_ENTRY") return { ok: false, code: "CONFLICT", message: "Someone else just did this, or the value is already in use. Reload and try again." };
    throw error;
  }
}

export interface LockedAsset {
  id: number;
  assetTag: string | null;
  name: string;
  status: AssetStatus;
  isDraft: boolean;
  custodianUserId: number | null;
  departmentId: number | null;
  locationId: number | null;
  categoryId: number;
  rowVersion: number;
  deleted: boolean;
}

type LockRow = RowDataPacket & { id: number; asset_tag: string | null; name: string; status: string; is_draft: number; custodian_user_id: number | null; department_id: number | null; location_id: number | null; category_id: number; row_version: number; deleted_at: Date | null };

const toLocked = (row: LockRow): LockedAsset => ({
  id: row.id,
  assetTag: row.asset_tag,
  name: row.name,
  status: isStatus(row.status) ? row.status : "RECEIVED",
  isDraft: Boolean(row.is_draft),
  custodianUserId: row.custodian_user_id,
  departmentId: row.department_id,
  locationId: row.location_id,
  categoryId: row.category_id,
  rowVersion: row.row_version,
  deleted: row.deleted_at !== null,
});

// Locks assets in id order (no deadlock between two multi-asset actions).
export async function lockAssets(ids: readonly number[], conn: PoolConnection): Promise<Map<number, LockedAsset>> {
  const unique = [...new Set(ids)].sort((a, b) => a - b);
  const map = new Map<number, LockedAsset>();
  if (!unique.length) return map;
  const [rows] = await conn.query<LockRow[]>(
    "SELECT id, asset_tag, name, status, is_draft, custodian_user_id, department_id, location_id, category_id, row_version, deleted_at FROM assets WHERE id IN (?) ORDER BY id FOR UPDATE",
    [unique],
  );
  for (const row of rows) map.set(row.id, toLocked(row));
  return map;
}

export async function lockAsset(id: number, conn: PoolConnection): Promise<LockedAsset> {
  const asset = (await lockAssets([id], conn)).get(id);
  if (!asset || asset.deleted) throw new AssetError("NOT_FOUND", "Asset not found.");
  return asset;
}

export const label = (asset: { assetTag: string | null; name: string }) => (asset.assetTag ? `${asset.assetTag} ${asset.name}` : asset.name);

export interface EventInput {
  type: string;
  summary: string;
  actorId: number | null;
  fromStatus?: string | null;
  toStatus?: string | null;
  payload?: Record<string, unknown> | null;
}

// The immutable history (never updated or deleted).
export async function appendEvent(assetId: number, event: EventInput, db: Queryable): Promise<void> {
  await db.query<ResultSetHeader>("INSERT INTO asset_events (asset_id, event_type, from_status, to_status, actor_id, summary, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)", [
    assetId,
    event.type,
    event.fromStatus ?? null,
    event.toStatus ?? null,
    event.actorId,
    event.summary.slice(0, 500),
    event.payload ? JSON.stringify(event.payload) : null,
  ]);
}

// The only writer of assets.status: checks the transition table, writes the
// status (and any extra columns), bumps row_version and records history + audit.
export async function transition(
  asset: LockedAsset,
  action: LifecycleAction,
  actor: { id: number; sessionId?: string | null; ipAddress?: string | null },
  conn: PoolConnection,
  options: { hasOpenAllocation?: boolean; set?: Record<string, unknown>; summary?: string; payload?: Record<string, unknown> } = {},
): Promise<AssetStatus> {
  if (asset.isDraft) throw new AssetError("STATE", `${label(asset)} is still a draft. Submit it first.`);
  const to = nextStatus(asset.status, action, options.hasOpenAllocation ?? false);
  if (!to || !canTransition(asset.status, to, action)) throw new AssetError("STATE", `${label(asset)} is ${asset.status.replace(/_/g, " ").toLowerCase()}: "${ACTION_LABEL[action]}" isn't possible from there.`);
  const set: Record<string, unknown> = { ...(options.set ?? {}), status: to };
  const columns = Object.keys(set);
  await conn.query<ResultSetHeader>(`UPDATE assets SET ${columns.map((column) => `\`${column}\` = ?`).join(", ")}, row_version = row_version + 1, updated_by = ? WHERE id = ?`, [...columns.map((column) => set[column]), actor.id, asset.id]);
  await appendEvent(asset.id, { type: action, summary: options.summary ?? ACTION_LABEL[action], actorId: actor.id, fromStatus: asset.status, toStatus: to, payload: options.payload ?? null }, conn);
  await recordAudit({ actorUserId: actor.id, action: `ASSET_${action}`, entityType: "ASSET", entityId: asset.id, sessionId: actor.sessionId ?? null, ipAddress: actor.ipAddress ?? null, metadata: { from: asset.status, to, ...(options.payload ?? {}) } }, conn);
  asset.status = to;
  asset.rowVersion += 1;
  return to;
}

// Number series: ARS-LAP-00001 style asset IDs and TRF-2026-00001 style document numbers.
export async function nextNumber(series: string, conn: PoolConnection): Promise<number> {
  await conn.query("INSERT IGNORE INTO asset_sequences (series, next_value) VALUES (?, 1)", [series]);
  const [rows] = await conn.query<(RowDataPacket & { next_value: number })[]>("SELECT next_value FROM asset_sequences WHERE series = ? FOR UPDATE", [series]);
  const value = Number(rows[0]?.next_value ?? 1);
  await conn.query("UPDATE asset_sequences SET next_value = next_value + 1 WHERE series = ?", [series]);
  return value;
}

export async function documentNumber(prefix: "TRF" | "HND" | "MNT" | "AUD" | "DSP" | "RET" | "LIC" | "IMP", conn: PoolConnection, at = new Date()): Promise<string> {
  const year = at.getUTCFullYear();
  const value = await nextNumber(`${prefix}:${year}`, conn);
  return `${prefix}-${year}-${String(value).padStart(5, "0")}`;
}

// The Asset ID: the format from settings ({PREFIX}, {SEQn}, {YYYY}); it is
// never reused or changed. A clash (format changed by hand) moves on to the next number.
export function formatAssetId(format: string, prefix: string, sequence: number, year: number): string {
  return format
    .replace(/\{PREFIX\}/g, prefix)
    .replace(/\{YYYY\}/g, String(year))
    .replace(/\{SEQ(\d)?\}/g, (_match, digits: string | undefined) => String(sequence).padStart(Number(digits ?? 5), "0"));
}

export async function nextAssetTag(prefix: string, conn: PoolConnection): Promise<string> {
  const settings = await getAssetSettings(conn);
  for (let attempt = 0; attempt < 50; attempt++) {
    const sequence = await nextNumber(`ASSET:${prefix}`, conn);
    const tag = formatAssetId(settings.idFormat, prefix, sequence, new Date().getUTCFullYear());
    const [rows] = await conn.query<RowDataPacket[]>("SELECT 1 FROM assets WHERE asset_tag = ? LIMIT 1", [tag]);
    if (!rows.length) return tag;
  }
  throw new AssetError("CONFLICT", "Couldn't make a new Asset ID. Check the Asset ID format in IT Assets settings.");
}

export const newQrToken = (): string => randomBytes(16).toString("base64url").slice(0, 22);

// ---- module settings (asset_settings; IT Assets admins edit them) ----
export interface AssetSettings {
  idFormat: string;
  fyStartMonth: number;
  warrantyAlertDays: number;
  amcAlertDays: number;
  licenseAlertDays: number;
  maintenanceOverdueDays: number;
  maintenanceTicketTypeId: number | null;
  offlineScanning: boolean;
  handoverTerms: string;
}

export const SETTING_RULES: Record<keyof AssetSettings, { key: string; label: string; check: (value: string) => string | null }> = {
  idFormat: { key: "id_format", label: "Asset ID format ({PREFIX} = category prefix, {SEQ5} = 5-digit number, {YYYY} = year)", check: (v) => (/^[A-Z0-9\-/]{0,10}\{PREFIX\}[A-Z0-9\-/{}Y]*\{SEQ[3-8]?\}[A-Z0-9\-/]{0,6}$/.test(v) && v.length <= 40 ? null : "Use capital letters, digits, - or /, with {PREFIX} and {SEQ5} (e.g. ARS-{PREFIX}-{SEQ5}).") },
  fyStartMonth: { key: "fy_start_month", label: "Financial year starts in month (4 = April)", check: (v) => (/^(1[0-2]|[1-9])$/.test(v) ? null : "Use a month number from 1 to 12.") },
  warrantyAlertDays: { key: "warranty_alert_days", label: "Warn this many days before a warranty ends", check: days },
  amcAlertDays: { key: "amc_alert_days", label: "Warn this many days before an AMC ends", check: days },
  licenseAlertDays: { key: "license_alert_days", label: "Warn this many days before a licence or subscription renews", check: days },
  maintenanceOverdueDays: { key: "maintenance_overdue_days", label: "A repair with no due date is overdue after (days)", check: days },
  maintenanceTicketTypeId: { key: "maintenance_ticket_type_id", label: "Ticket form for repairs (optional: a CMS ticket is raised and linked for each repair)", check: (v) => (v === "" || /^\d{1,10}$/.test(v) ? null : "Choose a ticket form.") },
  offlineScanning: { key: "offline_scanning", label: "Allow audit scans to queue on the phone when offline (sent when back online, each scan once)", check: (v) => (v === "ON" || v === "OFF" ? null : "ON or OFF.") },
  handoverTerms: { key: "handover_terms", label: "Handover terms the employee acknowledges", check: (v) => (v.trim().length >= 10 && v.length <= 500 ? null : "Use 10 to 500 characters.") },
};
function days(value: string): string | null {
  return /^\d{1,3}$/.test(value) && Number(value) >= 1 && Number(value) <= 365 ? null : "Use 1 to 365 days.";
}

const DEFAULTS: Record<string, string> = {
  id_format: "ARS-{PREFIX}-{SEQ5}",
  fy_start_month: "4",
  warranty_alert_days: "30",
  amc_alert_days: "30",
  license_alert_days: "30",
  maintenance_overdue_days: "7",
  maintenance_ticket_type_id: "",
  offline_scanning: "ON",
  handover_terms: "I have received the asset(s) listed above in good working condition. I will use them for company work only, keep them safe, and return them on request or when I leave.",
};

export async function getAssetSettings(db: Queryable = getDbPool()): Promise<AssetSettings> {
  const [rows] = await db.query<(RowDataPacket & { setting_key: string; value: string })[]>("SELECT setting_key, value FROM asset_settings");
  const raw: Record<string, string> = { ...DEFAULTS };
  for (const row of rows) raw[row.setting_key] = row.value;
  const number = (key: string, fallback: number) => (Number.isFinite(Number(raw[key])) && raw[key] !== "" ? Number(raw[key]) : fallback);
  return {
    idFormat: raw.id_format ?? DEFAULTS.id_format!,
    fyStartMonth: number("fy_start_month", 4),
    warrantyAlertDays: number("warranty_alert_days", 30),
    amcAlertDays: number("amc_alert_days", 30),
    licenseAlertDays: number("license_alert_days", 30),
    maintenanceOverdueDays: number("maintenance_overdue_days", 7),
    maintenanceTicketTypeId: raw.maintenance_ticket_type_id ? Number(raw.maintenance_ticket_type_id) : null,
    offlineScanning: raw.offline_scanning !== "OFF",
    handoverTerms: raw.handover_terms ?? DEFAULTS.handover_terms!,
  };
}

// Today in India as YYYY-MM-DD (dates are stored as plain dates; timestamps in UTC).
export function todayIndia(at = new Date()): string {
  return new Date(at.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}
