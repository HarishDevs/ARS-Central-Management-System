import Link from "next/link";
import type { Dealer360View } from "@/server/salesforce/dealer360";

// v1.123.0 (D-728; owner, 23 Dec 2026: "separate the 360 into Yearly
// Performance (Sales …), Yearly Performance (SSS …), Monthly Performance Sales,
// Monthly Performance SSS"): the account page's views. Links (so a view can be
// opened in a new tab, shared and bookmarked: ?view=), keyboard reachable with
// Tab, the open one marked aria-current="page". Sticky under the top bar; on a
// phone the row scrolls sideways (full names, so the visible text is the name). Hidden when printing.
export const VIEW_TABS: { view: Dealer360View; label: string }[] = [
  { view: "overview", label: "Overview" },
  { view: "sales-yearly", label: "Yearly Performance · Sales" },
  { view: "sss-yearly", label: "Yearly Performance · SSS" },
  { view: "sales-monthly", label: "Monthly Performance · Sales" },
  { view: "sss-monthly", label: "Monthly Performance · SSS" },
];

export function Dealer360Tabs({ id, view, fy }: { id: string; view: Dealer360View; fy?: number | null }) {
  return (
    <nav
      aria-label="Dealer 360 views"
      className="d360-noprint sticky z-[5] -mx-1 mb-4 overflow-x-auto border-b border-line bg-page/95 px-1 backdrop-blur"
      style={{ top: "var(--header-h)" }}
      data-sticky-subnav
      data-testid="dealer360-tabs"
    >
      <ul className="flex min-w-max gap-1">
        {VIEW_TABS.map((tab) => {
          const current = tab.view === view;
          const params = new URLSearchParams();
          if (tab.view !== "overview") params.set("view", tab.view);
          if (tab.view !== "overview" && fy) params.set("fy", String(fy));
          const href = `/users/dealer-360/${id}${params.size ? `?${params.toString()}` : ""}`;
          return (
            <li key={tab.view}>
              <Link
                href={href}
                scroll={false}
                aria-current={current ? "page" : undefined}
                className={`inline-flex min-h-11 items-center whitespace-nowrap border-b-2 px-3 text-label font-medium transition-colors duration-standard ease-standard focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-600 motion-reduce:transition-none ${
                  current ? "border-primary-600 text-primary-700" : "border-transparent text-ink-muted hover:border-line-strong hover:text-ink"
                }`}
                data-testid={`dealer360-tab-${tab.view}`}
              >
                {tab.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
