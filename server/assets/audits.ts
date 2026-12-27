import "server-only";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { findAssetIdByTag, findAssetIdByToken } from "@/lib/db/repositories/assets.repository";
import { AssetError, appendEvent, asResult, documentNumber, label, lockAsset, transition, todayIndia, type AssetResult } from "@/server/assets/core";
import { IN_SERVICE } from "@/server/assets/lifecycle";
import { SCAN_KEY_RE, believableScanTime, parseScanValue } from "@/features/assets/qr/parse";
import { can } from "@/server/assets/permissions";
import { queueAssetMessages, sendQueued, type AssetMessage } from "@/server/assets/notify";
import type { AssetActor } from "@/server/assets/context";

// v1.128.0 (spec §12, §4 modules 16-17): physical audits.
// - An audit manager creates an audit (location and/or department, dates,
//   auditors). The expected list is a snapshot of the registered, in-service
//   assets that match (where each should be and with whom); it is taken at
//   creation and taken again when the audit starts (nothing is scanned yet).
// - Assigned auditors (or an audit manager) scan: each scan carries a client
//   key (UUID). asset_scan_log is unique on (user, key), so a replayed scan
//   (a retry, or an offline queue sent twice) changes nothing and gets the
//   stored answer. A later scan of the same asset wins (by the time the phone
//   scanned it, so a late offline scan can't overwrite a newer one).
// - Submit: expected assets never scanned become MISSING.
// - Reconciliation (audit_reconcile): each discrepancy gets a resolution,
//   applied at once and never changed afterwards; ACCEPT_FOUND moves the
//   asset's location/department (AUDIT_CORRECTION event) but never its holder
//   (a different holder needs a transfer, with its approval); MARK_MISSING
//   goes through the lifecycle (transition MARK_MISSING). Approving the
//   reconciliation needs every discrepancy resolved.

export const AUDIT_RESULTS = ["PENDING", "VERIFIED", "MISMATCH", "MISSING", "UNEXPECTED"] as const;
export type AuditResultCode = (typeof AUDIT_RESULTS)[number];
export const RESOLUTIONS = ["ACCEPT_FOUND", "KEEP_RECORD", "MARK_MISSING", "NO_ACTION"] as const;
export type Resolution = (typeof RESOLUTIONS)[number];
export const RESOLUTION_LABEL: Record<Resolution, string> = {
  ACCEPT_FOUND: "Accept what was found (update the record)",
  KEEP_RECORD: "Keep the record as it is",
  MARK_MISSING: "Mark the asset missing",
  NO_ACTION: "No action",
};
export const RESULT_LABEL: Record<AuditResultCode, string> = { PENDING: "Not scanned yet", VERIFIED: "Verified", MISMATCH: "Mismatch", MISSING: "Missing", UNEXPECTED: "Not expected here" };
export type AuditStatus = "PLANNED" | "IN_PROGRESS" | "SUBMITTED" | "RECONCILED" | "CANCELLED";
export const AUDIT_STATUS_LABEL: Record<AuditStatus, string> = { PLANNED: "Planned", IN_PROGRESS: "In progress", SUBMITTED: "Submitted for reconciliation", RECONCILED: "Reconciled", CANCELLED: "Cancelled" };
const CONDITIONS = ["NEW", "GOOD", "FAIR", "POOR", "DAMAGED"] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const idOf = (value: unknown): number | null => (typeof value === "number" && Number.isInteger(value) && value > 0 ? value : typeof value === "string" && /^\d{1,10}$/.test(value) ? Number(value) : null);
const dayText = (value: Date | string | null): string | null => (value === null ? null : typeof value === "string" ? value.slice(0, 10) : value.toISOString().slice(0, 10));

// ---- QR / Asset ID parsing: the scanner's own rule (features/assets/qr/parse.ts) ----
// The audit scan is logged in asset_scan_log by this file, inside the same
// transaction as the audit item (not through server/assets/scan.ts
// recordScan, which logs on its own), so a stored scan key always matches a
// stored result.
async function resolveAsset(raw: string, db: Queryable): Promise<number | null> {
  const target = parseScanValue(raw);
  if (target.kind === "TOKEN") return findAssetIdByToken(target.token, db);
  if (target.kind === "TAG") return findAssetIdByTag(target.tag, db);
  return null;
}

// ---- who may do what ----
async function isAuditor(auditId: number, userId: number, db: Queryable): Promise<boolean> {
  const [rows] = await db.query<RowDataPacket[]>("SELECT 1 FROM asset_audit_auditors WHERE audit_id = ? AND user_id = ?", [auditId, userId]);
  return rows.length > 0;
}

// May this person open the audit (list, detail)? Staff, or one of its auditors.
export async function canSeeAudit(auditId: number, actor: AssetActor, db: Queryable = getDbPool()): Promise<boolean> {
  if (can(actor, "view_all")) return true;
  return isAuditor(auditId, actor.id, db);
}

export async function canScanAudit(auditId: number, actor: AssetActor, db: Queryable = getDbPool()): Promise<boolean> {
  if (can(actor, "audit_manage")) return true;
  return isAuditor(auditId, actor.id, db);
}

// ---- reads ----
export interface AuditListRow {
  id: number;
  auditNo: string;
  title: string;
  status: AuditStatus;
  locationName: string | null;
  departmentName: string | null;
  startsOn: string | null;
  dueOn: string | null;
  createdByName: string | null;
  expected: number;
  scanned: number;
  discrepancies: number;
  auditorNames: string[];
}

