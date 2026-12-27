// v1.129.0 (D-807): one dictation session (one field, one person, one
// moment). Plain TypeScript, no React, so every state change is unit-tested
// (tests/voice/session.test.ts) with a fake recognition. The provider
// (VoiceDictationProvider.tsx) holds at most one session at a time.
//
// Path to listening: unsupported browser → "unsupported"; no language →
// "language" (pick one); on-device available → listen locally (no notice:
// nothing leaves the device); otherwise Automatic → the first-use notice
// once, then the browser's speech service; On-device only → "download"
// (the browser can fetch the language pack after the person presses
// Download) or "unavailable" ("Not available on this device"), never the
// online service.
import { FinalTracker } from "@/features/voice/finals";
import { createRecognition, onDeviceStatus, installOnDevice, problemFor, type RecognitionConstructor, type RecognitionLike, type RecognitionEventLike } from "@/features/voice/recognition";
import type { VoiceLanguage } from "@/features/voice/languages";
import type { VoicePrivacyMode } from "@/features/voice/config";
import type { VoiceAdapter } from "@/features/voice/adapters";

export type VoicePhase =
  | "checking"
  | "notice"
  | "requesting"
  | "listening"
  | "paused"
  | "processing"
  | "stopped"
  | "no-speech"
  | "denied"
  | "unsupported"
  | "language"
  | "unavailable"
  | "download"
  | "downloading"
  | "network"
  | "no-microphone"
  | "field-gone"
  | "error";

export const ACTIVE_PHASES: ReadonlySet<VoicePhase> = new Set(["checking", "requesting", "listening", "processing", "downloading"]);

export interface VoiceSessionState {
  phase: VoicePhase;
  lang: VoiceLanguage | null;
  local: boolean; // on-device recognition
  interim: string;
  listeningSince: number | null;
  elapsedBefore: number; // ms listened before the last pause
  insertedCount: number;
  truncated: boolean;
}

export interface VoiceSessionOptions {
  ctor: RecognitionConstructor | null;
  adapter: VoiceAdapter;
  lang: VoiceLanguage | null;
  privacy: VoicePrivacyMode;
  noticeSeen: boolean;
  onChange: (state: VoiceSessionState) => void;
  onNoticeAccepted?: () => void;
  now?: () => number;
}

type Ending = "none" | "stop" | "pause" | "switch" | "cancel";

export class VoiceSession {
  private state: VoiceSessionState;
  private recognition: RecognitionLike | null = null;
  private readonly tracker = new FinalTracker();
  private ending: Ending = "none";
  private failed = false;
  private noticeSeen: boolean;
  private finished = false;
  private readonly now: () => number;

  constructor(private readonly options: VoiceSessionOptions) {
    this.noticeSeen = options.noticeSeen;
    this.now = options.now ?? (() => Date.now());
    this.state = { phase: "checking", lang: options.lang, local: false, interim: "", listeningSince: null, elapsedBefore: 0, insertedCount: 0, truncated: false };
  }

  get snapshot(): VoiceSessionState {
    return this.state;
  }

  elapsed(at = this.now()): number {
    return this.state.elapsedBefore + (this.state.listeningSince === null ? 0 : Math.max(0, at - this.state.listeningSince));
  }

  private set(patch: Partial<VoiceSessionState>): void {
    this.state = { ...this.state, ...patch };
    this.options.onChange(this.state);
  }

  private pauseClock(): Partial<VoiceSessionState> {
    return { elapsedBefore: this.elapsed(), listeningSince: null };
  }

  // Decide how to listen, then listen (or stop at the state that needs the person).
  async begin(): Promise<void> {
    const { ctor } = this.options;
    if (!ctor) return this.set({ phase: "unsupported" });
    const lang = this.state.lang;
    if (!lang) return this.set({ phase: "language" });
    this.set({ phase: "checking" });
    const status = await onDeviceStatus(ctor, lang);
    if (this.finished) return;
    if (status === "available") return this.listen(true);
    if (this.options.privacy === "ON_DEVICE_ONLY") return this.set({ phase: status === "downloadable" ? "download" : status === "downloading" ? "downloading" : "unavailable", local: true });
    if (!this.noticeSeen) return this.set({ phase: "notice", local: false });
    this.listen(false);
  }

  acceptNotice(): void {
    if (this.state.phase !== "notice") return;
    this.noticeSeen = true;
    this.options.onNoticeAccepted?.();
    this.listen(false);
  }

  async download(): Promise<void> {
    const { ctor } = this.options;
    const lang = this.state.lang;
    if (!ctor || !lang || this.state.phase !== "download") return;
    this.set({ phase: "downloading" });
    const ok = await installOnDevice(ctor, lang);
    if (this.finished) return;
    if (ok && (await onDeviceStatus(ctor, lang)) === "available") this.listen(true);
    else this.set({ phase: "unavailable" });
  }

