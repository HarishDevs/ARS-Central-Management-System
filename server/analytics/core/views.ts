import { knownParams, type QuerySpec } from "@/server/analytics/core/query";
import { isModuleKey, type ModuleKey } from "@/server/analytics/core/registry";

// v1.101.0 (D-536; audit bug 11): saved views for every Analytics module, in
// the existing analytics_views table (no migration). Target "analytics_<module>"
// (the Approvals module keeps its DASHBOARD views, D-122). A view keeps only the
// parameters the module's spec knows, each a short plain value; it never stores
// a page number, and the scope in it is re-checked (resolveScope) when opened.
export const VIEW_PREFIX = "analytics_";
export const viewTarget = (module: ModuleKey) => (module === "approvals" ? "DASHBOARD" : `${VIEW_PREFIX}${module}`);

export function moduleOfViewTarget(target: string): ModuleKey | null {
  if (!target.startsWith(VIEW_PREFIX)) return null;
  const key = target.slice(VIEW_PREFIX.length);
  return isModuleKey(key) && key !== "approvals" ? key : null;
}

export function cleanViewQuery(raw: Record<string, unknown>, spec: QuerySpec): Record<string, string> {
  const allowed = new Set(knownParams(spec));
  allowed.delete("page");
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!allowed.has(key) || typeof value !== "string" || !value || value.length > 100) continue;
    // Search text keeps its words; everything else is a plain code.
    if (key === "q" ? /^[^<>\u0000-\u001f]*$/.test(value) : /^[A-Za-z0-9_-]+$/.test(value)) out[key] = value;
  }
  return out;
}
