import { PDFDocument, PDFString, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";
import { printable, wrap } from "@/server/pdf/request-summary";
import { snapshotHash, snapshotKeys, type Cell, type OverdueModule, type OverdueSnapshot, type SnapshotTable } from "@/server/reports/overdue/model";
import { MODULE_COLOUR, TONE } from "@/server/reports/overdue/render-html";

// v1.100.0 (D-524): the PDF of the daily overdue report, with pdf-lib (no
// browser renderer). It mirrors the email section by section from the SAME
// snapshot (D-523): banner, greeting, copy line, count tiles, numbered
// sections, a table per project and per meeting subsection, the required
// action and the sign-off. Landscape A4; a table that runs over a page
// repeats its header row; every row's Open is a link to the record.
// v1.110.0 (D-644): the drawing is a kit (createPdfKit) shared with the team
// PDF (render-team-pdf.ts), so both look the same; the person's PDF is unchanged.

export const hex = (value: string): RGB => rgb(parseInt(value.slice(1, 3), 16) / 255, parseInt(value.slice(3, 5), 16) / 255, parseInt(value.slice(5, 7), 16) / 255);
const PAGE: [number, number] = [841.89, 595.28];
export const MARGIN = 30;
export const NAVY = hex("#0B2A4A");
export const INK = hex("#1F2937");
export const MUTED = hex("#6B7280");
export const LINE = hex("#E3E8EF");
export const HEAD_BG = hex("#EEF3F9");
export const WHITE = rgb(1, 1, 1);
const LINK = hex("#1D4ED8");
const ACTION_W = 46;
const FONT_SIZE = 8;
const LINE_H = 10.5;

// Wide columns get more room.
function weight(column: string): number {
  if (/Subject|Title|Action Item|Follow-up$|^Meeting$|^Employee$/.test(column)) return 2.4;
  if (/Department|Raised By|Approver|Assigned To|Owner|Category|Approval Level|Reports To/.test(column)) return 1.4;
  if (/ID$/.test(column)) return 1.3;
  if (/Status/.test(column)) return 1.1;
  if (/Overdue/.test(column)) return 0.85;
  return 1;
}

type Colour = (typeof MODULE_COLOUR)[OverdueModule];

export interface PdfKit {
  doc: PDFDocument;
  regular: PDFFont;
  bold: PDFFont;
  width: number;
  readonly y: number;
  moveDown: (by: number) => void;
  text: (value: string, x: number, top: number, size: number, font: PDFFont, color?: RGB) => void;
  page: () => PDFPage;
  ensure: (needed: number) => boolean;
  banner: (title: string) => void;
  sectionTitle: (label: string, module: OverdueModule) => void;
  // withAction false: no Open column (a summary table).
  drawTable: (table: SnapshotTable, colour: Colour, options?: { withAction?: boolean; boldLast?: boolean }) => void;
  pageNumbers: (who: string, day: string) => void;
}

export async function createPdfKit(logoPng: Uint8Array | null): Promise<PdfKit> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let logo: PDFImage | null = null;
  if (logoPng) logo = await doc.embedPng(logoPng).catch(() => null);
  const width = PAGE[0] - MARGIN * 2;
  let page: PDFPage = doc.addPage(PAGE);
  let y = PAGE[1] - MARGIN;

  const text = (value: string, x: number, top: number, size: number, font: PDFFont, color: RGB = INK) => {
    page.drawText(printable(value), { x, y: top - size, size, font, color });
  };
  const newPage = () => {
    page = doc.addPage(PAGE);
    y = PAGE[1] - MARGIN;
  };
  const ensure = (needed: number) => {
    if (y - needed < MARGIN + 16) {
      newPage();
      return true;
    }
    return false;
  };
  const link = (url: string, x: number, top: number, w: number, h: number) => {
    const annotation = doc.context.obj({
      Type: "Annot",
      Subtype: "Link",
      Rect: [x, top - h, x + w, top],
      Border: [0, 0, 0],
      A: { Type: "Action", S: "URI", URI: PDFString.of(url) },
    });
    page.node.addAnnot(doc.context.register(annotation));
  };
  const chip = (label: string, x: number, top: number, tone: { bg: string; fg: string }) => {
    const value = printable(label);
    const w = bold.widthOfTextAtSize(value, 7.5) + 10;
    page.drawRectangle({ x, y: top - 10.5, width: w, height: 11, color: hex(tone.bg) });
    page.drawText(value, { x: x + 5, y: top - 8.3, size: 7.5, font: bold, color: hex(tone.fg) });
  };

  const banner = (title: string) => {
    const bannerH = 54;
    page.drawRectangle({ x: MARGIN, y: y - bannerH, width, height: bannerH, color: NAVY });
    let bx = MARGIN + 10;
    if (logo) {
      const h = 44;
      page.drawImage(logo, { x: bx, y: y - bannerH + 5, width: (logo.width / logo.height) * h, height: h });
      bx += (logo.width / logo.height) * h + 12;
    }
    text("ARS CMS", bx, y - 10, 16, bold, WHITE);
    text(title, bx, y - 30, 12, bold, WHITE);
    const pill = "ACTION REQUIRED";
    const pillW = bold.widthOfTextAtSize(pill, 11) + 22;
    page.drawRectangle({ x: MARGIN + width - pillW - 12, y: y - 36, width: pillW, height: 20, color: hex("#DC2626") });
    page.drawText(pill, { x: MARGIN + width - pillW - 1, y: y - 30, size: 11, font: bold, color: WHITE });
    y -= bannerH + 14;
  };

  const sectionTitle = (label: string, module: OverdueModule) => {
    ensure(20 + 15 + 22);
    page.drawRectangle({ x: MARGIN, y: y - 16, width: 4, height: 16, color: hex(MODULE_COLOUR[module].bar) });
    text(label, MARGIN + 10, y - 2, 12, bold, NAVY);
    y -= 22;
  };

  const drawTable = (table: SnapshotTable, colour: Colour, options: { withAction?: boolean; boldLast?: boolean } = {}) => {
    const withAction = options.withAction !== false;
    const actionW = withAction ? ACTION_W : 0;
    const weights = table.columns.map(weight);
    const total = weights.reduce((sum, value) => sum + value, 0);
    const widths = weights.map((value) => ((width - actionW) * value) / total);
    const header = () => {
      page.drawRectangle({ x: MARGIN, y: y - 15, width, height: 15, color: HEAD_BG });
      let x = MARGIN;
      [...table.columns, ...(withAction ? ["Action"] : [])].forEach((name, index) => {
        page.drawText(printable(name), { x: x + 4, y: y - 10.5, size: 7.5, font: bold, color: NAVY });
        x += widths[index] ?? ACTION_W;
      });
      y -= 15;
    };
    if (table.heading) {
      ensure(15 + 15 + 22);
      page.drawRectangle({ x: MARGIN, y: y - 16, width, height: 16, color: hex(colour.bg) });
      page.drawText(printable(`${table.heading} (${table.count})`), { x: MARGIN + 6, y: y - 11.5, size: 9, font: bold, color: hex(colour.fg) });
      y -= 16;
    } else ensure(15 + 22);
    header();
    table.rows.forEach((row, rowIndex) => {
      const strong = (cell: Cell) => cell.kind === "id" || (options.boldLast === true && rowIndex === table.rows.length - 1);
      const lines = row.cells.map((cell, index) => (cell.kind === "overdue" || cell.kind === "priority" ? [printable(cell.text)] : wrap(cell.text, strong(cell) ? bold : regular, FONT_SIZE, (widths[index] ?? 40) - 8)));
      const height = Math.max(1, ...lines.map((cellLines) => cellLines.length)) * LINE_H + 7;
      // D-524: a table that runs over the page repeats its header row.
      if (ensure(height)) header();
      let x = MARGIN;
      row.cells.forEach((cell: Cell, index) => {
        const w = widths[index] ?? 40;
        if (cell.kind === "overdue" || cell.kind === "priority") chip(cell.text, x + 4, y - 3, TONE[cell.tone ?? (cell.kind === "overdue" ? "red" : "grey")]);
        else
          (lines[index] ?? []).forEach((line, lineIndex) =>
            page.drawText(line, { x: x + 4, y: y - 3 - FONT_SIZE - lineIndex * LINE_H, size: FONT_SIZE, font: strong(cell) ? bold : regular, color: INK }),
          );
        x += w;
      });
      if (withAction && row.url) {
        // Open: a link to the record.
        page.drawRectangle({ x: x + 4, y: y - 15, width: ACTION_W - 10, height: 12, borderColor: LINK, borderWidth: 0.8 });
        page.drawText("Open", { x: x + 10, y: y - 12, size: 7.5, font: bold, color: LINK });
        link(row.url, x + 4, y - 3, ACTION_W - 10, 12);
      }
      y -= height;
      page.drawLine({ start: { x: MARGIN, y }, end: { x: MARGIN + width, y }, thickness: 0.5, color: LINE });
    });
    if (table.more > 0) {
      ensure(14);
      text(`+${table.more} more, open ARS CMS to see them all.`, MARGIN + 4, y - 3, 8.5, regular, MUTED);
      y -= 14;
    }
    y -= 8;
  };

  const pageNumbers = (who: string, day: string) => {
    const pages = doc.getPages();
    pages.forEach((each, index) => {
      const label = `Page ${index + 1} of ${pages.length}  ·  ${printable(who)}  ·  ${day}`;
      each.drawText(printable(label), { x: MARGIN, y: 14, size: 7, font: regular, color: MUTED });
    });
  };

  return {
    doc,
    regular,
    bold,
    width,
    get y() {
      return y;
    },
    moveDown: (by: number) => {
      y -= by;
    },
    text,
    page: () => page,
    ensure,
    banner,
    sectionTitle,
    drawTable,
    pageNumbers,
  };
}

