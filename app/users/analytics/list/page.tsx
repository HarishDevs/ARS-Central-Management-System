import { redirect } from "next/navigation";
import { moduleHref } from "@/server/analytics/core/query";
import { legacyListQuery } from "@/server/analytics/modules/approvals/rules";

export const dynamic = "force-dynamic";

// v1.7.0 (B01) → v1.102.0 (D-545; owner's brief rule 15 and §7 "remove the
// 500-row limit"): the old drill-down list redirects to the Request Register tab
// of Approval Analytics, keeping every filter; ?kind= becomes the register's
// view and the list's column sort the register's. The register is paged on the
// server, so every matching request is listed (no 500-row cap).
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  redirect(moduleHref("/users/analytics/approvals", legacyListQuery(await searchParams)));
}
