import "server-only";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { listCategories, type CategoryOption } from "@/lib/db/repositories/assets.repository";
import { AssetError, asResult, type AssetResult } from "@/server/assets/core";
import { can } from "@/server/assets/permissions";
import { rateToDecimal, toDecimal } from "@/server/assets/money";
import { checkCategory, CODE_RE, LOCATION_KINDS, makesCycle, type CategoryForm, type SpecFieldDef } from "@/features/assets/ops/rules";
import type { AssetActor } from "@/server/assets/context";

// v1.128.0 (spec §4 modules 3, 4): the IT Assets masters: categories (Asset ID
// prefix, specification fields, book depreciation defaults), brands, models
// and locations. Only manage_masters may change them; every change is in the
// audit log with the values before and after. A master that is in use is
// deactivated, never deleted; an unused one may be deleted.

type Row = RowDataPacket & Record<string, unknown>;
const FORBIDDEN = { ok: false as const, code: "FORBIDDEN" as const, message: "You can't change the IT Assets masters." };

async function audit(actor: AssetActor, action: string, entityType: string, entityId: number | null, metadata: Record<string, unknown>, db: Queryable) {
  await recordAudit({ actorUserId: actor.id, action, entityType, entityId, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata }, db);
}

const count = async (db: Queryable, sql: string, params: unknown[]): Promise<number> => {
  const [rows] = await db.query<(RowDataPacket & { n: number })[]>(sql, params);
  return Number(rows[0]?.n ?? 0);
};

// ---------------------------------------------------------------- categories
export interface CategoryAdmin extends CategoryOption {
  isConsumable: boolean;
  assetCount: number;
  modelCount: number;
}

export async function listCategoriesAdmin(db: Queryable = getDbPool()): Promise<CategoryAdmin[]> {
  const [categories, [extra]] = await Promise.all([
    listCategories(db),
    db.query<Row[]>(
      `SELECT c.id, c.is_consumable,
              (SELECT COUNT(*) FROM assets a WHERE a.category_id = c.id) AS asset_count,
              (SELECT COUNT(*) FROM asset_models m WHERE m.category_id = c.id) AS model_count
         FROM asset_categories c`,
    ),
  ]);
  const byId = new Map(extra.map((row) => [Number(row.id), row]));
  return categories.map((category) => {
    const row = byId.get(category.id);
    return { ...category, isConsumable: Boolean(row?.is_consumable), assetCount: Number(row?.asset_count ?? 0), modelCount: Number(row?.model_count ?? 0) };
  });
}

