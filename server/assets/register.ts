import "server-only";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { getAsset, type SpecField } from "@/lib/db/repositories/assets.repository";
import { AssetError, appendEvent, asResult, getAssetSettings, label, lockAsset, newQrToken, nextAssetTag, type AssetResult } from "@/server/assets/core";
import { can } from "@/server/assets/permissions";
import { divRound, parseMoney, parseRate, toDecimal } from "@/server/assets/money";
import { validateParams } from "@/server/assets/depreciation";
import type { AssetActor } from "@/server/assets/context";

// v1.128.0 (spec §6): asset registration. A draft needs only a category and
// a name; submitting checks everything, gives the permanent Asset ID and the
// QR token (made at creation, never changed) and records REGISTERED.
// Financial fields are written only by people who may see them (D-776):
// anyone else's form can't change them, whatever it sends.

export interface AssetInput {
  categoryId: string;
  name: string;
  description?: string;
  brandId?: string;
  modelId?: string;
  serialNo?: string;
  partNo?: string;
  parentAssetId?: string;
  condition?: string;
  specs?: Record<string, string>;
  hostname?: string;
  macAddress?: string;
  ipAddress?: string;
  operatingSystem?: string;
  vendorId?: string;
  poNumber?: string;
  invoiceNo?: string;
  invoiceDate?: string;
  purchaseDate?: string;
  purchaseCost?: string;
  capitalizedCost?: string;
  warrantyStart?: string;
  warrantyEnd?: string;
  warrantyTerms?: string;
  locationId?: string;
  departmentId?: string;
  initialStatus?: string; // RECEIVED (default) or AVAILABLE (inspected on arrival), or REQUESTED / ORDERED for the purchase pipeline
  depMethod?: string;
  usefulLifeMonths?: string;
  wdvRatePercent?: string;
  residualValue?: string;
  proRata?: string;
  depStartDate?: string;
  openingAccumulatedDep?: string;
  openingAsOf?: string;
  notes?: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CONDITIONS = ["NEW", "GOOD", "FAIR", "POOR", "DAMAGED"] as const;
const INITIAL = ["RECEIVED", "AVAILABLE", "REQUESTED", "ORDERED"] as const;

const clean = (value: string | undefined, max: number): string | null => {
  const text = (value ?? "").trim();
  return text ? text.slice(0, max) : null;
};
const idOf = (value: string | undefined): number | null => (value && /^\d{1,10}$/.test(value.trim()) ? Number(value.trim()) : null);
const validDate = (value: string | null) => value === null || (DATE_RE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value));

interface Normalised {
  columns: Record<string, unknown>;
  errors: Record<string, string>;
  specs: Record<string, string>;
}

interface CategoryRow {
  id: number;
  idPrefix: string;
  specFields: SpecField[];
  depMethod: "SLM" | "WDV" | "NONE";
  usefulLifeMonths: number;
  wdvRatePercent: string | null;
  residualPercent: string;
  proRata: "DAY" | "MONTH";
  capitaliseMin: string;
  active: boolean;
}

async function categoryOf(id: number, db: PoolConnection): Promise<CategoryRow | null> {
  const [rows] = await db.query<(RowDataPacket & Record<string, unknown>)[]>("SELECT * FROM asset_categories WHERE id = ?", [id]);
  const row = rows[0];
  if (!row) return null;
  const raw = row.spec_fields_json;
  const specFields = (typeof raw === "string" ? JSON.parse(raw) : raw ?? []) as SpecField[];
  return {
    id: Number(row.id),
    idPrefix: String(row.id_prefix),
    specFields,
    depMethod: row.dep_method as CategoryRow["depMethod"],
    usefulLifeMonths: Number(row.useful_life_months),
    wdvRatePercent: row.wdv_rate_percent === null ? null : String(row.wdv_rate_percent),
    residualPercent: String(row.residual_percent),
    proRata: row.pro_rata as CategoryRow["proRata"],
    capitaliseMin: String(row.capitalise_min),
    active: Boolean(row.active),
  };
}

