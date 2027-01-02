import "server-only";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { getSettingValue } from "@/server/settings/values";
import { logError } from "@/lib/logging/logger";
import { checkTemplateFile, likeTerm, DEFAULT_MAX_MB, type TemplateExt } from "@/server/template-hub/file-check";
import { can, canPermanentlyDelete, checkDetails, departmentsFor, isHubAdmin, viewableDepartments, PAGE_SIZE, RECENT_DAYS, type ActivityAction, type HubAction, type HubSort, type HubSubject } from "@/server/template-hub/rules";
import { readTemplateFile, removeTemplateFile, storeTemplateFile } from "@/server/template-hub/storage";

// v1.131.0 (Template Hub): the module's business rules and data. Every
// function takes the person (a HubViewer from context.ts, or the same shape
// in tests) and checks their rights itself (rules.ts): the API routes and
// pages are thin. A template the person may not see is always "not found"
// (404), never "forbidden", so nothing about other departments is confirmed.
export interface HubActor extends HubSubject {
  name?: string;
  sessionId?: string | null;
  ipAddress?: string | null;
}

export type HubResult<T = null> = { ok: true; value: T; message: string } | { ok: false; status: 400 | 403 | 404 | 409; message: string; field?: string };
const fail = (status: 400 | 403 | 404 | 409, message: string, field?: string) => ({ ok: false as const, status, message, ...(field ? { field } : {}) });
const NOT_FOUND = fail(404, "Not found.");
const NOT_ALLOWED = fail(403, "You don't have permission to do this.");

export interface HubLimits {
  maxBytes: number;
  binDays: number;
  archiveDays: number;
}
export async function hubLimits(): Promise<HubLimits> {
  const number = async (key: string, fallback: number) => {
    const value = Number(await getSettingValue(key).catch(() => null));
    return Number.isFinite(value) && value >= 0 ? value : fallback;
  };
  return { maxBytes: (await number("template_hub.max_file_mb", DEFAULT_MAX_MB)) * 1024 * 1024, binDays: Math.max(1, await number("template_hub.bin_retention_days", 30)), archiveDays: await number("template_hub.archive_retention_days", 90) };
}

// ---- reading ------------------------------------------------------------------------------
export interface HubTemplate {
  id: number;
  departmentId: number;
  departmentName: string;
  name: string;
  description: string | null;
  category: string | null;
  fileName: string;
  ext: TemplateExt;
  contentType: string;
  size: number;
  sha256: string;
  storageKey: string;
  uploadedById: number;
  uploadedByName: string;
  uploadedAt: Date;
  lastUpdatedByName: string;
  lastUpdatedAt: Date;
  fileReplacedAt: Date | null;
  deletedAt: Date | null;
  deletedByName: string | null;
}

const SELECT = `SELECT t.*, d.name AS department_name, up.name AS uploaded_by_name, lu.name AS last_updated_by_name, del.name AS deleted_by_name
  FROM department_templates t
  JOIN departments d ON d.id = t.department_id
  JOIN users up ON up.id = t.uploaded_by
  JOIN users lu ON lu.id = t.last_updated_by
  LEFT JOIN users del ON del.id = t.deleted_by`;

const toTemplate = (row: RowDataPacket): HubTemplate => ({
  id: Number(row.id),
  departmentId: Number(row.department_id),
  departmentName: String(row.department_name),
  name: String(row.name),
  description: row.description ?? null,
  category: row.category ?? null,
  fileName: String(row.file_name),
  ext: row.file_ext as TemplateExt,
  contentType: String(row.content_type),
  size: Number(row.size_bytes),
  sha256: String(row.sha256),
  storageKey: String(row.storage_key),
  uploadedById: Number(row.uploaded_by),
  uploadedByName: String(row.uploaded_by_name),
  uploadedAt: row.uploaded_at,
  lastUpdatedByName: String(row.last_updated_by_name),
  lastUpdatedAt: row.last_updated_at,
  fileReplacedAt: row.file_replaced_at ?? null,
  deletedAt: row.deleted_at ?? null,
  deletedByName: row.deleted_by_name ?? null,
});

