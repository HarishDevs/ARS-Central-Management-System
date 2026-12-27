import { languageLabel, type VoiceLanguage } from "@/features/voice/languages";
import type { VoicePhase, VoiceSessionState } from "@/features/voice/session";
import type { VoicePrivacyMode } from "@/features/voice/config";

// v1.129.0: what the panel says in each state (one place; the Help topic and
// User Guide use the same words). The notice text is the owner's (spec, 27 Dec 2026).
export const VOICE_NOTICE = "Your speech is processed by your browser's speech service (Google/Microsoft); ARS-CMS doesn't store audio.";
export const VOICE_SHORTCUT = "Ctrl+Shift+Space";

export function phaseTitle(state: Pick<VoiceSessionState, "phase" | "local" | "insertedCount" | "lang">, privacy: VoicePrivacyMode): string {
  const name = state.lang ? languageLabel(state.lang) : "this language";
  switch (state.phase) {
    case "checking":
      return "Getting ready…";
    case "notice":
      return "Before you dictate";
    case "requesting":
      return "Allow the microphone when your browser asks";
    case "listening":
      return state.local ? "Listening (on this device)" : "Listening";
    case "paused":
      return "Paused";
    case "processing":
      return "Finishing…";
    case "stopped":
      return state.insertedCount > 0 ? "Done: your words are in the field" : "Stopped";
    case "no-speech":
      return "No speech heard";
    case "denied":
      return "Microphone blocked";
    case "unsupported":
      return "Not supported in this browser";
    case "language":
      return state.lang ? `${name} isn't available` : "Choose a language";
    case "unavailable":
      return "Not available on this device";
    case "download":
      return `${name} speech pack needed`;
    case "downloading":
      return "Downloading the speech pack…";
    case "network":
      return "Speech service not reachable";
    case "no-microphone":
      return "No microphone found";
    case "field-gone":
      return "The field closed";
    case "error":
      return "Dictation stopped";
  }
  return privacy === "ON_DEVICE_ONLY" ? "Not available on this device" : "Dictation stopped";
}

export function phaseDetail(phase: VoicePhase, lang: VoiceLanguage | null, privacy: VoicePrivacyMode): string | null {
  const name = lang ? languageLabel(lang) : "the language";
  switch (phase) {
    case "no-speech":
      return "Press the microphone and speak again.";
    case "denied":
      return "Allow the microphone for this site in your browser (the icon beside the address), then press the microphone again.";
    case "unsupported":
      return "Voice dictation needs Chrome or Edge, or Safari on iPhone, iPad and Mac. You can still type as usual.";
    case "language":
      return lang ? `This browser can't dictate in ${name}. Choose another language.` : "We couldn't tell your language from the browser. Choose the one you'll speak.";
    case "unavailable":
      return privacy === "ON_DEVICE_ONLY"
        ? `Your organisation allows on-device dictation only, and this browser can't recognise ${name} on this device. You can still type as usual.`
        : `This browser can't recognise ${name} on this device.`;
    case "download":
      return `On-device dictation needs the ${name} speech pack. Your browser downloads it and keeps it; nothing goes to ARS-CMS.`;
    case "network":
      return "The browser's speech service couldn't be reached. Check your connection and try again.";
    case "no-microphone":
      return "Connect a microphone (or allow the browser to use it), then try again.";
    case "field-gone":
      return "Dictation stopped because the field was closed or can no longer be edited.";
    case "error":
      return "The browser stopped listening. Try again.";
    default:
      return null;
  }
}

export function formatDuration(ms: number): string {
  const total = Math.floor(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}