// Field checks shared by drafts and submissions (drafts allow blanks).
function normalise(input: AssetInput, mayFinance: boolean, category: CategoryRow | null, full: boolean): Normalised {
  const errors: Record<string, string> = {};
  const columns: Record<string, unknown> = {};
  const name = clean(input.name, 200);
  if (!name || name.length < 2) errors.name = "Give the asset a name (2 to 200 characters).";
  columns.name = name ?? "";
  columns.description = clean(input.description, 1000);
  columns.brand_id = idOf(input.brandId);
  columns.model_id = idOf(input.modelId);
  columns.serial_no = clean(input.serialNo, 100);
  columns.part_no = clean(input.partNo, 100);
  columns.parent_asset_id = idOf(input.parentAssetId);
  const condition = (input.condition ?? "NEW").trim().toUpperCase();
  if (!(CONDITIONS as readonly string[]).includes(condition)) errors.condition = "Choose a condition.";
  columns.asset_condition = condition;
  columns.hostname = clean(input.hostname, 100);
  const mac = clean(input.macAddress, 40);
  if (mac && !/^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/.test(mac)) errors.macAddress = "Use a MAC address like 00:1A:2B:3C:4D:5E.";
  columns.mac_address = mac ? mac.toUpperCase().replace(/-/g, ":") : null;
  const ip = clean(input.ipAddress, 45);
  if (ip && !/^(\d{1,3}\.){3}\d{1,3}$/.test(ip) && !/^[0-9a-fA-F:]{2,45}$/.test(ip)) errors.ipAddress = "Use an IPv4 or IPv6 address.";
  columns.ip_address = ip;
  columns.operating_system = clean(input.operatingSystem, 100);
  columns.vendor_id = idOf(input.vendorId);
  columns.po_number = clean(input.poNumber, 60);
  columns.invoice_no = clean(input.invoiceNo, 60);
  for (const [field, column] of [
    ["invoiceDate", "invoice_date"],
    ["purchaseDate", "purchase_date"],
    ["warrantyStart", "warranty_start"],
    ["warrantyEnd", "warranty_end"],
  ] as const) {
    const value = clean(input[field], 10);
    if (!validDate(value)) errors[field] = "Use a real date.";
    columns[column] = value;
  }
  if (columns.warranty_start && columns.warranty_end && String(columns.warranty_end) < String(columns.warranty_start)) errors.warrantyEnd = "The warranty can't end before it starts.";
  columns.warranty_terms = clean(input.warrantyTerms, 500);
  columns.location_id = idOf(input.locationId);
  columns.department_id = idOf(input.departmentId);
  columns.notes = clean(input.notes, 2000);

  // Specifications: the category's fields only; required ones on submit.
  const specs: Record<string, string> = {};
  for (const field of category?.specFields ?? []) {
    const value = clean(input.specs?.[field.key], 200);
    if (!value) {
      if (full && field.required) errors[`spec_${field.key}`] = `${field.label} is required for this category.`;
      continue;
    }
    if (field.type === "NUMBER" && !/^\d{1,9}(\.\d{1,3})?$/.test(value)) errors[`spec_${field.key}`] = `${field.label} must be a number.`;
    if (field.type === "CHOICE" && field.choices && !field.choices.includes(value)) errors[`spec_${field.key}`] = `Choose one of the ${field.label} options.`;
    specs[field.key] = value;
  }

  if (mayFinance) {
    const purchase = clean(input.purchaseCost, 20);
    const purchaseValue = purchase === null ? null : parseMoney(purchase);
    if (purchase !== null && (purchaseValue === null || purchaseValue < 0n)) errors.purchaseCost = "Use an amount like 85000 or 85000.50.";
    columns.purchase_cost = purchaseValue === null ? null : toDecimal(purchaseValue);
    const capital = clean(input.capitalizedCost, 20);
    const capitalValue = capital === null ? purchaseValue : parseMoney(capital);
    if (capital !== null && (capitalValue === null || capitalValue < 0n)) errors.capitalizedCost = "Use an amount like 85000 or 85000.50.";
    columns.capitalized_cost = capitalValue === null ? null : toDecimal(capitalValue);

    const method = (clean(input.depMethod, 4) ?? category?.depMethod ?? "SLM").toUpperCase();
    if (!["SLM", "WDV", "NONE"].includes(method)) errors.depMethod = "Choose SLM, WDV or None.";
    const belowMin = capitalValue !== null && category && capitalValue < (parseMoney(category.capitaliseMin) ?? 0n);
    columns.dep_method = belowMin ? "NONE" : method;
    const life = clean(input.usefulLifeMonths, 4) ?? (category ? String(category.usefulLifeMonths) : null);
    if (life !== null && !/^\d{1,3}$/.test(life)) errors.usefulLifeMonths = "Use whole months (1 to 600).";
    columns.useful_life_months = life === null ? null : Number(life);
    const rate = clean(input.wdvRatePercent, 10) ?? category?.wdvRatePercent ?? null;
    const rateValue = rate === null ? null : parseRate(rate);
    if (rate !== null && rateValue === null) errors.wdvRatePercent = "Use a rate from 0 to 100 with up to 4 decimals.";
    columns.wdv_rate_percent = rate === null ? null : rate;
    const residualText = clean(input.residualValue, 20);
    let residual = residualText === null ? null : parseMoney(residualText);
    if (residualText !== null && (residual === null || residual < 0n)) errors.residualValue = "Use an amount.";
    if (residual === null && capitalValue !== null && category) residual = divRound(capitalValue * (parseRate(category.residualPercent) ?? 0n), 1_000_000n);
    columns.residual_value = residual === null ? null : toDecimal(residual);
    const proRata = (clean(input.proRata, 5) ?? category?.proRata ?? "MONTH").toUpperCase();
    if (!["DAY", "MONTH"].includes(proRata)) errors.proRata = "Choose Day or Month.";
    columns.pro_rata = proRata;
    const depStart = clean(input.depStartDate, 10) ?? (columns.purchase_date as string | null);
    if (!validDate(depStart)) errors.depStartDate = "Use a real date.";
    columns.dep_start_date = depStart;
    const openingText = clean(input.openingAccumulatedDep, 20);
    const opening = openingText === null ? 0n : parseMoney(openingText);
    if (opening === null || opening < 0n) errors.openingAccumulatedDep = "Use an amount.";
    columns.opening_accumulated_dep = toDecimal(opening ?? 0n);
    const openingAsOf = clean(input.openingAsOf, 10);
    if (!validDate(openingAsOf)) errors.openingAsOf = "Use a real date.";
    if ((opening ?? 0n) > 0n && !openingAsOf) errors.openingAsOf = "Give the date the opening accumulated depreciation is as of.";
    columns.opening_as_of = openingAsOf;
    if (full && columns.dep_method !== "NONE" && !Object.keys(errors).some((key) => ["purchaseCost", "capitalizedCost", "usefulLifeMonths", "wdvRatePercent", "residualValue", "depStartDate", "openingAccumulatedDep", "openingAsOf"].includes(key))) {
      if (capitalValue === null) errors.capitalizedCost = "Give the purchase or capitalised cost (or choose no depreciation).";
      else if (!depStart) errors.depStartDate = "Give the depreciation start date (or the purchase date).";
      else {
        const problem = validateParams({
          method: columns.dep_method as "SLM" | "WDV",
          cost: capitalValue,
          residual: residual ?? 0n,
          lifeMonths: Number(columns.useful_life_months ?? 0),
          wdvRate: rateValue,
          proRata: proRata as "DAY" | "MONTH",
          depStart,
          openingAccum: opening ?? 0n,
          openingAsOf,
          disposedOn: null,
          fyStartMonth: 4,
        });
        if (problem) errors.depMethod = problem;
      }
    }
  }
  return { columns, errors, specs };
}

