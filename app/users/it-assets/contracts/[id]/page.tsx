import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/features/shell/PageHeader";
import { Badge, Breadcrumbs, EmptyState } from "@/features/ui/Display";
import { AssetStatusBadge, inr } from "@/features/assets/AssetParts";
import { OpsButton, OpsForm, Reveal } from "@/features/assets/ops/OpsForm";
import { contractFields } from "@/features/assets/ops/contract-fields";
import { opt } from "@/features/assets/ops/people";
import { CONTRACT_KIND_LABEL } from "@/features/assets/ops/rules";
import { assetPage } from "@/server/assets/context";
import { can } from "@/server/assets/permissions";
import { getContract } from "@/server/assets/contracts";
import { vendorOptions } from "@/server/assets/vendors";
import { formatDate } from "@/lib/format/date";
import { contractAssetsAction, saveContractAction } from "@/app/users/it-assets/actions-ops";

export const metadata: Metadata = { title: "Contract" };
export const dynamic = "force-dynamic";

// v1.128.0 (module 15): one AMC / extended-warranty contract and its covered assets.
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { actor } = await assetPage("view_all");
  const { id } = await params;
  if (!/^\d{1,10}$/.test(id)) notFound();
  const contract = await getContract(Number(id), actor);
  if (!contract) notFound();
  const edit = can(actor, "maintenance");
  const money = can(actor, "view_financial");
  const vendors = edit ? await vendorOptions() : [];
  return (
    <div className="space-y-4">
      <Breadcrumbs items={[{ href: "/users/it-assets", label: "IT Assets" }, { href: "/users/it-assets/contracts", label: "Warranty & AMC" }, { label: contract.contractNo }]} />
      <PageHeader
        title={`${contract.contractNo} · ${CONTRACT_KIND_LABEL[contract.kind as keyof typeof CONTRACT_KIND_LABEL] ?? contract.kind}`}
        description={`${contract.vendorName} · ${formatDate(contract.startDate)} – ${formatDate(contract.endDate)}${contract.visitsPerYear ? ` · ${contract.visitsPerYear} visits a year` : ""}${money && contract.cost !== null ? ` · ${inr(contract.cost)}` : ""}`}
        badge={<Badge tone={contract.active ? "success" : "neutral"}>{contract.active ? "Active" : "Inactive"}</Badge>}
      />
      {contract.coverage && <p className="card px-4 py-3 text-body">{contract.coverage}</p>}
      {edit && (
        <div className="grid gap-3 lg:grid-cols-2">
          <Reveal label="Edit contract">
            <OpsForm action={saveContractAction} fields={contractFields(contract, opt(vendors), money)} submitLabel="Save contract" />
          </Reveal>
          <Reveal label="Add covered assets" testId="add-covered">
            <OpsForm
              action={contractAssetsAction}
              submitLabel="Add assets"
              resetOnSuccess
              columns={1}
              fields={[
                { kind: "hidden", name: "contractId", value: String(contract.id) },
                { kind: "textarea", name: "tags", label: "Asset IDs", hint: "One or more Asset IDs, separated by commas, spaces or new lines.", mono: true, maxLength: 20000 },
              ]}
            />
          </Reveal>
        </div>
      )}
      <section className="space-y-2" aria-label="Covered assets">
        <h2 className="text-body font-semibold">Covered assets ({contract.items.length})</h2>
        {contract.items.length === 0 ? (
          <EmptyState title="No assets yet" body={edit ? "Add the Asset IDs this contract covers." : undefined} />
        ) : (
          <ul className="card divide-y divide-line">
            {contract.items.map((item) => (
              <li key={item.assetId} className="flex flex-wrap items-center gap-2 px-4 py-2 text-label">
                <Link href={`/users/it-assets/${item.assetId}`} className="link font-mono">
                  {item.assetTag}
                </Link>
                <span>{item.name}</span>
                <AssetStatusBadge status={item.status} />
                <span className="text-ink-muted">{item.warrantyEnd ? `warranty to ${formatDate(item.warrantyEnd)}` : ""}</span>
                {edit && (
                  <span className="ml-auto">
                    <OpsButton action={contractAssetsAction} values={{ contractId: String(contract.id), removeAssetId: String(item.assetId) }} label="Remove" confirm={`${item.assetTag ?? "This asset"} is no longer covered by this contract.`} />
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
