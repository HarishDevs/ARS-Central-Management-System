import { AlertTriangle, History, Inbox, Info } from "lucide-react";

// v1.101.0 (D-533; owner's brief §12, §13, §16): the shared Analytics states.
// A figure with no data is never drawn as 0: it says so. "Not enough historical
// data available" is for months before a module's first record; "Not available"
// for a figure the stored data can't support (never fabricated).
export function EmptyState({ children = "Nothing for this selection.", testid = "analytics-empty" }: { children?: React.ReactNode; testid?: string }) {
  return (
    <p className="flex items-center gap-2 rounded-md border border-dashed border-line px-3 py-6 text-label text-ink-muted" data-testid={testid}>
      <Inbox aria-hidden="true" className="h-4 w-4 shrink-0" />
      {children}
    </p>
  );
}

export function Unavailable({ title, why }: { title: string; why: string }) {
  return (
    <p className="flex items-start gap-2 rounded-md border border-line bg-surface-muted px-3 py-2 text-label" role="note" data-testid="analytics-unavailable">
      <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" />
      <span>
        <strong>{title}: not available.</strong> <span className="text-ink-muted">{why}</span>
      </span>
    </p>
  );
}

export function NotEnoughHistory({ since, what }: { since: string; what?: string }) {
  return (
    <p className="flex items-start gap-2 rounded-md border border-line bg-surface-muted px-3 py-2 text-label" role="note" data-testid="analytics-not-enough-history">
      <History aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" />
      <span>
        <strong>Not enough historical data available.</strong> <span className="text-ink-muted">{what ? `${what}: ` : ""}records start on {since}; earlier months are not shown as zero.</span>
      </span>
    </p>
  );
}

export function ErrorPanel({ message = "These figures couldn't be worked out. Reload the page; if it happens again, tell IT." }: { message?: string }) {
  return (
    <p role="alert" className="flex items-start gap-2 rounded-md border border-danger-200 bg-danger-50 px-3 py-2 text-label text-danger-600" data-testid="analytics-error">
      <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
      {message}
    </p>
  );
}

// A loading skeleton (route loading files and suspense fallbacks).
export function LoadingSkeleton({ rows = 3, label = "Loading figures…" }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-live="polite" className="space-y-3" data-testid="analytics-loading">
      <span className="sr-only">{label}</span>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="card h-24 animate-pulse bg-surface-muted motion-reduce:animate-none" />
        ))}
      </div>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="card h-40 animate-pulse bg-surface-muted motion-reduce:animate-none" />
      ))}
    </div>
  );
}