async function checkReferences(columns: Record<string, unknown>, conn: PoolConnection, selfId: number | null, categoryId: number): Promise<Record<string, string>> {
  const errors: Record<string, string> = {};
  const exists = async (table: string, id: unknown, activeOnly = true) => {
    if (id === null || id === undefined) return true;
    const [rows] = await conn.query<RowDataPacket[]>(`SELECT 1 FROM ${table} WHERE id = ?${activeOnly ? " AND active = TRUE" : ""}`, [id]);
    return rows.length > 0;
  };
  if (!(await exists("asset_brands", columns.brand_id))) errors.brandId = "Choose an active brand.";
  if (columns.model_id) {
    const [rows] = await conn.query<(RowDataPacket & { brand_id: number })[]>("SELECT brand_id FROM asset_models WHERE id = ? AND active = TRUE", [columns.model_id]);
    if (!rows[0]) errors.modelId = "Choose an active model.";
    else if (columns.brand_id && rows[0].brand_id !== columns.brand_id) errors.modelId = "This model belongs to another brand.";
    else columns.brand_id = rows[0].brand_id;
  }
  if (!(await exists("asset_vendors", columns.vendor_id))) errors.vendorId = "Choose an active vendor.";
  if (!(await exists("asset_locations", columns.location_id))) errors.locationId = "Choose an active location.";
  if (!(await exists("departments", columns.department_id))) errors.departmentId = "Choose an active department.";
  if (columns.parent_asset_id) {
    if (columns.parent_asset_id === selfId) errors.parentAssetId = "An asset can't be its own parent.";
    else if (!(await exists("assets", columns.parent_asset_id, false))) errors.parentAssetId = "Choose an existing asset.";
  }
  // Serial numbers never repeat within a category (the unique index decides a race).
  if (columns.serial_no) {
    const key = String(columns.serial_no).replace(/[\s-]/g, "").toUpperCase();
    const [rows] = await conn.query<(RowDataPacket & { asset_tag: string | null; name: string })[]>(
      "SELECT asset_tag, name FROM assets WHERE category_id = ? AND serial_key = ? AND id <> ? AND deleted_at IS NULL LIMIT 1",
      [categoryId, key, selfId ?? 0],
    );
    if (rows[0]) errors.serialNo = `This serial number is already registered (${rows[0].asset_tag ?? `draft "${rows[0].name}"`}).`;
  }
  return errors;
}

