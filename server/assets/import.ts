import "server-only";
import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { parseCsv, guardCell } from "@/server/import/csv";
import { buildWorkbook } from "@/server/import/xlsx";
import { AssetError, appendEvent, asResult, documentNumber, getAssetSettings, lockAsset, lockAssets, newQrToken, nextAssetTag, transition, type AssetResult } from "@/server/assets/core";
import { can } from "@/server/assets/permissions";
import { autoMap, cleanMapping, errorReportRows, IMPORT_TARGETS, planAssetImport, type ImportPlanResult, type ImportSnapshot, type Mapping, type PlannedImportRow } from "@/features/assets/ops/import-rules";
import type { AssetActor } from "@/server/assets/context";

// v1.128.0 (spec §13): the Excel import centre.
//
// Steps: upload (.xlsx / .csv, at most 2 MB and 2,000 rows) -> choose the
// worksheet -> map columns (auto-matched by header, each can be changed) ->
// preview (every row with its problems; nothing is dropped silently) ->
// import the valid rows -> summary. The browser keeps the file and sends it
// again with each step, so nothing half-done is stored on the server.
//
// Import = ONE transaction (all or nothing, D-B1): the batch row, every new
// asset (Asset ID, QR token, REGISTERED history), the allocations of rows
// whose employee and location were both verified, and the updates of rows
// that carry an existing Asset ID. createAsset() opens its own transaction
// per asset, so a failure half-way would leave a partial batch; instead the
// rows are written here with the same building blocks (nextAssetTag,
// newQrToken, appendEvent, transition) and the same field rules
// (features/assets/ops/import-rules.ts mirrors register.ts). Invalid rows are
// never imported: they are listed in the preview and in the downloadable
// error report (also kept with the batch).
//
// Controlled reversal: "Reverse batch" soft-deletes the assets the batch
// created if nothing has happened to them since (only REGISTERED /
// DETAILS_EDITED history, plus the allocation the import itself made);
// touched assets stay and are listed (PARTLY_REVERSED). Updates the batch
// made to existing assets are not undone (their history shows them).

type Row = RowDataPacket & Record<string, unknown>;
export const IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 2000;

// ------------------------------------------------------------------ reading
export class ImportFileError extends Error {}

function unzip(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65_535); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new ImportFileError("not a zip");
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const files = new Map<string, Uint8Array>();
  const decoder = new TextDecoder();
  let total = 0;
  for (let n = 0; n < count; n += 1) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new ImportFileError("bad directory");
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const dataStart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = bytes.subarray(dataStart, dataStart + size);
    if (/^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/.test(name)) {
      const data = method === 0 ? raw : method === 8 ? new Uint8Array(inflateRawSync(raw, { maxOutputLength: 64 * 1024 * 1024 })) : null;
      if (data) {
        total += data.length;
        if (total > 200 * 1024 * 1024) throw new ImportFileError("too large unpacked");
        files.set(name, data);
      }
    }
    at += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

const decodeXml = (text: string) =>
  text
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#x([0-9A-Fa-f]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
const runText = (fragment: string) =>
  [...fragment.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((match) => decodeXml(match[1] ?? "")).join("");
const attr = (attrs: string, name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs)?.[1];
const BUILT_IN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

function dateStyles(stylesXml: string | undefined): Set<number> {
  const dates = new Set<number>();
  if (!stylesXml) return dates;
  const custom = new Map<number, string>();
  for (const match of stylesXml.matchAll(/<numFmt\b([^>]*)\/?>/g)) custom.set(Number(attr(match[1] ?? "", "numFmtId")), decodeXml(attr(match[1] ?? "", "formatCode") ?? ""));
  const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)?.[1] ?? "";
  [...cellXfs.matchAll(/<xf\b([^>]*?)(?:\/>|>)/g)].forEach((match, index) => {
    const id = Number(attr(match[1] ?? "", "numFmtId") ?? 0);
    const code = custom.get(id);
    const looksLikeDate = code !== undefined ? /[dmy]/i.test(code.replace(/\[[^\]]*\]|"[^"]*"|\\./g, "")) && !/^general$/i.test(code) : BUILT_IN_DATES.has(id);
    if (looksLikeDate) dates.add(index);
  });
  return dates;
}
const serialToDate = (serial: number) => new Date(Math.round((serial - 25569) * 86_400_000)).toISOString().slice(0, 10);
function numberText(raw: string): string {
  const value = Number(raw);
  if (!Number.isFinite(value)) return raw;
  if (Number.isInteger(value) && Math.abs(value) < 1e21) return BigInt(value).toString();
  return String(Number(value.toPrecision(15)));
}
const columnIndex = (ref: string) => {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? "";
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
};

