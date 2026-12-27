import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { listLiveTypes } from "@/lib/db/repositories/module-types.repository";
import { asResult, getAssetSettings, SETTING_RULES, type AssetResult, type AssetSettings } from "@/server/assets/core";
import { ASSET_ROLES, ASSET_ROLE_LABEL, can, type AssetRole } from "@/server/assets/permissions";
import type { AssetActor } from "@/server/assets/context";

// v1.128.0 (spec §4 module 30): the IT Assets module settings (asset_settings,
// edited by IT Assets admins: system_settings stay Super Admin only, D-016).
// Each value is checked with its rule in SETTING_RULES; the audit log keeps
// every value before and after. The maintenance ticket form must be a live
// Ticketing form.

export type SettingField = keyof AssetSettings;
export const SETTING_FIELDS = Object.keys(SETTING_RULES) as SettingField[];

export function settingsAsText(settings: AssetSettings): Record<SettingField, string> {
  return {
    idFormat: settings.idFormat,
    fyStartMonth: String(settings.fyStartMonth),
    warrantyAlertDays: String(settings.warrantyAlertDays),
    amcAlertDays: String(settings.amcAlertDays),
    licenseAlertDays: String(settings.licenseAlertDays),
    maintenanceOverdueDays: String(settings.maintenanceOverdueDays),
    maintenanceTicketTypeId: settings.maintenanceTicketTypeId === null ? "" : String(settings.maintenanceTicketTypeId),
    offlineScanning: settings.offlineScanning ? "ON" : "OFF",
    handoverTerms: settings.handoverTerms,
  };
}

export async function ticketFormOptions(db: Queryable = getDbPool()): Promise<{ id: number; name: string }[]> {
  return (await listLiveTypes("TICKET", db)).map((type) => ({ id: type.typeId, name: type.name }));
}

// Pure check of the submitted values (the ticket form id is checked against live forms by the caller).
export function checkSettings(given: Partial<Record<SettingField, string>>): { values: Record<SettingField, string>; errors: Record<string, string> } | { values: null; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const values = {} as Record<SettingField, string>;
  for (const field of SETTING_FIELDS) {
    const raw = given[field];
    if (raw === undefined) {
      errors[field] = "Missing.";
      continue;
    }
    const value = field === "handoverTerms" ? raw.replace(/\r\n/g, "\n").trim() : raw.trim();
    const problem = SETTING_RULES[field].check(value);
    if (problem) errors[field] = problem;
    values[field] = value;
  }
  return Object.keys(errors).length ? { values: null, errors } : { values, errors };
}

export async function saveAssetSettings(given: Partial<Record<SettingField, string>>, actor: AssetActor): Promise<AssetResult> {
  if (!can(actor, "manage_settings")) return { ok: false, code: "FORBIDDEN", message: "You can't change IT Assets settings." };
  const checked = checkSettings(given);
  if (!checked.values) return { ok: false, code: "INVALID", message: "Check the highlighted fields.", fieldErrors: checked.errors };
  const values = checked.values;
  if (values.maintenanceTicketTypeId) {
    const forms = await ticketFormOptions();
    if (!forms.some((form) => String(form.id) === values.maintenanceTicketTypeId)) return { ok: false, code: "INVALID", message: "Check the highlighted fields.", fieldErrors: { maintenanceTicketTypeId: "Choose a live ticket form (or none)." } };
  }
  return asResult(
    () =>
      withTransaction(async (conn) => {
        const before = settingsAsText(await getAssetSettings(conn));
        const changed = SETTING_FIELDS.filter((field) => before[field] !== values[field]);
        for (const field of changed) {
          await conn.query("INSERT INTO asset_settings (setting_key, value, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value), updated_by = VALUES(updated_by)", [SETTING_RULES[field].key, values[field], actor.id]);
        }
        if (changed.length) {
          await recordAudit(
            {
              actorUserId: actor.id,
              action: "ASSET_SETTINGS_UPDATED",
              entityType: "ASSET_SETTINGS",
              entityId: null,
              sessionId: actor.sessionId,
              ipAddress: actor.ipAddress,
              metadata: { changes: Object.fromEntries(changed.map((field) => [SETTING_RULES[field].key, { before: before[field], after: values[field] }])) },
            },
            conn,
          );
        }
        return undefined;
      }),
    "Settings saved.",
  );
}

export interface RoleHolder {
  userId: number;
  name: string;
  loginId: string;
  departmentName: string | null;
  active: boolean;
  roles: (AssetRole | "SUPER_ADMIN")[];
}

// Read-only: who holds which IT Assets role (Super Admins have full control too).
export async function assetRoleHolders(db: Queryable = getDbPool()): Promise<RoleHolder[]> {
  const [rows] = await db.query<(RowDataPacket & { id: number; name: string; login_id: string; department_name: string | null; active: number; code: string })[]>(
    `SELECT u.id, u.name, u.login_id, d.name AS department_name, u.active, r.code
       FROM user_roles ur JOIN roles r ON r.id = ur.role_id JOIN users u ON u.id = ur.user_id LEFT JOIN departments d ON d.id = u.department_id
      WHERE (r.code LIKE 'ASSET\\_%' OR r.code = 'SUPER_ADMIN') AND u.is_break_glass = FALSE
      ORDER BY u.active DESC, u.name`,
  );
  const byUser = new Map<number, RoleHolder>();
  for (const row of rows) {
    const holder = byUser.get(row.id) ?? { userId: row.id, name: row.name, loginId: row.login_id, departmentName: row.department_name, active: Boolean(row.active), roles: [] };
    if (row.code === "SUPER_ADMIN" || (ASSET_ROLES as readonly string[]).includes(row.code)) holder.roles.push(row.code as AssetRole | "SUPER_ADMIN");
    byUser.set(row.id, holder);
  }
  return [...byUser.values()];
}

export const ROLE_LABEL: Record<AssetRole | "SUPER_ADMIN", string> = { SUPER_ADMIN: "Super Admin", ...ASSET_ROLE_LABEL };
