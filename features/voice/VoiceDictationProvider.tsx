"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { guardCall } from "@/features/ui/form";
import { acknowledgeVoiceNoticeAction, saveVoiceLanguageAction } from "@/app/users/voice-actions";
import type { VoiceClientConfig } from "@/features/voice/config";
import { effectiveLanguage, parseLanguageChoice, resolveAutoLanguage, type VoiceLanguageChoice } from "@/features/voice/languages";
import { useActiveInput, VOICE_UI, type ActiveField } from "@/features/voice/useActiveInput";
import { useVoiceDictation } from "@/features/voice/useVoiceDictation";
import { useSpeechRecognition } from "@/features/voice/useSpeechRecognition";
import { VoiceDictationButton } from "@/features/voice/VoiceDictationButton";
import { VoiceDictationPanel } from "@/features/voice/VoiceDictationPanel";
import type { VoicePhase } from "@/features/voice/session";

// v1.129.0 (owner's spec, 27 Dec 2026; D-800..D-809): Global Voice Dictation.
// Mounted once by AppShell (Users, Admin, Super Admin) when Admin has voice
// dictation on. It watches which field has focus (useActiveInput); an
// eligible field shows a microphone over its right edge; pressing it (or
// Ctrl+Shift+Space) starts the page's one dictation session into that field.
// Everything happens in the browser: no audio or words reach ARS-CMS except
// what the person keeps in the field and saves as usual.
const OVERLAY = 'dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"], [popover]';
const STOPPABLE: ReadonlySet<VoicePhase> = new Set(["requesting", "listening", "processing", "paused"]);
const SETTLING: ReadonlySet<VoicePhase> = new Set(["checking", "notice", "download", "downloading", "language"]);
const ENDED: ReadonlySet<VoicePhase> = new Set(["stopped", "no-speech", "denied", "unsupported", "unavailable", "network", "no-microphone", "field-gone", "error", "language"]);

interface Spot {
  mic: { left: number; top: number; size: number } | null;
  panel: { left: number; top: number } | null;
}

// Where the microphone goes: inside the field's right edge, beside (never
// over) a control the page already put there, such as a clear button.
export function micSpot(field: HTMLElement, kind: ActiveField["kind"]): Spot["mic"] {
  const rect = field.getBoundingClientRect();
  if (rect.width < 120 || rect.height < 20 || rect.bottom <= 0 || rect.top >= window.innerHeight) return null;
  const size = rect.height < 34 ? 24 : 28;
  const style = getComputedStyle(field);
  const borderLeft = parseFloat(style.borderLeftWidth) || 0;
  const borderRight = parseFloat(style.borderRightWidth) || 0;
  const scrollbar = kind === "input" ? 0 : Math.max(0, field.offsetWidth - field.clientWidth - borderLeft - borderRight);
  let left = rect.right - borderRight - scrollbar - size - 4;
  const top = kind === "input" || rect.height < 48 ? rect.top + (rect.height - size) / 2 : rect.top + 4;
  const hit = document.elementsFromPoint(left + size / 2, top + size / 2).find((element) => !element.closest(VOICE_UI));
  if (hit && hit !== field && !field.contains(hit) && !hit.contains(field)) {
    const control = hit.closest("button, a, [role='button'], input, select, textarea");
    if (control && control !== field) left = Math.min(left, control.getBoundingClientRect().left - size - 4);
  }
  if (left < rect.left + 48) return null;
  return { left, top, size };
}

function panelSpot(field: HTMLElement, height: number): Spot["panel"] {
  const rect = field.getBoundingClientRect();
  const width = Math.min(352, window.innerWidth - 16);
  const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
  const bottomRoom = window.innerWidth < 768 ? 80 : 8; // the phone's tab bar
  const below = rect.bottom + 6;
  const above = rect.top - 6 - height;
  const top = below + height > window.innerHeight - bottomRoom && above > 8 ? above : below;
  // Always on screen (a fixed panel can't be scrolled to): when the field is near or past an edge, the panel stays at it.
  return { left, top: Math.max(8, Math.min(top, window.innerHeight - bottomRoom - height)) };
}

