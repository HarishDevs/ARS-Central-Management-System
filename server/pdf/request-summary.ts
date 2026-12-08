import { APP_BRANDING } from "@/lib/branding";
import { PDFDocument, PDFString, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";
import { isLongValue, pdfText } from "@/server/pdf/text";
import { flatSteps, type MapPerson, type MapStage, type MapStep } from "@/server/approvals/step-map";
import { isOptionColor, OPTION_COLOR_SWATCH } from "@/server/forms/option-colors";

// #10 PDF summary of a request. v1.50.0 (owner: "for PDF download I want the
// exact format as the approval screen"): laid out like the request page: the
// ARS header, the title with its status and priority pills, then the same
// cards in the same order (Request details as label/value pairs, Approval
// levels, Work tasks, Linked requests, Attachments, History). Built from the
// same view the request page shows (so the same access check applies).
// pdf-lib's built-in Helvetica covers English; anything it can't draw (₹,
// Hindi) is written as a plain stand-in rather than failing.
export interface SummaryInput {
  requestNo: string;
  title: string;
  workflowName: string;
  statusLabel: string;
  statusKey?: string; // IN_PROGRESS, APPROVED… (the pill's colour)
  requesterName: string;
  progress: string;
  priority?: { label: string; color: string | null } | null; // v1.47.0: the Priority field (pill in the option's colour)
  requester?: { loginId?: string | null; department?: string | null; designation?: string | null; email?: string | null; manager?: string | null } | null;
  raisedOn?: string | null;
  raisedDay?: string | null; // v1.118.0: the day only ("3 Dec 2026"), for the line under the title
  // href: a Link field's safe address (v1.113.0, D-659). wide (v1.118.0): a long-text
  // field takes a full-width row (also any value over ~60 characters or several lines).
  fields: { label: string; value: string; href?: string; wide?: boolean }[];
  stages: MapStage[];
  tasks?: { taskNo: string; title: string; assignee: string; due: string | null; status: string }[];
  links?: { requestNo: string; title: string; status: string; relation: string }[];
  timeline: { at: string; text: string }[];
  attachments: { name: string; size: string }[];
  logo?: Uint8Array | null; // PNG
  generatedAt: string;
  generatedBy: string;
}

const STEP_LABEL: Record<string, string> = {
  WAITING: "Not started",
  ACTIVE: "Waiting",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  SKIPPED: "Skipped",
  BLOCKED: "Blocked",
  CANCELLED: "Not needed",
};
const PERSON_LABEL: Record<string, string> = {
  PENDING: "Pending",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  CHANGES_REQUESTED: "Asked for changes",
  NOT_REQUIRED: "Not needed",
  CANCELLED: "Closed",
  TOLD: "Informed",
};

// Characters Helvetica (WinAnsi) can draw; the rest become a close stand-in
// or are dropped (v1.118.0, D-689: never "?"). One sanitiser for every PDF.
export function printable(text: string): string {
  return pdfText(text);
}

// ---- the summary's text model (v1.118.0, D-690; owner, 8 Dec 2026) ------------
// Pure, so the PDF's words are unit-tested without reading the PDF back.
export interface DetailRow {
  label: string;
  value: string;
  href?: string;
  wide: boolean;
}

const same = (a: string | null | undefined, b: string | null | undefined) => pdfText(a ?? "").trim().toLowerCase() === pdfText(b ?? "").trim().toLowerCase();
// "—", "-" or nothing: a field nobody filled.
export const isEmptyValue = (value: string | null | undefined) => /^[\s—–-]*$/.test(pdfText(value ?? ""));

// Under the title: number, who, the day (the title is not repeated).
export function metaLine(input: Pick<SummaryInput, "requestNo" | "requesterName" | "raisedDay">): string {
  return [input.requestNo, `raised by ${input.requesterName}`, input.raisedDay].filter(Boolean).join(" · ");
}

// Request details: the requester's profile, then the form's filled fields.
// Empty form fields are left out; a form "Department" equal to the profile's
// department is shown once; "Subject" is left out when it equals the approval type.
export function detailRows(input: Pick<SummaryInput, "requesterName" | "requester" | "requestNo" | "raisedOn" | "workflowName" | "title" | "fields">): DetailRow[] {
  const who = input.requester;
  const profile: { label: string; value: string }[] = [
    { label: "Requested by", value: `${input.requesterName}${who?.loginId ? ` (${who.loginId})` : ""}` },
    { label: "Department", value: who?.department ?? "-" },
    ...(who ? [
      { label: "Designation", value: who.designation ?? "-" },
      { label: "Email", value: who.email ?? "-" },
      { label: "Reporting manager", value: who.manager ?? "-" },
    ] : []),
    { label: "Request no.", value: input.requestNo },
    ...(input.raisedOn ? [{ label: "Raised on", value: input.raisedOn }] : []),
    { label: "Approval type", value: input.workflowName },
    ...(same(input.title, input.workflowName) ? [] : [{ label: "Subject", value: input.title }]),
  ];
  const form = input.fields
    .filter((field) => !isEmptyValue(field.value))
    .filter((field) => !(/department/i.test(field.label) && who?.department && same(field.value, who.department)));
  return [
    ...profile.map((row) => ({ ...row, wide: isLongValue(row.value) })),
    ...form.map((field) => ({ label: field.label, value: field.value, ...(field.href ? { href: field.href } : {}), wide: Boolean(field.wide) || isLongValue(field.value) })),
  ];
}

// A work-task level reads "Marked done", as in History (not "Approved").
export function stepStatusText(step: Pick<MapStep, "status" | "type">): string {
  if (step.type === "WORK" && step.status === "APPROVED") return "Done";
  return STEP_LABEL[step.status] ?? step.status;
}
export function personLine(step: Pick<MapStep, "type">, person: MapPerson): string {
  const word = step.type === "WORK" && person.status === "APPROVED" ? "Marked done" : (PERSON_LABEL[person.status] ?? person.status);
  const by = person.decidedByName ? ` (by ${person.decidedByName} on their behalf)` : "";
  const at = person.decidedAt ? ` · ${person.decidedAt}` : "";
  return `${person.name}: ${word}${by}${at}${person.comment ? `\n"${pdfText(person.comment).trim()}"` : ""}`;
}

export function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of printable(text).split("\n")) {
    let line = "";
    for (const word of paragraph.split(/ +/)) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= width) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      // A single very long word is cut to fit.
      let rest = word;
      while (font.widthOfTextAtSize(rest, size) > width && rest.length > 1) {
        let cut = rest.length - 1;
        while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > width) cut -= 1;
        lines.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      line = rest;
    }
    lines.push(line);
  }
  return lines;
}

