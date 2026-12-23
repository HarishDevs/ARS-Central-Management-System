"use client";

import { useEffect, useId, useRef, useState } from "react";

// v1.122.0 (D-721): Dealer Performance, current vs previous financial year by
// month (April to March). The dataviz method: one y-axis; categorical slots 1
// and 2 (--color-chart-1 / -2, validated on the ARS card surface in light and
// dark: CVD ΔE ≥ 24, contrast ≥ 3:1); 2 px lines, 8 px markers, the previous
// year also dashed (identity never colour alone); a legend with line keys and
// a direct label at each line's end; recessive hairline grid; a crosshair that
// snaps to the month with ONE tooltip listing both years (value first), the
// same on keyboard (arrow keys); and "Show as a table" with every value.
export interface ChartSeries {
  key: string;
  label: string;
  values: (number | null)[];
  colorVar: string;
  dashed?: boolean;
}

// The drawing is sized to its box (measured), so text stays 11 px on a phone
// instead of shrinking with a fixed viewBox.
const H = 260;
const fmt = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const compact = (value: number) =>
  value >= 1e7
    ? `${fmt.format(value / 1e7)} Cr`
    : value >= 1e5
      ? `${fmt.format(value / 1e5)} L`
      : fmt.format(value);

// A round top for the axis and 4 equal steps.
export function niceMax(max: number): number {
  if (max <= 0) return 4;
  const step = 10 ** Math.floor(Math.log10(max / 4));
  const unit =
    [1, 2, 2.5, 5, 10].map((m) => m * step).find((m) => m * 4 >= max) ??
    10 * step;
  return unit * 4;
}

