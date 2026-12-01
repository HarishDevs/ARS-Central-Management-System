// v1.99.0 (D-512, owner's brief §10) → v1.101.0 (D-532, shared foundation): page maths for
// every Analytics table. Pure and import-free, so both the server registers and the browser tables use it.
export const PAGE_SIZES = [10, 25, 50, 100] as const;

// --- Page maths --------------------------------------------------------------
export interface PageInfo {
  page: number; // clamped into 1..pages
  pages: number;
  offset: number;
  first: number; // 1-based row number shown first (0 when empty)
  last: number;
  total: number;
}
export function pageInfo(total: number, page: number, size: number): PageInfo {
  const safeSize = Math.max(1, Math.floor(size));
  const pages = Math.max(1, Math.ceil(Math.max(0, total) / safeSize));
  const current = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const offset = (current - 1) * safeSize;
  return { page: current, pages, offset, first: total > 0 ? offset + 1 : 0, last: Math.min(total, offset + safeSize), total: Math.max(0, total) };
}
// Page buttons: the first, the last and two either side of the current one, with gaps ("…").
export function pageNumbers(page: number, pages: number): (number | "gap")[] {
  const keep = new Set([1, pages, page - 2, page - 1, page, page + 1, page + 2].filter((n) => n >= 1 && n <= pages));
  const sorted = [...keep].sort((a, b) => a - b);
  const out: (number | "gap")[] = [];
  for (const n of sorted) {
    const prev = out[out.length - 1];
    if (typeof prev === "number" && n - prev > 1) out.push("gap");
    out.push(n);
  }
  return out;
}

