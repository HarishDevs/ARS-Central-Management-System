"use client";

import { useRouter } from "next/navigation";
import { Printer, UserPlus } from "lucide-react";
import { clearTicks, ticked, useTickedCount } from "@/features/ui/BulkSelect";

// v1.128.0: the register's bulk actions. The ticked rows' ids go to the
// QR labels page (?ids=1,2,3) or to Allocate (?allocate=1,2,3); those pages
// check every id again on the server.
export function BulkBar({ formId, labels, allocate }: { formId: string; labels: boolean; allocate: boolean }) {
  const count = useTickedCount(formId);
  const router = useRouter();
  const ids = () =>
    ticked(formId)
      .filter((box) => box.checked)
      .map((box) => box.value)
      .join(",");
  if (!labels && !allocate) return null;
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label="With the ticked assets" data-testid="asset-bulk-bar">
      <span className="text-label text-ink-muted" role="status">
        {count ? `${count} ticked` : "Tick assets to print labels or allocate them"}
      </span>
      {labels && (
        <button type="button" className="btn-secondary btn-compact" disabled={!count} onClick={() => router.push(`/users/it-assets/labels?ids=${ids()}`)}>
          <Printer aria-hidden="true" className="h-4 w-4" /> Print labels
        </button>
      )}
      {allocate && (
        <button type="button" className="btn-secondary btn-compact" disabled={!count} onClick={() => router.push(`/users/it-assets/movements?allocate=${ids()}`)}>
          <UserPlus aria-hidden="true" className="h-4 w-4" /> Allocate
        </button>
      )}
      {count > 0 && (
        <button type="button" className="link text-label" onClick={() => clearTicks(formId)}>
          Clear
        </button>
      )}
    </div>
  );
}
