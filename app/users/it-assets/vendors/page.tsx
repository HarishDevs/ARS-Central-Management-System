import type { Metadata } from "next";
import Link from "next/link";
import { ListPage, cellLabel } from "@/features/ui/ListPage";
import { Badge, EmptyState } from "@/features/ui/Display";
import { OpsForm, Reveal } from "@/features/assets/ops/OpsForm";
import { vendorFields } from "@/features/assets/ops/vendor-fields";
import { VENDOR_SERVICE_LABEL, VENDOR_SERVICES, type VendorService } from "@/features/assets/ops/rules";
import { assetPage } from "@/server/assets/context";
import { can } from "@/server/assets/permissions";
import { listVendors } from "@/server/assets/vendors";
import { saveVendorAction } from "@/app/users/it-assets/actions-ops";

export const metadata: Metadata = { title: "Vendors" };
export const dynamic = "force-dynamic";

// v1.128.0 (module 4): vendors for supply, repair, AMC, software and disposal.
// Seen by IT Assets staff (view_all); added and changed with manage_masters.
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { actor } = await assetPage("view_all");
  const params = await searchParams;
  const service = params.service && (VENDOR_SERVICES as readonly string[]).includes(params.service) ? params.service : undefined;
  const showInactive = params.inactive === "1";
  const vendors = await listVendors(actor, { q: params.q?.slice(0, 80), service, showInactive });
  const edit = can(actor, "manage_masters");
  return (
    <ListPage
      title="Vendors"
      description="Suppliers, repairers, AMC providers, software resellers and disposal agents."
      meta={`${vendors.length} vendor${vendors.length === 1 ? "" : "s"}`}
      action={
        edit ? (
          <Reveal label="Add vendor" testId="add-vendor">
            <OpsForm action={saveVendorAction} fields={vendorFields(null)} submitLabel="Add vendor" resetOnSuccess testId="vendor-form" />
          </Reveal>
        ) : undefined
      }
      toolbar={
        <form className="mb-3 flex flex-wrap items-end gap-2" action="/users/it-assets/vendors">
          <label className="text-label">
            <span className="field-label">Service</span>
            <select name="service" defaultValue={service ?? ""} className="field-input">
              <option value="">Any service</option>
              {VENDOR_SERVICES.map((value) => (
                <option key={value} value={value}>
                  {VENDOR_SERVICE_LABEL[value]}
                </option>
              ))}
            </select>
          </label>
          <label className="text-label">
            <span className="field-label">Search</span>
            <input name="q" defaultValue={params.q ?? ""} className="field-input" maxLength={80} placeholder="Code, name, GSTIN" />
          </label>
          <label className="flex items-center gap-2 text-label">
            <input type="checkbox" name="inactive" value="1" defaultChecked={showInactive} className="h-5 w-5" /> Show inactive
          </label>
          <button type="submit" className="btn-secondary btn-compact">
            Show
          </button>
        </form>
      }
    >
      {vendors.length === 0 ? (
        <EmptyState title="No vendors" body={edit ? "Add the vendors you buy from and send repairs to." : "No vendor matches."} />
      ) : (
        <div className="card overflow-x-auto">
          <table className="data-table" data-testid="vendor-list">
            <caption className="sr-only">Vendors</caption>
            <thead>
              <tr>
                <th scope="col">Vendor</th>
                <th scope="col">Services</th>
                <th scope="col">Contact</th>
                <th scope="col">GSTIN</th>
                <th scope="col" className="text-right">Assets</th>
                <th scope="col">State</th>
              </tr>
            </thead>
            <tbody>
              {vendors.map((vendor) => (
                <tr key={vendor.id}>
                  <td data-card-title {...cellLabel("Vendor")}>
                    <Link href={`/users/it-assets/vendors/${vendor.id}`} className="link">
                      {vendor.name}
                    </Link>{" "}
                    <span className="font-mono text-caption text-ink-muted">{vendor.code}</span>
                  </td>
                  <td {...cellLabel("Services")}>{vendor.services.map((value: VendorService) => VENDOR_SERVICE_LABEL[value]).join(", ") || "—"}</td>
                  <td {...cellLabel("Contact")}>{[vendor.contactName, vendor.phone, vendor.email].filter(Boolean).join(" · ") || "—"}</td>
                  <td {...cellLabel("GSTIN")} className="font-mono">
                    {vendor.gstin ?? "—"}
                  </td>
                  <td {...cellLabel("Assets")} className="text-right tabular-nums">
                    {vendor.assetCount}
                  </td>
                  <td {...cellLabel("State")}>{vendor.active ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </ListPage>
  );
}
