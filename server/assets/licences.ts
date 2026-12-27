import "server-only";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { AssetError, appendEvent, asResult, documentNumber, getAssetSettings, todayIndia, type AssetResult } from "@/server/assets/core";
import { can, type AssetViewer } from "@/server/assets/permissions";
import { parseMoney, toDecimal } from "@/server/assets/money";
import { addDaysIso, BILLING_CYCLES, isIsoDate, LICENSE_KINDS, LICENSE_STATUSES, LICENSE_TYPES, seatsFree } from "@/features/assets/ops/rules";
import type { AssetActor } from "@/server/assets/context";

// v1.128.0 (spec §4 modules 21, 22): software licences and subscriptions.
// No licence key is stored anywhere (Q-061): only the entitlement (seats,
// dates, cost) and who or which device holds a seat. A seat is given under a
// row lock on the licence, so two people taking the last seat at once can't
// both get it; the database also refuses the same person / device twice
// (asset_license_assignments.open_key is unique while the seat is held).
// Costs are financial (view_financial only).

type Row = RowDataPacket & Record<string, unknown>;
const day = (value: unknown): string | null => (value === null || value === undefined ? null : value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));

export interface LicenceRow {
  id: number;
  licenseNo: string;
  kind: string;
  name: string;
  publisher: string | null;
  vendorId: number | null;
  vendorName: string | null;
  licenseType: string;
  seats: number;
  used: number;
  cost: string | null; // null when withheld
  billingCycle: string;
  startDate: string | null;
  renewalDate: string | null;
  autoRenew: boolean;
  ownerUserId: number | null;
  ownerName: string | null;
  departmentId: number | null;
  departmentName: string | null;
  notes: string | null;
  status: string;
  renewingSoon: boolean;
}

const LICENCE_SQL = `SELECT l.*, v.name AS vendor_name, o.name AS owner_name, d.name AS department_name,
    (SELECT COUNT(*) FROM asset_license_assignments s WHERE s.license_id = l.id AND s.released_at IS NULL) AS used
  FROM asset_licenses l LEFT JOIN asset_vendors v ON v.id = l.vendor_id LEFT JOIN users o ON o.id = l.owner_user_id LEFT JOIN departments d ON d.id = l.department_id`;

function toLicence(row: Row, mayMoney: boolean, today: string, until: string): LicenceRow {
  const renewalDate = day(row.renewal_date);
  return {
    id: Number(row.id),
    licenseNo: String(row.license_no),
    kind: String(row.kind),
    name: String(row.name),
    publisher: (row.publisher as string | null) ?? null,
    vendorId: row.vendor_id === null ? null : Number(row.vendor_id),
    vendorName: (row.vendor_name as string | null) ?? null,
    licenseType: String(row.license_type),
    seats: Number(row.seats),
    used: Number(row.used ?? 0),
    cost: mayMoney ? String(row.cost) : null,
    billingCycle: String(row.billing_cycle),
    startDate: day(row.start_date),
    renewalDate,
    autoRenew: Boolean(row.auto_renew),
    ownerUserId: row.owner_user_id === null ? null : Number(row.owner_user_id),
    ownerName: (row.owner_name as string | null) ?? null,
    departmentId: row.department_id === null ? null : Number(row.department_id),
    departmentName: (row.department_name as string | null) ?? null,
    notes: (row.notes as string | null) ?? null,
    status: String(row.status),
    renewingSoon: String(row.status) === "ACTIVE" && renewalDate !== null && renewalDate >= today && renewalDate <= until,
  };
}

