import "server-only";
import { getSettingValue } from "@/server/settings/values";

// Feature switches (Addendum B BI-01/02/06, D-124). ON for everyone, OFF for
// no one, IT_ONLY for the IT team and Super Admin (a trial). A switch is not
// an access check: every page and action still checks access on the server.
// v1.9.0: "tasks" and "information" switch the Task and Information modules.
// D-168 (AI module branch): "ai" is an off switch for the whole AI module; who
// sees it is decided by the AI module grant (nobody has it until an admin ticks it).
// v1.55.1 (D-329): Ticketing is a module now (users.module_access), not a switch.
// v1.61.0 (D-367): "pm_foundations" switches Project Management phase A (default OFF).
// v1.64.0 (D-371): "pm_planning" switches phase B (custom fields first; default OFF).
// v1.66.0 (D-374): "pm_forms" switches phase C, project intake forms (default OFF).
// v1.67.0 (D-375): "pm_reporting" switches phase D reporting: project dashboards and Workload (default OFF).
// v1.68.0 (D-380): "pm_automations" switches phase D project automations (rules; default OFF).
// v1.80.0 (D-407): "page_transitions" switches the page transitions (motion review point 4; default OFF).
// v1.89.0 (D-420): "page_transitions" is ON by default (the switch is the kill switch).
// v1.128.0 (D-772): "it_assets" switches the IT Assets module (default OFF).
// v1.131.0 (D-840): "template_hub" switches Template Hub (default OFF).
// v1.81.0 (D-408): "backup_centre" switches the Backup, restore & migrate centre (Super Admin only; default OFF).
export type Feature = "analytics" | "reports" | "scheduled_reports" | "amendments" | "templates" | "tasks" | "information" | "ai" | "pm_foundations" | "pm_planning" | "pm_forms" | "pm_reporting" | "pm_automations" | "pm_portfolios" | "pm_extras" | "page_transitions" | "backup_centre" | "it_assets" | "template_hub";

export async function featureMode(feature: Feature): Promise<"ON" | "OFF" | "IT_ONLY"> {
  const value = await getSettingValue(`features.${feature}`).catch(() => null);
  return value === "OFF" || value === "IT_ONLY" ? value : "ON";
}

export async function featureOn(feature: Feature, user: { roles: readonly string[] } | null): Promise<boolean> {
  const mode = await featureMode(feature);
  if (mode === "ON") return true;
  if (mode === "OFF" || !user) return false;
  return user.roles.includes("IT_ADMIN") || user.roles.includes("SUPER_ADMIN");
}

export async function enabledFeatures(user: { roles: readonly string[] }): Promise<Record<Feature, boolean>> {
  const features: Feature[] = ["analytics", "reports", "scheduled_reports", "amendments", "templates", "tasks", "information", "ai", "pm_foundations", "pm_planning", "pm_forms", "pm_reporting", "pm_automations", "pm_portfolios", "pm_extras", "page_transitions", "backup_centre", "it_assets", "template_hub"];
  const values = await Promise.all(features.map((feature) => featureOn(feature, user)));
  return Object.fromEntries(features.map((feature, index) => [feature, values[index]])) as Record<Feature, boolean>;
}

// v1.7.0 (A9): may this person download reports? A separate permission only
// when the Super Admin limits downloads to the "Can export" role.
export async function canExport(user: { roles: readonly string[] } | null): Promise<boolean> {
  if (!user) return false;
  const mode = await getSettingValue("features.exports").catch(() => null);
  if (mode !== "ROLE") return true;
  return user.roles.includes("EXPORTER") || user.roles.includes("IT_ADMIN") || user.roles.includes("SUPER_ADMIN");
}

// v1.7.1 (owner): reports (downloads, schedules, alerts, background exports)
// are for the IT team and the Super Admin only. Checked on the server at
// every entry point and in the job runner, never only by hiding a link.
export async function canUseReports(user: { roles: readonly string[] } | null): Promise<boolean> {
  if (!user || !(user.roles.includes("IT_ADMIN") || user.roles.includes("SUPER_ADMIN"))) return false;
  return featureOn("reports", user);
}