export interface Table {
  header: string[];
  rows: { line: number; cells: string[] }[];
}

// The worksheets of a workbook (names in order) and a reader for one of them.
// server/import/xlsx-read.ts reads only the first sheet; this follows the same
// rules (numbers as typed, dates as YYYY-MM-DD, TRUE/FALSE as Yes/No) for any sheet.
export function readWorkbook(bytes: Uint8Array): { sheets: string[]; read: (index: number) => Table } {
  let files: Map<string, Uint8Array>;
  try {
    files = unzip(bytes);
  } catch (error) {
    throw error instanceof ImportFileError ? error : new ImportFileError("unreadable");
  }
  const text = (name: string) => {
    const data = files.get(name);
    return data ? new TextDecoder().decode(data) : undefined;
  };
  const workbook = text("xl/workbook.xml");
  if (!workbook) throw new ImportFileError("no workbook");
  const rels = text("xl/_rels/workbook.xml.rels") ?? "";
  const targets = new Map<string, string>();
  for (const match of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) targets.set(attr(match[1] ?? "", "Id") ?? "", attr(match[1] ?? "", "Target") ?? "");
  const sheets = [...workbook.matchAll(/<sheet\b([^>]*)\/?>/g)].map((match, index) => {
    const attrs = match[1] ?? "";
    const target = targets.get(attr(attrs, "r:id") ?? "") ?? `worksheets/sheet${index + 1}.xml`;
    return { name: decodeXml(attr(attrs, "name") ?? `Sheet${index + 1}`), path: target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`, hidden: /state="(hidden|veryHidden)"/.test(attrs) };
  });
  const shared = [...(text("xl/sharedStrings.xml") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((match) => runText(match[1] ?? ""));
  const dates = dateStyles(text("xl/styles.xml"));
  const read = (index: number): Table => {
    const sheet = sheets[index];
    const xml = sheet ? text(sheet.path) : undefined;
    if (!xml) throw new ImportFileError("no sheet");
    const lines: { line: number; cells: string[] }[] = [];
    for (const rowMatch of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const line = Number(attr(rowMatch[1] ?? "", "r") ?? lines.length + 1);
      const cells: string[] = [];
      let next = 0;
      for (const cellMatch of (rowMatch[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cellMatch[1] ?? "";
        const body = cellMatch[2] ?? "";
        const ref = attr(attrs, "r");
        const at = ref ? columnIndex(ref) : next;
        next = at + 1;
        if (at > 200) continue;
        const type = attr(attrs, "t");
        const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let value = "";
        if (type === "s") value = shared[Number(raw)] ?? "";
        else if (type === "inlineStr") value = runText(/<is>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? "");
        else if (type === "str") value = decodeXml(raw ?? "");
        else if (type === "b") value = raw === "1" ? "Yes" : "No";
        else if (type === "e") value = "";
        else if (raw !== undefined) value = dates.has(Number(attr(attrs, "s") ?? 0)) ? serialToDate(Number(raw)) : numberText(raw);
        cells[at] = value;
      }
      const filled = Array.from(cells, (value) => value ?? "");
      if (filled.some((value) => value.trim() !== "")) lines.push({ line, cells: filled });
    }
    const [head, ...rest] = lines;
    const header = (head?.cells ?? []).map((name) => name.trim());
    while (header.length && !header[header.length - 1]) header.pop();
    return { header, rows: rest.map((row) => ({ line: row.line, cells: Array.from({ length: header.length }, (_, i) => row.cells[i] ?? "") })) };
  };
  return { sheets: sheets.map((sheet) => (sheet.hidden ? `${sheet.name} (hidden)` : sheet.name)), read };
}

export interface ImportFile {
  name: string;
  bytes: Uint8Array;
  sha256: string;
  kind: "xlsx" | "csv";
}

export async function readImportFile(file: FormDataEntryValue | null): Promise<{ ok: true; file: ImportFile } | { ok: false; message: string }> {
  if (!file || typeof file === "string" || file.size === 0) return { ok: false, message: "Choose an Excel or CSV file to upload." };
  if (file.size > IMPORT_MAX_BYTES) return { ok: false, message: "The file is larger than 2 MB. Split it into smaller files." };
  const name = file.name.slice(0, 200);
  if (/\.(xls|xlsb|ods|numbers)$/i.test(name)) return { ok: false, message: "Save the sheet as an Excel Workbook (.xlsx) or CSV and upload that." };
  const kind = /\.(xlsx|xlsm)$/i.test(name) ? "xlsx" : /\.(csv|tsv|txt)$/i.test(name) ? "csv" : null;
  if (!kind) return { ok: false, message: "Upload an Excel file (.xlsx) or a CSV file." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  return { ok: true, file: { name, bytes, kind, sha256: createHash("sha256").update(bytes).digest("hex") } };
}

export function sheetsOf(file: ImportFile): string[] {
  if (file.kind === "csv") return [file.name.replace(/\.[^.]+$/, "") || "CSV"];
  try {
    return readWorkbook(file.bytes).sheets;
  } catch {
    throw new AssetError("INVALID", "This Excel file can't be read. Open it in Excel, save it again as Excel Workbook (.xlsx) and try again.");
  }
}

export function tableOf(file: ImportFile, sheet: number): Table {
  let table: Table;
  if (file.kind === "csv") {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(file.bytes);
    } catch {
      text = new TextDecoder("windows-1252").decode(file.bytes);
    }
    if (text.includes("\u0000")) throw new AssetError("INVALID", "This doesn't look like a CSV file.");
    const firstLine = text.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0] ?? "";
    const parsed = parseCsv(text);
    // parseCsv lower-cases the header; keep the header as written for the mapping screen.
    const written = parseCsv(`${firstLine}\n`).header.length === parsed.header.length ? firstLine : "";
    const header = written ? (parseCsvHeader(written) ?? parsed.header) : parsed.header;
    table = { header, rows: parsed.rows.map((row) => ({ line: row.line, cells: Array.from({ length: header.length }, (_, i) => row.cells[i] ?? "") })) };
  } else {
    try {
      const book = readWorkbook(file.bytes);
      if (sheet < 0 || sheet >= book.sheets.length) throw new AssetError("INVALID", "Choose one of the workbook's sheets.");
      table = book.read(sheet);
    } catch (error) {
      if (error instanceof AssetError) throw error;
      throw new AssetError("INVALID", "This Excel file can't be read. Open it in Excel, save it again as Excel Workbook (.xlsx) and try again.");
    }
  }
  if (!table.header.length) throw new AssetError("INVALID", "This sheet is empty. Put the header row first and the assets under it.");
  if (!table.rows.length) throw new AssetError("INVALID", "This sheet has a header row but no assets under it.");
  if (table.rows.length > IMPORT_MAX_ROWS) throw new AssetError("INVALID", `This sheet has ${table.rows.length} rows; import at most ${IMPORT_MAX_ROWS} at a time.`);
  return table;
}

function parseCsvHeader(line: string): string[] | null {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  const delimiter = (line.replace(/"[^"]*"/g, "").match(/\t/g) ?? []).length > (line.match(/,/g) ?? []).length ? "\t" : (line.match(/;/g) ?? []).length > (line.match(/,/g) ?? []).length ? ";" : ",";
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]!;
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === "") quoted = true;
    else if (char === delimiter) {
      cells.push(cell.trim());
      cell = "";
    } else cell += char;
  }
  cells.push(cell.trim());
  return cells.length ? cells : null;
}

// ------------------------------------------------------------------ snapshot and plan
async function loadSnapshot(actor: AssetActor, db: Queryable): Promise<ImportSnapshot> {
  const settings = await getAssetSettings(db);
  const [[categories], [brands], [models], [vendors], [locations], [users], [assets]] = await Promise.all([
    db.query<Row[]>("SELECT * FROM asset_categories"),
    db.query<Row[]>("SELECT id, name, active FROM asset_brands"),
    db.query<Row[]>("SELECT id, name, brand_id, active FROM asset_models"),
    db.query<Row[]>("SELECT id, code, name, active FROM asset_vendors"),
    db.query<Row[]>("SELECT id, code, active FROM asset_locations"),
    db.query<Row[]>("SELECT id, login_id, email, name, active, department_id FROM users WHERE is_break_glass = FALSE"),
    db.query<Row[]>("SELECT id, asset_tag, category_id, status, serial_key FROM assets WHERE deleted_at IS NULL AND (asset_tag IS NOT NULL OR serial_key IS NOT NULL)"),
  ]);
  const json = (value: unknown) => (typeof value === "string" ? JSON.parse(value) : (value ?? [])) as ImportSnapshot["categories"][number]["specFields"];
  return {
    categories: categories.map((row) => ({
      id: Number(row.id),
      code: String(row.code),
      name: String(row.name),
      idPrefix: String(row.id_prefix),
      active: Boolean(row.active),
      specFields: json(row.spec_fields_json),
      depMethod: row.dep_method as "SLM" | "WDV" | "NONE",
      usefulLifeMonths: Number(row.useful_life_months),
      wdvRatePercent: row.wdv_rate_percent === null ? null : String(row.wdv_rate_percent),
      residualPercent: String(row.residual_percent),
      proRata: row.pro_rata as "DAY" | "MONTH",
      capitaliseMin: String(row.capitalise_min),
    })),
    brands: brands.map((row) => ({ id: Number(row.id), name: String(row.name), active: Boolean(row.active) })),
    models: models.map((row) => ({ id: Number(row.id), name: String(row.name), brandId: Number(row.brand_id), active: Boolean(row.active) })),
    vendors: vendors.map((row) => ({ id: Number(row.id), code: String(row.code), name: String(row.name), active: Boolean(row.active) })),
    locations: locations.map((row) => ({ id: Number(row.id), code: String(row.code), active: Boolean(row.active) })),
    users: users.map((row) => ({ id: Number(row.id), loginId: String(row.login_id), email: String(row.email), name: String(row.name), active: Boolean(row.active), departmentId: row.department_id === null ? null : Number(row.department_id) })),
    assets: assets.map((row) => ({ id: Number(row.id), tag: String(row.asset_tag ?? ""), categoryId: Number(row.category_id), status: String(row.status), serialKey: (row.serial_key as string | null) ?? null })),
    idFormat: settings.idFormat,
    fyStartMonth: settings.fyStartMonth,
    mayFinance: can(actor, "view_financial"),
    mayInfra: can(actor, "view_infra"),
  };
}

export interface PreviewInput {
  file: ImportFile;
  sheet: number;
  mapping: unknown; // null = auto-match
}

export interface Preview {
  fileName: string;
  sha256: string;
  sheets: string[];
  sheet: number;
  header: string[];
  mapping: Mapping;
  plan: ImportPlanResult;
  targets: { key: string; label: string; required: boolean; hint: string | null }[];
  alreadyImported: string | null; // a live batch of the same file
}

export function targetsFor(actor: { roles: readonly string[]; id: number }) {
  return IMPORT_TARGETS.filter((target) => (!target.financial || can(actor, "view_financial")) && (!target.infra || can(actor, "view_infra"))).map((target) => ({ key: target.key, label: target.label, required: Boolean(target.required), hint: target.hint ?? null }));
}

export async function previewImport(input: PreviewInput, actor: AssetActor): Promise<AssetResult<Preview>> {
  if (!can(actor, "import")) return { ok: false, code: "FORBIDDEN", message: "You can't import assets." };
  return asResult(async () => {
    const sheets = sheetsOf(input.file);
    const sheet = Math.min(Math.max(0, input.sheet), sheets.length - 1);
    const table = tableOf(input.file, sheet);
    const mapping = input.mapping ? cleanMapping(input.mapping, table.header.length) : autoMap(table.header);
    const snapshot = await loadSnapshot(actor, getDbPool());
    const plan = planAssetImport(table.header, table.rows, mapping, snapshot);
    const [batches] = await getDbPool().query<Row[]>("SELECT batch_no FROM asset_import_batches WHERE file_sha256 = ? AND status <> 'REVERSED' ORDER BY id DESC LIMIT 1", [input.file.sha256]);
    return { fileName: input.file.name, sha256: input.file.sha256, sheets, sheet, header: table.header, mapping, plan, targets: targetsFor(actor), alreadyImported: (batches[0]?.batch_no as string | undefined) ?? null };
  });
}

// ------------------------------------------------------------------ import
export interface ImportSummary {
  batchId: number;
  batchNo: string;
  created: number;
  updated: number;
  flagged: number;
  notImported: number;
}

export async function runImport(input: PreviewInput & { mapping: unknown }, actor: AssetActor): Promise<AssetResult<ImportSummary>> {
  if (!can(actor, "import")) return { ok: false, code: "FORBIDDEN", message: "You can't import assets." };
  if (!can(actor, "register")) return { ok: false, code: "FORBIDDEN", message: "You can't register assets." };
  const result = await asResult(() =>
    withTransaction(async (conn) => {
      const sheets = sheetsOf(input.file);
      const sheet = Math.min(Math.max(0, input.sheet), sheets.length - 1);
      const table = tableOf(input.file, sheet);
      const mapping = input.mapping ? cleanMapping(input.mapping, table.header.length) : autoMap(table.header);
      // Same file twice: refused while its batch stands (reverse it first).
      const [same] = await conn.query<Row[]>("SELECT batch_no FROM asset_import_batches WHERE file_sha256 = ? AND status <> 'REVERSED' LIMIT 1 FOR UPDATE", [input.file.sha256]);
      if (same[0]) throw new AssetError("CONFLICT", `This file was already imported as ${String(same[0].batch_no)}. Reverse that batch first, or import a corrected file.`);
      // The plan is made again inside the transaction (never trust the preview the browser saw).
      const plan = planAssetImport(table.header, table.rows, mapping, await loadSnapshot(actor, conn));
      const valid = plan.rows.filter((row) => row.action !== "error");
      if (!valid.length) throw new AssetError("INVALID", "No row can be imported. Download the error report, correct the file and try again.");
      const batchNo = await documentNumber("IMP", conn);
      const [batch] = await conn.query<ResultSetHeader>(
        "INSERT INTO asset_import_batches (batch_no, file_name, file_sha256, status, rows_total, rows_imported, rows_flagged, created_by) VALUES (?, ?, ?, 'IMPORTED', ?, ?, ?, ?)",
        [batchNo, input.file.name, input.file.sha256, plan.counts.total, valid.length, plan.counts.flagged, actor.id],
      );
      const batchId = batch.insertId;
      const created: { line: number; id: number; tag: string }[] = [];
      const updated: { line: number; id: number; tag: string; fields: string[] }[] = [];
      for (const row of valid) {
        if (row.action === "create") created.push({ line: row.line, ...(await createRow(row, batchId, batchNo, actor, conn)) });
        else updated.push({ line: row.line, ...(await updateRow(row, batchId, batchNo, actor, conn)) });
      }
      const report = errorReportRows(table.header, plan);
      const summary = {
        sheet: sheets[sheet],
        header: table.header,
        mapping,
        created: created.map((item) => ({ line: item.line, id: item.id, tag: item.tag })),
        updated: updated.map((item) => ({ line: item.line, id: item.id, tag: item.tag, fields: item.fields })),
        report: { header: report.header, rows: report.rows },
      };
      await conn.query("UPDATE asset_import_batches SET summary_json = ? WHERE id = ?", [JSON.stringify(summary), batchId]);
      await recordAudit({ actorUserId: actor.id, action: "ASSET_IMPORT_BATCH", entityType: "ASSET_IMPORT_BATCH", entityId: batchId, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { batchNo, fileName: input.file.name, sha256: input.file.sha256, ...plan.counts } }, conn);
      return { batchId, batchNo, created: created.length, updated: updated.length, flagged: plan.counts.flagged, notImported: plan.counts.error };
    }),
  );
  if (result.ok) result.message = `${result.value.batchNo}: ${result.value.created} created, ${result.value.updated} updated${result.value.flagged ? `, ${result.value.flagged} flagged for verification` : ""}${result.value.notImported ? `, ${result.value.notImported} not imported (see the error report)` : ""}.`;
  return result;
}

async function createRow(row: PlannedImportRow, batchId: number, batchNo: string, actor: AssetActor, conn: PoolConnection): Promise<{ id: number; tag: string }> {
  const values = { ...row.values };
  const status = String(values.status ?? "AVAILABLE");
  delete values.status;
  const [categories] = await conn.query<Row[]>("SELECT id, id_prefix FROM asset_categories WHERE id = ? AND active = TRUE", [row.categoryId]);
  const category = categories[0];
  if (!category) throw new AssetError("INVALID", `Row ${row.line}: the category no longer exists.`);
  let tag = row.assetTag;
  if (tag) {
    const [taken] = await conn.query<Row[]>("SELECT 1 FROM assets WHERE asset_tag = ?", [tag]);
    if (taken.length) throw new AssetError("CONFLICT", `Row ${row.line}: Asset ID ${tag} was just used by someone else. Check the file again.`);
  } else tag = await nextAssetTag(String(category.id_prefix), conn);
  const columns: Record<string, unknown> = {
    ...values,
    category_id: Number(category.id),
    asset_tag: tag,
    qr_token: newQrToken(),
    is_draft: false,
    status,
    created_by: actor.id,
    import_batch_id: batchId,
    location_verified: row.locationVerified,
  };
  const keys = Object.keys(columns);
  const [result] = await conn.query<ResultSetHeader>(`INSERT INTO assets (${keys.map((k) => `\`${k}\``).join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`, keys.map((k) => columns[k]));
  const id = result.insertId;
  await appendEvent(id, { type: "REGISTERED", summary: `Registered as ${tag} (Excel import ${batchNo}, row ${row.line})${row.locationVerified ? "" : " — flagged for verification"}`, actorId: actor.id, toStatus: status, payload: { assetTag: tag, importBatchId: batchId, line: row.line, flags: row.flags } }, conn);
  await recordAudit({ actorUserId: actor.id, action: "ASSET_REGISTERED", entityType: "ASSET", entityId: id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { assetTag: tag, importBatchId: batchId } }, conn);
  if (row.assignTo !== null) {
    const asset = await lockAsset(id, conn);
    const [people] = await conn.query<Row[]>("SELECT name, department_id FROM users WHERE id = ? AND active = TRUE", [row.assignTo]);
    if (people[0]) {
      const departmentId = people[0].department_id === null ? null : Number(people[0].department_id);
      await conn.query("INSERT INTO asset_allocations (asset_id, user_id, department_id, location_id, start_at, allocated_by, note) VALUES (?, ?, ?, ?, UTC_TIMESTAMP(), ?, ?)", [id, row.assignTo, departmentId, values.location_id ?? null, actor.id, `Excel import ${batchNo}`]);
      await transition(asset, "ALLOCATE", actor, conn, { set: { custodian_user_id: row.assignTo, department_id: departmentId }, summary: `Allocated to ${String(people[0].name)} (Excel import ${batchNo})`, payload: { userId: row.assignTo, importBatchId: batchId } });
    }
  }
  return { id, tag };
}

async function updateRow(row: PlannedImportRow, batchId: number, batchNo: string, actor: AssetActor, conn: PoolConnection): Promise<{ id: number; tag: string; fields: string[] }> {
  const id = row.existingId!;
  const asset = await lockAsset(id, conn);
  if (asset.status === "DISPOSED") throw new AssetError("STATE", `Row ${row.line}: ${asset.assetTag} is disposed.`);
  const [rows] = await conn.query<Row[]>("SELECT * FROM assets WHERE id = ?", [id]);
  const current = rows[0]!;
  const norm = (value: unknown) => (value === null || value === undefined ? "" : value instanceof Date ? value.toISOString().slice(0, 10) : String(value));
  const set: Record<string, unknown> = {};
  for (const column of row.provided) {
    let next = row.values[column];
    if (column === "specs_json") {
      const before = typeof current.specs_json === "string" ? JSON.parse(current.specs_json) : (current.specs_json ?? {});
      next = JSON.stringify({ ...(before as Record<string, string>), ...JSON.parse(String(next ?? "{}")) });
      if (JSON.stringify(before) === next) continue;
    } else if (norm(current[column]) === norm(next)) continue;
    set[column] = next ?? null;
  }
  const fields = Object.keys(set);
  if (!fields.length) return { id, tag: asset.assetTag ?? "", fields };
  await conn.query(`UPDATE assets SET ${fields.map((k) => `\`${k}\` = ?`).join(", ")}, row_version = row_version + 1, updated_by = ? WHERE id = ?`, [...fields.map((k) => set[k]), actor.id, id]);
  const finance = fields.some((field) => ["purchase_cost", "capitalized_cost", "opening_accumulated_dep", "opening_as_of", "dep_start_date"].includes(field));
  await appendEvent(id, { type: finance ? "DETAILS_AND_FINANCE_EDITED" : "DETAILS_EDITED", summary: `Changed by Excel import ${batchNo} (row ${row.line}): ${fields.map((field) => field.replace(/_json$/, "").replace(/_id$/, "").replace(/_/g, " ")).join(", ")}`.slice(0, 500), actorId: actor.id, payload: { fields, importBatchId: batchId, line: row.line } }, conn);
  await recordAudit({ actorUserId: actor.id, action: "ASSET_EDITED", entityType: "ASSET", entityId: id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { fields, importBatchId: batchId } }, conn);
  return { id, tag: asset.assetTag ?? "", fields };
}

// ------------------------------------------------------------------ batches and reversal
export interface BatchRow {
  id: number;
  batchNo: string;
  fileName: string;
  status: string;
  rowsTotal: number;
  rowsImported: number;
  rowsFlagged: number;
  createdByName: string | null;
  createdAt: Date;
  reversedAt: Date | null;
  reverseReason: string | null;
  liveAssets: number;
}

export async function listBatches(actor: AssetActor, db: Queryable = getDbPool()): Promise<BatchRow[]> {
  if (!can(actor, "import")) return [];
  const [rows] = await db.query<Row[]>(
    `SELECT b.*, u.name AS created_by_name, (SELECT COUNT(*) FROM assets a WHERE a.import_batch_id = b.id AND a.deleted_at IS NULL) AS live_assets
       FROM asset_import_batches b LEFT JOIN users u ON u.id = b.created_by ORDER BY b.id DESC LIMIT 200`,
  );
  return rows.map((row) => ({
    id: Number(row.id),
    batchNo: String(row.batch_no),
    fileName: String(row.file_name),
    status: String(row.status),
    rowsTotal: Number(row.rows_total),
    rowsImported: Number(row.rows_imported),
    rowsFlagged: Number(row.rows_flagged),
    createdByName: (row.created_by_name as string | null) ?? null,
    createdAt: row.created_at as Date,
    reversedAt: (row.reversed_at as Date | null) ?? null,
    reverseReason: (row.reverse_reason as string | null) ?? null,
    liveAssets: Number(row.live_assets),
  }));
}

export interface BatchSummary {
  header: string[];
  created: { line: number; id: number; tag: string }[];
  updated: { line: number; id: number; tag: string; fields: string[] }[];
  report: { header: string[]; rows: string[][] };
  reversal?: { reversed: string[]; kept: { tag: string; reason: string }[] }[];
}

export async function getBatchSummary(id: number, actor: AssetActor, db: Queryable = getDbPool()): Promise<(BatchSummary & { batchNo: string }) | null> {
  if (!can(actor, "import")) return null;
  const [rows] = await db.query<Row[]>("SELECT batch_no, summary_json FROM asset_import_batches WHERE id = ?", [id]);
  if (!rows[0]) return null;
  const raw = rows[0].summary_json;
  const summary = (typeof raw === "string" ? JSON.parse(raw) : raw ?? {}) as Partial<BatchSummary>;
  return { batchNo: String(rows[0].batch_no), header: summary.header ?? [], created: summary.created ?? [], updated: summary.updated ?? [], report: summary.report ?? { header: [], rows: [] }, reversal: summary.reversal ?? [] };
}

// History an asset may have and still be reversed: what the import itself wrote.
const IMPORT_ONLY_EVENTS = new Set(["REGISTERED", "DETAILS_EDITED", "DETAILS_AND_FINANCE_EDITED"]);

export async function reverseBatch(batchId: number, reason: string, actor: AssetActor): Promise<AssetResult<{ status: string; reversed: string[]; kept: { tag: string; reason: string }[] }>> {
  if (!can(actor, "import")) return { ok: false, code: "FORBIDDEN", message: "You can't reverse imports." };
  const why = reason.trim().slice(0, 500);
  if (why.length < 5) return { ok: false, code: "INVALID", message: "Say why the batch is reversed.", fieldErrors: { reason: "Say why (at least 5 characters)." } };
  const result = await asResult(() =>
    withTransaction(async (conn) => {
      const [batches] = await conn.query<Row[]>("SELECT * FROM asset_import_batches WHERE id = ? FOR UPDATE", [batchId]);
      const batch = batches[0];
      if (!batch) throw new AssetError("NOT_FOUND", "Not found.");
      if (batch.status === "REVERSED") throw new AssetError("STATE", "This batch is already reversed.");
      const [assets] = await conn.query<Row[]>("SELECT id FROM assets WHERE import_batch_id = ? AND deleted_at IS NULL ORDER BY id", [batchId]);
      const locked = await lockAssets(assets.map((row) => Number(row.id)), conn);
      const reversed: string[] = [];
      const kept: { tag: string; reason: string }[] = [];
      for (const asset of locked.values()) {
        const tag = asset.assetTag ?? `#${asset.id}`;
        const [events] = await conn.query<Row[]>("SELECT event_type, payload_json FROM asset_events WHERE asset_id = ?", [asset.id]);
        const foreign = events.find((event) => {
          const type = String(event.event_type);
          if (IMPORT_ONLY_EVENTS.has(type)) {
            if (type === "REGISTERED") return false;
            const payload = (typeof event.payload_json === "string" ? JSON.parse(event.payload_json) : event.payload_json ?? {}) as Record<string, unknown>;
            return Number(payload.importBatchId) !== batchId; // edited by hand (or by another import) since
          }
          if (type === "ALLOCATE") {
            const payload = (typeof event.payload_json === "string" ? JSON.parse(event.payload_json) : event.payload_json ?? {}) as Record<string, unknown>;
            return Number(payload.importBatchId) !== batchId;
          }
          return true;
        });
        const [[deps], [audits], [files]] = await Promise.all([
          conn.query<Row[]>("SELECT 1 FROM asset_dep_entries WHERE asset_id = ? LIMIT 1", [asset.id]),
          conn.query<Row[]>("SELECT 1 FROM asset_audit_items WHERE asset_id = ? LIMIT 1", [asset.id]),
          conn.query<Row[]>("SELECT 1 FROM record_files WHERE entity_type = 'ASSET' AND entity_id = ? LIMIT 1", [asset.id]),
        ]);
        const why2 = foreign ? `has later history (${String(foreign.event_type).replace(/_/g, " ").toLowerCase()})` : deps.length ? "has depreciation entries" : audits.length ? "is on a physical audit" : files.length ? "has documents attached" : null;
        if (why2) {
          kept.push({ tag, reason: why2 });
          continue;
        }
        const [serial] = await conn.query<Row[]>("SELECT serial_no FROM assets WHERE id = ?", [asset.id]);
        // Close the allocation the import made, then remove the asset from the register (soft delete).
        await conn.query("UPDATE asset_allocations SET end_at = UTC_TIMESTAMP(), end_reason = 'CORRECTION', closed_by = ? WHERE asset_id = ? AND end_at IS NULL", [actor.id, asset.id]);
        // The serial number is cleared so the corrected file can be imported again (it stays in the history below).
        await conn.query("UPDATE assets SET deleted_at = UTC_TIMESTAMP(), deleted_by = ?, serial_no = NULL, custodian_user_id = NULL, row_version = row_version + 1 WHERE id = ?", [actor.id, asset.id]);
        await appendEvent(asset.id, { type: "IMPORT_REVERSED", summary: `Import ${String(batch.batch_no)} reversed: ${why}`.slice(0, 500), actorId: actor.id, payload: { importBatchId: batchId, serialNo: serial[0]?.serial_no ?? null, reason: why } }, conn);
        reversed.push(tag);
      }
      if (!reversed.length) throw new AssetError("STATE", kept.length ? `Nothing can be reversed: every asset of this batch has been used since (${kept.slice(0, 5).map((item) => `${item.tag} ${item.reason}`).join("; ")}${kept.length > 5 ? "; …" : ""}).` : "This batch has no assets left to reverse.");
      const status = kept.length ? "PARTLY_REVERSED" : "REVERSED";
      const raw = batch.summary_json;
      const summary = (typeof raw === "string" ? JSON.parse(raw) : raw ?? {}) as Record<string, unknown>;
      const history = Array.isArray(summary.reversal) ? (summary.reversal as unknown[]) : [];
      summary.reversal = [...history, { at: new Date().toISOString(), by: actor.id, reason: why, reversed, kept }];
      await conn.query("UPDATE asset_import_batches SET status = ?, reversed_by = ?, reversed_at = UTC_TIMESTAMP(), reverse_reason = ?, summary_json = ? WHERE id = ?", [status, actor.id, why, JSON.stringify(summary), batchId]);
      await recordAudit({ actorUserId: actor.id, action: "ASSET_IMPORT_REVERSED", entityType: "ASSET_IMPORT_BATCH", entityId: batchId, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { batchNo: batch.batch_no, status, reversed: reversed.length, kept } }, conn);
      return { status, reversed, kept };
    }),
  );
  if (result.ok) result.message = result.value.status === "REVERSED" ? `Reversed: ${result.value.reversed.length} asset${result.value.reversed.length === 1 ? "" : "s"} removed from the register.` : `Partly reversed: ${result.value.reversed.length} removed; ${result.value.kept.length} kept because they have been used since.`;
  return result;
}

// ------------------------------------------------------------------ downloads
export function templateWorkbook(actor: { id: number; roles: readonly string[] }, categories: { code: string; name: string; idPrefix: string; specFields: { key: string; label: string; required: boolean }[] }[]): Uint8Array {
  const targets = targetsFor(actor);
  return buildWorkbook([
    { name: "Assets", header: targets.map((target) => target.label), rows: [] },
    { name: "How to fill", header: ["Column", "Required", "What to enter"], rows: targets.map((target) => [target.label, target.required ? "Yes" : "No", target.hint ?? ""]), widths: [32, 10, 100] },
    { name: "Categories", header: ["Code", "Name", "Asset ID prefix", "Specifications (key: label, * = required)"], rows: categories.map((category) => [category.code, category.name, category.idPrefix, category.specFields.map((field) => `${field.key}: ${field.label}${field.required ? " *" : ""}`).join("; ")]), widths: [16, 40, 16, 100] },
  ]);
}

export function reportWorkbook(report: { header: string[]; rows: string[][] }, title = "Error report"): Uint8Array {
  return buildWorkbook([{ name: title, header: report.header, rows: report.rows.map((row) => row.map((value) => guardCell(String(value ?? "")))) }]);
}

export function previewReport(preview: Preview): { header: string[]; rows: string[][] } {
  return errorReportRows(preview.header, preview.plan);
}
