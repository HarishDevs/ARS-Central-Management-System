import type { Metadata } from "next";
import { PageHeader } from "@/features/shell/PageHeader";
import { EmptyState, Pagination } from "@/features/ui/Display";
import { AssetTable } from "@/features/assets/register/AssetTable";
import { assetPage } from "@/server/assets/context";
import { redactRow } from "@/server/assets/profile";
import { todayIndia } from "@/server/assets/core";

import { teamOf } from "@/server/work/task-access";
import { ASSET_PAGE_SIZE, listAssets } from "@/lib/db/repositories/assets.repository";

export const metadata: Metadata = { title: "My team's assets" };
export const dynamic = "force-dynamic";

// v1.128.0 (D-579 "My team = full hierarchy"): the assets held by everyone
// in my whole reporting tree (reportees, their reportees, and so on). No
// reportees: nothing to show. Money and network details stay hidden unless
// the viewer's role allows them.
export default async function Page({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const { actor } = await assetPage();
  const teamIds = actor.staff ? await teamOf(actor.id) : actor.teamIds;
  const team = teamIds.filter((id) => id !== actor.id);
  if (!team.length) {
    return (
      <>
        <PageHeader title="My team's assets" />
        <EmptyState title="You have no reportees" body="When people report to you (directly or further down), the assets they hold appear here." />
      </>
    );
  }
  const page = Math.max(1, Math.min(1000, Number((await searchParams).page) || 1));
  const { items, total } = await listAssets({}, { kind: "PEOPLE", userIds: team }, { page, sort: "holder", dir: "asc" });
  const rows = items.map((item) => redactRow(actor, item));
  const pages = Math.max(1, Math.ceil(total / ASSET_PAGE_SIZE));
  return (
    <>
      <PageHeader title="My team's assets" description="Assets held by everyone in your reporting tree." meta={`${total} asset${total === 1 ? "" : "s"} · ${team.length} ${team.length === 1 ? "person" : "people"}`} />
      {rows.length === 0 ? (
        <EmptyState title="Your team holds no assets" body="Assets allocated to people in your reporting tree appear here." />
      ) : (
        <AssetTable items={rows} caption="My team's assets" columns={["tag", "name", "category", "status", "holder", "department", "location"]} today={todayIndia()} testId="team-assets" />
      )}
      <Pagination page={page} pages={pages} hrefFor={(next) => `/users/it-assets/team?page=${next}`} />
    </>
  );
}
