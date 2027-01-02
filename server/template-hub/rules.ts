// v1.131.0 (Template Hub, D-841, D-842): who may do what. Pure and
// unit-tested (tests/template-hub/rules.test.ts); every API route, page and
// service checks these on the server, never only by hiding a button.
//   - Super Admin (SUPER_ADMIN): everything, incl. permanent delete.
//   - Admin (IT_ADMIN, the CMS Admin area's role): every department: view,
//     upload, edit, replace, delete, restore, activity, Department PCs.
//   - Department PC: the departments of their active rows in
//     department_template_permissions, each action by its own flag.
//   - Employee: view / search / preview / download their own department's
//     active templates (users.department_id, one department per person, D-841).
export interface PcGrant {
  departmentId: number;
  canUpload: boolean;
  canReplace: boolean;
  canDelete: boolean;
  canRestore: boolean;
}

export interface HubSubject {
  id: number;
  roles: readonly string[];
  departmentId: number | null;
  grants: readonly PcGrant[]; // active rows only
}

export type HubRole = "SUPER_ADMIN" | "ADMIN" | "PC" | "EMPLOYEE";
export type HubAction = "view" | "upload" | "edit" | "replace" | "delete" | "restore" | "activity" | "bin";

export const isSuperAdmin = (subject: Pick<HubSubject, "roles">) => subject.roles.includes("SUPER_ADMIN");
export const isHubAdmin = (subject: Pick<HubSubject, "roles">) => subject.roles.includes("SUPER_ADMIN") || subject.roles.includes("IT_ADMIN");

export function hubRole(subject: HubSubject): HubRole {
  if (isSuperAdmin(subject)) return "SUPER_ADMIN";
  if (isHubAdmin(subject)) return "ADMIN";
  return subject.grants.length > 0 ? "PC" : "EMPLOYEE";
}

const grantFor = (subject: HubSubject, departmentId: number) => subject.grants.find((grant) => grant.departmentId === departmentId) ?? null;

export function can(subject: HubSubject, action: HubAction, departmentId: number): boolean {
  if (!Number.isInteger(departmentId) || departmentId <= 0) return false;
  if (isHubAdmin(subject)) return true;
  const grant = grantFor(subject, departmentId);
  switch (action) {
    case "view":
      return subject.departmentId === departmentId || grant !== null;
    case "upload":
      return Boolean(grant?.canUpload);
    // Editing a template's name, description or category: whoever may add or replace there.
    case "edit":
      return Boolean(grant && (grant.canUpload || grant.canReplace));
    case "replace":
      return Boolean(grant?.canReplace);
    case "delete":
      return Boolean(grant?.canDelete);
    case "restore":
      return Boolean(grant?.canRestore);
    case "activity":
      return grant !== null;
    case "bin":
      return Boolean(grant && (grant.canDelete || grant.canRestore));
    default:
      return false;
  }
}

export const canPermanentlyDelete = (subject: Pick<HubSubject, "roles">) => isSuperAdmin(subject);
export const canManagePcs = (subject: Pick<HubSubject, "roles">) => isHubAdmin(subject);

// The departments a person may browse: null = every department (admins).
export function viewableDepartments(subject: HubSubject): number[] | null {
  if (isHubAdmin(subject)) return null;
  const ids = new Set<number>(subject.grants.map((grant) => grant.departmentId));
  if (subject.departmentId) ids.add(subject.departmentId);
  return [...ids].sort((a, b) => a - b);
}

// The departments where a person may do `action`: null = every department.
export function departmentsFor(subject: HubSubject, action: HubAction): number[] | null {
  if (isHubAdmin(subject)) return null;
  if (action === "view") return viewableDepartments(subject);
  return subject.grants.filter((grant) => can(subject, action, grant.departmentId)).map((grant) => grant.departmentId);
}

// Upload: the department is never taken on trust from the request for a PC
// (D-842): it must be one of their upload departments, or it is refused.
export function uploadDepartment(subject: HubSubject, requested: number): number | null {
  return can(subject, "upload", requested) ? requested : null;
}

export const ACTIVITY_ACTIONS = ["UPLOAD", "REPLACE", "DELETE", "RESTORE", "PERMANENT_DELETE", "DOWNLOAD", "UPDATE_DETAILS"] as const;
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];
export const ACTIVITY_LABEL: Record<ActivityAction, string> = {
  UPLOAD: "Uploaded",
  REPLACE: "File replaced",
  DELETE: "Deleted",
  RESTORE: "Restored",
  PERMANENT_DELETE: "Deleted permanently",
  DOWNLOAD: "Downloaded",
  UPDATE_DETAILS: "Details edited",
};

export const SORTS = ["updated", "name", "name_desc", "uploaded"] as const;
export type HubSort = (typeof SORTS)[number];
export const SORT_LABEL: Record<HubSort, string> = { updated: "Recently updated", name: "Name A–Z", name_desc: "Name Z–A", uploaded: "Recently uploaded" };
export const RECENT_DAYS = 30;
export const PAGE_SIZE = 25;
// The spec's exact empty-state words for a department with no templates.
export const EMPTY_DEPARTMENT = "No templates have been uploaded for this department yet.";

// Template details as typed: trimmed, bounded, no control characters.
export function cleanText(value: unknown, max: number): string {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim()
    .slice(0, max);
}

export type DetailsCheck = { ok: true; name: string; description: string | null; category: string | null } | { ok: false; message: string; field: "name" | "description" | "category" };
export function checkDetails(input: { name?: unknown; description?: unknown; category?: unknown }): DetailsCheck {
  const name = cleanText(input.name, 200).replace(/\s+/g, " ");
  if (!name) return { ok: false, message: "Enter the template's name.", field: "name" };
  if (name.length > 150) return { ok: false, message: "Keep the name to 150 characters.", field: "name" };
  const description = cleanText(input.description, 1200);
  if (description.length > 1000) return { ok: false, message: "Keep the description to 1,000 characters.", field: "description" };
  const category = cleanText(input.category, 120).replace(/\s+/g, " ");
  if (category.length > 80) return { ok: false, message: "Keep the category to 80 characters.", field: "category" };
  return { ok: true, name, description: description || null, category: category || null };
}
