import type { Cell, OverdueModule, OverdueSnapshot, SnapshotTable } from "@/server/reports/overdue/model";

// v1.100.0 (D-524): the daily overdue report as an email. Table-based HTML
// with inline styles only (Outlook and Gmail drop <style> blocks and flexbox),
// drawn from the snapshot alone, so it holds exactly the records the PDF holds
// (D-523). Every value is escaped. A plain-text part goes with it.

export const esc = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export const MODULE_COLOUR: Record<OverdueModule, { bg: string; border: string; fg: string; bar: string }> = {
  APPROVALS: { bg: "#FDEDED", border: "#F6C9C9", fg: "#B91C1C", bar: "#7C3AED" },
  SENT_BACK: { bg: "#FFF1E6", border: "#F8D3B0", fg: "#C2410C", bar: "#EA580C" }, // v1.113.0 (D-660)
  TASKS: { bg: "#EAF3FF", border: "#C7DDFB", fg: "#1D4ED8", bar: "#2563EB" },
  PROJECTS: { bg: "#F1EDFF", border: "#D9CFFB", fg: "#6D28D9", bar: "#7C3AED" },
  TICKETS: { bg: "#FFF6E5", border: "#F6DDB0", fg: "#B45309", bar: "#D97706" },
  MEETINGS: { bg: "#EAF8EE", border: "#BFE5CB", fg: "#15803D", bar: "#16A34A" },
};
export const TONE: Record<NonNullable<Cell["tone"]>, { bg: string; fg: string }> = {
  red: { bg: "#FDE2E2", fg: "#B91C1C" },
  amber: { bg: "#FEF3C7", fg: "#92400E" },
  grey: { bg: "#EEF2F6", fg: "#374151" },
  blue: { bg: "#DBEAFE", fg: "#1D4ED8" },
};
const NAVY = "#0B2A4A";
const INK = "#1F2937";
const MUTED = "#6B7280";
const LINE = "#E3E8EF";
const FONT = "font-family:Segoe UI,Arial,Helvetica,sans-serif;";

function cellHtml(cell: Cell): string {
  const text = esc(cell.text);
  if (cell.kind === "overdue" || cell.kind === "priority") {
    const tone = TONE[cell.tone ?? (cell.kind === "overdue" ? "red" : "grey")];
    return `<span style="display:inline-block;padding:2px 8px;border-radius:10px;background:${tone.bg};color:${tone.fg};font-weight:600;font-size:11px;white-space:nowrap;">${text}</span>`;
  }
  if (cell.kind === "id") return `<span style="font-weight:600;color:${INK};">${text}</span>`;
  return text;
}

