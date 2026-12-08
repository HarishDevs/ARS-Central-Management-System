import { isRichHtml } from "@/lib/richtext/detect";
import { escapeAttr, escapeText, parseHtml, sanitizeRichHtml, type DomNode } from "@/lib/richtext/sanitize";
import { stripAppDefaultStyles } from "@/lib/richtext/app-styles"; // v1.118.0 (D-691)
import { plainText } from "@/lib/richtext/text";

// v1.114.0: a long-text value inside an email. Email programs (Gmail,
// Outlook) ignore style sheets, so every element gets its look inline; only
// the sanitised markup is used. Pictures need the app's sign-in, so in an
// email each picture becomes a link to it; a checklist box becomes ☑ / ☐.
// Plain values become escaped paragraphs with their line breaks.
const BASE: Record<string, string> = {
  p: "margin:0 0 8px 0;",
  h1: "margin:12px 0 8px 0;font-size:24px;font-weight:bold;",
  h2: "margin:12px 0 8px 0;font-size:20px;font-weight:bold;",
  h3: "margin:10px 0 6px 0;font-size:17px;font-weight:bold;",
  h4: "margin:10px 0 6px 0;font-size:15px;font-weight:bold;",
  h5: "margin:8px 0 4px 0;font-size:14px;font-weight:bold;",
  h6: "margin:8px 0 4px 0;font-size:13px;font-weight:bold;color:#475467;",
  ul: "margin:0 0 8px 0;padding-left:24px;",
  ol: "margin:0 0 8px 0;padding-left:24px;",
  li: "margin:0 0 2px 0;",
  blockquote: "margin:0 0 8px 0;padding:4px 12px;border-left:4px solid #d0d5dd;color:#475467;",
  hr: "border:0;border-top:1px solid #d0d5dd;margin:12px 0;",
  table: "border-collapse:collapse;margin:0 0 8px 0;",
  th: "border:1px solid #d0d5dd;padding:6px 8px;background-color:#f2f4f7;text-align:left;vertical-align:top;font-weight:bold;",
  td: "border:1px solid #d0d5dd;padding:6px 8px;vertical-align:top;",
  a: "color:#1d4ed8;text-decoration:underline;",
  mark: "background-color:#fef08a;",
  code: "font-family:Consolas,monospace;background-color:#f2f4f7;padding:0 3px;",
  pre: "font-family:Consolas,monospace;background-color:#f2f4f7;padding:8px;white-space:pre-wrap;",
};
const MENTION_STYLE = "background-color:#e8eefc;color:#1d4ed8;padding:0 3px;border-radius:3px;font-weight:600;";
const VOID = new Set(["br", "hr", "col"]);

function attrs(node: DomNode, style: string): string {
  const parts: string[] = [];
  for (const [name, value] of Object.entries(node.attribs ?? {})) {
    if (name === "style" || name === "disabled" || name === "checked" || name.startsWith("data-")) continue;
    parts.push(`${name}="${escapeAttr(value)}"`);
  }
  if (style) parts.push(`style="${escapeAttr(style)}"`);
  return parts.length ? ` ${parts.join(" ")}` : "";
}

