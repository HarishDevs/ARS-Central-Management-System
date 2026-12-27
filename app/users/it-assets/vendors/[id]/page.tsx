import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/features/shell/PageHeader";
import { Badge, Breadcrumbs, EmptyState } from "@/features/ui/Display";
import { inr } from "@/features/assets/AssetParts";
import { OpsButton, OpsForm, Reveal } from "@/features/assets/ops/OpsForm";
import { vendorFields } from "@/features/assets/ops/vendor-fields";
import { CONTRACT_KIND_LABEL, MAINTENANCE_STATUS_LABEL, VENDOR_SERVICE_LABEL } from "@/features/assets/ops/rules";
import { assetPage } from "@/server/assets/context";
import { can } from "@/server/assets/permissions";
import { getVendor } from "@/server/assets/vendors";
import { formatDate } from "@/lib/format/date";
import { deleteVendorAction, saveVendorAction } from "@/app/users/it-assets/actions-ops";

export const metadata: Metadata = { title: "Vendor" };
export const dynamic = "force-dynamic";

// v1.128.0 (module 4): a vendor with its linked assets, contracts, repairs and licences.
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { actor } = await assetPage("view_all");
  const { id } = await params;
  if (!/^\d{1,10}$/.test(id)) notFound();
  const vendor = await getVendor(Number(id), actor);
  if (!vendor) notFound();
  const edit = can(actor, "manage_masters");
  const money = can(actor, "view_financial");
  const unused = vendor.assetCount === 0 && !vendor.contracts.length && !vendor.maintenance.length && !vendor.licences.length;
  return (
    <div className="space-y-4">
      <Breadcrumbs items={[{ href: "/users/it-assets", label: "IT Assets" }, { href: "/users/it-assets/vendors", label: "Vendors" }, { label: vendor.name }]} />
      <PageHeader title={vendor.name} description={[vendor.code, vendor.services.map((value) => VENDOR_SERVICE_LABEL[value]).join(", "), vendor.gstin ? `GSTIN ${vendor.gstin}` : null].filter(Boolean).join(" · ")} badge={vendor.active ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>} />
      <section className="card grid gap-4 px-4 py-4 sm:grid-cols-4" aria-label="Summary">
        <div>
          <p className="text-caption text-ink-muted">Linked assets</p>
          <p className="text-heading tabular-nums">{vendor.assetCount}</p>
        </div>
        <div>
          <p className="text-caption text-ink-muted">Contracts</p>
          <p className="text-heading tabular-nums">{vendor.contracts.length}</p>
        </div>
        <div>
          <p className="text-caption text-ink-muted">Maintenance records</p>
          <p className="text-heading tabular-nums">{vendor.maintenance.length}</p>
        </div>
        <div>
          <p className="text-caption text-ink-muted">Licences</p>
          <p className="text-heading tabular-nums">{vendor.licences.length}</p>
        </div>
        <p className="text-label text-ink-muted sm:col-span-4">{[vendor.contactName, vendor.phone, vendor.email, vendor.address].filter(Boolean).join(" · ") || "No contact details yet."}</p>
      </section>
      {edit && (
        <div className="flex flex-wrap items-start gap-2">
          <Reveal label="Edit vendor">
            <OpsForm action={saveVendorAction} fields={vendorFields(vendor)} submitLabel="Save vendor" />
          </Reveal>
          {unused && <OpsButton action={deleteVendorAction} values={{ id: String(vendor.id) }} label="Delete vendor" danger confirm="The vendor has no linked records and is deleted." confirmTitle="Delete this vendor?" />}
        </div>
      )}
      <section className="space-y-2" aria-label="Contracts">
        <h2 className="text-body font-semibold">Contracts</h2>
        {vendor.contracts.length === 0 ? (
          <EmptyState title="No contracts" />
        ) : (
          <ul className="card divide-y divide-line">
            {vendor.contracts.map((contract) => (
              <li key={contract.id} className="flex flex-wrap items-center gap-2 px-4 py-2 text-label">
                <Link href={`/users/it-assets/contracts/${contract.id}`} className="link font-mono">
                  {contract.contractNo}
                </Link>
                <span>{CONTRACT_KIND_LABEL[contract.kind as keyof typeof CONTRACT_KIND_LABEL] ?? contract.kind}</span>
                <span className="text-ink-muted">
                  {formatDate(contract.startDate)} – {formatDate(contract.endDate)} · {contract.assetCount} asset{contract.assetCount === 1 ? "" : "s"}
                </span>
                {money && contract.cost !== null && <span className="ml-auto tabular-nums">{inr(contract.cost)}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="space-y-2" aria-label="Maintenance">
        <h2 className="text-body font-semibold">Maintenance</h2>
        {vendor.maintenance.length === 0 ? (
          <EmptyState title="No maintenance records" />
        ) : (
          <ul className="card divide-y divide-line">
            {vendor.maintenance.map((record) => (
              <li key={record.id} className="flex flex-wrap items-center gap-2 px-4 py-2 text-label">
                <Link href={`/users/it-assets/maintenance/${record.id}`} className="link font-mono">
                  {record.maintNo}
                </Link>
                <span className="font-mono">{record.assetTag}</span>
                <span className="text-ink-muted">{record.assetName}</span>
                <Badge>{MAINTENANCE_STATUS_LABEL[record.status] ?? record.status}</Badge>
                <span className="text-ink-muted">{formatDate(record.createdAt)}</span>
                {money && record.cost !== null && <span className="ml-auto tabular-nums">{inr(record.cost)}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="space-y-2" aria-label="Licences">
        <h2 className="text-body font-semibold">Licences and subscriptions</h2>
        {vendor.licences.length === 0 ? (
          <EmptyState title="No licences" />
        ) : (
          <ul className="card divide-y divide-line">
            {vendor.licences.map((licence) => (
              <li key={licence.id} className="flex flex-wrap items-center gap-2 px-4 py-2 text-label">
                <Link href={`/users/it-assets/licences/${licence.id}`} className="link font-mono">
                  {licence.licenseNo}
                </Link>
                <span>{licence.name}</span>
                <span className="text-ink-muted">{licence.renewalDate ? `renews ${formatDate(licence.renewalDate)}` : ""}</span>
                {money && licence.cost !== null && <span className="ml-auto tabular-nums">{inr(licence.cost)}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
