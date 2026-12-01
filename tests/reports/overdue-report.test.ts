import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import {
  buildSnapshot,
  ccFor,
  dedupe,
  freeze,
  itemsFor,
  MAX_ROWS_PER_MODULE,
  overdueDays,
  reportDueDay,
  snapshotHash,
  snapshotKeys,
  type OverdueItem,
  type PersonFacts,
} from "@/server/reports/overdue/model";
import { renderReportHtml, renderReportText } from "@/server/reports/overdue/render-html";
import { renderReportPdf } from "@/server/reports/overdue/render-pdf";
import { pdfTexts } from "@/tests/helpers/pdf-text";

// v1.100.0 (D-519..D-529): the daily overdue report's pure rules: India
// calendar days, only modules with records, project tables, meeting
// subsections, the 200-row cap, dedupe, the person's own items only, who is
// copied, when it is due, and that the email and the PDF hold the same records.
const NOW = new Date("2026-12-01T03:30:00Z"); // Tue 1 Dec 2026, 9:00 am India
const ME = 7;
const OTHER = 8;
let seq = 0;
const item = (over: Partial<OverdueItem> = {}): OverdueItem => {
  seq += 1;
  return {
    key: `TASK:${seq}`,
    module: "TASKS",
    ownerIds: [ME],
    ref: `TSK-${1000 + seq}`,
    title: `Task ${seq}`,
    dueAt: new Date("2026-11-28T12:00:00Z"),
    path: `/users/tasks/${seq}`,
    priority: "HIGH",
    status: "Open",
    department: "IT",
    assignee: "Harish",
    ...over,
  };
};
type Cc = Parameters<typeof buildSnapshot>[0]["cc"];
const snap = (items: OverdueItem[], cc: Cc = null) => buildSnapshot({ recipient: { id: ME, name: "Harish Kumar" }, cc, items, now: NOW, baseUrl: "https://approval.arssteels.net/" })!;

describe("overdue days (India calendar days)", () => {
  it("counts India days, not 24-hour blocks", () => {
    expect(overdueDays(new Date("2026-11-30T17:00:00Z"), NOW)).toBe(1); // 30 Nov 10:30 pm India
    expect(overdueDays(new Date("2026-11-30T19:00:00Z"), NOW)).toBe(0); // 1 Dec 0:30 am India
    expect(overdueDays(new Date("2026-11-26T00:00:00Z"), NOW, true)).toBe(5); // a calendar day
  });
});

describe("dynamic module visibility (brief §6)", () => {
  it("nothing eligible: no snapshot at all (no email, no PDF)", () => {
    expect(buildSnapshot({ recipient: { id: ME, name: "X" }, cc: null, items: [], now: NOW, baseUrl: "https://x" })).toBeNull();
  });
  it("only tasks: only the Tasks tile and section", () => {
    const s = snap([item(), item()]);
    expect(s.tiles.map((tile) => tile.module)).toEqual(["TASKS"]);
    expect(s.sections.map((section) => [section.module, section.count, section.number])).toEqual([["TASKS", 2, 1]]);
  });
  it("approvals + tickets: just those two, numbered 1 and 2", () => {
    const s = snap([item({ key: "APPROVAL:1", module: "APPROVALS", approver: "Harish", level: "HOD" }), item({ key: "TICKET:1", module: "TICKETS", category: "IT Hardware" })]);
    expect(s.sections.map((section) => `${section.number}.${section.module}`)).toEqual(["1.APPROVALS", "2.TICKETS"]);
    expect(s.tiles.find((tile) => tile.module === "TICKETS")?.label).toBe("Ticket");
  });
  it("only MOM actions: Meetings with only the Pending MOM Actions subsection", () => {
    const s = snap([item({ module: "MEETINGS", part: "MOM_ACTIONS", meeting: { no: "MTG-1", title: "Plant review" } })]);
    expect(s.sections).toHaveLength(1);
    expect(s.sections[0]!.tables.map((table) => table.heading)).toEqual(["Pending MOM Actions"]);
    expect(s.tiles[0]!.sub).toBe("(1 MOM)");
  });
  it("three projects: three tables headed by the project name; the tile counts projects", () => {
    const projects = [1, 2, 3].map((id) => ({ id, name: `Project ${String.fromCharCode(64 + id)}` }));
    const s = snap([item({ module: "PROJECTS", project: projects[2] }), item({ module: "PROJECTS", project: projects[0] }), item({ module: "PROJECTS", project: projects[1] }), item({ module: "PROJECTS", project: projects[0] })]);
    const section = s.sections[0]!;
    expect(section.tables.map((table) => `${table.heading}:${table.rows.length}`)).toEqual(["Project: Project A:2", "Project: Project B:1", "Project: Project C:1"]);
    expect(s.tiles[0]).toMatchObject({ count: 3, label: "Projects", sub: "(4 tasks)" });
  });
  it("never an empty table or a zero-count section", () => {
    const s = snap([item({ module: "MEETINGS", part: "FOLLOW_UPS" }), item()]);
    for (const section of s.sections) {
      expect(section.count).toBeGreaterThan(0);
      for (const table of section.tables) expect(table.rows.length).toBeGreaterThan(0);
    }
    expect(s.sections.find((section) => section.module === "MEETINGS")!.tables.map((table) => table.part)).toEqual(["FOLLOW_UPS"]);
  });
  it("at most 200 rows per module, with +N more", () => {
    const many = Array.from({ length: MAX_ROWS_PER_MODULE + 7 }, () => item());
    const section = snap(many).sections[0]!;
    expect(section.count).toBe(207);
    expect(section.tables[0]!.rows).toHaveLength(200);
    expect(section.more).toBe(7);
  });
});

