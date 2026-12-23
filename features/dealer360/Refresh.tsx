"use client";

import { useEffect, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { Spinner } from "@/features/ui/Spinner";
import { formatDateTime } from "@/lib/format/date";

// v1.121.0 (D-719): Dealer 360's Refresh. It asks the page again with
// ?fresh=1: the server skips its 3-minute copy, reads Salesforce and keeps the
// new answer for the next person (a 5-second cooldown per person; it counts
// toward the 30 a minute). A spinner while it loads; afterwards the outcome
// ("Updated just now · from Salesforce", or why the earlier data is shown),
// and ?fresh=1 leaves the address so a reload doesn't refresh again.
export function Dealer360Refresh({ testId = "dealer360-refresh" }: { testId?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, start] = useTransition();

  useEffect(() => {
    if (params.get("fresh") !== "1") return;
    const url = new URL(window.location.href);
    url.searchParams.delete("fresh");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, [params]);

  const refresh = () => {
    const next = new URLSearchParams(params.toString());
    next.set("fresh", "1");
    start(() => router.replace(`${pathname}?${next.toString()}`, { scroll: false }));
  };

  return (
    <button type="button" onClick={refresh} disabled={pending} title="Get the latest from Salesforce" aria-busy={pending} className="btn-secondary inline-flex items-center gap-1.5" data-testid={testId}>
      {pending ? <Spinner label="Refreshing" /> : <RefreshCw aria-hidden="true" className="h-4 w-4" />}
      Refresh
    </button>
  );
}

// The "Last updated" label (always shown) and the Refresh outcome.
export function Dealer360Freshness({ fetchedAt, refresh }: { fetchedAt: string; refresh?: { status: "REFRESHED" | "COOLDOWN" | "UNAVAILABLE"; message: string } }) {
  const time = formatDateTime(fetchedAt);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption" data-testid="dealer360-freshness">
      <span className="text-ink-muted" data-testid="dealer360-last-updated">
        Last updated <time dateTime={fetchedAt}>{time}</time>
      </span>
      {refresh && (
        <span role="status" className={refresh.status === "REFRESHED" ? "font-medium text-success-600" : "font-medium text-warning-600"} data-testid="dealer360-refresh-outcome" data-status={refresh.status}>
          {refresh.message}
        </span>
      )}
    </div>
  );
}
