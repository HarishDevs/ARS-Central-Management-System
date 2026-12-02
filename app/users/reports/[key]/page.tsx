import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { requireArea } from "@/server/authorization/guards";
import { canUseReports } from "@/server/settings/features";
import { legacyReportHref } from "@/features/analytics/reports/links";

// WEB-05 (v1.10.0): a plain, non-confidential browser title.
export const metadata: Metadata = { title: "Report" };

// v1.7.1 → v1.108.0 (D-626): an old report link opens that report in the Report
// Centre's Generate tab (308, filters kept): /users/analytics/reports?report=<key>&….
export default async function OldReportPage({ params, searchParams }: { params: Promise<{ key: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { user } = await requireArea("users");
  if (!(await canUseReports(user))) notFound();
  const { key } = await params;
  if (!/^[a-z_]{3,60}$/.test(key)) notFound();
  permanentRedirect(legacyReportHref(key, await searchParams));
}
