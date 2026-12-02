import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { requireArea } from "@/server/authorization/guards";
import { canUseReports } from "@/server/settings/features";
import { legacyReportHref } from "@/features/analytics/reports/links";

// WEB-05 (v1.10.0): a plain, non-confidential browser title.
export const metadata: Metadata = { title: "Reports" };

// v1.108.0 (D-626; owner: "One Report Centre at a single URL"): the Admin
// Insights "Reports" page became the Report Centre at /users/analytics/reports
// (Generate, Saved, Scheduled with the alerts, History with the exports). This
// address (the Insights tab, old emails, #exports / #alerts links) redirects
// there, parameters kept. Same audience: IT and Super Admin (canUseReports).
export default async function OldAdminReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { user } = await requireArea("admin");
  if (!(await canUseReports(user))) notFound();
  permanentRedirect(legacyReportHref(null, await searchParams));
}