export function PerformanceChart({
  title,
  labels,
  series,
  unit,
  testid = "dealer360-chart",
}: {
  title: string;
  labels: string[];
  series: ChartSeries[];
  unit: string;
  testid?: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(720);
  useEffect(() => {
    const node = boxRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.round(entry?.contentRect.width ?? 0);
      if (width > 0) setW(Math.max(280, width));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const narrow = W < 520;
  const PAD = { top: 16, right: narrow ? 12 : 76, bottom: 30, left: narrow ? 40 : 52 };
  const tableId = useId();
  const all = series.flatMap((item) =>
    item.values.filter((value): value is number => value !== null),
  );
  const top = niceMax(Math.max(0, ...all));
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const x = (index: number) =>
    PAD.left +
    (labels.length <= 1 ? plotW / 2 : (index / (labels.length - 1)) * plotW);
  const y = (value: number) => PAD.top + (1 - value / top) * plotH;
  const ticks = [0, 1, 2, 3, 4].map((step) => (top / 4) * step);

  const pick = (clientX: number) => {
    const box = svgRef.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    const sx = ((clientX - box.left) / box.width) * W;
    const index = Math.round(((sx - PAD.left) / plotW) * (labels.length - 1));
    setActive(Math.min(labels.length - 1, Math.max(0, index)));
  };
  const onKey = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      setActive((current) =>
        Math.min(
          labels.length - 1,
          Math.max(
            0,
            (current ?? (event.key === "ArrowRight" ? -1 : labels.length)) +
              (event.key === "ArrowRight" ? 1 : -1),
          ),
        ),
      );
    } else if (event.key === "Home") setActive(0);
    else if (event.key === "End") setActive(labels.length - 1);
    else if (event.key === "Escape") setActive(null);
  };
  const segments = (values: (number | null)[]) => {
    const runs: { index: number; value: number }[][] = [];
    let run: { index: number; value: number }[] = [];
    values.forEach((value, index) => {
      if (value === null) {
        if (run.length) runs.push(run);
        run = [];
      } else run.push({ index, value });
    });
    if (run.length) runs.push(run);
    return runs;
  };
  const ends = series.map((item) => {
    const last = item.values.reduce<number>(
      (found, value, index) => (value !== null ? index : found),
      -1,
    );
    return { item, index: last, value: last >= 0 ? item.values[last]! : null };
  });
  // Direct labels: when two ends would touch, the lower one moves down.
  const endY = ends.map((end) => (end.value === null ? 0 : y(end.value) + 4));
  if (
    ends.length === 2 &&
    ends[0]!.index === ends[1]!.index &&
    Math.abs(endY[0]! - endY[1]!) < 14
  ) {
    const lower = endY[0]! >= endY[1]! ? 0 : 1;
    endY[lower] = endY[1 - lower]! + 14;
  }
  const tipLeft = active === null ? 0 : (x(active) / W) * 100;

  return (
    <figure className="min-w-0" data-testid={testid}>
      <figcaption className="sr-only">{title}</figcaption>
      <ul
        className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-caption text-ink-muted"
        data-testid="dealer360-chart-legend"
        aria-label="Legend"
      >
        {series.map((item) => (
          <li key={item.key} className="inline-flex items-center gap-1.5">
            <svg width="24" height="10" aria-hidden="true">
              <line
                x1="0"
                y1="5"
                x2="24"
                y2="5"
                stroke={`var(${item.colorVar})`}
                strokeWidth="2"
                strokeDasharray={item.dashed ? "5 3" : undefined}
              />
            </svg>
            {item.label}
          </li>
        ))}
        <li className="ml-auto">{unit}</li>
      </ul>
      <div className="relative" ref={boxRef}>
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          className="h-auto w-full touch-pan-y outline-none focus-visible:ring-2 focus-visible:ring-primary-600"
          role="img"
          tabIndex={0}
          aria-label={`${title}. Use the left and right arrow keys to read each month, or Show as a table.`}
          onPointerMove={(event) => pick(event.clientX)}
          onPointerDown={(event) => pick(event.clientX)}
          onPointerLeave={() => setActive(null)}
          onFocus={() => setActive((current) => current ?? 0)}
          onBlur={() => setActive(null)}
          onKeyDown={onKey}
        >
          {ticks.map((tick) => (
            <g key={tick}>
              <line
                x1={PAD.left}
                x2={W - PAD.right}
                y1={y(tick)}
                y2={y(tick)}
                stroke={
                  tick === 0
                    ? "var(--color-border-strong)"
                    : "var(--color-border-default)"
                }
                strokeWidth="1"
              />
              <text
                x={PAD.left - 8}
                y={y(tick) + 4}
                textAnchor="end"
                fontSize="11"
                fill="var(--color-text-secondary)"
                style={{ fontVariantNumeric: "tabular-nums" }}
              >
                {compact(tick)}
              </text>
            </g>
          ))}
          {labels.map((label, index) => (narrow && index % 2 === 1 ? null : (
            <text
              key={label}
              x={x(index)}
              y={H - 8}
              textAnchor="middle"
              fontSize="11"
              fill="var(--color-text-secondary)"
              data-testid="dealer360-chart-month"
            >
              {label}
            </text>
          )))}
          {active !== null && (
            <line
              x1={x(active)}
              x2={x(active)}
              y1={PAD.top}
              y2={PAD.top + plotH}
              stroke="var(--color-text-secondary)"
              strokeWidth="1"
              data-testid="dealer360-crosshair"
            />
          )}
          {series.map((item) =>
            segments(item.values).map((run) => (
              <polyline
                key={`${item.key}-${run[0]!.index}`}
                points={run
                  .map((point) => `${x(point.index)},${y(point.value)}`)
                  .join(" ")}
                fill="none"
                stroke={`var(${item.colorVar})`}
                strokeWidth="2"
                strokeLinejoin="round"
                strokeLinecap="round"
                strokeDasharray={item.dashed ? "6 4" : undefined}
              />
            )),
          )}
          {series.map((item) =>
            item.values.map((value, index) =>
              value === null ? null : (
                <circle
                  key={`${item.key}-${index}`}
                  cx={x(index)}
                  cy={y(value)}
                  r={active === index ? 5 : 4}
                  fill={
                    item.dashed
                      ? "var(--color-surface-white)"
                      : `var(${item.colorVar})`
                  }
                  stroke={
                    item.dashed
                      ? `var(${item.colorVar})`
                      : "var(--color-surface-white)"
                  }
                  strokeWidth="2"
                />
              ),
            ),
          )}
          {/* End labels only where they fit; on a phone the legend names the lines. */}
          {ends.map((end, position) =>
            narrow || end.value === null ? null : (
              <text
                key={end.item.key}
                x={x(end.index) + 8}
                y={endY[position]}
                fontSize="11"
                fill="var(--color-text-secondary)"
                data-testid="dealer360-chart-endlabel"
              >
                {end.item.label}
              </text>
            ),
          )}
        </svg>
        {active !== null && (
          <div
            role="status"
            className="pointer-events-none absolute top-2 z-10 min-w-[9rem] -translate-x-1/2 rounded-md border border-line bg-surface px-3 py-2 text-caption shadow-md"
            style={{ left: `clamp(4.5rem, ${tipLeft}%, calc(100% - 4.5rem))` }}
            data-testid="dealer360-chart-tooltip"
          >
            <p className="mb-1 font-semibold text-ink">{labels[active]}</p>
            {series.map((item) => (
              <p key={item.key} className="flex items-center gap-2">
                <svg width="14" height="6" aria-hidden="true">
                  <line
                    x1="0"
                    y1="3"
                    x2="14"
                    y2="3"
                    stroke={`var(${item.colorVar})`}
                    strokeWidth="2"
                    strokeDasharray={item.dashed ? "4 2" : undefined}
                  />
                </svg>
                <span className="font-semibold tabular-nums text-ink">
                  {item.values[active] === null
                    ? "—"
                    : fmt.format(item.values[active]!)}
                </span>
                <span className="text-ink-muted">{item.label}</span>
              </p>
            ))}
          </div>
        )}
      </div>
      <button
        type="button"
        className="link mt-2 min-h-6 text-label"
        aria-expanded={table}
        aria-controls={tableId}
        onClick={() => setTable((open) => !open)}
        data-testid="dealer360-chart-table-toggle"
      >
        {table ? "Hide the table" : "Show as a table"}
      </button>
      {/* A focusable, labelled region: it can scroll sideways on a phone (axe scrollable-region-focusable). */}
      <div id={tableId} hidden={!table} role="region" aria-label={`${title}, as a table`} tabIndex={0} className="mt-2 overflow-x-auto rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-600">
        <table className="data-table" data-testid="dealer360-chart-table">
          <caption className="sr-only">
            {title} ({unit})
          </caption>
          <thead>
            <tr>
              <th scope="col">Month</th>
              {series.map((item) => (
                <th key={item.key} scope="col" className="text-right">
                  {item.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {labels.map((label, index) => (
              <tr key={label}>
                <th scope="row" className="font-normal">
                  {label}
                </th>
                {series.map((item) => (
                  <td key={item.key} className="text-right tabular-nums">
                    {item.values[index] === null
                      ? "—"
                      : fmt.format(item.values[index]!)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}
