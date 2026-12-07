import { linkView, type SafeHrefOptions } from "@/server/forms/links";

// v1.113.0 (D-659): a Link (URL) field's value in view mode. A safe http /
// https address (mailto only when allowed) opens in a new tab without giving
// the other site a handle on this one; anything else is plain text; empty is
// "—". The one renderer for request details, task / information / ticket
// field values and the task list's custom columns. Works on the server and
// the client (no hooks).
export function FieldLink({ value, options, className = "link break-all" }: { value: unknown; options?: SafeHrefOptions; className?: string }) {
  const view = linkView(value, options);
  if (view.kind === "empty") return <span className="text-ink-muted">—</span>;
  if (view.kind === "text") return <span className="break-words">{view.text}</span>;
  return (
    <a href={view.href} target="_blank" rel="noopener noreferrer" className={className} data-testid="field-link">
      {view.text}
    </a>
  );
}
