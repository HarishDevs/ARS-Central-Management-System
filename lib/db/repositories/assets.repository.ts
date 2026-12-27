import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import type { AssetScope } from "@/server/assets/permissions";
import type { AssetStatus } from "@/server/assets/lifecycle";

// v1.128.0: read models of the IT Assets register. Every list takes the
// viewer's scope (staff: all; others: their own + their reporting tree's
// assets) and applies it in SQL, so nothing out of scope is ever read.
// Financial and infrastructure fields are removed later by redact().

export interface AssetListItem {
  id: number;
  assetTag: string | null;
  qrToken: string;
  name: string;
  isDraft: boolean;
  status: AssetStatus;
  condition: string;
  categoryId: number;
  categoryName: string;
  brandName: string | null;
  modelName: string | null;
  serialNo: string | null;
  custodianUserId: number | null;
  custodianName: string | null;
  departmentName: string | null;
  locationName: string | null;
  warrantyEnd: string | null;
  purchaseDate: string | null;
  purchaseCost: string | null;
  capitalizedCost: string | null;
  bookValue: string | null;
  locationVerified: boolean;
  hostname: string | null;
  updatedAt: Date;
}

export interface AssetDetail extends AssetListItem {
  description: string | null;
  partNo: string | null;
  parentAssetId: number | null;
  parentAssetTag: string | null;
  brandId: number | null;
  modelId: number | null;
  specs: Record<string, string>;
  macAddress: string | null;
  ipAddress: string | null;
  operatingSystem: string | null;
  vendorId: number | null;
  vendorName: string | null;
  poNumber: string | null;
  invoiceNo: string | null;
  invoiceDate: string | null;
  currency: string;
  warrantyStart: string | null;
  warrantyTerms: string | null;
  locationId: number | null;
  departmentId: number | null;
  depMethod: "SLM" | "WDV" | "NONE";
  usefulLifeMonths: number | null;
  wdvRatePercent: string | null;
  residualValue: string | null;
  proRata: "DAY" | "MONTH";
  depStartDate: string | null;
  openingAccumulatedDep: string | null;
  openingAsOf: string | null;
  disposalValue: string | null;
  accumulatedDep: string | null;
  retiredAt: Date | null;
  disposedAt: Date | null;
  notes: string | null;
  rowVersion: number;
  createdAt: Date;
  createdByName: string | null;
  importBatchId: number | null;
  isAccessory: boolean;
  categorySpecFields: SpecField[];
}

export interface SpecField {
  key: string;
  label: string;
  type: "TEXT" | "NUMBER" | "CHOICE";
  required: boolean;
  choices?: string[];
}

const dateText = (value: Date | string | null): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value.slice(0, 10);
  return value.toISOString().slice(0, 10);
};
const money = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));
const json = <T>(value: unknown, fallback: T): T => {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
};

// Book value: the latest depreciation entry's closing value, else capitalised cost - carried-in accumulated.
const BOOK_SQL = `COALESCE((SELECT e.closing_value FROM asset_dep_entries e JOIN asset_dep_periods p ON p.id = e.period_id AND p.status = 'LOCKED' WHERE e.asset_id = a.id ORDER BY p.period_month DESC, e.id DESC LIMIT 1), a.capitalized_cost - a.opening_accumulated_dep)`;
const ACCUM_SQL = `COALESCE((SELECT e.accumulated FROM asset_dep_entries e JOIN asset_dep_periods p ON p.id = e.period_id AND p.status = 'LOCKED' WHERE e.asset_id = a.id ORDER BY p.period_month DESC, e.id DESC LIMIT 1), a.opening_accumulated_dep)`;

const LIST_COLUMNS = `a.id, a.asset_tag, a.qr_token, a.name, a.is_draft, a.status, a.asset_condition, a.category_id, c.name AS category_name,
  b.name AS brand_name, m.name AS model_name, a.serial_no, a.custodian_user_id, u.name AS custodian_name, d.name AS department_name,
  l.name AS location_name, a.warranty_end, a.purchase_date, a.purchase_cost, a.capitalized_cost, ${BOOK_SQL} AS book_value,
  a.location_verified, a.hostname, a.updated_at`;
const LIST_JOINS = `FROM assets a
  JOIN asset_categories c ON c.id = a.category_id
  LEFT JOIN asset_brands b ON b.id = a.brand_id
  LEFT JOIN asset_models m ON m.id = a.model_id
  LEFT JOIN users u ON u.id = a.custodian_user_id
  LEFT JOIN departments d ON d.id = a.department_id
  LEFT JOIN asset_locations l ON l.id = a.location_id`;

