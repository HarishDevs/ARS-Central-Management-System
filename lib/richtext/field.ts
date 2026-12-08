import { isRichHtml } from "@/lib/richtext/detect";
import { sanitizeRichHtml } from "@/lib/richtext/sanitize";
import { htmlToText, plainText } from "@/lib/richtext/text";

// v1.114.0: the server's check for every long-text value it saves. A plain
// value is checked exactly as before (its length). A rich value is
// sanitised (lib/richtext/sanitize.ts), then two limits apply:
//   - the words a person typed (plain-text length) stay within the field's
//     existing maximum, so formatting never shortens what can be written;
//   - the stored HTML stays within the column (TEXT holds 65,535 bytes; the
//     limit leaves room for multi-byte characters).
export const HTML_MAX_BYTES = 60_000;
export const HTML_MAX_BYTES_LARGE = 2_000_000; // MEDIUMTEXT columns (notes, pages)

export type LongTextCheck = { ok: true; value: string } | { ok: false; error: string };

// v1.118.0 (D-689): a form posts its fields as multipart data, which writes
// every line end as CR LF. Kept, the CR printed as "?" in PDFs and counted
// twice towards the limit; a saved long text now always uses LF only.
export const oneLineEnd = (raw: string | null | undefined) => (raw ?? "").replace(/\r\n?/g, "\n");
const bytes = (value: string) => new TextEncoder().encode(value).length;
const startsWithBlock = (value: string) => isRichHtml(value);

export function cleanLongText(raw: string | null | undefined, limits: { maxText: number; maxHtmlBytes?: number }): LongTextCheck {
  const value = oneLineEnd(raw).trim();
  if (!value) return { ok: true, value: "" };
  if (!isRichHtml(value)) {
    if (value.length > limits.maxText) return { ok: false, error: `Use ${limits.maxText.toLocaleString("en-IN")} characters or fewer.` };
    return { ok: true, value };
  }
  let html = sanitizeRichHtml(value);
  const words = htmlToText(html);
  const hasContent = Boolean(words.trim()) || /<(?:img|hr|table)\b/.test(html);
  if (!hasContent) return { ok: true, value: "" };
  // Whatever the sanitiser left stays recognisably rich.
  if (!startsWithBlock(html)) html = `<div>${html}</div>`;
  if (words.length > limits.maxText) return { ok: false, error: `Use ${limits.maxText.toLocaleString("en-IN")} characters or fewer.` };
  if (bytes(html) > (limits.maxHtmlBytes ?? HTML_MAX_BYTES)) return { ok: false, error: "The formatting makes this too long to save. Remove some formatting, tables or pictures." };
  return { ok: true, value: html };
}

// For the save paths that used to cut the text silently (value.slice(0, n)):
// never cut HTML part-way through a tag. Rich text that fits is sanitised
// and kept; too long, it is kept as plain text, cut.
export function fitLongText(raw: string | null | undefined, maxText: number, maxHtmlBytes = HTML_MAX_BYTES): string {
  const value = oneLineEnd(raw).trim();
  if (!value) return "";
  if (!isRichHtml(value)) return value.slice(0, maxText);
  const checked = cleanLongText(value, { maxText, maxHtmlBytes });
  return checked.ok ? checked.value : plainText(sanitizeRichHtml(value)).slice(0, maxText);
}

// Throwing form, for services that validate with exceptions.
export function requireLongText(raw: string | null | undefined, limits: { maxText: number; maxHtmlBytes?: number }, fail: (message: string) => never): string {
  const checked = cleanLongText(raw, limits);
  if (!checked.ok) fail(checked.error);
  return (checked as { value: string }).value;
}
