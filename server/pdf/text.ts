import { containsEditorHtml, isRichHtml } from "@/lib/richtext/detect";
import { plainTextAnywhere } from "@/lib/richtext/text";

// v1.118.0 (D-689; owner, 8 Dec 2026: the request summary PDF printed "?" at
// the end of lines and on blank lines). The ONE text sanitiser for every
// pdf-lib output (request summary, report centre, overdue and team overdue
// PDFs). pdf-lib's built-in Helvetica writes WinAnsi only; anything else used
// to become "?". Now:
//   - a formatted (rich) value prints as its words, lists as "•" lines;
//   - line ends are normalised (\r\n and \r → \n; U+2028 / U+2029 → \n);
//   - no-break and other wide spaces become a plain space; zero-width
//     characters, the soft hyphen and control characters are dropped;
//   - smart quotes, dashes, the ellipsis, arrows and ₹ become ASCII stand-ins
//     (₹ → "Rs.");
//   - an accented letter outside WinAnsi loses its accent (NFKD); any other
//     character the font can't draw is DROPPED, never written as "?";
//   - more than one blank line in a row becomes one; spaces at a line's end go.
// Pure; unit-tested in tests/pdf/pdf-text.test.ts.

// WinAnsi (CP1252) as Unicode: ASCII, Latin-1 and the 0x80–0x9F extras.
const WIN_ANSI_EXTRA = "€‚ƒ„†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";
const DRAWABLE = new RegExp(`^[\\n\\x20-\\x7E\\xA0-\\xFF${WIN_ANSI_EXTRA}]$`);

const STAND_INS: [RegExp, string][] = [
  [/\r\n?/g, "\n"],
  [/[\u2028\u2029]/g, "\n"],
  [/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, " "],
  [/[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/g, ""],
  [/\t/g, " "],
  [/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g, ""],
  [/₹/g, "Rs."],
  [/[‘’‚‛′]/g, "'"],
  [/[“”„‟″]/g, '"'],
  [/[‐‑‒–—―−]/g, "-"],
  [/…/g, "..."],
  [/→/g, "->"],
  [/←/g, "<-"],
  [/[✓✔]/g, "Yes"],
  [/[✗✘]/g, "No"],
];

function standIn(char: string): string {
  if (DRAWABLE.test(char)) return char;
  const base = char.normalize("NFKD").replace(/[̀-ͯ]/g, "");
  return [...base].every((part) => DRAWABLE.test(part)) ? base : "";
}

// A value as text pdf-lib's Helvetica can draw, with its lines kept.
export function pdfText(value: string | null | undefined): string {
  if (!value) return "";
  const rich = isRichHtml(value) || containsEditorHtml(value);
  let text = plainTextAnywhere(value);
  // The editor's lists print with a bullet, as on the screen.
  if (rich) text = text.replace(/^([ ]*)- /gm, "$1• ");
  for (const [pattern, replacement] of STAND_INS) text = text.replace(pattern, replacement);
  text = Array.from(text, standIn).join("");
  return text
    .split("\n")
    .map((line) => line.replace(/ +$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
}

// A value is "long" (a full-width row in the PDF) when it has more than one
// line or more than about 60 characters.
export const LONG_VALUE_CHARS = 60;
export function isLongValue(value: string): boolean {
  const text = pdfText(value).trim();
  return text.includes("\n") || text.length > LONG_VALUE_CHARS;
}
