import { redirect } from "next/navigation";
import { requireArea } from "@/server/authorization/guards";
import { legacyAnalyticsHref } from "@/server/analytics/core/legacy";

export const dynamic = "force-dynamic";

// v1.101.0 (D-535): the Admin Analytics address and its old ?board= links
// redirect to the module addresses (Whole organisation stays the default).
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireArea("admin"); // G-1 (v1.10.0)
  redirect(legacyAnalyticsHref("/admin/insights/analytics", await searchParams));
}