export async function listAudits(actor: AssetActor, filter: { status?: string | null } = {}, db: Queryable = getDbPool()): Promise<AuditListRow[]> {
  const parts = ["1 = 1"];
  const params: unknown[] = [];
  if (!can(actor, "view_all")) {
    parts.push("EXISTS (SELECT 1 FROM asset_audit_auditors x WHERE x.audit_id = au.id AND x.user_id = ?)");
    params.push(actor.id);
  }
  if (filter.status && (Object.keys(AUDIT_STATUS_LABEL) as string[]).includes(filter.status)) {
    parts.push("au.status = ?");
    params.push(filter.status);
  }
  const [rows] = await db.query<(RowDataPacket & Record<string, unknown>)[]>(
    `SELECT au.id, au.audit_no, au.title, au.status, l.name AS location_name, d.name AS department_name, au.starts_on, au.due_on, u.name AS created_by_name,
            (SELECT COUNT(*) FROM asset_audit_items i WHERE i.audit_id = au.id AND i.expected = TRUE) AS expected_count,
            (SELECT COUNT(*) FROM asset_audit_items i WHERE i.audit_id = au.id AND i.result <> 'PENDING' AND i.result <> 'MISSING') AS scanned_count,
            (SELECT COUNT(*) FROM asset_audit_items i WHERE i.audit_id = au.id AND i.result IN ('MISMATCH', 'MISSING', 'UNEXPECTED')) AS discrepancy_count,
            (SELECT GROUP_CONCAT(au2.name ORDER BY au2.name SEPARATOR '|') FROM asset_audit_auditors aa JOIN users au2 ON au2.id = aa.user_id WHERE aa.audit_id = au.id) AS auditor_names
       FROM asset_audits au
       LEFT JOIN asset_locations l ON l.id = au.location_id
       LEFT JOIN departments d ON d.id = au.department_id
       LEFT JOIN users u ON u.id = au.created_by
      WHERE ${parts.join(" AND ")}
      ORDER BY au.id DESC LIMIT 300`,
    params,
  );
  return rows.map((row) => ({
    id: Number(row.id),
    auditNo: String(row.audit_no),
    title: String(row.title),
    status: row.status as AuditStatus,
    locationName: (row.location_name as string | null) ?? null,
    departmentName: (row.department_name as string | null) ?? null,
    startsOn: dayText(row.starts_on as Date | null),
    dueOn: dayText(row.due_on as Date | null),
    createdByName: (row.created_by_name as string | null) ?? null,
    expected: Number(row.expected_count),
    scanned: Number(row.scanned_count),
    discrepancies: Number(row.discrepancy_count),
    auditorNames: row.auditor_names ? String(row.auditor_names).split("|") : [],
  }));
}

export interface AuditDetail {
  id: number;
  auditNo: string;
  title: string;
  status: AuditStatus;
  locationId: number | null;
  locationName: string | null;
  departmentId: number | null;
  departmentName: string | null;
  startsOn: string | null;
  dueOn: string | null;
  createdByName: string | null;
  submittedAt: Date | null;
  submittedByName: string | null;
  reconciledAt: Date | null;
  reconciledByName: string | null;
  reconcileNote: string | null;
  auditors: { id: number; name: string }[];
}

export async function getAudit(auditId: number, db: Queryable = getDbPool()): Promise<AuditDetail | null> {
  const [rows] = await db.query<(RowDataPacket & Record<string, unknown>)[]>(
    `SELECT au.*, l.name AS location_name, d.name AS department_name, u.name AS created_by_name, s.name AS submitted_by_name, r.name AS reconciled_by_name
       FROM asset_audits au
       LEFT JOIN asset_locations l ON l.id = au.location_id
       LEFT JOIN departments d ON d.id = au.department_id
       LEFT JOIN users u ON u.id = au.created_by
       LEFT JOIN users s ON s.id = au.submitted_by
       LEFT JOIN users r ON r.id = au.reconciled_by
      WHERE au.id = ?`,
    [auditId],
  );
  const row = rows[0];
  if (!row) return null;
  const [auditors] = await db.query<(RowDataPacket & { id: number; name: string })[]>("SELECT u.id, u.name FROM asset_audit_auditors aa JOIN users u ON u.id = aa.user_id WHERE aa.audit_id = ? ORDER BY u.name", [auditId]);
  return {
    id: Number(row.id),
    auditNo: String(row.audit_no),
    title: String(row.title),
    status: row.status as AuditStatus,
    locationId: row.location_id === null ? null : Number(row.location_id),
    locationName: (row.location_name as string | null) ?? null,
    departmentId: row.department_id === null ? null : Number(row.department_id),
    departmentName: (row.department_name as string | null) ?? null,
    startsOn: dayText(row.starts_on as Date | null),
    dueOn: dayText(row.due_on as Date | null),
    createdByName: (row.created_by_name as string | null) ?? null,
    submittedAt: (row.submitted_at as Date | null) ?? null,
    submittedByName: (row.submitted_by_name as string | null) ?? null,
    reconciledAt: (row.reconciled_at as Date | null) ?? null,
    reconciledByName: (row.reconciled_by_name as string | null) ?? null,
    reconcileNote: (row.reconcile_note as string | null) ?? null,
    auditors: auditors.map((a) => ({ id: Number(a.id), name: String(a.name) })),
  };
}

export interface AuditItemRow {
  id: number;
  assetId: number;
  assetTag: string | null;
  assetName: string;
  assetStatus: string;
  expected: boolean;
  expectedLocationId: number | null;
  expectedLocationName: string | null;
  expectedUserId: number | null;
  expectedUserName: string | null;
  result: AuditResultCode;
  foundLocationId: number | null;
  foundLocationName: string | null;
  foundUserId: number | null;
  foundUserName: string | null;
  foundCondition: string | null;
  note: string | null;
  scannedByName: string | null;
  scannedAt: Date | null;
  resolution: Resolution | null;
  resolvedByName: string | null;
  resolvedAt: Date | null;
}

