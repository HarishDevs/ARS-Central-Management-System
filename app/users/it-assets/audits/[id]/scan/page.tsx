import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/features/shell/PageHeader";
import { Breadcrumbs } from "@/features/ui/Display";
import { AuditScan } from "@/features/assets/audit/AuditScan";
import { assetPage } from "@/server/assets/context";
import { getAssetSettings } from "@/server/assets/core";
import { auditCounts, canScanAudit, getAudit } from "@/server/assets/audits";
import { listSimple } from "@/lib/db/repositories/assets.repository";
import { listActiveUserOptions } from "@/lib/db/repositories/admin-users.repository";
import { personLabel } from "@/lib/people/label";

export const metadata: Metadata = { title: "Scan for audit" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §12, §9 "simplified audit screens"): the auditor's phone
// screen. Only the audit's auditors (or an audit manager), only while it runs.
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { actor } = await assetPage();
  const { id } = await params;
  if (!/^\d{1,10}$/.test(id)) notFound();
  const auditId = Number(id);
  if (!(await canScanAudit(auditId, actor))) notFound();
  const audit = await getAudit(auditId);
  if (!audit) notFound();
  const [settings, counts, locations, people] = await Promise.all([getAssetSettings(), auditCounts(auditId), listSimple("asset_locations"), listActiveUserOptions()]);
  return (
    <div className="mx-auto max-w-xl">
      <Breadcrumbs items={[{ href: "/users/it-assets/audits", label: "Physical audits" }, { href: `/users/it-assets/audits/${audit.id}`, label: audit.auditNo }, { label: "Scan" }]} />
      <PageHeader title={`Scan: ${audit.auditNo}`} meta={`${audit.title} · ${counts.expected - counts.pending - counts.missing} of ${counts.expected} expected assets scanned`} />
      {audit.status !== "IN_PROGRESS" ? (
        <div className="card space-y-3 p-5" role="status">
          <p>{audit.status === "PLANNED" ? "This audit hasn't started yet. The audit manager starts it from the audit page." : "This audit is closed for scanning."}</p>
          <Link href={`/users/it-assets/audits/${audit.id}`} className="link">
            Open the audit
          </Link>
        </div>
      ) : (
        <AuditScan
          auditId={audit.id}
          userId={actor.id}
          defaultLocationId={audit.locationId}
          offlineAllowed={settings.offlineScanning}
          locations={locations.filter((item) => item.active).map(({ id: placeId, name }) => ({ id: placeId, name }))}
          people={people.map((person) => ({ id: person.id, label: personLabel(person) }))}
        />
      )}
    </div>
  );
}
