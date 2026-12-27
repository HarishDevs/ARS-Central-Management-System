import { parseMoney, parseRate } from "@/server/assets/money";

// v1.128.0 (IT Assets operations, worker B): the pure checks behind masters,
// vendors, maintenance and licences. Browser-safe (the forms use the same
// rules for their hints); the server always checks again. Unit-tested in
// tests/assets/ops-rules.test.ts.

export type SpecFieldType = "TEXT" | "NUMBER" | "CHOICE";
export interface SpecFieldDef {
  key: string;
  label: string;
  type: SpecFieldType;
  required: boolean;
  choices?: string[];
}

const SPEC_KEY = /^[a-z][a-z0-9_]{0,29}$/;

// The category's specification fields, from the editor's JSON. Keys are
// lower-case identifiers, unique; CHOICE needs 2..30 distinct choices.
export function checkSpecFields(raw: unknown): { ok: true; fields: SpecFieldDef[] } | { ok: false; message: string } {
  let list: unknown = raw;
  if (typeof raw === "string") {
    if (!raw.trim()) return { ok: true, fields: [] };
    try {
      list = JSON.parse(raw);
    } catch {
      return { ok: false, message: "The specification fields couldn't be read. Reload the page and try again." };
    }
  }
  if (!Array.isArray(list)) return { ok: false, message: "The specification fields couldn't be read." };
  if (list.length > 30) return { ok: false, message: "Use at most 30 specification fields." };
  const fields: SpecFieldDef[] = [];
  const keys = new Set<string>();
  for (const [index, item] of list.entries()) {
    const at = `Field ${index + 1}`;
    if (!item || typeof item !== "object") return { ok: false, message: `${at} is empty.` };
    const entry = item as Record<string, unknown>;
    const key = String(entry.key ?? "").trim().toLowerCase();
    const label = String(entry.label ?? "").trim();
    const type = String(entry.type ?? "TEXT").toUpperCase();
    if (!SPEC_KEY.test(key)) return { ok: false, message: `${at}: the key must start with a letter and use a-z, 0-9 or _ (up to 30).` };
    if (keys.has(key)) return { ok: false, message: `${at}: the key "${key}" is used twice.` };
    keys.add(key);
    if (label.length < 1 || label.length > 60) return { ok: false, message: `${at}: give a label of 1 to 60 characters.` };
    if (type !== "TEXT" && type !== "NUMBER" && type !== "CHOICE") return { ok: false, message: `${at}: choose Text, Number or Choice.` };
    const field: SpecFieldDef = { key, label, type, required: entry.required === true || entry.required === "true" };
    if (type === "CHOICE") {
      const rawChoices = Array.isArray(entry.choices) ? entry.choices : String(entry.choices ?? "").split(",");
      const choices = [...new Set(rawChoices.map((choice) => String(choice).trim()).filter(Boolean))];
      if (choices.length < 2 || choices.length > 30) return { ok: false, message: `${at}: a choice field needs 2 to 30 different choices.` };
      if (choices.some((choice) => choice.length > 60)) return { ok: false, message: `${at}: keep each choice to 60 characters.` };
      field.choices = choices;
    }
    fields.push(field);
  }
  return { ok: true, fields };
}

export const PREFIX_RE = /^[A-Z0-9]{2,8}$/;
export const CODE_RE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;

export interface CategoryForm {
  code: string;
  name: string;
  idPrefix: string;
  isAccessory: boolean;
  isConsumable: boolean;
  specFields: string;
  depMethod: string;
  usefulLifeMonths: string;
  wdvRatePercent: string;
  residualPercent: string;
  proRata: string;
  capitaliseMin: string;
  lowStockLevel: string;
}

export interface CategoryValues {
  code: string;
  name: string;
  idPrefix: string;
  isAccessory: boolean;
  isConsumable: boolean;
  specFields: SpecFieldDef[];
  depMethod: "SLM" | "WDV" | "NONE";
  usefulLifeMonths: number;
  wdvRate: bigint | null;
  residual: bigint;
  proRata: "DAY" | "MONTH";
  capitaliseMin: bigint;
  lowStockLevel: number | null;
}