async function findTemplate(id: number, db: Queryable = getDbPool(), lock = false): Promise<HubTemplate | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const [rows] = await db.query<RowDataPacket[]>(`${SELECT} WHERE t.id = ?${lock ? " FOR UPDATE" : ""}`, [id]);
  return rows[0] ? toTemplate(rows[0]) : null;
}

// An active template the person may open (preview, download, details).
export async function templateFor(viewer: HubSubject, id: number): Promise<HubTemplate | null> {
  const template = await findTemplate(id);
  if (!template || template.deletedAt || !can(viewer, "view", template.departmentId)) return null;
  return template;
}

export interface HubDepartment {
  id: number;
  name: string;
  active: boolean;
  total: number;
}

// The departments the person may browse, with their active template counts.
// Admins: every active department (and an inactive one that still has templates).
export async function departmentsForViewer(viewer: HubSubject, db: Queryable = getDbPool()): Promise<HubDepartment[]> {
  const ids = viewableDepartments(viewer);
  if (ids && ids.length === 0) return [];
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT d.id, d.name, d.active, COUNT(t.id) AS total
       FROM departments d LEFT JOIN department_templates t ON t.department_id = d.id AND t.deleted_at IS NULL
      ${ids ? "WHERE d.id IN (?)" : ""}
      GROUP BY d.id, d.name, d.active
      ${ids ? "" : "HAVING d.active = TRUE OR COUNT(t.id) > 0"}
      ORDER BY d.name`,
    ids ? [ids] : [],
  );
  return rows.map((row) => ({ id: Number(row.id), name: String(row.name), active: Boolean(row.active), total: Number(row.total) }));
}

export async function departmentFor(viewer: HubSubject, departmentId: number): Promise<HubDepartment | null> {
  if (!can(viewer, "view", departmentId)) return null;
  const [rows] = await getDbPool().query<RowDataPacket[]>(
    "SELECT d.id, d.name, d.active, (SELECT COUNT(*) FROM department_templates t WHERE t.department_id = d.id AND t.deleted_at IS NULL) AS total FROM departments d WHERE d.id = ?",
    [departmentId],
  );
  const row = rows[0];
  return row ? { id: Number(row.id), name: String(row.name), active: Boolean(row.active), total: Number(row.total) } : null;
}

export interface TemplateFilter {
  departmentId?: number | null;
  q?: string | null;
  type?: "pdf" | "word" | null;
  category?: string | null;
  recent?: boolean;
  sort?: HubSort;
  page?: number;
}

export interface TemplatePage {
  rows: HubTemplate[];
  total: number;
  page: number;
  pages: number;
  categories: string[];
}

const ORDER: Record<HubSort, string> = {
  updated: "t.last_updated_at DESC, t.id DESC",
  name: "t.name ASC, t.id ASC",
  name_desc: "t.name DESC, t.id DESC",
  uploaded: "t.uploaded_at DESC, t.id DESC",
};

// null = the person may not browse that department (404).
export async function listTemplates(viewer: HubSubject, filter: TemplateFilter, db: Queryable = getDbPool()): Promise<TemplatePage | null> {
  const where: string[] = ["t.deleted_at IS NULL"];
  const params: unknown[] = [];
  const scope = viewableDepartments(viewer);
  if (filter.departmentId) {
    if (!can(viewer, "view", filter.departmentId)) return null;
    where.push("t.department_id = ?");
    params.push(filter.departmentId);
  } else if (scope) {
    if (scope.length === 0) return { rows: [], total: 0, page: 1, pages: 1, categories: [] };
    where.push("t.department_id IN (?)");
    params.push(scope);
  }
  const scopeWhere = where.join(" AND ");
  const scopeParams = [...params];
  const q = (filter.q ?? "").trim().slice(0, 100);
  if (q) {
    const term = likeTerm(q);
    where.push("(t.name LIKE ? OR t.description LIKE ? OR t.category LIKE ? OR t.file_name LIKE ?)");
    params.push(term, term, term, term);
  }
  if (filter.type === "pdf") where.push("t.file_ext = 'pdf'");
  else if (filter.type === "word") where.push("t.file_ext IN ('doc', 'docx')");
  if (filter.category) {
    where.push("t.category = ?");
    params.push(filter.category.slice(0, 80));
  }
  if (filter.recent) where.push(`t.last_updated_at >= (CURRENT_TIMESTAMP - INTERVAL ${RECENT_DAYS} DAY)`);
  const clause = where.join(" AND ");
  const [[countRow]] = await db.query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM department_templates t WHERE ${clause}`, params);
  const total = Number(countRow?.total ?? 0);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.floor(filter.page ?? 1)), pages);
  const [rows] = await db.query<RowDataPacket[]>(`${SELECT} WHERE ${clause} ORDER BY ${ORDER[filter.sort ?? "updated"] ?? ORDER.updated} LIMIT ? OFFSET ?`, [...params, PAGE_SIZE, (page - 1) * PAGE_SIZE]);
  const [categoryRows] = await db.query<RowDataPacket[]>(`SELECT DISTINCT t.category FROM department_templates t WHERE ${scopeWhere} AND t.category IS NOT NULL ORDER BY t.category LIMIT 200`, scopeParams);
  return { rows: rows.map(toTemplate), total, page, pages, categories: categoryRows.map((row) => String(row.category)) };
}