export async function listAuditItems(auditId: number, filter: { result?: string | null } = {}, db: Queryable = getDbPool()): Promise<AuditItemRow[]> {
  const parts = ["i.audit_id = ?"];
  const params: unknown[] = [auditId];
  if (filter.result === "DISCREPANCY") parts.push("i.result IN ('MISMATCH', 'MISSING', 'UNEXPECTED')");
  else if (filter.result && (AUDIT_RESULTS as readonly string[]).includes(filter.result)) {
    parts.push("i.result = ?");
    params.push(filter.result);
  }
  const [rows] = await db.query<(RowDataPacket & Record<string, unknown>)[]>(
    `SELECT i.*, a.asset_tag, a.name AS asset_name, a.status AS asset_status, el.name AS expected_location_name, eu.name AS expected_user_name,
            fl.name AS found_location_name, fu.name AS found_user_name, sb.name AS scanned_by_name, rb.name AS resolved_by_name
       FROM asset_audit_items i
       JOIN assets a ON a.id = i.asset_id
       LEFT JOIN asset_locations el ON el.id = i.expected_location_id
       LEFT JOIN users eu ON eu.id = i.expected_user_id
       LEFT JOIN asset_locations fl ON fl.id = i.found_location_id
       LEFT JOIN users fu ON fu.id = i.found_user_id
       LEFT JOIN users sb ON sb.id = i.scanned_by
       LEFT JOIN users rb ON rb.id = i.resolved_by
      WHERE ${parts.join(" AND ")}
      ORDER BY FIELD(i.result, 'MISMATCH', 'UNEXPECTED', 'MISSING', 'PENDING', 'VERIFIED'), a.asset_tag, i.id
      LIMIT 5000`,
    params,
  );
  return rows.map((row) => ({
    id: Number(row.id),
    assetId: Number(row.asset_id),
    assetTag: (row.asset_tag as string | null) ?? null,
    assetName: String(row.asset_name),
    assetStatus: String(row.asset_status),
    expected: Boolean(row.expected),
    expectedLocationId: row.expected_location_id === null ? null : Number(row.expected_location_id),
    expectedLocationName: (row.expected_location_name as string | null) ?? null,
    expectedUserId: row.expected_user_id === null ? null : Number(row.expected_user_id),
    expectedUserName: (row.expected_user_name as string | null) ?? null,
    result: row.result as AuditResultCode,
    foundLocationId: row.found_location_id === null ? null : Number(row.found_location_id),
    foundLocationName: (row.found_location_name as string | null) ?? null,
    foundUserId: row.found_user_id === null ? null : Number(row.found_user_id),
    foundUserName: (row.found_user_name as string | null) ?? null,
    foundCondition: (row.found_condition as string | null) ?? null,
    note: (row.note as string | null) ?? null,
    scannedByName: (row.scanned_by_name as string | null) ?? null,
    scannedAt: (row.scanned_at as Date | null) ?? null,
    resolution: (row.resolution as Resolution | null) ?? null,
    resolvedByName: (row.resolved_by_name as string | null) ?? null,
    resolvedAt: (row.resolved_at as Date | null) ?? null,
  }));
}

export interface AuditCounts {
  expected: number;
  pending: number;
  verified: number;
  mismatch: number;
  missing: number;
  unexpected: number;
  unresolved: number;
}

export async function auditCounts(auditId: number, db: Queryable = getDbPool()): Promise<AuditCounts> {
  const [rows] = await db.query<(RowDataPacket & Record<string, unknown>)[]>(
    `SELECT SUM(expected = TRUE) AS expected_n, SUM(result = 'PENDING') AS pending_n, SUM(result = 'VERIFIED') AS verified_n, SUM(result = 'MISMATCH') AS mismatch_n,
            SUM(result = 'MISSING') AS missing_n, SUM(result = 'UNEXPECTED') AS unexpected_n,
            SUM(result IN ('MISMATCH', 'MISSING', 'UNEXPECTED') AND resolution IS NULL) AS unresolved_n
       FROM asset_audit_items WHERE audit_id = ?`,
    [auditId],
  );
  const row: Record<string, unknown> = rows[0] ?? {};
  const n = (key: string) => Number(row[key] ?? 0);
  return { expected: n("expected_n"), pending: n("pending_n"), verified: n("verified_n"), mismatch: n("mismatch_n"), missing: n("missing_n"), unexpected: n("unexpected_n"), unresolved: n("unresolved_n") };
}

// ---- create / start / cancel ----
export interface CreateAuditInput {
  title: string;
  locationId?: number | string | null;
  departmentId?: number | string | null;
  startsOn: string;
  dueOn: string;
  auditorIds: (number | string)[];
}

async function snapshotExpected(auditId: number, locationId: number | null, departmentId: number | null, conn: PoolConnection): Promise<number> {
  await conn.query("DELETE FROM asset_audit_items WHERE audit_id = ? AND result = 'PENDING' AND expected = TRUE AND scan_key IS NULL", [auditId]);
  const parts = ["a.is_draft = FALSE", "a.deleted_at IS NULL", "a.status IN (?)"];
  const params: unknown[] = [IN_SERVICE];
  if (locationId) {
    parts.push("a.location_id = ?");
    params.push(locationId);
  }
  if (departmentId) {
    parts.push("a.department_id = ?");
    params.push(departmentId);
  }
  const [result] = await conn.query<ResultSetHeader>(
    `INSERT IGNORE INTO asset_audit_items (audit_id, asset_id, expected, expected_location_id, expected_user_id, result)
     SELECT ?, a.id, TRUE, a.location_id, a.custodian_user_id, 'PENDING' FROM assets a WHERE ${parts.join(" AND ")} ORDER BY a.id`,
    [auditId, ...params],
  );
  return result.affectedRows;
}