const hex = (value: string): RGB => rgb(parseInt(value.slice(1, 3), 16) / 255, parseInt(value.slice(3, 5), 16) / 255, parseInt(value.slice(5, 7), 16) / 255);
const A4: [number, number] = [595.28, 841.89];
const MARGIN = 36;
const INK = hex("#1F2937");
const MUTED = hex("#6B7280");
const LINK = hex("#1D4ED8"); // v1.113.0: a Link field's value
const LINE = hex("#E3E8EF");
const BRAND = hex("#0A72D9");
const NAVY = hex("#004B8D");
const SECTION_BG = hex("#EAF3FF");
const WHITE = rgb(1, 1, 1);
// The status pills, as on the screen.
const PILL: Record<string, { bg: string; fg: string }> = {
  IN_PROGRESS: { bg: "#DBEAFE", fg: "#1D4ED8" },
  ON_HOLD: { bg: "#FEF3C7", fg: "#B45309" },
  CHANGES_REQUIRED: { bg: "#FEF3C7", fg: "#B45309" },
  APPROVED: { bg: "#DCFCE7", fg: "#15803D" },
  REJECTED: { bg: "#FEE2E2", fg: "#B91C1C" },
  CANCELLED: { bg: "#EDE9FE", fg: "#6D28D9" },
  EXPIRED: { bg: "#FEE2E2", fg: "#B91C1C" },
};
const STEP_TONE: Record<string, string> = { APPROVED: "#15803D", REJECTED: "#B91C1C", ACTIVE: "#1D4ED8", BLOCKED: "#B45309" };

