import { describe, expect, it } from "vitest";
import { buildSnapshot, COLUMNS, daysWaiting, MODULES, sentBackIsOverdue, sentBackRespondBy, type OverdueItem } from "@/server/reports/overdue/model";
import { renderReportHtml, renderReportText } from "@/server/reports/overdue/render-html";
import { renderReportPdf } from "@/server/reports/overdue/render-pdf";
import { renderTeamPdf, SUMMARY_COLUMNS, WHOLE_SUMMARY_COLUMNS, teamSummaryTable } from "@/server/reports/overdue/render-team-pdf";
import { buildTeamSnapshot, individualVariables } from "@/server/reports/overdue/team";
import { pdfTexts } from "@/tests/helpers/pdf-text";
import type { WorkingCalendar } from "@/server/workflows/calendar";

// v1.113.0 (D-660..D-662): requests sent back for changes in the daily overdue report.
const calendar: WorkingCalendar = { workingDays: new Set(["MON", "TUE", "WED", "THU", "FRI", "SAT"]), holidays: new Set(["2026-12-08"]) };
const NOW = new Date("2026-12-10T03:30:00Z"); // Thu 10 Dec 2026, 9:00 am India
const ME = 7;

const sentBack = (over: Partial<OverdueItem> = {}): OverdueItem => ({
  key: "SENT_BACK:41",
  module: "SENT_BACK",
  ownerIds: [ME],
  ref: "REQ-2026-0041",
  title: "Laptop for the new engineer",
  dueAt: new Date("2026-12-09T00:00:00Z"),
  dueIsDay: true,
  path: "/users/requests/41",
  status: "Changes required",
  level: "Finance check",
  sentBackAt: new Date("2026-12-05T06:00:00Z"), // Sat 5 Dec, 11:30 am India
  sentBackBy: "Asha Rao",
  ...over,
});
const task: OverdueItem = { key: "TASK:1", module: "TASKS", ownerIds: [ME], ref: "TSK-1", title: "Count the stock", dueAt: new Date("2026-12-08T12:00:00Z"), path: "/users/tasks/1", priority: "HIGH", status: "Open" };

describe("the sent-back rule (N working days after the India day it was sent back)", () => {
  it("skips weekly offs and holidays; listed only after the respond-by day", () => {
    // Sent back Sat 5 Dec; 2 working days after: Mon 7, (Tue 8 holiday), Wed 9.
    const respondBy = sentBackRespondBy(new Date("2026-12-05T06:00:00Z"), 2, calendar);
    expect(respondBy).toBe("2026-12-09");
    expect(sentBackIsOverdue(respondBy, new Date("2026-12-09T12:00:00Z"))).toBe(false); // 9 Dec 5:30 pm India: still the respond-by day
    expect(sentBackIsOverdue(respondBy, NOW)).toBe(true);
    // Late evening India time counts on the India day.
    expect(sentBackRespondBy(new Date("2026-12-04T19:00:00Z"), 1, calendar)).toBe("2026-12-07"); // Sat 5 Dec 0:30 am India → Mon 7
    expect(sentBackRespondBy(new Date("2026-12-05T06:00:00Z"), 0, calendar)).toBe("2026-12-07"); // at least one working day
  });
  it("days waiting are India calendar days since it was sent back", () => {
    expect(daysWaiting(new Date("2026-12-05T06:00:00Z"), NOW)).toBe(5);
    expect(daysWaiting(new Date("2026-12-10T01:00:00Z"), NOW)).toBe(0);
  });
});

describe("the section in every channel", () => {
  it("its own section after My Approvals, with the sent-back columns and a tile", () => {
    expect(MODULES.indexOf("SENT_BACK")).toBe(MODULES.indexOf("APPROVALS") + 1);
    const snapshot = buildSnapshot({ recipient: { id: ME, name: "Harish Kumar" }, cc: null, items: [task, sentBack()], now: NOW, baseUrl: "https://approval.arssteels.net" })!;
    expect(snapshot.total).toBe(2);
    expect(snapshot.sections.map((section) => [section.number, section.title, section.count])).toEqual([
      [1, "Sent Back for Changes", 1],
      [2, "Tasks", 1],
    ]);
    expect(snapshot.tiles.map((tile) => tile.label)).toEqual(["Sent back", "Task"]);
    const table = snapshot.sections[0]!.tables[0]!;
    expect(table.columns).toEqual(COLUMNS.SENT_BACK);
    expect(table.rows[0]!.cells.map((cell) => cell.text)).toEqual(["REQ-2026-0041", "Laptop for the new engineer", "Asha Rao", "Finance check", "5 Dec 2026", "5 days", "9 Dec 2026", "1 day"]);
    expect(table.rows[0]!.url).toBe("https://approval.arssteels.net/users/requests/41");
  });
  it("email, text and PDF hold the same row", async () => {
    const snapshot = buildSnapshot({ recipient: { id: ME, name: "Harish Kumar" }, cc: null, items: [sentBack()], now: NOW, baseUrl: "https://approval.arssteels.net" })!;
    const html = renderReportHtml(snapshot, { logoUrl: "https://approval.arssteels.net/logo.png" });
    expect(html).toContain('data-module="SENT_BACK"');
    expect(html).toContain("01. Sent Back for Changes (1)");
    expect(html).toContain("Asha Rao");
    expect(renderReportText(snapshot)).toContain("01. Sent Back for Changes (1)");
    const texts = pdfTexts(await renderReportPdf(snapshot, null)).join(" ");
    expect(texts).toContain("Sent Back for Changes (1)");
    expect(texts).toContain("REQ-2026-0041");
    expect(texts).toContain("Days Waiting");
  });
  it("WhatsApp values count it (items and the oldest overdue days)", () => {
    const items = [sentBack({ dueAt: new Date("2026-12-07T00:00:00Z") })];
    const snapshot = buildSnapshot({ recipient: { id: ME, name: "Harish Kumar" }, cc: null, items, now: NOW, baseUrl: "https://x" })!;
    expect(individualVariables(snapshot, items, NOW)).toEqual(["Harish", "10 Dec 2026", "1", "3"]);
  });
  it("the team view and team PDF have a Sent Back column in MODULES order", async () => {
    expect(SUMMARY_COLUMNS).toEqual(["Employee", "Approvals", "Sent Back", "Tasks", "Projects", "Tickets", "Meetings", "Total"]); // D-663: no Reports To
    expect(SUMMARY_COLUMNS.slice(1, -1).length).toBe(MODULES.length);
    expect(WHOLE_SUMMARY_COLUMNS).toEqual(["Employee", "Reports To", "Approvals", "Sent Back", "Tasks", "Projects", "Tickets", "Meetings", "Total"]);
    const team = buildTeamSnapshot({ manager: { id: 1, name: "Manager One" }, members: [{ id: ME, name: "Harish Kumar", reportsTo: "Manager One" }], items: [task, sentBack()], now: NOW, baseUrl: "https://x" })!;
    expect(team.totals.SENT_BACK).toBe(1);
    expect(team.total).toBe(2);
    expect(teamSummaryTable(team).rows[0]!.cells.map((cell) => cell.text)).toEqual(["Harish Kumar", "0", "1", "1", "0", "0", "0", "2"]);
    const texts = pdfTexts(await renderTeamPdf(team, null)).join(" ");
    expect(texts).toContain("Sent Back");
  });
});
