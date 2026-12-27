import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { RowDataPacket } from "mysql2/promise";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { formatDate } from "@/lib/format/date";
import { formatIndiaTime } from "@/server/notifications/security-messages";
import { wrap } from "@/server/pdf/request-summary";
import { pdfText } from "@/server/pdf/text";
import { getAssetSettings } from "@/server/assets/core";
import { can } from "@/server/assets/permissions";
import type { AssetActor } from "@/server/assets/context";

// v1.128.0 (spec §8 "handover document generation"): the handover PDF of
// one issue handover (one or more assets given to one person): number,
// person, department, issued by, date, the assets (Asset ID, name, serial,
// condition, accessories fitted to each), the handover terms from IT Assets
// settings and the acknowledgement (when and from which IP, or "not yet"),
// with signature boxes. Same look as the request summary PDF (pdf-lib,
// built-in Helvetica through pdfText(), A4, the ARS logo).
// Who may open it: the person it was issued to, IT Assets staff (view_all),
// and the person's managers anywhere above them in the reporting tree.

export interface HandoverDoc {
  id: number;
  handoverNo: string;
  kind: "ISSUE" | "RETURN";
  userId: number;
  personName: string;
  loginId: string;
  departmentName: string | null;
  issuedBy: string;
  createdAt: Date;
  acknowledgedAt: Date | null;
  ackIp: string | null;
  ackNote: string | null;
  note: string | null;
  assets: { assetTag: string | null; name: string; serialNo: string | null; condition: string; categoryName: string; accessories: string[] }[];
}

// Pure: may this viewer open a handover issued to `handoverUserId`?
export function mayViewHandover(viewer: Pick<AssetActor, "id" | "roles" | "teamIds">, handoverUserId: number): boolean {
  if (viewer.id === handoverUserId) return true;
  if (can(viewer, "view_all")) return true;
  return viewer.teamIds.includes(handoverUserId); // a manager at any level above the person
}

type Row = RowDataPacket & Record<string, unknown>;

export async function loadHandover(id: number, viewer: AssetActor, db: Queryable = getDbPool()): Promise<HandoverDoc | null> {
  const [rows] = await db.query<Row[]>(
    `SELECT h.id, h.handover_no, h.kind, h.user_id, u.name AS person_name, u.login_id, d.name AS department_name, ib.name AS issued_by, h.created_at, h.acknowledged_at, h.ack_ip, h.ack_note, h.note
       FROM asset_handovers h JOIN users u ON u.id = h.user_id LEFT JOIN departments d ON d.id = u.department_id JOIN users ib ON ib.id = h.issued_by
      WHERE h.id = ?`,
    [id],
  );
  const row = rows[0];
  if (!row || !mayViewHandover(viewer, Number(row.user_id))) return null;
  // The department recorded on the allocation (the one chosen at issue) wins over the person's current one.
  const [assets] = await db.query<Row[]>(
    `SELECT a.id, a.asset_tag, a.name, a.serial_no, a.asset_condition, c.name AS category_name, ad.name AS alloc_department,
            (SELECT GROUP_CONCAT(CONCAT(COALESCE(x.asset_tag, ''), ' ', x.name) ORDER BY x.asset_tag SEPARATOR '\n') FROM assets x WHERE x.parent_asset_id = a.id AND x.deleted_at IS NULL) AS accessories
       FROM asset_allocations al JOIN assets a ON a.id = al.asset_id JOIN asset_categories c ON c.id = a.category_id LEFT JOIN departments ad ON ad.id = al.department_id
      WHERE al.handover_id = ? ORDER BY a.asset_tag, a.id`,
    [id],
  );
  const allocDepartment = assets.map((asset) => asset.alloc_department).find((name) => typeof name === "string") as string | undefined;
  return {
    id: Number(row.id),
    handoverNo: String(row.handover_no),
    kind: row.kind === "RETURN" ? "RETURN" : "ISSUE",
    userId: Number(row.user_id),
    personName: String(row.person_name),
    loginId: String(row.login_id),
    departmentName: allocDepartment ?? ((row.department_name as string | null) ?? null),
    issuedBy: String(row.issued_by),
    createdAt: row.created_at as Date,
    acknowledgedAt: (row.acknowledged_at as Date | null) ?? null,
    ackIp: (row.ack_ip as string | null) ?? null,
    ackNote: (row.ack_note as string | null) ?? null,
    note: (row.note as string | null) ?? null,
    assets: assets.map((asset) => ({
      assetTag: (asset.asset_tag as string | null) ?? null,
      name: String(asset.name),
      serialNo: (asset.serial_no as string | null) ?? null,
      condition: String(asset.asset_condition),
      categoryName: String(asset.category_name),
      accessories: typeof asset.accessories === "string" && asset.accessories ? asset.accessories.split("\n").map((line) => line.trim()) : [],
    })),
  };
}

