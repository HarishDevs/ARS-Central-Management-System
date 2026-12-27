import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeftRight, ClipboardCheck, Pencil, Printer, RotateCcw, Trash2, UserPlus, Wrench } from "lucide-react";
import { PageHeader } from "@/features/shell/PageHeader";
import { NavOwner } from "@/features/shell/nav-owner";
import { Badge, Breadcrumbs, Card, EmptyState } from "@/features/ui/Display";
import { DetailsList } from "@/features/ui/DetailsList";
import { QrCode } from "@/features/work/forms/QrCode";
import { AssetStatusBadge, CONDITION_LABEL, Withheld, inr } from "@/features/assets/AssetParts";
import { DiscardDraftForm, DocumentUploadForm, StatusStepForm } from "@/features/assets/profile/ProfileForms";
import { manualSteps } from "@/features/assets/profile/steps";
import { assetPage } from "@/server/assets/context";
import { can } from "@/server/assets/permissions";
import { ALLOCATABLE } from "@/server/assets/lifecycle";
import { MANUAL_ACTIONS } from "@/server/assets/movements";
import { assetSchedule } from "@/server/assets/finance";
import { formatInr } from "@/server/assets/money";
import { assetMaintenance, viewableAsset } from "@/server/assets/profile";
import { DOC_PURPOSE_LABEL, isDocPurpose, listAssetDocuments } from "@/server/assets/documents";
import { listAllocations, listAssetEvents, type AssetDetail } from "@/lib/db/repositories/assets.repository";
import { appBaseUrl } from "@/lib/http/app-url";
import { formatDate, formatDateTime } from "@/lib/format/date";
import type { AssetActor } from "@/server/assets/context";

export const metadata: Metadata = { title: "Asset" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §9 "secure asset profile"): one asset. Opened only by IT
// staff (view_all) or when the asset is held by the viewer or someone in
// their reporting tree; anything else is the plain "not found". Values the
// viewer may not see (money, network details, purchase paperwork for
// non-staff) are removed on the server before the page is drawn.
const TABS = { details: "Details", history: "History", allocations: "Allocations", maintenance: "Maintenance", documents: "Documents", depreciation: "Depreciation" } as const;
type Tab = keyof typeof TABS;
const SAVED: Record<string, string> = { draft: "Draft saved.", submitted: "Asset registered: its Asset ID and QR code are ready.", saved: "Changes saved." };