export async function totalTemplates(viewer: HubSubject): Promise<number> {
  const scope = viewableDepartments(viewer);
  if (scope && scope.length === 0) return 0;
  const [[row]] = await getDbPool().query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM department_templates WHERE deleted_at IS NULL${scope ? " AND department_id IN (?)" : ""}`, scope ? [scope] : []);
  return Number(row?.total ?? 0);
}

// ---- activity -----------------------------------------------------------------------------
async function activity(db: Queryable, template: { id: number | null; departmentId: number; name: string }, action: ActivityAction, actorId: number | null, details: string | null = null): Promise<void> {
  await db.query<ResultSetHeader>("INSERT INTO department_template_activity (template_id, department_id, template_name, action, actor_id, details) VALUES (?, ?, ?, ?, ?, ?)", [template.id, template.departmentId, template.name.slice(0, 150), action, actorId, details ? details.slice(0, 500) : null]);
}

async function audit(db: Queryable, actor: HubActor, action: string, templateId: number, metadata: Record<string, unknown>): Promise<void> {
  await recordAudit({ actorUserId: actor.id, action, entityType: "DEPARTMENT_TEMPLATE", entityId: templateId, sessionId: actor.sessionId ?? null, ipAddress: actor.ipAddress ?? null, metadata }, db);
}

export async function recordDownload(viewer: HubActor, template: HubTemplate): Promise<void> {
  await activity(getDbPool(), { id: template.id, departmentId: template.departmentId, name: template.name }, "DOWNLOAD", viewer.id, `${template.fileName} (${template.size} bytes)`);
}

// ---- upload -------------------------------------------------------------------------------
export interface UploadInput {
  departmentId: unknown;
  name: unknown;
  description?: unknown;
  category?: unknown;
  file: { name: string; type: string; size: number; bytes: Uint8Array } | null;
}

const isDuplicate = (error: unknown) => (error as { code?: string })?.code === "ER_DUP_ENTRY";
const duplicateName = (name: string) => fail(409, `An active template named "${name}" already exists in this department. Choose another name.`, "name");

async function activeDepartment(id: number, db: Queryable): Promise<{ id: number; name: string } | null> {
  const [rows] = await db.query<RowDataPacket[]>("SELECT id, name FROM departments WHERE id = ? AND active = TRUE", [id]);
  return rows[0] ? { id: Number(rows[0].id), name: String(rows[0].name) } : null;
}

async function nameTaken(departmentId: number, name: string, exceptId: number | null, db: Queryable): Promise<boolean> {
  const [rows] = await db.query<RowDataPacket[]>("SELECT id FROM department_templates WHERE department_id = ? AND active_name = ?" + (exceptId ? " AND id <> ?" : "") + " LIMIT 1", exceptId ? [departmentId, name, exceptId] : [departmentId, name]);
  return rows.length > 0;
}

export async function uploadTemplate(actor: HubActor, input: UploadInput): Promise<HubResult<{ id: number }>> {
  const departmentId = Number(input.departmentId);
  if (!Number.isInteger(departmentId) || departmentId <= 0) return fail(400, "Choose the department.", "departmentId");
  // D-842: a Department PC's department is never taken on trust: it must be one they may upload to.
  if (!can(actor, "upload", departmentId)) return NOT_ALLOWED;
  const department = await activeDepartment(departmentId, getDbPool());
  if (!department) return fail(400, "Choose an active department.", "departmentId");
  const details = checkDetails(input);
  if (!details.ok) return fail(400, details.message, details.field);
  if (!input.file) return fail(400, "Choose the file to upload.", "file");
  const { maxBytes } = await hubLimits();
  const checked = checkTemplateFile({ name: input.file.name, declaredType: input.file.type, size: input.file.size, bytes: input.file.bytes }, maxBytes);
  if (!checked.ok) return fail(400, checked.message, "file");
  if (await nameTaken(departmentId, details.name, null, getDbPool())) return duplicateName(details.name);
  const stored = await storeTemplateFile(departmentId, input.file.bytes);
  try {
    const id = await withTransaction(async (connection) => {
      const [made] = await connection.query<ResultSetHeader>(
        `INSERT INTO department_templates (department_id, name, description, category, file_name, file_ext, content_type, size_bytes, sha256, storage_key, uploaded_by, last_updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [departmentId, details.name, details.description, details.category, checked.name.slice(0, 200), checked.ext, checked.contentType, stored.size, stored.sha256, stored.key, actor.id, actor.id],
      );
      await activity(connection, { id: made.insertId, departmentId, name: details.name }, "UPLOAD", actor.id, checked.name);
      await audit(connection, actor, "TEMPLATE_HUB_UPLOAD", made.insertId, { departmentId, name: details.name, file: checked.name, size: stored.size });
      return made.insertId;
    });
    return { ok: true, value: { id }, message: `"${details.name}" uploaded.` };
  } catch (error) {
    await removeTemplateFile(stored.key).catch(() => undefined);
    if (isDuplicate(error)) return duplicateName(details.name);
    throw error;
  }
}