type ListRow = RowDataPacket & Record<string, unknown>;
function toListItem(row: ListRow): AssetListItem {
  return {
    id: Number(row.id),
    assetTag: (row.asset_tag as string | null) ?? null,
    qrToken: String(row.qr_token),
    name: String(row.name),
    isDraft: Boolean(row.is_draft),
    status: row.status as AssetStatus,
    condition: String(row.asset_condition),
    categoryId: Number(row.category_id),
    categoryName: String(row.category_name),
    brandName: (row.brand_name as string | null) ?? null,
    modelName: (row.model_name as string | null) ?? null,
    serialNo: (row.serial_no as string | null) ?? null,
    custodianUserId: row.custodian_user_id === null ? null : Number(row.custodian_user_id),
    custodianName: (row.custodian_name as string | null) ?? null,
    departmentName: (row.department_name as string | null) ?? null,
    locationName: (row.location_name as string | null) ?? null,
    warrantyEnd: dateText(row.warranty_end as Date | null),
    purchaseDate: dateText(row.purchase_date as Date | null),
    purchaseCost: money(row.purchase_cost),
    capitalizedCost: money(row.capitalized_cost),
    bookValue: money(row.book_value),
    locationVerified: Boolean(row.location_verified),
    hostname: (row.hostname as string | null) ?? null,
    updatedAt: row.updated_at as Date,
  };
}

// The SQL for a scope: staff see everything; others the assets held by them
// or their team (custodian), plus nothing else.
export function scopeSql(scope: AssetScope, alias = "a"): { sql: string; params: unknown[] } {
  if (scope.kind === "ALL") return { sql: "1 = 1", params: [] };
  if (!scope.userIds.length) return { sql: "1 = 0", params: [] };
  return { sql: `${alias}.custodian_user_id IN (?)`, params: [scope.userIds] };
}

export interface AssetFilter {
  q?: string;
  status?: AssetStatus | "DRAFT" | null;
  categoryId?: number | null;
  departmentId?: number | null;
  locationId?: number | null;
  custodianId?: number | null;
  warranty?: "EXPIRING" | "EXPIRED" | null;
  warrantyDays?: number;
  unverified?: boolean;
  includeDisposed?: boolean;
}

export const ASSET_SORTS = { tag: "a.asset_tag", name: "a.name", category: "c.name", status: "a.status", holder: "u.name", department: "d.name", location: "l.name", warranty: "a.warranty_end", purchased: "a.purchase_date", updated: "a.updated_at" } as const;
export type AssetSort = keyof typeof ASSET_SORTS;
export const ASSET_PAGE_SIZE = 50;

function filterSql(filter: AssetFilter, scope: AssetScope): { where: string; params: unknown[] } {
  const parts: string[] = ["a.deleted_at IS NULL"];
  const params: unknown[] = [];
  const scoped = scopeSql(scope);
  parts.push(scoped.sql);
  params.push(...scoped.params);
  if (filter.status === "DRAFT") parts.push("a.is_draft = TRUE");
  else if (filter.status) {
    parts.push("a.status = ? AND a.is_draft = FALSE");
    params.push(filter.status);
  } else if (!filter.includeDisposed) parts.push("a.status <> 'DISPOSED'");
  if (filter.categoryId) {
    parts.push("a.category_id = ?");
    params.push(filter.categoryId);
  }
  if (filter.departmentId) {
    parts.push("a.department_id = ?");
    params.push(filter.departmentId);
  }
  if (filter.locationId) {
    parts.push("a.location_id = ?");
    params.push(filter.locationId);
  }
  if (filter.custodianId) {
    parts.push("a.custodian_user_id = ?");
    params.push(filter.custodianId);
  }
  if (filter.warranty === "EXPIRING") {
    parts.push("a.warranty_end BETWEEN UTC_DATE() AND DATE_ADD(UTC_DATE(), INTERVAL ? DAY)");
    params.push(filter.warrantyDays ?? 30);
  } else if (filter.warranty === "EXPIRED") parts.push("a.warranty_end < UTC_DATE()");
  if (filter.unverified) parts.push("a.location_verified = FALSE");
  const q = (filter.q ?? "").trim().slice(0, 100);
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    parts.push("(a.asset_tag LIKE ? OR a.name LIKE ? OR a.serial_no LIKE ? OR u.name LIKE ? OR m.name LIKE ? OR b.name LIKE ?)");
    params.push(like, like, like, like, like, like);
  }
  return { where: parts.join(" AND "), params };
}

