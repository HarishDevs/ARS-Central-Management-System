import type { Metadata } from "next";
import { AdminIntelligence } from "@/features/analytics/modules/admin/AdminIntelligence";
import { requireArea } from "@/server/authorization/guards";

export const metadata: Metadata = { title: "AI analytics" };
export const dynamic = "force-dynamic";

// v1.107.0 (D-610, D-615..D-617): Admin Intelligence → AI Analytics (D-193) on
// the shared Analytics shell and period engine; AI system figures only. The
// address and saved views (list_admin_ai_analytics) are unchanged.
export default async function AiAnalyticsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireArea("admin"); // D-244 (SEC-02): the page checks its own area too
  return <AdminIntelligence tab="ai" searchParams={await searchParams} />;
}