// ---- edit details -------------------------------------------------------------------------
export async function updateTemplateDetails(actor: HubActor, id: number, input: { name?: unknown; description?: unknown; category?: unknown }): Promise<HubResult> {
  const current = await templateFor(actor, id);
  if (!current) return NOT_FOUND;
  if (!can(actor, "edit", current.departmentId)) return NOT_ALLOWED;
  const details = checkDetails(input);
  if (!details.ok) return fail(400, details.message, details.field);
  const changed = [details.name !== current.name ? "name" : null, (details.description ?? null) !== current.description ? "description" : null, (details.category ?? null) !== current.category ? "category" : null].filter(Boolean) as string[];
  if (changed.length === 0) return { ok: true, value: null, message: "No changes to save." };
  if (details.name !== current.name && (await nameTaken(current.departmentId, details.name, id, getDbPool()))) return duplicateName(details.name);
  try {
    const done = await withTransaction(async (connection) => {
      const [result] = await connection.query<ResultSetHeader>(
        "UPDATE department_templates SET name = ?, description = ?, category = ?, last_updated_by = ?, last_updated_at = CURRENT_TIMESTAMP WHERE id = ? AND deleted_at IS NULL",
        [details.name, details.description, details.category, actor.id, id],
      );
      if (result.affectedRows !== 1) return false;
      await activity(connection, { id, departmentId: current.departmentId, name: details.name }, "UPDATE_DETAILS", actor.id, `Changed: ${changed.join(", ")}${changed.includes("name") ? ` (was "${current.name}")` : ""}`);
      await audit(connection, actor, "TEMPLATE_HUB_UPDATE", id, { changed, before: { name: current.name, description: current.description, category: current.category }, after: { name: details.name, description: details.description, category: details.category } });
      return true;
    });
    if (!done) return NOT_FOUND;
    return { ok: true, value: null, message: "Details saved." };
  } catch (error) {
    if (isDuplicate(error)) return duplicateName(details.name);
    throw error;
  }
}

