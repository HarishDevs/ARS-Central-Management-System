import type { Metadata } from "next";
import { ReportCentre } from "@/features/analytics/reports/ReportCentre";

// v1.108.0 (D-620): the one Report Centre (Generate, Saved, Scheduled, History).
// A fixed segment, so it is matched before /users/analytics/[module].
export const metadata: Metadata = { title: "Report Centre · Analytics" };
export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  return <ReportCentre searchParams={await searchParams} />;
}
