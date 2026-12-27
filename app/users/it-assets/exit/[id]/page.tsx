import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/features/shell/PageHeader";
import { Badge, Breadcrumbs, Card, EmptyState } from "@/features/ui/Display";
import { formatDate, formatDateTime } from "@/lib/format/date";
import { assetPage } from "@/server/assets/context";
import { can } from "@/server/assets/permissions";
import { getClearance } from "@/server/assets/exit";
import { AssetStatusBadge, CONDITION_LABEL } from "@/features/assets/AssetParts";
import { CancelExitForm, ClearExitForm, PrintButton, ReceiveAllForm, ReleaseSeatsForm } from "@/features/assets/movements/ExitForms";

export const metadata: Metadata = { title: "Exit clearance" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §8): one employee's exit clearance: what they hold, their
// licence seats, "Receive all" (IT), Clear (only when nothing is held),
// Cancel, and the printable clearance note once cleared.
const PRINT_CSS = `@media print {
  html:has(.exit-note-print) :is(header, aside, nav, .print\\:hidden) { display: none !important; }
  html:has(.exit-note-print) body { background: #fff !important; }
  .exit-note-print { color: #000; }
}`;

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { actor } = await assetPage("exit_clearance");
  const { id } = await params;
  if (!/^\d{1,10}$/.test(id)) notFound();
  const clearance = await getClearance(Number(id));
  if (!clearance) notFound();
  const open = clearance.status === "OPEN";
  const mayReceive = can(actor, "move");
  const blocked = clearance.holding.length || clearance.seats.length ? `Clearing is possible once they hold nothing (now ${clearance.holding.length} asset${clearance.holding.length === 1 ? "" : "s"} and ${clearance.seats.length} licence seat${clearance.seats.length === 1 ? "" : "s"}).` : null;
  return (
    <>
      <style>{PRINT_CSS}</style>
      <div className="print:hidden">
        <Breadcrumbs items={[{ href: "/users/it-assets", label: "IT Assets" }, { href: "/users/it-assets/exit", label: "Exit clearance" }, { label: clearance.personName }]} />
      </div>
      <PageHeader
        title={`Exit clearance: ${clearance.personName}`}
        meta={[`${clearance.personName} - ${clearance.loginId}`, clearance.departmentName, clearance.lastWorkingDay ? `last working day ${formatDate(clearance.lastWorkingDay)}` : null].filter(Boolean).join(" · ")}
        badge={<Badge tone={open ? "warning" : clearance.status === "CLEARED" ? "success" : "neutral"}>{open ? "Open" : clearance.status === "CLEARED" ? "Cleared" : "Cancelled"}</Badge>}
      >
        {clearance.status === "CLEARED" && <PrintButton label="Print clearance note" />}
      </PageHeader>

      {clearance.status === "CLEARED" ? (
        <section className="exit-note-print card space-y-3 px-5 py-5" aria-labelledby="exit-note-title" data-testid="exit-clearance-note">
          <h2 id="exit-note-title" className="text-section">
            IT asset clearance note
          </h2>
          <p>
            This is to confirm that <strong>{clearance.personName}</strong> ({clearance.loginId}{clearance.departmentName ? `, ${clearance.departmentName}` : ""}) holds no IT assets or software licence seats of ARS as of {clearance.closedAt ? formatDate(clearance.closedAt) : "—"}.
          </p>
          <p className="text-label text-ink-muted">
            Clearance #{clearance.id} · started {formatDate(clearance.createdAt)} by {clearance.startedBy} · cleared {clearance.closedAt ? formatDateTime(clearance.closedAt) : "—"} by {clearance.closedBy ?? "—"}
          </p>
          {clearance.returned.length > 0 && (
            <div>
              <p className="font-medium">Received during the clearance</p>
              <ul className="list-disc pl-5 text-label">
                {clearance.returned.map((item) => (
                  <li key={`${item.assetId}-${String(item.returnedAt)}`}>
                    {item.assetTag ?? ""} {item.assetName} — {CONDITION_LABEL[item.condition] ?? item.condition}, {formatDate(item.returnedAt)}, received by {item.receivedBy}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="pt-8 text-label">IT signature: ______________________ &nbsp;&nbsp; HR signature: ______________________</p>
        </section>
      ) : null}

      <div className="mt-6 space-y-6 print:hidden">
        {clearance.note && (
          <Card title="Notes" id="exit-notes">
            <p className="whitespace-pre-line px-5 py-4 text-label">{clearance.note}</p>
          </Card>
        )}
        <Card title={`Assets held (${clearance.holding.length})`} id="exit-held">
          {clearance.holding.length === 0 ? (
            <p className="px-5 py-4 text-label text-ink-muted">Nothing is held.</p>
          ) : (
            <ul className="divide-y divide-line" data-testid="exit-held-list">
              {clearance.holding.map((row) => (
                <li key={row.allocationId} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
                  <span className="min-w-0">
                    <Link href={`/users/it-assets/${row.assetId}`} className="link font-medium">
                      {row.assetTag ? `${row.assetTag} · ${row.assetName}` : row.assetName}
                    </Link>
                    <span className="block text-caption text-ink-muted">
                      {row.categoryName} · since {formatDate(row.startAt)}
                    </span>
                  </span>
                  <AssetStatusBadge status={row.status} />
                </li>
              ))}
            </ul>
          )}
          {open && clearance.holding.length > 0 && (
            <div className="border-t border-line px-5 py-4">
              {mayReceive ? <ReceiveAllForm clearanceId={clearance.id} count={clearance.holding.length} /> : <p className="text-label text-ink-muted">IT receives the assets (IT Assets → Allocate, transfer, return, or this page for someone who can receive returns).</p>}
            </div>
          )}
        </Card>
        <Card title={`Licence seats (${clearance.seats.length})`} id="exit-seats">
          {clearance.seats.length === 0 ? (
            <p className="px-5 py-4 text-label text-ink-muted">No licence or subscription seat is assigned to them.</p>
          ) : (
            <>
              <ul className="divide-y divide-line">
                {clearance.seats.map((seat) => (
                  <li key={seat.id} className="px-5 py-3 text-label">
                    <span className="font-medium">{seat.licenseNo}</span> · {seat.name}
                  </li>
                ))}
              </ul>
              {open && (
                <div className="border-t border-line px-5 py-4">
                  <ReleaseSeatsForm clearanceId={clearance.id} />
                </div>
              )}
            </>
          )}
        </Card>
        {clearance.returned.length > 0 && clearance.status !== "CLEARED" && (
          <Card title="Received so far" id="exit-returned">
            <ul className="divide-y divide-line">
              {clearance.returned.map((item) => (
                <li key={`${item.assetId}-${String(item.returnedAt)}`} className="px-5 py-3 text-label">
                  {item.assetTag ?? item.assetName} · {CONDITION_LABEL[item.condition] ?? item.condition} · {formatDateTime(item.returnedAt)} · {item.receivedBy}
                  {item.inspection ? ` · inspected: ${item.inspection.replace("_", " ").toLowerCase()}` : " · waiting for inspection"}
                </li>
              ))}
            </ul>
          </Card>
        )}
        {open ? (
          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="Clear" id="exit-clear">
              <div className="px-5 py-4">
                <ClearExitForm clearanceId={clearance.id} blocked={blocked} />
              </div>
            </Card>
            <Card title="Cancel" id="exit-cancel">
              <div className="px-5 py-4">
                <CancelExitForm clearanceId={clearance.id} />
              </div>
            </Card>
          </div>
        ) : clearance.status === "CANCELLED" ? (
          <EmptyState title="Cancelled" body={`Closed ${clearance.closedAt ? formatDate(clearance.closedAt) : ""} by ${clearance.closedBy ?? "—"}.`} />
        ) : null}
      </div>
    </>
  );
}
