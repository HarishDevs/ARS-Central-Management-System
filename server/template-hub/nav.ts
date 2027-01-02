import "server-only";
import type { NavItem } from "@/features/shell/SideNav";
import { viewerFor } from "@/server/template-hub/context";
import { canManagePcs, departmentsFor, isHubAdmin } from "@/server/template-hub/rules";

// v1.131.0 (Template Hub, D-840): the sidebar group. Only the links the person
// may open; every page checks again on the server.
const SECTION = "Template Hub";

export async function templateHubNav(user: { id: number; name?: string; roles: readonly string[] }): Promise<NavItem[]> {
  const viewer = await viewerFor({ id: user.id, name: user.name ?? "", roles: user.roles });
  const admin = isHubAdmin(viewer);
  const items: NavItem[] = [];
  if (admin) items.push({ href: "/users/template-hub", label: "All Departments", section: SECTION });
  if (viewer.departmentId) items.push({ href: `/users/template-hub/departments/${viewer.departmentId}`, label: "My Department", section: SECTION });
  else if (!admin) items.push({ href: "/users/template-hub", label: "Templates", section: SECTION });
  if (viewer.grants.length > 0) items.push({ href: "/users/template-hub/mine", label: "My Templates", section: SECTION });
  if (admin || (departmentsFor(viewer, "bin") ?? []).length > 0) items.push({ href: "/users/template-hub/recycle-bin", label: "Recycle Bin", section: SECTION });
  if (admin || viewer.grants.length > 0) items.push({ href: "/users/template-hub/activity", label: "Template activity", section: SECTION });
  if (canManagePcs(viewer)) items.push({ href: "/users/template-hub/department-pcs", label: "Department PCs", section: SECTION });
  return items;
}
