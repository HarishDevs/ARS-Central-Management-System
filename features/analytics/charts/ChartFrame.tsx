import { Hint } from "@/features/ui/Hint";
import { EmptyState, ErrorPanel, NotEnoughHistory } from "@/features/analytics/states/States";

// v1.101.0 (D-533; owner's brief §12): the one frame of every Analytics chart
// and table card: title, info tip (how it is worked out), an action (View all,
// CSV / Excel), and the state: ready, empty, error, or not enough history.
// The charts inside draw their own legend, tooltips and "Show as a table":
// charts/Composition.tsx (Donut, GroupedBars, StackedRows) and ../Charts.tsx
// (LineChart, BarList, StackedBar, Heatmap) are the one shared chart set.
export type ChartState = { kind: "ready" } | { kind: "empty"; text?: string } | { kind: "error"; text?: string } | { kind: "history"; since: string };

export function ChartFrame({ title, note, action, children, testid, className = "", state = { kind: "ready" } }: { title: React.ReactNode; note?: string; action?: React.ReactNode; children: React.ReactNode; testid?: string; className?: string; state?: ChartState }) {
  return (
    <section aria-label={typeof title === "string" ? title : undefined} className={`card min-w-0 px-4 py-3 ${className}`} data-testid={testid}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-body font-semibold">
          {title}
          <Hint text={note} align="start" />
        </h2>
        {action}
      </div>
      {state.kind === "ready" ? children : state.kind === "empty" ? <EmptyState>{state.text}</EmptyState> : state.kind === "error" ? <ErrorPanel message={state.text} /> : <NotEnoughHistory since={state.since} />}
    </section>
  );
}
