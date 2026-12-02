import "server-only";
import { getHomeLayout, resetHomeLayout, saveHomeLayout } from "@/lib/db/repositories/home.repository";
import { isManagementMember } from "@/lib/db/repositories/meetings.repository";
import { availableScopes, type Viewer } from "@/server/analytics/scope";
import { canSaveExecutiveLayout, cleanExecutiveLayout, executiveLayoutOf, type ExecutiveWidget } from "@/server/analytics/modules/executive/spec";

// v1.104.0 (D-574; owner's brief §7 01 P4 "management users can save preferred
// widget layout"): the Executive Trends widget layout, one per person, in
// home_layouts with scope 'executive' (the table Home's widget layouts use;
// Stage 1 audit §7: no migration). Always the signed-in person's own (the id
// comes from the session, never the browser). Saving needs a management view
// (canSaveExecutiveLayout), checked here on the server; optimistic `version`
// as on Home: a layout changed in another window is a conflict, not overwritten.
export type LayoutResult = { ok: true; version: number; layout: ExecutiveWidget[]; message: string } | { ok: false; conflict?: boolean; message: string };

export async function mayCustomise(viewer: Viewer): Promise<boolean> {
  const [scopes, management] = await Promise.all([availableScopes(viewer), isManagementMember(viewer.id).catch(() => false)]);
  return canSaveExecutiveLayout({ scopes: scopes.map((scope) => scope.kind), teamHasReports: scopes.find((scope) => scope.kind === "TEAM")?.hasReports, management });
}

export async function executiveLayoutFor(viewer: Viewer): Promise<{ layout: ExecutiveWidget[]; version: number }> {
  const stored = await getHomeLayout(viewer.id, "executive");
  return { layout: executiveLayoutOf(stored?.widgets ?? null), version: stored?.version ?? 0 };
}

export async function saveExecutiveLayout(viewer: Viewer, input: { widgets?: unknown; version?: unknown; reset?: unknown }): Promise<LayoutResult> {
  if (!(await mayCustomise(viewer))) return { ok: false, message: "Saving a widget layout is for managers, heads of department, IT and the Management group." };
  if (input.reset === true) {
    await resetHomeLayout(viewer.id, "executive");
    return { ok: true, version: 0, layout: executiveLayoutOf(null), message: "Executive Trends is back to the standard widgets." };
  }
  const version = typeof input.version === "number" && Number.isInteger(input.version) && input.version >= 0 ? input.version : null;
  const widgets = cleanExecutiveLayout(input.widgets);
  if (version === null || !widgets) return { ok: false, message: "That layout isn't valid." };
  const saved = await saveHomeLayout(viewer.id, widgets, version, "executive");
  if (saved === "CONFLICT") return { ok: false, conflict: true, message: "Your layout was changed in another window. Reload the page to see the latest, then try again." };
  return { ok: true, version: saved, layout: widgets, message: "Layout saved." };
}
