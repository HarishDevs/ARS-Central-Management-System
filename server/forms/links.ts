// v1.113.0 (D-659, owner 7 Dec 2026: "Link fields shown as clickable links"):
// the one rule for turning a stored Link (URL) field value into an address
// people can open. Pure and unit-tested. Only http and https (and mailto when
// the caller allows it) become a link; anything else (javascript:, data:,
// vbscript:, a relative path, a bare word) stays plain text, so a value that
// slipped past the form check (old data, an import, a Super Admin edit) can
// never run script. The href returned is the parsed URL's own text, so what
// the browser opens is exactly what was checked.
export interface SafeHrefOptions {
  mailto?: boolean;
}

const MAILTO = /^mailto:[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/i;

export function safeHref(value: unknown, options: SafeHrefOptions = {}): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > 2048) return null;
  // Control characters and spaces inside a scheme are how "java\tscript:" tricks work: refuse them.
  if (/[\u0000-\u001f\u007f]/.test(text)) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol === "http:" || url.protocol === "https:") return url.hostname ? url.href : null;
  if (options.mailto && url.protocol === "mailto:" && MAILTO.test(text)) return text;
  return null;
}

// What a view shows for a Link field: a link, plain text, or nothing ("—").
export type LinkView = { kind: "link"; href: string; text: string } | { kind: "text"; text: string } | { kind: "empty" };

export function linkView(value: unknown, options: SafeHrefOptions = {}): LinkView {
  const text = typeof value === "string" ? value.trim() : value === null || value === undefined ? "" : String(value).trim();
  // "—" is what displayValue gives for no value.
  if (!text || text === "—") return { kind: "empty" };
  const href = safeHref(text, options);
  return href ? { kind: "link", href, text } : { kind: "text", text };
}