export async function saveCategory(id: number | null, form: CategoryForm, actor: AssetActor): Promise<AssetResult<{ id: number }>> {
  if (!can(actor, "manage_masters")) return FORBIDDEN;
  const checked = checkCategory(form);
  if (!checked.ok) return { ok: false, code: "INVALID", message: "Check the highlighted fields.", fieldErrors: checked.errors };
  const value = checked.value;
  return asResult(
    () =>
      withTransaction(async (conn) => {
        const columns: Record<string, unknown> = {
          code: value.code,
          name: value.name,
          id_prefix: value.idPrefix,
          is_accessory: value.isAccessory,
          is_consumable: value.isConsumable,
          spec_fields_json: JSON.stringify(value.specFields),
          dep_method: value.depMethod,
          useful_life_months: value.usefulLifeMonths,
          wdv_rate_percent: value.wdvRate === null ? null : rateToDecimal(value.wdvRate),
          residual_percent: rateToDecimal(value.residual),
          pro_rata: value.proRata,
          capitalise_min: toDecimal(value.capitaliseMin),
          low_stock_level: value.lowStockLevel,
        };
        const clash = async (column: "code" | "id_prefix", text: string) => (await count(conn, `SELECT COUNT(*) AS n FROM asset_categories WHERE ${column} = ? AND id <> ?`, [text, id ?? 0])) > 0;
        const errors: Record<string, string> = {};
        if (await clash("code", value.code)) errors.code = "Another category already uses this code.";
        if (await clash("id_prefix", value.idPrefix)) errors.idPrefix = "Another category already uses this prefix.";
        if (Object.keys(errors).length) throw new AssetError("INVALID", "Check the highlighted fields.", errors);
        if (id === null) {
          const keys = Object.keys(columns);
          const [result] = await conn.query<ResultSetHeader>(`INSERT INTO asset_categories (${keys.map((k) => `\`${k}\``).join(", ")}, created_by) VALUES (${keys.map(() => "?").join(", ")}, ?)`, [...keys.map((k) => columns[k]), actor.id]);
          await audit(actor, "ASSET_MASTER_CATEGORY_CREATED", "ASSET_CATEGORY", result.insertId, { after: columns }, conn);
          return { id: result.insertId };
        }
        const [rows] = await conn.query<Row[]>("SELECT * FROM asset_categories WHERE id = ? FOR UPDATE", [id]);
        const before = rows[0];
        if (!before) throw new AssetError("NOT_FOUND", "Not found.");
        // The prefix is part of every Asset ID made with it: locked once any asset uses the category.
        if (String(before.id_prefix) !== value.idPrefix && (await count(conn, "SELECT COUNT(*) AS n FROM assets WHERE category_id = ?", [id])) > 0) {
          throw new AssetError("INVALID", "Check the highlighted fields.", { idPrefix: `Assets already use the prefix ${String(before.id_prefix)}, so it can't change (Asset IDs never change).` });
        }
        const keys = Object.keys(columns);
        await conn.query(`UPDATE asset_categories SET ${keys.map((k) => `\`${k}\` = ?`).join(", ")}, updated_by = ? WHERE id = ?`, [...keys.map((k) => columns[k]), actor.id, id]);
        await audit(actor, "ASSET_MASTER_CATEGORY_UPDATED", "ASSET_CATEGORY", id, { before: plain(before), after: columns }, conn);
        return { id };
      }),
    id === null ? "Category added." : "Category saved.",
  );
}

const plain = (row: Row): Record<string, unknown> => {
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) if (!["created_at", "updated_at", "created_by", "updated_by"].includes(key)) copy[key] = value instanceof Date ? value.toISOString() : value;
  return copy;
};

// ---------------------------------------------------------------- brands and models
export interface BrandAdmin {
  id: number;
  name: string;
  active: boolean;
  assetCount: number;
  modelCount: number;
}
export interface ModelAdmin {
  id: number;
  name: string;
  active: boolean;
  brandId: number;
  brandName: string;
  categoryId: number;
  categoryName: string;
  specDefaults: Record<string, string>;
  assetCount: number;
}

export async function listBrandsAdmin(db: Queryable = getDbPool()): Promise<BrandAdmin[]> {
  const [rows] = await db.query<Row[]>(
    `SELECT b.id, b.name, b.active, (SELECT COUNT(*) FROM assets a WHERE a.brand_id = b.id) AS asset_count, (SELECT COUNT(*) FROM asset_models m WHERE m.brand_id = b.id) AS model_count
       FROM asset_brands b ORDER BY b.active DESC, b.name`,
  );
  return rows.map((row) => ({ id: Number(row.id), name: String(row.name), active: Boolean(row.active), assetCount: Number(row.asset_count), modelCount: Number(row.model_count) }));
}

export async function listModelsAdmin(db: Queryable = getDbPool()): Promise<ModelAdmin[]> {
  const [rows] = await db.query<Row[]>(
    `SELECT m.id, m.name, m.active, m.brand_id, b.name AS brand_name, m.category_id, c.name AS category_name, m.spec_defaults_json,
            (SELECT COUNT(*) FROM assets a WHERE a.model_id = m.id) AS asset_count
       FROM asset_models m JOIN asset_brands b ON b.id = m.brand_id JOIN asset_categories c ON c.id = m.category_id
      ORDER BY m.active DESC, b.name, m.name`,
  );
  return rows.map((row) => {
    const raw = row.spec_defaults_json;
    const specDefaults = (typeof raw === "string" ? JSON.parse(raw) : raw ?? {}) as Record<string, string>;
    return { id: Number(row.id), name: String(row.name), active: Boolean(row.active), brandId: Number(row.brand_id), brandName: String(row.brand_name), categoryId: Number(row.category_id), categoryName: String(row.category_name), specDefaults, assetCount: Number(row.asset_count) };
  });
}

export async function saveBrand(id: number | null, rawName: string, actor: AssetActor): Promise<AssetResult<{ id: number }>> {
  if (!can(actor, "manage_masters")) return FORBIDDEN;
  const name = rawName.trim().replace(/\s+/g, " ");
  if (name.length < 1 || name.length > 120) return { ok: false, code: "INVALID", message: "Check the highlighted fields.", fieldErrors: { name: "Use 1 to 120 characters." } };
  return asResult(
    () =>
      withTransaction(async (conn) => {
        if ((await count(conn, "SELECT COUNT(*) AS n FROM asset_brands WHERE name = ? AND id <> ?", [name, id ?? 0])) > 0) throw new AssetError("INVALID", "Check the highlighted fields.", { name: "This brand already exists." });
        if (id === null) {
          const [result] = await conn.query<ResultSetHeader>("INSERT INTO asset_brands (name, created_by) VALUES (?, ?)", [name, actor.id]);
          await audit(actor, "ASSET_MASTER_BRAND_CREATED", "ASSET_BRAND", result.insertId, { after: { name } }, conn);
          return { id: result.insertId };
        }
        const [rows] = await conn.query<Row[]>("SELECT name FROM asset_brands WHERE id = ? FOR UPDATE", [id]);
        if (!rows[0]) throw new AssetError("NOT_FOUND", "Not found.");
        await conn.query("UPDATE asset_brands SET name = ? WHERE id = ?", [name, id]);
        await audit(actor, "ASSET_MASTER_BRAND_UPDATED", "ASSET_BRAND", id, { before: { name: rows[0].name }, after: { name } }, conn);
        return { id };
      }),
    id === null ? "Brand added." : "Brand saved.",
  );
}

// Model defaults: only the category's specification keys, values checked against their type.
export function checkSpecDefaults(raw: string, fields: readonly SpecFieldDef[]): { ok: true; value: Record<string, string> } | { ok: false; message: string } {
  if (!raw.trim()) return { ok: true, value: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, message: "The specification defaults couldn't be read." };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, message: "The specification defaults couldn't be read." };
  const value: Record<string, string> = {};
  for (const [key, given] of Object.entries(parsed as Record<string, unknown>)) {
    const text = String(given ?? "").trim();
    if (!text) continue;
    const field = fields.find((item) => item.key === key);
    if (!field) return { ok: false, message: `"${key}" isn't a specification of this category.` };
    if (text.length > 200) return { ok: false, message: `${field.label}: keep it to 200 characters.` };
    if (field.type === "NUMBER" && !/^\d{1,9}(\.\d{1,3})?$/.test(text)) return { ok: false, message: `${field.label} must be a number.` };
    if (field.type === "CHOICE" && !(field.choices ?? []).includes(text)) return { ok: false, message: `Choose one of the ${field.label} options.` };
    value[key] = text;
  }
  return { ok: true, value };
}

