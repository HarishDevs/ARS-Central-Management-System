import type { Metadata } from "next";
import { AdminIntelligence } from "@/features/analytics/modules/admin/AdminIntelligence";
import { requireArea } from "@/server/authorization/guards";

// WEB-05 (v1.10.0): a plain, non-confidential browser title.
export const metadata: Metadata = { title: "Insights" };

// v1.107.0 (D-610, D-612): Admin Intelligence → Summary (F-70 / D-069) on the
// shared Analytics shell and period engine; the address is unchanged.
export default async function InsightsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireArea("admin"); // D-244 (SEC-02): the page checks its own area too
  return <AdminIntelligence tab="summary" searchParams={await searchParams} />;
}
