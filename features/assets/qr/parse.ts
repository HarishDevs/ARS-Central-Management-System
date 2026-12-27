// v1.128.0 (spec §9): what a scanned or typed value means. Pure (server and
// client), unit-tested in tests/assets/scan-parse.test.ts.
//   - our QR label: any URL whose path is /users/it-assets/q/<22-char token>
//     (the host is not trusted for anything: only the token is looked up);
//   - a typed or printed Asset ID (e.g. ARS-LAP-00012), case-insensitive;
//   - anything else is not ours.

export type ScanTarget = { kind: "TOKEN"; token: string } | { kind: "TAG"; tag: string } | { kind: "INVALID" };

export const QR_PATH_PREFIX = "/users/it-assets/q/";
const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;
const TAG_RE = /^[A-Z0-9][A-Z0-9\-/]{1,39}$/;

export function parseScanValue(raw: string | null | undefined): ScanTarget {
  const value = (raw ?? "").trim().slice(0, 300);
  if (!value) return { kind: "INVALID" };
  const at = value.indexOf(QR_PATH_PREFIX);
  if (at >= 0) {
    // A URL (or a bare path) with our label path: the token is the next path segment.
    const rest = value.slice(at + QR_PATH_PREFIX.length).split(/[/?#]/)[0] ?? "";
    return TOKEN_RE.test(rest) ? { kind: "TOKEN", token: rest } : { kind: "INVALID" };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.includes(" ")) return { kind: "INVALID" };
  const tag = value.toUpperCase();
  return TAG_RE.test(tag) ? { kind: "TAG", tag } : { kind: "INVALID" };
}

// The text a label's QR code carries.
export function qrText(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${QR_PATH_PREFIX}${token}`;
}

// Duplicate-scan prevention: the same value read again within the window is ignored
// (a camera reads the same code many times a second).
export const DUPLICATE_WINDOW_MS = 3000;
export function isDuplicateScan(last: { value: string; at: number } | null, value: string, now: number, windowMs = DUPLICATE_WINDOW_MS): boolean {
  return Boolean(last && last.value === value && now - last.at >= 0 && now - last.at < windowMs);
}

// The device's scan time, kept only when believable (not in the future, at most
// 7 days old: an offline queue); otherwise the server's time is used.
export function believableScanTime(given: string | Date | null | undefined, now: Date = new Date()): Date {
  if (!given) return now;
  const at = given instanceof Date ? given : new Date(given);
  const ms = at.getTime();
  if (!Number.isFinite(ms)) return now;
  if (ms > now.getTime() + 5 * 60_000) return now;
  if (ms < now.getTime() - 7 * 24 * 3600_000) return now;
  return at;
}

export const SCAN_KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;
