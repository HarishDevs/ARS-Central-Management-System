import { redirect } from "next/navigation";
import { requireArea } from "@/server/authorization/guards";
import { moduleHref } from "@/server/analytics/core/query";
import { legacyListQuery } from "@/server/analytics/modules/approvals/rules";

export const dynamic = "force-dynamic";

// v1.102.0 (D-545): the Admin mirror of the old drill-down list redirects to
// the Request Register of the Admin Approval Analytics address.
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireArea("admin"); // G-1 (v1.10.0): a layout check alone is not enough
  redirect(moduleHref("/admin/insights/analytics/approvals", legacyListQuery(await searchParams)));
}