export async function listAssets(
  filter: AssetFilter,
  scope: AssetScope,
  options: { page?: number; pageSize?: number; sort?: AssetSort; dir?: "asc" | "desc" } = {},
  db: Queryable = getDbPool(),
): Promise<{ items: AssetListItem[]; total: number }> {
  const { where, params } = filterSql(filter, scope);
  const pageSize = Math.min(options.pageSize ?? ASSET_PAGE_SIZE, 5000);
  const page = Math.max(1, options.page ?? 1);
  const order = `${ASSET_SORTS[options.sort ?? "updated"]} ${options.dir === "asc" ? "ASC" : "DESC"}, a.id DESC`;
  const [[count], [rows]] = await Promise.all([
    db.query<(RowDataPacket & { n: number })[]>(`SELECT COUNT(*) AS n ${LIST_JOINS} WHERE ${where}`, params),
    db.query<ListRow[]>(`SELECT ${LIST_COLUMNS} ${LIST_JOINS} WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`, [...params, pageSize, (page - 1) * pageSize]),
  ]);
  return { items: rows.map(toListItem), total: Number(count[0]?.n ?? 0) };
}

export async function getAsset(id: number, db: Queryable = getDbPool()): Promise<AssetDetail | null> {
  const [rows] = await db.query<ListRow[]>(
    `SELECT ${LIST_COLUMNS}, a.description, a.part_no, a.parent_asset_id, pa.asset_tag AS parent_asset_tag, a.brand_id, a.model_id, a.specs_json,
       a.mac_address, a.ip_address, a.operating_system, a.vendor_id, v.name AS vendor_name, a.po_number, a.invoice_no, a.invoice_date, a.currency,
       a.warranty_start, a.warranty_terms, a.location_id, a.department_id, a.dep_method, a.useful_life_months, a.wdv_rate_percent, a.residual_value,
       a.pro_rata, a.dep_start_date, a.opening_accumulated_dep, a.opening_as_of, a.disposal_value, ${ACCUM_SQL} AS accumulated_dep, a.retired_at,
       a.disposed_at, a.notes, a.row_version, a.created_at, cu.name AS created_by_name, a.import_batch_id, c.is_accessory, c.spec_fields_json
     ${LIST_JOINS}
       LEFT JOIN assets pa ON pa.id = a.parent_asset_id
       LEFT JOIN asset_vendors v ON v.id = a.vendor_id
       LEFT JOIN users cu ON cu.id = a.created_by
     WHERE a.id = ? AND a.deleted_at IS NULL`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    ...toListItem(row),
    description: (row.description as string | null) ?? null,
    partNo: (row.part_no as string | null) ?? null,
    parentAssetId: row.parent_asset_id === null ? null : Number(row.parent_asset_id),
    parentAssetTag: (row.parent_asset_tag as string | null) ?? null,
    brandId: row.brand_id === null ? null : Number(row.brand_id),
    modelId: row.model_id === null ? null : Number(row.model_id),
    specs: json<Record<string, string>>(row.specs_json, {}),
    macAddress: (row.mac_address as string | null) ?? null,
    ipAddress: (row.ip_address as string | null) ?? null,
    operatingSystem: (row.operating_system as string | null) ?? null,
    vendorId: row.vendor_id === null ? null : Number(row.vendor_id),
    vendorName: (row.vendor_name as string | null) ?? null,
    poNumber: (row.po_number as string | null) ?? null,
    invoiceNo: (row.invoice_no as string | null) ?? null,
    invoiceDate: dateText(row.invoice_date as Date | null),
    currency: String(row.currency),
    warrantyStart: dateText(row.warranty_start as Date | null),
    warrantyTerms: (row.warranty_terms as string | null) ?? null,
    locationId: row.location_id === null ? null : Number(row.location_id),
    departmentId: row.department_id === null ? null : Number(row.department_id),
    depMethod: row.dep_method as AssetDetail["depMethod"],
    usefulLifeMonths: row.useful_life_months === null ? null : Number(row.useful_life_months),
    wdvRatePercent: money(row.wdv_rate_percent),
    residualValue: money(row.residual_value),
    proRata: row.pro_rata as AssetDetail["proRata"],
    depStartDate: dateText(row.dep_start_date as Date | null),
    openingAccumulatedDep: money(row.opening_accumulated_dep),
    openingAsOf: dateText(row.opening_as_of as Date | null),
    disposalValue: money(row.disposal_value),
    accumulatedDep: money(row.accumulated_dep),
    retiredAt: (row.retired_at as Date | null) ?? null,
    disposedAt: (row.disposed_at as Date | null) ?? null,
    notes: (row.notes as string | null) ?? null,
    rowVersion: Number(row.row_version),
    createdAt: row.created_at as Date,
    createdByName: (row.created_by_name as string | null) ?? null,
    importBatchId: row.import_batch_id === null ? null : Number(row.import_batch_id),
    isAccessory: Boolean(row.is_accessory),
    categorySpecFields: json<SpecField[]>(row.spec_fields_json, []),
  };
}

