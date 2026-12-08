import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { isLongValue, pdfText } from "@/server/pdf/text";
import { buildRequestSummaryPdf, detailRows, isEmptyValue, metaLine, personLine, printable, stepStatusText } from "@/server/pdf/request-summary";

// v1.118.0 (D-689, D-690): the PDF text sanitiser and the request summary's
// text model. Made-up sample text only.
const ch = (code: number) => String.fromCharCode(code);

describe("pdfText: never a stray question mark (D-689)", () => {
  it("turns Windows line ends into plain lines (the 'Dear Sir,?' bug)", () => {
    expect(pdfText("Dear Sir,\r\n\r\nPlease approve.\r\nThanks")).toBe("Dear Sir,\n\nPlease approve.\nThanks");
    expect(pdfText("one\rtwo")).toBe("one\ntwo");
  });

  it("makes no-break and wide spaces plain spaces", () => {
    expect(pdfText(`a${ch(0xa0)}b${ch(0x202f)}c${ch(0x2009)}d`)).toBe("a b c d");
  });

  it("drops zero-width characters, the soft hyphen and control characters", () => {
    expect(pdfText(`${ch(0xfeff)}ze${ch(0x200b)}ro${ch(0x200d)} wi${ch(0xad)}dth${ch(0x7)}${ch(0x1b)}`)).toBe("zero width");
  });

  it("turns line and paragraph separators into new lines", () => {
    expect(pdfText(`first${ch(0x2028)}second${ch(0x2029)}third`)).toBe("first\nsecond\nthird");
  });

  it("collapses more than one blank line into one and trims line ends", () => {
    expect(pdfText("a   \n\n\n\n\nb\r\n\r\n\r\n\r\nc")).toBe("a\n\nb\n\nc");
  });

  it("maps quotes, dashes, the ellipsis, arrows and the rupee sign", () => {
    expect(pdfText("₹ 5,000 – “ok” ‘fine’ — done… → next")).toBe(`Rs. 5,000 - "ok" 'fine' - done... -> next`);
  });

  it("drops characters the font can't draw instead of writing '?'", () => {
    expect(pdfText("नमस्ते Asha 😀")).toBe(" Asha");
    expect(pdfText("Zażółć")).toBe("Zazóc"); // ż, ć lose the accent; ó is WinAnsi; ł has no plain form and is dropped
    expect(pdfText("café €10 • ok")).toBe("café €10 • ok"); // WinAnsi characters stay
    for (const sample of ["a\r\nb", `x${ch(0xa0)}y`, `${ch(0x200b)}z`, `p${ch(0x2028)}q`, "₹", "नमस्ते", "😀"]) expect(pdfText(sample)).not.toContain("?");
  });

  it("prints a formatted value as words, lists as bullet lines, no tags", () => {
    const html = `<p><span style="color: rgb(14, 27, 44); background-color: rgb(255, 255, 255);">Sample mesh order&nbsp;line</span></p><ul><li><p>Item one</p></li><li><p>Item two</p></li></ul>`;
    const text = pdfText(html);
    expect(text).toBe("Sample mesh order line\n\n• Item one\n• Item two");
    expect(text).not.toMatch(/[<>?]/);
  });

  it("printable is the same sanitiser (every PDF uses it)", () => {
    expect(printable("a\r\nb")).toBe("a\nb");
  });

  it("calls a value long over 60 characters or when it has several lines", () => {
    expect(isLongValue("short")).toBe(false);
    expect(isLongValue("x".repeat(61))).toBe(true);
    expect(isLongValue("line one\nline two")).toBe(true);
  });
});

