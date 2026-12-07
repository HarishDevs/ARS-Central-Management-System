import Link from "next/link";
import { ArrowDownRight, ArrowUpRight, Info, Minus } from "lucide-react";
import { percentChange } from "@/server/analytics/semantics";
import { METRIC } from "@/server/analytics/metrics";
import { heatStep } from "@/server/analytics/derived";
import { Hint } from "@/features/ui/Hint";
import { axisLabels } from "@/features/analytics/charts/axis";

// Analytics building blocks (Addendum A, D-122). Server components, plain
// SVG/HTML, theme tokens only. Identity is never colour alone: lines differ
// by dash and marker, bars carry their numbers, every chart has a table.
const fmt = (value: number | null, unit: "count" | "percent" | "hours") =>
  value === null
    ? "—"
    : unit === "percent"
      ? `${value.toLocaleString("en-IN", { maximumFractionDigits: 1 })}%`
      : unit === "hours"
        ? hoursText(value)
        : value.toLocaleString("en-IN");

export function hoursText(hours: number | null): string {
  if (hours === null) return "—";
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  if (hours < 48)
    return `${hours.toLocaleString("en-IN", { maximumFractionDigits: 1 })} h`;
  return `${(hours / 24).toLocaleString("en-IN", { maximumFractionDigits: 1 })} days`;
}

// For metrics where a rise is bad (time taken, overdue), the arrow colour flips.
export function KpiCard({
  metric,
  value,
  previous,
  lowerIsBetter = false,
  href,
  note,
  compareLabel = "previous period",
}: {
  metric: string;
  value: number | null;
  previous?: number | null;
  lowerIsBetter?: boolean;
  href?: string;
  note?: string;
  compareLabel?: string; // B04: what the change is against
}) {
  const definition = METRIC[metric];
  const unit = definition?.unit ?? "count";
  const change =
    previous === undefined || previous === null || value === null
      ? null
      : percentChange(value, previous);
  const good =
    change === null || change === 0
      ? null
      : lowerIsBetter
        ? change < 0
        : change > 0;
  const body = (
    <>
      <p className="flex items-start justify-between gap-2 text-label text-ink-muted">
        <span>{definition?.name ?? metric}</span>
        {definition && (
          <span
            title={`${definition.meaning} ${definition.formula}.`}
            className="shrink-0"
          >
            <Info aria-hidden="true" className="h-3.5 w-3.5" />
            <span className="sr-only">{definition.meaning}</span>
          </span>
        )}
      </p>
      <p className="mt-1 text-stat font-semibold tabular-nums">
        {fmt(value, unit)}
      </p>
      {previous !== undefined && (
        <p className="mt-1 flex items-center gap-1 text-caption text-ink-muted">
          {change === null ? (
            <>
              <Minus aria-hidden="true" className="h-3.5 w-3.5" />
              No earlier figure to compare
            </>
          ) : (
            <>
              {change > 0 ? (
                <ArrowUpRight
                  aria-hidden="true"
                  className={`h-3.5 w-3.5 ${good ? "text-success-600" : "text-danger-600"}`}
                />
              ) : change < 0 ? (
                <ArrowDownRight
                  aria-hidden="true"
                  className={`h-3.5 w-3.5 ${good ? "text-success-600" : "text-danger-600"}`}
                />
              ) : (
                <Minus aria-hidden="true" className="h-3.5 w-3.5" />
              )}
              <span>
                {change > 0 ? "+" : ""}
                {change.toLocaleString("en-IN")}% vs {compareLabel} (
                {fmt(previous ?? null, unit)})
              </span>
            </>
          )}
        </p>
      )}
      {note && <p className="mt-1 text-caption text-ink-muted">{note}</p>}
    </>
  );
  return href ? (
    <Link href={href} className="card block px-4 py-3 hover:border-primary-600">
      {body}
    </Link>
  ) : (
    <div className="card px-4 py-3">{body}</div>
  );
}

export interface Series {
  key: string;
  label: string;
  colorVar: string; // CSS colour token
  dash?: string;
  marker: "circle" | "square" | "diamond";
}

function Marker({
  x,
  y,
  shape,
  color,
  label,
}: {
  x: number;
  y: number;
  shape: Series["marker"];
  color: string;
  label: string;
}) {
  const common = {
    fill: "var(--color-surface-raised)",
    stroke: color,
    strokeWidth: 2,
  };
  return (
    <g>
      <title>{label}</title>
      {shape === "circle" ? (
        <circle cx={x} cy={y} r={4} {...common} />
      ) : shape === "square" ? (
        <rect x={x - 4} y={y - 4} width={8} height={8} {...common} />
      ) : (
        <path
          d={`M ${x} ${y - 5} L ${x + 5} ${y} L ${x} ${y + 5} L ${x - 5} ${y} Z`}
          {...common}
        />
      )}
      <circle cx={x} cy={y} r={10} fill="transparent" />
    </g>
  );
}

