import { describe, expect, it } from "vitest";
import { htmlToText, labelledText, mentionSource, plainText, plainTextAnywhere, previewText, textLength } from "@/lib/richtext/text";
import { cleanLongText, fitLongText, HTML_MAX_BYTES } from "@/lib/richtext/field";
import { composeEmail, longTextEmailHtml, notificationEmail } from "@/lib/richtext/email";
import { sanitizeRichHtml } from "@/lib/richtext/sanitize";
import { convertCase, editorValue, plainFromDoc } from "@/features/ui/rich/serialize";
import { legacyToHtml } from "@/features/ui/rich/legacy-html";
import { RICH_TEMPLATES } from "@/features/ui/rich/templates";
import { isRichHtml } from "@/lib/richtext/detect";

const MENTION = '<span data-type="mention" data-id="5" data-label="Asha" data-mention="@[Asha](user:5)">@Asha</span>';

describe("html → text", () => {
  it("keeps lines, list marks, checklists and table rows; never tags", () => {
    const html = '<h2>Plan</h2><p><strong>Do</strong> this</p><ul><li><p>one</p></li><li><p>two</p></li></ul><ol start="3"><li><p>three</p></li><li><p>four</p></li></ol><ul data-type="taskList"><li data-type="taskItem" data-checked="true"><label><input type="checkbox" checked></label><div><p>done</p></div></li></ul><table><tbody><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></tbody></table>';
    const text = htmlToText(html);
    expect(text).not.toMatch(/<[a-z]/i);
    expect(text).toContain("Plan");
    expect(text).toContain("Do this");
    expect(text).toContain("- one\n- two");
    expect(text).toContain("3. three\n4. four");
    expect(text).toContain("[x] done");
    expect(text).toContain("| A | B |\n| 1 | 2 |");
  });
  it("quotes mark every line; a list and a table next to each other stay apart", () => {
    const text = htmlToText("<blockquote><p>one</p><p>two</p></blockquote><ul><li><p>a</p></li></ul><table><tbody><tr><td>x</td></tr></tbody></table>");
    expect(text).toContain("> one\n>\n> two");
    expect(text).toContain("- a\n\n| x |");
  });
  it("links show their address; pictures their alt text; entities decode", () => {
    expect(htmlToText('<p><a href="https://example.com">site</a> &amp; <img src="x" alt="chart"></p>')).toBe("site (https://example.com) & [Image: chart]");
  });
  it("mentions: visible @Name by default, the token for the mention parsers", () => {
    const html = `<p>${MENTION} please check</p>`;
    expect(htmlToText(html)).toBe("@Asha please check");
    expect(mentionSource(html)).toBe("@[Asha](user:5) please check");
  });
  it("plain values stay exactly as they were", () => {
    const old = "**bold** line\n- item\n@[Asha](user:5)";
    expect(plainText(old)).toBe(old);
    expect(mentionSource(old)).toBe(old);
    expect(textLength(old)).toBe(old.length);
  });
  it("previewText flattens and shortens", () => {
    expect(previewText("<p>a</p><p>b</p>")).toBe("a b");
    expect(previewText(`<p>${"word ".repeat(100)}</p>`, 20).length).toBeLessThanOrEqual(20);
  });
  it("plainTextAnywhere finds a rich value inside a composed line", () => {
    expect(plainTextAnywhere("Rejected by A: <p><strong>no</strong> budget</p>")).toBe(["Rejected by A:", "no budget"].join(String.fromCharCode(10)));
    expect(plainTextAnywhere("3 < 4")).toBe("3 < 4");
  });
  it("labelledText keeps formatting with the label as a bold line", () => {
    expect(labelledText("Reason", "plain")).toBe("Reason: plain");
    const rich = labelledText("Reason <x>", "<p><em>why</em></p>");
    expect(rich.startsWith("<p><strong>Reason &lt;x&gt;:</strong></p>")).toBe(true);
    expect(isRichHtml(rich)).toBe(true);
  });
});

describe("cleanLongText / fitLongText", () => {
  it("plain values are checked on their length and kept as typed", () => {
    expect(cleanLongText("hello", { maxText: 10 })).toEqual({ ok: true, value: "hello" });
    const tooLong = cleanLongText("x".repeat(11), { maxText: 10 });
    expect(tooLong.ok).toBe(false);
  });
  it("rich values are sanitised, and their WORDS count against the limit", () => {
    const styled = `<p><span style="color: #c00000; font-family: Calibri">${"a".repeat(10)}</span><script>x()</script></p>`;
    const result = cleanLongText(styled, { maxText: 10 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).not.toContain("script");
      expect(result.value).toContain("color: #c00000");
    }
    expect(cleanLongText(`<p>${"a".repeat(11)}</p>`, { maxText: 10 }).ok).toBe(false);
  });
  it("empty formatting saves as empty", () => {
    expect(cleanLongText("<p></p><p> </p>", { maxText: 10 })).toEqual({ ok: true, value: "" });
  });
  it("HTML over the byte limit is refused", () => {
    const big = `<p>${'<span style="color: #c00000">a</span>'.repeat(Math.ceil(HTML_MAX_BYTES / 30))}</p>`;
    expect(cleanLongText(big, { maxText: 1_000_000 }).ok).toBe(false);
  });
  it("output that lost its block start is wrapped so it stays rich", () => {
    const result = cleanLongText("<p><script>x</script></p>", { maxText: 10 });
    expect(result.ok).toBe(true);
    const odd = cleanLongText('<div><font>hi</font></div>', { maxText: 10 });
    expect(odd.ok && isRichHtml(odd.value)).toBe(true);
  });
  it("fitLongText never cuts HTML mid-tag", () => {
    const fitted = fitLongText(`<p>${"word ".repeat(50)}</p>`, 20);
    expect(fitted).not.toMatch(/<[^>]*$/);
    expect(textLength(fitted)).toBeLessThanOrEqual(20);
    expect(fitLongText("plain text", 5)).toBe("plain");
  });
});

