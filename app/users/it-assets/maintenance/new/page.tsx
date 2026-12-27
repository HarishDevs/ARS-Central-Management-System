import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "@/features/shell/PageHeader";
import { Breadcrumbs } from "@/features/ui/Display";
import { AssetStatusBadge } from "@/features/assets/AssetParts";
import { OpsForm, type OpsField } from "@/features/assets/ops/OpsForm";
import { opt } from "@/features/assets/ops/people";
import { MAINTENANCE_KIND_LABEL, MAINTENANCE_KINDS } from "@/features/assets/ops/rules";
import { assetPage } from "@/server/assets/context";
import { can } from "@/server/assets/permissions";
import { assetIdByTag, maintenanceTarget } from "@/server/assets/maintenance";
import { vendorOptions } from "@/server/assets/vendors";
import { getAssetSettings } from "@/server/assets/core";
import { openMaintenanceAction } from "@/app/users/it-assets/actions-ops";

export const metadata: Metadata = { title: "New maintenance record" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §11): open a maintenance record (staff), or report a
// problem on one of your assets (anyone; IT is told and takes it from there).
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { actor } = await assetPage();
  const params = await searchParams;
  const staff = can(actor, "maintenance");
  let assetId = params.asset && /^\d{1,10}$/.test(params.asset) ? Number(params.asset) : null;
  if (!assetId && params.tag && staff) assetId = await assetIdByTag(params.tag);
  if (!assetId && !staff) notFound();
  const target = assetId ? await maintenanceTarget(assetId, actor) : null;
  if (assetId && !target && !staff) notFound();
  const [vendors, settings] = staff ? await Promise.all([vendorOptions(), getAssetSettings()]) : [[], null];
  const title = staff ? "New maintenance record" : "Report a problem";
  const fields: OpsField[] = target
    ? staff
      ? [
          { kind: "hidden", name: "assetId", value: String(target.id) },
          { kind: "select", name: "kind", label: "Kind", value: "REPAIR", options: MAINTENANCE_KINDS.map((value) => ({ value, label: MAINTENANCE_KIND_LABEL[value] })) },
          { kind: "select", name: "vendorId", label: "Vendor", optional: true, empty: "No vendor (in-house)", options: opt(vendors) },
          { kind: "textarea", name: "complaint", label: "Problem or work to do", maxLength: 2000, wide: true },
          { kind: "text", name: "technician", label: "Technician", optional: true, maxLength: 120 },
          { kind: "date", name: "scheduledOn", label: "Scheduled on", optional: true },
          { kind: "date", name: "dueOn", label: "Due by", optional: true, hint: `Without a due date a record counts as overdue after ${settings?.maintenanceOverdueDays ?? 7} days.` },
          { kind: "checkbox", name: "sendForRepair", label: "Send for repair now", hint: "Moves the asset to Under repair. An allocated asset stays with its holder in the register.", wide: true },
          ...(settings?.maintenanceTicketTypeId ? [{ kind: "note", text: "A CMS ticket is raised for this record and linked to it." } as OpsField] : []),
        ]
      : [
          { kind: "hidden", name: "assetId", value: String(target.id) },
          { kind: "textarea", name: "complaint", label: "What is wrong?", maxLength: 2000, wide: true, hint: "Say what happens and since when. IT Assets staff will contact you." },
        ]
    : [];
  return (
    <div className="space-y-4">
      <Breadcrumbs items={[{ href: "/users/it-assets", label: "IT Assets" }, { href: "/users/it-assets/maintenance", label: "Maintenance" }, { label: title }]} />
      <PageHeader title={title} description={target ? `${target.assetTag ?? ""} · ${target.name}${target.custodianName ? ` · with ${target.custodianName}` : ""}` : "Enter the Asset ID printed on the label."} badge={target ? <AssetStatusBadge status={target.status} /> : undefined} />
      {!target ? (
        <form className="card flex flex-wrap items-end gap-2 px-4 py-4" action="/users/it-assets/maintenance/new">
          <label className="text-label">
            <span className="field-label">Asset ID</span>
            <input name="tag" defaultValue={params.tag ?? ""} className="field-input font-mono" maxLength={40} required data-testid="maintenance-tag" />
          </label>
          <button type="submit" className="btn-primary btn-compact">
            Find asset
          </button>
          {params.tag && <p className="w-full text-label text-danger-600" role="alert">No asset has this Asset ID.</p>}
        </form>
      ) : (
        <div className="card px-4 py-4">
          <OpsForm action={openMaintenanceAction} fields={fields} submitLabel={staff ? "Open record" : "Report problem"} testId="maintenance-form" />
        </div>
      )}
    </div>
  );
}
