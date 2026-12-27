"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Camera, CameraOff, RefreshCw, SwitchCamera } from "lucide-react";
import { isDuplicateScan } from "@/features/assets/qr/parse";
import { loadFallbackDetector, type QrDetector } from "@/features/assets/qr/fallback";

// v1.128.0 (spec §9, module 12): the phone camera QR scanner, reusable (the
// scan page, audit scanning). It:
//   - explains before asking for the camera, and says what to do when the
//     camera is refused, blocked by the site's settings, busy or missing
//     (with "Try again");
//   - switches between cameras (the back camera first: facingMode
//     "environment"; then every camera enumerateDevices() lists);
//   - reads QR codes with the browser's BarcodeDetector, or the vetted
//     fallback decoder once the lead wires one (fallback.ts; none yet);
//   - ignores the same code read again within 3 s (a camera reads it many
//     times a second), and confirms a read (vibration where supported, a
//     visible flash and an announcement);
//   - always offers manual Asset ID entry.
// It hands each new value to onScan; the caller records it (and handles
// network errors). The camera stops when the page is hidden or left.

type CameraState = "idle" | "starting" | "on" | "denied" | "blocked" | "unavailable" | "busy" | "nodecoder" | "error";

const MESSAGES: Record<Exclude<CameraState, "idle" | "starting" | "on">, string> = {
  denied: "Camera permission was refused. Allow the camera for this site in your browser's settings (the lock or camera icon next to the address), then try again. You can also type the Asset ID below.",
  blocked: "The camera is turned off for this site by its security settings. Type the Asset ID below instead, and tell IT.",
  unavailable: "No camera was found on this device. Type the Asset ID below instead.",
  busy: "The camera is in use by another app or tab. Close it there, then try again.",
  nodecoder: "This browser can't read QR codes from the camera yet. Type the Asset ID printed under the QR code below.",
  error: "The camera couldn't be started. Try again, or type the Asset ID below.",
};

interface NativeDetectorCtor {
  new (options: { formats: string[] }): QrDetector;
  getSupportedFormats?: () => Promise<string[]>;
}

async function makeDetector(): Promise<QrDetector | null> {
  const native = (globalThis as { BarcodeDetector?: NativeDetectorCtor }).BarcodeDetector;
  if (native) {
    try {
      const formats = (await native.getSupportedFormats?.()) ?? ["qr_code"];
      if (formats.includes("qr_code")) return new native({ formats: ["qr_code"] });
    } catch {
      // fall through to the fallback decoder
    }
  }
  return loadFallbackDetector();
}

function cameraPolicyAllowed(): boolean {
  const doc = document as Document & { permissionsPolicy?: { allowsFeature(feature: string): boolean }; featurePolicy?: { allowsFeature(feature: string): boolean } };
  const policy = doc.permissionsPolicy ?? doc.featurePolicy;
  try {
    return policy ? policy.allowsFeature("camera") : true;
  } catch {
    return true;
  }
}