// Every value is validated as text: rates with parseRate (percent x 10,000),
// money with parseMoney (paise); never a float.
export function checkCategory(form: CategoryForm): { ok: true; value: CategoryValues } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const code = form.code.trim().toUpperCase();
  if (!CODE_RE.test(code)) errors.code = "Use 1 to 40 capital letters, digits, - or _.";
  const name = form.name.trim();
  if (name.length < 2 || name.length > 150) errors.name = "Use 2 to 150 characters.";
  const idPrefix = form.idPrefix.trim().toUpperCase();
  if (!PREFIX_RE.test(idPrefix)) errors.idPrefix = "Use 2 to 8 capital letters or digits.";
  const spec = checkSpecFields(form.specFields);
  if (!spec.ok) errors.specFields = spec.message;
  const depMethod = form.depMethod.trim().toUpperCase();
  if (depMethod !== "SLM" && depMethod !== "WDV" && depMethod !== "NONE") errors.depMethod = "Choose Straight line, Written down value or None.";
  const life = form.usefulLifeMonths.trim();
  if (!/^\d{1,3}$/.test(life) || Number(life) < 1 || Number(life) > 600) errors.usefulLifeMonths = "Use whole months from 1 to 600.";
  const rateText = form.wdvRatePercent.trim();
  const wdvRate = rateText ? parseRate(rateText) : null;
  if (rateText && (wdvRate === null || wdvRate <= 0n)) errors.wdvRatePercent = "Use a rate above 0 and up to 100, with up to 4 decimals.";
  if (depMethod === "WDV" && !rateText) errors.wdvRatePercent = "Written down value needs an annual rate.";
  const residualText = form.residualPercent.trim() || "0";
  const residual = parseRate(residualText);
  if (residual === null || residual >= 1_000_000n) errors.residualPercent = "Use a percentage from 0 to below 100, with up to 4 decimals.";
  const proRata = form.proRata.trim().toUpperCase();
  if (proRata !== "DAY" && proRata !== "MONTH") errors.proRata = "Choose By day or By month.";
  const minText = form.capitaliseMin.trim() || "0";
  const capitaliseMin = parseMoney(minText);
  if (capitaliseMin === null || capitaliseMin < 0n) errors.capitaliseMin = "Use an amount like 5000 or 5000.50.";
  const lowText = form.lowStockLevel.trim();
  if (lowText && (!/^\d{1,6}$/.test(lowText))) errors.lowStockLevel = "Use a whole number, or leave it empty.";
  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      code,
      name,
      idPrefix,
      isAccessory: form.isAccessory,
      isConsumable: form.isConsumable,
      specFields: spec.ok ? spec.fields : [],
      depMethod: depMethod as CategoryValues["depMethod"],
      usefulLifeMonths: Number(life),
      wdvRate,
      residual: residual ?? 0n,
      proRata: proRata as CategoryValues["proRata"],
      capitaliseMin: capitaliseMin ?? 0n,
      lowStockLevel: lowText ? Number(lowText) : null,
    },
  };
}