export async function createAudit(input: CreateAuditInput, actor: AssetActor): Promise<AssetResult<{ auditId: number; auditNo: string; expected: number }>> {
  if (!can(actor, "audit_manage")) return { ok: false, code: "FORBIDDEN", message: "You can't create audits." };
  const fieldErrors: Record<string, string> = {};
  const title = input.title.trim();
  if (title.length < 3 || title.length > 200) fieldErrors.title = "Give the audit a title (3 to 200 characters).";
  const locationId = input.locationId === "" || input.locationId === null || input.locationId === undefined ? null : idOf(input.locationId);
  const departmentId = input.departmentId === "" || input.departmentId === null || input.departmentId === undefined ? null : idOf(input.departmentId);
  if (input.locationId && !locationId) fieldErrors.locationId = "Choose a location.";
  if (input.departmentId && !departmentId) fieldErrors.departmentId = "Choose a department.";
  if (!DATE_RE.test(input.startsOn)) fieldErrors.startsOn = "Give the start date.";
  if (!DATE_RE.test(input.dueOn)) fieldErrors.dueOn = "Give the due date.";
  else if (DATE_RE.test(input.startsOn) && input.dueOn < input.startsOn) fieldErrors.dueOn = "The due date can't be before the start date.";
  const auditorIds = [...new Set(input.auditorIds.map(idOf).filter((id): id is number => id !== null))];
  if (!auditorIds.length) fieldErrors.auditorIds = "Choose at least one auditor.";
  if (auditorIds.length > 20) fieldErrors.auditorIds = "Choose at most 20 auditors.";
  if (Object.keys(fieldErrors).length) return { ok: false, code: "INVALID", message: Object.values(fieldErrors)[0]!, fieldErrors };
  let outbox: number[] = [];
  const result = await asResult(() =>
    withTransaction(async (conn) => {
      if (locationId) {
        const [loc] = await conn.query<RowDataPacket[]>("SELECT 1 FROM asset_locations WHERE id = ? AND active = TRUE", [locationId]);
        if (!loc.length) throw new AssetError("INVALID", "Choose an active location.", { locationId: "Choose an active location." });
      }
      if (departmentId) {
        const [dep] = await conn.query<RowDataPacket[]>("SELECT 1 FROM departments WHERE id = ?", [departmentId]);
        if (!dep.length) throw new AssetError("INVALID", "Choose a department.", { departmentId: "Choose a department." });
      }
      const [people] = await conn.query<(RowDataPacket & { id: number; name: string })[]>("SELECT id, name FROM users WHERE id IN (?) AND active = TRUE", [auditorIds]);
      if (people.length !== auditorIds.length) throw new AssetError("INVALID", "Choose active people as auditors.", { auditorIds: "Choose active people." });
      const auditNo = await documentNumber("AUD", conn);
      const [made] = await conn.query<ResultSetHeader>("INSERT INTO asset_audits (audit_no, title, location_id, department_id, starts_on, due_on, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)", [
        auditNo,
        title,
        locationId,
        departmentId,
        input.startsOn,
        input.dueOn,
        actor.id,
      ]);
      const auditId = made.insertId;
      for (const id of auditorIds) await conn.query("INSERT INTO asset_audit_auditors (audit_id, user_id) VALUES (?, ?)", [auditId, id]);
      const expected = await snapshotExpected(auditId, locationId, departmentId, conn);
      await recordAudit({ actorUserId: actor.id, action: "ASSET_AUDIT_CREATED", entityType: "ASSET_AUDIT", entityId: auditId, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { auditNo, locationId, departmentId, auditors: auditorIds, expected } }, conn);
      const messages: AssetMessage[] = people
        .filter((person) => person.id !== actor.id)
        .map((person) => ({ eventType: "ASSET_AUDIT", userId: person.id, title: `Audit ${auditNo}: you are an auditor`, message: `${actor.name} made you an auditor for "${title}" (${auditNo}), ${input.startsOn} to ${input.dueOn}. Scan the assets from the audit's scan screen on your phone.`, path: `/users/it-assets/audits/${auditId}` }));
      outbox = await queueAssetMessages(messages, conn);
      return { auditId, auditNo, expected };
    }),
  );
  if (result.ok) await sendQueued(outbox);
  return result.ok ? { ...result, message: `Audit ${result.value.auditNo} created with ${result.value.expected} expected asset${result.value.expected === 1 ? "" : "s"}.` } : result;
}

async function lockAudit(auditId: number, conn: PoolConnection): Promise<{ id: number; auditNo: string; status: AuditStatus; locationId: number | null; departmentId: number | null; title: string }> {
  const [rows] = await conn.query<(RowDataPacket & { id: number; audit_no: string; status: AuditStatus; location_id: number | null; department_id: number | null; title: string })[]>(
    "SELECT id, audit_no, status, location_id, department_id, title FROM asset_audits WHERE id = ? FOR UPDATE",
    [auditId],
  );
  const row = rows[0];
  if (!row) throw new AssetError("NOT_FOUND", "Audit not found.");
  return { id: row.id, auditNo: row.audit_no, status: row.status, locationId: row.location_id, departmentId: row.department_id, title: row.title };
}

export async function startAudit(auditId: number, actor: AssetActor): Promise<AssetResult<{ expected: number }>> {
  if (!can(actor, "audit_manage")) return { ok: false, code: "FORBIDDEN", message: "You can't start audits." };
  return asResult(
    () =>
      withTransaction(async (conn) => {
        const audit = await lockAudit(auditId, conn);
        if (audit.status !== "PLANNED") throw new AssetError("STATE", "Only a planned audit can be started.");
        const expected = await snapshotExpected(audit.id, audit.locationId, audit.departmentId, conn);
        await conn.query("UPDATE asset_audits SET status = 'IN_PROGRESS' WHERE id = ?", [audit.id]);
        await recordAudit({ actorUserId: actor.id, action: "ASSET_AUDIT_STARTED", entityType: "ASSET_AUDIT", entityId: audit.id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { auditNo: audit.auditNo, expected } }, conn);
        return { expected };
      }),
    "Audit started: auditors can scan now.",
  );
}

