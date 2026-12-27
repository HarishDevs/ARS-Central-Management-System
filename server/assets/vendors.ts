import "server-only";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { AssetError, asResult, type AssetResult } from "@/server/assets/core";
import { can } from "@/server/assets/permissions";
import { checkGstin, CODE_RE, VENDOR_SERVICES, type VendorService } from "@/features/assets/ops/rules";
import type { AssetActor } from "@/server/assets/context";
import type { AssetViewer } from "@/server/assets/permissions";

// v1.128.0 (spec §4 module 23): vendors (suppliers, repairers, AMC and
// software vendors, disposal buyers). Everyone on the IT Assets staff may see
// them (view_all); manage_masters edits. A vendor in use is deactivated, never deleted.

type Row = RowDataPacket & Record<string, unknown>;

export interface VendorInput {
  code: string;
  name: string;
  services: string[];
  contactName: string;
  email: string;
  phone: string;
  gstin: string;
  address: string;
  notes: string;
  active: boolean;
}

export interface Vendor {
  id: number;
  code: string;
  name: string;
  services: VendorService[];
  contactName: string | null;
  email: string | null;
  phone: string | null;
  gstin: string | null;
  address: string | null;
  notes: string | null;
  active: boolean;
  assetCount: number;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^\+?[0-9][0-9 ()-]{5,28}$/;

export function checkVendor(input: VendorInput): { ok: true; value: Omit<Vendor, "id" | "assetCount"> } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const code = input.code.trim().toUpperCase();
  if (!CODE_RE.test(code)) errors.code = "Use 1 to 40 capital letters, digits, - or _.";
  const name = input.name.trim();
  if (name.length < 2 || name.length > 200) errors.name = "Use 2 to 200 characters.";
  const services = [...new Set(input.services.map((service) => service.toUpperCase()))].filter((service): service is VendorService => (VENDOR_SERVICES as readonly string[]).includes(service));
  if (!services.length) errors.services = "Tick at least one service.";
  const email = input.email.trim();
  if (email && (!EMAIL_RE.test(email) || email.length > 255)) errors.email = "Use an email address like accounts@vendor.com.";
  const phone = input.phone.trim();
  if (phone && !PHONE_RE.test(phone)) errors.phone = "Use digits, spaces, + ( ) or - (6 to 30).";
  const gstinProblem = checkGstin(input.gstin);
  if (gstinProblem) errors.gstin = gstinProblem;
  const contactName = input.contactName.trim();
  if (contactName.length > 150) errors.contactName = "Use 150 characters or fewer.";
  if (input.address.trim().length > 400) errors.address = "Use 400 characters or fewer.";
  if (input.notes.trim().length > 1000) errors.notes = "Use 1,000 characters or fewer.";
  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      code,
      name,
      services,
      contactName: contactName || null,
      email: email || null,
      phone: phone || null,
      gstin: input.gstin.trim().toUpperCase() || null,
      address: input.address.trim() || null,
      notes: input.notes.trim() || null,
      active: input.active,
    },
  };
}

const toVendor = (row: Row): Vendor => ({
  id: Number(row.id),
  code: String(row.code),
  name: String(row.name),
  services: String(row.services ?? "").split(",").filter(Boolean) as VendorService[],
  contactName: (row.contact_name as string | null) ?? null,
  email: (row.email as string | null) ?? null,
  phone: (row.phone as string | null) ?? null,
  gstin: (row.gstin as string | null) ?? null,
  address: (row.address as string | null) ?? null,
  notes: (row.notes as string | null) ?? null,
  active: Boolean(row.active),
  assetCount: Number(row.asset_count ?? 0),
});

const VENDOR_SQL = `SELECT v.*, (SELECT COUNT(*) FROM assets a WHERE a.vendor_id = v.id AND a.deleted_at IS NULL) AS asset_count FROM asset_vendors v`;

