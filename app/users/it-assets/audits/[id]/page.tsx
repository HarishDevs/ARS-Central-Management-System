import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Download, ScanLine } from "lucide-react";
import { PageHeader } from "@/features/shell/PageHeader";
import { Badge, Breadcrumbs, Card, EmptyState, Progress } from "@/features/ui/Display";
import { cellLabel } from "@/features/ui/ListPage";
import { ApproveReconciliationForm, CancelAuditForm, ResolveItemForm, StartAuditForm, SubmitAuditForm } from "@/features/assets/audit/AuditForms";
import { CONDITION_LABEL } from "@/features/assets/AssetParts";
import { assetPage } from "@/server/assets/context";
import { can } from "@/server/assets/permissions";
import { AUDIT_STATUS_LABEL, RESOLUTION_LABEL, RESULT_LABEL, auditCounts, canScanAudit, canSeeAudit, getAudit, listAuditItems, type AuditResultCode } from "@/server/assets/audits";
import { canExport } from "@/server/settings/features";
import { formatDate, formatDateTime } from "@/lib/format/date";

export const metadata: Metadata = { title: "Audit" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §12, modules 16-17): one audit: auditors, progress, the
// expected list and what was found, discrepancies and their reconciliation,
// the audit report (counts) and its export. Staff or the audit's auditors only.
const RESULT_TONE: Record<AuditResultCode, "neutral" | "success" | "warning" | "danger" | "info"> = { PENDING: "neutral", VERIFIED: "success", MISMATCH: "warning", MISSING: "danger", UNEXPECTED: "info" };
const FILTERS: { key: string; label: string }[] = [
  { key: "", label: "All" },
  { key: "DISCREPANCY", label: "Discrepancies" },
  { key: "PENDING", label: "Not scanned" },
  { key: "VERIFIED", label: "Verified" },
  { key: "MISMATCH", label: "Mismatch" },
  { key: "MISSING", label: "Missing" },
  { key: "UNEXPECTED", label: "Not expected" },
];

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { actor } = await assetPage();
  const { id } = await params;
  const query = await searchParams;
  if (!/^\d{1,10}$/.test(id)) notFound();
  const auditId = Number(id);
  if (!(await canSeeAudit(auditId, actor))) notFound();
  const audit = await getAudit(auditId);
  if (!audit) notFound();
  const filter = FILTERS.some((item) => item.key === query.result) ? (query.result ?? "") : "";
  const [counts, items, scanner, exportable] = await Promise.all([auditCounts(auditId), listAuditItems(auditId, { result: filter || null }), canScanAudit(auditId, actor), canExport(actor)]);
  const manage = can(actor, "audit_manage");
  const reconcile = can(actor, "audit_reconcile") && audit.status === "SUBMITTED";
  const scannedCount = counts.verified + counts.mismatch + counts.unexpected;
  const reportHref = (format: string) => `/api/it-assets/reports/audit?audit=${audit.id}&format=${format}`;

  return (
    <>
      <Breadcrumbs items={[{ href: "/users/it-assets", label: "IT Assets" }, { href: "/users/it-assets/audits", label: "Physical audits" }, { label: audit.auditNo }]} />
      <PageHeader title={audit.auditNo} meta={audit.title} badge={<Badge tone={audit.status === "RECONCILED" ? "success" : audit.status === "SUBMITTED" ? "warning" : "info"}>{AUDIT_STATUS_LABEL[audit.status]}</Badge>}>
        {audit.status === "IN_PROGRESS" && scanner && (
          <Link href={`/users/it-assets/audits/${audit.id}/scan`} className="btn-primary btn-compact" data-testid="open-scan">
            <ScanLine aria-hidden="true" className="h-4 w-4" /> Scan assets
          </Link>
        )}
        {exportable && can(actor, "reports") && (
          <>
            <a href={reportHref("xlsx")} className="btn-secondary btn-compact" data-testid="audit-export-xlsx">
              <Download aria-hidden="true" className="h-4 w-4" /> Excel
            </a>
            <a href={reportHref("pdf")} className="btn-secondary btn-compact">
              PDF
            </a>
          </>
        )}
      </PageHeader>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Audit" className="lg:col-span-1" bodyClassName="space-y-2 p-5 text-label">
          <p>
            <span className="text-ink-muted">Where: </span>
            {audit.locationName ?? "Any location"} · {audit.departmentName ?? "any department"}
          </p>
          <p>
            <span className="text-ink-muted">Dates: </span>
            {formatDate(audit.startsOn)} – {formatDate(audit.dueOn)}
          </p>
          <p>
            <span className="text-ink-muted">Auditors: </span>
            {audit.auditors.map((person) => person.name).join(", ") || "—"}
          </p>
          <p>
            <span className="text-ink-muted">Created by: </span>
            {audit.createdByName ?? "—"}
          </p>
          {audit.submittedAt && (
            <p>
              <span className="text-ink-muted">Submitted: </span>
              {formatDateTime(audit.submittedAt)} by {audit.submittedByName ?? "—"}
            </p>
          )}
          {audit.reconciledAt && (
            <p>
              <span className="text-ink-muted">Reconciled: </span>
              {formatDateTime(audit.reconciledAt)} by {audit.reconciledByName ?? "—"}
            </p>
          )}
          {audit.reconcileNote && (
            <p>
              <span className="text-ink-muted">{audit.status === "CANCELLED" ? "Why cancelled: " : "Note: "}</span>
              {audit.reconcileNote}
            </p>
          )}
        </Card>
        <Card title="Audit report" className="lg:col-span-2" bodyClassName="space-y-4 p-5">
          <div className="space-y-1">
            <p className="text-label">
              {scannedCount} scanned of {counts.expected} expected
            </p>
            <Progress value={counts.expected - counts.pending - counts.missing} max={counts.expected} label="Expected assets scanned" />
          </div>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5" data-testid="audit-counts">
            {(
              [
                ["Verified", counts.verified, "VERIFIED"],
                ["Mismatch", counts.mismatch, "MISMATCH"],
                ["Missing", counts.missing, "MISSING"],
                ["Not expected", counts.unexpected, "UNEXPECTED"],
                ["Not scanned", counts.pending, "PENDING"],
              ] as const
            ).map(([labelText, value, key]) => (
              <div key={key} className="rounded-md border border-line p-3">
                <dt className="text-caption text-ink-muted">{labelText}</dt>
                <dd className="text-stat font-semibold" data-testid={`count-${key.toLowerCase()}`}>
                  {value}
                </dd>
              </div>
            ))}
          </dl>
          <div className="flex flex-wrap items-start gap-4">
            {audit.status === "PLANNED" && manage && <StartAuditForm auditId={audit.id} />}
            {audit.status === "IN_PROGRESS" && scanner && <SubmitAuditForm auditId={audit.id} pending={counts.pending} />}
          </div>
          {reconcile && <ApproveReconciliationForm auditId={audit.id} unresolved={counts.unresolved} />}
          {audit.status === "SUBMITTED" && !can(actor, "audit_reconcile") && <p className="text-label text-ink-muted">Waiting for the IT Assets admin to reconcile the discrepancies.</p>}
        </Card>
      </div>

      <section className="mt-6" aria-labelledby="items-title">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 id="items-title" className="text-section">
            Assets
          </h2>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
            {FILTERS.map((item) => (
              <Link key={item.key} href={item.key ? `/users/it-assets/audits/${audit.id}?result=${item.key}` : `/users/it-assets/audits/${audit.id}`} aria-current={filter === item.key ? "page" : undefined} className={`rounded-full border px-3 py-1 text-label ${filter === item.key ? "border-primary-600 bg-primary-50 text-primary-700" : "border-line text-ink-muted hover:bg-surface-muted"}`}>
                {item.label}
              </Link>
            ))}
          </div>
        </div>
        {items.length === 0 ? (
          <EmptyState title="No assets here" body={filter ? "Nothing matches this choice." : "No registered asset matches this audit's location and department."} />
        ) : (
          <div className="card table-cards overflow-x-auto">
            <table className="data-table" data-testid="audit-items">
              <caption className="sr-only">Audit assets</caption>
              <thead>
                <tr>
                  <th scope="col">Asset</th>
                  <th scope="col">Expected</th>
                  <th scope="col">Found</th>
                  <th scope="col">Result</th>
                  <th scope="col">Scanned</th>
                  <th scope="col">Resolution</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const discrepancy = item.result === "MISMATCH" || item.result === "MISSING" || item.result === "UNEXPECTED";
                  return (
                    <tr key={item.id} data-testid={`audit-item-${item.assetTag ?? item.assetId}`}>
                      <td data-card-title {...cellLabel("Asset")}>
                        {can(actor, "view_all") ? (
                          <Link href={`/users/it-assets/${item.assetId}`} className="link font-mono">
                            {item.assetTag}
                          </Link>
                        ) : (
                          <span className="font-mono">{item.assetTag}</span>
                        )}
                        <span className="block text-caption text-ink-muted">{item.assetName}</span>
                      </td>
                      <td {...cellLabel("Expected")}>
                        {item.expected ? (
                          <>
                            {item.expectedLocationName ?? "No location"}
                            <span className="block text-caption text-ink-muted">{item.expectedUserName ?? "In stock"}</span>
                          </>
                        ) : (
                          <span className="text-ink-muted">Not on the list</span>
                        )}
                      </td>
                      <td {...cellLabel("Found")}>
                        {item.scannedAt ? (
                          <>
                            {item.foundLocationName ?? "No location"}
                            <span className="block text-caption text-ink-muted">
                              {item.foundUserName ?? "Nobody"}
                              {item.foundCondition ? ` · ${CONDITION_LABEL[item.foundCondition] ?? item.foundCondition}` : ""}
                            </span>
                            {item.note && <span className="block text-caption text-ink-muted">{item.note}</span>}
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td {...cellLabel("Result")}>
                        <Badge tone={RESULT_TONE[item.result]}>{RESULT_LABEL[item.result]}</Badge>
                      </td>
                      <td {...cellLabel("Scanned")} className="whitespace-nowrap">
                        {item.scannedAt ? (
                          <>
                            {formatDateTime(item.scannedAt)}
                            <span className="block text-caption text-ink-muted">{item.scannedByName}</span>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td {...cellLabel("Resolution")} className="min-w-[14rem]">
                        {item.resolution ? (
                          <>
                            {RESOLUTION_LABEL[item.resolution]}
                            <span className="block text-caption text-ink-muted">
                              {item.resolvedByName}
                              {item.resolvedAt ? `, ${formatDateTime(item.resolvedAt)}` : ""}
                            </span>
                          </>
                        ) : discrepancy && reconcile ? (
                          <ResolveItemForm auditId={audit.id} itemId={item.id} result={item.result} holderDiffers={item.result !== "MISSING" && item.foundUserId !== item.expectedUserId} />
                        ) : discrepancy ? (
                          <span className="text-ink-muted">To be resolved</span>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {manage && (audit.status === "PLANNED" || audit.status === "IN_PROGRESS") && (
        <Card title="Cancel this audit" className="mt-6" bodyClassName="p-5">
          <CancelAuditForm auditId={audit.id} />
        </Card>
      )}
    </>
  );
}
