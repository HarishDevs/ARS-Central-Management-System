"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ActiveField } from "@/features/voice/useActiveInput";
import type { VoiceSession, VoiceSessionState } from "@/features/voice/session";
import type { VoiceLanguage } from "@/features/voice/languages";
import type { VoicePrivacyMode } from "@/features/voice/config";

// v1.129.0 (D-807): the one dictation session of the page (owner's spec
// "Session management"): starting another closes the first; it is closed on
// unmount, route change, hidden tab, a closed or disabled field (checked each
// second), and when the microphone permission is revoked. Listeners exist only
// while a session does. The recognition code loads on first use.
export interface VoiceDictation {
  field: ActiveField | null;
  state: VoiceSessionState | null;
  elapsed: number;
  start(field: ActiveField, lang: VoiceLanguage | null): Promise<void>;
  session(): VoiceSession | null;
  dismiss(): void;
}

export function useVoiceDictation({ privacy, noticeSeen, onNoticeAccepted, routeKey }: { privacy: VoicePrivacyMode; noticeSeen: boolean; onNoticeAccepted: () => void; routeKey: string }): VoiceDictation {
  const sessionRef = useRef<VoiceSession | null>(null);
  const [field, setField] = useState<ActiveField | null>(null);
  const [state, setState] = useState<VoiceSessionState | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const noticeRef = useRef(noticeSeen);
  noticeRef.current = noticeSeen;
  const acceptedRef = useRef(onNoticeAccepted);
  acceptedRef.current = onNoticeAccepted;

  const dismiss = useCallback(() => {
    sessionRef.current?.destroy();
    sessionRef.current = null;
    setField(null);
    setState(null);
    setElapsed(0);
  }, []);

  const start = useCallback(
    async (next: ActiveField, lang: VoiceLanguage | null) => {
      sessionRef.current?.destroy();
      sessionRef.current = null;
      const engine = await import("@/features/voice/engine");
      const adapter = engine.adapterFor(next.element, next.kind);
      if (!adapter) return;
      const session = new engine.VoiceSession({
        ctor: engine.speechConstructor(),
        adapter,
        lang,
        privacy,
        noticeSeen: noticeRef.current,
        onNoticeAccepted: () => acceptedRef.current(),
        onChange: (snapshot) => {
          if (sessionRef.current === session) setState(snapshot);
        },
      });
      sessionRef.current = session;
      setField(next);
      setState(session.snapshot);
      setElapsed(0);
      await session.begin();
    },
    [privacy],
  );

  // A new page closes the session (route change).
  const firstRoute = useRef(routeKey);
  useEffect(() => {
    if (routeKey === firstRoute.current) return;
    firstRoute.current = routeKey;
    dismiss();
  }, [routeKey, dismiss]);

  // Unmount.
  useEffect(() => () => sessionRef.current?.destroy(), []);

  const live = state !== null;
  const listening = state?.phase === "listening";
  useEffect(() => {
    if (!live) return;
    const session = sessionRef.current;
    const onHidden = () => {
      if (document.visibilityState === "hidden") session?.close();
    };
    document.addEventListener("visibilitychange", onHidden);
    // The field closed (dialog shut, row removed) or became read-only / disabled.
    const timer = window.setInterval(() => {
      const current = sessionRef.current;
      if (!current) return;
      if (field && !fieldAlive(field.element) && ["checking", "notice", "requesting", "listening", "paused", "processing", "download", "downloading", "language"].includes(current.snapshot.phase)) current.close("field-gone");
      setElapsed(current.elapsed());
    }, 1000);
    // Permission revoked while listening.
    let permission: PermissionStatus | null = null;
    const onPermission = () => {
      if (permission?.state === "denied") sessionRef.current?.close("denied");
    };
    if (navigator.permissions?.query) {
      navigator.permissions
        .query({ name: "microphone" as PermissionName })
        .then((status) => {
          permission = status;
          status.addEventListener("change", onPermission);
        })
        .catch(() => undefined);
    }
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.clearInterval(timer);
      permission?.removeEventListener("change", onPermission);
    };
  }, [live, field]);

  useEffect(() => {
    if (listening) setElapsed(sessionRef.current?.elapsed() ?? 0);
  }, [listening]);

  const session = useCallback(() => sessionRef.current, []);
  return { field, state, elapsed, start, session, dismiss };
}

function fieldAlive(element: HTMLElement): boolean {
  if (!element.isConnected) return false;
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) return !element.disabled && !element.readOnly;
  return element.isContentEditable && element.getAttribute("aria-disabled") !== "true";
}