export async function listVendors(viewer: AssetViewer, filter: { q?: string; service?: string; showInactive?: boolean } = {}, db: Queryable = getDbPool()): Promise<Vendor[]> {
  if (!can(viewer, "view_all")) return [];
  const parts = ["1 = 1"];
  const params: unknown[] = [];
  if (!filter.showInactive) parts.push("v.active = TRUE");
  if (filter.service && (VENDOR_SERVICES as readonly string[]).includes(filter.service)) {
    parts.push("FIND_IN_SET(?, v.services) > 0");
    params.push(filter.service);
  }
  const q = (filter.q ?? "").trim().slice(0, 100);
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    parts.push("(v.code LIKE ? OR v.name LIKE ? OR v.contact_name LIKE ? OR v.gstin LIKE ?)");
    params.push(like, like, like, like);
  }
  const [rows] = await db.query<Row[]>(`${VENDOR_SQL} WHERE ${parts.join(" AND ")} ORDER BY v.active DESC, v.name LIMIT 1000`, params);
  return rows.map(toVendor);
}

export interface VendorDetail extends Vendor {
  contracts: { id: number; contractNo: string; kind: string; startDate: string; endDate: string; active: boolean; cost: string | null; assetCount: number }[];
  maintenance: { id: number; maintNo: string; assetTag: string | null; assetName: string; status: string; kind: string; createdAt: Date; cost: string | null }[];
  licences: { id: number; licenseNo: string; name: string; kind: string; status: string; renewalDate: string | null; cost: string | null }[];
}

const day = (value: unknown): string | null => (value === null || value === undefined ? null : value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));

export async function getVendor(id: number, viewer: AssetViewer, db: Queryable = getDbPool()): Promise<VendorDetail | null> {
  if (!can(viewer, "view_all")) return null;
  const [rows] = await db.query<Row[]>(`${VENDOR_SQL} WHERE v.id = ?`, [id]);
  if (!rows[0]) return null;
  const money = can(viewer, "view_financial");
  const [[contracts], [maintenance], [licences]] = await Promise.all([
    db.query<Row[]>("SELECT c.id, c.contract_no, c.kind, c.start_date, c.end_date, c.active, c.cost, (SELECT COUNT(*) FROM asset_contract_items i WHERE i.contract_id = c.id) AS n FROM asset_contracts c WHERE c.vendor_id = ? ORDER BY c.end_date DESC LIMIT 200", [id]),
    db.query<Row[]>("SELECT m.id, m.maint_no, a.asset_tag, a.name, m.status, m.kind, m.created_at, m.cost FROM asset_maintenance m JOIN assets a ON a.id = m.asset_id WHERE m.vendor_id = ? ORDER BY m.id DESC LIMIT 200", [id]),
    db.query<Row[]>("SELECT id, license_no, name, kind, status, renewal_date, cost FROM asset_licenses WHERE vendor_id = ? ORDER BY name LIMIT 200", [id]),
  ]);
  return {
    ...toVendor(rows[0]),
    contracts: contracts.map((row) => ({ id: Number(row.id), contractNo: String(row.contract_no), kind: String(row.kind), startDate: day(row.start_date) ?? "", endDate: day(row.end_date) ?? "", active: Boolean(row.active), cost: money ? String(row.cost) : null, assetCount: Number(row.n) })),
    maintenance: maintenance.map((row) => ({ id: Number(row.id), maintNo: String(row.maint_no), assetTag: (row.asset_tag as string | null) ?? null, assetName: String(row.name), status: String(row.status), kind: String(row.kind), createdAt: row.created_at as Date, cost: money ? String(row.cost) : null })),
    licences: licences.map((row) => ({ id: Number(row.id), licenseNo: String(row.license_no), name: String(row.name), kind: String(row.kind), status: String(row.status), renewalDate: day(row.renewal_date), cost: money ? String(row.cost) : null })),
  };
}

export async function vendorOptions(service?: VendorService, db: Queryable = getDbPool()): Promise<{ id: number; name: string; code: string }[]> {
  const [rows] = await db.query<Row[]>(`SELECT id, code, name FROM asset_vendors WHERE active = TRUE${service ? " AND FIND_IN_SET(?, services) > 0" : ""} ORDER BY name`, service ? [service] : []);
  return rows.map((row) => ({ id: Number(row.id), code: String(row.code), name: String(row.name) }));
}