export async function cancelAudit(auditId: number, reason: string, actor: AssetActor): Promise<AssetResult> {
  if (!can(actor, "audit_manage")) return { ok: false, code: "FORBIDDEN", message: "You can't cancel audits." };
  const text = reason.trim();
  if (text.length < 5) return { ok: false, code: "INVALID", message: "Say why (at least 5 characters).", fieldErrors: { reason: "Say why." } };
  return asResult(
    () =>
      withTransaction(async (conn) => {
        const audit = await lockAudit(auditId, conn);
        if (audit.status !== "PLANNED" && audit.status !== "IN_PROGRESS") throw new AssetError("STATE", "Only a planned or running audit can be cancelled.");
        await conn.query("UPDATE asset_audits SET status = 'CANCELLED', reconcile_note = ? WHERE id = ?", [text.slice(0, 1000), audit.id]);
        await recordAudit({ actorUserId: actor.id, action: "ASSET_AUDIT_CANCELLED", entityType: "ASSET_AUDIT", entityId: audit.id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { auditNo: audit.auditNo, reason: text } }, conn);
        return undefined;
      }),
    "Audit cancelled.",
  );
}

// ---- scanning ----
export interface ScanInput {
  auditId: number;
  raw: string; // the QR text (label URL) or an Asset ID typed by hand
  scanKey: string; // the phone's UUID for this scan (idempotency)
  scannedAt?: string | null; // ISO time the phone scanned (offline queue); default now
  foundLocationId?: number | string | null; // null/"" = the audit's location (else where it was expected)
  foundUser?: "EXPECTED" | "NONE" | number | string | null; // EXPECTED (default) = with the expected holder
  condition?: string | null;
  note?: string | null;
}

export type ScanOutcome = "VERIFIED" | "MISMATCH" | "UNEXPECTED" | "NOT_FOUND" | "SUPERSEDED";
export interface ScanAnswer {
  outcome: ScanOutcome;
  replay: boolean;
  assetId: number | null;
  assetLabel: string | null;
  result: AuditResultCode | null;
  expectedLocationName: string | null;
  expectedUserName: string | null;
}

// The phone's time when believable (not in the future, at most 7 days old), else now.
export const scanTime = (value: string | null | undefined, now = new Date()): Date => believableScanTime(value ?? null, now);

// The result for what was found against what was expected.
export function verdict(expected: { locationId: number | null; userId: number | null } | null, found: { locationId: number | null; userId: number | null }): AuditResultCode {
  if (!expected) return "UNEXPECTED";
  return expected.locationId === found.locationId && expected.userId === found.userId ? "VERIFIED" : "MISMATCH";
}

async function answerFor(assetId: number | null, auditId: number, outcome: ScanOutcome, replay: boolean, db: Queryable): Promise<ScanAnswer> {
  if (!assetId) return { outcome, replay, assetId: null, assetLabel: null, result: null, expectedLocationName: null, expectedUserName: null };
  const [rows] = await db.query<(RowDataPacket & { asset_tag: string | null; name: string; result: string | null; el: string | null; eu: string | null })[]>(
    `SELECT a.asset_tag, a.name, i.result, el.name AS el, eu.name AS eu FROM assets a
       LEFT JOIN asset_audit_items i ON i.asset_id = a.id AND i.audit_id = ?
       LEFT JOIN asset_locations el ON el.id = i.expected_location_id
       LEFT JOIN users eu ON eu.id = i.expected_user_id
      WHERE a.id = ?`,
    [auditId, assetId],
  );
  const row = rows[0];
  return {
    outcome,
    replay,
    assetId,
    assetLabel: row ? label({ assetTag: row.asset_tag, name: row.name }) : null,
    result: (row?.result as AuditResultCode | null) ?? null,
    expectedLocationName: row?.el ?? null,
    expectedUserName: row?.eu ?? null,
  };
}

// Before verifying: what the auditor scanned and where it was expected (no write).
export async function lookupAuditAsset(auditId: number, raw: string, actor: AssetActor): Promise<AssetResult<{ assetId: number; assetLabel: string; onList: boolean; result: AuditResultCode | null; expectedLocationId: number | null; expectedLocationName: string | null; expectedUserId: number | null; expectedUserName: string | null }>> {
  if (!(await canScanAudit(auditId, actor))) return { ok: false, code: "NOT_FOUND", message: "Not found." };
  const assetId = await resolveAsset(raw, getDbPool());
  if (!assetId) return { ok: false, code: "NOT_FOUND", message: "No asset with that QR code or Asset ID.", fieldErrors: { raw: "No asset with that QR code or Asset ID." } };
  const [rows] = await getDbPool().query<(RowDataPacket & Record<string, unknown>)[]>(
    `SELECT a.asset_tag, a.name, a.is_draft, i.id AS item_id, i.result, COALESCE(i.expected_location_id, a.location_id) AS el_id, COALESCE(el.name, al.name) AS el_name,
            IF(i.id IS NULL, a.custodian_user_id, i.expected_user_id) AS eu_id, IF(i.id IS NULL, cu.name, eu.name) AS eu_name, i.expected
       FROM assets a
       LEFT JOIN asset_audit_items i ON i.asset_id = a.id AND i.audit_id = ?
       LEFT JOIN asset_locations el ON el.id = i.expected_location_id
       LEFT JOIN asset_locations al ON al.id = a.location_id
       LEFT JOIN users eu ON eu.id = i.expected_user_id
       LEFT JOIN users cu ON cu.id = a.custodian_user_id
      WHERE a.id = ? AND a.deleted_at IS NULL`,
    [auditId, assetId],
  );
  const row = rows[0];
  if (!row || row.is_draft) return { ok: false, code: "NOT_FOUND", message: "No asset with that QR code or Asset ID.", fieldErrors: { raw: "No asset with that QR code or Asset ID." } };
  return {
    ok: true,
    value: {
      assetId,
      assetLabel: label({ assetTag: (row.asset_tag as string | null) ?? null, name: String(row.name) }),
      onList: row.item_id !== null && Boolean(row.expected),
      result: (row.result as AuditResultCode | null) ?? null,
      expectedLocationId: row.el_id === null ? null : Number(row.el_id),
      expectedLocationName: (row.el_name as string | null) ?? null,
      expectedUserId: row.eu_id === null ? null : Number(row.eu_id),
      expectedUserName: (row.eu_name as string | null) ?? null,
    },
  };
}

