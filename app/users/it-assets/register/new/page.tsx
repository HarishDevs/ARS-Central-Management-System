import type { Metadata } from "next";
import { PageHeader } from "@/features/shell/PageHeader";
import { Breadcrumbs, EmptyState } from "@/features/ui/Display";
import { AssetForm } from "@/features/assets/register/AssetForm";
import { assetFormOptions } from "@/features/assets/register/form-data";
import { assetPage } from "@/server/assets/context";
import { can } from "@/server/assets/permissions";

export const metadata: Metadata = { title: "Register an asset" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §6): register an asset. A draft needs only a category and a
// name; "Register asset" checks everything and gives the Asset ID and QR code.
export default async function Page() {
  const { actor } = await assetPage("register");
  const options = await assetFormOptions();
  const categories = options.categories.filter((category) => category.active);
  return (
    <>
      <Breadcrumbs items={[{ href: "/users/it-assets", label: "IT Assets" }, { href: "/users/it-assets/register", label: "Asset register" }, { label: "Register an asset" }]} />
      <PageHeader title="Register an asset" description="Fill in what you know now and save a draft, or register it straight away. Required: category and name for a draft; the category's required specifications to register." />
      {categories.length === 0 ? (
        <EmptyState title="No asset categories yet" body="An IT Assets admin adds categories in Masters first." />
      ) : (
        <AssetForm asset={null} values={{}} specs={{}} options={options} financial={can(actor, "view_financial")} infra={can(actor, "view_infra")} detailsEditable />
      )}
    </>
  );
}
