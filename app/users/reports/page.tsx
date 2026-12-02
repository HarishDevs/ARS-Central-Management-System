import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { requireArea } from "@/server/authorization/guards";
import { canUseReports } from "@/server/settings/features";
import { legacyReportHref } from "@/features/analytics/reports/links";

// WEB-05 (v1.10.0): a plain, non-confidential browser title.
export const metadata: Metadata = { title: "Reports" };

// v1.7.1 → v1.108.0 (D-626; Stage 1 audit §2): old links and bookmarks open the
// Report Centre (308, every parameter kept) for the people who may use it;
// everyone else still gets a 404.
export default async function OldReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { user } = await requireArea("users");
  if (!(await canUseReports(user))) notFound();
  permanentRedirect(legacyReportHref(null, await searchParams));
}