export async function recordAuditScan(input: ScanInput, actor: AssetActor): Promise<AssetResult<ScanAnswer>> {
  const scanKey = (input.scanKey ?? "").trim();
  if (!SCAN_KEY_RE.test(scanKey)) return { ok: false, code: "INVALID", message: "The scan has no valid key. Reload the scan screen." };
  const raw = (input.raw ?? "").trim().slice(0, 300);
  if (!raw) return { ok: false, code: "INVALID", message: "Scan the QR code or type the Asset ID.", fieldErrors: { raw: "Scan or type the Asset ID." } };
  const condition = input.condition ? input.condition.toUpperCase() : null;
  if (condition && !(CONDITIONS as readonly string[]).includes(condition)) return { ok: false, code: "INVALID", message: "Choose the condition.", fieldErrors: { condition: "Choose the condition." } };
  const foundLocationGiven = input.foundLocationId === null || input.foundLocationId === undefined || input.foundLocationId === "" ? null : idOf(input.foundLocationId);
  if (input.foundLocationId && !foundLocationGiven) return { ok: false, code: "INVALID", message: "Choose the location.", fieldErrors: { foundLocationId: "Choose the location." } };
  const userChoice = input.foundUser === null || input.foundUser === undefined || input.foundUser === "" || input.foundUser === "EXPECTED" ? "EXPECTED" : input.foundUser === "NONE" ? "NONE" : idOf(input.foundUser);
  if (userChoice === null) return { ok: false, code: "INVALID", message: "Choose who has it.", fieldErrors: { foundUser: "Choose who has it." } };
  const note = input.note?.trim().slice(0, 1000) || null;
  const auditId = input.auditId;
  if (!(await canScanAudit(auditId, actor))) return { ok: false, code: "NOT_FOUND", message: "Not found." };
  const at = scanTime(input.scannedAt);

  return asResult(() =>
    withTransaction(async (conn) => {
      const audit = await lockAudit(auditId, conn);
      // A replay (same person, same key) gets the stored answer whatever the audit's state now.
      const [previous] = await conn.query<(RowDataPacket & { asset_id: number | null; outcome: string; audit_id: number | null })[]>("SELECT asset_id, outcome, audit_id FROM asset_scan_log WHERE user_id = ? AND scan_key = ?", [actor.id, scanKey]);
      if (previous[0]) {
        if (previous[0].audit_id !== auditId) throw new AssetError("CONFLICT", "This scan key was already used for something else. Scan again.");
        return answerFor(previous[0].asset_id, auditId, previous[0].outcome as ScanOutcome, true, conn);
      }
      if (audit.status !== "IN_PROGRESS") throw new AssetError("STATE", audit.status === "PLANNED" ? "The audit hasn't started yet." : "The audit is closed for scanning.");
      const assetId = await resolveAsset(raw, conn);
      const log = async (asset: number | null, outcome: ScanOutcome) => {
        await conn.query("INSERT INTO asset_scan_log (scan_key, asset_id, raw_value, user_id, context, audit_id, outcome, scanned_at) VALUES (?, ?, ?, ?, 'AUDIT', ?, ?, ?)", [scanKey, asset, raw, actor.id, auditId, outcome, at]);
      };
      if (!assetId) {
        await log(null, "NOT_FOUND");
        return answerFor(null, auditId, "NOT_FOUND", false, conn);
      }
      const asset = await lockAsset(assetId, conn).catch(() => null);
      if (!asset || asset.isDraft) {
        await log(null, "NOT_FOUND");
        return answerFor(null, auditId, "NOT_FOUND", false, conn);
      }
      const [items] = await conn.query<(RowDataPacket & { id: number; expected: number; expected_location_id: number | null; expected_user_id: number | null; scanned_at: Date | null })[]>(
        "SELECT id, expected, expected_location_id, expected_user_id, scanned_at FROM asset_audit_items WHERE audit_id = ? AND asset_id = ? FOR UPDATE",
        [auditId, assetId],
      );
      const item = items[0];
      // Last scan wins, by when the phone scanned it: an older queued scan doesn't overwrite a newer one.
      // scanned_at is DATETIME (whole seconds, MySQL rounds): compare at the same precision.
      if (item?.scanned_at && item.scanned_at.getTime() > Math.round(at.getTime() / 1000) * 1000) {
        await log(assetId, "SUPERSEDED");
        return answerFor(assetId, auditId, "SUPERSEDED", false, conn);
      }
      const expectedLocation = item ? item.expected_location_id : asset.locationId;
      const expectedUser = item ? item.expected_user_id : asset.custodianUserId;
      const foundLocationId = foundLocationGiven ?? audit.locationId ?? expectedLocation;
      if (foundLocationGiven) {
        const [loc] = await conn.query<RowDataPacket[]>("SELECT 1 FROM asset_locations WHERE id = ?", [foundLocationGiven]);
        if (!loc.length) throw new AssetError("INVALID", "Choose the location.", { foundLocationId: "Choose the location." });
      }
      const foundUserId = userChoice === "EXPECTED" ? expectedUser : userChoice === "NONE" ? null : userChoice;
      if (typeof userChoice === "number") {
        const [person] = await conn.query<RowDataPacket[]>("SELECT 1 FROM users WHERE id = ?", [userChoice]);
        if (!person.length) throw new AssetError("INVALID", "Choose who has it.", { foundUser: "Choose who has it." });
      }
      const onList = Boolean(item?.expected);
      const result = onList ? verdict({ locationId: expectedLocation, userId: expectedUser }, { locationId: foundLocationId, userId: foundUserId }) : "UNEXPECTED";
      if (item) {
        await conn.query(
          "UPDATE asset_audit_items SET result = ?, found_location_id = ?, found_user_id = ?, found_condition = ?, note = ?, scanned_by = ?, scanned_at = ?, scan_key = ? WHERE id = ?",
          [result, foundLocationId, foundUserId, condition, note, actor.id, at, scanKey, item.id],
        );
      } else {
        await conn.query(
          `INSERT INTO asset_audit_items (audit_id, asset_id, expected, expected_location_id, expected_user_id, result, found_location_id, found_user_id, found_condition, note, scanned_by, scanned_at, scan_key)
           VALUES (?, ?, FALSE, ?, ?, 'UNEXPECTED', ?, ?, ?, ?, ?, ?, ?)`,
          [auditId, assetId, asset.locationId, asset.custodianUserId, foundLocationId, foundUserId, condition, note, actor.id, at, scanKey],
        );
      }
      const outcome: ScanOutcome = result === "VERIFIED" ? "VERIFIED" : result === "MISMATCH" ? "MISMATCH" : "UNEXPECTED";
      await log(assetId, outcome);
      return answerFor(assetId, auditId, outcome, false, conn);
    }),
  );
}

