import type { Metadata } from "next";
import { AdminIntelligence } from "@/features/analytics/modules/admin/AdminIntelligence";
import { requireArea } from "@/server/authorization/guards";

// WEB-05 (v1.10.0): a plain, non-confidential browser title.
export const metadata: Metadata = { title: "Workload" };

// v1.107.0 (D-610, D-613): Admin Intelligence → Workload (#12) on the shared
// Analytics shell; the address and saved views (list_admin_workload) are
// unchanged, and bulk reassignment (/admin/insights/workload/reassign, its
// server action and audit) is untouched.
export default async function WorkloadPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireArea("admin"); // D-244 (SEC-02): the page checks its own area too
  return <AdminIntelligence tab="workload" searchParams={await searchParams} />;
}
