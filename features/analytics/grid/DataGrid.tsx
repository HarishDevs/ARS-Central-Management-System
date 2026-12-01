"use client";

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Search } from "lucide-react";
import { compareCells } from "@/features/analytics/grid/sort-values";
import { pageInfo } from "@/server/analytics/core/paging";
import { PagerBar } from "@/features/analytics/grid/Pager";

// v1.99.0 (D-510, D-511, owner's brief §10) → v1.101.0 (D-533): the shared Analytics table for
// aggregated rows that are already on the page (small): sort on every column
// (both ways), search, Rows per page (10 / 25 / 50 / 100) and page buttons,
// all in the browser, no request. A Total row stays last whatever the sort,
// search or page, and always covers every row (it is worked out on the server
// from the underlying tickets, never from the rows shown). Phones draw the
// rows as cards (`.data-table` + data-label inside ListPage).
export interface GridColumn {
  label: string;
  numeric?: boolean;
}
export interface GridRow {
  key: string;
  cells: React.ReactNode[];
  sort: (string | number | null)[]; // one sort value per column (null = N/A, last)
  search: string;
}

// v1.101.0 (D-533, bug 1 of the Stage 1 audit): minWidth "auto" sizes the table by
// its columns (a two-column table never needs 640 px, so it fits a half-width card).
export const autoMinWidth = (columns: number) => (columns <= 3 ? "min-w-0" : columns <= 5 ? "min-w-[480px]" : "min-w-[640px]");

export function DataGrid({ caption, columns, rows, total, testid, noun = "rows", defaultSize = 10, searchable = true, sizes, paged = true, minWidth: minWidthProp = "min-w-[560px]", dense = false }: { caption: string; columns: GridColumn[]; rows: GridRow[]; total?: React.ReactNode[]; testid?: string; noun?: string; defaultSize?: number; searchable?: boolean; sizes?: number[]; paged?: boolean; minWidth?: string; dense?: boolean }) {
  const minWidth = minWidthProp === "auto" ? autoMinWidth(columns.length) : minWidthProp;
  const [sort, setSort] = useState<{ column: number; dir: "asc" | "desc" } | null>(null);
  const [q, setQ] = useState("");
  const [size, setSize] = useState(defaultSize);
  const [page, setPage] = useState(1);
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const kept = needle ? rows.filter((row) => row.search.toLowerCase().includes(needle)) : rows;
    if (!sort) return kept;
    return [...kept]
      .map((row, index) => ({ row, index }))
      .sort((a, b) => {
        const left = a.row.sort[sort.column] ?? null;
        const right = b.row.sort[sort.column] ?? null;
        if ((left === null) !== (right === null)) return left === null ? 1 : -1;
        const compared = compareCells(left, right);
        return (sort.dir === "desc" ? -compared : compared) || a.index - b.index;
      })
      .map((item) => item.row);
  }, [rows, q, sort]);
  const info = pageInfo(filtered.length, page, paged ? size : Math.max(1, filtered.length));
  const shown = filtered.slice(info.offset, info.offset + (paged ? size : filtered.length));
  return (
    <div data-testid={testid}>
      {searchable && rows.length > 0 && (
        <div className="mb-2 flex justify-end">
          <label className="relative w-full max-w-xs">
            <span className="sr-only">Search {caption}</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
            <input
              type="search"
              value={q}
              onChange={(event) => {
                setQ(event.target.value);
                setPage(1);
              }}
              placeholder="Search in table…"
              maxLength={100}
              className="field-input field-compact pl-8"
              data-testid="grid-search"
            />
          </label>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className={`data-table ${minWidth} ${dense ? "[&_td]:px-2 [&_th]:px-2" : ""}`}>
          <caption className="sr-only">{caption}</caption>
          <thead className="sticky top-0 z-[1] bg-surface">
            <tr>
              {columns.map((column, index) => {
                const active = sort?.column === index;
                const Icon = active ? (sort!.dir === "asc" ? ArrowUp : ArrowDown) : ArrowUpDown;
                const next = active && sort!.dir === "asc" ? "desc" : "asc";
                return (
                  <th key={column.label} scope="col" aria-sort={active ? (sort!.dir === "asc" ? "ascending" : "descending") : "none"} className={column.numeric ? "text-right" : ""}>
                    <button
                      type="button"
                      onClick={() => {
                        setSort({ column: index, dir: next });
                        setPage(1);
                      }}
                      className={`inline-flex items-center gap-1 whitespace-nowrap hover:text-ink ${column.numeric ? "flex-row-reverse" : ""}`}
                      title={`Sort by ${column.label}, ${next === "asc" ? "ascending" : "descending"}`}
                      data-testid="sort-link"
                    >
                      {column.label}
                      <Icon aria-hidden="true" className={`h-3.5 w-3.5 ${active ? "" : "opacity-40"}`} />
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="text-ink-muted">
                  {rows.length === 0 ? "Nothing for this selection." : "Nothing matches the search."}
                </td>
              </tr>
            ) : (
              shown.map((row) => (
                <tr key={row.key}>
                  {row.cells.map((cell, index) =>
                    index === 0 ? (
                      <th key={index} scope="row" className="font-normal" data-label={columns[0]!.label}>
                        {cell}
                      </th>
                    ) : (
                      <td key={index} className={columns[index]?.numeric ? "text-right tabular-nums" : ""} data-label={columns[index]?.label}>
                        {cell}
                      </td>
                    ),
                  )}
                </tr>
              ))
            )}
            {total && rows.length > 0 && (
              <tr className="bg-primary-50 font-semibold" data-testid="grid-total">
                {total.map((cell, index) =>
                  index === 0 ? (
                    <th key={index} scope="row" data-label={columns[0]!.label}>
                      {cell}
                    </th>
                  ) : (
                    <td key={index} className={columns[index]?.numeric ? "text-right tabular-nums" : ""} data-label={columns[index]?.label}>
                      {cell}
                    </td>
                  ),
                )}
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {paged && rows.length > 0 && (
        <PagerBar
          page={info.page}
          pages={info.pages}
          first={info.first}
          last={info.last}
          total={filtered.length}
          noun={noun}
          size={size}
          sizes={sizes}
          onSize={(next) => {
            setSize(next);
            setPage(1);
          }}
          target={{ kind: "button", go: setPage }}
        />
      )}
    </div>
  );
}
