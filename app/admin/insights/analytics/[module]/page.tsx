import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { requireArea } from "@/server/authorization/guards";
import { AnalyticsModulePage } from "@/features/analytics/AnalyticsModulePage";
import { legacyAnalyticsHref } from "@/server/analytics/core/legacy";
import { isModuleKey } from "@/server/analytics/core/registry";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ module: string }>; searchParams: Promise<Record<string, string | undefined>> };

// v1.101.0 (D-534): the Admin mirror of the module addresses (Whole organisation by default).
// A plain title only (NAV-01: the Admin layout's template covers it).
export const metadata: Metadata = { title: "Analytics (Admin)" };

export default async function Page({ params, searchParams }: Props) {
  await requireArea("admin"); // G-1 (v1.10.0): a layout check alone is not enough
  const [{ module }, query] = await Promise.all([params, searchParams]);
  if (!isModuleKey(module)) notFound();
  if (query.board) redirect(legacyAnalyticsHref("/admin/insights/analytics", query));
  return <AnalyticsModulePage searchParams={query} base="/admin/insights/analytics" module={module} />;
}