export async function buildRequestSummaryPdf(input: SummaryInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(printable(`${input.requestNo} - ${input.title}`));
  doc.setAuthor(APP_BRANDING.appName);
  doc.setCreator(APP_BRANDING.appName);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let logo: PDFImage | null = null;
  if (input.logo) logo = await doc.embedPng(input.logo).catch(() => null);
  const width = A4[0] - MARGIN * 2;
  let page: PDFPage = doc.addPage(A4);
  let y = A4[1] - MARGIN;

  const newPage = () => {
    page = doc.addPage(A4);
    y = A4[1] - MARGIN;
  };
  const ensure = (needed: number) => {
    if (y - needed < MARGIN + 18) newPage();
  };
  const draw = (value: string, x: number, size: number, font: PDFFont, color: RGB = INK) => page.drawText(printable(value), { x, y: y - size, size, font, color });
  const pill = (label: string, x: number, colors: { bg: string; fg: string }, size = 8.5) => {
    const textWidth = bold.widthOfTextAtSize(printable(label), size);
    page.drawRectangle({ x, y: y - size - 4, width: textWidth + 14, height: size + 7, color: hex(colors.bg), borderColor: hex(colors.bg), borderWidth: 0.5 });
    page.drawText(printable(label), { x: x + 7, y: y - size - 1, size, font: bold, color: hex(colors.fg) });
    return textWidth + 14;
  };

  // ---- the header bar, like the app's top bar --------------------------------
  if (logo) {
    const height = 38;
    page.drawImage(logo, { x: MARGIN, y: y - height, width: (logo.width / logo.height) * height, height });
  } else draw(APP_BRANDING.appName, MARGIN, 14, bold, NAVY);
  const label = "Request summary";
  page.drawText(label, { x: A4[0] - MARGIN - bold.widthOfTextAtSize(label, 10), y: y - 11, size: 10, font: bold, color: NAVY });
  const when = printable(`${input.generatedAt} (India time)`);
  page.drawText(when, { x: A4[0] - MARGIN - regular.widthOfTextAtSize(when, 7.5), y: y - 23, size: 7.5, font: regular, color: MUTED });
  y -= logo ? 44 : 34;
  page.drawLine({ start: { x: MARGIN, y }, end: { x: A4[0] - MARGIN, y }, thickness: 1.5, color: BRAND });
  y -= 16;

  // ---- title, pills and the meta line ----------------------------------------
  for (const line of wrap(input.title, bold, 17, width)) {
    ensure(22);
    draw(line, MARGIN, 17, bold, NAVY);
    y -= 22;
  }
  y -= 4;
  ensure(18);
  let x = MARGIN;
  x += pill(input.statusLabel, x, PILL[input.statusKey ?? ""] ?? { bg: "#EEF2F6", fg: "#374151" }) + 6;
  if (input.priority) {
    const swatch = isOptionColor(input.priority.color) ? OPTION_COLOR_SWATCH[input.priority.color].light : null;
    pill(input.priority.label, x, swatch ? { bg: swatch.bg, fg: swatch.fg } : { bg: "#EEF2F6", fg: "#374151" });
  }
  y -= 20;
  for (const line of wrap(metaLine(input), regular, 9.5, width)) {
    ensure(13);
    draw(line, MARGIN, 9.5, regular, MUTED);
    y -= 13;
  }
  y -= 4;
  // The journey line: where it is now.
  ensure(26);
  page.drawRectangle({ x: MARGIN, y: y - 22, width, height: 22, color: hex("#0F1B2D") });
  page.drawText(printable(`Approval journey · ${input.progress}`), { x: MARGIN + 10, y: y - 15, size: 9, font: bold, color: WHITE });
  y -= 34;

  // ---- cards -----------------------------------------------------------------
  const section = (title: string) => {
    y -= 6;
    ensure(48);
    page.drawRectangle({ x: MARGIN, y: y - 20, width, height: 20, color: SECTION_BG });
    page.drawText(title.toUpperCase(), { x: MARGIN + 10, y: y - 14, size: 9, font: bold, color: NAVY });
    y -= 26;
  };
  const rule = () => page.drawLine({ start: { x: MARGIN, y: y + 3 }, end: { x: A4[0] - MARGIN, y: y + 3 }, thickness: 0.5, color: LINE });

  // Two label/value pairs per row, like the screen's grid.
  // v1.113.0 (D-659): a clickable area over a Link field's value (only safe http / https addresses reach here).
  const linkArea = (url: string, x: number, top: number, w: number, h: number) => {
    const annotation = doc.context.obj({ Type: "Annot", Subtype: "Link", Rect: [x, top - h, x + w, top], Border: [0, 0, 0], A: { Type: "Action", S: "URI", URI: PDFString.of(url) } });
    page.node.addAnnot(doc.context.register(annotation));
  };
  // v1.118.0 (D-690): short values two to a row; a long value (long text,
  // several lines, over ~60 characters) takes the whole width, label above.
  const pairRow = (rows: DetailRow[]) => {
    const column = (width - 12) / 2;
    const labelWidth = 92;
    const valueWidth = (rows.length === 1 ? width - 12 : column) - labelWidth - 6;
    const cells = rows.map((row) => ({ label: wrap(row.label, regular, 8.5, labelWidth), value: wrap(row.value || "-", regular, 9.5, valueWidth) }));
    const lines = Math.max(...cells.map((cell) => Math.max(cell.label.length, cell.value.length)));
    const height = lines * 12.5 + 6;
    ensure(height);
    cells.forEach((cell, at) => {
      const left = MARGIN + 6 + at * (column + 12);
      cell.label.forEach((line, n) => page.drawText(line, { x: left, y: y - 9 - n * 12.5, size: 8.5, font: regular, color: MUTED }));
      const href = rows[at]?.href;
      cell.value.forEach((line, n) => page.drawText(line, { x: left + labelWidth + 6, y: y - 9.5 - n * 12.5, size: 9.5, font: regular, color: href ? LINK : INK }));
      if (href) linkArea(href, left + labelWidth + 6, y, valueWidth, cell.value.length * 12.5 + 2);
    });
    y -= height;
    rule();
  };
  const wideRow = (row: DetailRow) => {
    ensure(30);
    draw(row.label, MARGIN + 6, 8.5, regular, MUTED);
    y -= 13;
    wrap(row.value, regular, 9.5, width - 12).forEach((line, n) => {
      ensure(12.5);
      page.drawText(line, { x: MARGIN + 6, y: y - 9.5, size: 9.5, font: regular, color: row.href ? LINK : INK });
      if (row.href && n === 0) linkArea(row.href, MARGIN + 6, y, width - 12, 12.5);
      y -= 12.5;
    });
    y -= 6;
    rule();
  };
  const details = (rows: DetailRow[]) => {
    let pending: DetailRow[] = [];
    const flush = () => {
      for (let index = 0; index < pending.length; index += 2) pairRow(pending.slice(index, index + 2));
      pending = [];
    };
    for (const row of rows) {
      if (row.wide) {
        flush();
        wideRow(row);
      } else pending.push(row);
    }
    flush();
  };

  // A simple table: header row, then wrapped cells; repeats the header on a new page.
  const table = (columns: { header: string; share: number }[], rows: { cells: string[]; tones?: (RGB | null)[]; bold?: boolean[] }[]) => {
    const widths = columns.map((column) => (width - 12) * column.share);
    const header = () => {
      ensure(18);
      let left = MARGIN + 6;
      columns.forEach((column, index) => {
        page.drawText(column.header.toUpperCase(), { x: left, y: y - 8, size: 7.5, font: bold, color: MUTED });
        left += widths[index]!;
      });
      y -= 14;
      rule();
    };
    header();
    for (const row of rows) {
      const cells = row.cells.map((cell, index) => wrap(cell || "-", row.bold?.[index] ? bold : regular, 9, widths[index]! - 6));
      const height = Math.max(...cells.map((lines) => lines.length)) * 12 + 6;
      if (y - height < MARGIN + 18) {
        newPage();
        header();
      }
      let left = MARGIN + 6;
      cells.forEach((lines, index) => {
        lines.forEach((line, n) => page.drawText(line, { x: left, y: y - 9 - n * 12, size: 9, font: row.bold?.[index] ? bold : regular, color: row.tones?.[index] ?? INK }));
        left += widths[index]!;
      });
      y -= height;
      rule();
    }
  };

  section("Request details");
  details(detailRows(input));

  section("Approval levels");
  const steps = flatSteps(input.stages).filter((step) => !step.notTaken && step.type !== "NOTIFY");
  if (steps.length === 0) {
    ensure(16);
    draw("No approval levels.", MARGIN + 6, 9, regular, MUTED);
    y -= 16;
  } else {
    table(
      [
        { header: "Level", share: 0.24 },
        { header: "People and decisions", share: 0.5 },
        { header: "Status", share: 0.26 },
      ],
      steps.map((step, index) => ({
        cells: [
          `${index + 1}. ${step.label}${step.type === "WORK" ? " (work task)" : ""}${step.rule ? `\n${step.rule}` : ""}`,
          [
            ...step.people.map((person) => personLine(step, person)),
            ...(step.reason ? [step.reason] : []),
          ].join("\n") || "-",
          stepStatusText(step),
        ],
        tones: [null, null, STEP_TONE[step.status] ? hex(STEP_TONE[step.status]!) : MUTED],
        bold: [true, false, true],
      })),
    );
  }

  if (input.tasks?.length) {
    section("Work tasks");
    table(
      [
        { header: "Task", share: 0.42 },
        { header: "Assigned to", share: 0.22 },
        { header: "Due date", share: 0.2 },
        { header: "Status", share: 0.16 },
      ],
      input.tasks.map((task) => ({ cells: [`${task.taskNo} · ${task.title}`, task.assignee, task.due ?? "No due date", task.status] })),
    );
  }

  if (input.links?.length) {
    section("Linked requests");
    table(
      [
        { header: "Request", share: 0.6 },
        { header: "Link", share: 0.2 },
        { header: "Status", share: 0.2 },
      ],
      input.links.map((link) => ({ cells: [`${link.requestNo} · ${link.title}`, link.relation, link.status] })),
    );
  }

  if (input.attachments.length > 0) {
    section("Attachments");
    table(
      [
        { header: "File", share: 0.8 },
        { header: "Size", share: 0.2 },
      ],
      input.attachments.map((file) => ({ cells: [file.name, file.size] })),
    );
  }

  section("History");
  table(
    [
      { header: "When", share: 0.24 },
      { header: "What happened", share: 0.76 },
    ],
    input.timeline.map((entry) => ({ cells: [entry.at, entry.text], tones: [MUTED, null] })),
  );

  // Footer on every page: who made it and when, and page numbers.
  const pages = doc.getPages();
  pages.forEach((each, index) => {
    each.drawLine({ start: { x: MARGIN, y: MARGIN - 6 }, end: { x: A4[0] - MARGIN, y: MARGIN - 6 }, thickness: 0.5, color: LINE });
    const footer = printable(`${APP_BRANDING.appName} · ${input.requestNo} · generated ${input.generatedAt} (India time) by ${input.generatedBy} · for internal use`);
    each.drawText(footer, { x: MARGIN, y: MARGIN - 18, size: 7, font: regular, color: MUTED });
    const number = `Page ${index + 1} of ${pages.length}`;
    each.drawText(number, { x: A4[0] - MARGIN - regular.widthOfTextAtSize(number, 7), y: MARGIN - 18, size: 7, font: regular, color: MUTED });
  });
  return doc.save();
}