export async function saveModel(id: number | null, input: { brandId: number | null; categoryId: number | null; name: string; specDefaults: string }, actor: AssetActor): Promise<AssetResult<{ id: number }>> {
  if (!can(actor, "manage_masters")) return FORBIDDEN;
  const name = input.name.trim().replace(/\s+/g, " ");
  const errors: Record<string, string> = {};
  if (name.length < 1 || name.length > 150) errors.name = "Use 1 to 150 characters.";
  if (!input.brandId) errors.brandId = "Choose a brand.";
  if (!input.categoryId) errors.categoryId = "Choose a category.";
  if (Object.keys(errors).length) return { ok: false, code: "INVALID", message: "Check the highlighted fields.", fieldErrors: errors };
  return asResult(
    () =>
      withTransaction(async (conn) => {
        const [brand] = await conn.query<Row[]>("SELECT id, active FROM asset_brands WHERE id = ?", [input.brandId]);
        const [category] = await conn.query<Row[]>("SELECT id, active, spec_fields_json FROM asset_categories WHERE id = ?", [input.categoryId]);
        if (!brand[0] || (!brand[0].active && id === null)) throw new AssetError("INVALID", "Check the highlighted fields.", { brandId: "Choose an active brand." });
        if (!category[0] || (!category[0].active && id === null)) throw new AssetError("INVALID", "Check the highlighted fields.", { categoryId: "Choose an active category." });
        const rawFields = category[0].spec_fields_json;
        const fields = (typeof rawFields === "string" ? JSON.parse(rawFields) : rawFields ?? []) as SpecFieldDef[];
        const defaults = checkSpecDefaults(input.specDefaults, fields);
        if (!defaults.ok) throw new AssetError("INVALID", "Check the highlighted fields.", { specDefaults: defaults.message });
        if ((await count(conn, "SELECT COUNT(*) AS n FROM asset_models WHERE brand_id = ? AND name = ? AND id <> ?", [input.brandId, name, id ?? 0])) > 0) throw new AssetError("INVALID", "Check the highlighted fields.", { name: "This brand already has a model with this name." });
        const after = { brand_id: input.brandId, category_id: input.categoryId, name, spec_defaults_json: defaults.value };
        if (id === null) {
          const [result] = await conn.query<ResultSetHeader>("INSERT INTO asset_models (brand_id, category_id, name, spec_defaults_json, created_by) VALUES (?, ?, ?, ?, ?)", [input.brandId, input.categoryId, name, JSON.stringify(defaults.value), actor.id]);
          await audit(actor, "ASSET_MASTER_MODEL_CREATED", "ASSET_MODEL", result.insertId, { after }, conn);
          return { id: result.insertId };
        }
        const [rows] = await conn.query<Row[]>("SELECT * FROM asset_models WHERE id = ? FOR UPDATE", [id]);
        const before = rows[0];
        if (!before) throw new AssetError("NOT_FOUND", "Not found.");
        // Assets already registered under the model keep their brand/category: those links can't move under them.
        const used = await count(conn, "SELECT COUNT(*) AS n FROM assets WHERE model_id = ?", [id]);
        if (used > 0 && (Number(before.brand_id) !== input.brandId || Number(before.category_id) !== input.categoryId)) {
          throw new AssetError("INVALID", "Check the highlighted fields.", { brandId: "Assets use this model, so its brand and category can't change. Add a new model instead." });
        }
        await conn.query("UPDATE asset_models SET brand_id = ?, category_id = ?, name = ?, spec_defaults_json = ? WHERE id = ?", [input.brandId, input.categoryId, name, JSON.stringify(defaults.value), id]);
        await audit(actor, "ASSET_MASTER_MODEL_UPDATED", "ASSET_MODEL", id, { before: plain(before), after }, conn);
        return { id };
      }),
    id === null ? "Model added." : "Model saved.",
  );
}