function money(value: string | null, financial: boolean) {
  if (!financial) return <Withheld />;
  return value === null ? null : inr(value);
}

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { actor } = await assetPage();
  const { id } = await params;
  const query = await searchParams;
  if (!/^\d{1,10}$/.test(id)) notFound();
  const asset = await viewableAsset(Number(id), actor);
  if (!asset) notFound();
  const staff = can(actor, "view_all");
  const financial = can(actor, "view_financial");
  const tabs = (Object.keys(TABS) as Tab[]).filter((tab) => (staff ? tab !== "depreciation" || financial : tab === "details" || tab === "documents"));
  const tab: Tab = tabs.includes(query.tab as Tab) ? (query.tab as Tab) : "details";
  const title = asset.assetTag ?? "Draft asset";
  const qrText = `${appBaseUrl()}/users/it-assets/q/${asset.qrToken}`;
  const saved = query.saved ? SAVED[query.saved] : null;

  return (
    <>
      {/* The sidebar lights the list the asset belongs to, not the dashboard (its address is under /users/it-assets). */}
      <NavOwner href={staff ? "/users/it-assets/register" : "/users/it-assets/mine"} />
      <Breadcrumbs items={staff ? [{ href: "/users/it-assets", label: "IT Assets" }, { href: "/users/it-assets/register", label: "Asset register" }, { label: title }] : [{ href: "/users/it-assets/mine", label: "My assets" }, { label: title }]} />
      <PageHeader title={title} meta={asset.name} badge={<AssetStatusBadge status={asset.status} draft={asset.isDraft} />}>
        <Actions asset={asset} actor={actor} />
      </PageHeader>
      {saved && (
        <p role="status" className="mb-3 rounded-md bg-success-50 px-3 py-2 text-label text-success-600" data-testid="asset-saved">
          {saved}
        </p>
      )}
      {query.files && (
        <p role="alert" className="mb-3 rounded-md border border-danger-200 bg-danger-50 px-3 py-2 text-label text-danger-600">
          The asset was saved, but its files weren&apos;t added: {query.files.slice(0, 200)} Add them on the Documents tab.
        </p>
      )}

      <section aria-label="Summary" className="card mb-4 flex flex-col gap-4 px-4 py-4 sm:flex-row sm:items-start sm:justify-between" data-testid="asset-summary">
        <DetailsList
          className="flex-1"
          items={[
            { label: "Asset ID", value: <span className="font-mono">{asset.assetTag ?? "Given when registered"}</span> },
            { label: "Category", value: asset.categoryName },
            { label: "Condition", value: CONDITION_LABEL[asset.condition] ?? asset.condition },
            { label: "Held by", value: asset.custodianName ?? "Not allocated" },
            { label: "Department", value: asset.departmentName },
            { label: "Location", value: asset.locationName },
          ]}
        />
        {!asset.isDraft && (
          <figure className="flex shrink-0 flex-col items-center gap-1 self-center sm:self-start">
            <QrCode text={qrText} label={`QR code of ${title}`} size={132} />
            <figcaption className="text-caption text-ink-muted">Scan to open this asset</figcaption>
          </figure>
        )}
      </section>

      {!staff && (
        <div className="mb-4 flex flex-wrap gap-2">
          <Link href={`/users/it-assets/maintenance/new?asset=${asset.id}`} className="btn-secondary btn-compact" data-testid="report-problem">
            <Wrench aria-hidden="true" className="h-4 w-4" /> Report a problem
          </Link>
        </div>
      )}

      <nav aria-label="Asset sections" className="mb-4 flex gap-x-1 overflow-x-auto border-b border-line">
        {tabs.map((key) => (
          <Link key={key} href={`/users/it-assets/${asset.id}?tab=${key}`} scroll={false} aria-current={tab === key ? "page" : undefined} className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-label ${tab === key ? "border-primary-600 font-semibold text-primary-700" : "border-transparent text-ink-muted hover:text-ink"}`}>
            {TABS[key]}
          </Link>
        ))}
      </nav>

      {tab === "details" && <DetailsTab asset={asset} actor={actor} />}
      {tab === "history" && <HistoryTab assetId={asset.id} />}
      {tab === "allocations" && <AllocationsTab assetId={asset.id} />}
      {tab === "maintenance" && <MaintenanceTab assetId={asset.id} actor={actor} />}
      {tab === "documents" && <DocumentsTab assetId={asset.id} actor={actor} />}
      {tab === "depreciation" && financial && <DepreciationTab asset={asset} />}
    </>
  );
}

function Actions({ asset, actor }: { asset: AssetDetail; actor: AssetActor }) {
  const links: React.ReactNode[] = [];
  const link = (href: string, label: string, Icon: typeof Pencil, testId: string) =>
    links.push(
      <Link key={testId} href={href} className="btn-secondary btn-compact" data-testid={testId}>
        <Icon aria-hidden="true" className="h-4 w-4" /> {label}
      </Link>,
    );
  const registered = !asset.isDraft && asset.status !== "DISPOSED";
  if (registered && can(actor, "move")) {
    if (ALLOCATABLE.includes(asset.status)) link(`/users/it-assets/movements?allocate=${asset.id}`, "Allocate", UserPlus, "asset-allocate");
    if (asset.custodianUserId !== null) {
      link(`/users/it-assets/movements?transfer=${asset.id}`, "Transfer", ArrowLeftRight, "asset-transfer");
      link(`/users/it-assets/movements?return=${asset.id}`, "Return", RotateCcw, "asset-return");
    }
    if (asset.status === "UNDER_INSPECTION" || asset.status === "RECEIVED") link(`/users/it-assets/movements?inspect=${asset.id}`, "Inspect", ClipboardCheck, "asset-inspect");
  }
  if (registered && can(actor, "maintenance")) link(`/users/it-assets/maintenance/new?asset=${asset.id}`, "Report a repair", Wrench, "asset-repair");
  if (registered && (can(actor, "retire") || can(actor, "dispose")) && ["AVAILABLE", "DAMAGED", "MISSING", "RETIRED"].includes(asset.status)) link(`/users/it-assets/disposals?asset=${asset.id}`, asset.status === "RETIRED" ? "Dispose" : "Retire / dispose", Trash2, "asset-dispose");
  if (asset.status !== "DISPOSED" && (can(actor, "register") || can(actor, "depreciation"))) link(`/users/it-assets/${asset.id}/edit`, can(actor, "register") ? "Edit" : "Edit financials", Pencil, "asset-edit");
  if (!asset.isDraft && can(actor, "register")) link(`/users/it-assets/labels?ids=${asset.id}`, "Print label", Printer, "asset-label");
  return (
    <>
      {links}
      {asset.isDraft && can(actor, "register") && <DiscardDraftForm assetId={asset.id} />}
    </>
  );
}

function DetailsTab({ asset, actor }: { asset: AssetDetail; actor: AssetActor }) {
  const staff = can(actor, "view_all");
  const financial = can(actor, "view_financial");
  const infra = can(actor, "view_infra");
  const specs = asset.categorySpecFields.filter((field) => asset.specs[field.key]);
  const extraSpecs = Object.entries(asset.specs).filter(([key]) => !asset.categorySpecFields.some((field) => field.key === key));
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Basic information" bodyClassName="p-5">
        <DetailsList
          items={[
            { label: "Name", value: asset.name },
            { label: "Brand / model", value: [asset.brandName, asset.modelName].filter(Boolean).join(" ") },
            { label: "Serial number", value: asset.serialNo && <span className="font-mono">{asset.serialNo}</span> },
            { label: "Part number", value: asset.partNo },
            { label: "Fitted to", value: asset.parentAssetId && (staff ? <Link href={`/users/it-assets/${asset.parentAssetId}`} className="link font-mono">{asset.parentAssetTag ?? "Draft"}</Link> : asset.parentAssetTag) },
            { label: "Description", value: asset.description, wide: true },
          ]}
        />
      </Card>
      <Card title="Specifications" bodyClassName="p-5">
        <DetailsList
          items={[
            ...specs.map((field) => ({ label: field.label, value: asset.specs[field.key] })),
            ...extraSpecs.map(([key, value]) => ({ label: key, value })),
            { label: "Operating system", value: asset.operatingSystem },
            ...(infra
              ? [
                  { label: "Hostname", value: asset.hostname },
                  { label: "MAC address", value: asset.macAddress && <span className="font-mono">{asset.macAddress}</span> },
                  { label: "IP address", value: asset.ipAddress && <span className="font-mono">{asset.ipAddress}</span> },
                ]
              : []),
          ]}
        />
      </Card>
      <Card title="Warranty" bodyClassName="p-5">
        <DetailsList
          items={[
            { label: "Starts", value: asset.warrantyStart && formatDate(asset.warrantyStart) },
            { label: "Ends", value: asset.warrantyEnd && formatDate(asset.warrantyEnd) },
            { label: "Terms", value: asset.warrantyTerms, wide: true },
          ]}
        />
      </Card>
      {staff && (
        <Card title="Purchase" bodyClassName="p-5">
          <DetailsList
            items={[
              { label: "Vendor", value: asset.vendorName },
              { label: "PO number", value: asset.poNumber },
              { label: "Invoice number", value: asset.invoiceNo },
              { label: "Invoice date", value: asset.invoiceDate && formatDate(asset.invoiceDate) },
              { label: "Purchase date", value: asset.purchaseDate && formatDate(asset.purchaseDate) },
              { label: "Purchase cost", value: money(asset.purchaseCost, financial) },
              { label: "Capitalised cost", value: money(asset.capitalizedCost, financial) },
            ]}
          />
        </Card>
      )}
      {financial && (
        <Card title="Book value" bodyClassName="p-5">
          <DetailsList
            items={[
              { label: "Method", value: asset.depMethod === "NONE" ? "No depreciation" : asset.depMethod === "WDV" ? `Written down value${asset.wdvRatePercent ? ` (${asset.wdvRatePercent}% a year)` : ""}` : `Straight line${asset.usefulLifeMonths ? ` (${asset.usefulLifeMonths} months)` : ""}` },
              { label: "Depreciation starts", value: asset.depStartDate && formatDate(asset.depStartDate) },
              { label: "Residual value", value: money(asset.residualValue, true) },
              { label: "Accumulated depreciation", value: money(asset.accumulatedDep, true) },
              { label: "Net book value", value: money(asset.bookValue, true) },
              { label: "Opening accumulated", value: asset.openingAccumulatedDep && asset.openingAccumulatedDep !== "0.00" ? `${inr(asset.openingAccumulatedDep)}${asset.openingAsOf ? ` as of ${formatDate(asset.openingAsOf)}` : ""}` : null },
              ...(asset.disposalValue !== null ? [{ label: "Disposal value", value: inr(asset.disposalValue) }] : []),
            ]}
          />
        </Card>
      )}
      {staff && (
        <Card title="Record" bodyClassName="p-5">
          <DetailsList
            items={[
              { label: "Registered by", value: asset.createdByName },
              { label: "Created", value: formatDateTime(asset.createdAt) },
              { label: "Last changed", value: formatDateTime(asset.updatedAt) },
              { label: "Location verified", value: asset.locationVerified ? "Yes" : <Badge tone="warning">Not verified (imported)</Badge> },
              { label: "Notes", value: asset.notes, wide: true },
            ]}
          />
        </Card>
      )}
      {staff && can(actor, "move") && !asset.isDraft && asset.status !== "DISPOSED" && (
        <Card title="Status step" className="lg:col-span-2" bodyClassName="p-5">
          <StatusStepForm assetId={asset.id} steps={manualSteps(asset.status, MANUAL_ACTIONS)} />
        </Card>
      )}
    </div>
  );
}

async function HistoryTab({ assetId }: { assetId: number }) {
  const events = await listAssetEvents(assetId);
  if (!events.length) return <EmptyState title="No history yet" />;
  return (
    <ol className="card divide-y divide-line" data-testid="asset-history">
      {events.map((event) => (
        <li key={event.id} className="flex flex-col gap-0.5 px-4 py-3 sm:flex-row sm:items-baseline sm:gap-4">
          <time className="shrink-0 text-caption text-ink-muted tabular-nums sm:w-44" dateTime={event.at.toISOString()}>
            {formatDateTime(event.at)}
          </time>
          <div className="min-w-0">
            <p className="text-label">
              {event.summary}
              {event.toStatus && event.fromStatus !== event.toStatus && (
                <span className="ml-2 inline-flex">
                  <AssetStatusBadge status={event.toStatus} />
                </span>
              )}
            </p>
            <p className="text-caption text-ink-muted">{event.actorName ?? "System"}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

async function AllocationsTab({ assetId }: { assetId: number }) {
  const rows = await listAllocations({ assetId });
  if (!rows.length) return <EmptyState title="Never allocated" body="Allocations, with their handover documents, appear here." />;
  return (
    <div className="card table-cards overflow-x-auto">
      <table className="data-table" data-testid="asset-allocations">
        <caption className="sr-only">Allocations</caption>
        <thead>
          <tr>
            <th scope="col">Held by</th>
            <th scope="col">From</th>
            <th scope="col">To</th>
            <th scope="col">Handover</th>
            <th scope="col">Acknowledged</th>
            <th scope="col">Department / location</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td data-label="Held by" data-card-title className="font-medium">{row.userName}</td>
              <td data-label="From" className="text-label">{formatDateTime(row.startAt)}</td>
              <td data-label="To" className="text-label">{row.endAt ? `${formatDateTime(row.endAt)}${row.endReason ? ` (${row.endReason.toLowerCase().replace(/_/g, " ")})` : ""}` : <Badge tone="info">Current</Badge>}</td>
              <td data-label="Handover" className="text-label">
                {row.handoverId ? (
                  <a href={`/api/it-assets/handover/${row.handoverId}`} className="link font-mono" target="_blank" rel="noopener">
                    {row.handoverNo}
                  </a>
                ) : (
                  "—"
                )}
              </td>
              <td data-label="Acknowledged" className="text-label">{row.acknowledgedAt ? formatDateTime(row.acknowledgedAt) : <Badge tone="warning">Waiting</Badge>}</td>
              <td data-label="Department / location" className="text-label">{[row.departmentName, row.locationName].filter(Boolean).join(" · ") || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

async function MaintenanceTab({ assetId, actor }: { assetId: number; actor: AssetActor }) {
  const rows = await assetMaintenance(assetId, actor);
  const financial = can(actor, "view_financial");
  if (!rows.length) return <EmptyState title="No maintenance records" body="Repairs and servicing of this asset appear here." />;
  return (
    <div className="card table-cards overflow-x-auto">
      <table className="data-table" data-testid="asset-maintenance">
        <caption className="sr-only">Maintenance</caption>
        <thead>
          <tr>
            <th scope="col">Number</th>
            <th scope="col">Complaint</th>
            <th scope="col">Status</th>
            <th scope="col">Opened</th>
            <th scope="col">Closed</th>
            {financial && <th scope="col" className="text-right">Cost</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td data-label="Number">
                <Link href={`/users/it-assets/maintenance/${row.id}`} className="link font-mono">
                  {row.maintNo}
                </Link>
              </td>
              <td data-label="Complaint" data-card-title className="text-label">
                {row.complaint}
                <span className="block text-caption text-ink-muted">{[row.kind.toLowerCase(), row.technician, row.vendorName].filter(Boolean).join(" · ")}</span>
              </td>
              <td data-label="Status">
                <Badge tone={row.status === "CLOSED" ? "success" : row.status === "CANCELLED" ? "neutral" : "warning"}>{row.status.replace(/_/g, " ").toLowerCase()}</Badge>
              </td>
              <td data-label="Opened" className="text-label">{formatDate(row.createdAt)}</td>
              <td data-label="Closed" className="text-label">{row.closedAt ? formatDate(row.closedAt) : "—"}</td>
              {financial && <td data-label="Cost" className="text-right text-label tabular-nums">{inr(row.cost)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

async function DocumentsTab({ assetId, actor }: { assetId: number; actor: AssetActor }) {
  const { files, withheld } = await listAssetDocuments(assetId, actor);
  return (
    <div className="space-y-4">
      {files.length === 0 ? (
        <EmptyState title="No documents" body={withheld ? undefined : "Invoices, photos and warranty cards of this asset appear here."} />
      ) : (
        <ul className="card divide-y divide-line" data-testid="asset-documents">
          {files.map((file) => (
            <li key={file.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div className="min-w-0">
                <a href={`/api/files/${file.id}${/^(image\/|application\/pdf)/.test(file.contentType) ? "?view=1" : ""}`} className="link break-all" target="_blank" rel="noopener">
                  {file.name}
                </a>
                <p className="text-caption text-ink-muted">
                  {isDocPurpose(file.purpose) ? DOC_PURPOSE_LABEL[file.purpose] : "Document"} · {file.uploadedByName} · {formatDateTime(file.createdAt)}
                </p>
              </div>
              <a href={`/api/files/${file.id}`} className="btn-secondary btn-compact" aria-label={`Download ${file.name}`}>
                Download
              </a>
            </li>
          ))}
        </ul>
      )}
      {withheld > 0 && (
        <p className="text-label text-ink-muted" data-testid="documents-withheld">
          {withheld} invoice{withheld === 1 ? "" : "s"} on this asset {withheld === 1 ? "is" : "are"} visible to finance viewers only.
        </p>
      )}
      {can(actor, "register") && (
        <Card title="Add documents" bodyClassName="p-5">
          <DocumentUploadForm assetId={assetId} />
        </Card>
      )}
    </div>
  );
}

async function DepreciationTab({ asset }: { asset: AssetDetail }) {
  const schedule = await assetSchedule(asset.id);
  if (!schedule.params) return <EmptyState title="No depreciation schedule" body={asset.depMethod === "NONE" ? "This asset isn't depreciated." : "Add the capitalised cost and the depreciation start date (Edit) to see the schedule."} />;
  return (
    <div className="space-y-4">
      <Card title="Annual forecast">
        <div className="table-cards overflow-x-auto">
          <table className="data-table" data-testid="dep-annual">
            <caption className="sr-only">Annual depreciation forecast</caption>
            <thead>
              <tr>
                <th scope="col">Financial year</th>
                <th scope="col" className="text-right">Opening</th>
                <th scope="col" className="text-right">Depreciation</th>
                <th scope="col" className="text-right">Closing</th>
                <th scope="col" className="text-right">Accumulated</th>
              </tr>
            </thead>
            <tbody>
              {schedule.annual.map((row) => (
                <tr key={row.fy}>
                  <td data-label="Financial year" data-card-title>{row.fy}</td>
                  <td data-label="Opening" className="text-right tabular-nums">{formatInr(row.opening)}</td>
                  <td data-label="Depreciation" className="text-right tabular-nums">{formatInr(row.charge)}</td>
                  <td data-label="Closing" className="text-right tabular-nums">{formatInr(row.closing)}</td>
                  <td data-label="Accumulated" className="text-right tabular-nums">{formatInr(row.accumulated)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Card title="Posted (approved periods are locked)">
        {schedule.posted.length === 0 ? (
          <p className="p-5 text-label text-ink-muted">Nothing posted yet. Finance computes and approves each month under Depreciation.</p>
        ) : (
          <div className="table-cards overflow-x-auto">
            <table className="data-table" data-testid="dep-posted">
              <caption className="sr-only">Posted depreciation</caption>
              <thead>
                <tr>
                  <th scope="col">Month</th>
                  <th scope="col">Entry</th>
                  <th scope="col">Period</th>
                  <th scope="col" className="text-right">Charge</th>
                  <th scope="col" className="text-right">Closing</th>
                  <th scope="col" className="text-right">Accumulated</th>
                </tr>
              </thead>
              <tbody>
                {schedule.posted.map((row, index) => (
                  <tr key={`${row.month}-${row.kind}-${index}`}>
                    <td data-label="Month" data-card-title>{row.month}</td>
                    <td data-label="Entry" className="text-label">{row.kind.toLowerCase()}</td>
                    <td data-label="Period">
                      <Badge tone={row.status === "LOCKED" ? "success" : "neutral"}>{row.status.replace(/_/g, " ").toLowerCase()}</Badge>
                    </td>
                    <td data-label="Charge" className="text-right tabular-nums">{inr(row.charge)}</td>
                    <td data-label="Closing" className="text-right tabular-nums">{inr(row.closing)}</td>
                    <td data-label="Accumulated" className="text-right tabular-nums">{inr(row.accumulated)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <details className="card px-4 py-3">
        <summary className="cursor-pointer text-body font-semibold">Monthly forecast ({schedule.monthly.length} months)</summary>
        <div className="table-cards mt-3 overflow-x-auto">
          <table className="data-table" data-testid="dep-monthly">
            <caption className="sr-only">Monthly depreciation forecast</caption>
            <thead>
              <tr>
                <th scope="col">Month</th>
                <th scope="col" className="text-right">Days</th>
                <th scope="col" className="text-right">Opening</th>
                <th scope="col" className="text-right">Depreciation</th>
                <th scope="col" className="text-right">Closing</th>
              </tr>
            </thead>
            <tbody>
              {schedule.monthly.map((row) => (
                <tr key={row.month}>
                  <td data-label="Month" data-card-title>{row.month}</td>
                  <td data-label="Days" className="text-right tabular-nums">{row.daysInUse}</td>
                  <td data-label="Opening" className="text-right tabular-nums">{formatInr(row.opening)}</td>
                  <td data-label="Depreciation" className="text-right tabular-nums">{formatInr(row.charge)}</td>
                  <td data-label="Closing" className="text-right tabular-nums">{formatInr(row.closing)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
