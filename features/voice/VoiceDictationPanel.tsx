"use client";

import { forwardRef } from "react";
import Link from "next/link";
import { Download, Pause, Play, RotateCcw, ShieldCheck, Square, X } from "lucide-react";
import type { VoiceSessionState } from "@/features/voice/session";
import type { VoicePrivacyMode } from "@/features/voice/config";
import type { VoiceLanguage, VoiceLanguageChoice } from "@/features/voice/languages";
import { phaseDetail, phaseTitle, VOICE_NOTICE } from "@/features/voice/messages";
import { VoiceDictationStatus } from "@/features/voice/VoiceDictationStatus";
import { VoiceLanguageSelector } from "@/features/voice/VoiceLanguageSelector";

// v1.129.0 (D-809): the controls beside the field while dictating: state,
// time, language, Pause / Resume, Stop, and the first-use privacy notice.
// Buttons keep the cursor in the field (they don't take focus on press).
export interface VoicePanelActions {
  stop(): void;
  pause(): void;
  resume(): void;
  retry(): void;
  acceptNotice(): void;
  download(): void;
  close(): void;
  language(choice: VoiceLanguageChoice): void;
}

const keepFocus = (event: React.MouseEvent | React.PointerEvent) => event.preventDefault();
const LIVE = new Set(["listening", "requesting", "checking", "processing", "downloading"]);
const WARN = new Set(["denied", "unsupported", "unavailable", "no-microphone", "network", "error", "language", "field-gone", "no-speech"]);
const RETRY = new Set(["no-speech", "network", "error", "denied", "no-microphone", "stopped", "field-gone"]);

export const VoiceDictationPanel = forwardRef<HTMLDivElement, { state: VoiceSessionState; elapsed: number; privacy: VoicePrivacyMode; choice: VoiceLanguageChoice; automatic: VoiceLanguage | null; style: React.CSSProperties; actions: VoicePanelActions }>(function VoiceDictationPanel(
  { state, elapsed, privacy, choice, automatic, style, actions },
  ref,
) {
  const { phase } = state;
  const title = phaseTitle(state, privacy);
  const detail = phaseDetail(phase, state.lang, privacy);
  const tone = phase === "listening" ? "live" : WARN.has(phase) ? "warn" : "calm";
  const showTime = phase === "listening" || phase === "paused" || phase === "processing";
  const button = "btn-secondary btn-compact inline-flex items-center gap-1.5";
  return (
    <div
      ref={ref}
      data-voice-ui=""
      data-testid="voice-panel"
      data-phase={phase}
      role="group"
      aria-label="Voice dictation"
      style={style}
      className="fixed z-popover w-[min(22rem,calc(100vw-1rem))] space-y-2 rounded-lg border border-line bg-raised p-3 text-label shadow-lg"
    >
      <div className="flex items-center gap-2">
        <VoiceDictationStatus title={title} elapsed={elapsed} showTime={showTime} tone={tone} />
        <button type="button" aria-label="Close voice dictation" title="Close" onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={actions.close} className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded text-ink-muted hover:bg-surface-muted hover:text-ink" data-testid="voice-close">
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>

      {phase === "notice" && (
        <div className="space-y-2" data-testid="voice-notice">
          <p className="flex gap-2 text-ink">
            <ShieldCheck aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-primary-700" />
            <span>{VOICE_NOTICE}</span>
          </p>
          <p className="text-caption text-ink-muted">
            Your browser sends the sound to its own service and returns text. Nothing you say is saved unless you keep the words in the field.{" "}
            <Link href="/privacy#voice-dictation" className="underline" target="_blank" rel="noopener">
              Privacy policy
            </Link>
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary btn-compact" onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={actions.acceptNotice} data-testid="voice-notice-continue">
              Continue
            </button>
            <button type="button" className="btn-secondary btn-compact" onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={actions.close}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {phase !== "notice" && state.interim && (
        <p className="line-clamp-3 italic text-ink-muted" data-testid="voice-interim">
          {state.interim}
        </p>
      )}
      {detail && <p className="text-ink-muted" data-testid="voice-detail">{detail}</p>}
      {state.truncated && <p className="text-warning-600">The field is full, so some words weren&apos;t added.</p>}

      {phase !== "notice" && (
        <div className="flex flex-wrap items-center gap-2">
          {phase !== "unsupported" && <VoiceLanguageSelector choice={choice} automatic={automatic} onChange={actions.language} compact />}
          <span className="flex-1" />
          {phase === "download" && (
            <button type="button" className="btn-primary btn-compact inline-flex items-center gap-1.5" onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={actions.download} data-testid="voice-download">
              <Download aria-hidden="true" className="h-4 w-4" />
              Download
            </button>
          )}
          {phase === "listening" && (
            <button type="button" className={button} onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={actions.pause} data-testid="voice-pause">
              <Pause aria-hidden="true" className="h-4 w-4" />
              Pause
            </button>
          )}
          {phase === "paused" && (
            <button type="button" className={button} onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={actions.resume} data-testid="voice-resume">
              <Play aria-hidden="true" className="h-4 w-4" />
              Resume
            </button>
          )}
          {(LIVE.has(phase) || phase === "paused") && (
            <button type="button" className="btn-primary btn-compact inline-flex items-center gap-1.5" onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={actions.stop} data-testid="voice-stop">
              <Square aria-hidden="true" className="h-3.5 w-3.5" />
              Stop
            </button>
          )}
          {RETRY.has(phase) && (
            <button type="button" className={button} onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={actions.retry} data-testid="voice-retry">
              <RotateCcw aria-hidden="true" className="h-4 w-4" />
              {phase === "stopped" ? "Dictate again" : "Try again"}
            </button>
          )}
        </div>
      )}
    </div>
  );
});