// ---------------------------------------------------------------- locations
export interface LocationAdmin {
  id: number;
  code: string;
  name: string;
  kind: string;
  parentId: number | null;
  parentName: string | null;
  address: string | null;
  active: boolean;
  assetCount: number;
  childCount: number;
}

export async function listLocationsAdmin(db: Queryable = getDbPool()): Promise<LocationAdmin[]> {
  const [rows] = await db.query<Row[]>(
    `SELECT l.id, l.code, l.name, l.kind, l.parent_id, p.name AS parent_name, l.address, l.active,
            (SELECT COUNT(*) FROM assets a WHERE a.location_id = l.id) AS asset_count,
            (SELECT COUNT(*) FROM asset_locations c WHERE c.parent_id = l.id) AS child_count
       FROM asset_locations l LEFT JOIN asset_locations p ON p.id = l.parent_id
      ORDER BY l.active DESC, l.name`,
  );
  return rows.map((row) => ({
    id: Number(row.id),
    code: String(row.code),
    name: String(row.name),
    kind: String(row.kind),
    parentId: row.parent_id === null ? null : Number(row.parent_id),
    parentName: (row.parent_name as string | null) ?? null,
    address: (row.address as string | null) ?? null,
    active: Boolean(row.active),
    assetCount: Number(row.asset_count),
    childCount: Number(row.child_count),
  }));
}

export async function saveLocation(id: number | null, input: { code: string; name: string; kind: string; parentId: number | null; address: string }, actor: AssetActor): Promise<AssetResult<{ id: number }>> {
  if (!can(actor, "manage_masters")) return FORBIDDEN;
  const code = input.code.trim().toUpperCase();
  const name = input.name.trim();
  const kind = input.kind.trim().toUpperCase();
  const address = input.address.trim().slice(0, 300) || null;
  const errors: Record<string, string> = {};
  if (!CODE_RE.test(code)) errors.code = "Use 1 to 40 capital letters, digits, - or _.";
  if (name.length < 2 || name.length > 150) errors.name = "Use 2 to 150 characters.";
  if (!(LOCATION_KINDS as readonly string[]).includes(kind)) errors.kind = "Choose a kind.";
  if (Object.keys(errors).length) return { ok: false, code: "INVALID", message: "Check the highlighted fields.", fieldErrors: errors };
  return asResult(
    () =>
      withTransaction(async (conn) => {
        // The whole tree is locked while a parent changes, so two edits can't make a loop between them.
        const [all] = await conn.query<Row[]>("SELECT id, parent_id, code, active FROM asset_locations ORDER BY id FOR UPDATE");
        const parents = new Map(all.map((row) => [Number(row.id), row.parent_id === null ? null : Number(row.parent_id)]));
        if (id !== null && !parents.has(id)) throw new AssetError("NOT_FOUND", "Not found.");
        if (all.some((row) => String(row.code) === code && Number(row.id) !== id)) throw new AssetError("INVALID", "Check the highlighted fields.", { code: "Another location already uses this code." });
        if (input.parentId !== null) {
          const parent = all.find((row) => Number(row.id) === input.parentId);
          if (!parent) throw new AssetError("INVALID", "Check the highlighted fields.", { parentId: "Choose an existing location." });
          if (makesCycle(id, input.parentId, parents)) throw new AssetError("INVALID", "Check the highlighted fields.", { parentId: "A location can't sit inside itself or one of its own sub-locations." });
        }
        const after = { code, name, kind, parent_id: input.parentId, address };
        if (id === null) {
          const [result] = await conn.query<ResultSetHeader>("INSERT INTO asset_locations (code, name, kind, parent_id, address, created_by) VALUES (?, ?, ?, ?, ?, ?)", [code, name, kind, input.parentId, address, actor.id]);
          await audit(actor, "ASSET_MASTER_LOCATION_CREATED", "ASSET_LOCATION", result.insertId, { after }, conn);
          return { id: result.insertId };
        }
        const [rows] = await conn.query<Row[]>("SELECT * FROM asset_locations WHERE id = ?", [id]);
        await conn.query("UPDATE asset_locations SET code = ?, name = ?, kind = ?, parent_id = ?, address = ?, updated_by = ? WHERE id = ?", [code, name, kind, input.parentId, address, actor.id, id]);
        await audit(actor, "ASSET_MASTER_LOCATION_UPDATED", "ASSET_LOCATION", id, { before: rows[0] ? plain(rows[0]) : null, after }, conn);
        return { id };
      }),
    id === null ? "Location added." : "Location saved.",
  );
}

