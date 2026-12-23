"use client";

import { useEffect, useId, useRef, useState } from "react";

// v1.123.0 (D-733): the performance tabs' chart. The dataviz method:
//  - grouped columns (one series per measure the review compares) and, where
//    asked, a previous-year LINE as context in the secondary text grey, dashed
//    (identity never colour alone); all on ONE y-axis, never two: a tab's
//    Quantity / Value / Count switch changes the whole chart instead;
//  - ARS chart tokens in fixed order, colour follows the series (Target 1,
//    Dispatched 2, Invoiced 3 …), validated on the card surface light and dark;
//  - columns ≤ 24 px with a 2 px surface gap, 4 px round top, square base;
//    2 px lines, 8 px markers with a surface ring; hairline solid grid;
//  - a legend (rect keys for columns, line key for the line), the highlighted
//    category (this month / the selected year) on a faint band with a bold label;
//  - pointer or keyboard (arrow keys, Home, End, Escape) on a category shows
//    ONE tooltip with every series, value first; a month to come says so;
//  - "Show as a table" lists every value (the WCAG twin; also the relief for
//    slot 3's 2.8:1 contrast in light mode).
export interface ColumnSeries {
  key: string;
  label: string;
  values: (number | null)[];
  colorVar: string; // e.g. --color-chart-1; a line may use --color-text-secondary
  kind: "bar" | "line";
  dashed?: boolean;
}

const H = 280;
const plain = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const compact = (value: number) => {
  const a = Math.abs(value);
  const sign = value < 0 ? "−" : "";
  return a >= 1e7 ? `${sign}${plain.format(a / 1e7)} Cr` : a >= 1e5 ? `${sign}${plain.format(a / 1e5)} L` : a >= 1e4 ? `${sign}${plain.format(a / 1e3)}K` : `${sign}${plain.format(a)}`;
};

// A round top for the axis and 4 equal steps.
export function niceTop(max: number): number {
  if (!(max > 0)) return 4;
  const step = 10 ** Math.floor(Math.log10(max / 4));
  const unit = [1, 2, 2.5, 5, 10].map((m) => m * step).find((m) => m * 4 >= max) ?? 10 * step;
  return unit * 4;
}

// A column's outline: 4 px round at the data end, square at the baseline.
function columnPath(x: number, w: number, yTop: number, yBase: number): string {
  const h = Math.abs(yBase - yTop);
  const r = Math.min(4, w / 2, h);
  if (yTop <= yBase) return `M${x},${yBase} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + w - r} Q${x + w},${yTop} ${x + w},${yTop + r} V${yBase} Z`;
  return `M${x},${yBase} V${yTop - r} Q${x},${yTop} ${x + r},${yTop} H${x + w - r} Q${x + w},${yTop} ${x + w},${yTop - r} V${yBase} Z`; // below zero
}

