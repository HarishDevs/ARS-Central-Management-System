"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CloudOff, RefreshCw, Trash2 } from "lucide-react";
import { Scanner } from "@/features/assets/qr/Scanner";
import { Badge } from "@/features/ui/Display";
import { auditScanAction, lookupAuditAssetAction } from "@/app/users/it-assets/actions-finance";

// v1.128.0 (spec §12, owner decision 7): the auditor's phone screen. Scan the
// QR (or type the Asset ID), check where it is and who has it, send.
// Offline (only while the IT Assets setting "offline scanning" is on): a scan
// that can't be sent is kept on this phone (localStorage, per audit and
// person) with its own scan key and the time it was scanned, shown in the
// "not yet sent" list, and sent when the phone is back online (online event,
// and a retry every 30 s). The server stores each scan key once, so a scan
// sent twice is recorded once; a later scan of the same asset wins.

type Place = { id: number; name: string };
type Person = { id: number; label: string };
type Lookup = { assetId: number; assetLabel: string; onList: boolean; result: string | null; expectedLocationId: number | null; expectedLocationName: string | null; expectedUserId: number | null; expectedUserName: string | null };
type Queued = { scanKey: string; raw: string; scannedAt: string; foundLocationId: string; foundUser: string; condition: string; note: string; state: "waiting" | "sending" | "refused"; message?: string };
type Sent = { key: string; text: string; tone: "success" | "warning" | "danger" };

const CONDITIONS = [
  ["", "Not checked"],
  ["NEW", "New"],
  ["GOOD", "Good"],
  ["FAIR", "Fair"],
  ["POOR", "Poor"],
  ["DAMAGED", "Damaged"],
] as const;

function newKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function AuditScan({ auditId, userId, locations, people, defaultLocationId, offlineAllowed }: { auditId: number; userId: number; locations: Place[]; people: Person[]; defaultLocationId: number | null; offlineAllowed: boolean }) {
  const router = useRouter();
  const storeKey = `ars.audit-scans.${auditId}.${userId}`;
  const [raw, setRaw] = useState<string | null>(null);
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [queue, setQueue] = useState<Queued[]>([]);
  const [sent, setSent] = useState<Sent[]>([]);
  const [online, setOnline] = useState(true);
  const [location, setLocation] = useState(defaultLocationId ? String(defaultLocationId) : "");
  const [holder, setHolder] = useState("EXPECTED");
  const [condition, setCondition] = useState("");
  const [note, setNote] = useState("");
  const syncing = useRef(false);

  // The queue lives in this phone's storage (survives a reload or a closed tab).
  useEffect(() => {
    try {
      const stored = JSON.parse(window.localStorage.getItem(storeKey) ?? "[]") as Queued[];
      if (Array.isArray(stored)) setQueue(stored.map((item) => (item.state === "sending" ? { ...item, state: "waiting" } : item)));
    } catch {
      setQueue([]);
    }
    setOnline(navigator.onLine);
  }, [storeKey]);
  const save = useCallback(
    (next: Queued[]) => {
      setQueue(next);
      try {
        if (next.length) window.localStorage.setItem(storeKey, JSON.stringify(next));
        else window.localStorage.removeItem(storeKey);
      } catch {
        // storage full or blocked: the list on screen still shows them
      }
    },
    [storeKey],
  );
  const queueRef = useRef(queue);
  queueRef.current = queue;

  const note1 = (text: string, tone: Sent["tone"]) => setSent((list) => [{ key: newKey(), text, tone }, ...list].slice(0, 15));

  const send = useCallback(async (item: Queued): Promise<"ok" | "refused" | "network"> => {
    try {
      const result = await auditScanAction({ auditId, raw: item.raw, scanKey: item.scanKey, scannedAt: item.scannedAt, foundLocationId: item.foundLocationId || null, foundUser: item.foundUser || "EXPECTED", condition: item.condition || null, note: item.note || null });
      if (!result || typeof result !== "object") return "network";
      if (result.ok) {
        const outcome = String(result.data?.outcome ?? "");
        note1(result.message ?? "Scan recorded.", outcome === "VERIFIED" ? "success" : outcome === "NOT_FOUND" ? "danger" : "warning");
        return "ok";
      }
      if (result.message === "Not found.") return "refused";
      item.message = result.message;
      return "refused";
    } catch {
      return "network";
    }
  }, [auditId]);

  const sync = useCallback(async () => {
    if (syncing.current || !navigator.onLine) return;
    syncing.current = true;
    try {
      for (const item of [...queueRef.current]) {
        if (item.state === "refused") continue;
        save(queueRef.current.map((q) => (q.scanKey === item.scanKey ? { ...q, state: "sending" } : q)));
        const outcome = await send(item);
        if (outcome === "network") {
          save(queueRef.current.map((q) => (q.scanKey === item.scanKey ? { ...q, state: "waiting" } : q)));
          break;
        }
        save(outcome === "ok" ? queueRef.current.filter((q) => q.scanKey !== item.scanKey) : queueRef.current.map((q) => (q.scanKey === item.scanKey ? { ...q, state: "refused", message: item.message ?? "The server refused this scan." } : q)));
      }
    } finally {
      syncing.current = false;
      router.refresh();
    }
  }, [router, save, send]);

  useEffect(() => {
    const up = () => {
      setOnline(true);
      void sync();
    };
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    const timer = window.setInterval(() => {
      if (queueRef.current.some((item) => item.state === "waiting")) void sync();
    }, 30_000);
    if (queueRef.current.some((item) => item.state === "waiting")) void sync();
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
      window.clearInterval(timer);
    };
  }, [sync]);

  async function scanned(value: string) {
    setProblem(null);
    setLookup(null);
    setRaw(value);
    setHolder("EXPECTED");
    setCondition("");
    setNote("");
    setLocation(defaultLocationId ? String(defaultLocationId) : "");
    if (!navigator.onLine) return; // verify with the defaults; it is queued
    setBusy(true);
    try {
      const result = await lookupAuditAssetAction(auditId, value);
      if (result.ok) {
        const found = result.data as unknown as Lookup;
        setLookup(found);
        if (!defaultLocationId && found.expectedLocationId) setLocation(String(found.expectedLocationId));
      } else {
        setProblem(result.message);
        setRaw(null);
      }
    } catch {
      setProblem(offlineAllowed ? "Couldn't reach the server. You can still verify: the scan is kept on this phone and sent later." : "Couldn't reach the server. Check your connection and scan again.");
      if (!offlineAllowed) setRaw(null);
    } finally {
      setBusy(false);
    }
  }

  async function verify(event: React.FormEvent) {
    event.preventDefault();
    if (!raw) return;
    const item: Queued = { scanKey: newKey(), raw, scannedAt: new Date().toISOString(), foundLocationId: location, foundUser: holder, condition, note: note.trim(), state: "waiting" };
    setBusy(true);
    try {
      if (navigator.onLine) {
        const outcome = await send(item);
        if (outcome === "ok") {
          setRaw(null);
          setLookup(null);
          router.refresh();
          return;
        }
        if (outcome === "refused") {
          setProblem(item.message ?? "The scan wasn't accepted.");
          return;
        }
      }
      if (!offlineAllowed) {
        setProblem("You're offline and offline scanning is switched off for this module. Scan again when you're back online.");
        return;
      }
      save([...queueRef.current, item]);
      note1(`${raw}: kept on this phone, will be sent when you're online.`, "warning");
      setRaw(null);
      setLookup(null);
    } finally {
      setBusy(false);
    }
  }

  const waiting = queue.filter((item) => item.state !== "refused").length;
  return (
    <div className="space-y-5" data-testid="audit-scan">
      {!online && (
        <p className="flex items-center gap-2 rounded-md border border-warning-600/40 bg-warning-50 px-3 py-2 text-label text-warning-700" role="status">
          <CloudOff aria-hidden="true" className="h-4 w-4" /> You&apos;re offline. {offlineAllowed ? "Scans are kept on this phone and sent when you're back online." : "Offline scanning is switched off: scans can't be sent until you're back online."}
        </p>
      )}
      {queue.length > 0 && (
        <section className="card space-y-3 p-4" aria-labelledby="queue-title" data-testid="scan-queue">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="queue-title" className="font-semibold">
              {waiting} scan{waiting === 1 ? "" : "s"} not yet sent
            </h2>
            <button type="button" className="btn-secondary btn-compact" onClick={() => void sync()} disabled={!online}>
              <RefreshCw aria-hidden="true" className="h-4 w-4" /> Send now
            </button>
          </div>
          <ul className="divide-y divide-line">
            {queue.map((item) => (
              <li key={item.scanKey} className="flex flex-wrap items-center justify-between gap-2 py-2 text-label">
                <span className="min-w-0 break-all font-mono">{item.raw}</span>
                <span className="flex items-center gap-2">
                  <Badge tone={item.state === "refused" ? "danger" : item.state === "sending" ? "info" : "warning"}>{item.state === "refused" ? "Not accepted" : item.state === "sending" ? "Sending…" : "Waiting"}</Badge>
                  {item.state === "refused" && (
                    <button type="button" className="btn-ghost btn-compact" aria-label={`Remove ${item.raw} from this phone`} onClick={() => save(queue.filter((q) => q.scanKey !== item.scanKey))}>
                      <Trash2 aria-hidden="true" className="h-4 w-4" />
                    </button>
                  )}
                </span>
                {item.message && <span className="w-full text-caption text-danger-600">{item.message}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {!raw ? (
        <Scanner onScan={scanned} busy={busy} testId="audit-scanner" />
      ) : (
        <form onSubmit={verify} className="card space-y-4 p-4" aria-label="Verify the asset" data-testid="audit-verify">
          <div>
            <p className="text-caption text-ink-muted">Scanned</p>
            <p className="font-semibold" data-testid="verify-asset">
              {lookup?.assetLabel ?? raw}
            </p>
            {lookup && (
              <p className="mt-1 text-label text-ink-muted">
                {lookup.onList ? "On the expected list." : "Not on the expected list: it will be recorded as found here."} Expected at {lookup.expectedLocationName ?? "no location"}, with {lookup.expectedUserName ?? "nobody (in stock)"}.
                {lookup.result && lookup.result !== "PENDING" ? " Already scanned: this scan replaces the earlier one." : ""}
              </p>
            )}
          </div>
          <div>
            <label htmlFor="found-location" className="field-label">
              Where is it?
            </label>
            <select id="found-location" value={location} onChange={(event) => setLocation(event.target.value)} className="field-input">
              <option value="">{defaultLocationId ? "The audit's location" : "Where it is expected"}</option>
              {locations.map((place) => (
                <option key={place.id} value={place.id}>
                  {place.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="found-holder" className="field-label">
              Who has it?
            </label>
            <select id="found-holder" value={holder} onChange={(event) => setHolder(event.target.value)} className="field-input">
              <option value="EXPECTED">{lookup ? `As expected (${lookup.expectedUserName ?? "nobody"})` : "As expected"}</option>
              <option value="NONE">Nobody (in stock / unused)</option>
              {people.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="found-condition" className="field-label">
              Condition
            </label>
            <select id="found-condition" value={condition} onChange={(event) => setCondition(event.target.value)} className="field-input">
              {CONDITIONS.map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="found-note" className="field-label">
              Note <span className="font-normal text-ink-faint">(optional)</span>
            </label>
            <textarea id="found-note" value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={1000} className="field-input" />
          </div>
          <p className="text-caption text-ink-muted">Photos are added from the asset&apos;s page (Documents), not from this screen.</p>
          <div className="flex flex-wrap gap-3">
            <button type="submit" className="btn-primary" disabled={busy} data-testid="verify-send">
              {busy ? "Sending…" : "Record this scan"}
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setRaw(null);
                setLookup(null);
                setProblem(null);
              }}
            >
              Scan another
            </button>
          </div>
        </form>
      )}
      {problem && (
        <p className="text-label text-danger-600" role="alert" data-testid="scan-problem">
          {problem}
        </p>
      )}
      {sent.length > 0 && (
        <section aria-labelledby="sent-title" className="space-y-2">
          <h2 id="sent-title" className="text-label font-semibold">
            This session
          </h2>
          <ul className="space-y-1" role="status" aria-live="polite" data-testid="scan-results">
            {sent.map((item) => (
              <li key={item.key}>
                <Badge tone={item.tone}>{item.text}</Badge>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
