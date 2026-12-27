import Link from "next/link";

// v1.99.0 (D-514, owner's Ticket Analytics brief §2 and mockups 99–105): the
// Ticket board's charts, hand-built SVG (the repo has no chart library and
// none is added). Each mark has a tooltip (<title>), each chart a legend with
// the numbers, and "Show as a table" for screen readers and exact values.
// Colours are the repo's chart tokens; the success / warning / error tokens
// are used only for On time / Delay / Overdue. No hooks: server-rendered.

export interface Slice {
  key: string;
  label: string;
  value: number;
  colorVar: string;
  href?: string;
}

const pct = (value: number, total: number) => (total ? Math.round((value / total) * 100) : 0);

// Open tickets by status: a ring with the total in the middle and a legend with count and %.
// v1.112.0 (D-654): `format` writes the values (Time Analysis: hours); without it, as before.
export function Donut({ title, slices, centerLabel, testid, format = String }: { title: string; slices: Slice[]; centerLabel: string; testid?: string; format?: (value: number) => string }) {
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  return (
    <figure className="flex flex-col gap-4 sm:flex-row sm:items-center" data-testid={testid}>
      <svg viewBox="0 0 140 140" className="mx-auto h-36 w-36 shrink-0 sm:mx-0" role="img" aria-label={`${title}: ${format(total)} ${centerLabel.toLowerCase()}. Table below.`}>
        <circle cx="70" cy="70" r={radius} fill="none" stroke="var(--color-surface-muted)" strokeWidth="18" />
        {total > 0 &&
          slices
            .filter((slice) => slice.value > 0)
            .map((slice) => {
              const length = (slice.value / total) * circumference;
              const dash = `${Math.max(0, length - (slices.filter((item) => item.value > 0).length > 1 ? 2 : 0))} ${circumference}`;
              const node = (
                <circle key={slice.key} cx="70" cy="70" r={radius} fill="none" stroke={`var(${slice.colorVar})`} strokeWidth="18" strokeDasharray={dash} strokeDashoffset={-offset} transform="rotate(-90 70 70)">
                  <title>{`${slice.label}: ${format(slice.value)} (${pct(slice.value, total)}%)`}</title>
                </circle>
              );
              offset += length;
              return node;
            })}
        <text x="70" y="68" textAnchor="middle" fontSize="26" fontWeight="700" fill="var(--color-text-primary)">
          {format(total)}
        </text>
        <text x="70" y="88" textAnchor="middle" fontSize="12" fill="var(--color-text-secondary)">
          {centerLabel}
        </text>
      </svg>
      <figcaption className="min-w-0 flex-1">
        <span className="sr-only">{title}</span>
        <ul className="space-y-1.5 text-label">
          {slices.map((slice) => (
            <li key={slice.key} className="flex items-center justify-between gap-3">
              <span className="inline-flex min-w-0 items-center gap-2">
                <span aria-hidden="true" className="inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: `var(${slice.colorVar})` }} />
                {slice.href && slice.value > 0 ? (
                  <Link href={slice.href} className="link truncate">
                    {slice.label}
                  </Link>
                ) : (
                  <span className="truncate">{slice.label}</span>
                )}
              </span>
              <span className="shrink-0 tabular-nums font-medium">
                {format(slice.value)}
                <span className="ml-1 text-caption font-normal text-ink-muted">({pct(slice.value, total)}%)</span>
              </span>
            </li>
          ))}
        </ul>
      </figcaption>
    </figure>
  );
}

export interface BarSeries {
  key: string;
  label: string;
  colorVar: string;
}

