import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/features/shell/PageHeader";
import { Badge, Breadcrumbs, Card } from "@/features/ui/Display";
import { formatDateTime } from "@/lib/format/date";
import { assetPage } from "@/server/assets/context";
import { listMyScans } from "@/server/assets/scan";
import { ScanPanel } from "@/features/assets/qr/ScanPanel";

export const metadata: Metadata = { title: "Scan a QR code" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §9, module 12): everyone with IT Assets can scan; what a
// scan shows follows the same rule as the asset profile (server/assets/scan.ts).
const OUTCOME: Record<string, { text: string; tone: "success" | "neutral" }> = { FOUND: { text: "Found", tone: "success" }, NOT_FOUND: { text: "Not found", tone: "neutral" }, NOT_ALLOWED: { text: "Not found", tone: "neutral" } };

export default async function Page() {
  const { actor } = await assetPage();
  const history = await listMyScans(actor, 20);
  return (
    <>
      <Breadcrumbs items={[{ href: "/users/it-assets/mine", label: "IT Assets" }, { label: "Scan" }]} />
      <PageHeader title="Scan a QR code" description="Scan the QR label on an asset with your phone's camera, or type its Asset ID." />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card title="Scanner" id="scanner">
          <div className="px-5 py-4">
            <ScanPanel />
          </div>
        </Card>
        <Card title="Your recent scans" id="scan-history">
          {history.length === 0 ? (
            <p className="px-5 py-4 text-label text-ink-muted">Your last 20 scans appear here.</p>
          ) : (
            <ul className="divide-y divide-line" data-testid="scan-history-list">
              {history.map((row) => {
                const outcome = OUTCOME[row.outcome] ?? OUTCOME.NOT_FOUND!;
                return (
                  <li key={row.id} className="flex items-center justify-between gap-2 px-5 py-3 text-label">
                    <span className="min-w-0">
                      {row.assetId ? (
                        <Link href={`/users/it-assets/${row.assetId}`} className="link block truncate font-medium">
                          {row.assetTag} · {row.assetName}
                        </Link>
                      ) : (
                        <span className="block truncate">{row.rawValue.length > 60 ? `${row.rawValue.slice(0, 60)}…` : row.rawValue}</span>
                      )}
                      <span className="block text-caption text-ink-muted">
                        {formatDateTime(row.scannedAt)}
                        {row.context === "AUDIT" ? " · audit" : ""}
                      </span>
                    </span>
                    <Badge tone={outcome.tone}>{outcome.text}</Badge>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
