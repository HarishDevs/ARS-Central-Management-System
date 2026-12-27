import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { acknowledgementLine, buildHandoverPdf, mayViewHandover, type HandoverDoc } from "@/server/assets/handover-pdf";

// v1.128.0 (spec §8): who may open a handover document, its acknowledgement
// line, and that the PDF builds (A4, text the font can't draw replaced, long tables paged).
const doc: HandoverDoc = {
  id: 7,
  handoverNo: "HND-2026-00007",
  kind: "ISSUE",
  userId: 10,
  personName: "Ravi Kumar",
  loginId: "ravi",
  departmentName: "Sales",
  issuedBy: "IT Exec",
  createdAt: new Date("2026-12-27T05:00:00Z"),
  acknowledgedAt: null,
  ackIp: null,
  ackNote: null,
  note: "₹ “smart” — text",
  assets: Array.from({ length: 40 }, (_, n) => ({ assetTag: `ARS-LAP-${String(n).padStart(5, "0")}`, name: `Laptop ${n} हिन्दी`, serialNo: `SN${n}`, condition: "GOOD", categoryName: "Laptop", accessories: n === 0 ? ["ARS-ACC-00001 Mouse"] : [] })),
};

describe("mayViewHandover", () => {
  const viewer = (id: number, roles: string[] = ["USER"], teamIds: number[] = []) => ({ id, roles, teamIds });
  it("the person, IT Assets staff and managers above the person; nobody else", () => {
    expect(mayViewHandover(viewer(10), 10)).toBe(true);
    expect(mayViewHandover(viewer(2, ["USER", "ASSET_RO_AUDITOR"]), 10)).toBe(true);
    expect(mayViewHandover(viewer(3, ["USER"], [10, 11]), 10)).toBe(true);
    expect(mayViewHandover(viewer(4, ["USER"], [11]), 10)).toBe(false);
    expect(mayViewHandover(viewer(5, ["USER", "IT_ADMIN"]), 10)).toBe(false);
  });
});

describe("acknowledgementLine", () => {
  it("says not yet, or when and from where", () => {
    expect(acknowledgementLine(doc)).toBe("Not yet acknowledged by Ravi Kumar.");
    const line = acknowledgementLine({ ...doc, acknowledgedAt: new Date("2026-12-27T06:00:00Z"), ackIp: "10.0.0.5" });
    expect(line).toContain("Acknowledged by Ravi Kumar on");
    expect(line).toContain("from IP 10.0.0.5");
  });
});

describe("buildHandoverPdf", () => {
  it("builds an A4 PDF over several pages without failing on characters Helvetica can't draw", async () => {
    const bytes = await buildHandoverPdf(doc, { generatedBy: "Tester", terms: "I have received the assets.", logo: null });
    const pdf = await PDFDocument.load(bytes);
    expect(pdf.getPageCount()).toBeGreaterThan(1);
    const [width, height] = [pdf.getPage(0).getWidth(), pdf.getPage(0).getHeight()];
    expect(Math.round(width)).toBe(595);
    expect(Math.round(height)).toBe(842);
    expect(pdf.getTitle()).toBe("Handover HND-2026-00007");
  });
});