// Twelve months: grouped bars (one group per month), a legend, and the table.
// v1.104.0 (D-569): `empty` and `head` (the table's first column) are optional; Tickets keeps its defaults.
export function GroupedBars({ title, labels, series, values, testid, empty: emptyText = "No tickets in these twelve months.", head = "Month" }: { title: string; labels: string[]; series: BarSeries[]; values: Record<string, number[]>; testid?: string; empty?: string; head?: string }) {
  const width = 720;
  const height = 240;
  const max = Math.max(1, ...series.flatMap((item) => values[item.key] ?? []));
  // Four even steps (whole numbers) up to the top of the axis.
  const niceMax = Math.max(4, Math.ceil(max / 4) * 4);
  // v1.128.0: room for the longest axis number (rupee amounts run to 6+ digits; counts keep 34).
  const pad = { top: 18, right: 8, bottom: 30, left: Math.max(34, 12 + 7 * String(niceMax).length) };
  const inner = width - pad.left - pad.right;
  const groupWidth = inner / Math.max(1, labels.length);
  const barWidth = Math.min(18, (groupWidth * 0.78) / series.length);
  const y = (value: number) => pad.top + (1 - value / niceMax) * (height - pad.top - pad.bottom);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((share) => niceMax * share);
  const empty = series.every((item) => (values[item.key] ?? []).every((value) => value === 0));
  return (
    <figure data-testid={testid}>
      <figcaption className="mb-2 flex flex-wrap gap-3 text-caption text-ink-muted" aria-hidden="true">
        {series.map((item) => (
          <span key={item.key} className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: `var(${item.colorVar})` }} />
            {item.label}
          </span>
        ))}
      </figcaption>
      {empty ? (
        <p className="py-8 text-center text-label text-ink-muted">{emptyText}</p>
      ) : (
        <svg viewBox={`0 0 ${width} ${height}`} className="h-auto w-full" role="img" aria-label={`${title}. Table below.`}>
          {ticks.map((tick) => (
            <g key={tick}>
              <line x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} stroke="var(--color-border-default)" strokeWidth="1" />
              <text x={pad.left - 6} y={y(tick) + 4} textAnchor="end" fontSize="11" fill="var(--color-text-secondary)">
                {tick}
              </text>
            </g>
          ))}
          {labels.map((label, index) => {
            const left = pad.left + index * groupWidth + (groupWidth - barWidth * series.length) / 2;
            return (
              <g key={label + index}>
                {series.map((item, s) => {
                  const value = values[item.key]?.[index] ?? 0;
                  const top = y(value);
                  return (
                    <rect key={item.key} x={left + s * barWidth} y={top} width={Math.max(1, barWidth - 1.5)} height={Math.max(0, height - pad.bottom - top)} rx="2" fill={`var(${item.colorVar})`}>
                      <title>{`${label}: ${item.label} ${value}`}</title>
                    </rect>
                  );
                })}
                <text x={pad.left + index * groupWidth + groupWidth / 2} y={height - 10} textAnchor="middle" fontSize="11" fill="var(--color-text-secondary)">
                  {label}
                </text>
              </g>
            );
          })}
        </svg>
      )}
      <ChartTable title={title} head={head} labels={labels} series={series} values={values} />
    </figure>
  );
}

// Status by group: one stacked horizontal bar per group (On time, Delay, Overdue, Not due).
export function StackedRows({ title, rows, parts, testid, limit = 10 }: { title: string; rows: { label: string; values: Record<string, number> }[]; parts: BarSeries[]; testid?: string; limit?: number }) {
  const shown = rows.slice(0, limit);
  const max = Math.max(1, ...shown.map((row) => parts.reduce((sum, part) => sum + (row.values[part.key] ?? 0), 0)));
  return (
    <figure data-testid={testid}>
      <figcaption className="mb-2 flex flex-wrap gap-3 text-caption text-ink-muted" aria-hidden="true">
        {parts.map((part) => (
          <span key={part.key} className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: `var(${part.colorVar})` }} />
            {part.label}
          </span>
        ))}
      </figcaption>
      {shown.length === 0 ? (
        <p className="py-6 text-center text-label text-ink-muted">No tickets raised in this period.</p>
      ) : (
        <ul className="space-y-2" aria-hidden="true">
          {shown.map((row) => {
            const total = parts.reduce((sum, part) => sum + (row.values[part.key] ?? 0), 0);
            return (
              <li key={row.label} className="grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-2 text-caption">
                <span className="truncate text-ink-muted" title={row.label}>
                  {row.label}
                </span>
                <span className="flex h-3.5 overflow-hidden rounded-sm bg-surface-muted">
                  <span className="flex h-full" style={{ width: `${(total / max) * 100}%` }}>
                    {parts.map((part) =>
                      (row.values[part.key] ?? 0) > 0 ? (
                        <span key={part.key} className="h-full" style={{ width: `${((row.values[part.key] ?? 0) / total) * 100}%`, background: `var(${part.colorVar})` }} title={`${row.label} · ${part.label}: ${row.values[part.key]}`} />
                      ) : null,
                    )}
                  </span>
                </span>
                <span className="tabular-nums text-ink-muted">{total}</span>
              </li>
            );
          })}
        </ul>
      )}
      {rows.length > limit && <p className="mt-2 text-caption text-ink-muted">The first {limit} of {rows.length}; every group is in the table.</p>}
      <ChartTable title={title} head="Group" labels={shown.map((row) => row.label)} series={parts} values={Object.fromEntries(parts.map((part) => [part.key, shown.map((row) => row.values[part.key] ?? 0)]))} />
    </figure>
  );
}

function ChartTable({ title, head, labels, series, values }: { title: string; head: string; labels: string[]; series: BarSeries[]; values: Record<string, number[]> }) {
  return (
    <details className="mt-2 text-label">
      <summary className="cursor-pointer text-primary-600">Show as a table</summary>
      <div className="mt-2 overflow-x-auto">
        <table className="data-table">
          <caption className="sr-only">{title}</caption>
          <thead>
            <tr>
              <th scope="col">{head}</th>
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
                  {label}
                </th>
                {series.map((item) => (
                  <td key={item.key} className="text-right tabular-nums">
                    {values[item.key]?.[index] ?? 0}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