describe("request summary text model (D-690)", () => {
  const base = {
    requestNo: "CUS-2026-000042",
    requesterName: "Test Person",
    requester: { loginId: "tperson", department: "Purchase", designation: "Officer", email: "t@example.com", manager: "Test Manager" },
    raisedOn: "3 Dec 2026, 10:00 am",
    workflowName: "Payment approval",
    title: "Payment approval",
    fields: [
      { label: "Subject / Approval details", value: "<p>Sample wire mesh, 80 metres at a made-up rate; total amount for the test order.</p>" },
      { label: "Department", value: "purchase" },
      { label: "Nature", value: "Capex" },
      { label: "Cheque No / PO No / Invoice No", value: "—" },
      { label: "Link", value: "" },
      { label: "Notes", value: "Short", wide: true },
    ],
  };

  it("the line under the title is number · raised by · day, without the title", () => {
    expect(metaLine({ ...base, raisedDay: "3 Dec 2026" })).toBe("CUS-2026-000042 · raised by Test Person · 3 Dec 2026");
    expect(metaLine({ ...base, raisedDay: null })).toBe("CUS-2026-000042 · raised by Test Person");
  });

  it("long text takes a full-width row; empty fields, a repeated department and a repeated subject are left out", () => {
    const rows = detailRows(base);
    const labels = rows.map((row) => row.label);
    expect(labels.filter((label) => label === "Department")).toHaveLength(1);
    expect(labels).not.toContain("Subject");
    expect(labels).not.toContain("Cheque No / PO No / Invoice No");
    expect(labels).not.toContain("Link");
    expect(rows.find((row) => row.label === "Subject / Approval details")?.wide).toBe(true);
    expect(rows.find((row) => row.label === "Notes")?.wide).toBe(true);
    expect(rows.find((row) => row.label === "Nature")?.wide).toBe(false);
    expect(isEmptyValue("—")).toBe(true);
    expect(isEmptyValue(" - ")).toBe(true);
    expect(isEmptyValue("0")).toBe(false);
  });

  it("keeps Subject when it differs from the approval type, and a form department that differs", () => {
    const rows = detailRows({ ...base, title: "Sample vendor payment", fields: [{ label: "Department", value: "Stores" }] });
    expect(rows.find((row) => row.label === "Subject")?.value).toBe("Sample vendor payment");
    expect(rows.filter((row) => row.label === "Department").map((row) => row.value)).toEqual(["Purchase", "Stores"]);
  });

  it("a work-task level says Marked done, an approval level Approved", () => {
    const person = { userId: 1, name: "Sample Approver", status: "APPROVED" as const, decidedAt: "4 Dec 2026, 9:00 am" };
    expect(personLine({ type: "WORK" }, person)).toBe("Sample Approver: Marked done · 4 Dec 2026, 9:00 am");
    expect(personLine({}, person)).toBe("Sample Approver: Approved · 4 Dec 2026, 9:00 am");
    expect(stepStatusText({ status: "APPROVED", type: "WORK" })).toBe("Done");
    expect(stepStatusText({ status: "APPROVED" })).toBe("Approved");
    expect(personLine({}, { ...person, comment: "<p>Fine\r\nby me</p>" })).toBe('Sample Approver: Approved · 4 Dec 2026, 9:00 am\n"Fine by me"');
  });

  it("builds the PDF from the model", async () => {
    const bytes = await buildRequestSummaryPdf({
      ...base,
      raisedDay: "3 Dec 2026",
      statusLabel: "In progress",
      progress: "Level 2 of 2",
      stages: [{ kind: "STEP", label: "Work", steps: [{ nodeId: "w", label: "Work", status: "APPROVED", type: "WORK", rule: "All 2 must mark it done", people: [{ userId: 1, name: "Sample Approver", status: "APPROVED", decidedAt: "4 Dec 2026" }] }] }],
      timeline: [{ at: "3 Dec 2026", text: "Submitted\r\n" }],
      attachments: [],
      generatedAt: "8 Dec 2026, 12:00 pm",
      generatedBy: "Test Person",
    });
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThanOrEqual(1);
    // Every sanitised string is drawable by Helvetica (encoding would throw otherwise).
    const font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
    for (const line of pdfText(`a\r\nb${ch(0xa0)}c${ch(0x200b)}₹ “x” नमस्ते 😀 Zażółć`).split("\n")) expect(() => font.encodeText(line)).not.toThrow();
  });
});