export async function saveVendor(id: number | null, input: VendorInput, actor: AssetActor): Promise<AssetResult<{ id: number }>> {
  if (!can(actor, "manage_masters")) return { ok: false, code: "FORBIDDEN", message: "You can't change vendors." };
  const checked = checkVendor(input);
  if (!checked.ok) return { ok: false, code: "INVALID", message: "Check the highlighted fields.", fieldErrors: checked.errors };
  const v = checked.value;
  const columns = { code: v.code, name: v.name, services: v.services.join(","), contact_name: v.contactName, email: v.email, phone: v.phone, gstin: v.gstin, address: v.address, notes: v.notes, active: v.active };
  return asResult(
    () =>
      withTransaction(async (conn) => {
        const [clash] = await conn.query<Row[]>("SELECT id FROM asset_vendors WHERE code = ? AND id <> ?", [v.code, id ?? 0]);
        if (clash[0]) throw new AssetError("INVALID", "Check the highlighted fields.", { code: "Another vendor already uses this code." });
        const keys = Object.keys(columns) as (keyof typeof columns)[];
        if (id === null) {
          const [result] = await conn.query<ResultSetHeader>(`INSERT INTO asset_vendors (${keys.join(", ")}, created_by) VALUES (${keys.map(() => "?").join(", ")}, ?)`, [...keys.map((k) => columns[k]), actor.id]);
          await recordAudit({ actorUserId: actor.id, action: "ASSET_MASTER_VENDOR_CREATED", entityType: "ASSET_VENDOR", entityId: result.insertId, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { after: columns } }, conn);
          return { id: result.insertId };
        }
        const [rows] = await conn.query<Row[]>("SELECT code, name, services, contact_name, email, phone, gstin, address, notes, active FROM asset_vendors WHERE id = ? FOR UPDATE", [id]);
        if (!rows[0]) throw new AssetError("NOT_FOUND", "Not found.");
        await conn.query(`UPDATE asset_vendors SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_by = ? WHERE id = ?`, [...keys.map((k) => columns[k]), actor.id, id]);
        await recordAudit({ actorUserId: actor.id, action: "ASSET_MASTER_VENDOR_UPDATED", entityType: "ASSET_VENDOR", entityId: id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { before: { ...rows[0] }, after: columns } }, conn);
        return { id };
      }),
    id === null ? "Vendor added." : "Vendor saved.",
  );
}

// A vendor is never deleted once anything points at it; otherwise it may be.
export async function deleteVendor(id: number, actor: AssetActor): Promise<AssetResult> {
  if (!can(actor, "manage_masters")) return { ok: false, code: "FORBIDDEN", message: "You can't change vendors." };
  return asResult(
    () =>
      withTransaction(async (conn) => {
        const [rows] = await conn.query<Row[]>("SELECT * FROM asset_vendors WHERE id = ? FOR UPDATE", [id]);
        if (!rows[0]) throw new AssetError("NOT_FOUND", "Not found.");
        const [used] = await conn.query<(RowDataPacket & { n: number })[]>(
          `SELECT (SELECT COUNT(*) FROM assets WHERE vendor_id = ?) + (SELECT COUNT(*) FROM asset_contracts WHERE vendor_id = ?) + (SELECT COUNT(*) FROM asset_maintenance WHERE vendor_id = ?)
                + (SELECT COUNT(*) FROM asset_licenses WHERE vendor_id = ?) + (SELECT COUNT(*) FROM asset_disposals WHERE vendor_id = ?) AS n`,
          [id, id, id, id, id],
        );
        if (Number(used[0]?.n ?? 0) > 0) throw new AssetError("STATE", "This vendor is on assets, contracts, repairs or licences, so it can't be deleted. Deactivate it instead.");
        await conn.query("DELETE FROM asset_vendors WHERE id = ?", [id]);
        await recordAudit({ actorUserId: actor.id, action: "ASSET_MASTER_VENDOR_DELETED", entityType: "ASSET_VENDOR", entityId: id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { before: { code: rows[0].code, name: rows[0].name } } }, conn);
        return undefined;
      }),
    "Vendor deleted.",
  );
}