// ---- submit ----
export async function submitAudit(auditId: number, actor: AssetActor): Promise<AssetResult<{ missing: number }>> {
  if (!(await canScanAudit(auditId, actor))) return { ok: false, code: "NOT_FOUND", message: "Not found." };
  let outbox: number[] = [];
  const result = await asResult(() =>
    withTransaction(async (conn) => {
      const audit = await lockAudit(auditId, conn);
      if (audit.status !== "IN_PROGRESS") throw new AssetError("STATE", "Only an audit in progress can be submitted.");
      const [marked] = await conn.query<ResultSetHeader>("UPDATE asset_audit_items SET result = 'MISSING' WHERE audit_id = ? AND expected = TRUE AND result = 'PENDING'", [audit.id]);
      await conn.query("UPDATE asset_audits SET status = 'SUBMITTED', submitted_by = ?, submitted_at = UTC_TIMESTAMP() WHERE id = ?", [actor.id, audit.id]);
      await recordAudit({ actorUserId: actor.id, action: "ASSET_AUDIT_SUBMITTED", entityType: "ASSET_AUDIT", entityId: audit.id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { auditNo: audit.auditNo, missing: marked.affectedRows } }, conn);
      const [reconcilers] = await conn.query<(RowDataPacket & { id: number })[]>(
        "SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE u.active = TRUE AND r.code IN ('ASSET_IT_ADMIN') AND u.id <> ?",
        [actor.id],
      );
      outbox = await queueAssetMessages(
        reconcilers.map((person) => ({ eventType: "ASSET_AUDIT" as const, userId: person.id, title: `Audit ${audit.auditNo} submitted`, message: `${actor.name} submitted the audit "${audit.title}" (${audit.auditNo}). Review the discrepancies and approve the reconciliation.`, path: `/users/it-assets/audits/${audit.id}` })),
        conn,
      );
      return { missing: marked.affectedRows };
    }),
  );
  if (result.ok) await sendQueued(outbox);
  return result.ok ? { ...result, message: `Audit submitted. ${result.value.missing} expected asset${result.value.missing === 1 ? " was" : "s were"} not scanned and ${result.value.missing === 1 ? "is" : "are"} now marked missing in the audit.` } : result;
}

