import Link from "next/link";
import { LinkPager } from "@/features/analytics/grid/Pager";
import { PAGE_SIZES, type PageInfo } from "@/server/analytics/core/paging";

// v1.99.0 (D-512) → v1.101.0 (D-532; owner's brief §13): the server-paged
// register of every Analytics module. Only the page shown is loaded; sort,
// page and page size are in the address (links), so Back / Forward and the
// export use exactly the same list. Sorting is done by the server across every
// page. Sticky header; on a phone the rows are drawn as cards (data-label).
export interface RegisterColumn<Row> {
  key: string;
  label: string;
  numeric?: boolean;
  sortable?: boolean; // default true
  className?: string;
  cardTitle?: boolean; // the column a phone card is titled by
  cell: (row: Row) => React.ReactNode;
}

export function ServerRegister<Row>({
  rows,
  rowKey,
  page,
  columns,
  sort,
  dir,
  size,
  searched,
  href,
  noun,
  minWidth,
  testid = "server-register",
}: {
  rows: Row[];
  rowKey: (row: Row) => string | number;
  page: PageInfo;
  columns: RegisterColumn<Row>[];
  sort: string | null;
  dir: "asc" | "desc";
  size: number;
  searched: boolean;
  href: (changes: Record<string, string | undefined>) => string;
  noun: string;
  minWidth?: string;
  testid?: string;
}) {
  const pageHrefs = Object.fromEntries(Array.from({ length: page.pages }, (_, index) => index + 1).filter((n) => n === 1 || n === page.pages || Math.abs(n - page.page) <= 2).map((n) => [n, href({ page: n === 1 ? undefined : String(n) })]));
  const sizeHrefs = Object.fromEntries(PAGE_SIZES.map((option) => [option, href({ size: option === 10 ? undefined : String(option), page: undefined })]));
  return (
    <div data-testid={testid}>
      <div className="overflow-x-auto md:max-h-[70vh] md:overflow-auto">
        <table className={`data-table ${minWidth ?? (columns.length > 10 ? "min-w-[1280px]" : "min-w-[960px]")}`}>
          <caption className="sr-only">{noun}</caption>
          <thead className="sticky top-0 z-[1] bg-surface">
            <tr>
              {columns.map((column) => {
                const active = sort === column.key;
                const next = active && dir === "asc" ? "desc" : "asc";
                return (
                  <th key={column.key} scope="col" aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"} className={column.numeric ? "text-right" : ""}>
                    {column.sortable === false ? (
                      <span className="whitespace-nowrap">{column.label}</span>
                    ) : (
                      <Link href={href({ sort: column.key, dir: next === "desc" ? "desc" : undefined, page: undefined })} scroll={false} className="inline-flex items-center gap-1 whitespace-nowrap hover:text-ink" data-testid="register-sort">
                        {column.label}
                        <span aria-hidden="true" className={active ? "" : "opacity-40"}>
                          {active ? (dir === "asc" ? "↑" : "↓") : "↕"}
                        </span>
                      </Link>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="text-ink-muted">
                  {searched ? `No ${noun} match the search.` : `No ${noun} for this selection.`}
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={rowKey(row)} data-testid="register-row">
                  {columns.map((column) => (
                    <td key={column.key} data-label={column.label} data-card-title={column.cardTitle ? "" : undefined} className={column.className ?? (column.numeric ? "text-right" : "")}>
                      {column.cell(row)}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <LinkPager page={page.page} pages={page.pages} first={page.first} last={page.last} total={page.total} noun={noun} size={size} pageHrefs={pageHrefs} sizeHrefs={sizeHrefs} />
    </div>
  );
}