export function VoiceDictationProvider({ config }: { config: VoiceClientConfig }) {
  const pathname = usePathname() ?? "";
  const active = useActiveInput(config.excluded);
  const { supported } = useSpeechRecognition();
  const [choice, setChoice] = useState<VoiceLanguageChoice>(() => parseLanguageChoice(config.language));
  const [browserLanguages, setBrowserLanguages] = useState<readonly string[]>([]);
  useEffect(() => setBrowserLanguages(navigator.languages?.length ? [...navigator.languages] : [navigator.language]), []);
  const automatic = resolveAutoLanguage(browserLanguages);
  const [noticeSeen, setNoticeSeen] = useState(config.noticeSeen);
  const voice = useVoiceDictation({
    privacy: config.privacy,
    noticeSeen,
    routeKey: pathname,
    onNoticeAccepted: () => {
      setNoticeSeen(true);
      void guardCall(() => acknowledgeVoiceNoticeAction());
    },
  });
  const { dismiss, start, session: currentSession } = voice;
  const phase = voice.state?.phase ?? null;
  const inserted = voice.state?.insertedCount ?? 0;
  const sessionField = voice.state ? voice.field : null;

  // An ended session gives way when another field takes focus; "Done" fades by itself.
  useEffect(() => {
    if (phase && ENDED.has(phase) && active && sessionField && active.element !== sessionField.element) dismiss();
  }, [active, phase, sessionField, dismiss]);
  // A field that left the page (its window closed): nothing to show the bar beside, so it goes too.
  useEffect(() => {
    if (phase === "field-gone" && sessionField && !sessionField.element.isConnected) dismiss();
  }, [phase, sessionField, dismiss]);
  useEffect(() => {
    if (phase !== "stopped" || inserted === 0) return;
    const timer = window.setTimeout(dismiss, 4000);
    return () => window.clearTimeout(timer);
  }, [phase, inserted, dismiss]);

  // The panel stays with the session's field; the microphone follows focus, so another
  // field's microphone (or the shortcut there) ends the first session and starts its own (D-807).
  const target: ActiveField | null = sessionField ?? active;
  const micField: ActiveField | null = active ?? target;
  const sessionElement = useRef<HTMLElement | null>(null);
  sessionElement.current = sessionField?.element ?? null;

  const press = useCallback(
    (field: ActiveField) => {
      const session = currentSession();
      if (session && sessionElement.current === field.element) {
        const current = session.snapshot.phase;
        if (STOPPABLE.has(current)) return session.stop();
        if (SETTLING.has(current)) return dismiss();
      }
      void start(field, effectiveLanguage(choice, browserLanguages));
    },
    [currentSession, dismiss, start, choice, browserLanguages],
  );

  const changeLanguage = useCallback(
    (next: VoiceLanguageChoice) => {
      setChoice(next);
      void guardCall(() => saveVoiceLanguageAction(next));
      const lang = effectiveLanguage(next, browserLanguages);
      if (lang) currentSession()?.setLanguage(lang);
    },
    [currentSession, browserLanguages],
  );

  // Keyboard: Ctrl+Shift+Space (⌘+Shift+Space) in an eligible field starts or stops; Escape stops.
  useEffect(() => {
    if (!target || !micField) return;
    const onKey = (event: KeyboardEvent) => {
      const inField = target.element.contains(document.activeElement) || micField.element.contains(document.activeElement);
      const inPanel = document.activeElement instanceof Element && document.activeElement.closest(VOICE_UI) !== null;
      if (!inField && !inPanel) return;
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && (event.code === "Space" || event.key === " ")) {
        event.preventDefault();
        press(inPanel ? target : micField);
        return;
      }
      const current = currentSession()?.snapshot.phase;
      if (event.key === "Escape" && current && (STOPPABLE.has(current) || SETTLING.has(current))) {
        event.preventDefault();
        event.stopPropagation();
        if (STOPPABLE.has(current)) currentSession()?.stop();
        else dismiss();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [target, micField, press, currentSession, dismiss]);

  // Placement: follows scrolling, resizing and the field's own size while shown.
  const [spot, setSpot] = useState<Spot>({ mic: null, panel: null });
  const panelRef = useRef<HTMLDivElement>(null);
  const probeRef = useRef<HTMLSpanElement>(null);
  const showPanel = voice.state !== null;
  const place = useCallback(() => {
    if (!target || !micField) return setSpot({ mic: null, panel: null });
    // A transformed parent (a drawer sliding in) moves "fixed": the probe at 0,0 measures that offset.
    const offset = probeRef.current?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const mic = micSpot(micField.element, micField.kind);
    const panel = showPanel ? panelSpot(target.element, panelRef.current?.offsetHeight ?? 120) : null;
    setSpot({
      mic: mic && { ...mic, left: mic.left - offset.left, top: mic.top - offset.top },
      panel: panel && { left: panel.left - offset.left, top: panel.top - offset.top },
    });
  }, [target, micField, showPanel]);
  useLayoutEffect(() => {
    place();
  }, [place, phase, voice.state?.interim]);
  useEffect(() => {
    if (!target) return;
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(target.element);
    if (micField && micField.element !== target.element) observer?.observe(micField.element);
    if (panelRef.current) observer?.observe(panelRef.current);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      observer?.disconnect();
    };
  }, [target, micField, place, showPanel]);

  if (!target || !micField || typeof document === "undefined") return null;
  const container = (micField.element.closest(OVERLAY) as HTMLElement | null) ?? document.body;
  const session = currentSession();
  const micIsSession = sessionField !== null && sessionField.element === micField.element;
  const shownPhase: VoicePhase | null = micIsSession ? phase : supported === false ? "unsupported" : null;
  return createPortal(
    <>
      <span ref={probeRef} aria-hidden="true" data-voice-ui="" className="pointer-events-none fixed left-0 top-0 h-0 w-0" />
      {spot.mic && <VoiceDictationButton phase={shownPhase} size={spot.mic.size} style={{ left: spot.mic.left, top: spot.mic.top }} onPress={() => press(micField)} />}
      {voice.state && session && (
        <VoiceDictationPanel
          ref={panelRef}
          state={voice.state}
          elapsed={voice.elapsed}
          privacy={config.privacy}
          choice={choice}
          automatic={automatic}
          style={spot.panel ? { left: spot.panel.left, top: spot.panel.top } : { visibility: "hidden", left: 0, top: 0 }}
          actions={{
            stop: () => session.stop(),
            pause: () => session.pause(),
            resume: () => session.resume(),
            retry: () => session.retry(),
            acceptNotice: () => session.acceptNotice(),
            download: () => void session.download(),
            close: dismiss,
            language: changeLanguage,
          }}
        />
      )}
    </>,
    container,
  );
}
