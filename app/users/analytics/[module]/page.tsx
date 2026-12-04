import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AnalyticsModulePage } from "@/features/analytics/AnalyticsModulePage";
import { legacyAnalyticsHref } from "@/server/analytics/core/legacy";
import { isModuleKey, moduleSpec } from "@/server/analytics/core/registry";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ module: string }>; searchParams: Promise<Record<string, string | undefined>> };

// v1.101.0 (D-534): one address per Analytics module (/users/analytics/<module>),
// validated against the module registry; anything else is a 404. An address
// that still carries ?board= (an old link pasted onto a module address) goes
// where the board says.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { module } = await params;
  return { title: isModuleKey(module) ? `${moduleSpec(module).title} · Analytics` : "Analytics" };
}

export default async function Page({ params, searchParams }: Props) {
  const [{ module }, query] = await Promise.all([params, searchParams]);
  if (!isModuleKey(module)) notFound();
  if (query.board) redirect(legacyAnalyticsHref("/users/analytics", query));
  return <AnalyticsModulePage searchParams={query} base="/users/analytics" module={module} />;
}
