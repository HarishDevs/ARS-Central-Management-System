"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";

// v1.108.0 (D-622; owner's brief §9 P2): step 3 of Generate. Tick the columns,
// move them up or down, pick a Group by column and an aggregation. The choice
// travels in the address (cols = the ticked keys in order, dot-separated; group;
// agg) as a plain GET form, so Back / Forward, saved reports, schedules and
// downloads all read the same thing; the server checks every key against the
// report's own columns (server/reports/shape.ts).
export interface PickerColumn {
  key: string;
  label: string;
  numeric: boolean;
}

export function ColumnPicker({ columns, chosen, group, agg, carry, resetHref }: { columns: PickerColumn[]; chosen: string[] | null; group: string | null; agg: string | null; carry: Record<string, string>; resetHref: string }) {
  const initial = chosen ? [...chosen, ...columns.map((column) => column.key).filter((key) => !chosen.includes(key))] : columns.map((column) => column.key);
  const [order, setOrder] = useState<string[]>(initial);
  const [ticked, setTicked] = useState<Set<string>>(new Set(chosen ?? columns.map((column) => column.key)));
  const byKey = new Map(columns.map((column) => [column.key, column]));
  const move = (index: number, by: number) =>
    setOrder((current) => {
      const next = [...current];
      const [item] = next.splice(index, 1);
      next.splice(index + by, 0, item!);
      return next;
    });
  const cols = order.filter((key) => ticked.has(key));
  const allTicked = cols.length === columns.length && order.every((key, index) => key === columns[index]?.key);
  return (
    <form method="get" action="/users/analytics/reports" className="space-y-4" data-testid="column-picker">
      {Object.entries(carry).map(([key, value]) => (
        <input key={key} type="hidden" name={key} value={value} />
      ))}
      {!allTicked && cols.length > 0 && <input type="hidden" name="cols" value={cols.join(".")} />}
      <fieldset>
        <legend className="field-label">Columns (tick, then move up or down)</legend>
        <ol className="mt-1 divide-y divide-line rounded-md border border-line">
          {order.map((key, index) => {
            const column = byKey.get(key)!;
            const id = `col-${key}`;
            return (
              <li key={key} className="flex min-h-11 items-center gap-2 px-2 py-1">
                <input
                  id={id}
                  type="checkbox"
                  className="h-5 w-5"
                  checked={ticked.has(key)}
                  onChange={(event) =>
                    setTicked((current) => {
                      const next = new Set(current);
                      if (event.target.checked) next.add(key);
                      else next.delete(key);
                      return next;
                    })
                  }
                />
                <label htmlFor={id} className="min-w-0 flex-1 break-words text-label">
                  {column.label}
                </label>
                <button type="button" className="btn-ghost inline-flex w-8 items-center justify-center rounded" aria-label={`Move ${column.label} up`} disabled={index === 0} onClick={() => move(index, -1)}>
                  <ArrowUp aria-hidden="true" className="h-4 w-4" />
                </button>
                <button type="button" className="btn-ghost inline-flex w-8 items-center justify-center rounded" aria-label={`Move ${column.label} down`} disabled={index === order.length - 1} onClick={() => move(index, 1)}>
                  <ArrowDown aria-hidden="true" className="h-4 w-4" />
                </button>
              </li>
            );
          })}
        </ol>
        {cols.length === 0 && (
          <p className="mt-1 text-caption text-danger-600" role="status">
            Tick at least one column (with none ticked, every column is shown).
          </p>
        )}
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="report-group" className="field-label">
            Group by
          </label>
          <select id="report-group" name="group" defaultValue={group ?? ""} className="field-input field-compact w-full">
            <option value="">No grouping (one row per record)</option>
            {columns.map((column) => (
              <option key={column.key} value={column.key}>
                {column.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="report-agg" className="field-label">
            Aggregation
          </label>
          <select id="report-agg" name="agg" defaultValue={agg ?? ""} className="field-input field-compact w-full">
            <option value="">None (with Group by: the count of rows)</option>
            <option value="count">Count of rows</option>
            <option value="sum">Sum of the number columns</option>
            <option value="avg">Average of the number columns</option>
            <option value="min">Lowest of the number columns</option>
            <option value="max">Highest of the number columns</option>
          </select>
        </div>
      </div>
      <p className="text-caption text-ink-muted">Grouping and totals use the report&apos;s own rows (the same rows as the download); a sum leaves percentage columns out. Sort by clicking a column title in the preview.</p>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn-primary btn-compact" data-testid="apply-columns">
          Apply columns
        </button>
        <Link href={resetHref} className="btn-secondary btn-compact">
          Reset columns
        </Link>
      </div>
    </form>
  );
}
