import type { Metadata } from "next";
import { AdminIntelligence } from "@/features/analytics/modules/admin/AdminIntelligence";
import { requireArea } from "@/server/authorization/guards";

// WEB-05 (v1.10.0): a plain, non-confidential browser title.
export const metadata: Metadata = { title: "Utilisation dashboard" };

// v1.107.0 (D-610, D-613): Admin Intelligence → the utilisation dashboard (F-74) on the
// shared Analytics shell and period engine (default: this financial year to date,
// as before); the address, its old from / to / type / dept links and its saved
// views (list_admin_dash_utilisation) are unchanged.
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireArea("admin"); // D-244 (SEC-02): the page checks its own area too
  return <AdminIntelligence tab="utilisation" searchParams={await searchParams} />;
}
