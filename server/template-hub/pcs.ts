import "server-only";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { canManagePcs } from "@/server/template-hub/rules";
import type { HubActor, HubResult } from "@/server/template-hub/service";

// v1.131.0 (Template Hub, D-849): the Department PCs (persons in charge).
// Kept by the Super Admin and the Admins (IT team) on Template Hub →
// Department PCs. One row per department and person; switching a person off
// keeps the row (history), is_active = FALSE. Every change is audited.
export interface PcRow {
  id: number;
  departmentId: number;
  departmentName: string;
  userId: number;
  userName: string;
  userLogin: string;
  userActive: boolean;
  canUpload: boolean;
  canReplace: boolean;
  canDelete: boolean;
  canRestore: boolean;
  active: boolean;
  updatedAt: Date;
  updatedByName: string | null;
}

export async function listPcs(actor: HubActor, filter: { departmentId?: number | null } = {}): Promise<PcRow[] | null> {
  if (!canManagePcs(actor)) return null;
  const [rows] = await getDbPool().query<RowDataPacket[]>(
    `SELECT p.*, d.name AS department_name, u.name AS user_name, u.login_id, u.active AS user_active, ub.name AS updated_by_name
       FROM department_template_permissions p
       JOIN departments d ON d.id = p.department_id
       JOIN users u ON u.id = p.user_id
       LEFT JOIN users ub ON ub.id = COALESCE(p.updated_by, p.created_by)
      ${filter.departmentId ? "WHERE p.department_id = ?" : ""}
      ORDER BY d.name, p.is_active DESC, u.name`,
    filter.departmentId ? [filter.departmentId] : [],
  );
  return rows.map((row) => ({
    id: Number(row.id),
    departmentId: Number(row.department_id),
    departmentName: String(row.department_name),
    userId: Number(row.user_id),
    userName: String(row.user_name),
    userLogin: String(row.login_id),
    userActive: Boolean(row.user_active),
    canUpload: Boolean(row.can_upload),
    canReplace: Boolean(row.can_replace),
    canDelete: Boolean(row.can_delete),
    canRestore: Boolean(row.can_restore),
    active: Boolean(row.is_active),
    updatedAt: row.updated_at,
    updatedByName: row.updated_by_name ?? null,
  }));
}

export interface PcInput {
  userId: unknown;
  departmentId: unknown;
  canUpload: boolean;
  canReplace: boolean;
  canDelete: boolean;
  canRestore: boolean;
  active: boolean;
}

// Adds or changes the person's row for the department (one row per pair).
export async function savePc(actor: HubActor, input: PcInput): Promise<HubResult<{ id: number }>> {
  if (!canManagePcs(actor)) return { ok: false, status: 403, message: "You don't have permission to do this." };
  const userId = Number(input.userId);
  const departmentId = Number(input.departmentId);
  if (!Number.isInteger(userId) || userId <= 0) return { ok: false, status: 400, message: "Choose the employee.", field: "userId" };
  if (!Number.isInteger(departmentId) || departmentId <= 0) return { ok: false, status: 400, message: "Choose the department.", field: "departmentId" };
  if (input.active && !(input.canUpload || input.canReplace || input.canDelete || input.canRestore)) return { ok: false, status: 400, message: "Tick at least one permission, or switch the person off." };
  const [[user]] = await getDbPool().query<RowDataPacket[]>("SELECT id, name, active FROM users WHERE id = ?", [userId]);
  if (!user) return { ok: false, status: 400, message: "Choose the employee.", field: "userId" };
  const [[department]] = await getDbPool().query<RowDataPacket[]>("SELECT id, name, active FROM departments WHERE id = ?", [departmentId]);
  if (!department) return { ok: false, status: 400, message: "Choose the department.", field: "departmentId" };
  if (input.active && (!user.active || !department.active)) return { ok: false, status: 400, message: !user.active ? "This person is inactive, so they can't be a Department PC." : "This department is inactive." };
  const flags = [input.canUpload, input.canReplace, input.canDelete, input.canRestore, input.active];
  const id = await withTransaction(async (connection) => {
    const [[before]] = await connection.query<RowDataPacket[]>("SELECT * FROM department_template_permissions WHERE department_id = ? AND user_id = ? FOR UPDATE", [departmentId, userId]);
    let rowId: number;
    if (before) {
      await connection.query("UPDATE department_template_permissions SET can_upload = ?, can_replace = ?, can_delete = ?, can_restore = ?, is_active = ?, updated_by = ? WHERE id = ?", [...flags, actor.id, before.id]);
      rowId = Number(before.id);
    } else {
      const [made] = await connection.query<ResultSetHeader>(
        "INSERT INTO department_template_permissions (department_id, user_id, can_upload, can_replace, can_delete, can_restore, is_active, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [departmentId, userId, ...flags, actor.id, actor.id],
      );
      rowId = made.insertId;
    }
    await recordAudit(
      {
        actorUserId: actor.id,
        action: "TEMPLATE_HUB_PC_SAVE",
        entityType: "DEPARTMENT_TEMPLATE_PC",
        entityId: rowId,
        sessionId: actor.sessionId ?? null,
        ipAddress: actor.ipAddress ?? null,
        metadata: {
          userId,
          departmentId,
          before: before ? { upload: Boolean(before.can_upload), replace: Boolean(before.can_replace), delete: Boolean(before.can_delete), restore: Boolean(before.can_restore), active: Boolean(before.is_active) } : null,
          after: { upload: input.canUpload, replace: input.canReplace, delete: input.canDelete, restore: input.canRestore, active: input.active },
        },
      },
      connection,
    );
    return rowId;
  });
  return { ok: true, value: { id }, message: input.active ? `${String(user.name)} is a Department PC of ${String(department.name)}.` : `${String(user.name)} is no longer a Department PC of ${String(department.name)}.` };
}

// The choices for the form: active people and active departments.
export async function pcChoices(): Promise<{ people: { id: number; name: string; login: string; departmentId: number | null }[]; departments: { id: number; name: string }[] }> {
  const [people] = await getDbPool().query<RowDataPacket[]>("SELECT id, name, login_id, department_id FROM users WHERE active = TRUE AND is_break_glass = FALSE ORDER BY name LIMIT 5000");
  const [departments] = await getDbPool().query<RowDataPacket[]>("SELECT id, name FROM departments WHERE active = TRUE ORDER BY name");
  return {
    people: people.map((row) => ({ id: Number(row.id), name: String(row.name), login: String(row.login_id), departmentId: row.department_id ? Number(row.department_id) : null })),
    departments: departments.map((row) => ({ id: Number(row.id), name: String(row.name) })),
  };
}
