import { describe, expect, it } from "vitest";
import { checkTemplateFile, downloadName, likeTerm, zipEntries } from "@/server/template-hub/file-check";
import { doc, docm, docx, exe, MIME, pdf, zip, zipNotDocx } from "../helpers/template-files";

// v1.131.0 (Template Hub, D-844): the upload check. Extension, declared type
// and the bytes must all agree; anything else is refused.
const MAX = 20 * 1024 * 1024;
const check = (name: string, declaredType: string, bytes: Uint8Array, max = MAX) => checkTemplateFile({ name, declaredType, size: bytes.length, bytes }, max);

describe("accepted files", () => {
  it("a real PDF, DOCX and DOC, with their own or an unknown declared type", () => {
    expect(check("Leave form.pdf", MIME.pdf, pdf())).toMatchObject({ ok: true, ext: "pdf", contentType: "application/pdf", label: "PDF" });
    expect(check("Leave form.docx", MIME.docx, docx())).toMatchObject({ ok: true, ext: "docx", label: "Word" });
    expect(check("Old form.doc", MIME.doc, doc())).toMatchObject({ ok: true, ext: "doc", contentType: "application/msword" });
    expect(check("Old form.doc", "", doc())).toMatchObject({ ok: true });
    expect(check("Leave form.PDF", "application/octet-stream", pdf())).toMatchObject({ ok: true, ext: "pdf" });
  });
  it("the stored type is the server's, never the browser's; the name loses folders", () => {
    const result = check("..\\..\\evil/Leave form.docx", "", docx());
    expect(result).toMatchObject({ ok: true, name: "Leave form.docx", contentType: MIME.docx });
  });
});

describe("refused files", () => {
  it("other types and macro-enabled Word", () => {
    expect(check("sheet.xlsx", "", zip({ "[Content_Types].xml": "x" }))).toMatchObject({ ok: false, message: expect.stringContaining("Only Word") });
    expect(check("tool.exe", "application/x-msdownload", exe())).toMatchObject({ ok: false });
    expect(check("run.js", "text/javascript", Buffer.from("alert(1)"))).toMatchObject({ ok: false });
    expect(check("page.html", "text/html", Buffer.from("<script>x</script>"))).toMatchObject({ ok: false });
    expect(check("macro.docm", "application/vnd.ms-word.document.macroEnabled.12", docm())).toMatchObject({ ok: false, message: expect.stringContaining("Macro-enabled") });
    expect(check("noext", "", pdf())).toMatchObject({ ok: false });
  });
  it("MIME spoofing: a .pdf that is an executable, a .docx that isn't a DOCX, a .doc that is a PDF", () => {
    expect(check("invoice.pdf", MIME.pdf, exe())).toMatchObject({ ok: false, message: "This isn't a real PDF file." });
    expect(check("form.docx", MIME.docx, zipNotDocx())).toMatchObject({ ok: false, message: "This isn't a real Word (.docx) file." });
    expect(check("form.docx", MIME.docx, exe())).toMatchObject({ ok: false });
    expect(check("form.docx", MIME.docx, pdf())).toMatchObject({ ok: false });
    expect(check("form.doc", MIME.doc, pdf())).toMatchObject({ ok: false, message: "This isn't a real Word (.doc) file." });
  });
  it("a declared type that contradicts the extension", () => {
    expect(check("form.pdf", "application/x-msdownload", pdf())).toMatchObject({ ok: false, message: expect.stringContaining("isn't a PDF file") });
    expect(check("form.docx", "application/pdf", docx())).toMatchObject({ ok: false });
  });
  it("macros inside a .docx renamed from .docm, and inside a .doc", () => {
    expect(check("renamed.docx", MIME.docx, docm())).toMatchObject({ ok: false, message: expect.stringContaining("macros") });
    expect(check("old.doc", MIME.doc, doc(true))).toMatchObject({ ok: false, message: expect.stringContaining("macros") });
  });
  it("empty, oversize, damaged", () => {
    expect(check("empty.pdf", MIME.pdf, new Uint8Array())).toMatchObject({ ok: false, message: "The file is empty." });
    expect(check("big.pdf", MIME.pdf, pdf(), 100)).toMatchObject({ ok: false, message: expect.stringContaining("larger than") });
    expect(check("cut.pdf", MIME.pdf, Buffer.from("%PDF-1.4\n1 0 obj\n"))).toMatchObject({ ok: false, message: expect.stringContaining("damaged") });
    const cut = docx().subarray(0, 60);
    expect(check("cut.docx", MIME.docx, cut)).toMatchObject({ ok: false });
    expect(check("tiny.doc", MIME.doc, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))).toMatchObject({ ok: false });
  });
  it("unsafe entry names and zip bombs in a .docx", () => {
    expect(check("trav.docx", MIME.docx, docx(["x"], { "../../evil.txt": "x" }))).toMatchObject({ ok: false, message: expect.stringContaining("damaged") });
    const bomb = Buffer.from(docx());
    // Claim a 300 MB unpacked entry in the central directory of an otherwise valid file.
    const entries = zipEntries(bomb)!;
    expect(entries.length).toBeGreaterThan(0);
    const dir = bomb.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    bomb.writeUInt32LE(300 * 1024 * 1024, dir + 24);
    expect(check("bomb.docx", MIME.docx, bomb)).toMatchObject({ ok: false, message: expect.stringContaining("unusually large") });
  });
});

describe("names", () => {
  it("download names: template name + extension, no unsafe characters", () => {
    expect(downloadName("Leave application", "docx")).toBe("Leave application.docx");
    expect(downloadName('HR/Admin\\c:"d"<e>', "pdf")).toBe("HR-Admin-cde.pdf");
    expect(downloadName("...", "pdf")).toBe("template.pdf");
    expect(downloadName("x".repeat(300), "pdf").length).toBeLessThanOrEqual(144);
  });
  it("search terms match %, _ and \\ literally", () => {
    expect(likeTerm("50%_off\\x")).toBe("%50\\%\\_off\\\\x%");
  });
});