// ---- replace ------------------------------------------------------------------------------
// D-847: atomic. The new file is written and read back first; then, in one
// transaction under a row lock, the old file is recorded in the archive and
// the template points at the new one. If anything fails, the new file is
// removed and the template keeps its old file. The archived file is served
// by nothing (no route reads the archive) and is removed later.
export async function replaceTemplateFile(actor: HubActor, id: number, file: UploadInput["file"]): Promise<HubResult> {
  const current = await templateFor(actor, id);
  if (!current) return NOT_FOUND;
  if (!can(actor, "replace", current.departmentId)) return NOT_ALLOWED;
  if (!file) return fail(400, "Choose the new file.", "file");
  const { maxBytes } = await hubLimits();
  const checked = checkTemplateFile({ name: file.name, declaredType: file.type, size: file.size, bytes: file.bytes }, maxBytes);
  if (!checked.ok) return fail(400, checked.message, "file");
  const stored = await storeTemplateFile(current.departmentId, file.bytes);
  try {
    const done = await withTransaction(async (connection) => {
      const locked = await findTemplate(id, connection, true);
      if (!locked || locked.deletedAt) return false;
      await connection.query<ResultSetHeader>(
        "INSERT INTO department_template_archive (template_id, department_id, file_name, file_ext, size_bytes, sha256, storage_key, archived_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [locked.id, locked.departmentId, locked.fileName, locked.ext, locked.size, locked.sha256, locked.storageKey, actor.id],
      );
      await connection.query<ResultSetHeader>(
        "UPDATE department_templates SET file_name = ?, file_ext = ?, content_type = ?, size_bytes = ?, sha256 = ?, storage_key = ?, last_updated_by = ?, last_updated_at = CURRENT_TIMESTAMP, file_replaced_at = CURRENT_TIMESTAMP WHERE id = ?",
        [checked.name.slice(0, 200), checked.ext, checked.contentType, stored.size, stored.sha256, stored.key, actor.id, id],
      );
      await activity(connection, { id, departmentId: locked.departmentId, name: locked.name }, "REPLACE", actor.id, `${locked.fileName} → ${checked.name}`);
      await audit(connection, actor, "TEMPLATE_HUB_REPLACE", id, { before: { file: locked.fileName, size: locked.size, sha256: locked.sha256 }, after: { file: checked.name, size: stored.size, sha256: stored.sha256 } });
      return true;
    });
    if (!done) {
      await removeTemplateFile(stored.key).catch(() => undefined);
      return NOT_FOUND;
    }
    return { ok: true, value: null, message: "File replaced." };
  } catch (error) {
    await removeTemplateFile(stored.key).catch(() => undefined);
    throw error;
  }
}

// ---- delete, restore, permanent delete ----------------------------------------------------
export async function deleteTemplate(actor: HubActor, id: number): Promise<HubResult> {
  const current = await templateFor(actor, id);
  if (!current) return NOT_FOUND;
  if (!can(actor, "delete", current.departmentId)) return NOT_ALLOWED;
  const done = await withTransaction(async (connection) => {
    const [result] = await connection.query<ResultSetHeader>("UPDATE department_templates SET deleted_at = CURRENT_TIMESTAMP, deleted_by = ? WHERE id = ? AND deleted_at IS NULL", [actor.id, id]);
    if (result.affectedRows !== 1) return false;
    await activity(connection, { id, departmentId: current.departmentId, name: current.name }, "DELETE", actor.id, "Moved to the Recycle Bin");
    await audit(connection, actor, "TEMPLATE_HUB_DELETE", id, { departmentId: current.departmentId, name: current.name });
    return true;
  });
  return done ? { ok: true, value: null, message: `"${current.name}" moved to the Recycle Bin.` } : NOT_FOUND;
}

// A template in the Recycle Bin that this person may act on there.
async function binTemplate(actor: HubSubject, id: number, action: HubAction | "permanent"): Promise<HubTemplate | null> {
  const template = await findTemplate(id);
  if (!template || !template.deletedAt) return null;
  if (action === "permanent") return canPermanentlyDelete(actor) ? template : null;
  return can(actor, action, template.departmentId) ? template : null;
}