// ---------------------------------------------------------------- activate / remove
export type MasterKind = "category" | "brand" | "model" | "location";
const TABLE: Record<MasterKind, { table: string; entity: string; usage: string }> = {
  category: { table: "asset_categories", entity: "ASSET_CATEGORY", usage: "(SELECT COUNT(*) FROM assets WHERE category_id = ?) + (SELECT COUNT(*) FROM asset_models WHERE category_id = ?)" },
  brand: { table: "asset_brands", entity: "ASSET_BRAND", usage: "(SELECT COUNT(*) FROM assets WHERE brand_id = ?) + (SELECT COUNT(*) FROM asset_models WHERE brand_id = ?)" },
  model: { table: "asset_models", entity: "ASSET_MODEL", usage: "(SELECT COUNT(*) FROM assets WHERE model_id = ?)" },
  location: {
    table: "asset_locations",
    entity: "ASSET_LOCATION",
    usage: "(SELECT COUNT(*) FROM assets WHERE location_id = ?) + (SELECT COUNT(*) FROM asset_locations WHERE parent_id = ?) + (SELECT COUNT(*) FROM asset_allocations WHERE location_id = ?) + (SELECT COUNT(*) FROM asset_audits WHERE location_id = ?)",
  },
};

export async function masterUsage(kind: MasterKind, id: number, db: Queryable): Promise<number> {
  const sql = TABLE[kind].usage;
  return count(db, `SELECT ${sql} AS n`, Array.from({ length: (sql.match(/\?/g) ?? []).length }, () => id));
}

export async function setMasterActive(kind: MasterKind, id: number, active: boolean, actor: AssetActor): Promise<AssetResult> {
  if (!can(actor, "manage_masters")) return FORBIDDEN;
  const spec = TABLE[kind];
  return asResult(
    () =>
      withTransaction(async (conn) => {
        const [result] = await conn.query<ResultSetHeader>(`UPDATE ${spec.table} SET active = ? WHERE id = ?`, [active, id]);
        if (result.affectedRows !== 1) throw new AssetError("NOT_FOUND", "Not found.");
        await audit(actor, `ASSET_MASTER_${kind.toUpperCase()}_${active ? "ACTIVATED" : "DEACTIVATED"}`, spec.entity, id, { active }, conn);
        return undefined;
      }),
    active ? "Made active again." : "Deactivated: it stays on existing records but can't be chosen for new ones.",
  );
}

// Delete an unused master; one that is in use is refused (deactivate it instead).
export async function deleteMaster(kind: MasterKind, id: number, actor: AssetActor): Promise<AssetResult> {
  if (!can(actor, "manage_masters")) return FORBIDDEN;
  const spec = TABLE[kind];
  return asResult(
    () =>
      withTransaction(async (conn: PoolConnection) => {
        const [rows] = await conn.query<Row[]>(`SELECT * FROM ${spec.table} WHERE id = ? FOR UPDATE`, [id]);
        if (!rows[0]) throw new AssetError("NOT_FOUND", "Not found.");
        if ((await masterUsage(kind, id, conn)) > 0) throw new AssetError("STATE", "This is in use, so it can't be deleted. Deactivate it instead (existing records keep it).");
        await conn.query(`DELETE FROM ${spec.table} WHERE id = ?`, [id]);
        await audit(actor, `ASSET_MASTER_${kind.toUpperCase()}_DELETED`, spec.entity, id, { before: plain(rows[0]) }, conn);
        return undefined;
      }),
    "Deleted.",
  );
}