export function Scanner({ onScan, busy = false, manualLabel = "Asset ID", testId = "qr-scanner" }: { onScan: (value: string) => void | Promise<void>; busy?: boolean; manualLabel?: string; testId?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const detector = useRef<QrDetector | null>(null);
  const loop = useRef<number | null>(null);
  const last = useRef<{ value: string; at: number } | null>(null);
  const [state, setState] = useState<CameraState>("idle");
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [cameraId, setCameraId] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);
  const [announce, setAnnounce] = useState("");
  const [manual, setManual] = useState("");
  const manualId = useId();
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  const stop = useCallback(() => {
    if (loop.current !== null) window.clearTimeout(loop.current);
    loop.current = null;
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
  }, []);

  const accept = useCallback((value: string) => {
    const now = Date.now();
    if (isDuplicateScan(last.current, value, now)) return;
    last.current = { value, at: now };
    if (typeof navigator.vibrate === "function") navigator.vibrate(80);
    setFlash(true);
    window.setTimeout(() => setFlash(false), 450);
    setAnnounce("Code read.");
    void onScanRef.current(value);
  }, []);

  const tick = useCallback(() => {
    const el = video.current;
    const reader = detector.current;
    if (!el || !reader || !stream.current) return;
    const next = () => {
      loop.current = window.setTimeout(tick, 200);
    };
    if (el.readyState < 2) return next();
    reader
      .detect(el)
      .then((codes) => {
        const value = codes.find((code) => code.rawValue)?.rawValue;
        if (value) accept(value);
      })
      .catch(() => undefined)
      .finally(() => {
        if (stream.current) next();
      });
  }, [accept]);

  const start = useCallback(
    async (deviceId: string | null) => {
      stop();
      if (!navigator.mediaDevices?.getUserMedia) return setState("unavailable");
      if (!cameraPolicyAllowed()) return setState("blocked");
      setState("starting");
      detector.current ??= await makeDetector();
      if (!detector.current) return setState("nodecoder");
      try {
        const media = await navigator.mediaDevices.getUserMedia({ video: deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: "environment" } }, audio: false });
        stream.current = media;
        const el = video.current;
        if (el) {
          el.srcObject = media;
          await el.play().catch(() => undefined);
        }
        // Labels and the full list are known only once permission is given.
        const devices = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === "videoinput");
        setCameras(devices);
        setCameraId(media.getVideoTracks()[0]?.getSettings().deviceId ?? deviceId);
        setState("on");
        tick();
      } catch (error) {
        const name = (error as { name?: string })?.name ?? "";
        stop();
        if (name === "NotAllowedError" || name === "SecurityError") setState(cameraPolicyAllowed() ? "denied" : "blocked");
        else if (name === "NotFoundError" || name === "OverconstrainedError") setState("unavailable");
        else if (name === "NotReadableError" || name === "AbortError") setState("busy");
        else setState("error");
      }
    },
    [stop, tick],
  );

  // The camera stops when the tab is hidden and when the scanner goes away.
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === "hidden" && stream.current) {
        stop();
        setState("idle");
      }
    };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      stop();
    };
  }, [stop]);

  const switchCamera = () => {
    if (cameras.length < 2) return;
    const index = cameras.findIndex((camera) => camera.deviceId === cameraId);
    const next = cameras[(index + 1) % cameras.length];
    if (next) void start(next.deviceId);
  };

  const submitManual = (event: React.FormEvent) => {
    event.preventDefault();
    const value = manual.trim();
    if (!value) return;
    last.current = null; // a typed value is always sent
    accept(value);
    setManual("");
  };

  const on = state === "on";
  return (
    <div className="space-y-4" data-testid={testId}>
      <div className={`relative overflow-hidden rounded-lg border bg-surface-muted ${flash ? "border-success-600 ring-4 ring-success-600/40" : "border-line"}`}>
        <video ref={video} playsInline muted className={`aspect-square w-full object-cover sm:aspect-video ${on ? "" : "hidden"}`} aria-label="Camera view" />
        {on && <span aria-hidden="true" className="pointer-events-none absolute inset-[18%] rounded-lg border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.25)]" />}
        {!on && (
          <div className="flex min-h-48 flex-col items-start justify-center gap-3 p-5">
            {state === "idle" && <p className="text-label">Point the camera at the QR label on the asset. The browser will ask to use the camera; it is used only while this screen is open and nothing is recorded but the code it reads.</p>}
            {state === "starting" && <p className="text-label" role="status">Starting the camera…</p>}
            {state !== "idle" && state !== "starting" && (
              <p className="text-label" role="alert" data-testid="scanner-problem" data-state={state}>
                {MESSAGES[state]}
              </p>
            )}
            {state !== "starting" && state !== "nodecoder" && state !== "blocked" && state !== "unavailable" && (
              <button type="button" className="btn-primary" onClick={() => void start(cameraId)} data-testid="scanner-start">
                {state === "idle" ? <Camera aria-hidden="true" className="h-4 w-4" /> : <RefreshCw aria-hidden="true" className="h-4 w-4" />}
                {state === "idle" ? "Start the camera" : "Try again"}
              </button>
            )}
          </div>
        )}
      </div>
      {on && (
        <div className="flex flex-wrap items-center gap-2">
          {cameras.length > 1 && (
            <button type="button" className="btn-secondary btn-compact" onClick={switchCamera} data-testid="scanner-switch">
              <SwitchCamera aria-hidden="true" className="h-4 w-4" /> Switch camera
            </button>
          )}
          <button
            type="button"
            className="btn-secondary btn-compact"
            onClick={() => {
              stop();
              setState("idle");
            }}
          >
            <CameraOff aria-hidden="true" className="h-4 w-4" /> Stop the camera
          </button>
          {busy && <span className="text-caption text-ink-muted">Checking…</span>}
        </div>
      )}
      <span role="status" aria-live="polite" className="sr-only">
        {announce}
      </span>
      <form onSubmit={submitManual} className="flex flex-wrap items-end gap-2" aria-label="Type the Asset ID" data-testid="scanner-manual">
        <div className="min-w-0 flex-1">
          <label htmlFor={manualId} className="field-label">
            Or type the {manualLabel}
          </label>
          <input id={manualId} value={manual} onChange={(event) => setManual(event.target.value)} className="field-input" placeholder="e.g. ARS-LAP-00012" autoCapitalize="characters" autoComplete="off" spellCheck={false} maxLength={300} enterKeyHint="search" />
        </div>
        <button type="submit" className="btn-secondary" disabled={busy || !manual.trim()}>
          Look up
        </button>
      </form>
    </div>
  );
}