export async function restoreTemplate(actor: HubActor, id: number): Promise<HubResult> {
  const template = await findTemplate(id);
  if (!template || !template.deletedAt || !can(actor, "bin", template.departmentId)) return NOT_FOUND;
  if (!(await binTemplate(actor, id, "restore"))) return NOT_ALLOWED;
  try {
    const done = await withTransaction(async (connection) => {
      const [result] = await connection.query<ResultSetHeader>("UPDATE department_templates SET deleted_at = NULL, deleted_by = NULL WHERE id = ? AND deleted_at IS NOT NULL", [id]);
      if (result.affectedRows !== 1) return false;
      await activity(connection, { id, departmentId: template.departmentId, name: template.name }, "RESTORE", actor.id, "Restored from the Recycle Bin");
      await audit(connection, actor, "TEMPLATE_HUB_RESTORE", id, { departmentId: template.departmentId, name: template.name });
      return true;
    });
    return done ? { ok: true, value: null, message: `"${template.name}" restored.` } : NOT_FOUND;
  } catch (error) {
    if (isDuplicate(error)) return fail(409, `An active template named "${template.name}" already exists in this department. Rename or delete that one first, then restore this one.`);
    throw error;
  }
}

// Removes the row, its archive rows and then the files. `actor` null = the job runner.
async function destroy(template: HubTemplate, actor: HubActor | null, reason: string): Promise<void> {
  const keys = await withTransaction(async (connection: PoolConnection) => {
    const [archived] = await connection.query<RowDataPacket[]>("SELECT storage_key FROM department_template_archive WHERE template_id = ?", [template.id]);
    await connection.query("DELETE FROM department_template_archive WHERE template_id = ?", [template.id]);
    const [result] = await connection.query<ResultSetHeader>("DELETE FROM department_templates WHERE id = ? AND deleted_at IS NOT NULL", [template.id]);
    if (result.affectedRows !== 1) return null;
    await activity(connection, { id: template.id, departmentId: template.departmentId, name: template.name }, "PERMANENT_DELETE", actor?.id ?? null, reason);
    await recordAudit({ actorUserId: actor?.id ?? null, action: "TEMPLATE_HUB_PERMANENT_DELETE", entityType: "DEPARTMENT_TEMPLATE", entityId: template.id, sessionId: actor?.sessionId ?? null, ipAddress: actor?.ipAddress ?? null, metadata: { departmentId: template.departmentId, name: template.name, file: template.fileName, reason } }, connection);
    return [template.storageKey, ...archived.map((row) => String(row.storage_key))];
  });
  for (const key of keys ?? []) await removeTemplateFile(key).catch((error) => logError("template hub: file not removed", error, { templateId: template.id }));
}

export async function permanentlyDeleteTemplate(actor: HubActor, id: number): Promise<HubResult> {
  if (!canPermanentlyDelete(actor)) return NOT_ALLOWED;
  const template = await binTemplate(actor, id, "permanent");
  if (!template) return NOT_FOUND;
  await destroy(template, actor, "Deleted permanently by the Super Admin");
  return { ok: true, value: null, message: `"${template.name}" deleted permanently.` };
}

// ---- Recycle Bin and activity lists --------------------------------------------------------
export interface BinPage {
  rows: HubTemplate[];
  total: number;
  page: number;
  pages: number;
  binDays: number;
}