function write(nodes: readonly DomNode[], origin: string, out: string[]): void {
  for (const node of nodes) {
    if (node.type === "text") {
      out.push(escapeText(node.data ?? ""));
      continue;
    }
    if (node.type !== "tag") continue;
    const tag = node.name ?? "";
    const own = node.attribs?.style ?? "";
    if (tag === "img") {
      const src = node.attribs?.src ?? "";
      const label = node.attribs?.alt ? `Picture: ${node.attribs.alt}` : "Picture (open in ARS-CMS)";
      out.push(origin ? `<a href="${escapeAttr(origin + src)}" style="${BASE.a}">[${escapeText(label)}]</a>` : `[${escapeText(label)}]`);
      continue;
    }
    if (tag === "input") {
      out.push(node.attribs?.checked !== undefined ? "&#9745; " : "&#9744; ");
      continue;
    }
    if (tag === "label") {
      write(node.children ?? [], origin, out);
      continue;
    }
    if (tag === "span" && node.attribs?.["data-type"] === "mention") {
      out.push(`<span style="${MENTION_STYLE}">`);
      write(node.children ?? [], origin, out);
      out.push("</span>");
      continue;
    }
    if (tag === "ul" && node.attribs?.["data-type"] === "taskList") {
      out.push(`<ul style="margin:0 0 8px 0;padding-left:4px;list-style-type:none;${own}">`);
      write(node.children ?? [], origin, out);
      out.push("</ul>");
      continue;
    }
    if (tag === "li" && node.attribs?.["data-type"] === "taskItem") {
      // ☑ text, on one line (the item's <div><p> would break it).
      out.push(`<li style="${BASE.li}">`);
      const flat: string[] = [];
      write(node.children ?? [], origin, flat);
      out.push(flat.join("").replace(/<\/?(?:div|p)(?:\s[^>]*)?>/g, " ").trim());
      out.push("</li>");
      continue;
    }
    const style = `${BASE[tag] ?? ""}${own ? `${own};` : ""}`;
    out.push(`<${tag}${attrs(node, style)}>`);
    if (VOID.has(tag)) continue;
    write(node.children ?? [], origin, out);
    out.push(`</${tag}>`);
  }
}

// The email body part for one long-text value (already sanitised again here).
export function longTextEmailHtml(value: string | null | undefined, origin = ""): string {
  if (!value) return "";
  if (!isRichHtml(value)) {
    return value
      .split(/\r?\n/)
      .map((line) => `<p style="${BASE.p}">${line ? escapeText(line) : "&nbsp;"}</p>`)
      .join("");
  }
  const out: string[] = [];
  write(parseHtml(stripAppDefaultStyles(sanitizeRichHtml(value))), origin.replace(/\/+$/, ""), out);
  return out.join("");
}

// A whole notification email: the plain text lines with one long-text value
// shown formatted where `{{body}}` stands. Returns both parts (the plain-text
// alternative is the same message with the value as plain text).
export function notificationEmail(template: { before: string; after?: string }, value: string, origin = ""): { html: string; text: string } {
  const paragraphs = (text: string) =>
    text
      .split(/\r?\n/)
      .map((line) => (line.trim() ? `<p style="${BASE.p}">${escapeText(line)}</p>` : ""))
      .join("");
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2937;">${paragraphs(template.before)}<div style="margin:8px 0 12px 0;padding:8px 12px;border:1px solid #e4e7ec;border-radius:6px;">${longTextEmailHtml(value, origin)}</div>${paragraphs(template.after ?? "")}</div>`;
  const text = `${template.before}${template.before ? "\n\n" : ""}${plainText(value)}${template.after ? `\n\n${template.after}` : ""}`;
  return { html, text };
}

// A finished plain-text email body that has rich values inside it (a
// notification builder put a formatted comment into its text). The editor's
// HTML never holds a line break, so on each line the part from the first
// block tag to the last ">" is the rich value; the rest is plain text.
const BLOCK_START = /<(?:p|h[1-6]|ul|ol|table|blockquote|div|hr|pre)(?=[\s>/])/i;
export function composeEmail(body: string, origin = ""): { html: string; text: string } {
  const html: string[] = [];
  const text: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const start = line.search(BLOCK_START);
    const end = line.lastIndexOf(">");
    if (start < 0 || end < start) {
      html.push(line.trim() ? `<p style="${BASE.p}">${escapeText(line)}</p>` : "");
      text.push(line);
      continue;
    }
    const before = line.slice(0, start);
    const rich = line.slice(start, end + 1);
    const after = line.slice(end + 1);
    if (before.trim()) html.push(`<p style="${BASE.p}">${escapeText(before.trim())}</p>`);
    html.push(`<div style="margin:4px 0 8px 0;padding:8px 12px;border:1px solid #e4e7ec;border-radius:6px;">${longTextEmailHtml(rich, origin)}</div>`);
    if (after.trim()) html.push(`<p style="${BASE.p}">${escapeText(after.trim())}</p>`);
    text.push(`${before}${before && !before.endsWith(" ") ? "\n" : ""}${plainText(rich)}${after}`);
  }
  return { html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2937;">${html.join("")}</div>`, text: text.join("\n") };
}
