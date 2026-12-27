import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "@/features/shell/PageHeader";
import { Breadcrumbs } from "@/features/ui/Display";
import { NavOwner } from "@/features/shell/nav-owner";
import { AssetForm } from "@/features/assets/register/AssetForm";
import { assetFormOptions, assetFormValues } from "@/features/assets/register/form-data";
import { AssetStatusBadge } from "@/features/assets/AssetParts";
import { assetPage } from "@/server/assets/context";
import { can } from "@/server/assets/permissions";
import { viewableAsset } from "@/server/assets/profile";

export const metadata: Metadata = { title: "Edit asset" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §6): edit an asset's details (never its status, Asset ID,
// holder or QR). IT (register) edits the details; Finance (depreciation)
// only the financial fields. Two people saving at once: the second is told
// to reload (rowVersion).
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { actor } = await assetPage();
  const registerer = can(actor, "register");
  if (!registerer && !can(actor, "depreciation")) notFound();
  const { id } = await params;
  if (!/^\d{1,10}$/.test(id)) notFound();
  const asset = await viewableAsset(Number(id), actor);
  if (!asset || asset.status === "DISPOSED") notFound();
  const options = await assetFormOptions();
  const title = asset.assetTag ? `Edit ${asset.assetTag}` : "Edit draft";
  return (
    <>
      <NavOwner href="/users/it-assets/register" />
      <Breadcrumbs items={[{ href: "/users/it-assets/register", label: "Asset register" }, { href: `/users/it-assets/${asset.id}`, label: asset.assetTag ?? asset.name }, { label: "Edit" }]} />
      <PageHeader title={title} meta={asset.name} badge={<AssetStatusBadge status={asset.status} draft={asset.isDraft} />} description={registerer ? "Change the asset's details. The status changes only through its workflows (allocate, return, repair, retire)." : "You can change the financial fields only."} />
      <AssetForm
        asset={{ id: asset.id, rowVersion: asset.rowVersion, isDraft: asset.isDraft, assetTag: asset.assetTag }}
        values={assetFormValues(asset)}
        specs={asset.specs}
        options={options}
        financial={can(actor, "view_financial")}
        infra={can(actor, "view_infra")}
        detailsEditable={registerer}
      />
    </>
  );
}
