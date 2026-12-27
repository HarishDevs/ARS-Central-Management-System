import { divRound, parseMoney, parseRate, toDecimal } from "@/server/assets/money";
import { validateParams } from "@/server/assets/depreciation";
import { unguardCell } from "@/server/import/csv";

// v1.128.0 (spec §13): the Excel import centre's pure rules: the columns it
// understands, matching a sheet's headers to them, and checking every row
// against a snapshot of the masters and the register. Nothing is written
// here; server/assets/import.ts loads the snapshot and imports the valid rows
// in one transaction. Browser-safe (the mapping screen auto-matches with the
// same rules). Unit-tested in tests/assets/import-rules.test.ts.

export interface ImportTarget {
  key: string;
  label: string;
  aliases: string[];
  required?: boolean;
  financial?: boolean;
  infra?: boolean;
  hint?: string;
}

export const IMPORT_TARGETS: readonly ImportTarget[] = [
  { key: "assetTag", label: "Asset ID", aliases: ["asset id", "asset tag", "tag", "asset no", "asset number", "asset code"], hint: "An existing Asset ID updates that asset; a new one is kept only if it matches the Asset ID format." },
  { key: "category", label: "Category", aliases: ["category", "asset category", "category code", "type", "asset type"], required: true, hint: "Category code or name." },
  { key: "name", label: "Asset name", aliases: ["name", "asset name", "description name", "item", "item name"], required: true },
  { key: "brand", label: "Brand", aliases: ["brand", "make", "manufacturer"] },
  { key: "model", label: "Model", aliases: ["model", "model name", "model no"] },
  { key: "serialNo", label: "Serial number", aliases: ["serial", "serial no", "serial number", "s/n", "sn"] },
  { key: "partNo", label: "Part number", aliases: ["part no", "part number", "product number"] },
  { key: "description", label: "Description", aliases: ["description", "details"] },
  { key: "condition", label: "Condition", aliases: ["condition", "asset condition"], hint: "New, Good, Fair, Poor or Damaged." },
  { key: "status", label: "Starting status", aliases: ["status", "starting status"], hint: "Available (default) or Received." },
  { key: "specs", label: "Specifications", aliases: ["specifications", "specs", "configuration"], hint: "key=value; key=value (e.g. cpu=i5; ram_gb=16)." },
  { key: "operatingSystem", label: "Operating system", aliases: ["os", "operating system"] },
  { key: "hostname", label: "Hostname", aliases: ["hostname", "host name", "computer name"], infra: true },
  { key: "macAddress", label: "MAC address", aliases: ["mac", "mac address"], infra: true },
  { key: "ipAddress", label: "IP address", aliases: ["ip", "ip address"], infra: true },
  { key: "vendor", label: "Vendor", aliases: ["vendor", "supplier", "vendor code"], hint: "Vendor code or name." },
  { key: "poNumber", label: "PO number", aliases: ["po", "po no", "po number", "purchase order"] },
  { key: "invoiceNo", label: "Invoice number", aliases: ["invoice", "invoice no", "invoice number", "bill no"] },
  { key: "invoiceDate", label: "Invoice date", aliases: ["invoice date", "bill date"] },
  { key: "purchaseDate", label: "Purchase date", aliases: ["purchase date", "date of purchase", "bought on"] },
  { key: "purchaseCost", label: "Purchase cost", aliases: ["purchase cost", "cost", "price", "amount"], financial: true },
  { key: "capitalizedCost", label: "Capitalised cost", aliases: ["capitalised cost", "capitalized cost", "capital cost"], financial: true },
  { key: "depStartDate", label: "Depreciation start", aliases: ["depreciation start", "dep start", "put to use"], financial: true },
  { key: "openingAccumulatedDep", label: "Opening accumulated depreciation", aliases: ["opening accumulated depreciation", "accumulated depreciation", "opening dep"], financial: true },
  { key: "openingAsOf", label: "Opening as of", aliases: ["opening as of", "as of", "as on"], financial: true },
  { key: "warrantyStart", label: "Warranty start", aliases: ["warranty start", "warranty from"] },
  { key: "warrantyEnd", label: "Warranty end", aliases: ["warranty end", "warranty to", "warranty expiry", "warranty till"] },
  { key: "warrantyTerms", label: "Warranty terms", aliases: ["warranty terms", "warranty"] },
  { key: "employee", label: "Employee (User ID or email)", aliases: ["employee", "user", "user id", "login id", "email", "holder", "custodian", "assigned to", "employee code"], hint: "Assigned only when the person (and the location, if given) is found; otherwise flagged for verification." },
  { key: "location", label: "Location code", aliases: ["location", "location code", "site", "plant"], hint: "Location code; an unknown one is flagged for verification." },
  { key: "notes", label: "Notes", aliases: ["notes", "remarks", "comments"] },
];

