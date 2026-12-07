import { parseDocument } from "htmlparser2";

// v1.114.0: the one allowlist sanitiser for rich long text. Used on the
// SERVER on every save (lib/richtext/field.ts) and again on every render
// (features/work/RichText.tsx), in the browser and on the server alike, so
// a value that slipped past one check (an old row, a direct database edit)
// is still made safe when shown.
//
// How it is safe: the input is parsed into a tree (htmlparser2) and a new
// document is WRITTEN from that tree: only allowlisted tags, only allowlisted
// attributes with validated values, only the CSS properties the editor uses
// with strictly matched values, and every text and attribute value escaped.
// Nothing of the input is copied through as raw markup, so parser
// differences cannot smuggle markup through (the output has no raw-text
// elements: no script, style, textarea, title, noscript, iframe, svg, math).
//   - Dangerous elements are dropped WITH their content (script, style,
//     iframe, object, embed, form controls, svg, math, template…).
//   - Other unknown elements (font, center, Word's o:p…) are unwrapped: their
//     text stays, the tag goes.
//   - No event handlers, no class / id (no borrowing the app's styles), no
//     javascript: / data: / vbscript: URLs. Links: http, https, mailto only,
//     always rel="noopener noreferrer nofollow"; target only _blank.
//     Images: only this app's own uploaded images (/api/rich-images/<token>);
//     the page's Content-Security-Policy (img-src 'self') is kept as it is.
//   - Task-list checkboxes are always disabled and never named.
//   - Depth and size are bounded (DoS).

type Attribs = Record<string, string>;
type DomNode = { type: string; data?: string; name?: string; attribs?: Attribs; children?: DomNode[] };

export const MAX_INPUT_BYTES = 600_000;
const MAX_DEPTH = 40;

const DROP_WITH_CONTENT = new Set([
  "script", "style", "iframe", "frame", "frameset", "object", "embed", "applet", "noscript", "noembed", "noframes", "template", "textarea", "title", "xmp", "plaintext", "svg", "math", "select", "option", "optgroup", "button", "form", "head", "meta", "link", "base", "audio", "video", "source", "track", "canvas", "map", "area", "portal", "dialog", "slot",
]);

// tag → allowed attributes (besides the global ones below).
const TAGS: Record<string, readonly string[]> = {
  p: [], br: [], strong: [], b: [], em: [], i: [], u: [], s: [], strike: [], del: [], sup: [], sub: [], code: [], pre: [],
  span: ["data-type", "data-id", "data-label", "data-mention"],
  mark: ["data-color"],
  a: ["href", "target", "title"],
  h1: [], h2: [], h3: [], h4: [], h5: [], h6: [],
  ul: ["data-type"], ol: ["start", "type"], li: ["data-type", "data-checked"],
  blockquote: [], hr: [], div: [], label: [], input: ["type", "checked"],
  table: [], colgroup: [], col: ["span"], thead: [], tbody: [], tfoot: [], tr: [],
  th: ["colspan", "rowspan", "colwidth"], td: ["colspan", "rowspan", "colwidth"],
  img: ["src", "alt", "title", "width", "height"],
};
const GLOBAL = ["style", "dir"];
const VOID = new Set(["br", "hr", "img", "input", "col"]);

