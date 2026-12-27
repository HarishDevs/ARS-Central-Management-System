"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { recordScanAction } from "@/app/users/it-assets/actions-moves";
import { guardCall } from "@/features/ui/form";
import { AssetStatusBadge } from "@/features/assets/AssetParts";
import { Scanner } from "@/features/assets/qr/Scanner";
import type { ScannedAsset } from "@/server/assets/scan";

// v1.128.0 (spec §9): the scan page's panel: each read (camera or typed) is
// recorded with its own key (a retry after a network error sends the same
// key, so it is stored once), then the asset is shown if the person may see
// it. A failed send keeps the value and offers "Try again".
type Answer = { kind: "result"; outcome: string; asset: ScannedAsset | null; value: string } | { kind: "failed"; message: string; value: string; scanKey: string; scannedAt: string };

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);

export function ScanPanel() {
  const router = useRouter();
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(value: string, scanKey: string, scannedAt: string) {
    setBusy(true);
    const result = await guardCall(() => recordScanAction({ rawValue: value, scanKey, scannedAt }));
    setBusy(false);
    if (!result.ok) {
      setAnswer({ kind: "failed", message: result.message, value, scanKey, scannedAt });
      return;
    }
    const data = result.data ?? {};
    setAnswer({ kind: "result", outcome: String(data.outcome ?? "NOT_FOUND"), asset: (data.asset as ScannedAsset | null) ?? null, value });
    router.refresh(); // the scan history below
  }

  return (
    <div className="space-y-5">
      <Scanner busy={busy} onScan={(value) => send(value, newKey(), new Date().toISOString())} />
      <div aria-live="polite" data-testid="scan-answer">
        {answer?.kind === "failed" && (
          <div className="space-y-2 rounded-md border border-danger-200 bg-danger-50 px-4 py-3 text-label text-danger-600" role="alert">
            <p>
              “{answer.value}” wasn’t checked: {answer.message}
            </p>
            <button type="button" className="btn-secondary btn-compact" disabled={busy} onClick={() => void send(answer.value, answer.scanKey, answer.scannedAt)} data-testid="scan-retry">
              <RefreshCw aria-hidden="true" className="h-4 w-4" /> Try again
            </button>
          </div>
        )}
        {answer?.kind === "result" && answer.outcome === "FOUND" && answer.asset && (
          <div className="card space-y-2 px-4 py-4" data-testid="scan-found">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold">
                {answer.asset.assetTag ?? "Draft"} · {answer.asset.name}
              </p>
              <AssetStatusBadge status={answer.asset.status} draft={answer.asset.isDraft} />
            </div>
            <p className="text-label text-ink-muted">{[answer.asset.categoryName, answer.asset.holderName ? `with ${answer.asset.holderName}` : "not allocated", answer.asset.departmentName, answer.asset.locationName].filter(Boolean).join(" · ")}</p>
            <Link href={`/users/it-assets/${answer.asset.id}`} className="btn-primary btn-compact">
              Open the asset
            </Link>
          </div>
        )}
        {answer?.kind === "result" && answer.outcome !== "FOUND" && (
          <p className="rounded-md border border-line bg-surface-muted px-4 py-3 text-label" role="status" data-testid="scan-not-found">
            “{answer.value.slice(0, 80)}”: not found, or not an asset you can open. Check the Asset ID, or ask IT.
          </p>
        )}
      </div>
    </div>
  );
}