  private listen(local: boolean): void {
    const { ctor } = this.options;
    const lang = this.state.lang;
    if (!ctor || !lang || this.finished) return;
    if (!this.options.adapter.alive()) return this.close("field-gone");
    this.ending = "none";
    this.failed = false;
    this.tracker.restart();
    let recognition: RecognitionLike;
    try {
      recognition = createRecognition(ctor, lang, local);
    } catch {
      return this.set({ phase: "unsupported" });
    }
    this.recognition = recognition;
    const onAir = () => {
      if (this.recognition !== recognition || this.state.phase === "listening") return;
      this.set({ phase: "listening", listeningSince: this.now() });
    };
    recognition.onstart = onAir;
    recognition.onaudiostart = onAir;
    recognition.onresult = (event) => this.onResult(recognition, event);
    recognition.onerror = (event) => this.onError(recognition, event.error);
    recognition.onend = () => this.onEnd(recognition);
    this.set({ phase: "requesting", local, interim: "" });
    try {
      recognition.start();
    } catch {
      this.recognition = null;
      this.set({ phase: "error" });
    }
  }

  private onResult(recognition: RecognitionLike, event: RecognitionEventLike): void {
    if (this.recognition !== recognition || this.ending === "cancel") return;
    if (!this.options.adapter.alive()) return this.close("field-gone");
    const results = Array.from({ length: event.results.length }, (_, index) => {
      const result = event.results[index]!;
      return { isFinal: result.isFinal, transcript: result[0]?.transcript ?? "" };
    });
    const { finals, interim } = this.tracker.take(event.resultIndex, results, this.now());
    let { insertedCount, truncated } = this.state;
    for (const text of finals) {
      const outcome = this.options.adapter.insert(text);
      if (outcome.inserted) insertedCount += 1;
      truncated = truncated || outcome.truncated;
    }
    this.set({ interim, insertedCount, truncated, ...(this.state.phase === "requesting" ? { phase: "listening", listeningSince: this.now() } : {}) });
  }

  private onError(recognition: RecognitionLike, error: string): void {
    if (this.recognition !== recognition) return;
    const problem = problemFor(error);
    if (problem === "aborted") return;
    this.failed = true;
    const phase: VoicePhase =
      problem === "denied"
        ? "denied"
        : problem === "service-blocked"
          ? this.state.local
            ? "unavailable"
            : "denied"
          : problem === "language"
            ? this.state.local && this.options.privacy === "ON_DEVICE_ONLY"
              ? "unavailable"
              : "language"
            : problem === "no-speech"
              ? "no-speech"
              : problem === "no-microphone"
                ? "no-microphone"
                : problem === "network"
                  ? "network"
                  : "error";
    this.set({ phase, interim: "", ...this.pauseClock() });
  }

  private onEnd(recognition: RecognitionLike): void {
    if (this.recognition !== recognition) return;
    this.recognition = null;
    const ending = this.ending;
    this.ending = "none";
    if (ending === "cancel") return;
    if (ending === "switch") {
      this.set({ ...this.pauseClock(), interim: "" });
      void this.begin();
      return;
    }
    if (this.failed) return;
    if (ending === "pause") return this.set({ phase: "paused", interim: "", ...this.pauseClock() });
    // Stopped by the person, or the browser ended on its own (silence, time limit).
    this.set({ phase: ending === "stop" || this.state.insertedCount > 0 ? "stopped" : "no-speech", interim: "", ...this.pauseClock() });
  }

  // The person's controls ------------------------------------------------------------------------
  stop(): void {
    if (this.recognition) {
      this.ending = "stop";
      this.set({ phase: "processing" });
      this.recognition.stop();
    } else if (this.state.phase !== "stopped") this.close("stopped");
  }

  pause(): void {
    if (!this.recognition || this.state.phase !== "listening") return;
    this.ending = "pause";
    this.set({ phase: "processing" });
    this.recognition.stop();
  }

  resume(): void {
    if (this.state.phase !== "paused") return;
    this.listen(this.state.local);
  }

  retry(): void {
    if (this.recognition) return;
    void this.begin();
  }

  setLanguage(lang: VoiceLanguage): void {
    if (lang === this.state.lang) return;
    this.set({ lang });
    if (this.recognition) {
      this.ending = "switch";
      this.recognition.stop();
    } else if (["language", "unavailable", "download", "notice", "no-speech", "network", "error", "stopped", "paused"].includes(this.state.phase)) {
      void this.begin();
    }
  }

  // Unmount, route change, hidden tab, field gone, a new session: stop at once.
  close(phase: VoicePhase = "stopped"): void {
    if (this.recognition) {
      const recognition = this.recognition;
      this.ending = "cancel";
      this.recognition = null;
      try {
        recognition.abort();
      } catch {
        // already ended
      }
    }
    if (!this.finished) this.set({ phase, interim: "", ...this.pauseClock() });
  }

  destroy(): void {
    this.close();
    this.finished = true;
    this.options.adapter.release();
  }
}
