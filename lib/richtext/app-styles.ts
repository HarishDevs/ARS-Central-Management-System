// v1.118.0 (D-691; owner, 8 Dec 2026). Text copied out of ARS-CMS itself and
// pasted into a formatted box carried the app's own look as inline styles:
// its font stack (Inter, "Inter Fallback", system-ui…), its ink colour
// (rgb(14, 27, 44)) and its white card background. Shown in dark mode that is
// a white box with dark text. These declarations say nothing the reader's
// theme doesn't already say, so they are dropped:
//   - font-family when it is the app's default stack (its first family is Inter);
//   - color when it is the app's default ink, light (#0e1b2c) or dark (#e4eaf2);
//   - background-color when it is pure white or the dark card surface (#131c29).
// Applied (1) when something is pasted into the editor (TipTap
// transformPastedHTML, features/ui/rich/TipTapEditor.tsx), (2) when a stored
// value is shown (features/work/RichText.tsx) or e-mailed (lib/richtext/email.ts),
// and (3) when a stored value is opened in the editor, so a re-save is clean.
// Never on <mark> (the toolbar's highlight) or table cells (the toolbar's
// cell shading): a colour a person picked from the toolbar always stays,
// including white. The allowlist sanitiser (sanitize.ts) is unchanged.
// Pure and isomorphic.

const KEEP_TAGS = new Set(["mark", "td", "th"]);
const INK = ["14,27,44", "228,234,242"]; // --color-text-primary, light and dark
const SURFACE = ["255,255,255", "19,28,41"]; // white, dark --color-surface-white

function rgbOf(raw: string): string | null {
  const value = raw.trim().toLowerCase();
  if (value === "white") return "255,255,255";
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})(ff)?$/.exec(value) ?? /^#([0-9a-f]{3})(f)$/.exec(value);
  if (hex) {
    const digits = hex[1]!.length === 3 ? [...hex[1]!].map((d) => d + d).join("") : hex[1]!;
    return [0, 2, 4].map((at) => parseInt(digits.slice(at, at + 2), 16)).join(",");
  }
  const fn = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(1|1\.0+|100%)\s*)?\)$/.exec(value);
  return fn ? `${Number(fn[1])},${Number(fn[2])},${Number(fn[3])}` : null;
}

export function isAppFontStack(value: string): boolean {
  const first = value.split(",")[0]!.trim().replace(/^['"]|['"]$/g, "").toLowerCase();
  return first === "inter" || first.startsWith("__inter") || first === "inter fallback" || /(^|,)\s*['"]?inter fallback/i.test(value) || first === "var(--font-inter)";
}

// One style attribute's text with the app's default declarations removed.
export function dropAppDefaultDeclarations(style: string): string {
  const kept: string[] = [];
  for (const declaration of style.split(";")) {
    const at = declaration.indexOf(":");
    if (at < 1) continue;
    const property = declaration.slice(0, at).trim().toLowerCase();
    const value = declaration.slice(at + 1).trim();
    if (!value) continue;
    if (property === "font-family" && isAppFontStack(value)) continue;
    if (property === "color" && INK.includes(rgbOf(value) ?? "")) continue;
    if ((property === "background-color" || property === "background") && SURFACE.includes(rgbOf(value) ?? "")) continue;
    kept.push(`${property}: ${value}`);
  }
  return kept.join("; ");
}

const decode = (text: string) => text.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const encode = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/'/g, "&#39;");

// For SANITISED html (sanitize.ts writes every attribute as name="escaped").
export function stripAppDefaultStyles(html: string): string {
  if (!html || !html.includes("style=")) return html;
  return html.replace(/<([a-z][a-z0-9]*)(\s[^>]*?)?\sstyle="([^"]*)"/gi, (whole, tag: string, before: string | undefined, style: string) => {
    if (KEEP_TAGS.has(tag.toLowerCase())) return whole;
    const cleaned = dropAppDefaultDeclarations(decode(style));
    return `<${tag}${before ?? ""}${cleaned ? ` style="${encode(cleaned)}"` : ""}`;
  });
}

// For pasted html in the browser (any markup; DOMParser does the parsing).
export function stripAppDefaultStylesInDom(root: ParentNode): void {
  for (const element of Array.from(root.querySelectorAll<HTMLElement>("[style]"))) {
    if (KEEP_TAGS.has(element.tagName.toLowerCase())) continue;
    const cleaned = dropAppDefaultDeclarations(element.getAttribute("style") ?? "");
    if (cleaned) element.setAttribute("style", cleaned);
    else element.removeAttribute("style");
  }
}
