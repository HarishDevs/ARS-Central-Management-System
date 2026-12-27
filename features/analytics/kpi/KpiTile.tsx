import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { Hint } from "@/features/ui/Hint";
import { DIRECTION_LABEL, anyMetricOf, type Direction } from "@/server/analytics/dictionary";

// v1.101.0 (D-533, D-539; owner's brief §11): the one KPI tile of the shared
// Analytics foundation (from v1.99.0's Ticket Kpi). Title, value, the
// comparison with the previous period (difference, % change, arrow), the
// definition from the metric dictionary (info tip), and a drill-down link when
// the number has records behind it. Colour follows the metric's DIRECTION in
// the dictionary, not the sign: green favourable, red adverse, grey neutral
// (rising is not automatically good). Formatting only: every number comes from
// the server.
const TINT = {
  blue: "bg-primary-50 text-primary-700",
  green: "bg-success-50 text-success-600",
  amber: "bg-warning-50 text-warning-600",
  red: "bg-danger-50 text-danger-600",
} as const;
export type KpiTint = keyof typeof TINT;

export function change(now: number | null, before: number | null): { diff: number; percent: number | null } | null {
  if (now === null || before === null) return null;
  return { diff: now - before, percent: before === 0 ? null : Math.round(((now - before) / before) * 100) };
}

export function ChangeLine({ now, before, direction = "neutral", against = "previous period" }: { now: number; before: number; direction?: Direction; against?: string }) {
  const result = change(now, before);
  if (!result) return <p className="text-caption text-ink-muted">No earlier figure to compare</p>;
  if (result.diff === 0) return <p className="text-caption text-ink-muted">Same as the {against}</p>;
  const tone = direction === "neutral" ? "text-ink-muted" : (direction === "up_good") === result.diff > 0 ? "text-success-600" : "text-danger-600";
  return (
    <p className={`text-caption font-medium ${tone}`} data-testid="kpi-change" data-direction={direction} title={DIRECTION_LABEL[direction]}>
      {result.diff > 0 ? "▲" : "▼"} {result.diff > 0 ? "+" : "−"}
      {Math.abs(result.diff)} vs {against}
      {result.percent === null ? "" : ` (${result.percent > 0 ? "+" : ""}${result.percent}%)`}
    </p>
  );
}

export function KpiTile({
  metric,
  icon: Icon,
  tint,
  label,
  value,
  href,
  note,
  compare,
  children,
  testid,
}: {
  metric?: string; // the dictionary key: the info tip and the direction
  icon: LucideIcon;
  tint: KpiTint;
  label: string;
  value: React.ReactNode; // v1.126.0: a node too (e.g. an arrow beside the number)
  href?: string;
  note?: React.ReactNode;
  compare?: { now: number; before: number; against?: string };
  children?: React.ReactNode;
  testid?: string;
}) {
  const definition = metric ? anyMetricOf(metric) : undefined;
  return (
    <div className="card flex min-w-0 gap-3 px-3 py-3 sm:px-4" data-testid={testid} data-metric={metric}>
      <span className={`hidden h-10 w-10 shrink-0 items-center justify-center rounded-lg sm:inline-flex ${TINT[tint]}`} aria-hidden="true">
        <Icon className="h-5 w-5" />
      </span>
      <div className="min-w-0">
        <p className="flex items-center gap-1 text-caption font-medium text-ink-muted">
          {label}
          {definition && <Hint text={`${definition.meaning} ${definition.formula}.`} align="start" />}
        </p>
        {href ? (
          <Link href={href} className="text-stat font-semibold tabular-nums text-ink hover:text-primary-700 hover:underline" title={`Open the ${label.toLowerCase()} records`}>
            {value}
          </Link>
        ) : (
          <p className="text-stat font-semibold tabular-nums">{value}</p>
        )}
        {note && <div className="hidden text-caption text-ink-muted sm:block">{note}</div>}
        {compare && <ChangeLine now={compare.now} before={compare.before} direction={definition?.direction ?? "neutral"} against={compare.against} />}
        {children}
      </div>
    </div>
  );
}