describe("email rendering", () => {
  it("inline-styled HTML for a rich value, escaped paragraphs for a plain one", () => {
    const html = longTextEmailHtml("<p><strong>Hi</strong></p><ul><li><p>a</p></li></ul>", "https://app.example");
    expect(html).toMatch(/<strong[^>]*>Hi<\/strong>/);
    expect(html).toContain("style=");
    expect(html).not.toContain("class=");
    expect(longTextEmailHtml("a <b>\nline 2")).toContain("a &lt;b&gt;");
  });
  it("pictures become links to the app (mail clients cannot load signed-in images)", () => {
    const src = "/api/rich-images/" + "b".repeat(43);
    const html = longTextEmailHtml(`<p><img src="${src}" alt="plan"></p>`, "https://app.example");
    expect(html).not.toContain("<img");
    expect(html).toContain(`https://app.example${src}`);
  });
  it("hostile input is inert in the email too", () => {
    const html = longTextEmailHtml('<p onclick="x()"><a href="javascript:alert(1)">x</a><script>y()</script></p>');
    expect(html).not.toMatch(/onclick|javascript:|<script/i);
  });
  it("notificationEmail gives both parts", () => {
    const mail = notificationEmail({ before: "Asha commented:", after: "Open it: https://app.example/r/1" }, "<p><em>Looks good</em></p>");
    expect(mail.html).toContain("Looks good");
    expect(mail.text).toBe("Asha commented:\n\nLooks good\n\nOpen it: https://app.example/r/1");
  });
  it("composeEmail finds the rich part of a line; plain lines stay plain", () => {
    const mail = composeEmail("Rejected by Ravi: <p><strong>No</strong> budget</p>\n\nOpen it: https://app.example");
    expect(mail.html).toMatch(/<strong[^>]*>No<\/strong>/);
    expect(mail.text).not.toMatch(/<[a-z]/i);
    expect(mail.text).toContain("No budget");
    expect(mail.text).toContain("Open it: https://app.example");
  });
});

describe("editor serialisation", () => {
  it("an unformatted document saves as plain text with mention tokens", () => {
    const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hi " }, { type: "mention", attrs: { token: "@[Asha](user:5)" } }] }, { type: "paragraph", content: [{ type: "text", text: "line 2" }] }] };
    expect(plainFromDoc(doc)).toBe("Hi @[Asha](user:5)\nline 2");
    expect(editorValue(doc, "<p>ignored</p>")).toBe("Hi @[Asha](user:5)\nline 2");
  });
  it("anything formatted saves as HTML", () => {
    const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hi", marks: [{ type: "bold" }] }] }] };
    expect(plainFromDoc(doc)).toBeNull();
    expect(editorValue(doc, "<p><strong>Hi</strong></p>")).toBe("<p><strong>Hi</strong></p>");
    expect(plainFromDoc({ type: "doc", content: [{ type: "heading", content: [{ type: "text", text: "H" }] }] })).toBeNull();
    expect(plainFromDoc({ type: "doc", content: [{ type: "paragraph", attrs: { textAlign: "center" }, content: [{ type: "text", text: "c" }] }] })).toBeNull();
  });
  it("case conversion", () => {
    expect(convertCase("hello world", "upper")).toBe("HELLO WORLD");
    expect(convertCase("HELLO World", "lower")).toBe("hello world");
    expect(convertCase("hello big world", "title")).toBe("Hello Big World");
    expect(convertCase("HELLO. how ARE you", "sentence")).toBe("Hello. How are you");
  });
});

describe("older values in the editor", () => {
  it("the app's own marks become editor formatting; text is escaped", () => {
    const html = legacyToHtml("**bold** <script>x</script>\n- one\n- two\n@[Asha](user:5)");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toMatch(/<ul><li><p>one<\/p><\/li><li><p>two<\/p><\/li><\/ul>/);
    expect(html).toContain('data-mention="@[Asha](user:5)"');
    expect(sanitizeRichHtml(html)).toContain("<strong>bold</strong>");
  });
  it("an already-rich value is opened as it is", () => {
    expect(legacyToHtml("<p>x</p>")).toBe("<p>x</p>");
  });
});

describe("table templates", () => {
  it("six templates, each a table that survives the sanitiser unchanged in substance", () => {
    expect(RICH_TEMPLATES).toHaveLength(6);
    for (const template of RICH_TEMPLATES) {
      expect(isRichHtml(template.html)).toBe(true);
      const clean = sanitizeRichHtml(template.html);
      expect(clean).toContain("<table");
      expect(clean).toContain("<th");
      expect(htmlToText(clean)).toContain(template.label);
    }
  });
});
