import { richBlocks, type Inline } from "@/features/work/rich-text";
import { isRichHtml } from "@/lib/richtext/detect";
import { escapeAttr, escapeText } from "@/lib/richtext/sanitize";
import { stripAppDefaultStyles } from "@/lib/richtext/app-styles";

// v1.114.0: an older (plain) value opened in the full editor. The app's own
// marks (**bold**, _italic_, lists, quotes, # headings, links, @mentions)
// become the editor's formatting; every character of text is escaped, so
// nothing typed earlier can become markup.
function inline(parts: Inline[]): string {
  return parts
    .map((part) => {
      switch (part.kind) {
        case "text":
          return escapeText(part.text);
        case "code":
          return `<code>${escapeText(part.text)}</code>`;
        case "mention": {
          const token = `@[${part.label}](user:${part.userId})`;
          return `<span data-type="mention" data-id="${part.userId}" data-label="${escapeAttr(part.label)}" data-mention="${escapeAttr(token)}">@${escapeText(part.label)}</span>`;
        }
        case "link":
          return `<a href="${escapeAttr(part.href)}" target="_blank">${escapeText(part.text)}</a>`;
        default: {
          const tag = { bold: "strong", italic: "em", strike: "s", underline: "u" }[part.kind];
          return `<${tag}>${part.children ? inline(part.children) : escapeText(part.text)}</${tag}>`;
        }
      }
    })
    .join("");
}

export function legacyToHtml(text: string): string {
  if (!text) return "";
  // v1.118.0 (D-691): a stored value opens without the app's own pasted look, so a re-save is clean.
  if (isRichHtml(text)) return stripAppDefaultStyles(text);
  return richBlocks(text)
    .map((block) => {
      if (block.kind === "bullets" || block.kind === "numbers") {
        const tag = block.kind === "bullets" ? "ul" : "ol";
        return `<${tag}>${block.items.map((item) => `<li><p>${inline(item)}</p></li>`).join("")}</${tag}>`;
      }
      if (block.kind === "quote") return `<blockquote><p>${inline(block.parts)}</p></blockquote>`;
      if (block.kind === "heading") return `<h3>${inline(block.parts)}</h3>`;
      return `<p>${inline("parts" in block ? block.parts : [])}</p>`;
    })
    .join("");
}