describe("the person's own items only (D-521)", () => {
  it("drops other people's items and keeps one copy of a record", () => {
    const mine = item();
    const theirs = item({ ownerIds: [OTHER] });
    const both = item({ key: "MEETING:9", module: "MEETINGS", part: "SCHEDULE", ownerIds: [ME, OTHER] });
    expect(itemsFor([mine, theirs, both], ME).map((one) => one.key).sort()).toEqual([mine.key, both.key].sort());
    expect(itemsFor([mine, theirs, both], OTHER).map((one) => one.key).sort()).toEqual([theirs.key, both.key].sort());
    expect(dedupe([mine, { ...mine, module: "MEETINGS", part: "MOM_ACTIONS" }])).toHaveLength(1);
  });
  it("every link is a full https link from APP_BASE_URL", () => {
    const s = snap([item({ path: "/users/tasks/55" })]);
    expect(s.sections[0]!.tables[0]!.rows[0]!.url).toBe("https://approval.arssteels.net/users/tasks/55");
  });
});

describe("who is copied (D-525)", () => {
  const person = (over: Partial<PersonFacts> = {}): PersonFacts => ({
    id: ME,
    name: "Harish",
    email: "h@x.test",
    active: true,
    manager: { id: 2, name: "Manager", email: "m@x.test", active: true },
    hod: { id: 3, name: "Hod", email: "hod@x.test", active: true },
    ...over,
  });
  it("the active manager; else the HOD; else nobody; never the person; off = nobody", () => {
    expect(ccFor(person(), true)).toEqual({ id: 2, name: "Manager", kind: "MANAGER" });
    expect(ccFor(person({ manager: { id: 2, name: "Manager", email: "m@x.test", active: false } }), true)).toEqual({ id: 3, name: "Hod", kind: "HOD" });
    expect(ccFor(person({ manager: null }), true)?.kind).toBe("HOD");
    expect(ccFor(person({ manager: null, hod: null }), true)).toBeNull();
    expect(ccFor(person({ manager: null, hod: { id: ME, name: "Self", email: "h@x.test", active: true } }), true)).toBeNull();
    expect(ccFor(person(), false)).toBeNull();
  });
  it("the copy line sits under the greeting in the email and the PDF", async () => {
    const s = snap([item()], { id: 2, name: "Ravi Kumar", kind: "MANAGER" });
    expect(s.ccLine).toBe("Copied to your reporting manager, Ravi Kumar.");
    expect(renderReportHtml(s, { logoUrl: "https://x/logo.png" })).toContain("Copied to your reporting manager, Ravi Kumar.");
    expect(pdfTexts(await renderReportPdf(s, null))).toContain("Copied to your reporting manager, Ravi Kumar.");
    expect(snap([item()], { id: 3, name: "Hod", kind: "HOD" }).ccLine).toBe("Copied to your head of department, Hod.");
    expect(snap([item()]).ccLine).toBeNull();
  });
});

