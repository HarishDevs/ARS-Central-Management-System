"use client";

import { useEffect, useState } from "react";
import { describeField, voiceFieldKind, type VoiceFieldKind } from "@/features/voice/eligibility";
import { richTextTarget } from "@/features/voice/rich-registry";

// v1.129.0 (D-805): the eligible field that has focus now (one focusin /
// focusout listener pair for the whole app; nothing per field), so every
// field in every module, and every future one, gets the microphone without
// a change of its own.
export interface ActiveField {
  element: HTMLElement;
  kind: VoiceFieldKind;
}

export const VOICE_UI = "[data-voice-ui]";

export function eligibleField(target: EventTarget | null, excluded: readonly string[]): ActiveField | null {
  if (!(target instanceof HTMLElement) || target.closest(VOICE_UI)) return null;
  const rich = richTextTarget(target);
  const element = rich ? rich.root : target;
  const descriptor = describeField(element, excluded, Boolean(rich));
  const kind = descriptor ? voiceFieldKind(descriptor) : null;
  return kind ? { element, kind } : null;
}

export function useActiveInput(excluded: readonly string[]): ActiveField | null {
  const [active, setActive] = useState<ActiveField | null>(null);
  const key = excluded.join("\n");
  useEffect(() => {
    const rules = key ? key.split("\n") : [];
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest(VOICE_UI)) return; // the panel's own controls
      const field = eligibleField(target, rules);
      setActive((current) => (field && current?.element === field.element ? current : field));
    };
    const onFocusOut = (event: FocusEvent) => {
      if (event.relatedTarget) return; // focusin of the next element decides
      window.setTimeout(() => {
        const now = document.activeElement;
        if (!now || now === document.body) setActive(null);
      }, 0);
    };
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    setActive(eligibleField(document.activeElement, rules));
    return () => {
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
    };
  }, [key]);
  return active;
}