// ---- CSS -------------------------------------------------------------------------------
const COLOR = /^(?:#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*(?:,\s*(?:0|1|0?\.\d{1,3})\s*)?\)|[a-z]{3,20})$/i;
const LENGTH = "(?:0|\\d{1,4}(?:\\.\\d{1,2})?(?:px|pt|em|rem|%))";
const LEN = new RegExp(`^${LENGTH}$`, "i");
const LEN_OR_AUTO = new RegExp(`^(?:${LENGTH}|auto)$`, "i");
const LEN_1_4 = new RegExp(`^${LENGTH}(?:\\s+${LENGTH}){0,3}$`, "i");
const BORDER_STYLE = /^(?:none|solid|dashed|dotted|double)$/i;
const BORDER = new RegExp(`^(?:(?:${LENGTH}|thin|medium|thick)\\s+)?(?:none|solid|dashed|dotted|double)(?:\\s+(?:#[0-9a-f]{3,8}|rgba?\\([\\d\\s.,%]{5,40}\\)|[a-z]{3,20}))?$`, "i");
const FONT_FAMILY = /^[a-z0-9 ,'"-]{1,200}$/i;
const STYLE_RULES: Record<string, RegExp> = {
  color: COLOR,
  "background-color": COLOR,
  "font-family": FONT_FAMILY,
  "font-size": /^(?:\d{1,3}(?:\.\d{1,2})?(?:px|pt|em|rem|%)|x?x-small|small|medium|large|x?x-large)$/i,
  "font-weight": /^(?:normal|bold|bolder|lighter|[1-9]00)$/i,
  "font-style": /^(?:normal|italic|oblique)$/i,
  "text-decoration": /^(?:none|underline|line-through|underline line-through|line-through underline)$/i,
  "text-decoration-line": /^(?:none|underline|line-through|underline line-through|line-through underline)$/i,
  "text-align": /^(?:left|center|right|justify|start|end)$/i,
  "vertical-align": /^(?:top|middle|bottom|baseline|super|sub|text-top|text-bottom)$/i,
  "line-height": /^(?:normal|\d(?:\.\d{1,2})?|\d{1,3}%|\d{1,3}(?:px|pt))$/i,
  "margin-top": LEN, "margin-bottom": LEN, "margin-left": LEN, "margin-right": LEN_OR_AUTO, margin: LEN_1_4,
  "padding-left": LEN, padding: LEN_1_4, "padding-top": LEN, "padding-bottom": LEN, "padding-right": LEN,
  "text-indent": LEN,
  width: LEN_OR_AUTO, "min-width": LEN, "max-width": LEN, height: LEN_OR_AUTO,
  border: BORDER, "border-top": BORDER, "border-bottom": BORDER, "border-left": BORDER, "border-right": BORDER,
  "border-style": BORDER_STYLE, "border-top-style": BORDER_STYLE,
  "border-color": COLOR, "border-top-color": COLOR,
  "border-width": LEN, "border-top-width": LEN,
  "border-collapse": /^(?:collapse|separate)$/i,
  "list-style-type": /^(?:disc|circle|square|decimal|lower-alpha|upper-alpha|lower-roman|upper-roman|lower-latin|upper-latin|none)$/i,
  float: /^(?:left|right|none)$/i,
  display: /^(?:block|inline-block|inline|table)$/i,
  direction: /^(?:ltr|rtl)$/i,
  "white-space": /^(?:normal|pre-wrap|nowrap)$/i,
};
const FORBIDDEN_IN_CSS = /url\s*\(|expression\s*\(|\\|\/\*|@|<|>|javascript:|behavio|-moz-binding|var\s*\(|attr\s*\(|image-set|env\s*\(/i;

export function cleanStyle(style: string): string {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const declaration of style.split(";")) {
    const at = declaration.indexOf(":");
    if (at < 1) continue;
    const property = declaration.slice(0, at).trim().toLowerCase();
    const value = declaration.slice(at + 1).replace(/!important/gi, "").trim().replace(/\s+/g, " ");
    const rule = STYLE_RULES[property];
    if (!rule || !value || value.length > 200 || FORBIDDEN_IN_CSS.test(value) || seen.has(property)) continue;
    // color: inherit is written by the highlight mark; currentcolor / transparent too.
    if ((property === "color" || property === "background-color") && /^(?:inherit|transparent|currentcolor)$/i.test(value)) {
      out.push(`${property}: ${value.toLowerCase()}`);
      seen.add(property);
      continue;
    }
    if (!rule.test(value)) continue;
    seen.add(property);
    out.push(`${property}: ${value}`);
  }
  return out.join("; ");
}

// ---- URLs ------------------------------------------------------------------------------
// Control characters and spaces are removed before the scheme is checked
// ("java\tscript:" is javascript:).
const INVISIBLE = new RegExp(`[\x00-\x20\x7f-\x9f${String.fromCharCode(0x200b)}-${String.fromCharCode(0x200f)}${String.fromCharCode(0x2028, 0x2029, 0xfeff)}]`, "g");
const strip = (value: string) => value.replace(INVISIBLE, "");
export function safeHref(raw: string): string | null {
  const value = raw.trim();
  if (!value || value.length > 2000) return null;
  const compact = strip(value);
  if (!/^(?:https?:\/\/[^/\s]|mailto:[^\s])/i.test(compact)) return null;
  if (/[<>"`]/.test(value)) return null;
  return value.replace(/\s/g, (space) => encodeURIComponent(space));
}
export const RICH_IMAGE_SRC = /^\/api\/rich-images\/[A-Za-z0-9_-]{43}$/;
export function safeImageSrc(raw: string): string | null {
  const value = strip(raw.trim());
  return RICH_IMAGE_SRC.test(value) ? value : null;
}

// ---- escaping ---------------------------------------------------------------------------
export const escapeText = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const escapeAttr = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/'/g, "&#39;");

// ---- attributes --------------------------------------------------------------------------
const INT = (min: number, max: number) => (value: string) => (/^\d{1,4}$/.test(value.trim()) && Number(value) >= min && Number(value) <= max ? String(Number(value)) : null);
const MENTION_TOKEN = /^@(?:\[[^\]\n<>]{1,80}\]\(user:\d{1,10}\)|[A-Za-z0-9][A-Za-z0-9._-]{1,39})$/;
function cleanAttr(tag: string, name: string, raw: string): string | null {
  const value = raw.replace(/[\u0000]/g, "");
  switch (name) {
    case "style": {
      const cleaned = cleanStyle(value);
      return cleaned || null;
    }
    case "dir":
      return /^(?:ltr|rtl|auto)$/i.test(value) ? value.toLowerCase() : null;
    case "href":
      return tag === "a" ? safeHref(value) : null;
    case "target":
      return value === "_blank" ? "_blank" : null;
    case "title":
    case "alt":
      return value.slice(0, 300);
    case "src":
      return tag === "img" ? safeImageSrc(value) : null;
    case "width":
    case "height":
      return INT(1, 4000)(value);
    case "start":
      return INT(0, 9999)(value);
    case "type":
      if (tag === "input") return value.toLowerCase() === "checkbox" ? "checkbox" : null;
      return tag === "ol" && /^[1aAiI]$/.test(value) ? value : null;
    case "checked":
      return tag === "input" ? "checked" : null;
    case "colspan":
    case "rowspan":
      return INT(1, 50)(value);
    case "span":
      return INT(1, 50)(value);
    case "colwidth":
      return /^\d{1,4}(?:,\d{1,4}){0,49}$/.test(value) ? value : null;
    case "data-type":
      return /^(?:mention|taskList|taskItem)$/.test(value) ? value : null;
    case "data-checked":
      return value === "true" || value === "false" ? value : null;
    case "data-color":
      return COLOR.test(value) ? value : null;
    case "data-id":
      return /^[A-Za-z0-9._-]{1,40}$/.test(value) ? value : null;
    case "data-label":
      return value.replace(/[<>]/g, "").slice(0, 80) || null;
    case "data-mention":
      return MENTION_TOKEN.test(value) ? value : null;
    default:
      return null;
  }
}

function writeElement(node: DomNode, depth: number, out: string[]): void {
  const tag = (node.name ?? "").toLowerCase();
  if (DROP_WITH_CONTENT.has(tag)) return;
  const allowed = TAGS[tag];
  if (!allowed || depth > MAX_DEPTH) {
    // Unknown (font, center, o:p…) or too deep: keep its words only.
    writeChildren(node.children ?? [], depth + 1, out);
    return;
  }
  const attribs = node.attribs ?? {};
  const parts: string[] = [];
  for (const [rawName, rawValue] of Object.entries(attribs)) {
    const name = rawName.toLowerCase();
    if (!GLOBAL.includes(name) && !allowed.includes(name)) continue;
    const value = cleanAttr(tag, name, rawValue ?? "");
    if (value === null) continue;
    parts.push(name === "checked" ? "checked" : `${name}="${escapeAttr(value)}"`);
  }
  if (tag === "a") {
    if (!parts.some((part) => part.startsWith("href="))) {
      // A link without a safe address keeps only its words.
      writeChildren(node.children ?? [], depth + 1, out);
      return;
    }
    parts.push('rel="noopener noreferrer nofollow"');
  }
  if (tag === "img" && !parts.some((part) => part.startsWith("src="))) return;
  if (tag === "input") {
    if (!parts.includes('type="checkbox"')) return;
    parts.push("disabled");
  }
  out.push(`<${tag}${parts.length ? ` ${parts.join(" ")}` : ""}>`);
  if (VOID.has(tag)) return;
  writeChildren(node.children ?? [], depth + 1, out);
  out.push(`</${tag}>`);
}

function writeChildren(children: readonly DomNode[], depth: number, out: string[]): void {
  for (const child of children) {
    if (child.type === "text") out.push(escapeText(child.data ?? ""));
    else if (child.type === "tag") writeElement(child, depth, out);
    // script / style elements (their own node types), comments, CDATA and
    // directives are dropped.
  }
}

export function parseHtml(html: string): DomNode[] {
  const document = parseDocument(html, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true, recognizeSelfClosing: false, xmlMode: false });
  return (document.children ?? []) as unknown as DomNode[];
}
export type { DomNode };

// The sanitised HTML (an empty string when nothing is left).
export function sanitizeRichHtml(html: string): string {
  if (typeof html !== "string" || !html) return "";
  const input = html.length > MAX_INPUT_BYTES ? html.slice(0, MAX_INPUT_BYTES) : html;
  const out: string[] = [];
  writeChildren(parseHtml(input), 0, out);
  return out.join("").trim();
}