export type Mapping = Record<string, number | null>;

export const normaliseHeader = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[_\-./()*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// Each target gets the first unused column whose header equals its label or an alias.
export function autoMap(header: readonly string[], targets: readonly ImportTarget[] = IMPORT_TARGETS): Mapping {
  const normalised = header.map(normaliseHeader);
  const used = new Set<number>();
  const mapping: Mapping = {};
  for (const target of targets) {
    const names = [normaliseHeader(target.label), ...target.aliases.map(normaliseHeader)];
    let found: number | null = null;
    for (const name of names) {
      const index = normalised.findIndex((header, position) => header === name && !used.has(position));
      if (index >= 0) {
        found = index;
        break;
      }
    }
    if (found !== null) used.add(found);
    mapping[target.key] = found;
  }
  return mapping;
}

// A mapping from the browser: only known targets, column indexes inside the header, one column per target.
export function cleanMapping(raw: unknown, width: number, targets: readonly ImportTarget[] = IMPORT_TARGETS): Mapping {
  const given = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const mapping: Mapping = {};
  for (const target of targets) {
    const value = given[target.key];
    const index = typeof value === "number" ? value : typeof value === "string" && /^\d{1,4}$/.test(value) ? Number(value) : null;
    mapping[target.key] = index !== null && Number.isInteger(index) && index >= 0 && index < width ? index : null;
  }
  return mapping;
}

export interface SnapshotCategory {
  id: number;
  code: string;
  name: string;
  idPrefix: string;
  active: boolean;
  specFields: { key: string; label: string; type: string; required: boolean; choices?: string[] }[];
  depMethod: "SLM" | "WDV" | "NONE";
  usefulLifeMonths: number;
  wdvRatePercent: string | null;
  residualPercent: string;
  proRata: "DAY" | "MONTH";
  capitaliseMin: string;
}

export interface ImportSnapshot {
  categories: SnapshotCategory[];
  brands: { id: number; name: string; active: boolean }[];
  models: { id: number; name: string; brandId: number; active: boolean }[];
  vendors: { id: number; code: string; name: string; active: boolean }[];
  locations: { id: number; code: string; active: boolean }[];
  users: { id: number; loginId: string; email: string; name: string; active: boolean; departmentId: number | null }[];
  // Existing register: Asset ID -> asset, and serial keys per category.
  assets: { id: number; tag: string; categoryId: number; status: string; serialKey: string | null }[];
  idFormat: string;
  fyStartMonth: number;
  mayFinance: boolean;
  mayInfra: boolean;
}

export interface RowProblem {
  field: string;
  message: string;
}

export interface PlannedImportRow {
  line: number; // the row number the person sees in Excel (header = 1)
  action: "create" | "update" | "error";
  assetTag: string | null; // the Asset ID kept / to update (null: a new one is made)
  existingId: number | null;
  categoryId: number | null;
  problems: RowProblem[];
  flags: string[]; // imported, but flagged (e.g. location / employee to verify)
  values: Record<string, unknown>; // the assets columns to write
  provided: string[]; // columns whose cell was filled in (an update changes only these)
  assignTo: number | null; // allocate to this person after creating
  locationVerified: boolean;
  raw: string[];
}

export interface ImportPlanResult {
  rows: PlannedImportRow[];
  counts: { total: number; create: number; update: number; error: number; flagged: number };
}

const lower = (text: string) => text.trim().toLowerCase();

// YYYY-MM-DD, or the Indian DD-MM-YYYY / DD/MM/YYYY (the same rule as the
// admin importer's parseDate, kept here so the browser bundle stays small).
export function parseDate(raw: string): string | null {
  const value = raw.trim();
  let year: number, month: number, day: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  if (match) [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else {
    match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(value);
    if (!match) return null;
    [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  if (year < 1990 || year > 2100) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
const serialKeyOf = (serial: string): string | null => {
  const key = serial.replace(/[\s-]/g, "").toUpperCase();
  return key || null;
};

// The Asset ID format as a pattern for one category ({PREFIX} = its prefix).
export function tagPattern(format: string, prefix: string): RegExp {
  let pattern = "";
  for (const part of format.split(/(\{PREFIX\}|\{YYYY\}|\{SEQ\d?\})/)) {
    if (!part) continue;
    if (part === "{PREFIX}") pattern += prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    else if (part === "{YYYY}") pattern += "\\d{4}";
    else if (part.startsWith("{SEQ")) pattern += `\\d{${Number(part.slice(4, -1) || 5)},}`;
    else pattern += part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${pattern}$`);
}

export function parseSpecs(raw: string): Record<string, string> | null {
  const text = raw.trim();
  if (!text) return {};
  const specs: Record<string, string> = {};
  for (const piece of text.split(/[;\n]+/)) {
    if (!piece.trim()) continue;
    const at = piece.indexOf("=") >= 0 ? piece.indexOf("=") : piece.indexOf(":");
    if (at <= 0) return null;
    specs[piece.slice(0, at).trim().toLowerCase().replace(/\s+/g, "_")] = piece.slice(at + 1).trim();
  }
  return specs;
}

const CONDITIONS = ["NEW", "GOOD", "FAIR", "POOR", "DAMAGED"];
// Which assets columns each import column fills (for updates: only filled cells change anything).
const TARGET_COLUMNS: Record<string, string[]> = {
  name: ["name"], description: ["description"], brand: ["brand_id"], model: ["model_id", "brand_id"], serialNo: ["serial_no"], partNo: ["part_no"], condition: ["asset_condition"], specs: ["specs_json"],
  operatingSystem: ["operating_system"], hostname: ["hostname"], macAddress: ["mac_address"], ipAddress: ["ip_address"], vendor: ["vendor_id"], poNumber: ["po_number"], invoiceNo: ["invoice_no"],
  invoiceDate: ["invoice_date"], purchaseDate: ["purchase_date"], warrantyStart: ["warranty_start"], warrantyEnd: ["warranty_end"], warrantyTerms: ["warranty_terms"], notes: ["notes"],
  purchaseCost: ["purchase_cost"], capitalizedCost: ["capitalized_cost"], openingAccumulatedDep: ["opening_accumulated_dep"], openingAsOf: ["opening_as_of"], depStartDate: ["dep_start_date"],
};
const UPDATE_COLUMNS = ["name", "description", "brand_id", "model_id", "serial_no", "part_no", "asset_condition", "specs_json", "operating_system", "hostname", "mac_address", "ip_address", "vendor_id", "po_number", "invoice_no", "invoice_date", "purchase_date", "warranty_start", "warranty_end", "warranty_terms", "notes", "purchase_cost", "capitalized_cost", "opening_accumulated_dep", "opening_as_of", "dep_start_date"] as const;
export const IMPORT_UPDATE_COLUMNS: readonly string[] = UPDATE_COLUMNS;

export function planAssetImport(header: readonly string[], dataRows: readonly { line: number; cells: string[] }[], mapping: Mapping, snapshot: ImportSnapshot): ImportPlanResult {
  const targets = IMPORT_TARGETS.filter((target) => (!target.financial || snapshot.mayFinance) && (!target.infra || snapshot.mayInfra));
  const byTag = new Map(snapshot.assets.map((asset) => [asset.tag.toUpperCase(), asset]));
  const serialsInDb = new Map<string, string>();
  for (const asset of snapshot.assets) if (asset.serialKey) serialsInDb.set(`${asset.categoryId}:${asset.serialKey}`, asset.tag);
  const serialsInFile = new Map<string, number>();
  const tagsInFile = new Map<string, number>();
  const rows: PlannedImportRow[] = [];

  for (const { line, cells } of dataRows) {
    const problems: RowProblem[] = [];
    const flags: string[] = [];
    const cell = (key: string): string => {
      if (!targets.some((target) => target.key === key)) return "";
      const index = mapping[key];
      return index === null || index === undefined ? "" : unguardCell(String(cells[index] ?? "")).trim();
    };
    const fail = (field: string, message: string) => problems.push({ field, message });
    const values: Record<string, unknown> = {};

    // Category (code or name).
    const categoryText = cell("category");
    const category = snapshot.categories.find((item) => lower(item.code) === lower(categoryText) || lower(item.name) === lower(categoryText)) ?? null;
    if (!categoryText) fail("category", "Category is required.");
    else if (!category) fail("category", `No category "${categoryText}".`);
    else if (!category.active) fail("category", `The category "${category.name}" is inactive.`);

    // Asset ID: an existing one updates; a new one must match the format and be unused.
    const tagText = cell("assetTag").toUpperCase();
    const existing = tagText ? (byTag.get(tagText) ?? null) : null;
    if (tagText) {
      const seen = tagsInFile.get(tagText);
      if (seen !== undefined) fail("assetTag", `Asset ID ${tagText} is also on row ${seen}.`);
      else tagsInFile.set(tagText, line);
      if (existing) {
        if (existing.status === "DISPOSED") fail("assetTag", `${tagText} is disposed: it can't be changed.`);
        if (category && existing.categoryId !== category.id) fail("category", `${tagText} is in another category; the category of an existing asset doesn't change.`);
      } else if (category && !tagPattern(snapshot.idFormat, category.idPrefix).test(tagText)) fail("assetTag", `${tagText} doesn't match the Asset ID format (${snapshot.idFormat.replace("{PREFIX}", category.idPrefix)}). Leave it empty to get a new Asset ID.`);
    }

    const name = cell("name");
    if (name.length < 2 || name.length > 200) fail("name", "Asset name is required (2 to 200 characters).");
    values.name = name;
    values.description = cell("description").slice(0, 1000) || null;

    // Brand / model (existing masters only).
    const brandText = cell("brand");
    const brand = brandText ? snapshot.brands.find((item) => lower(item.name) === lower(brandText)) : null;
    if (brandText && (!brand || !brand.active)) fail("brand", `No active brand "${brandText}".`);
    values.brand_id = brand?.id ?? null;
    const modelText = cell("model");
    if (modelText) {
      const model = snapshot.models.find((item) => lower(item.name) === lower(modelText) && (!brand || item.brandId === brand.id) && item.active);
      if (!model) fail("model", `No active model "${modelText}"${brand ? ` for ${brand.name}` : ""}.`);
      else {
        values.model_id = model.id;
        values.brand_id = model.brandId;
      }
    } else values.model_id = null;

    // Serial: never twice in a category, in the file or in the register.
    const serial = cell("serialNo").slice(0, 100);
    values.serial_no = serial || null;
    const serialKey = serial ? serialKeyOf(serial) : null;
    if (serialKey && category) {
      const key = `${category.id}:${serialKey}`;
      const fileRow = serialsInFile.get(key);
      if (fileRow !== undefined) fail("serialNo", `Serial number ${serial} is also on row ${fileRow}.`);
      else serialsInFile.set(key, line);
      const owner = serialsInDb.get(key);
      if (owner && owner !== existing?.tag) fail("serialNo", `Serial number ${serial} is already registered (${owner}).`);
    }
    values.part_no = cell("partNo").slice(0, 100) || null;
    const condition = (cell("condition") || "GOOD").toUpperCase();
    if (!CONDITIONS.includes(condition)) fail("condition", "Condition must be New, Good, Fair, Poor or Damaged.");
    values.asset_condition = condition;
    const status = (cell("status") || "AVAILABLE").toUpperCase();
    if (status !== "AVAILABLE" && status !== "RECEIVED") fail("status", "Starting status must be Available or Received.");
    values.status = status;

    // Specifications against the category's fields.
    const specs = parseSpecs(cell("specs"));
    if (specs === null) fail("specs", "Write specifications as key=value; key=value.");
    else if (category) {
      const clean: Record<string, string> = {};
      for (const field of category.specFields) {
        const value = (specs[field.key] ?? specs[lower(field.label).replace(/\s+/g, "_")] ?? "").slice(0, 200);
        if (!value) {
          if (field.required && !existing) fail("specs", `${field.label} is required for ${category.name}.`);
          continue;
        }
        if (field.type === "NUMBER" && !/^\d{1,9}(\.\d{1,3})?$/.test(value)) fail("specs", `${field.label} must be a number.`);
        if (field.type === "CHOICE" && field.choices && !field.choices.includes(value)) fail("specs", `${field.label} must be one of: ${field.choices.join(", ")}.`);
        clean[field.key] = value;
      }
      const unknown = Object.keys(specs).filter((key) => !category.specFields.some((field) => field.key === key || lower(field.label).replace(/\s+/g, "_") === key));
      if (unknown.length) fail("specs", `Not a ${category.name} specification: ${unknown.join(", ")}.`);
      values.specs_json = JSON.stringify(clean);
    }

    values.operating_system = cell("operatingSystem").slice(0, 100) || null;
    values.hostname = cell("hostname").slice(0, 100) || null;
    const mac = cell("macAddress");
    if (mac && !/^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/.test(mac)) fail("macAddress", "Use a MAC address like 00:1A:2B:3C:4D:5E.");
    values.mac_address = mac ? mac.toUpperCase().replace(/-/g, ":") : null;
    const ip = cell("ipAddress");
    if (ip && !/^(\d{1,3}\.){3}\d{1,3}$/.test(ip) && !/^[0-9a-fA-F:]{2,45}$/.test(ip)) fail("ipAddress", "Use an IPv4 or IPv6 address.");
    values.ip_address = ip || null;

    const vendorText = cell("vendor");
    const vendor = vendorText ? snapshot.vendors.find((item) => lower(item.code) === lower(vendorText) || lower(item.name) === lower(vendorText)) : null;
    if (vendorText && (!vendor || !vendor.active)) fail("vendor", `No active vendor "${vendorText}".`);
    values.vendor_id = vendor?.id ?? null;
    values.po_number = cell("poNumber").slice(0, 60) || null;
    values.invoice_no = cell("invoiceNo").slice(0, 60) || null;
    values.warranty_terms = cell("warrantyTerms").slice(0, 500) || null;
    values.notes = cell("notes").slice(0, 2000) || null;
    for (const [key, column, label] of [
      ["invoiceDate", "invoice_date", "Invoice date"],
      ["purchaseDate", "purchase_date", "Purchase date"],
      ["warrantyStart", "warranty_start", "Warranty start"],
      ["warrantyEnd", "warranty_end", "Warranty end"],
    ] as const) {
      const text = cell(key);
      const parsed = text ? parseDate(text) : null;
      if (text && !parsed) fail(key, `${label} isn't a date (use YYYY-MM-DD or DD-MM-YYYY).`);
      values[column] = parsed;
    }
    if (values.warranty_start && values.warranty_end && String(values.warranty_end) < String(values.warranty_start)) fail("warrantyEnd", "The warranty can't end before it starts.");

    // Money (financial importers only): paise via parseMoney, never floats.
    if (snapshot.mayFinance) {
      const money = (key: string, label: string): bigint | null => {
        const text = cell(key);
        if (!text) return null;
        const value = parseMoney(text);
        if (value === null || value < 0n) {
          fail(key, `${label} isn't an amount (e.g. 85000 or 85,000.50).`);
          return null;
        }
        return value;
      };
      const purchase = money("purchaseCost", "Purchase cost");
      const capital = money("capitalizedCost", "Capitalised cost") ?? purchase;
      const opening = money("openingAccumulatedDep", "Opening accumulated depreciation") ?? 0n;
      const openingAsOfText = cell("openingAsOf");
      const openingAsOf = openingAsOfText ? parseDate(openingAsOfText) : null;
      if (openingAsOfText && !openingAsOf) fail("openingAsOf", "Opening as of isn't a date.");
      if (opening > 0n && !openingAsOf) fail("openingAsOf", "Give the date the opening accumulated depreciation is as of.");
      const depStartText = cell("depStartDate");
      const depStart = depStartText ? parseDate(depStartText) : (values.purchase_date as string | null);
      if (depStartText && !depStart) fail("depStartDate", "Depreciation start isn't a date.");
      values.purchase_cost = purchase === null ? null : toDecimal(purchase);
      values.capitalized_cost = capital === null ? null : toDecimal(capital);
      values.opening_accumulated_dep = toDecimal(opening);
      values.opening_as_of = openingAsOf;
      values.dep_start_date = depStart;
      if (category && !existing) {
        const belowMin = capital !== null && capital < (parseMoney(category.capitaliseMin) ?? 0n);
        const method = belowMin ? "NONE" : category.depMethod;
        const residual = capital === null ? null : divRound(capital * (parseRate(category.residualPercent) ?? 0n), 1_000_000n);
        Object.assign(values, { dep_method: method, useful_life_months: category.usefulLifeMonths, wdv_rate_percent: category.wdvRatePercent, pro_rata: category.proRata, residual_value: residual === null ? null : toDecimal(residual) });
        if (method !== "NONE") {
          if (capital === null) fail("purchaseCost", `${category.name} is depreciated: give the purchase or capitalised cost.`);
          else if (!depStart) fail("depStartDate", "Give the depreciation start or the purchase date.");
          else {
            const problem = validateParams({ method, cost: capital, residual: residual ?? 0n, lifeMonths: category.usefulLifeMonths, wdvRate: category.wdvRatePercent ? parseRate(category.wdvRatePercent) : null, proRata: category.proRata, depStart, openingAccum: opening, openingAsOf, disposedOn: null, fyStartMonth: snapshot.fyStartMonth });
            if (problem) fail("purchaseCost", problem);
          }
        }
      }
    } else if (category && !existing) {
      Object.assign(values, { dep_method: category.depMethod, useful_life_months: category.usefulLifeMonths, wdv_rate_percent: category.wdvRatePercent, pro_rata: category.proRata });
    }

    // Employee and location: used only when found; otherwise flagged for verification (never guessed).
    let assignTo: number | null = null;
    let locationVerified = true;
    const employeeText = cell("employee");
    const locationText = cell("location");
    const person = employeeText ? snapshot.users.find((user) => lower(user.loginId) === lower(employeeText) || lower(user.email) === lower(employeeText)) : null;
    const place = locationText ? snapshot.locations.find((location) => lower(location.code) === lower(locationText)) : null;
    if (employeeText && (!person || !person.active)) {
      locationVerified = false;
      flags.push(`Employee "${employeeText}" not found or inactive: imported without assignment, for verification.`);
    }
    if (locationText && (!place || !place.active)) {
      locationVerified = false;
      flags.push(`Location "${locationText}" not found or inactive: imported without location, for verification.`);
    }
    if (locationVerified) {
      values.location_id = place?.id ?? null;
      if (person && !existing) {
        assignTo = person.id;
        values.department_id = person.departmentId;
        if (status !== "AVAILABLE") flags.push("Allocated to the employee, so the starting status is Available then Allocated.");
        values.status = "AVAILABLE";
      }
    } else values.location_id = null;
    if (existing && employeeText && person) flags.push("Existing asset: the employee column doesn't move it (use Allocate / Transfer).");

    const action: PlannedImportRow["action"] = problems.length ? "error" : existing ? "update" : "create";
    const provided = [...new Set(Object.entries(TARGET_COLUMNS).filter(([key]) => cell(key) !== "").flatMap(([, columns]) => columns))].filter((column) => IMPORT_UPDATE_COLUMNS.includes(column));
    rows.push({ line, action, assetTag: existing ? existing.tag : tagText || null, existingId: existing?.id ?? null, categoryId: category?.id ?? null, problems, flags, values, provided, assignTo, locationVerified, raw: header.map((_, index) => String(cells[index] ?? "")) });
  }
  const counts = {
    total: rows.length,
    create: rows.filter((row) => row.action === "create").length,
    update: rows.filter((row) => row.action === "update").length,
    error: rows.filter((row) => row.action === "error").length,
    flagged: rows.filter((row) => row.action !== "error" && row.flags.length > 0).length,
  };
  return { rows, counts };
}

// The error report: every row that will NOT be imported, with its problems, plus the flagged rows.
export function errorReportRows(header: readonly string[], plan: ImportPlanResult): { header: string[]; rows: string[][] } {
  return {
    header: ["Row", "Result", "Problems", ...header],
    rows: plan.rows
      .filter((row) => row.action === "error" || row.flags.length)
      .map((row) => [String(row.line), row.action === "error" ? "Not imported" : "Imported, flagged", [...row.problems.map((problem) => problem.message), ...row.flags].join(" | "), ...row.raw]),
  };
}