export async function listLicences(viewer: AssetViewer, filter: { kind?: string; status?: string; renewing?: boolean; q?: string } = {}, db: Queryable = getDbPool()): Promise<{ rows: LicenceRow[]; alertDays: number }> {
  const settings = await getAssetSettings(db);
  if (!can(viewer, "view_all")) return { rows: [], alertDays: settings.licenseAlertDays };
  const today = todayIndia();
  const until = addDaysIso(today, settings.licenseAlertDays);
  const parts = ["1 = 1"];
  const params: unknown[] = [];
  if (filter.kind && (LICENSE_KINDS as readonly string[]).includes(filter.kind)) {
    parts.push("l.kind = ?");
    params.push(filter.kind);
  }
  if (filter.status && (LICENSE_STATUSES as readonly string[]).includes(filter.status)) {
    parts.push("l.status = ?");
    params.push(filter.status);
  }
  if (filter.renewing) {
    parts.push("l.status = 'ACTIVE' AND l.renewal_date BETWEEN ? AND ?");
    params.push(today, until);
  }
  const q = (filter.q ?? "").trim().slice(0, 100);
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    parts.push("(l.license_no LIKE ? OR l.name LIKE ? OR l.publisher LIKE ?)");
    params.push(like, like, like);
  }
  const [rows] = await db.query<Row[]>(`${LICENCE_SQL} WHERE ${parts.join(" AND ")} ORDER BY ${filter.renewing ? "l.renewal_date ASC" : "l.status, l.name"} LIMIT 1000`, params);
  return { rows: rows.map((row) => toLicence(row, can(viewer, "view_financial"), today, until)), alertDays: settings.licenseAlertDays };
}

export interface SeatRow {
  id: number;
  userId: number | null;
  userName: string | null;
  assetId: number | null;
  assetTag: string | null;
  assetName: string | null;
  assignedAt: Date;
  assignedByName: string | null;
  releasedAt: Date | null;
}

export async function getLicence(id: number, viewer: AssetViewer, db: Queryable = getDbPool()): Promise<(LicenceRow & { seatsList: SeatRow[] }) | null> {
  if (!can(viewer, "view_all")) return null;
  const settings = await getAssetSettings(db);
  const today = todayIndia();
  const [rows] = await db.query<Row[]>(`${LICENCE_SQL} WHERE l.id = ?`, [id]);
  if (!rows[0]) return null;
  const [seats] = await db.query<Row[]>(
    `SELECT s.id, s.user_id, u.name AS user_name, s.asset_id, a.asset_tag, a.name AS asset_name, s.assigned_at, b.name AS assigned_by_name, s.released_at
       FROM asset_license_assignments s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN assets a ON a.id = s.asset_id LEFT JOIN users b ON b.id = s.assigned_by
      WHERE s.license_id = ? ORDER BY s.released_at IS NULL DESC, s.assigned_at DESC LIMIT 1000`,
    [id],
  );
  return {
    ...toLicence(rows[0], can(viewer, "view_financial"), today, addDaysIso(today, settings.licenseAlertDays)),
    seatsList: seats.map((row) => ({
      id: Number(row.id),
      userId: row.user_id === null ? null : Number(row.user_id),
      userName: (row.user_name as string | null) ?? null,
      assetId: row.asset_id === null ? null : Number(row.asset_id),
      assetTag: (row.asset_tag as string | null) ?? null,
      assetName: (row.asset_name as string | null) ?? null,
      assignedAt: row.assigned_at as Date,
      assignedByName: (row.assigned_by_name as string | null) ?? null,
      releasedAt: (row.released_at as Date | null) ?? null,
    })),
  };
}

export interface LicenceInput {
  kind: string;
  name: string;
  publisher: string;
  vendorId: number | null;
  licenseType: string;
  seats: string;
  cost: string;
  billingCycle: string;
  startDate: string;
  renewalDate: string;
  autoRenew: boolean;
  ownerUserId: number | null;
  departmentId: number | null;
  notes: string;
  status: string;
}

