"use client";

import { Mic, MicOff } from "lucide-react";
import type { VoicePhase } from "@/features/voice/session";
import { VOICE_SHORTCUT } from "@/features/voice/messages";

// v1.129.0 (D-809): the microphone inside a focused field. It sits over the
// field's own right edge (fixed position, placed by the provider), so the
// field's height, width, layout, label and accessible name never change.
// It doesn't take focus (pressing it keeps the cursor in the field) and is
// not a Tab stop of its own; the keyboard way is Ctrl+Shift+Space in the field.
// The label stays "Dictate"; aria-pressed says whether it is listening.
const ON: ReadonlySet<VoicePhase> = new Set(["checking", "requesting", "listening", "processing", "paused", "notice", "download", "downloading"]);
const BLOCKED: ReadonlySet<VoicePhase> = new Set(["denied", "unsupported", "unavailable", "no-microphone"]);

export function VoiceDictationButton({ phase, size, style, onPress }: { phase: VoicePhase | null; size: number; style: React.CSSProperties; onPress: () => void }) {
  const pressed = phase !== null && ON.has(phase);
  const listening = phase === "listening";
  const blocked = phase !== null && BLOCKED.has(phase);
  return (
    <button
      type="button"
      data-voice-ui=""
      data-testid="voice-mic"
      data-state={phase ?? "idle"}
      aria-label="Dictate"
      aria-pressed={pressed}
      aria-keyshortcuts="Control+Shift+Space"
      title={pressed ? "Stop dictation" : `Dictate (${VOICE_SHORTCUT})`}
      tabIndex={-1}
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onPress}
      style={{ ...style, width: size, height: size }}
      className={`voice-mic fixed z-popover inline-flex items-center justify-center rounded-full transition-colors duration-fast focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus ${
        listening ? "bg-danger-solid text-on-solid shadow" : pressed ? "bg-primary-50 text-primary-700 ring-1 ring-primary-600" : blocked ? "bg-surface text-ink-faint hover:bg-surface-muted" : "bg-surface/90 text-ink-muted hover:bg-surface-muted hover:text-primary-700"
      }`}
    >
      {listening && <span aria-hidden="true" className="voice-ring pointer-events-none absolute inset-0 rounded-full" />}
      {blocked ? <MicOff aria-hidden="true" className="h-4 w-4" /> : <Mic aria-hidden="true" className="relative h-4 w-4" />}
    </button>
  );
}