// Multi-series line chart over time buckets. One y-axis only.
export function LineChart({
  title,
  labels,
  series,
  values,
  help,
  empty = "Nothing raised or decided in this period.",
  band,
  rule,
  tableLabels,
  periodHeader = "Period",
}: {
  title: string;
  labels: string[];
  // v1.115.0 (D-681): an optional shaded run of points (e.g. overdue days) and a
  // vertical marker line (e.g. Today), both labelled; the table may name rows its own way.
  band?: { from: number; to: number; label: string };
  rule?: { index: number; label: string };
  tableLabels?: string[];
  periodHeader?: string;
  series: Series[];
  // v1.104.0 (D-573): null = no data for that point (before the module's first
  // record): the line breaks there and the table says "—", never 0.
  values: Record<string, (number | null)[]>;
  help?: string;
  empty?: string;
}) {
  const width = 720;
  const height = 240;
  const pad = { top: 16, right: 16, bottom: 32, left: 40 };
  const max = Math.max(1, ...series.flatMap((item) => (values[item.key] ?? []).filter((value): value is number => value !== null)));
  const niceMax = max <= 5 ? max : Math.ceil(max / 5) * 5;
  const x = (index: number) =>
    pad.left +
    (labels.length <= 1
      ? 0
      : (index / (labels.length - 1)) * (width - pad.left - pad.right));
  const y = (value: number) =>
    pad.top + (1 - value / niceMax) * (height - pad.top - pad.bottom);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((share) =>
    Math.round(niceMax * share),
  );
  // v1.104.0 (D-575): the last labels no longer overlap or leave the chart.
  const axis = axisLabels(labels.length);
  return (
    <figure className="card px-4 py-3">
      <figcaption className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-semibold">
          {title}
          <Hint text={help} align="start" />
        </span>
        <span
          className="flex flex-wrap gap-3 text-caption text-ink-muted"
          aria-hidden="true"
        >
          {series.map((item) => (
            <span key={item.key} className="inline-flex items-center gap-1.5">
              <svg width="22" height="10">
                <line
                  x1="0"
                  y1="5"
                  x2="22"
                  y2="5"
                  stroke={`var(${item.colorVar})`}
                  strokeWidth="2"
                  strokeDasharray={item.dash}
                />
              </svg>
              {item.label}
            </span>
          ))}
        </span>
      </figcaption>
      {series.every((item) =>
        (values[item.key] ?? []).every((value) => !value),
      ) ? (
        <p className="py-6 text-center text-label text-ink-muted">
          {empty}
        </p>
      ) : (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-auto w-full"
          role="img"
          aria-label={`${title}. Table below.`}
        >
          {band && band.to >= band.from && (
            <g data-testid="line-band">
              <rect
                x={x(band.from) - (labels.length > 1 ? (x(1) - x(0)) / 2 : 0)}
                y={pad.top}
                width={Math.max(0, x(band.to) - x(band.from) + (labels.length > 1 ? x(1) - x(0) : 0))}
                height={height - pad.top - pad.bottom}
                fill="var(--color-surface-muted)"
              />
              {/* The label only where it fits before the marker line. */}
              {x(band.to) - x(band.from) >= 56 && (
                <text x={x(band.from) + 2} y={pad.top + 10} fontSize="10" fill="var(--color-text-secondary)">
                  {band.label}
                </text>
              )}
            </g>
          )}
          {[...new Set(ticks)].map((tick) => (
            <g key={tick}>
              <line
                x1={pad.left}
                x2={width - pad.right}
                y1={y(tick)}
                y2={y(tick)}
                stroke="var(--color-border-default)"
                strokeWidth="1"
              />
              <text
                x={pad.left - 6}
                y={y(tick) + 4}
                textAnchor="end"
                fontSize="11"
                fill="var(--color-text-secondary)"
              >
                {tick}
              </text>
            </g>
          ))}
          {axis.map(({ index, anchor }) => (
            <text
              key={`${labels[index]}-${index}`}
              x={x(index)}
              y={height - 10}
              textAnchor={anchor}
              fontSize="11"
              fill="var(--color-text-secondary)"
              data-testid="line-axis-label"
            >
              {labels[index]}
            </text>
          ))}
          {rule && (
            <g data-testid="line-rule">
              <line x1={x(rule.index)} x2={x(rule.index)} y1={pad.top} y2={height - pad.bottom} stroke="var(--color-text-secondary)" strokeWidth="1" strokeDasharray="4 3" />
              <text x={x(rule.index) + 4} y={pad.top + 10} fontSize="10" fill="var(--color-text-secondary)">
                {rule.label}
              </text>
            </g>
          )}
          {series.flatMap((item) =>
            lineSegments(values[item.key] ?? []).map((segment) => (
              <polyline
                key={`${item.key}-${segment[0]!.index}`}
                points={segment.map((point) => `${x(point.index)},${y(point.value)}`).join(" ")}
                fill="none"
                stroke={`var(${item.colorVar})`}
                strokeWidth="2"
                strokeDasharray={item.dash}
                strokeLinejoin="round"
              />
            )),
          )}
          {series.map((item) =>
            (values[item.key] ?? []).map((value, index) =>
              value !== null && (labels.length <= 31 || value > 0) ? (
                <Marker
                  key={`${item.key}-${index}`}
                  x={x(index)}
                  y={y(value)}
                  shape={item.marker}
                  color={`var(${item.colorVar})`}
                  label={`${labels[index]}: ${item.label} ${value}`}
                />
              ) : null,
            ),
          )}
        </svg>
      )}
      <details className="mt-2 text-label">
        <summary className="cursor-pointer text-primary-600">
          Show as a table
        </summary>
        <div className="mt-2 overflow-x-auto">
          <table className="data-table">
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr>
                <th scope="col">{periodHeader}</th>
                {series.map((item) => (
                  <th key={item.key} scope="col" className="text-right">
                    {item.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {labels.map((label, index) => (
                <tr key={label + index}>
                  <th scope="row" className="font-normal">
                    {tableLabels?.[index] ?? label}
                  </th>
                  {series.map((item) => (
                    <td key={item.key} className="text-right tabular-nums">
                      {values[item.key]?.[index] === null ? "—" : (values[item.key]?.[index] ?? 0)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

// v1.104.0 (D-573): the runs of points with data (a null breaks the line).
export function lineSegments(values: readonly (number | null)[]): { index: number; value: number }[][] {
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
}

// Labelled horizontal bars (magnitude). Numbers are always printed.
export function BarList({
  title,
  rows,
  unit = "count",
  empty = "Nothing to show for this period.",
}: {
  title: string;
  rows: { label: string; value: number | null; href?: string; note?: string }[];
  unit?: "count" | "percent" | "hours";
  empty?: string;
}) {
  const max = Math.max(1, ...rows.map((row) => row.value ?? 0));
  return (
    <section aria-label={title} className="card px-4 py-3">
      <h2 className="mb-2 font-semibold">{title}</h2>
      {rows.length === 0 ? (
        <p className="text-label text-ink-muted">{empty}</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((row) => (
            <li key={row.label} className="text-label">
              <div className="flex items-baseline justify-between gap-3">
                {row.href ? (
                  <Link href={row.href} className="link min-w-0 truncate">
                    {row.label}
                  </Link>
                ) : (
                  <span className="min-w-0 truncate">{row.label}</span>
                )}
                <span className="shrink-0 tabular-nums font-medium">
                  {fmt(row.value, unit)}
                </span>
              </div>
              <div
                className="mt-1 h-2 rounded-full bg-surface-muted"
                aria-hidden="true"
              >
                <div
                  className="h-2 rounded-full bg-primary-solid"
                  style={{ width: `${((row.value ?? 0) / max) * 100}%` }}
                />
              </div>
              {row.note && (
                <p className="mt-0.5 text-caption text-ink-muted">{row.note}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// One bar split into parts (a distribution). The legend carries the numbers.
export function StackedBar({
  title,
  parts,
  help,
}: {
  title: string;
  parts: {
    key: string;
    label: string;
    value: number;
    colorVar: string;
    pattern?: boolean;
    href?: string; // B01: open the requests behind this part
  }[];
  help?: string;
}) {
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  return (
    <section aria-label={title} className="card px-4 py-3">
      <h2 className="flex items-center gap-1.5 font-semibold">
        {title}
        <Hint text={help} align="start" />
      </h2>
      {total === 0 ? (
        <p className="mt-2 text-label text-ink-muted">None right now.</p>
      ) : (
        <>
          <div
            className="mt-3 flex h-4 overflow-hidden rounded-full bg-surface-muted"
            aria-hidden="true"
          >
            {parts
              .filter((part) => part.value > 0)
              .map((part) => (
                <div
                  key={part.key}
                  title={`${part.label}: ${part.value}`}
                  className="h-4 border-r-2 border-[color:var(--color-surface-raised)] last:border-r-0"
                  style={{
                    width: `${(part.value / total) * 100}%`,
                    background: part.pattern
                      ? `repeating-linear-gradient(45deg, var(${part.colorVar}) 0 4px, transparent 4px 7px)`
                      : `var(${part.colorVar})`,
                  }}
                />
              ))}
          </div>
          <ul className="mt-3 grid gap-1.5 text-label sm:grid-cols-2">
            {parts.map((part) => (
              <li
                key={part.key}
                className="flex items-center justify-between gap-2"
              >
                <span className="inline-flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="inline-block h-3 w-3 rounded-sm"
                    style={{
                      background: part.pattern
                        ? `repeating-linear-gradient(45deg, var(${part.colorVar}) 0 3px, transparent 3px 5px)`
                        : `var(${part.colorVar})`,
                    }}
                  />
                  {part.href && part.value > 0 ? (
                    <Link href={part.href} className="link">
                      {part.label}
                    </Link>
                  ) : (
                    part.label
                  )}
                </span>
                <span className="tabular-nums font-medium">
                  {part.value.toLocaleString("en-IN")}
                  <span className="ml-1 text-caption font-normal text-ink-muted">
                    ({Math.round((part.value / total) * 100)}%)
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

// v1.7.0 (B05): a grid of counts, shaded by size in one hue (five steps).
// Every cell prints its number, so the shade is never the only cue.
const HEAT_MIX = [0, 12, 28, 46, 66, 86];

// v1.112.0 (D-654): `bare` draws it inside another card (Time Analysis), with an h3 heading; callers without it are unchanged.
export function Heatmap({ title, help, rows, columns, cells, cellHref, empty = "Nothing is waiting right now.", rowHeader = "Department", bare = false, testid }: { title: string; help?: string; rows: string[]; columns: string[]; cells: Record<string, Record<string, number>>; cellHref?: (row: string, column: string) => string; empty?: string; rowHeader?: string; bare?: boolean; testid?: string }) {
  const max = Math.max(0, ...rows.flatMap((row) => columns.map((column) => cells[row]?.[column] ?? 0)));
  const Heading = bare ? "h3" : "h2";
  return (
    <section aria-label={title} className={bare ? "min-w-0" : "card px-4 py-3"} data-testid={testid}>
      <Heading className={`flex items-center gap-1.5 font-semibold ${bare ? "text-label" : ""}`}>
        {title}
        <Hint text={help} align="start" />
      </Heading>
      {rows.length === 0 || columns.length === 0 ? (
        <p className="mt-2 text-label text-ink-muted">{empty}</p>
      ) : (
        // v1.107.0 (D-619; axe scrollable-region-focusable): a sideways-scrolling heatmap can be reached and scrolled with the keyboard (focusable only: the card section is already the named region).
        <div className="mt-3 overflow-x-auto" tabIndex={0}>
          <table className="w-full border-separate text-caption" style={{ borderSpacing: 2 }}>
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr>
                <th scope="col" className="px-2 py-1 text-left font-semibold text-ink-muted">
                  {rowHeader}
                </th>
                {columns.map((column) => (
                  <th key={column} scope="col" className="max-w-28 truncate px-2 py-1 text-left font-semibold text-ink-muted" title={column}>
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row}>
                  <th scope="row" className="whitespace-nowrap px-2 py-1 text-left font-normal">
                    {row}
                  </th>
                  {columns.map((column) => {
                    const value = cells[row]?.[column] ?? 0;
                    const step = heatStep(value, max);
                    // v1.57.6: the solid brand colour (dark in both themes). v1.72.2 (D-394): white figures only on the darkest step (5.5:1 in light); step 4 keeps ink (white was 3.5:1 in light).
                    const style = step ? { background: `color-mix(in srgb, var(--color-primary-solid) ${HEAT_MIX[step]}%, transparent)` } : undefined;
                    const text = step >= 5 ? "text-on-solid font-semibold" : "text-ink";
                    return (
                      <td key={column} className={`min-w-12 rounded px-2 py-1.5 text-right tabular-nums ${step ? text : "text-ink-faint"}`} style={style} title={`${row} · ${column}: ${value}`}>
                        {value > 0 && cellHref ? (
                          <Link href={cellHref(row, column)} className="underline-offset-2 hover:underline">
                            {value}
                          </Link>
                        ) : (
                          value || "·"
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