// The red "Required action" box and the sign-off.
export function requiredActionBox(kit: PdfKit, message: string): void {
  const { regular, bold, width, text } = kit;
  const action = wrap(`Required action: ${message}`, regular, 9.5, width - 20);
  kit.ensure(action.length * 12 + 12 + 40);
  const page = kit.page();
  const y = kit.y;
  page.drawRectangle({ x: MARGIN, y: y - (action.length * 12 + 10), width, height: action.length * 12 + 10, color: hex("#FDECEC"), borderColor: hex("#F6C9C9"), borderWidth: 0.8 });
  action.forEach((line, index) => page.drawText(line, { x: MARGIN + 10, y: y - 14 - index * 12, size: 9.5, font: index === 0 ? bold : regular, color: hex("#7F1D1D") }));
  kit.moveDown(action.length * 12 + 22);
  text("Regards,", MARGIN, kit.y, 9.5, regular);
  text("ARS CMS - Automated Escalation System", MARGIN, kit.y - 13, 9.5, bold, NAVY);
}

export async function renderReportPdf(snapshot: OverdueSnapshot, logoPng: Uint8Array | null): Promise<Uint8Array> {
  const kit = await createPdfKit(logoPng);
  const { doc, regular, bold, width, text } = kit;
  doc.setTitle(`ARS CMS - Overdue Escalation Report - ${printable(snapshot.recipient.name)} - ${snapshot.day}`);
  doc.setAuthor("ARS CMS");
  doc.setCreator("ARS CMS - Automated Escalation System");
  // D-523: the snapshot's hash and record keys travel with the PDF, so it can be matched to its email.
  doc.setSubject(`snapshot ${snapshotHash(snapshot)}`);
  doc.setKeywords(snapshotKeys(snapshot));
  doc.setCreationDate(new Date(snapshot.generatedAt));
  doc.setModificationDate(new Date(snapshot.generatedAt));

  // ---- banner and greeting ---------------------------------------------------
  kit.banner("Overdue Escalation Report");
  text(`Dear ${snapshot.recipient.name.split(" ")[0] ?? snapshot.recipient.name},`, MARGIN, kit.y, 13, bold, NAVY);
  const when = printable(snapshot.generatedLabel);
  kit.page().drawText(when, { x: MARGIN + width - regular.widthOfTextAtSize(when, 9), y: kit.y - 10, size: 9, font: regular, color: INK });
  kit.moveDown(18);
  text(snapshot.intro, MARGIN, kit.y, 9.5, regular);
  kit.moveDown(13);
  if (snapshot.ccLine) {
    text(snapshot.ccLine, MARGIN, kit.y, 9, regular, MUTED);
    kit.moveDown(13);
  }
  kit.moveDown(4);

  // ---- tiles ----------------------------------------------------------------
  const gap = 8;
  const tileW = (width - gap * (snapshot.tiles.length - 1)) / Math.max(1, snapshot.tiles.length);
  const tileH = 50;
  const page = kit.page();
  const y = kit.y;
  snapshot.tiles.forEach((tile, index) => {
    const colour = MODULE_COLOUR[tile.module];
    const x = MARGIN + index * (tileW + gap);
    page.drawRectangle({ x, y: y - tileH, width: tileW, height: tileH, color: hex(colour.bg), borderColor: hex(colour.border), borderWidth: 0.8 });
    const count = String(tile.count).padStart(2, "0");
    page.drawText(count, { x: x + tileW / 2 - bold.widthOfTextAtSize(count, 18) / 2, y: y - 22, size: 18, font: bold, color: hex(colour.fg) });
    const label = printable(tile.label);
    page.drawText(label, { x: x + tileW / 2 - regular.widthOfTextAtSize(label, 9) / 2, y: y - 34, size: 9, font: regular, color: INK });
    if (tile.sub) {
      const sub = printable(tile.sub);
      const size = Math.min(7.5, (7.5 * (tileW - 6)) / Math.max(1, regular.widthOfTextAtSize(sub, 7.5)));
      page.drawText(sub, { x: x + tileW / 2 - regular.widthOfTextAtSize(sub, size) / 2, y: y - 45, size, font: regular, color: hex(colour.fg) });
    }
  });
  kit.moveDown(tileH + 14);

  // ---- sections -------------------------------------------------------------
  for (const section of snapshot.sections) {
    kit.sectionTitle(`${String(section.number).padStart(2, "0")}. ${section.title} (${section.count})`, section.module);
    for (const table of section.tables) kit.drawTable(table, MODULE_COLOUR[section.module]);
  }

  // ---- required action, sign-off and page numbers ------------------------------
  requiredActionBox(kit, snapshot.requiredAction);
  kit.pageNumbers(snapshot.recipient.name, snapshot.day);
  return doc.save();
}