export function checkLicence(input: LicenceInput, mayMoney: boolean): { columns: Record<string, unknown>; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const columns: Record<string, unknown> = {};
  const kind = input.kind.toUpperCase();
  if (!(LICENSE_KINDS as readonly string[]).includes(kind)) errors.kind = "Choose Licence or Subscription.";
  columns.kind = kind;
  const name = input.name.trim();
  if (name.length < 2 || name.length > 200) errors.name = "Use 2 to 200 characters.";
  columns.name = name;
  columns.publisher = input.publisher.trim().slice(0, 150) || null;
  columns.vendor_id = input.vendorId;
  const type = input.licenseType.toUpperCase();
  if (!(LICENSE_TYPES as readonly string[]).includes(type)) errors.licenseType = "Choose the licence type.";
  columns.license_type = type;
  if (!/^\d{1,6}$/.test(input.seats.trim()) || Number(input.seats) < 1) errors.seats = "Use a whole number of seats (1 or more).";
  columns.seats = Number(input.seats.trim() || 0);
  if (mayMoney) {
    const value = input.cost.trim() ? parseMoney(input.cost) : 0n;
    if (value === null || value < 0n) errors.cost = "Use an amount like 12000 or 12000.50.";
    else columns.cost = toDecimal(value);
  }
  const cycle = input.billingCycle.toUpperCase();
  if (!(BILLING_CYCLES as readonly string[]).includes(cycle)) errors.billingCycle = "Choose the billing cycle.";
  columns.billing_cycle = cycle;
  for (const [field, column] of [
    ["startDate", "start_date"],
    ["renewalDate", "renewal_date"],
  ] as const) {
    const text = input[field].trim();
    if (text && !isIsoDate(text)) errors[field] = "Use a real date.";
    columns[column] = text || null;
  }
  if (columns.start_date && columns.renewal_date && String(columns.renewal_date) < String(columns.start_date)) errors.renewalDate = "Renewal can't be before the start.";
  if (kind === "SUBSCRIPTION" && !columns.renewal_date) errors.renewalDate = "A subscription needs its renewal date.";
  columns.auto_renew = input.autoRenew;
  columns.owner_user_id = input.ownerUserId;
  columns.department_id = input.departmentId;
  if (input.notes.trim().length > 1000) errors.notes = "Use 1,000 characters or fewer.";
  // A note must never carry a licence key (Q-061): refuse anything that looks like one.
  if (/\b[A-Z0-9]{4,6}(-[A-Z0-9]{4,6}){3,}\b/i.test(input.notes)) errors.notes = "Don't record licence keys here. Keep keys in the vendor portal or a password vault.";
  columns.notes = input.notes.trim() || null;
  const status = (input.status || "ACTIVE").toUpperCase();
  if (!(LICENSE_STATUSES as readonly string[]).includes(status)) errors.status = "Choose a status.";
  columns.status = status;
  return { columns, errors };
}