// null = this person has no Recycle Bin (404).
export async function listBin(viewer: HubSubject, page = 1): Promise<BinPage | null> {
  const scope = isHubAdmin(viewer) ? null : viewer.grants.filter((grant) => can(viewer, "bin", grant.departmentId)).map((grant) => grant.departmentId);
  if (scope && scope.length === 0) return null;
  const clause = `t.deleted_at IS NOT NULL${scope ? " AND t.department_id IN (?)" : ""}`;
  const params = scope ? [scope] : [];
  const [[countRow]] = await getDbPool().query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM department_templates t WHERE ${clause}`, params);
  const total = Number(countRow?.total ?? 0);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const current = Math.min(Math.max(1, Math.floor(page)), pages);
  const [rows] = await getDbPool().query<RowDataPacket[]>(`${SELECT} WHERE ${clause} ORDER BY t.deleted_at DESC, t.id DESC LIMIT ? OFFSET ?`, [...params, PAGE_SIZE, (current - 1) * PAGE_SIZE]);
  return { rows: rows.map(toTemplate), total, page: current, pages, binDays: (await hubLimits()).binDays };
}

export interface ActivityRow {
  id: number;
  templateId: number | null;
  templateName: string;
  departmentId: number;
  departmentName: string;
  action: ActivityAction;
  actorName: string | null;
  details: string | null;
  at: Date;
}

export interface ActivityPage {
  rows: ActivityRow[];
  total: number;
  page: number;
  pages: number;
}

// Admins: every department; a Department PC: their departments; anyone else: null (404).
export async function listActivity(viewer: HubSubject, filter: { departmentId?: number | null; action?: ActivityAction | null; page?: number } = {}): Promise<ActivityPage | null> {
  const scope = departmentsFor(viewer, "activity");
  if (scope && scope.length === 0) return null;
  const where: string[] = [];
  const params: unknown[] = [];
  if (scope) {
    where.push("a.department_id IN (?)");
    params.push(scope);
  }
  if (filter.departmentId) {
    if (!can(viewer, "activity", filter.departmentId)) return null;
    where.push("a.department_id = ?");
    params.push(filter.departmentId);
  }
  if (filter.action) {
    where.push("a.action = ?");
    params.push(filter.action);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const [[countRow]] = await getDbPool().query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM department_template_activity a ${clause}`, params);
  const total = Number(countRow?.total ?? 0);
  const size = 50;
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, Math.floor(filter.page ?? 1)), pages);
  const [rows] = await getDbPool().query<RowDataPacket[]>(
    `SELECT a.*, d.name AS department_name, u.name AS actor_name FROM department_template_activity a JOIN departments d ON d.id = a.department_id LEFT JOIN users u ON u.id = a.actor_id ${clause} ORDER BY a.created_at DESC, a.id DESC LIMIT ? OFFSET ?`,
    [...params, size, (page - 1) * size],
  );
  return {
    rows: rows.map((row) => ({ id: Number(row.id), templateId: row.template_id ? Number(row.template_id) : null, templateName: String(row.template_name), departmentId: Number(row.department_id), departmentName: String(row.department_name), action: row.action as ActivityAction, actorName: row.actor_name ?? null, details: row.details ?? null, at: row.created_at })),
    total,
    page,
    pages,
  };
}

// ---- files ---------------------------------------------------------------------------------
export async function templateBytes(template: HubTemplate): Promise<Buffer | null> {
  return readTemplateFile(template.storageKey);
}

// ---- retention (job runner, D-848) ----------------------------------------------------------
// Templates in the Recycle Bin longer than the retention days are removed for
// good (file, archived files, row; the activity keeps a PERMANENT_DELETE line
// by "System"), and archived files older than the archive retention are removed.
export async function purgeTemplateHub(now = new Date()): Promise<{ purged: number; archivesRemoved: number; failed: number }> {
  const { binDays, archiveDays } = await hubLimits();
  let purged = 0;
  let failed = 0;
  const [due] = await getDbPool().query<RowDataPacket[]>("SELECT id FROM department_templates WHERE deleted_at IS NOT NULL AND deleted_at < (? - INTERVAL ? DAY) ORDER BY deleted_at LIMIT 200", [now, binDays]);
  for (const row of due) {
    const template = await findTemplate(Number(row.id));
    if (!template?.deletedAt) continue;
    try {
      await destroy(template, null, `Removed after ${binDays} days in the Recycle Bin`);
      purged += 1;
    } catch (error) {
      failed += 1;
      logError("template hub purge failed", error, { templateId: template.id });
    }
  }
  let archivesRemoved = 0;
  if (archiveDays > 0) {
    const [old] = await getDbPool().query<RowDataPacket[]>("SELECT id, storage_key FROM department_template_archive WHERE archived_at < (? - INTERVAL ? DAY) ORDER BY archived_at LIMIT 500", [now, archiveDays]);
    for (const row of old) {
      try {
        await removeTemplateFile(String(row.storage_key));
        await getDbPool().query("DELETE FROM department_template_archive WHERE id = ?", [row.id]);
        archivesRemoved += 1;
      } catch (error) {
        failed += 1;
        logError("template hub archive clean-up failed", error, { archiveId: Number(row.id) });
      }
    }
  }
  return { purged, archivesRemoved, failed };
}