// GSTIN: 2-digit state code, 10-character PAN, entity number, Z, check character.
export const GSTIN_RE = /^(0[1-9]|[1-3][0-9])[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export function checkGstin(raw: string): string | null {
  const value = raw.trim().toUpperCase();
  if (!value) return null;
  return GSTIN_RE.test(value) ? null : "Use a 15-character GSTIN like 27AAPFU0939F1ZV.";
}

export const VENDOR_SERVICES = ["SUPPLY", "REPAIR", "AMC", "SOFTWARE", "DISPOSAL"] as const;
export type VendorService = (typeof VENDOR_SERVICES)[number];
export const VENDOR_SERVICE_LABEL: Record<VendorService, string> = { SUPPLY: "Supply", REPAIR: "Repair", AMC: "AMC", SOFTWARE: "Software", DISPOSAL: "Disposal" };

export const LOCATION_KINDS = ["PLANT", "OFFICE", "WAREHOUSE", "BUILDING", "FLOOR", "ROOM", "OTHER"] as const;
export const LOCATION_KIND_LABEL: Record<(typeof LOCATION_KINDS)[number], string> = { PLANT: "Plant", OFFICE: "Office", WAREHOUSE: "Warehouse", BUILDING: "Building", FLOOR: "Floor", ROOM: "Room", OTHER: "Other" };

// Would making `parentId` the parent of `id` close a loop? (parents: id -> parent id.)
export function makesCycle(id: number | null, parentId: number | null, parents: ReadonlyMap<number, number | null>): boolean {
  if (parentId === null) return false;
  if (id !== null && parentId === id) return true;
  const seen = new Set<number>();
  let cursor: number | null = parentId;
  while (cursor !== null) {
    if (id !== null && cursor === id) return true;
    if (seen.has(cursor)) return true; // an existing loop: refuse to build on it
    seen.add(cursor);
    cursor = parents.get(cursor) ?? null;
  }
  return false;
}

// ---- maintenance ----
export const MAINTENANCE_KINDS = ["REPAIR", "PREVENTIVE", "INSPECTION", "UPGRADE"] as const;
export type MaintenanceKind = (typeof MAINTENANCE_KINDS)[number];
export const MAINTENANCE_KIND_LABEL: Record<MaintenanceKind, string> = { REPAIR: "Repair", PREVENTIVE: "Preventive", INSPECTION: "Inspection", UPGRADE: "Upgrade" };
export const MAINTENANCE_STATUS_LABEL: Record<string, string> = { OPEN: "Open", IN_PROGRESS: "In progress", CLOSED: "Closed", CANCELLED: "Cancelled" };

// Overdue: open or in progress, and the due date has passed; with no due date,
// opened more than `overdueDays` days ago (India dates, YYYY-MM-DD).
export function isMaintenanceOverdue(row: { status: string; dueOn: string | null; createdDay: string }, today: string, overdueDays: number): boolean {
  if (row.status !== "OPEN" && row.status !== "IN_PROGRESS") return false;
  if (row.dueOn) return row.dueOn < today;
  return addDaysIso(row.createdDay, overdueDays) < today;
}

export function addDaysIso(day: string, days: number): string {
  const at = Date.parse(`${day}T00:00:00Z`);
  return new Date(at + days * 86_400_000).toISOString().slice(0, 10);
}

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isIsoDate(value: string | null | undefined): value is string {
  if (!value || !DATE_RE.test(value)) return false;
  const at = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(value);
}

// Downtime hours: 0 to 99999.99, at most 2 decimals (kept as text for DECIMAL(9,2)).
export function parseHours(raw: string): string | null {
  const text = raw.trim();
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(text)) return null;
  return text;
}

// ---- licences ----
export const LICENSE_KINDS = ["LICENSE", "SUBSCRIPTION"] as const;
export const LICENSE_TYPES = ["PERPETUAL", "TERM", "VOLUME", "OEM", "PER_USER", "PER_DEVICE", "SAAS"] as const;
export const LICENSE_TYPE_LABEL: Record<(typeof LICENSE_TYPES)[number], string> = { PERPETUAL: "Perpetual", TERM: "Term", VOLUME: "Volume", OEM: "OEM", PER_USER: "Per user", PER_DEVICE: "Per device", SAAS: "SaaS" };
export const BILLING_CYCLES = ["ONE_TIME", "MONTHLY", "QUARTERLY", "ANNUAL", "MULTI_YEAR"] as const;
export const BILLING_LABEL: Record<(typeof BILLING_CYCLES)[number], string> = { ONE_TIME: "One time", MONTHLY: "Monthly", QUARTERLY: "Quarterly", ANNUAL: "Annual", MULTI_YEAR: "Multi-year" };
export const LICENSE_STATUSES = ["ACTIVE", "EXPIRED", "CANCELLED"] as const;

// A seat is free when fewer open assignments than seats exist.
export const seatsFree = (seats: number, used: number): number => Math.max(0, seats - used);

// ---- contracts ----
export const CONTRACT_KINDS = ["AMC", "EXTENDED_WARRANTY"] as const;
export const CONTRACT_KIND_LABEL: Record<(typeof CONTRACT_KINDS)[number], string> = { AMC: "AMC", EXTENDED_WARRANTY: "Extended warranty" };

// Covered on a day by the asset's own warranty or an active contract.
export function underWarranty(day: string, warrantyEnd: string | null, contractEnds: readonly { start: string; end: string }[]): boolean {
  if (warrantyEnd && warrantyEnd >= day) return true;
  return contractEnds.some((contract) => contract.start <= day && contract.end >= day);
}
