// v1.129.0 (D-800, D-802): the browser's own speech recognition (Web Speech
// API), feature-detected. ARS-CMS sends no audio anywhere and keeps none:
// the browser listens and hands back text. On-device recognition
// (processLocally, Chrome's SpeechRecognition.available / install) is used
// whenever the browser offers it for the language; otherwise, in Automatic
// mode, the browser's own speech service is used after a first-use notice;
// in "On-device only" mode it is never used.
import type { VoiceLanguage } from "@/features/voice/languages";

export interface RecognitionAlternativeLike {
  transcript: string;
}
export interface RecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: RecognitionAlternativeLike;
}
export interface RecognitionEventLike {
  resultIndex: number;
  results: { readonly length: number; [index: number]: RecognitionResultLike };
}
export interface RecognitionErrorLike {
  error: string;
  message?: string;
}

export interface RecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  processLocally?: boolean;
  onstart: (() => void) | null;
  onaudiostart: (() => void) | null;
  onresult: ((event: RecognitionEventLike) => void) | null;
  onerror: ((event: RecognitionErrorLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type OnDeviceStatus = "available" | "downloadable" | "downloading" | "unavailable";

export interface RecognitionConstructor {
  new (): RecognitionLike;
  available?: (options: { langs: string[]; processLocally: boolean }) => Promise<string>;
  install?: (options: { langs: string[]; processLocally: boolean }) => Promise<boolean>;
  prototype: object;
}

export function speechConstructor(): RecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const scope = window as unknown as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

// On-device recognition needs both the availability check and the
// processLocally switch; without them the browser could silently use its
// online service, so "On-device only" treats that as unavailable.
export function supportsOnDevice(ctor: RecognitionConstructor): boolean {
  return typeof ctor.available === "function" && "processLocally" in ctor.prototype;
}

export async function onDeviceStatus(ctor: RecognitionConstructor, lang: VoiceLanguage): Promise<OnDeviceStatus> {
  if (!supportsOnDevice(ctor)) return "unavailable";
  try {
    const status = await ctor.available!({ langs: [lang], processLocally: true });
    return status === "available" || status === "downloadable" || status === "downloading" ? status : "unavailable";
  } catch {
    return "unavailable";
  }
}

// Only after the person presses Download (a language pack is the browser's, not ARS-CMS's).
export async function installOnDevice(ctor: RecognitionConstructor, lang: VoiceLanguage): Promise<boolean> {
  if (typeof ctor.install !== "function") return false;
  try {
    return (await ctor.install({ langs: [lang], processLocally: true })) === true;
  } catch {
    return false;
  }
}

export function createRecognition(ctor: RecognitionConstructor, lang: VoiceLanguage, local: boolean): RecognitionLike {
  const recognition = new ctor();
  recognition.lang = lang;
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;
  if (local) recognition.processLocally = true;
  return recognition;
}

// The browser's error codes, as the panel's states.
export type RecognitionProblem = "denied" | "no-speech" | "no-microphone" | "network" | "language" | "service-blocked" | "aborted" | "other";
export function problemFor(error: string): RecognitionProblem {
  switch (error) {
    case "not-allowed":
      return "denied";
    case "service-not-allowed":
      return "service-blocked";
    case "no-speech":
      return "no-speech";
    case "audio-capture":
      return "no-microphone";
    case "network":
      return "network";
    case "language-not-supported":
      return "language";
    case "aborted":
      return "aborted";
    default:
      return "other";
  }
}
