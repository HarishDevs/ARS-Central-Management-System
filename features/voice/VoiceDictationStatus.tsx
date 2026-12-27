"use client";

import { formatDuration } from "@/features/voice/messages";

// v1.129.0 (D-809): the state in words for screen readers (aria-live polite:
// announced when it changes, e.g. "Listening", "Microphone blocked"), and the
// time listened (a timer, not announced every second). Interim words are shown
// beside it, never announced and never inserted.
export function VoiceDictationStatus({ title, elapsed, showTime, tone }: { title: string; elapsed: number; showTime: boolean; tone: "live" | "warn" | "calm" }) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full ${tone === "live" ? "voice-dot bg-danger-solid" : tone === "warn" ? "bg-warning-solid" : "bg-line-strong"}`} />
      <p role="status" aria-live="polite" data-testid="voice-status" className="min-w-0 truncate font-medium text-ink">
        {title}
      </p>
      {showTime && (
        <span role="timer" aria-live="off" aria-label={`Listening for ${formatDuration(elapsed)}`} data-testid="voice-duration" className="shrink-0 tabular-nums text-caption text-ink-muted">
          {formatDuration(elapsed)}
        </span>
      )}
    </div>
  );
}
