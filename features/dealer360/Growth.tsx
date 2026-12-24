import { growthDirection } from "@/server/salesforce/dealer360-performance-math";
import { fmtGrowth } from "@/features/dealer360/performance/model";

// v1.126.0 (D-758; owner: "Growth arrow up as positive with Green Color and
// Down arrow as red color"): growth against the previous year. ▲ green when
// up, ▼ red when down, ▬ grey when level; "—" with "no previous-year figure"
// when there is nothing to compare (the previous year was 0 or missing). The
// sign and the arrow carry the meaning too (never colour alone).
const TONE = { up: "text-success-600", down: "text-danger-600", flat: "text-ink-muted", none: "text-ink-faint" } as const;
const ARROW = { up: "▲", down: "▼", flat: "▬", none: "" } as const;
const WORD = { up: "up", down: "down", flat: "level", none: "no previous-year figure" } as const;

export function Growth({ value, testid, className = "" }: { value: number | null | undefined; testid?: string; className?: string }) {
  const direction = growthDirection(value);
  return (
    <span className={`inline-flex items-center gap-1 font-medium tabular-nums ${TONE[direction]} ${className}`} data-testid={testid} data-direction={direction}>
      {ARROW[direction] && <span aria-hidden="true">{ARROW[direction]}</span>}
      {fmtGrowth(value)}
      <span className="sr-only">({WORD[direction]})</span>
    </span>
  );
}