// Create a draft, or create and submit in one go.
export async function createAsset(input: AssetInput, actor: AssetActor, options: { submit: boolean; importBatchId?: number; locationVerified?: boolean } = { submit: false }): Promise<AssetResult<{ id: number; assetTag: string | null }>> {
  if (!can(actor, "register")) return { ok: false, code: "FORBIDDEN", message: "You can't register assets." };
  return asResult(() =>
    withTransaction(async (conn) => {
      const categoryId = idOf(input.categoryId);
      const category = categoryId ? await categoryOf(categoryId, conn) : null;
      if (!category || !category.active) throw new AssetError("INVALID", "Choose an active category.", { categoryId: "Choose an active category." });
      const mayFinance = can(actor, "view_financial");
      const { columns, errors, specs } = normalise(input, mayFinance, category, options.submit);
      Object.assign(errors, await checkReferences(columns, conn, null, category.id));
      const initial = (input.initialStatus ?? "RECEIVED").toUpperCase();
      if (!(INITIAL as readonly string[]).includes(initial)) errors.initialStatus = "Choose Received, Available, Requested or Ordered.";
      if (Object.keys(errors).length) throw new AssetError("INVALID", "Check the highlighted fields.", errors);
      if (!mayFinance) {
        columns.dep_method = category.depMethod;
        columns.useful_life_months = category.usefulLifeMonths;
        columns.wdv_rate_percent = category.wdvRatePercent;
        columns.pro_rata = category.proRata;
      }
      columns.category_id = category.id;
      columns.specs_json = JSON.stringify(specs);
      columns.qr_token = newQrToken();
      columns.is_draft = !options.submit;
      columns.status = options.submit ? initial : "RECEIVED";
      columns.created_by = actor.id;
      columns.import_batch_id = options.importBatchId ?? null;
      columns.location_verified = options.locationVerified ?? true;
      if (options.submit) columns.asset_tag = await nextAssetTag(category.idPrefix, conn);
      const keys = Object.keys(columns);
      const [result] = await conn.query<ResultSetHeader>(`INSERT INTO assets (${keys.map((k) => `\`${k}\``).join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`, keys.map((k) => columns[k]));
      const id = result.insertId;
      const tag = (columns.asset_tag as string | undefined) ?? null;
      await appendEvent(id, options.submit ? { type: "REGISTERED", summary: `Registered as ${tag}${options.importBatchId ? " (Excel import)" : ""}`, actorId: actor.id, toStatus: initial, payload: { assetTag: tag, importBatchId: options.importBatchId ?? null } } : { type: "DRAFT_SAVED", summary: "Draft saved", actorId: actor.id }, conn);
      await recordAudit({ actorUserId: actor.id, action: options.submit ? "ASSET_REGISTERED" : "ASSET_DRAFT_SAVED", entityType: "ASSET", entityId: id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { assetTag: tag, categoryId: category.id } }, conn);
      return { id, assetTag: tag };
    }),
  );
}

const TRACKED_LABELS: Record<string, string> = {
  name: "Name",
  description: "Description",
  brand_id: "Brand",
  model_id: "Model",
  serial_no: "Serial number",
  part_no: "Part number",
  parent_asset_id: "Fitted to",
  asset_condition: "Condition",
  specs_json: "Specifications",
  hostname: "Hostname",
  mac_address: "MAC address",
  ip_address: "IP address",
  operating_system: "Operating system",
  vendor_id: "Vendor",
  po_number: "PO number",
  invoice_no: "Invoice number",
  invoice_date: "Invoice date",
  purchase_date: "Purchase date",
  purchase_cost: "Purchase cost",
  capitalized_cost: "Capitalised cost",
  warranty_start: "Warranty start",
  warranty_end: "Warranty end",
  warranty_terms: "Warranty terms",
  location_id: "Location",
  department_id: "Department",
  dep_method: "Depreciation method",
  useful_life_months: "Useful life",
  wdv_rate_percent: "WDV rate",
  residual_value: "Residual value",
  pro_rata: "Pro-rata",
  dep_start_date: "Depreciation start",
  opening_accumulated_dep: "Opening accumulated depreciation",
  opening_as_of: "Opening as of",
  notes: "Notes",
};
const FINANCE_COLUMNS = new Set(["purchase_cost", "capitalized_cost", "dep_method", "useful_life_months", "wdv_rate_percent", "residual_value", "pro_rata", "dep_start_date", "opening_accumulated_dep", "opening_as_of"]);

// Edit details (never the status, the Asset ID, the holder or the QR token).
// rowVersion protects against two people saving over each other. submit=true
// turns a draft into a registered asset.
export async function updateAsset(id: number, input: AssetInput, rowVersion: number, actor: AssetActor, options: { submit?: boolean } = {}): Promise<AssetResult<{ id: number; assetTag: string | null }>> {
  if (!can(actor, "register") && !can(actor, "depreciation")) return { ok: false, code: "FORBIDDEN", message: "You can't edit assets." };
  return asResult(() =>
    withTransaction(async (conn) => {
      const locked = await lockAsset(id, conn);
      if (locked.rowVersion !== rowVersion) throw new AssetError("CONFLICT", "Someone else changed this asset after you opened it. Reload and try again.");
      if (locked.status === "DISPOSED") throw new AssetError("STATE", "A disposed asset can't be changed.");
      const before = await getAsset(id, conn);
      if (!before) throw new AssetError("NOT_FOUND", "Asset not found.");
      const category = await categoryOf(locked.categoryId, conn);
      const mayFinance = can(actor, "view_financial");
      const registerer = can(actor, "register");
      const submitting = Boolean(options.submit) && locked.isDraft;
      const { columns, errors, specs } = normalise(input, mayFinance, category, submitting || !locked.isDraft);
      Object.assign(errors, await checkReferences(columns, conn, id, locked.categoryId));
      if (Object.keys(errors).length) throw new AssetError("INVALID", "Check the highlighted fields.", errors);
      columns.specs_json = JSON.stringify(specs);
      // Finance (without the register right) changes only the financial fields.
      for (const key of Object.keys(columns)) {
        if (!registerer && !FINANCE_COLUMNS.has(key)) delete columns[key];
        if (!mayFinance && FINANCE_COLUMNS.has(key)) delete columns[key];
      }
      // What changed (for history); financial values are not copied into the history text.
      const previous: Record<string, unknown> = {
        name: before.name, description: before.description, brand_id: before.brandId, model_id: before.modelId, serial_no: before.serialNo, part_no: before.partNo,
        parent_asset_id: before.parentAssetId, asset_condition: before.condition, specs_json: JSON.stringify(before.specs), hostname: before.hostname, mac_address: before.macAddress,
        ip_address: before.ipAddress, operating_system: before.operatingSystem, vendor_id: before.vendorId, po_number: before.poNumber, invoice_no: before.invoiceNo,
        invoice_date: before.invoiceDate, purchase_date: before.purchaseDate, purchase_cost: before.purchaseCost, capitalized_cost: before.capitalizedCost,
        warranty_start: before.warrantyStart, warranty_end: before.warrantyEnd, warranty_terms: before.warrantyTerms, location_id: before.locationId,
        department_id: before.departmentId, dep_method: before.depMethod, useful_life_months: before.usefulLifeMonths, wdv_rate_percent: before.wdvRatePercent,
        residual_value: before.residualValue, pro_rata: before.proRata, dep_start_date: before.depStartDate, opening_accumulated_dep: before.openingAccumulatedDep,
        opening_as_of: before.openingAsOf, notes: before.notes,
      };
      // Compare like with like: JSON with sorted keys (MySQL re-orders them) and decimals without trailing zeros ("40.0000" = "40").
      const norm = (value: unknown, key?: string): string => {
        if (value === null || value === undefined) return "";
        const text = String(value);
        if (key === "specs_json") {
          try {
            const parsed = JSON.parse(text) as Record<string, unknown>;
            return JSON.stringify(Object.keys(parsed).sort().map((k) => [k, parsed[k]]));
          } catch {
            return text;
          }
        }
        return /^-?\d+\.\d+$/.test(text) ? text.replace(/\.?0+$/, "") : text;
      };
      const changed = Object.keys(columns).filter((key) => key in previous && norm(previous[key], key) !== norm(columns[key], key));
      const set: Record<string, unknown> = Object.fromEntries(changed.map((key) => [key, columns[key]]));
      let tag = locked.assetTag;
      if (submitting) {
        if (!category) throw new AssetError("INVALID", "The category no longer exists.");
        const initial = (input.initialStatus ?? "RECEIVED").toUpperCase();
        if (!(INITIAL as readonly string[]).includes(initial)) throw new AssetError("INVALID", "Choose the starting status.", { initialStatus: "Choose Received, Available, Requested or Ordered." });
        tag = await nextAssetTag(category.idPrefix, conn);
        Object.assign(set, { asset_tag: tag, is_draft: false, status: initial });
      }
      if (!Object.keys(set).length) return { id, assetTag: tag };
      const keys = Object.keys(set);
      await conn.query(`UPDATE assets SET ${keys.map((k) => `\`${k}\` = ?`).join(", ")}, row_version = row_version + 1, updated_by = ? WHERE id = ?`, [...keys.map((k) => set[k]), actor.id, id]);
      const fieldLabels = changed.map((key) => TRACKED_LABELS[key] ?? key);
      if (submitting) await appendEvent(id, { type: "REGISTERED", summary: `Registered as ${tag}`, actorId: actor.id, toStatus: String(set.status), payload: { assetTag: tag } }, conn);
      if (changed.length) {
        const financeChanged = changed.some((key) => FINANCE_COLUMNS.has(key));
        await appendEvent(id, { type: financeChanged ? "DETAILS_AND_FINANCE_EDITED" : "DETAILS_EDITED", summary: `Changed: ${fieldLabels.join(", ")}`.slice(0, 500), actorId: actor.id, payload: { fields: changed } }, conn);
      }
      await recordAudit({ actorUserId: actor.id, action: submitting ? "ASSET_REGISTERED" : "ASSET_EDITED", entityType: "ASSET", entityId: id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { fields: changed, assetTag: tag } }, conn);
      return { id, assetTag: tag };
    }),
  );
}

// A draft can be thrown away (soft delete); a registered asset never is.
export async function discardDraft(id: number, actor: AssetActor): Promise<AssetResult> {
  if (!can(actor, "register")) return { ok: false, code: "FORBIDDEN", message: "You can't do this." };
  return asResult(() =>
    withTransaction(async (conn) => {
      const asset = await lockAsset(id, conn);
      if (!asset.isDraft) throw new AssetError("STATE", `${label(asset)} is registered: it can't be deleted (retire and dispose of it instead).`);
      // The serial is freed for re-registration (it stays in the DRAFT_DISCARDED history).
      const [serials] = await conn.query<(RowDataPacket & { serial_no: string | null })[]>("SELECT serial_no FROM assets WHERE id = ?", [id]);
      await conn.query("UPDATE assets SET deleted_at = UTC_TIMESTAMP(), deleted_by = ?, serial_no = NULL WHERE id = ?", [actor.id, id]);
      await appendEvent(id, { type: "DRAFT_DISCARDED", summary: "Draft discarded", actorId: actor.id, payload: { serialNo: serials[0]?.serial_no ?? null } }, conn);
      await recordAudit({ actorUserId: actor.id, action: "ASSET_DRAFT_DISCARDED", entityType: "ASSET", entityId: id, sessionId: actor.sessionId, ipAddress: actor.ipAddress }, conn);
      return undefined;
    }),
  );
}

export { getAssetSettings };
