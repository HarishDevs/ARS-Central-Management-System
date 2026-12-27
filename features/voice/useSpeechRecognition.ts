"use client";

import { useEffect, useState } from "react";

// v1.129.0 (D-800): does this browser offer speech recognition at all?
// Checked after hydration (no window on the server). A cheap presence check;
// the recognition code itself loads on first use (engine.ts).
export function browserHasSpeech(): boolean {
  if (typeof window === "undefined") return false;
  return "SpeechRecognition" in window || "webkitSpeechRecognition" in window;
}

export function useSpeechRecognition(): { supported: boolean | null } {
  const [supported, setSupported] = useState<boolean | null>(null);
  useEffect(() => setSupported(browserHasSpeech()), []);
  return { supported };
}
