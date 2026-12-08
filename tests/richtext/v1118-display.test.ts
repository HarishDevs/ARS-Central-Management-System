import { describe, expect, it } from "vitest";
import { dropAppDefaultDeclarations, isAppFontStack, stripAppDefaultStyles } from "@/lib/richtext/app-styles";
import { sanitizeRichHtml } from "@/lib/richtext/sanitize";
import { cleanLongText, fitLongText } from "@/lib/richtext/field";
import { htmlToText, plainText, plainTextAnywhere, previewText } from "@/lib/richtext/text";
import { legacyToHtml } from "@/features/ui/rich/legacy-html";
import { cellText, columnsFor } from "@/server/records/columns";
import { taskLinkHtml, taskLinkIds } from "@/server/work/collab-rules";
import type { RequestRecord } from "@/lib/db/repositories/records.repository";

// v1.118.0 (D-687, D-689, D-691): rich text never shows as tags; the app's own
// pasted look is not drawn; line ends are LF. Made-up sample text only.
const PASTED = `<p><span style="color: rgb(14, 27, 44); background-color: rgb(255, 255, 255); font-family: Inter, &quot;Inter Fallback&quot;, Inter, system-ui, -apple-system, &quot;Segoe UI&quot;, Roboto, sans-serif; font-size: 14px;">SAMPLE MESH 4MM X 25MM GAP QTY: 10 MTR RATE: 100/- TOTAL: 1,000/-</span></p>`;

describe("the app's own pasted look is dropped (D-691)", () => {
  it("drops the default font stack, ink and white background; keeps the size", () => {
    const shown = stripAppDefaultStyles(sanitizeRichHtml(PASTED));
    expect(shown).not.toMatch(/font-family|background-color|color:/);
    expect(shown).toContain("font-size: 14px");
    expect(shown).toContain("SAMPLE MESH");
  });

  it("recognises every spelling of the ink and surface colours, light and dark", () => {
    for (const value of ["rgb(14, 27, 44)", "#0e1b2c", "#0E1B2C", "rgba(14,27,44,1)", "rgb(228, 234, 242)", "#e4eaf2"]) expect(dropAppDefaultDeclarations(`color: ${value}`)).toBe("");
    for (const value of ["#fff", "#ffffff", "white", "rgb(255, 255, 255)", "rgba(255, 255, 255, 1)", "#131c29"]) expect(dropAppDefaultDeclarations(`background-color: ${value}`)).toBe("");
    expect(isAppFontStack(`Inter, "Inter Fallback", system-ui`)).toBe(true);
    expect(isAppFontStack(`__Inter_d65c78, __Inter_Fallback_d65c78`)).toBe(true);
    expect(isAppFontStack("Arial, Helvetica, sans-serif")).toBe(false);
  });

  it("keeps colours and fonts a person chose from the toolbar", () => {
    const chosen = sanitizeRichHtml(`<p><span style="color: #ffffff">white text</span> <span style="color: #000000; font-family: Georgia, serif">black</span> <mark data-color="#ffffff" style="background-color: #ffffff; color: inherit">white highlight</mark></p><table><tbody><tr><td style="background-color: #ffffff">cell</td></tr></tbody></table>`);
    const shown = stripAppDefaultStyles(chosen);
    expect(shown).toContain('style="color: #ffffff"');
    expect(shown).toContain("color: #000000; font-family: Georgia, serif");
    expect(shown).toContain('<mark data-color="#ffffff" style="background-color: #ffffff; color: inherit">');
    expect(shown).toContain('<td style="background-color: #ffffff">');
  });

  it("a stored value opens in the editor without the pasted look", () => {
    expect(legacyToHtml(sanitizeRichHtml(PASTED))).not.toMatch(/background-color|font-family/);
  });
});

describe("line ends (D-689: the PDF's stray '?')", () => {
  it("a saved long text uses LF only and counts each line end once", () => {
    expect(cleanLongText("Dear Sir,\r\n\r\nPlease approve.\r\n", { maxText: 100 })).toEqual({ ok: true, value: "Dear Sir,\n\nPlease approve." });
    expect(cleanLongText("a\r\nb", { maxText: 3 })).toEqual({ ok: true, value: "a\nb" });
    expect(fitLongText("x\r\ny", 10)).toBe("x\ny");
  });

  it("plain text readers (email text, WhatsApp, exports) never carry a CR", () => {
    expect(plainText("one\r\ntwo\rthree")).toBe("one\ntwo\nthree");
    expect(plainTextAnywhere("one\r\ntwo")).toBe("one\ntwo");
    expect(previewText("one\r\ntwo")).toBe("one two");
  });

  it("empty paragraphs, hard breaks and no-break spaces become clean text", () => {
    expect(htmlToText("<p>Dear Sir,</p><p></p><p></p><p>Line&nbsp;one<br>Line two</p>")).toBe("Dear Sir,\n\nLine one\nLine two");
    expect(htmlToText("<p>a</p><p><br></p><p>b</p>")).toBe("a\n\nb");
  });
});

describe("register cells never show tags (D-687 guard)", () => {
  it("cellText makes a formatted value one line of words", () => {
    expect(cellText(PASTED)).toBe("SAMPLE MESH 4MM X 25MM GAP QTY: 10 MTR RATE: 100/- TOTAL: 1,000/-");
    expect(cellText("Plain <title>")).toBe("Plain <title>");
  });

  it("no register column emits a raw <p> or <span>", () => {
    const row = { id: 1, no: "CUS-2026-000001", title: PASTED, type: "Custom", amount: { value: null, confidential: false }, priority: null, raisedBy: "Test", department: "<p>Dept</p>", status: "IN_PROGRESS", currentStep: "<p><strong>Step</strong></p>", waitingOn: null, approvals: 0, round: 1, submitted: new Date("2026-12-01T00:00:00Z"), closed: null } as unknown as RequestRecord;
    for (const column of columnsFor("requests") as { value: (r: RequestRecord) => string }[]) expect(column.value(row)).not.toMatch(/<\/?(?:p|span|strong)\b/);
  });
});

describe("project page task link on a formatted page (D-687)", () => {
  it("is an HTML link, found again by taskLinkIds", () => {
    const html = `<p>Plan</p>${taskLinkHtml("https://cms.example.test", { id: 42, taskNo: "TSK-1", title: "Check <sample> & go" })}`;
    expect(html).toContain('<a href="https://cms.example.test/users/tasks/42" target="_blank">TSK-1: Check &lt;sample&gt; &amp; go</a>');
    expect(taskLinkIds(sanitizeRichHtml(html))).toEqual([42]);
    expect(taskLinkIds("- [TSK-1: x](https://cms.example.test/users/tasks/7)")).toEqual([7]);
  });
});