function tableHtml(table: SnapshotTable, colour: { bar: string; bg: string; fg: string }): string {
  const head = [...table.columns, "Action"]
    .map((name) => `<th align="left" style="${FONT}padding:6px 8px;font-size:11px;font-weight:700;color:${NAVY};background:#EEF3F9;border-bottom:1px solid ${LINE};white-space:nowrap;">${esc(name)}</th>`)
    .join("");
  const rows = table.rows
    .map(
      (row) =>
        `<tr data-key="${esc(row.key)}">${row.cells.map((cell) => `<td style="${FONT}padding:6px 8px;font-size:12px;color:${INK};border-bottom:1px solid ${LINE};vertical-align:top;">${cellHtml(cell)}</td>`).join("")}` +
        `<td style="${FONT}padding:6px 8px;border-bottom:1px solid ${LINE};white-space:nowrap;"><a href="${esc(row.url)}" target="_blank" rel="noopener" style="display:inline-block;padding:3px 10px;border:1px solid #2563EB;border-radius:4px;color:#1D4ED8;font-size:11px;font-weight:700;text-decoration:none;">Open &#8599;</a></td></tr>`,
    )
    .join("");
  const more = table.more > 0 ? `<tr><td colspan="${table.columns.length + 1}" style="${FONT}padding:6px 8px;font-size:12px;color:${MUTED};">+${table.more} more, open ARS CMS to see them all.</td></tr>` : "";
  const heading = table.heading
    ? `<tr><td style="${FONT}padding:8px 10px;font-size:13px;font-weight:700;color:${colour.fg};background:${colour.bg};">${esc(table.heading)} (${table.count})</td></tr>`
    : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ${LINE};border-collapse:collapse;margin:0 0 10px 0;">${heading}<tr><td style="padding:0;"><table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;"><tr>${head}</tr>${rows}${more}</table></td></tr></table>`;
}

export interface HtmlOptions {
  logoUrl: string; // an absolute https address in emails
}

export function renderReportHtml(snapshot: OverdueSnapshot, options: HtmlOptions): string {
  const tileWidth = `${Math.floor(100 / Math.max(1, snapshot.tiles.length))}%`;
  const tiles = snapshot.tiles
    .map((tile) => {
      const colour = MODULE_COLOUR[tile.module];
      return `<td valign="top" width="${tileWidth}" style="padding:4px;width:${tileWidth};"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${colour.bg};border:1px solid ${colour.border};border-radius:8px;"><tr><td align="center" style="${FONT}padding:10px 6px;"><div style="font-size:26px;font-weight:800;color:${colour.fg};line-height:1.1;">${String(tile.count).padStart(2, "0")}</div><div style="font-size:13px;color:${INK};">${esc(tile.label)}</div>${tile.sub ? `<div style="font-size:11px;color:${colour.fg};">${esc(tile.sub)}</div>` : ""}</td></tr></table></td>`;
    })
    .join("");
  const sections = snapshot.sections
    .map((section) => {
      const colour = MODULE_COLOUR[section.module];
      const title = `${String(section.number).padStart(2, "0")}. ${section.title} (${section.count})`;
      return `<tr><td style="padding:14px 24px 0 24px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="${FONT}border-left:5px solid ${colour.bar};padding:2px 0 2px 10px;font-size:16px;font-weight:700;color:${NAVY};" data-module="${section.module}">${esc(title)}</td></tr><tr><td style="padding-top:8px;">${section.tables.map((table) => tableHtml(table, colour)).join("")}</td></tr></table></td></tr>`;
    })
    .join("");
  const greetingName = esc(snapshot.recipient.name.split(" ")[0] ?? snapshot.recipient.name);
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>ARS CMS – Overdue Escalation Report</title></head>
<body style="margin:0;padding:0;background:#F3F5F8;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F3F5F8;"><tr><td align="center" style="padding:16px 8px;">
<table role="presentation" width="760" cellpadding="0" cellspacing="0" style="width:100%;max-width:760px;background:#FFFFFF;border:1px solid ${LINE};border-radius:8px;">
<tr><td style="background:${NAVY};border-radius:8px 8px 0 0;padding:14px 24px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td width="96" valign="middle"><img src="${esc(options.logoUrl)}" width="84" height="84" alt="ARS CMS" style="display:block;border:0;border-radius:6px;"></td>
<td valign="middle" style="${FONT}padding-left:12px;color:#FFFFFF;"><div style="font-size:20px;font-weight:800;">ARS CMS</div><div style="font-size:15px;font-weight:600;">Overdue Escalation Report</div></td>
<td align="right" valign="middle"><span style="${FONT}display:inline-block;background:#DC2626;color:#FFFFFF;font-weight:800;font-size:13px;letter-spacing:.5px;padding:7px 14px;border-radius:6px;">ACTION REQUIRED</span></td>
</tr></table></td></tr>
<tr><td style="padding:16px 24px 4px 24px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td style="${FONT}font-size:18px;font-weight:700;color:${NAVY};">Dear ${greetingName},</td>
<td align="right" style="${FONT}font-size:12px;color:${INK};white-space:nowrap;">${esc(snapshot.generatedLabel)}</td></tr>
<tr><td colspan="2" style="${FONT}font-size:13px;color:${INK};padding-top:4px;">${esc(snapshot.intro)}</td></tr>
${snapshot.ccLine ? `<tr><td colspan="2" style="${FONT}font-size:12px;color:${MUTED};padding-top:4px;" data-cc="1">${esc(snapshot.ccLine)}</td></tr>` : ""}
</table></td></tr>
<tr><td style="padding:8px 20px 0 20px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${tiles}</tr></table></td></tr>
${sections}
<tr><td style="padding:14px 24px 0 24px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FDECEC;border:1px solid #F6C9C9;border-radius:6px;"><tr><td style="${FONT}padding:10px 12px;font-size:13px;color:#7F1D1D;"><strong style="color:#B91C1C;">Required action:</strong> ${esc(snapshot.requiredAction)}</td></tr></table></td></tr>
<tr><td style="${FONT}padding:14px 24px 20px 24px;font-size:13px;color:${INK};">Regards,<br><strong>ARS CMS – Automated Escalation System</strong><br><span style="font-size:11px;color:${MUTED};">This is an automated email sent once a working day while items are overdue. Records completed in ARS CMS drop out of the next report.</span></td></tr>
</table></td></tr></table>
</body></html>`;
}

// The plain-text part (and the in-app summary line).
export function renderReportText(snapshot: OverdueSnapshot): string {
  const lines = [`Dear ${snapshot.recipient.name},`, "", snapshot.intro];
  if (snapshot.ccLine) lines.push(snapshot.ccLine);
  lines.push(`Generated ${snapshot.generatedLabel}.`, "");
  for (const section of snapshot.sections) {
    lines.push(`${String(section.number).padStart(2, "0")}. ${section.title} (${section.count})`);
    for (const table of section.tables) {
      if (table.heading) lines.push(`  ${table.heading} (${table.count})`);
      for (const row of table.rows) lines.push(`  - ${row.cells.map((cell) => cell.text).join(" | ")}`, `    ${row.url}`);
      if (table.more > 0) lines.push(`  +${table.more} more, open ARS CMS to see them all.`);
    }
    lines.push("");
  }
  lines.push(`Required action: ${snapshot.requiredAction}`, "", "Regards,", "ARS CMS – Automated Escalation System");
  return lines.join("\n");
}
