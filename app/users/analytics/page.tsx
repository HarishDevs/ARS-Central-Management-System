import { redirect } from "next/navigation";
import { requireArea } from "@/server/authorization/guards";
import { requireFeature } from "@/server/settings/feature-guard";
import { listViews } from "@/lib/db/repositories/analytics-views.repository";
import { openedPlainly } from "@/server/lists/views";
import { legacyAnalyticsHref } from "@/server/analytics/core/legacy";

export const dynamic = "force-dynamic";

// v1.101.0 (D-534; owner's brief rule 15): /users/analytics and every old
// /users/analytics?board=…&… address (links, bookmarks, saved views, emails)
// redirect to the module address, keeping every filter
// (server/analytics/core/legacy.ts). Opened with nothing, the person's default
// Approvals view (DASHBOARD, as before v1.101.0) still applies; otherwise
// Executive opens.
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { user } = await requireArea("users");
  await requireFeature("analytics", user);
  const query = await searchParams;
  if (await openedPlainly("/users/analytics", query)) {
    const preferred = (await listViews(user.id, "DASHBOARD")).find((view) => view.isDefault && Object.keys(view.query).length > 0);
    if (preferred) redirect(legacyAnalyticsHref("/users/analytics", { board: "approvals", ...preferred.query }));
  }
  redirect(legacyAnalyticsHref("/users/analytics", query));
}
