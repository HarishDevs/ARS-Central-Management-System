import { Extension, mergeAttributes } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import { Table, TableCell, TableHeader } from "@tiptap/extension-table";
import { BulletList, OrderedList } from "@tiptap/extension-list";
import HorizontalRule from "@tiptap/extension-horizontal-rule";
import Mention from "@tiptap/extension-mention";

// v1.114.0: the editor's own attributes. Every one is written as an inline
// style the server's sanitiser allows (lib/richtext/sanitize.ts STYLE_RULES),
// so what is saved looks the same when shown and in an email.
type StyleAttr = { default: null; parseHTML: (element: HTMLElement) => string | null; renderHTML: (attributes: Record<string, unknown>) => Record<string, string> };
const styleAttr = (attribute: string, css: string): StyleAttr => ({
  default: null,
  parseHTML: (element) => element.style.getPropertyValue(css) || null,
  renderHTML: (attributes): Record<string, string> => (attributes[attribute] ? { style: `${css}: ${String(attributes[attribute])}` } : {}),
});

// Line spacing, paragraph spacing and indent for paragraphs and headings.
export const ParagraphFormat = Extension.create({
  name: "paragraphFormat",
  addGlobalAttributes() {
    return [
      {
        types: ["paragraph", "heading"],
        attributes: {
          lineHeight: styleAttr("lineHeight", "line-height"),
          spaceAfter: styleAttr("spaceAfter", "margin-bottom"),
          indent: {
            default: null,
            parseHTML: (element: HTMLElement) => {
              const value = parseFloat(element.style.marginLeft || "");
              return Number.isFinite(value) && value > 0 ? Math.min(8, Math.round(value / 2)) : null;
            },
            renderHTML: (attributes: Record<string, unknown>) => (attributes.indent ? { style: `margin-left: ${Number(attributes.indent) * 2}em` } : {}),
          },
        },
      },
    ];
  },
});

// Bullet styles (disc / circle / square) and numbering styles (1 / A / a / I / i).
export const StyledBulletList = BulletList.extend({
  addAttributes() {
    return { ...this.parent?.(), listStyle: styleAttr("listStyle", "list-style-type") };
  },
});
export const StyledOrderedList = OrderedList.extend({
  addAttributes() {
    return { ...this.parent?.(), listStyle: styleAttr("listStyle", "list-style-type") };
  },
});

// A horizontal line: solid, dashed or dotted.
export const StyledRule = HorizontalRule.extend({
  addAttributes() {
    return { ...this.parent?.(), lineStyle: styleAttr("lineStyle", "border-top-style") };
  },
});

// Table cells: background, padding, vertical alignment and borders.
const cellAttributes = () => ({
  backgroundColor: styleAttr("backgroundColor", "background-color"),
  padding: styleAttr("padding", "padding"),
  verticalAlign: styleAttr("verticalAlign", "vertical-align"),
  border: styleAttr("border", "border"),
  textAlign: styleAttr("textAlign", "text-align"),
});
export const StyledCell = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...cellAttributes() };
  },
});
export const StyledHeader = TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...cellAttributes() };
  },
});
// A table as wide as the page, or as wide as its columns.
export const StyledTable = Table.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      fullWidth: {
        default: false,
        parseHTML: (element: HTMLElement) => element.style.width === "100%",
        renderHTML: (attributes: Record<string, unknown>) => (attributes.fullWidth ? { style: "width: 100%" } : {}),
      },
    };
  },
});

// Pictures: size (% of the width), wrap (float) and an optional link.
export const RichImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      size: styleAttr("size", "width"),
      float: styleAttr("float", "float"),
      href: {
        default: null,
        parseHTML: (element: HTMLElement) => element.closest("a")?.getAttribute("href") ?? null,
        renderHTML: () => ({}),
      },
    };
  },
  renderHTML({ HTMLAttributes, node }) {
    const image: [string, Record<string, unknown>] = ["img", mergeAttributes(this.options.HTMLAttributes, HTMLAttributes)];
    const href = node.attrs.href as string | null;
    return href ? ["a", { href, target: "_blank", rel: "noopener noreferrer nofollow" }, image] : image;
  },
}).configure({ inline: false, allowBase64: false });

// @mentions: the saved token (@[Name](user:5) or @LOGINID) is kept on the
// node, so the app's mention parsers (and its notifications) still find it.
export const TokenMention = Mention.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      token: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute("data-mention"),
        renderHTML: (attributes: Record<string, unknown>) => (attributes.token ? { "data-mention": String(attributes.token) } : {}),
      },
    };
  },
});
