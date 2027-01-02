import "server-only";
import { notFound } from "next/navigation";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import { requireApiArea, requireArea } from "@/server/authorization/guards";
import { featureOn } from "@/server/settings/features";
import { getActionContext } from "@/lib/http/request-context";
import { hubRole, type HubRole, type HubSubject, type PcGrant } from "@/server/template-hub/rules";
import type { AuthenticatedUser } from "@/types/auth";

// v1.131.0 (Template Hub, D-840, D-841): the one way in. Pages and API routes
// check the session, the page rule, the feature switch (Off = 404 everywhere,
// as the spec says) and load the person's department and Department PC grants
// from the database on every request (never from the request itself).
export interface HubViewer extends HubSubject {
  name: string;
  role: HubRole;
  departmentName: string | null;
  sessionId: string | null;
  ipAddress: string | null;
}

export async function loadGrants(userId: number): Promise<PcGrant[]> {
  const [rows] = await getDbPool().query<RowDataPacket[]>(
    `SELECT p.department_id, p.can_upload, p.can_replace, p.can_delete, p.can_restore
       FROM department_template_permissions p JOIN departments d ON d.id = p.department_id
      WHERE p.user_id = ? AND p.is_active = TRUE ORDER BY d.name`,
    [userId],
  );
  return rows.map((row) => ({ departmentId: Number(row.department_id), canUpload: Boolean(row.can_upload), canReplace: Boolean(row.can_replace), canDelete: Boolean(row.can_delete), canRestore: Boolean(row.can_restore) }));
}

export async function viewerFor(user: { id: number; name: string; roles: readonly string[] }, sessionId: string | null = null, ipAddress: string | null = null): Promise<HubViewer> {
  const [rows] = await getDbPool().query<RowDataPacket[]>("SELECT u.department_id, d.name AS department_name FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = ?", [user.id]);
  const departmentId = rows[0]?.department_id ? Number(rows[0].department_id) : null;
  const grants = await loadGrants(user.id);
  const subject = { id: user.id, roles: user.roles, departmentId, grants };
  return { ...subject, name: user.name, role: hubRole(subject), departmentName: rows[0]?.department_name ? String(rows[0].department_name) : null, sessionId, ipAddress };
}

// Pages: anything not allowed is a plain 404.
export async function hubPage(): Promise<{ user: AuthenticatedUser; viewer: HubViewer }> {
  const { user, sessionId } = await requireArea("users");
  if (!(await featureOn("template_hub", user))) notFound();
  return { user, viewer: await viewerFor(user, sessionId) };
}

// API routes: null = answer 404 (signed out, page hidden, switch off).
export async function hubApi(change: boolean): Promise<HubViewer | null> {
  try {
    const session = await requireApiArea("users", { change, page: "users.template_hub" });
    if (!(await featureOn("template_hub", session.user))) return null;
    const { ipAddress } = await getActionContext().catch(() => ({ ipAddress: null as string | null }));
    return await viewerFor(session.user, session.sessionId, ipAddress ?? null);
  } catch {
    return null;
  }
}