export async function saveLicence(id: number | null, input: LicenceInput, actor: AssetActor): Promise<AssetResult<{ id: number; licenseNo: string }>> {
  if (!can(actor, "licences")) return { ok: false, code: "FORBIDDEN", message: "You can't change licences." };
  const { columns, errors } = checkLicence(input, can(actor, "view_financial"));
  if (Object.keys(errors).length) return { ok: false, code: "INVALID", message: "Check the highlighted fields.", fieldErrors: errors };
  return asResult(
    () =>
      withTransaction(async (conn) => {
        if (columns.vendor_id) {
          const [vendor] = await conn.query<Row[]>("SELECT 1 FROM asset_vendors WHERE id = ?", [columns.vendor_id]);
          if (!vendor[0]) throw new AssetError("INVALID", "Check the highlighted fields.", { vendorId: "Choose a vendor." });
        }
        if (columns.owner_user_id) {
          const [owner] = await conn.query<Row[]>("SELECT 1 FROM users WHERE id = ? AND active = TRUE", [columns.owner_user_id]);
          if (!owner[0]) throw new AssetError("INVALID", "Check the highlighted fields.", { ownerUserId: "Choose an active person." });
        }
        if (columns.department_id) {
          const [department] = await conn.query<Row[]>("SELECT 1 FROM departments WHERE id = ?", [columns.department_id]);
          if (!department[0]) throw new AssetError("INVALID", "Check the highlighted fields.", { departmentId: "Choose a department." });
        }
        const logged = { ...columns, cost: "cost" in columns ? "set" : undefined };
        const keys = Object.keys(columns);
        if (id === null) {
          const licenseNo = await documentNumber("LIC", conn);
          const [result] = await conn.query<ResultSetHeader>(`INSERT INTO asset_licenses (license_no, ${keys.map((k) => `\`${k}\``).join(", ")}, created_by) VALUES (?, ${keys.map(() => "?").join(", ")}, ?)`, [licenseNo, ...keys.map((k) => columns[k]), actor.id]);
          await recordAudit({ actorUserId: actor.id, action: "ASSET_LICENCE_CREATED", entityType: "ASSET_LICENCE", entityId: result.insertId, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { licenseNo, after: logged } }, conn);
          return { id: result.insertId, licenseNo };
        }
        const [rows] = await conn.query<Row[]>("SELECT license_no, kind, name, seats, status, renewal_date FROM asset_licenses WHERE id = ? FOR UPDATE", [id]);
        if (!rows[0]) throw new AssetError("NOT_FOUND", "Not found.");
        const [used] = await conn.query<(RowDataPacket & { n: number })[]>("SELECT COUNT(*) AS n FROM asset_license_assignments WHERE license_id = ? AND released_at IS NULL", [id]);
        if (Number(columns.seats) < Number(used[0]?.n ?? 0)) throw new AssetError("INVALID", "Check the highlighted fields.", { seats: `${used[0]?.n} seats are in use: release some before lowering the number.` });
        await conn.query(`UPDATE asset_licenses SET ${keys.map((k) => `\`${k}\` = ?`).join(", ")}, updated_by = ? WHERE id = ?`, [...keys.map((k) => columns[k]), actor.id, id]);
        await recordAudit({ actorUserId: actor.id, action: "ASSET_LICENCE_UPDATED", entityType: "ASSET_LICENCE", entityId: id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { before: { ...rows[0] }, after: logged } }, conn);
        return { id, licenseNo: String(rows[0].license_no) };
      }),
    id === null ? "Licence added." : "Licence saved.",
  );
}

// One seat to a person or to a device (an asset), never both.
export async function assignSeat(licenceId: number, target: { userId?: number | null; assetId?: number | null }, actor: AssetActor): Promise<AssetResult<{ assignmentId: number; free: number }>> {
  if (!can(actor, "licences")) return { ok: false, code: "FORBIDDEN", message: "You can't assign licences." };
  const userId = target.userId ?? null;
  const assetId = target.assetId ?? null;
  if ((userId === null) === (assetId === null)) return { ok: false, code: "INVALID", message: "Choose a person or a device.", fieldErrors: { target: "Choose a person or a device (one of them)." } };
  return asResult(() =>
    withTransaction(async (conn) => {
      // The licence row is the lock every seat change takes: counts can't race.
      const [rows] = await conn.query<Row[]>("SELECT id, license_no, name, seats, status FROM asset_licenses WHERE id = ? FOR UPDATE", [licenceId]);
      const licence = rows[0];
      if (!licence) throw new AssetError("NOT_FOUND", "Not found.");
      if (licence.status !== "ACTIVE") throw new AssetError("STATE", `This ${String(licence.status).toLowerCase()} licence can't be assigned.`);
      const [used] = await conn.query<(RowDataPacket & { n: number })[]>("SELECT COUNT(*) AS n FROM asset_license_assignments WHERE license_id = ? AND released_at IS NULL", [licenceId]);
      const inUse = Number(used[0]?.n ?? 0);
      if (inUse >= Number(licence.seats)) throw new AssetError("STATE", `All ${Number(licence.seats)} seats of ${String(licence.name)} are in use. Release one or add seats first.`);
      let who = "";
      if (userId !== null) {
        const [people] = await conn.query<Row[]>("SELECT name FROM users WHERE id = ? AND active = TRUE", [userId]);
        if (!people[0]) throw new AssetError("INVALID", "Choose an active person.", { target: "Choose an active person." });
        who = String(people[0].name);
      } else {
        const [assets] = await conn.query<Row[]>("SELECT asset_tag, name, status FROM assets WHERE id = ? AND deleted_at IS NULL AND is_draft = FALSE", [assetId]);
        if (!assets[0] || assets[0].status === "DISPOSED") throw new AssetError("INVALID", "Choose a registered asset in service.", { target: "Choose a registered asset in service." });
        who = `${assets[0].asset_tag ?? ""} ${String(assets[0].name)}`.trim();
      }
      const [open] = await conn.query<Row[]>("SELECT id FROM asset_license_assignments WHERE license_id = ? AND released_at IS NULL AND (user_id <=> ? AND asset_id <=> ?)", [licenceId, userId, assetId]);
      if (open[0]) throw new AssetError("STATE", `${who} already has a seat of this licence.`);
      const [result] = await conn.query<ResultSetHeader>("INSERT INTO asset_license_assignments (license_id, user_id, asset_id, assigned_by) VALUES (?, ?, ?, ?)", [licenceId, userId, assetId, actor.id]);
      if (assetId !== null) await appendEvent(assetId, { type: "LICENCE_ASSIGNED", summary: `Licence seat: ${String(licence.name)} (${String(licence.license_no)})`, actorId: actor.id, payload: { licenceId, assignmentId: result.insertId } }, conn);
      await recordAudit({ actorUserId: actor.id, action: "ASSET_LICENCE_SEAT_ASSIGNED", entityType: "ASSET_LICENCE", entityId: licenceId, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { assignmentId: result.insertId, userId, assetId } }, conn);
      return { assignmentId: result.insertId, free: seatsFree(Number(licence.seats), inUse + 1) };
    }),
  ).then((result) => (result.ok ? { ...result, message: `Seat assigned (${result.value.free} free).` } : result));
}