// The acknowledgement line (pure; unit-tested).
export function acknowledgementLine(doc: Pick<HandoverDoc, "kind" | "acknowledgedAt" | "ackIp" | "personName">): string {
  if (doc.kind === "RETURN") return "Return receipt: received by IT.";
  if (!doc.acknowledgedAt) return `Not yet acknowledged by ${doc.personName}.`;
  return `Acknowledged by ${doc.personName} on ${formatIndiaTime(doc.acknowledgedAt)}${doc.ackIp ? ` from IP ${doc.ackIp}` : ""} (digital acknowledgement in ARS-CMS).`;
}

let logoBytes: Promise<Uint8Array | null> | null = null;
const logo = () => (logoBytes ??= readFile(path.join(process.cwd(), "public", "branding", "ars-cms-logo-light-clear.png")).then((bytes) => new Uint8Array(bytes)).catch(() => null));

const hex = (value: string): RGB => rgb(parseInt(value.slice(1, 3), 16) / 255, parseInt(value.slice(3, 5), 16) / 255, parseInt(value.slice(5, 7), 16) / 255);
const A4: [number, number] = [595.28, 841.89];
const MARGIN = 36;
const INK = hex("#1F2937");
const MUTED = hex("#6B7280");
const LINE = hex("#E3E8EF");
const BRAND = hex("#0A72D9");
const NAVY = hex("#004B8D");
const SECTION_BG = hex("#EAF3FF");
const CONDITION: Record<string, string> = { NEW: "New", GOOD: "Good", FAIR: "Fair", POOR: "Poor", DAMAGED: "Damaged" };

