// v1.114.0 (owner, 7 Dec 2026: "wherever long text is used it should show all
// the formatting options while editing, and while viewing show it like that").
// A long-text value is one of two kinds:
//   - plain: the text as it was always stored (lines, and the app's own small
//     formatting marks from features/work/rich-text.ts such as **bold** and
//     @[Name](user:5)). Every value saved before v1.114 is plain, and the
//     editor still saves plain text when nothing is formatted.
//   - rich: sanitised HTML written by the editor. It always starts with a
//     block element (<p>, <h1>…<h6>, <ul>, <ol>, <table>, <blockquote>,
//     <div>, <hr>, <pre>), which plain text practically never does.
// Pure and isomorphic (server, browser, tests).
const RICH_START = /^\s*<(?:p|h[1-6]|ul|ol|table|blockquote|div|hr|pre)(?=[\s>/])/i;

export function isRichHtml(value: unknown): boolean {
  return typeof value === "string" && RICH_START.test(value);
}

// Composed strings (a notification line with a comment inside) may hold a
// rich value part-way through; this spots any of the editor's tags.
const ANY_EDITOR_TAG = /<\/?(?:p|h[1-6]|ul|ol|li|table|thead|tbody|tr|td|th|blockquote|div|hr|pre|strong|em|u|s|sub|sup|span|mark|a|br|img|label|input|colgroup|col|code)(?=[\s>/])[^>]*>/i;
export function containsEditorHtml(value: unknown): boolean {
  return typeof value === "string" && ANY_EDITOR_TAG.test(value);
}