export async function findAssetIdByToken(token: string, db: Queryable = getDbPool()): Promise<number | null> {
  if (!/^[A-Za-z0-9_-]{22}$/.test(token)) return null;
  const [rows] = await db.query<(RowDataPacket & { id: number })[]>("SELECT id FROM assets WHERE qr_token = ? AND deleted_at IS NULL", [token]);
  return rows[0]?.id ?? null;
}

export async function findAssetIdByTag(tag: string, db: Queryable = getDbPool()): Promise<number | null> {
  const clean = tag.trim().toUpperCase().slice(0, 40);
  if (!clean) return null;
  const [rows] = await db.query<(RowDataPacket & { id: number })[]>("SELECT id FROM assets WHERE asset_tag = ? AND deleted_at IS NULL", [clean]);
  return rows[0]?.id ?? null;
}

export interface AssetEvent {
  id: number;
  type: string;
  fromStatus: string | null;
  toStatus: string | null;
  actorName: string | null;
  summary: string;
  payload: Record<string, unknown> | null;
  at: Date;
}

export async function listAssetEvents(assetId: number, db: Queryable = getDbPool()): Promise<AssetEvent[]> {
  const [rows] = await db.query<ListRow[]>(
    "SELECT e.id, e.event_type, e.from_status, e.to_status, u.name AS actor_name, e.summary, e.payload_json, e.created_at FROM asset_events e LEFT JOIN users u ON u.id = e.actor_id WHERE e.asset_id = ? ORDER BY e.id DESC LIMIT 500",
    [assetId],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    type: String(row.event_type),
    fromStatus: (row.from_status as string | null) ?? null,
    toStatus: (row.to_status as string | null) ?? null,
    actorName: (row.actor_name as string | null) ?? null,
    summary: String(row.summary),
    payload: json<Record<string, unknown> | null>(row.payload_json, null),
    at: row.created_at as Date,
  }));
}

export interface AllocationRow {
  id: number;
  assetId: number;
  userId: number;
  userName: string;
  departmentName: string | null;
  locationName: string | null;
  handoverId: number | null;
  handoverNo: string | null;
  acknowledgedAt: Date | null;
  startAt: Date;
  expectedReturnOn: string | null;
  endAt: Date | null;
  endReason: string | null;
  allocatedByName: string | null;
}

export async function listAllocations(where: { assetId?: number; userId?: number; openOnly?: boolean }, db: Queryable = getDbPool()): Promise<AllocationRow[]> {
  const parts = ["1 = 1"];
  const params: unknown[] = [];
  if (where.assetId) {
    parts.push("al.asset_id = ?");
    params.push(where.assetId);
  }
  if (where.userId) {
    parts.push("al.user_id = ?");
    params.push(where.userId);
  }
  if (where.openOnly) parts.push("al.end_at IS NULL");
  const [rows] = await db.query<ListRow[]>(
    `SELECT al.id, al.asset_id, al.user_id, u.name AS user_name, d.name AS department_name, l.name AS location_name, al.handover_id, h.handover_no,
            h.acknowledged_at, al.start_at, al.expected_return_on, al.end_at, al.end_reason, ab.name AS allocated_by_name
       FROM asset_allocations al
       JOIN users u ON u.id = al.user_id
       LEFT JOIN departments d ON d.id = al.department_id
       LEFT JOIN asset_locations l ON l.id = al.location_id
       LEFT JOIN asset_handovers h ON h.id = al.handover_id
       LEFT JOIN users ab ON ab.id = al.allocated_by
      WHERE ${parts.join(" AND ")}
      ORDER BY al.start_at DESC, al.id DESC LIMIT 500`,
    params,
  );
  return rows.map((row) => ({
    id: Number(row.id),
    assetId: Number(row.asset_id),
    userId: Number(row.user_id),
    userName: String(row.user_name),
    departmentName: (row.department_name as string | null) ?? null,
    locationName: (row.location_name as string | null) ?? null,
    handoverId: row.handover_id === null ? null : Number(row.handover_id),
    handoverNo: (row.handover_no as string | null) ?? null,
    acknowledgedAt: (row.acknowledged_at as Date | null) ?? null,
    startAt: row.start_at as Date,
    expectedReturnOn: dateText(row.expected_return_on as Date | null),
    endAt: (row.end_at as Date | null) ?? null,
    endReason: (row.end_reason as string | null) ?? null,
    allocatedByName: (row.allocated_by_name as string | null) ?? null,
  }));
}