export function ColumnChart({
  title,
  categories,
  series,
  unit,
  format = (value: number) => plain.format(value),
  highlight = null,
  highlightLabel,
  emptyNote = "Month to come",
  categoryHeading = "Month",
  testid,
}: {
  title: string;
  categories: string[];
  series: ColumnSeries[];
  unit: string;
  format?: (value: number) => string;
  highlight?: number | null;
  highlightLabel?: string;
  emptyNote?: string;
  categoryHeading?: string;
  testid: string;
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
  const tableId = useId();
  const narrow = W < 520;
  const PAD = { top: 14, right: 12, bottom: 30, left: narrow ? 40 : 52 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const all = series.flatMap((item) => item.values.filter((value): value is number => value !== null));
  const top = niceTop(Math.max(0, ...all));
  const bottom = Math.min(0, ...all) < 0 ? -niceTop(-Math.min(0, ...all)) : 0;
  const y = (value: number) => PAD.top + ((top - value) / (top - bottom)) * plotH;
  const band = plotW / Math.max(1, categories.length);
  const centre = (index: number) => PAD.left + band * index + band / 2;
  const bars = series.filter((item) => item.kind === "bar");
  const GAP = 2;
  const barW = Math.max(2, Math.min(24, (band * 0.78 - GAP * (bars.length - 1)) / Math.max(1, bars.length)));
  const groupW = bars.length * barW + GAP * (bars.length - 1);
  const ticks = [0, 1, 2, 3, 4].map((step) => bottom + ((top - bottom) / 4) * step);
  const step = narrow && categories.length > 6 ? 2 : 1;

  const pick = (clientX: number) => {
    const box = svgRef.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    const sx = ((clientX - box.left) / box.width) * W;
    const index = Math.floor((sx - PAD.left) / band);
    setActive(Math.min(categories.length - 1, Math.max(0, index)));
  };
  const onKey = (event: React.KeyboardEvent) => {
    const last = categories.length - 1;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const delta = event.key === "ArrowRight" ? 1 : -1;
      setActive((current) => Math.min(last, Math.max(0, (current ?? (delta > 0 ? -1 : categories.length)) + delta)));
    } else if (event.key === "Home") {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActive(last);
    } else if (event.key === "Escape") setActive(null);
  };
  const runs = (values: (number | null)[]) => {
    const out: { index: number; value: number }[][] = [];
    let run: { index: number; value: number }[] = [];
    values.forEach((value, index) => {
      if (value === null) {
        if (run.length) out.push(run);
        run = [];
      } else run.push({ index, value });
    });
    if (run.length) out.push(run);
    return out;
  };
  const allEmpty = (index: number) => series.every((item) => item.values[index] === null);
  const tipLeft = active === null ? 0 : (centre(active) / W) * 100;

  return (
    <figure className="d360-chart min-w-0" data-testid={testid}>
      <figcaption className="sr-only">{title}</figcaption>
      <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-caption text-ink-muted" data-testid="d360-chart-legend" aria-label="Legend">
        {series.map((item) => (
          <li key={item.key} className="inline-flex items-center gap-1.5" data-testid="d360-legend-item">
            {item.kind === "bar" ? (
              <svg width="12" height="12" aria-hidden="true">
                <rect x="0" y="0" width="12" height="12" rx="3" fill={`var(${item.colorVar})`} />
              </svg>
            ) : (
              <svg width="24" height="10" aria-hidden="true">
                <line x1="0" y1="5" x2="24" y2="5" stroke={`var(${item.colorVar})`} strokeWidth="2" strokeDasharray={item.dashed ? "5 3" : undefined} />
              </svg>
            )}
            {item.label}
          </li>
        ))}
        {highlight !== null && highlightLabel && (
          <li className="inline-flex items-center gap-1.5" data-testid="d360-legend-item">
            <span aria-hidden="true" className="inline-block h-3 w-3 rounded-sm border border-line" style={{ background: "var(--color-primary-50)" }} />
            {highlightLabel}
          </li>
        )}
        <li className="ml-auto">{unit}</li>
      </ul>
      <div className="relative" ref={boxRef}>
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          className="h-auto w-full touch-pan-y outline-none focus-visible:ring-2 focus-visible:ring-primary-600"
          role="img"
          tabIndex={0}
          aria-label={`${title}. Use the left and right arrow keys to read each ${categoryHeading.toLowerCase()}, or Show as a table.`}
          onPointerMove={(event) => pick(event.clientX)}
          onPointerDown={(event) => pick(event.clientX)}
          onPointerLeave={() => setActive(null)}
          onFocus={() => setActive((current) => current ?? highlight ?? 0)}
          onBlur={() => setActive(null)}
          onKeyDown={onKey}
        >
          {highlight !== null && highlight >= 0 && highlight < categories.length && (
            <rect x={PAD.left + band * highlight} y={PAD.top} width={band} height={plotH} fill="var(--color-primary-50)" data-testid="d360-chart-highlight" />
          )}
          {active !== null && <rect x={PAD.left + band * active} y={PAD.top} width={band} height={plotH} fill="var(--color-surface-muted)" opacity="0.9" />}
          {ticks.map((tick) => (
            <g key={tick}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y(tick)} y2={y(tick)} stroke={tick === 0 ? "var(--color-border-strong)" : "var(--color-border-default)"} strokeWidth="1" />
              <text x={PAD.left - 8} y={y(tick) + 4} textAnchor="end" fontSize="11" fill="var(--color-text-secondary)" style={{ fontVariantNumeric: "tabular-nums" }}>
                {compact(tick)}
              </text>
            </g>
          ))}
          {categories.map((label, index) =>
            index % step !== 0 && index !== highlight ? null : (
              <text key={label} x={centre(index)} y={H - 9} textAnchor="middle" fontSize="11" fontWeight={index === highlight ? 700 : 400} fill="var(--color-text-secondary)" data-testid="d360-chart-category">
                {label}
              </text>
            ),
          )}
          {categories.map((label, index) =>
            bars.map((item, position) => {
              const value = item.values[index];
              if (value === null || value === undefined) return null;
              const x = centre(index) - groupW / 2 + position * (barW + GAP);
              return <path key={`${item.key}-${label}`} d={columnPath(x, barW, y(value), y(0))} fill={`var(${item.colorVar})`} data-testid="d360-chart-bar" />;
            }),
          )}
          {series
            .filter((item) => item.kind === "line")
            .map((item) => (
              <g key={item.key}>
                {runs(item.values).map((run) => (
                  <polyline
                    key={`${item.key}-${run[0]!.index}`}
                    points={run.map((point) => `${centre(point.index)},${y(point.value)}`).join(" ")}
                    fill="none"
                    stroke={`var(${item.colorVar})`}
                    strokeWidth="2"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    strokeDasharray={item.dashed ? "6 4" : undefined}
                  />
                ))}
                {item.values.map((value, index) =>
                  value === null ? null : <circle key={index} cx={centre(index)} cy={y(value)} r={active === index ? 5 : 4} fill="var(--color-surface-white)" stroke={`var(${item.colorVar})`} strokeWidth="2" />,
                )}
              </g>
            ))}
        </svg>
        {active !== null && (
          <div
            role="status"
            className="pointer-events-none absolute top-2 z-10 w-max min-w-[10rem] max-w-[18rem] -translate-x-1/2 rounded-md border border-line bg-surface px-3 py-2 text-caption shadow-md"
            style={{ left: `clamp(9rem, ${tipLeft}%, calc(100% - 9rem))` }}
            data-testid="d360-chart-tooltip"
          >
            <p className="mb-1 font-semibold text-ink">
              {categories[active]}
              {active === highlight && highlightLabel ? <span className="font-normal text-ink-muted"> · {highlightLabel}</span> : null}
            </p>
            {allEmpty(active) ? (
              <p className="text-ink-muted">{emptyNote}</p>
            ) : (
              series.map((item) => (
                <p key={item.key} className="flex items-center gap-2 whitespace-nowrap">
                  <svg width="14" height="6" aria-hidden="true">
                    <line x1="0" y1="3" x2="14" y2="3" stroke={`var(${item.colorVar})`} strokeWidth="2" strokeDasharray={item.dashed ? "4 2" : undefined} />
                  </svg>
                  <span className="font-semibold tabular-nums text-ink">{item.values[active] === null || item.values[active] === undefined ? "—" : format(item.values[active]!)}</span>
                  <span className="text-ink-muted">{item.label}</span>
                </p>
              ))
            )}
          </div>
        )}
      </div>
      <button type="button" className="link mt-2 min-h-6 text-label print:hidden" aria-expanded={table} aria-controls={tableId} onClick={() => setTable((open) => !open)} data-testid="d360-chart-table-toggle">
        {table ? "Hide the table" : "Show as a table"}
      </button>
      {/* A focusable, labelled region: it can scroll sideways on a phone (axe scrollable-region-focusable). */}
      <div id={tableId} hidden={!table} role="region" aria-label={`${title}, as a table`} tabIndex={0} className="mt-2 overflow-x-auto rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-600">
        <table className="data-table" data-testid="d360-chart-table">
          <caption className="sr-only">
            {title} ({unit})
          </caption>
          <thead>
            <tr>
              <th scope="col">{categoryHeading}</th>
              {series.map((item) => (
                <th key={item.key} scope="col" className="text-right">
                  {item.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {categories.map((label, index) => (
              <tr key={label}>
                <th scope="row" className="font-normal">
                  {label}
                </th>
                {series.map((item) => (
                  <td key={item.key} className="text-right tabular-nums">
                    {item.values[index] === null || item.values[index] === undefined ? "—" : format(item.values[index]!)}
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
