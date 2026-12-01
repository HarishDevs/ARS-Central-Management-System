import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { requireArea } from "@/server/authorization/guards";
import { AnalyticsScreen } from "@/features/analytics/AnalyticsScreen";
import { legacyAnalyticsHref } from "@/server/analytics/core/legacy";
import { isModuleKey, moduleSpec } from "@/server/analytics/core/registry";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ module: string }>; searchParams: Promise<Record<string, string | undefined>> };

// v1.101.0 (D-534): the Admin mirror of the module addresses (Whole organisation by default).
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { module } = await params;
  return { title: isModuleKey(module) ? `${moduleSpec(module).title} · Analytics (Admin)` : "Analytics (Admin)" };
}

export default async function Page({ params, searchParams }: Props) {
  await requireArea("admin"); // G-1 (v1.10.0): a layout check alone is not enough
  const [{ module }, query] = await Promise.all([params, searchParams]);
  if (!isModuleKey(module)) notFound();
  if (query.board) redirect(legacyAnalyticsHref("/admin/insights/analytics", query));
  return <AnalyticsScreen searchParams={query} base="/admin/insights/analytics" module={module} />;
}
