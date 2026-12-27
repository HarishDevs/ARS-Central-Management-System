import type { Metadata } from "next";
import Link from "next/link";
import { ListPage, cellLabel } from "@/features/ui/ListPage";
import { Badge, EmptyState } from "@/features/ui/Display";
import { AssetStatusBadge, inr, Withheld } from "@/features/assets/AssetParts";
import { OpsForm, Reveal } from "@/features/assets/ops/OpsForm";
import { contractFields } from "@/features/assets/ops/contract-fields";
import { opt } from "@/features/assets/ops/people";
import { CONTRACT_KIND_LABEL } from "@/features/assets/ops/rules";
import { assetPage } from "@/server/assets/context";
import { can } from "@/server/assets/permissions";
import { listContracts, listWarranty, type ContractRow } from "@/server/assets/contracts";
import { vendorOptions } from "@/server/assets/vendors";
import { formatDate } from "@/lib/format/date";
import { saveContractAction } from "@/app/users/it-assets/actions-ops";

export const metadata: Metadata = { title: "Warranty & AMC" };
export const dynamic = "force-dynamic";

// v1.128.0 (modules 14, 15): warranties ending soon or ended, and AMC /
// extended-warranty contracts with the assets they cover.
const VIEWS = [
  ["contracts", "AMC & extended warranty"],
  ["expiring", "Warranty ending soon"],
  ["expired", "Warranty ended"],
] as const;
const STATE: Record<ContractRow["state"], { label: string; tone: "success" | "warning" | "danger" | "neutral" | "info" }> = {
  ACTIVE: { label: "Active", tone: "success" },
  EXPIRING: { label: "Ending soon", tone: "warning" },
  EXPIRED: { label: "Ended", tone: "danger" },
  UPCOMING: { label: "Not started", tone: "info" },
  INACTIVE: { label: "Inactive", tone: "neutral" },
};

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { actor } = await assetPage("view_all");
  const params = await searchParams;
  const view = VIEWS.find(([key]) => key === params.view)?.[0] ?? "contracts";
  const edit = can(actor, "maintenance");
  const money = can(actor, "view_financial");
  const tabs = (
    <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label="View">
      {VIEWS.map(([key, label]) => (
        <Link key={key} href={`/users/it-assets/contracts?view=${key}`} aria-current={view === key ? "page" : undefined} className={`rounded-full border px-3 py-1 text-label ${view === key ? "border-primary-600 bg-primary-50 text-primary-700" : "border-line text-ink-muted hover:bg-surface-muted"}`}>
          {label}
        </Link>
      ))}
    </div>
  );
  if (view !== "contracts") {
    const { rows, days } = await listWarranty(actor, view);
    return (
      <ListPage title="Warranty & AMC" description={view === "expiring" ? `Assets whose warranty ends within ${days} days (IT Assets settings).` : "Assets whose warranty has ended. Covered by an AMC where shown."} meta={`${rows.length} asset${rows.length === 1 ? "" : "s"}`} toolbar={tabs}>
        {rows.length === 0 ? (
          <EmptyState title="No assets here" />
        ) : (
          <div className="card overflow-x-auto">
            <table className="data-table" data-testid="warranty-list">
              <caption className="sr-only">Warranties</caption>
              <thead>
                <tr>
                  <th scope="col">Asset</th>
                  <th scope="col">Category</th>
                  <th scope="col">With</th>
                  <th scope="col">Warranty ends</th>
                  <th scope="col">AMC until</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td data-card-title {...cellLabel("Asset")}>
                      <Link href={`/users/it-assets/${row.id}`} className="link font-mono">
                        {row.assetTag}
                      </Link>{" "}
                      {row.name}
                    </td>
                    <td {...cellLabel("Category")}>{row.categoryName}</td>
                    <td {...cellLabel("With")}>{row.holderName ?? "—"}</td>
                    <td {...cellLabel("Warranty ends")} className="whitespace-nowrap">
                      {formatDate(row.warrantyEnd)}
                    </td>
                    <td {...cellLabel("AMC until")}>{row.contractEnd ? formatDate(row.contractEnd) : "—"}</td>
                    <td {...cellLabel("Status")}>
                      <AssetStatusBadge status={row.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </ListPage>
    );
  }
  const [contracts, vendors] = await Promise.all([listContracts(actor, { state: params.state }), edit ? vendorOptions() : Promise.resolve([])]);
  return (
    <ListPage
      title="Warranty & AMC"
      description="Annual maintenance and extended-warranty contracts, and the assets each covers."
      meta={`${contracts.length} contract${contracts.length === 1 ? "" : "s"}`}
      toolbar={tabs}
      action={
        edit ? (
          <Reveal label="Add contract" testId="add-contract">
            <OpsForm action={saveContractAction} fields={contractFields(null, opt(vendors), money)} submitLabel="Add contract" resetOnSuccess />
          </Reveal>
        ) : undefined
      }
    >
      {contracts.length === 0 ? (
        <EmptyState title="No contracts" body={edit ? "Add an AMC or extended warranty, then add the assets it covers." : undefined} />
      ) : (
        <div className="card overflow-x-auto">
          <table className="data-table" data-testid="contract-list">
            <caption className="sr-only">Contracts</caption>
            <thead>
              <tr>
                <th scope="col">Contract</th>
                <th scope="col">Kind</th>
                <th scope="col">Vendor</th>
                <th scope="col">Period</th>
                <th scope="col" className="text-right">Assets</th>
                {money && <th scope="col" className="text-right">Cost</th>}
                <th scope="col">State</th>
              </tr>
            </thead>
            <tbody>
              {contracts.map((contract) => (
                <tr key={contract.id}>
                  <td data-card-title {...cellLabel("Contract")}>
                    <Link href={`/users/it-assets/contracts/${contract.id}`} className="link font-mono">
                      {contract.contractNo}
                    </Link>
                  </td>
                  <td {...cellLabel("Kind")}>{CONTRACT_KIND_LABEL[contract.kind as keyof typeof CONTRACT_KIND_LABEL] ?? contract.kind}</td>
                  <td {...cellLabel("Vendor")}>{contract.vendorName}</td>
                  <td {...cellLabel("Period")} className="whitespace-nowrap">
                    {formatDate(contract.startDate)} – {formatDate(contract.endDate)}
                  </td>
                  <td {...cellLabel("Assets")} className="text-right tabular-nums">
                    {contract.assetCount}
                  </td>
                  {money && (
                    <td {...cellLabel("Cost")} className="text-right tabular-nums">
                      {contract.cost === null ? <Withheld /> : inr(contract.cost)}
                    </td>
                  )}
                  <td {...cellLabel("State")}>
                    <Badge tone={STATE[contract.state].tone}>{STATE[contract.state].label}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </ListPage>
  );
}
