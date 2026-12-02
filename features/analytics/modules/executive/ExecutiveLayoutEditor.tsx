"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, LayoutGrid } from "lucide-react";
import { executiveLayoutAction } from "@/app/users/analytics-actions";
import { EXECUTIVE_WIDGET_KINDS, EXECUTIVE_WIDGETS, type ExecutiveWidget, type ExecutiveWidgetKind, type ExecutiveWidgetSize } from "@/server/analytics/modules/executive/spec";

// v1.104.0 (D-574; owner's brief §7 01 P4): "Customise widgets" on Executive
// Trends, for management users. Show or hide each widget, move it up or down,
// make it half or full width; Save keeps it for the person (home_layouts,
// scope 'executive'), Reset goes back to the standard layout. The server checks
// who may save and refuses a layout changed in another window (version).
interface Item {
  kind: ExecutiveWidgetKind;
  size: ExecutiveWidgetSize;
  shown: boolean;
}

function itemsOf(layout: readonly ExecutiveWidget[]): Item[] {
  const shown = layout.map((widget) => ({ ...widget, shown: true }));
  const hidden = EXECUTIVE_WIDGET_KINDS.filter((kind) => !layout.some((widget) => widget.kind === kind)).map((kind) => ({ kind, size: EXECUTIVE_WIDGETS[kind].defaultSize, shown: false }));
  return [...shown, ...hidden];
}

export function ExecutiveLayoutEditor({ layout, version }: { layout: ExecutiveWidget[]; version: number }) {
  const router = useRouter();
  const [items, setItems] = useState<Item[]>(() => itemsOf(layout));
  const [current, setCurrent] = useState(version);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [pending, start] = useTransition();

  const move = (index: number, by: -1 | 1) =>
    setItems((list) => {
      const next = [...list];
      const target = index + by;
      if (target < 0 || target >= next.length) return list;
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
  const change = (index: number, patch: Partial<Item>) => setItems((list) => list.map((item, at) => (at === index ? { ...item, ...patch } : item)));
  const send = (input: Record<string, unknown>) =>
    start(async () => {
      const result = await executiveLayoutAction(input);
      if (result.ok) {
        setCurrent(result.version ?? 0);
        if (result.layout) setItems(itemsOf(result.layout));
        setMessage({ tone: "ok", text: result.message });
        router.refresh();
      } else {
        setMessage({ tone: "error", text: result.message });
      }
    });

  return (
    <details className="card mb-4 px-4 py-3" data-testid="executive-layout-editor">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-label font-semibold">
        <LayoutGrid aria-hidden="true" className="h-4 w-4" /> Customise widgets
      </summary>
      <p className="mt-2 text-caption text-ink-muted">Choose the widgets you want on this page, their order and width. Only you see your layout.</p>
      <ul className="mt-3 space-y-2" aria-label="Widgets">
        {items.map((item, index) => (
          <li key={item.kind} className="flex flex-wrap items-center gap-2 rounded-md border border-line px-3 py-2" data-testid={`layout-item-${item.kind}`}>
            <label className="flex min-w-0 flex-1 items-center gap-2 text-label">
              <input type="checkbox" checked={item.shown} onChange={(event) => change(index, { shown: event.target.checked })} data-testid={`layout-show-${item.kind}`} />
              <span className="min-w-0">
                <span className="font-medium">{EXECUTIVE_WIDGETS[item.kind].title}</span>
                <span className="block text-caption text-ink-muted">{EXECUTIVE_WIDGETS[item.kind].description}</span>
              </span>
            </label>
            <label className="text-caption">
              <span className="sr-only">Width of {EXECUTIVE_WIDGETS[item.kind].title}</span>
              <select className="field-input field-compact" value={item.size} onChange={(event) => change(index, { size: event.target.value as ExecutiveWidgetSize })} data-testid={`layout-size-${item.kind}`}>
                <option value="half">Half width</option>
                <option value="full">Full width</option>
              </select>
            </label>
            <button type="button" className="btn-secondary btn-compact" onClick={() => move(index, -1)} disabled={index === 0} aria-label={`Move ${EXECUTIVE_WIDGETS[item.kind].title} up`} data-testid={`layout-up-${item.kind}`}>
              <ArrowUp aria-hidden="true" className="h-4 w-4" />
            </button>
            <button type="button" className="btn-secondary btn-compact" onClick={() => move(index, 1)} disabled={index === items.length - 1} aria-label={`Move ${EXECUTIVE_WIDGETS[item.kind].title} down`} data-testid={`layout-down-${item.kind}`}>
              <ArrowDown aria-hidden="true" className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary btn-compact" disabled={pending} onClick={() => send({ widgets: items.filter((item) => item.shown).map(({ kind, size }) => ({ kind, size })), version: current })} data-testid="layout-save">
          {pending ? "Saving…" : "Save layout"}
        </button>
        <button type="button" className="btn-secondary btn-compact" disabled={pending} onClick={() => send({ reset: true })} data-testid="layout-reset">
          Reset to standard
        </button>
        {message && (
          <p role="status" className={`text-label ${message.tone === "ok" ? "text-success-600" : "text-danger-600"}`} data-testid="layout-message">
            {message.text}
          </p>
        )}
      </div>
    </details>
  );
}
