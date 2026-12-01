"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { pageNumbers, PAGE_SIZES } from "@/server/analytics/core/paging";

// v1.99.0 (D-516, owner's brief §10 and mockups 99–105): the pager under every
// Ticket board table: "Rows per page", "Showing 1–10 of 42", and First,
// Previous, page numbers, Next, Last. Client tables (aggregated, small) page in
// the browser with buttons; server registers page with links (the page is in
// the address, so Back and refresh keep it).
const BTN = "inline-flex h-8 min-w-8 items-center justify-center rounded-md border border-line px-2 text-label tabular-nums transition-colors hover:bg-surface-muted aria-disabled:pointer-events-none aria-disabled:opacity-40";
const CURRENT = "border-primary-600 bg-primary-solid font-semibold text-on-solid hover:bg-primary-solid";

type Target = { kind: "button"; go: (page: number) => void } | { kind: "link"; hrefs: Record<number, string> };

function PageControl({ page, to, label, children, target, current = false, disabled = false }: { page: number; to: number; label: string; children: React.ReactNode; target: Target; current?: boolean; disabled?: boolean }) {
  const className = `${BTN} ${current ? CURRENT : ""}`;
  if (disabled || current) {
    return (
      // v1.102.0 (D-554): a plain span may not carry aria-label (axe aria-prohibited-attr,
      // found by the crawl on the Request Register); the label is visually hidden text.
      <span className={className} aria-disabled={disabled || undefined} aria-current={current ? "page" : undefined}>
        <span className="sr-only">{label}</span>
        <span aria-hidden="true">{children}</span>
      </span>
    );
  }
  if (target.kind === "link") {
    return (
      <Link href={target.hrefs[to] ?? "#"} scroll={false} className={className} aria-label={label} data-testid="pager-link" data-page={to}>
        {children}
      </Link>
    );
  }
  return (
    <button type="button" onClick={() => target.go(to)} className={className} aria-label={label} data-testid="pager-link" data-page={to} data-from={page}>
      {children}
    </button>
  );
}

export function PagerBar({ page, pages, first, last, total, noun, size, sizes = PAGE_SIZES, onSize, sizeHrefs, target, testid = "table-pager" }: { page: number; pages: number; first: number; last: number; total: number; noun: string; size: number; sizes?: readonly number[]; onSize?: (size: number) => void; sizeHrefs?: Record<number, string>; target: Target; testid?: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-label" data-testid={testid} aria-busy={pending || undefined}>
      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex items-center gap-2 text-ink-muted">
          Rows per page
          <select
            value={size}
            onChange={(event) => {
              const next = Number(event.target.value);
              if (onSize) onSize(next);
              else if (sizeHrefs?.[next]) {
                setPending(true);
                router.push(sizeHrefs[next]!, { scroll: false });
              }
            }}
            className="field-input field-compact w-auto py-1"
            data-testid="page-size"
          >
            {sizes.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
        <span className="text-ink-muted" role="status" data-testid="pager-showing">
          {total ? `Showing ${first.toLocaleString("en-IN")}–${last.toLocaleString("en-IN")} of ${total.toLocaleString("en-IN")} ${noun}` : `No ${noun}`}
        </span>
      </div>
      {pages > 1 && (
        <nav aria-label="Pages" className="flex flex-wrap items-center gap-1">
          <PageControl page={page} to={1} label="First page" target={target} disabled={page === 1}>
            <ChevronsLeft aria-hidden="true" className="h-4 w-4" />
          </PageControl>
          <PageControl page={page} to={page - 1} label="Previous page" target={target} disabled={page === 1}>
            <ChevronLeft aria-hidden="true" className="h-4 w-4" />
          </PageControl>
          {pageNumbers(page, pages).map((item, index) =>
            item === "gap" ? (
              <span key={`gap${index}`} className="px-1 text-ink-muted" aria-hidden="true">
                …
              </span>
            ) : (
              <PageControl key={item} page={page} to={item} label={`Page ${item}`} target={target} current={item === page}>
                {item}
              </PageControl>
            ),
          )}
          <PageControl page={page} to={page + 1} label="Next page" target={target} disabled={page === pages}>
            <ChevronRight aria-hidden="true" className="h-4 w-4" />
          </PageControl>
          <PageControl page={page} to={pages} label="Last page" target={target} disabled={page === pages}>
            <ChevronsRight aria-hidden="true" className="h-4 w-4" />
          </PageControl>
        </nav>
      )}
    </div>
  );
}

// A server register's pager: every link is worked out on the server.
export function LinkPager(props: { page: number; pages: number; first: number; last: number; total: number; noun: string; size: number; pageHrefs: Record<number, string>; sizeHrefs: Record<number, string>; testid?: string }) {
  return <PagerBar {...props} target={{ kind: "link", hrefs: props.pageHrefs }} />;
}
