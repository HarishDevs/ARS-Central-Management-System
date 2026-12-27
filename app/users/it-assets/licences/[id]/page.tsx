import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/features/shell/PageHeader";
import { Badge, Breadcrumbs, EmptyState } from "@/features/ui/Display";
import { inr } from "@/features/assets/AssetParts";
import { OpsButton, OpsForm, Reveal } from "@/features/assets/ops/OpsForm";
import { licenceFields } from "@/features/assets/ops/licence-fields";
import { opt, personChoices } from "@/features/assets/ops/people";
import { BILLING_LABEL, LICENSE_TYPE_LABEL, seatsFree } from "@/features/assets/ops/rules";
import { assetPage } from "@/server/assets/context";
import { can } from "@/server/assets/permissions";
import { getLicence } from "@/server/assets/licences";
import { vendorOptions } from "@/server/assets/vendors";
import { listDepartmentsBasic } from "@/lib/db/repositories/assets.repository";
import { formatDate, formatDateTime } from "@/lib/format/date";
import { saveLicenceAction, seatAction } from "@/app/users/it-assets/actions-ops";

export const metadata: Metadata = { title: "Licence" };
export const dynamic = "force-dynamic";

// v1.128.0 (modules 21, 22): a licence or subscription, its seats (to a
// person or to an asset), release, and edit. Seats can't go over the count.
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { actor } = await assetPage("view_all");
  const { id } = await params;
  if (!/^\d{1,10}$/.test(id)) notFound();
  const licence = await getLicence(Number(id), actor);
  if (!licence) notFound();
  const edit = can(actor, "licences");
  const money = can(actor, "view_financial");
  const [vendors, departments, people] = edit ? await Promise.all([vendorOptions(), listDepartmentsBasic(), personChoices()]) : [[], [], []];
  const open = licence.seatsList.filter((seat) => !seat.releasedAt);
  const free = seatsFree(licence.seats, licence.used);
  return (
    <div className="space-y-4">
      <Breadcrumbs items={[{ href: "/users/it-assets", label: "IT Assets" }, { href: "/users/it-assets/licences", label: "Software licences" }, { label: licence.licenseNo }]} />
      <PageHeader
        title={licence.name}
        description={[licence.licenseNo, licence.publisher, licence.vendorName, LICENSE_TYPE_LABEL[licence.licenseType as keyof typeof LICENSE_TYPE_LABEL], BILLING_LABEL[licence.billingCycle as keyof typeof BILLING_LABEL], licence.renewalDate ? `renews ${formatDate(licence.renewalDate)}${licence.autoRenew ? " (automatic)" : ""}` : null, money && licence.cost !== null ? inr(licence.cost) : null].filter(Boolean).join(" · ")}
        badge={
          <span className="flex flex-wrap gap-1">
            <Badge tone={licence.status === "ACTIVE" ? "success" : "neutral"}>{licence.status.charAt(0) + licence.status.slice(1).toLowerCase()}</Badge>
            {licence.renewingSoon && <Badge tone="warning">Renewing soon</Badge>}
          </span>
        }
      />
      <p className="card px-4 py-3 text-body" data-testid="seat-count">
        {licence.used} of {licence.seats} seat{licence.seats === 1 ? "" : "s"} in use · {free} free{licence.ownerName ? ` · owner ${licence.ownerName}` : ""}
        {licence.departmentName ? ` · ${licence.departmentName}` : ""}
      </p>
      {edit && (
        <div className="grid gap-3 lg:grid-cols-2">
          <Reveal label="Assign a seat" testId="assign-seat">
            {free === 0 ? (
              <p className="text-label text-ink-muted">Every seat is in use. Release one, or raise the seat count.</p>
            ) : (
              <div className="space-y-4">
                <OpsForm
                  action={seatAction}
                  submitLabel="Assign to person"
                  resetOnSuccess
                  columns={1}
                  testId="seat-person"
                  fields={[
                    { kind: "hidden", name: "licenceId", value: String(licence.id) },
                    { kind: "hidden", name: "targetKind", value: "user" },
                    { kind: "person", name: "userId", label: "Person", options: people },
                  ]}
                />
                <OpsForm
                  action={seatAction}
                  submitLabel="Assign to asset"
                  resetOnSuccess
                  secondary
                  columns={1}
                  fields={[
                    { kind: "hidden", name: "licenceId", value: String(licence.id) },
                    { kind: "hidden", name: "targetKind", value: "asset" },
                    { kind: "text", name: "assetTag", label: "Asset ID", mono: true, maxLength: 40, hint: "For a per-device licence." },
                  ]}
                />
              </div>
            )}
          </Reveal>
          <Reveal label="Edit">
            <OpsForm action={saveLicenceAction} fields={licenceFields(licence, { vendors: opt(vendors), departments: opt(departments.filter((d) => d.active || d.id === licence.departmentId)), people }, money)} submitLabel="Save" />
          </Reveal>
        </div>
      )}
      <section className="space-y-2" aria-label="Seats">
        <h2 className="text-body font-semibold">Seats in use</h2>
        {open.length === 0 ? (
          <EmptyState title="No seat is assigned" />
        ) : (
          <ul className="card divide-y divide-line" data-testid="seat-list">
            {open.map((seat) => (
              <li key={seat.id} className="flex flex-wrap items-center gap-2 px-4 py-2 text-label">
                {seat.userName ? (
                  <span className="font-medium">{seat.userName}</span>
                ) : (
                  <Link href={`/users/it-assets/${seat.assetId}`} className="link font-mono">
                    {seat.assetTag}
                  </Link>
                )}
                {seat.assetName && <span className="text-ink-muted">{seat.assetName}</span>}
                <span className="text-ink-muted">
                  since {formatDateTime(seat.assignedAt)}
                  {seat.assignedByName ? ` by ${seat.assignedByName}` : ""}
                </span>
                {edit && (
                  <span className="ml-auto">
                    <OpsButton action={seatAction} values={{ licenceId: String(licence.id), releaseId: String(seat.id) }} label="Release" confirm="The seat becomes free." />
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      {licence.seatsList.length > open.length && (
        <details className="card px-4 py-3">
          <summary className="cursor-pointer text-label font-medium">Earlier seats ({licence.seatsList.length - open.length})</summary>
          <ul className="mt-2 space-y-1 text-label text-ink-muted">
            {licence.seatsList
              .filter((seat) => seat.releasedAt)
              .map((seat) => (
                <li key={seat.id}>
                  {seat.userName ?? seat.assetTag} · {formatDate(seat.assignedAt)} – {seat.releasedAt ? formatDate(seat.releasedAt) : ""}
                </li>
              ))}
          </ul>
        </details>
      )}
    </div>
  );
}
