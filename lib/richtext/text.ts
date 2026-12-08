import { isRichHtml, containsEditorHtml } from "@/lib/richtext/detect";
import { parseHtml, type DomNode } from "@/lib/richtext/sanitize";

// v1.114.0: rich long text as plain text, for everything that is not a page:
// WhatsApp, push and in-app notification lines, the plain-text part of an
// email, PDFs, exports, search, AI prompts and short list previews. Lines,
// list marks, checklist boxes and table rows are kept; tags never show.
export interface TextOptions {
  // "token": a mention becomes the token it carries (@[Name](user:5) or
  // @LOGINID), so the app's existing mention parsers find it; "label": the
  // visible @Name (the default).
  mentions?: "token" | "label";
}

const NBSP = new RegExp(String.fromCharCode(0xa0), "g");
const BLOCK = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "table", "ul", "ol", "li", "tr", "hr", "thead", "tbody", "tfoot"]);

function walk(nodes: readonly DomNode[], options: TextOptions, out: string[], list: { ordered: boolean; index: number; depth: number } | null): void {
  for (const node of nodes) {
    if (node.type === "text") {
      out.push((node.data ?? "").replace(NBSP, " ").replace(/[ \t\r\n]+/g, " "));
      continue;
    }
    if (node.type !== "tag") continue;
    const tag = node.name ?? "";
    const attribs = node.attribs ?? {};
    const children = node.children ?? [];
    if (["script", "style", "iframe", "object", "template", "svg", "math", "head", "title", "noscript", "textarea", "select"].includes(tag)) continue;
    if (tag === "span" && attribs["data-type"] === "mention") {
      const token = attribs["data-mention"];
      if (options.mentions === "token" && token) out.push(token);
      else out.push(`@${attribs["data-label"] ?? text(children)}`.replace(/^@@/, "@"));
      continue;
    }
    if (tag === "br") {
      out.push("\n");
      continue;
    }
    if (tag === "hr") {
      out.push("\n----------\n");
      continue;
    }
    if (tag === "img") {
      out.push(attribs.alt ? `[Image: ${attribs.alt}]` : "[Image]");
      continue;
    }
    if (tag === "input") {
      out.push(attribs.checked !== undefined ? "[x] " : "[ ] ");
      continue;
    }
    if (tag === "ul" || tag === "ol") {
      out.push("\n");
      const start = Number(attribs.start ?? 1);
      walk(children, options, out, { ordered: tag === "ol", index: Number.isFinite(start) ? start - 1 : 0, depth: (list?.depth ?? -1) + 1 });
      out.push("\n");
      continue;
    }
    if (tag === "li") {
      const indent = "  ".repeat(list?.depth ?? 0);
      if (list) list.index += 1;
      const isTask = attribs["data-type"] === "taskItem";
      out.push(`\n${indent}${isTask ? "" : list?.ordered ? `${list.index}. ` : "- "}`);
      walk(children, options, out, list);
      out.push("\n");
      continue;
    }
    if (tag === "td" || tag === "th") {
      const cell: string[] = [];
      walk(children, options, cell, null);
      out.push(` | ${cell.join("").replace(/\s+/g, " ").trim()}`);
      continue;
    }
    if (tag === "tr") {
      out.push("\n");
      walk(children, options, out, null);
      out.push(" |\n");
      continue;
    }
    if (tag === "a") {
      const words = text(children).trim();
      const href = attribs.href ?? "";
      walk(children, options, out, list);
      if (href && words && words !== href && !href.startsWith("mailto:")) out.push(` (${href})`);
      continue;
    }
    if (tag === "blockquote") {
      // Every line of the quote starts with "> ".
      const inner: string[] = [];
      walk(children, options, inner, list);
      const quoted = tidy(inner.join(""))
        .split("\n")
        .map((line) => (line ? `> ${line}` : ">"))
        .join("\n");
      out.push(`\n${quoted}\n`);
      continue;
    }
    const block = BLOCK.has(tag);
    if (block) out.push("\n");
    walk(children, options, out, list);
    if (block) out.push("\n");
  }
}

function text(nodes: readonly DomNode[]): string {
  const out: string[] = [];
  walk(nodes, {}, out, null);
  return out.join("");
}

const LIST_LINE = /(^|\n)([ ]*(?:- |\d+\. |\[[ x]\] )[^\n]*)\n\n+(?=[ ]*(?:- |\d+\. |\[[ x]\] ))/g;
const ROW_LINE = /(^|\n)(\| [^\n]*)\n\n+(?=\| )/g;

function tidy(raw: string): string {
  return (
    raw
      // A list mark and the paragraph inside the item share one line.
      .replace(/((?:^|\n)[ ]*(?:- |\d+\. |\[[ x]\] )+)\n+[ ]*/g, "$1")
      .split("\n")
      .map((line) => line.replace(/[ \t]+$/g, "").replace(/^ (?=\S)/, ""))
      .join("\n")
      // No blank line between list items, nor between table rows (a list
      // and a table next to each other stay apart).
      .replace(LIST_LINE, "$1$2\n")
      .replace(LIST_LINE, "$1$2\n")
      .replace(ROW_LINE, "$1$2\n")
      .replace(ROW_LINE, "$1$2\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/^\n+|\n+$/g, "")
  );
}

export function htmlToText(html: string, options: TextOptions = {}): string {
  if (!html) return "";
  const out: string[] = [];
  walk(parseHtml(html), options, out, null);
  return tidy(out.join(""));
}

// A stored long-text value as plain text: rich → text; plain stays as it was (line ends made LF).
export function plainText(value: string | null | undefined, options: TextOptions = {}): string {
  if (!value) return "";
  // v1.118.0 (D-689): older plain values were saved with CR LF line ends.
  return isRichHtml(value) ? htmlToText(value, options) : value.replace(/\r\n?/g, "\n");
}

// A composed line that may carry a rich value part-way through (a safety net
// for notification and PDF text).
export function plainTextAnywhere(value: string | null | undefined): string {
  if (!value) return "";
  if (isRichHtml(value)) return htmlToText(value);
  return containsEditorHtml(value) ? htmlToText(value) : value.replace(/\r\n?/g, "\n");
}

// Where the app's mention parsers read a value: tokens kept.
export function mentionSource(value: string | null | undefined): string {
  return plainText(value, { mentions: "token" });
}

// A short one-line preview (lists, cards, notification lines).
export function previewText(value: string | null | undefined, max = 160): string {
  const flat = plainText(value).replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

// Plain-text length a person typed (what maximum lengths count).
export function textLength(value: string | null | undefined): number {
  return plainText(value).length;
}

// "Label: text" for a value that may be rich: a formatted value keeps its
// formatting, with the label as its own bold line.
export function labelledText(label: string, value: string): string {
  if (!isRichHtml(value)) return `${label}: ${value}`;
  const safe = label.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<p><strong>${safe}:</strong></p>${value}`;
}