export async function buildHandoverPdf(doc: HandoverDoc, options: { generatedBy: string; terms?: string; logo?: Uint8Array | null } = { generatedBy: "" }): Promise<Uint8Array> {
  const terms = options.terms ?? (await getAssetSettings()).handoverTerms;
  const pdf = await PDFDocument.create();
  pdf.setTitle(pdfText(`Handover ${doc.handoverNo}`));
  pdf.setAuthor("ARS-CMS");
  pdf.setSubject("IT asset handover");
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const logoPng = options.logo === undefined ? await logo() : options.logo;
  let image: PDFImage | null = null;
  if (logoPng) image = await pdf.embedPng(logoPng).catch(() => null);
  const width = A4[0] - MARGIN * 2;
  let page: PDFPage = pdf.addPage(A4);
  let y = A4[1] - MARGIN;
  const newPage = () => {
    page = pdf.addPage(A4);
    y = A4[1] - MARGIN;
  };
  const room = (needed: number) => {
    if (y - needed < MARGIN + 20) newPage();
  };
  const text = (value: string, x: number, size: number, font: PDFFont = regular, color: RGB = INK) => page.drawText(pdfText(value), { x, y, size, font, color });

  // Header: logo, document name and number.
  const head = 30;
  if (image) page.drawImage(image, { x: MARGIN, y: y - head, width: (image.width / image.height) * head, height: head });
  const title = doc.kind === "RETURN" ? "IT asset return receipt" : "IT asset handover";
  page.drawText(title, { x: A4[0] - MARGIN - bold.widthOfTextAtSize(title, 12), y: y - 12, size: 12, font: bold, color: NAVY });
  const number = pdfText(doc.handoverNo);
  page.drawText(number, { x: A4[0] - MARGIN - regular.widthOfTextAtSize(number, 9), y: y - 25, size: 9, font: regular, color: MUTED });
  y -= head + 8;
  page.drawLine({ start: { x: MARGIN, y }, end: { x: A4[0] - MARGIN, y }, thickness: 1.5, color: BRAND });
  y -= 22;

  // Details (label / value pairs, two columns).
  const details: [string, string][] = [
    ["Handover number", doc.handoverNo],
    ["Date", formatDate(doc.createdAt)],
    ["Issued to", `${doc.personName} - ${doc.loginId}`],
    ["Department", doc.departmentName ?? "-"],
    ["Issued by", doc.issuedBy],
    ["Assets", String(doc.assets.length)],
  ];
  const col = width / 2;
  for (let i = 0; i < details.length; i += 2) {
    room(30);
    for (const [index, pair] of [details[i], details[i + 1]].entries()) {
      if (!pair) continue;
      const x = MARGIN + index * col;
      page.drawText(pdfText(pair[0]), { x, y, size: 8, font: regular, color: MUTED });
      const lines = wrap(pair[1], bold, 10, col - 12).slice(0, 2);
      lines.forEach((line, n) => page.drawText(line, { x, y: y - 12 - n * 12, size: 10, font: bold, color: INK }));
    }
    y -= 34;
  }
  if (doc.note) {
    for (const line of wrap(`Note: ${doc.note}`, regular, 9, width)) {
      room(14);
      text(line, MARGIN, 9, regular, MUTED);
      y -= 12;
    }
    y -= 6;
  }

  // Section heading.
  const section = (label: string) => {
    room(40);
    page.drawRectangle({ x: MARGIN, y: y - 6, width, height: 20, color: SECTION_BG });
    page.drawText(pdfText(label), { x: MARGIN + 8, y: y, size: 10, font: bold, color: NAVY });
    y -= 24;
  };

  // The assets table.
  section("Assets");
  const widths = [95, 150, 95, 55, width - 395];
  const headers = ["Asset ID", "Name", "Serial number", "Condition", "Accessories"];
  const drawHeader = () => {
    let x = MARGIN;
    headers.forEach((label, index) => {
      page.drawText(label, { x: x + 3, y, size: 8, font: bold, color: MUTED });
      x += widths[index]!;
    });
    y -= 6;
    page.drawLine({ start: { x: MARGIN, y }, end: { x: A4[0] - MARGIN, y }, thickness: 0.5, color: LINE });
    y -= 11;
  };
  drawHeader();
  if (!doc.assets.length) {
    text("No assets are linked to this document.", MARGIN + 3, 9, regular, MUTED);
    y -= 16;
  }
  for (const asset of doc.assets) {
    const cells = [asset.assetTag ?? "-", `${asset.name} (${asset.categoryName})`, asset.serialNo ?? "-", CONDITION[asset.condition] ?? asset.condition, asset.accessories.length ? asset.accessories.join("\n") : "-"].map((cell, index) => wrap(cell, regular, 9, widths[index]! - 6));
    const height = Math.max(...cells.map((lines) => lines.length)) * 11 + 6;
    if (y - height < MARGIN + 20) {
      newPage();
      drawHeader();
    }
    let x = MARGIN;
    cells.forEach((lines, index) => {
      lines.forEach((line, n) => page.drawText(line, { x: x + 3, y: y - n * 11, size: 9, font: index === 0 ? bold : regular, color: INK }));
      x += widths[index]!;
    });
    y -= height;
    page.drawLine({ start: { x: MARGIN, y: y + 8 }, end: { x: A4[0] - MARGIN, y: y + 8 }, thickness: 0.5, color: LINE });
  }
  y -= 8;

  // Terms and the acknowledgement.
  if (doc.kind === "ISSUE") {
    section("Handover terms");
    for (const line of wrap(terms, regular, 9.5, width - 8)) {
      room(14);
      text(line, MARGIN + 4, 9.5);
      y -= 13;
    }
    y -= 6;
  }
  section("Acknowledgement");
  for (const line of wrap(acknowledgementLine(doc), bold, 9.5, width - 8)) {
    room(14);
    text(line, MARGIN + 4, 9.5, bold, doc.acknowledgedAt || doc.kind === "RETURN" ? INK : hex("#B45309"));
    y -= 13;
  }
  if (doc.ackNote) {
    for (const line of wrap(`Their note: ${doc.ackNote}`, regular, 9, width - 8)) {
      room(14);
      text(line, MARGIN + 4, 9, regular, MUTED);
      y -= 12;
    }
  }
  y -= 14;

  // Signature boxes.
  room(90);
  const boxW = (width - 20) / 2;
  const boxH = 64;
  for (const [index, label] of [`Received by: ${doc.personName}`, `Issued by: ${doc.issuedBy} (IT)`].entries()) {
    const x = MARGIN + index * (boxW + 20);
    page.drawRectangle({ x, y: y - boxH, width: boxW, height: boxH, borderColor: LINE, borderWidth: 1 });
    page.drawText(pdfText(label).slice(0, 60), { x: x + 8, y: y - 14, size: 8.5, font: bold, color: INK });
    page.drawText("Signature and date", { x: x + 8, y: y - boxH + 8, size: 7.5, font: regular, color: MUTED });
  }
  y -= boxH + 10;

  // Footer on every page.
  const pages = pdf.getPages();
  const stamp = pdfText(`Generated by ARS-CMS IT Assets on ${formatIndiaTime(new Date())}${options.generatedBy ? ` for ${options.generatedBy}` : ""}`);
  pages.forEach((one, index) => {
    one.drawText(stamp, { x: MARGIN, y: MARGIN - 14, size: 7, font: regular, color: MUTED });
    const counter = `Page ${index + 1} of ${pages.length}`;
    one.drawText(counter, { x: A4[0] - MARGIN - regular.widthOfTextAtSize(counter, 7), y: MARGIN - 14, size: 7, font: regular, color: MUTED });
  });
  return pdf.save();
}