export async function releaseSeat(assignmentId: number, actor: AssetActor): Promise<AssetResult> {
  if (!can(actor, "licences")) return { ok: false, code: "FORBIDDEN", message: "You can't change licences." };
  return asResult(
    () =>
      withTransaction(async (conn) => {
        const [peek] = await conn.query<Row[]>("SELECT license_id FROM asset_license_assignments WHERE id = ?", [assignmentId]);
        if (!peek[0]) throw new AssetError("NOT_FOUND", "Not found.");
        const [licence] = await conn.query<Row[]>("SELECT id, name, license_no FROM asset_licenses WHERE id = ? FOR UPDATE", [peek[0].license_id]);
        const [rows] = await conn.query<Row[]>("SELECT id, asset_id, user_id, released_at FROM asset_license_assignments WHERE id = ? FOR UPDATE", [assignmentId]);
        const seat = rows[0];
        if (!seat || !licence[0]) throw new AssetError("NOT_FOUND", "Not found.");
        if (seat.released_at) return undefined; // already released: fine
        await conn.query("UPDATE asset_license_assignments SET released_at = UTC_TIMESTAMP(), released_by = ? WHERE id = ?", [actor.id, assignmentId]);
        if (seat.asset_id !== null) await appendEvent(Number(seat.asset_id), { type: "LICENCE_RELEASED", summary: `Licence seat released: ${String(licence[0].name)} (${String(licence[0].license_no)})`, actorId: actor.id, payload: { licenceId: licence[0].id, assignmentId } }, conn);
        await recordAudit({ actorUserId: actor.id, action: "ASSET_LICENCE_SEAT_RELEASED", entityType: "ASSET_LICENCE", entityId: Number(licence[0].id), sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { assignmentId, userId: seat.user_id, assetId: seat.asset_id } }, conn);
        return undefined;
      }),
    "Seat released.",
  );
}