describe("when it is due (D-519)", () => {
  const calendar = { isWorkingDay: (day: string) => day !== "2026-12-06" && day !== "2026-12-25" };
  it("from the set hour, on a working day only", () => {
    expect(reportDueDay(new Date("2026-12-01T03:00:00Z"), 9, calendar)).toBeNull(); // 8:30 am
    expect(reportDueDay(new Date("2026-12-01T03:30:00Z"), 9, calendar)).toBe("2026-12-01");
    expect(reportDueDay(new Date("2026-12-01T12:00:00Z"), 9, calendar)).toBe("2026-12-01"); // a late run still sends
    expect(reportDueDay(new Date("2026-12-06T05:00:00Z"), 9, calendar)).toBeNull(); // weekly off
    expect(reportDueDay(new Date("2026-12-25T05:00:00Z"), 9, calendar)).toBeNull(); // holiday
  });
});

describe("email and PDF are drawn from one snapshot (D-523, brief scenario 14)", () => {
  const full = () =>
    freeze(
      snap([
        item({ key: "APPROVAL:1", module: "APPROVALS", ref: "APR-1042", title: "Purchase <b>steel</b> & grade", raisedBy: "Employee A", approver: "Harish", level: "HOD approval" }),
        item({ ref: "TSK-2187", title: "Database audit" }),
        item({ module: "PROJECTS", ref: "PRJ-4101", project: { id: 4, name: "ARS CMS Implementation" } }),
        item({ module: "PROJECTS", ref: "PRJ-5203", project: { id: 5, name: "Salesforce Integration" } }),
        item({ key: "TICKET:3", module: "TICKETS", ref: "IT-1025", category: "IT Hardware", title: "Laptop replacement" }),
        item({ module: "MEETINGS", part: "MOM_ACTIONS", ref: "TSK-9", title: "Submit production report", meeting: { no: "MTG-26", title: "Plant Review" } }),
        item({
          key: "MEETING:2",
          module: "MEETINGS",
          part: "SCHEDULE",
          ref: "MTG-27",
          title: "Weekly review",
          meeting: { no: "MTG-27", title: "Weekly review" },
          start: new Date("2026-11-30T04:30:00Z"),
          end: new Date("2026-11-30T05:30:00Z"),
          dueAt: new Date("2026-11-30T05:30:00Z"),
          meetingOwner: "Owner",
        }),
        item({ key: "POINT:5", module: "MEETINGS", part: "FOLLOW_UPS", ref: "MTG-20", title: "Vendor follow-up", dueAt: new Date("2026-11-27T00:00:00Z"), dueIsDay: true, meeting: { no: "MTG-20", title: "Vendor meet" } }),
      ]),
    );
  it("holds the same records, in the same order, in both", async () => {
    const s = full();
    const keys = snapshotKeys(s);
    expect(keys).toHaveLength(8);
    const html = renderReportHtml(s, { logoUrl: "https://approval.arssteels.net/branding/ars-cms-logo-192.png" });
    expect([...html.matchAll(/data-key="([^"]+)"/g)].map((match) => match[1])).toEqual(keys);
    const bytes = await renderReportPdf(s, null);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getKeywords()).toBe(keys.join(" "));
    expect(doc.getSubject()).toBe(`snapshot ${snapshotHash(s)}`);
    const texts = pdfTexts(bytes);
    const all = texts.join("\n");
    for (const section of s.sections) {
      expect(texts).toContain(`${String(section.number).padStart(2, "0")}. ${section.title} (${section.count})`);
      for (const table of section.tables) {
        if (table.heading) expect(texts).toContain(`${table.heading} (${table.count})`);
        for (const row of table.rows) {
          expect(all).toContain(row.cells[0]!.text.split(" ")[0]!);
          expect(html).toContain(row.url);
        }
      }
    }
    // One Open button per record in each (a status cell may also read "Open").
    const openStatus = s.sections.flatMap((section) => section.tables.flatMap((table) => table.rows)).filter((row) => row.cells.some((cell) => cell.kind === "status" && cell.text === "Open")).length;
    expect(texts.filter((text) => text === "Open")).toHaveLength(keys.length + openStatus);
    expect(html.match(/>Open &#8599;</g)).toHaveLength(keys.length);
  });
  it("can't change once built, and escapes every value", () => {
    const s = full();
    expect(() => {
      (s.sections as unknown as unknown[]).push({});
    }).toThrow();
    const html = renderReportHtml(s, { logoUrl: "https://x" });
    expect(html).not.toContain("<b>steel</b>");
    expect(html).toContain("Purchase &lt;b&gt;steel&lt;/b&gt; &amp; grade");
    expect(renderReportText(s)).toContain("Required action:");
  });
});
