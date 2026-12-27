import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Plus } from "lucide-react";
import { ListPage, cellLabel } from "@/features/ui/ListPage";
import { Badge, EmptyState } from "@/features/ui/Display";
import { assetPage } from "@/server/assets/context";
import { can } from "@/server/assets/permissions";
import { AUDIT_STATUS_LABEL, listAudits, type AuditStatus } from "@/server/assets/audits";
import { formatDate } from "@/lib/format/date";

export const metadata: Metadata = { title: "Physical audits" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §12, module 16): physical audits. IT Assets staff see all;
// an auditor without a staff role sees only the audits they are on.
const TONE: Record<AuditStatus, "neutral" | "info" | "warning" | "success"> = { PLANNED: "neutral", IN_PROGRESS: "info", SUBMITTED: "warning", RECONCILED: "success", CANCELLED: "neutral" };

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { actor } = await assetPage();
  const params = await searchParams;
  const status = params.status && params.status in AUDIT_STATUS_LABEL ? params.status : null;
  const audits = await listAudits(actor, { status });
  if (!can(actor, "view_all") && !audits.length && !status) notFound();
  const manage = can(actor, "audit_manage");
  const choices = [{ key: null, label: "All" }, ...Object.entries(AUDIT_STATUS_LABEL).map(([key, label]) => ({ key, label }))];
  return (
    <ListPage
      title="Physical audits"
      description="Check that assets are where the register says, with the right person. Auditors scan each asset's QR code on their phone; discrepancies are reconciled by the IT Assets admin."
      meta={`${audits.length} audit${audits.length === 1 ? "" : "s"}`}
      action={
        manage ? (
          <Link href="/users/it-assets/audits/new" className="btn-primary btn-compact" data-testid="new-audit">
            <Plus aria-hidden="true" className="h-4 w-4" /> New audit
          </Link>
        ) : undefined
      }
      toolbar={
        <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label="Status">
          {choices.map((choice) => (
            <Link key={choice.label} href={choice.key ? `/users/it-assets/audits?status=${choice.key}` : "/users/it-assets/audits"} aria-current={status === choice.key ? "page" : undefined} className={`rounded-full border px-3 py-1 text-label ${status === choice.key ? "border-primary-600 bg-primary-50 text-primary-700" : "border-line text-ink-muted hover:bg-surface-muted"}`}>
              {choice.label}
            </Link>
          ))}
        </div>
      }
    >
      {audits.length === 0 ? (
        <EmptyState
          title="No audits here"
          body={manage ? "Create an audit for a location or department and assign the auditors." : "Audits you are assigned to appear here."}
          action={manage ? <Link href="/users/it-assets/audits/new" className="btn-secondary btn-compact">Create the first audit</Link> : undefined}
        />
      ) : (
        <div className="card overflow-x-auto">
          <table className="data-table" data-testid="audit-list">
            <caption className="sr-only">Physical audits</caption>
            <thead>
              <tr>
                <th scope="col">Audit</th>
                <th scope="col">Title</th>
                <th scope="col">Where</th>
                <th scope="col">Dates</th>
                <th scope="col">Auditors</th>
                <th scope="col">Progress</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {audits.map((audit) => (
                <tr key={audit.id}>
                  <td data-card-title {...cellLabel("Audit")}>
                    <Link href={`/users/it-assets/audits/${audit.id}`} className="link font-mono whitespace-nowrap">
                      {audit.auditNo}
                    </Link>
                  </td>
                  <td {...cellLabel("Title")}>{audit.title}</td>
                  <td {...cellLabel("Where")}>{[audit.locationName ?? "Any location", audit.departmentName ?? "any department"].join(" · ")}</td>
                  <td {...cellLabel("Dates")} className="whitespace-nowrap">
                    {formatDate(audit.startsOn)} – {formatDate(audit.dueOn)}
                  </td>
                  <td {...cellLabel("Auditors")}>{audit.auditorNames.join(", ")}</td>
                  <td {...cellLabel("Progress")} className="whitespace-nowrap">
                    {audit.scanned} of {audit.expected} scanned{audit.discrepancies ? ` · ${audit.discrepancies} to check` : ""}
                  </td>
                  <td {...cellLabel("Status")}>
                    <Badge tone={TONE[audit.status]}>{AUDIT_STATUS_LABEL[audit.status]}</Badge>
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
