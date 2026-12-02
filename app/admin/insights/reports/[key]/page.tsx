import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { requireArea } from "@/server/authorization/guards";
import { canUseReports } from "@/server/settings/features";
import { legacyReportHref } from "@/features/analytics/reports/links";

// WEB-05 (v1.10.0): a plain, non-confidential browser title.
export const metadata: Metadata = { title: "Report" };

// v1.108.0 (D-626): an old report page (emails, saved bookmarks, schedules'
// links) opens that report in the Report Centre's Generate tab, filters kept.
export default async function OldAdminReportPage({ params, searchParams }: { params: Promise<{ key: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { user } = await requireArea("admin");
  if (!(await canUseReports(user))) notFound();
  const { key } = await params;
  if (!/^[a-z_]{3,60}$/.test(key)) notFound();
  permanentRedirect(legacyReportHref(key, await searchParams));
}