// ---- reconciliation ----
export async function resolveItem(input: { auditId: number; itemId: number; resolution: string; note?: string | null }, actor: AssetActor): Promise<AssetResult<{ resolution: Resolution }>> {
  if (!can(actor, "audit_reconcile")) return { ok: false, code: "FORBIDDEN", message: "You can't reconcile audits." };
  const resolution = input.resolution as Resolution;
  if (!(RESOLUTIONS as readonly string[]).includes(resolution)) return { ok: false, code: "INVALID", message: "Choose what to do.", fieldErrors: { resolution: "Choose what to do." } };
  const note = input.note?.trim().slice(0, 500) || null;
  return asResult(
    () =>
      withTransaction(async (conn) => {
        const audit = await lockAudit(input.auditId, conn);
        if (audit.status !== "SUBMITTED") throw new AssetError("STATE", "Discrepancies are resolved once the audit is submitted, and before it is reconciled.");
        const [rows] = await conn.query<(RowDataPacket & { id: number; asset_id: number; result: AuditResultCode; resolution: string | null; expected_location_id: number | null; expected_user_id: number | null; found_location_id: number | null; found_user_id: number | null; found_condition: string | null })[]>(
          "SELECT id, asset_id, result, resolution, expected_location_id, expected_user_id, found_location_id, found_user_id, found_condition FROM asset_audit_items WHERE id = ? AND audit_id = ? FOR UPDATE",
          [input.itemId, audit.id],
        );
        const item = rows[0];
        if (!item) throw new AssetError("NOT_FOUND", "Not found.");
        if (item.resolution) throw new AssetError("STATE", "This discrepancy is already resolved.");
        if (!["MISMATCH", "MISSING", "UNEXPECTED"].includes(item.result)) throw new AssetError("STATE", "Only a discrepancy (mismatch, missing or not expected) needs a resolution.");
        if (resolution === "ACCEPT_FOUND" && item.result === "MISSING") throw new AssetError("INVALID", "A missing asset wasn't found: mark it missing, keep the record, or take no action.", { resolution: "Not possible for a missing asset." });
        if (resolution === "MARK_MISSING" && item.result !== "MISSING") throw new AssetError("INVALID", "The asset was found in this audit, so it can't be marked missing from here.", { resolution: "The asset was found." });
        const asset = await lockAsset(item.asset_id, conn);
        const payload = { auditNo: audit.auditNo, itemId: item.id, result: item.result, resolution, note };
        if (resolution === "ACCEPT_FOUND") {
          if ((item.found_user_id ?? null) !== (asset.custodianUserId ?? null)) {
            throw new AssetError("STATE", `${label(asset)} was found with a different person than its allocation. That needs a transfer (with its approval), not an audit correction: keep the record here and raise a transfer from the asset's page.`);
          }
          if (asset.status === "DISPOSED" || asset.status === "MISSING") throw new AssetError("STATE", `${label(asset)} is ${asset.status.toLowerCase()}: its record can't be corrected from an audit.`);
          const locationId = item.found_location_id ?? asset.locationId;
          const departmentId = audit.departmentId ?? asset.departmentId;
          const changed = locationId !== asset.locationId || departmentId !== asset.departmentId;
          if (changed) {
            await conn.query("UPDATE assets SET location_id = ?, department_id = ?, location_verified = TRUE, row_version = row_version + 1, updated_by = ? WHERE id = ?", [locationId, departmentId, actor.id, asset.id]);
            await conn.query("UPDATE asset_allocations SET location_id = ?, department_id = ? WHERE asset_id = ? AND end_at IS NULL", [locationId, departmentId, asset.id]);
          } else await conn.query("UPDATE assets SET location_verified = TRUE WHERE id = ?", [asset.id]);
          await appendEvent(
            asset.id,
            { type: "AUDIT_CORRECTION", summary: `Record corrected from audit ${audit.auditNo}${changed ? ": location / department updated to what was found" : " (nothing to change)"}${note ? `. ${note}` : ""}`, actorId: actor.id, fromStatus: asset.status, toStatus: asset.status, payload: { ...payload, from: { locationId: asset.locationId, departmentId: asset.departmentId }, to: { locationId, departmentId } } },
            conn,
          );
        } else if (resolution === "MARK_MISSING") {
          if (asset.status !== "MISSING") await transition(asset, "MARK_MISSING", actor, conn, { summary: `Marked missing: not found in audit ${audit.auditNo}${note ? `. ${note}` : ""}`.slice(0, 500), payload });
          else await appendEvent(asset.id, { type: "AUDIT_RESOLVED", summary: `Audit ${audit.auditNo}: confirmed missing`, actorId: actor.id, payload }, conn);
        } else {
          await appendEvent(asset.id, { type: "AUDIT_RESOLVED", summary: `Audit ${audit.auditNo}: ${RESOLUTION_LABEL[resolution].toLowerCase()}${note ? `. ${note}` : ""}`.slice(0, 500), actorId: actor.id, payload }, conn);
        }
        await conn.query("UPDATE asset_audit_items SET resolution = ?, resolved_by = ?, resolved_at = UTC_TIMESTAMP() WHERE id = ?", [resolution, actor.id, item.id]);
        await recordAudit({ actorUserId: actor.id, action: "ASSET_AUDIT_RESOLVED", entityType: "ASSET", entityId: asset.id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: payload }, conn);
        return { resolution };
      }),
    "Resolution recorded.",
  );
}

export async function approveReconciliation(auditId: number, note: string | null, actor: AssetActor): Promise<AssetResult<{ counts: AuditCounts }>> {
  if (!can(actor, "audit_reconcile")) return { ok: false, code: "FORBIDDEN", message: "You can't reconcile audits." };
  const text = note?.trim().slice(0, 1000) || null;
  return asResult(
    () =>
      withTransaction(async (conn) => {
        const audit = await lockAudit(auditId, conn);
        if (audit.status !== "SUBMITTED") throw new AssetError("STATE", "Only a submitted audit can be reconciled.");
        const counts = await auditCounts(audit.id, conn);
        if (counts.unresolved > 0) throw new AssetError("STATE", `${counts.unresolved} discrepanc${counts.unresolved === 1 ? "y is" : "ies are"} not resolved yet.`);
        await conn.query("UPDATE asset_audits SET status = 'RECONCILED', reconciled_by = ?, reconciled_at = UTC_TIMESTAMP(), reconcile_note = ? WHERE id = ?", [actor.id, text, audit.id]);
        const [items] = await conn.query<(RowDataPacket & { asset_id: number; result: string; resolution: string | null })[]>("SELECT asset_id, result, resolution FROM asset_audit_items WHERE audit_id = ? AND result <> 'PENDING'", [audit.id]);
        const today = todayIndia();
        for (const item of items) {
          await appendEvent(
            item.asset_id,
            { type: "AUDITED", summary: `Physical audit ${audit.auditNo} reconciled (${today}): ${RESULT_LABEL[item.result as AuditResultCode].toLowerCase()}${item.resolution ? `, ${RESOLUTION_LABEL[item.resolution as Resolution].toLowerCase()}` : ""}`.slice(0, 500), actorId: actor.id, payload: { auditNo: audit.auditNo, result: item.result, resolution: item.resolution } },
            conn,
          );
        }
        await recordAudit({ actorUserId: actor.id, action: "ASSET_AUDIT_RECONCILED", entityType: "ASSET_AUDIT", entityId: audit.id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { auditNo: audit.auditNo, ...counts } }, conn);
        return { counts };
      }),
    "Reconciliation approved: the audit is closed.",
  );
}