// ---- masters (small lists for pickers) ----
export interface Option {
  id: number;
  name: string;
  active: boolean;
}
export interface CategoryOption extends Option {
  code: string;
  idPrefix: string;
  isAccessory: boolean;
  specFields: SpecField[];
  depMethod: "SLM" | "WDV" | "NONE";
  usefulLifeMonths: number;
  wdvRatePercent: string | null;
  residualPercent: string;
  proRata: "DAY" | "MONTH";
  capitaliseMin: string;
  lowStockLevel: number | null;
}

export async function listCategories(db: Queryable = getDbPool()): Promise<CategoryOption[]> {
  const [rows] = await db.query<ListRow[]>("SELECT * FROM asset_categories ORDER BY active DESC, name");
  return rows.map((row) => ({
    id: Number(row.id),
    name: String(row.name),
    active: Boolean(row.active),
    code: String(row.code),
    idPrefix: String(row.id_prefix),
    isAccessory: Boolean(row.is_accessory),
    specFields: json<SpecField[]>(row.spec_fields_json, []),
    depMethod: row.dep_method as CategoryOption["depMethod"],
    usefulLifeMonths: Number(row.useful_life_months),
    wdvRatePercent: money(row.wdv_rate_percent),
    residualPercent: String(row.residual_percent),
    proRata: row.pro_rata as CategoryOption["proRata"],
    capitaliseMin: String(row.capitalise_min),
    lowStockLevel: row.low_stock_level === null ? null : Number(row.low_stock_level),
  }));
}

export async function listSimple(table: "asset_brands" | "asset_vendors" | "asset_locations", db: Queryable = getDbPool()): Promise<Option[]> {
  const [rows] = await db.query<ListRow[]>(`SELECT id, name, active FROM ${table} ORDER BY active DESC, name`);
  return rows.map((row) => ({ id: Number(row.id), name: String(row.name), active: Boolean(row.active) }));
}

export async function listModels(db: Queryable = getDbPool()): Promise<(Option & { brandId: number; brandName: string; categoryId: number })[]> {
  const [rows] = await db.query<ListRow[]>("SELECT m.id, m.name, m.active, m.brand_id, b.name AS brand_name, m.category_id FROM asset_models m JOIN asset_brands b ON b.id = m.brand_id ORDER BY b.name, m.name");
  return rows.map((row) => ({ id: Number(row.id), name: String(row.name), active: Boolean(row.active), brandId: Number(row.brand_id), brandName: String(row.brand_name), categoryId: Number(row.category_id) }));
}

export async function listDepartmentsBasic(db: Queryable = getDbPool()): Promise<Option[]> {
  const [rows] = await db.query<ListRow[]>("SELECT id, name, active FROM departments ORDER BY active DESC, name");
  return rows.map((row) => ({ id: Number(row.id), name: String(row.name), active: Boolean(row.active) }));
}

export async function userBasics(userId: number, db: Queryable = getDbPool()): Promise<{ id: number; name: string; active: boolean; departmentId: number | null; email: string } | null> {
  const [rows] = await db.query<ListRow[]>("SELECT id, name, active, department_id, email FROM users WHERE id = ?", [userId]);
  const row = rows[0];
  return row ? { id: Number(row.id), name: String(row.name), active: Boolean(row.active), departmentId: row.department_id === null ? null : Number(row.department_id), email: String(row.email) } : null;
}
