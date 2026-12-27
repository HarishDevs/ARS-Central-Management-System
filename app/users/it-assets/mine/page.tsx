import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/features/shell/PageHeader";
import { Badge, Card, EmptyState } from "@/features/ui/Display";
import { AssetTable } from "@/features/assets/register/AssetTable";
import { AcknowledgeForm } from "@/features/assets/profile/AcknowledgeForm";
import { assetPage } from "@/server/assets/context";
import { getAssetSettings, todayIndia } from "@/server/assets/core";

import { handoversOf, redactRow } from "@/server/assets/profile";
import { listAssets } from "@/lib/db/repositories/assets.repository";
import { formatDateTime } from "@/lib/format/date";

export const metadata: Metadata = { title: "My assets" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §8): the assets I hold, the handovers waiting for my
// acknowledgement (with IT's handover terms), and every handover document
// of mine. ?handover=<id> (the link in the notification) highlights one.
export default async function Page({ searchParams }: { searchParams: Promise<{ handover?: string }> }) {
  const { actor } = await assetPage();
  const { handover } = await searchParams;
  const highlight = handover && /^\d{1,10}$/.test(handover) ? Number(handover) : null;
  const [{ items }, history, settings] = await Promise.all([listAssets({}, { kind: "PEOPLE", userIds: [actor.id] }, { pageSize: 500, sort: "tag", dir: "asc" }), handoversOf(actor.id), getAssetSettings()]);
  const pending = history.filter((row) => row.kind === "ISSUE" && !row.acknowledgedAt);
  const rows = items.map((item) => redactRow(actor, item));
  return (
    <>
      <PageHeader title="My assets" description="The IT assets issued to you. Acknowledge new handovers here; to report a fault, open the asset and choose Report a problem." meta={`${rows.length} asset${rows.length === 1 ? "" : "s"}`} />
      {pending.length > 0 && (
        <section aria-label="Waiting for your acknowledgement" className="mb-section space-y-3" data-testid="pending-handovers">
          <h2 className="text-body font-semibold">Waiting for your acknowledgement</h2>
          {pending.map((row) => (
            <div key={row.id} id={`handover-${row.id}`} className={`card space-y-3 px-4 py-4 ${highlight === row.id ? "ring-2 ring-primary-600" : ""}`} data-highlighted={highlight === row.id || undefined}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-semibold">
                  Handover <span className="font-mono">{row.handoverNo}</span>
                </p>
                <p className="text-caption text-ink-muted">
                  Issued {formatDateTime(row.createdAt)}
                  {row.issuedByName ? ` by ${row.issuedByName}` : ""}
                </p>
              </div>
              <ul className="list-disc pl-5 text-label">
                {row.assets.map((asset) => (
                  <li key={asset.id}>
                    <Link href={`/users/it-assets/${asset.id}`} className="link font-mono">
                      {asset.assetTag ?? "Asset"}
                    </Link>{" "}
                    {asset.name}
                  </li>
                ))}
              </ul>
              {row.note && <p className="text-label text-ink-muted">Note from IT: {row.note}</p>}
              <AcknowledgeForm handoverId={row.id} handoverNo={row.handoverNo} terms={settings.handoverTerms} />
            </div>
          ))}
        </section>
      )}

      {rows.length === 0 ? (
        <EmptyState title="No assets issued to you" body="Assets IT gives you (laptop, phone, accessories) appear here." />
      ) : (
        <AssetTable items={rows} caption="My assets" columns={["tag", "name", "category", "status", "location", "warranty"]} today={todayIndia()} testId="my-assets" />
      )}

      {history.length > 0 && (
        <Card title="My handover documents" className="mt-section">
          <ul className="divide-y divide-line" data-testid="handover-history">
            {history.map((row) => (
              <li key={row.id} className={`flex flex-wrap items-center justify-between gap-2 py-2 ${highlight === row.id ? "bg-primary-50" : ""}`}>
                <div className="min-w-0">
                  <a href={`/api/it-assets/handover/${row.id}`} className="link font-mono" target="_blank" rel="noopener">
                    {row.handoverNo}
                  </a>{" "}
                  <span className="text-label text-ink-muted">
                    {row.kind === "ISSUE" ? "Issued to you" : "Returned by you"} · {formatDateTime(row.createdAt)}
                  </span>
                </div>
                {row.kind === "ISSUE" ? row.acknowledgedAt ? <Badge tone="success">Acknowledged {formatDateTime(row.acknowledgedAt)}</Badge> : <Badge tone="warning">Waiting for you</Badge> : <Badge tone="neutral">Return receipt</Badge>}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
