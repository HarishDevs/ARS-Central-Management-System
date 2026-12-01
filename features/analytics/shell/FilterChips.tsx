import Link from "next/link";
import { X } from "lucide-react";

// v1.101.0 (D-532; owner's brief §6.5): the filters in use, as readable chips.
// Each chip removes its own filter (a link to the address without it).
export interface FilterChip {
  key: string;
  label: string; // "Category: IT Hardware"
  removeHref: string;
}

export function FilterChips({ chips, resetHref }: { chips: FilterChip[]; resetHref: string }) {
  if (!chips.length) return null;
  return (
    <ul aria-label="Filters in use" className="-mt-2 mb-4 flex flex-wrap items-center gap-1.5" data-testid="filter-chips">
      {chips.map((chip) => (
        <li key={chip.key}>
          <Link href={chip.removeHref} className="inline-flex items-center gap-1 rounded-full border border-primary-600/40 bg-primary-50 px-2.5 py-0.5 text-caption text-primary-700 hover:bg-primary-100" title={`Remove ${chip.label}`} data-testid="filter-chip">
            {chip.label}
            <X aria-hidden="true" className="h-3 w-3" />
            <span className="sr-only">(remove)</span>
          </Link>
        </li>
      ))}
      {chips.length > 1 && (
        <li>
          <Link href={resetHref} className="link text-caption">
            Clear all
          </Link>
        </li>
      )}
    </ul>
  );
}
