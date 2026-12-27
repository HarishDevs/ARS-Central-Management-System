import type { Metadata } from "next";
import Link from "next/link";
import { Plus } from "lucide-react";
import { PageHeader } from "@/features/shell/PageHeader";
import { DashboardView } from "@/features/assets/dashboard/DashboardView";
import { assetPage } from "@/server/assets/context";
import { assetDashboard } from "@/server/assets/dashboard";
import { can } from "@/server/assets/permissions";
import { formatDate } from "@/lib/format/date";

export const metadata: Metadata = { title: "Asset dashboard" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §15): the IT Assets dashboard, for IT Assets staff. Every
// figure is read from the database when the page opens; money only for
// people who may see it (worked out on the server, never sent otherwise).
export default async function Page() {
  const { actor } = await assetPage("view_all");
  const data = await assetDashboard(actor);
  return (
    <>
      <PageHeader title="Asset dashboard" description="IT assets at a glance. Every number opens the register filtered to the assets behind it." meta={`As of ${formatDate(data.today)}`}>
        <Link href="/users/it-assets/register" className="btn-secondary btn-compact">
          Asset register
        </Link>
        {can(actor, "register") && (
          <Link href="/users/it-assets/register/new" className="btn-primary btn-compact">
            <Plus aria-hidden="true" className="h-4 w-4" /> Register an asset
          </Link>
        )}
      </PageHeader>
      <DashboardView data={data} />
    </>
  );
}
