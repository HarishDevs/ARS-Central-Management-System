import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/features/shell/PageHeader";
import { Badge, Breadcrumbs } from "@/features/ui/Display";
import { AssetStatusBadge, inr, Withheld } from "@/features/assets/AssetParts";
import { OpsButton, OpsForm, Reveal } from "@/features/assets/ops/OpsForm";
import { opt } from "@/features/assets/ops/people";
import { MAINTENANCE_KIND_LABEL, MAINTENANCE_STATUS_LABEL, type MaintenanceKind } from "@/features/assets/ops/rules";
import { assetPage } from "@/server/assets/context";
import { can } from "@/server/assets/permissions";
import { getMaintenance } from "@/server/assets/maintenance";
import { vendorOptions } from "@/server/assets/vendors";
import { getAssetSettings } from "@/server/assets/core";
import { formatDate, formatDateTime } from "@/lib/format/date";
import { maintenanceStepAction } from "@/app/users/it-assets/actions-ops";

export const metadata: Metadata = { title: "Maintenance record" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §11): one maintenance record: start the repair (asset ->
// Under repair, its allocation stays open), record progress, close (asset ->
// Under inspection: IT inspects it from the inspection queue), cancel. The
// linked CMS ticket shows with its live status. Documents (invoices, photos)
// are kept on the asset's own page.
const TICKET_STATUS: Record<string, string> = { NEW: "New", ASSIGNED: "Assigned", IN_PROGRESS: "In progress", AWAITING_CONFIRMATION: "Awaiting confirmation", REOPENED: "Reopened", CLOSED: "Closed" };

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-caption text-ink-muted">{label}</dt>
      <dd className="text-body">{children}</dd>
    </div>
  );
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { actor } = await assetPage();
  const { id } = await params;
  if (!/^\d{1,10}$/.test(id)) notFound();
  const record = await getMaintenance(Number(id), actor);
  if (!record) notFound();
  const staff = can(actor, "maintenance");
  const money = can(actor, "view_financial");
  const live = record.status === "OPEN" || record.status === "IN_PROGRESS";
  const [vendors, settings] = staff && live ? await Promise.all([vendorOptions(), getAssetSettings()]) : [[], null];
  const values = { id: String(record.id) };
  return (
    <div className="space-y-4">
      <Breadcrumbs items={[{ href: "/users/it-assets", label: "IT Assets" }, { href: "/users/it-assets/maintenance", label: "Maintenance" }, { label: record.maintNo }]} />
      <PageHeader
        title={`${record.maintNo} · ${MAINTENANCE_KIND_LABEL[record.kind as MaintenanceKind] ?? record.kind}`}
        description={record.complaint}
        badge={
          <span className="flex flex-wrap gap-1">
            <Badge tone={record.status === "CLOSED" ? "success" : record.status === "CANCELLED" ? "neutral" : "warning"}>{MAINTENANCE_STATUS_LABEL[record.status] ?? record.status}</Badge>
            {record.overdue && <Badge tone="danger">Overdue</Badge>}
            {record.underWarranty && <Badge tone="info">Under warranty / AMC</Badge>}
          </span>
        }
      />
      <section className="card px-4 py-4" aria-label="Details">
        <dl className="grid gap-4 sm:grid-cols-3">
          <Item label="Asset">
            {staff || can(actor, "view_all") ? (
              <Link href={`/users/it-assets/${record.assetId}`} className="link font-mono">
                {record.assetTag}
              </Link>
            ) : (
              <span className="font-mono">{record.assetTag}</span>
            )}{" "}
            {record.assetName} <AssetStatusBadge status={record.assetStatus} />
          </Item>
          <Item label="Reported by">
            {record.reportedByName ?? "—"} · {formatDateTime(record.createdAt)}
          </Item>
          <Item label="CMS ticket">
            {record.ticketId ? (
              <>
                <Link href={`/users/tickets/${record.ticketId}`} className="link font-mono" data-testid="maintenance-ticket">
                  {record.ticketNo}
                </Link>{" "}
                <Badge tone="info">{TICKET_STATUS[record.ticketStatus ?? ""] ?? record.ticketStatus}</Badge>
              </>
            ) : (
              "None"
            )}
          </Item>
          <Item label="Vendor">{record.vendorName ?? "In-house"}</Item>
          <Item label="Technician">{record.technician ?? "—"}</Item>
          <Item label="Scheduled / due">
            {record.scheduledOn ? formatDate(record.scheduledOn) : "—"} / {record.dueOn ? formatDate(record.dueOn) : "—"}
          </Item>
          <Item label="Started">{record.startedAt ? formatDateTime(record.startedAt) : "—"}</Item>
          <Item label="Closed">{record.closedAt ? formatDateTime(record.closedAt) : "—"}</Item>
          <Item label="Downtime">{record.downtimeHours ? `${record.downtimeHours} h` : "—"}</Item>
          <Item label="Parts">{record.parts ?? "—"}</Item>
          {money && <Item label="Cost">{record.cost === null ? <Withheld /> : inr(record.cost)}</Item>}
          <Item label="Resolution">{record.resolution ?? "—"}</Item>
        </dl>
        {staff && (
          <p className="mt-3 text-caption text-ink-muted">
            Invoices and photos of the repair: add them to the asset&apos;s documents on its{" "}
            <Link href={`/users/it-assets/${record.assetId}`} className="link">
              page
            </Link>
            .
          </p>
        )}
      </section>
      {staff && live && (
        <section className="space-y-3" aria-label="Actions">
          <div className="flex flex-wrap items-start gap-2">
            {record.status === "OPEN" && <OpsButton action={maintenanceStepAction} values={{ ...values, step: "start" }} label="Start repair" secondary={false} confirm="The asset moves to Under repair. If it is allocated, it stays with its holder in the register." confirmTitle="Start the repair?" testId="maintenance-start" />}
            {!record.ticketId && settings?.maintenanceTicketTypeId && <OpsButton action={maintenanceStepAction} values={{ ...values, step: "ticket" }} label="Raise the CMS ticket" />}
          </div>
          <Reveal label="Record progress" testId="maintenance-progress">
            <OpsForm
              action={maintenanceStepAction}
              submitLabel="Save progress"
              fields={[
                { kind: "hidden", name: "id", value: String(record.id) },
                { kind: "hidden", name: "step", value: "update" },
                { kind: "select", name: "vendorId", label: "Vendor", value: record.vendorId ? String(record.vendorId) : "", empty: "No vendor (in-house)", options: opt(vendors) },
                { kind: "text", name: "technician", label: "Technician", value: record.technician ?? "", optional: true, maxLength: 150 },
                { kind: "date", name: "scheduledOn", label: "Scheduled on", value: record.scheduledOn ?? "", optional: true },
                { kind: "date", name: "dueOn", label: "Due by", value: record.dueOn ?? "", optional: true },
                { kind: "textarea", name: "parts", label: "Parts", value: record.parts ?? "", optional: true, maxLength: 1000 },
                { kind: "number", name: "downtimeHours", label: "Downtime (hours)", value: record.downtimeHours ?? "", optional: true },
                ...(money ? [{ kind: "number" as const, name: "cost", label: "Cost (₹)", value: record.cost ?? "", optional: true }] : []),
              ]}
            />
          </Reveal>
          <Reveal label="Close the record" testId="maintenance-close-open">
            <OpsForm
              action={maintenanceStepAction}
              submitLabel="Close record"
              testId="maintenance-close"
              fields={[
                { kind: "hidden", name: "id", value: String(record.id) },
                { kind: "hidden", name: "step", value: "close" },
                { kind: "textarea", name: "resolution", label: "What was done", maxLength: 2000, wide: true },
                { kind: "textarea", name: "parts", label: "Parts", value: record.parts ?? "", optional: true, maxLength: 1000 },
                { kind: "number", name: "downtimeHours", label: "Downtime (hours)", value: record.downtimeHours ?? "", optional: true },
                ...(money ? [{ kind: "number" as const, name: "cost", label: "Cost (₹)", value: record.cost ?? "", optional: true }] : []),
                ...(record.assetStatus === "UNDER_REPAIR" ? [{ kind: "note" as const, text: "The asset moves to Under inspection. Inspect it from the inspection queue to make it available (or back with its holder)." }] : []),
              ]}
            />
          </Reveal>
          <Reveal label="Cancel the record">
            <OpsForm
              action={maintenanceStepAction}
              submitLabel="Cancel record"
              danger
              confirm="The record is cancelled. If the asset is under repair only for this record, it moves to Under inspection."
              fields={[
                { kind: "hidden", name: "id", value: String(record.id) },
                { kind: "hidden", name: "step", value: "cancel" },
                { kind: "textarea", name: "reason", label: "Why", maxLength: 500, wide: true },
              ]}
            />
          </Reveal>
        </section>
      )}
    </div>
  );
}
