import { printable } from "@/server/pdf/request-summary";
import { TEAM_REPORT_SCOPE_WORDS } from "@/server/admin/team-report-scope";
import { MODULE_COLOUR } from "@/server/reports/overdue/render-html";
import { createPdfKit, MARGIN, MUTED, NAVY, requiredActionBox, WHITE, INK } from "@/server/reports/overdue/render-pdf";
import { MODULES, MODULE_TITLE, type OverdueModule, type SnapshotTable } from "@/server/reports/overdue/model";
import { firstName, teamSnapshotHash, type TeamSnapshot } from "@/server/reports/overdue/team";

// v1.110.0 (D-641, D-644): a manager's team overdue PDF (the WhatsApp team
// summary's DOCUMENT header). The same kit, banner, colours and tables as the
// person's PDF: the greeting, a summary table by employee (Approvals / Tasks /
// Projects / Tickets / Meetings / Total, with a total row), then one part per
// employee ("Reports to …") with their own report's sections and tables, as
// their own email shows them. Only people with overdue items are listed.

// v1.113.0 (D-660): "Sent Back" (requests sent back for changes) after Approvals, in MODULES order.
// v1.113.0 (D-663, D-664): for a DIRECT team "Reports To" is always the
// recipient, so the column is dropped; a WHOLE_TEAM report keeps it.
export const SUMMARY_COLUMNS = ["Employee", "Approvals", "Sent Back", "Tasks", "Projects", "Tickets", "Meetings", "Total"];
export const WHOLE_SUMMARY_COLUMNS = ["Employee", "Reports To", "Approvals", "Sent Back", "Tasks", "Projects", "Tickets", "Meetings", "Total"];
export const summaryColumns = (team: Pick<TeamSnapshot, "reach">) => (team.reach === "WHOLE_TEAM" ? WHOLE_SUMMARY_COLUMNS : SUMMARY_COLUMNS);

// The summary by employee, with a total row (also used by the page).
export function teamSummaryTable(team: TeamSnapshot): SnapshotTable {
  const whole = team.reach === "WHOLE_TEAM";
  const rows = team.people.map((person) => ({
    key: `PERSON:${person.id}`,
    url: "",
    cells: [{ text: person.name, kind: "id" as const }, ...(whole ? [{ text: person.reportsTo ?? "-" }] : []), ...MODULES.map((mod) => ({ text: String(person.counts[mod]) })), { text: String(person.total), kind: "id" as const }],
  }));
  rows.push({ key: "TOTAL", url: "", cells: [{ text: whole ? "Total" : `Total (${team.people.length} ${team.people.length === 1 ? "person" : "people"})`, kind: "id" as const }, ...(whole ? [{ text: `${team.people.length} ${team.people.length === 1 ? "person" : "people"}` }] : []), ...MODULES.map((mod) => ({ text: String(team.totals[mod]) })), { text: String(team.total), kind: "id" as const }] });
  return { heading: null, columns: summaryColumns(team), count: team.people.length, rows, more: 0 };
}

// In a team report "My Approvals" is the employee's approvals.
export const teamSectionTitle = (module: OverdueModule) => (module === "APPROVALS" ? "Approvals" : MODULE_TITLE[module]);

export const teamIntro = (team: TeamSnapshot) =>
  `${team.people.length} ${team.people.length === 1 ? "person" : "people"} in your team (${TEAM_REPORT_SCOPE_WORDS[team.reach]}) ${team.people.length === 1 ? "has" : "have"} ${team.total} overdue item${team.total === 1 ? "" : "s"}. Only people with overdue items are listed.`;
export const TEAM_ACTION = "Kindly follow up with the people above on their overdue items, so they are completed and updated in ARS CMS at the earliest.";

export async function renderTeamPdf(team: TeamSnapshot, logoPng: Uint8Array | null): Promise<Uint8Array> {
  const kit = await createPdfKit(logoPng);
  const { doc, regular, bold, width, text } = kit;
  doc.setTitle(`ARS CMS - Team Overdue Report - ${printable(team.manager.name)} - ${team.day}`);
  doc.setAuthor("ARS CMS");
  doc.setCreator("ARS CMS - Automated Escalation System");
  doc.setSubject(`team snapshot ${teamSnapshotHash(team)}`);
  doc.setKeywords(team.people.map((person) => `PERSON:${person.id}`));
  doc.setCreationDate(new Date(team.generatedAt));
  doc.setModificationDate(new Date(team.generatedAt));

  kit.banner("Team Overdue Report");
  text(`Dear ${firstName(team.manager.name)},`, MARGIN, kit.y, 13, bold, NAVY);
  const when = printable(team.generatedLabel);
  kit.page().drawText(when, { x: MARGIN + width - regular.widthOfTextAtSize(when, 9), y: kit.y - 10, size: 9, font: regular, color: INK });
  kit.moveDown(18);
  text(teamIntro(team), MARGIN, kit.y, 9.5, regular);
  kit.moveDown(17);

  // ---- summary by employee ----------------------------------------------------
  kit.sectionTitle("Summary by employee", "TASKS");
  kit.drawTable(teamSummaryTable(team), MODULE_COLOUR.TASKS, { withAction: false, boldLast: true });

  // ---- one part per employee ----------------------------------------------------
  for (const person of team.people) {
    kit.ensure(24 + 20 + 15 + 22);
    const page = kit.page();
    page.drawRectangle({ x: MARGIN, y: kit.y - 22, width, height: 22, color: NAVY });
    const label = printable(`${person.name} (${person.total})`);
    page.drawText(label, { x: MARGIN + 8, y: kit.y - 15.5, size: 11, font: bold, color: WHITE });
    if (team.reach === "WHOLE_TEAM" && person.reportsTo) page.drawText(printable(`Reports to ${person.reportsTo}`), { x: MARGIN + 16 + bold.widthOfTextAtSize(label, 11), y: kit.y - 15, size: 8.5, font: regular, color: WHITE });
    kit.moveDown(30);
    for (const section of person.snapshot.sections) {
      kit.sectionTitle(`${teamSectionTitle(section.module)} (${section.count})`, section.module);
      for (const table of section.tables) kit.drawTable(table, MODULE_COLOUR[section.module]);
    }
  }

  requiredActionBox(kit, TEAM_ACTION);
  kit.ensure(40);
  text(team.reach === "WHOLE_TEAM" ? "This report lists only the people in your reporting line who have overdue items." : "This report lists only your direct reports who have overdue items.", MARGIN, kit.y - 34, 8, regular, MUTED);
  kit.pageNumbers(`Team of ${team.manager.name}`, team.day);
  return doc.save();
}
