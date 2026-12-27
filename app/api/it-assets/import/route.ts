import type { NextRequest } from "next/server";
import { assetActionActor } from "@/server/assets/context";
import { getBatchSummary, previewImport, previewReport, readImportFile, reportWorkbook, templateWorkbook } from "@/server/assets/import";
import { listCategories } from "@/lib/db/repositories/assets.repository";
import { XLSX_MIME } from "@/server/import/xlsx";
import { LIMITS, overLimit } from "@/server/security/limits";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { apiError } from "@/lib/http/api-response";
import { logError } from "@/lib/logging/logger";

// v1.128.0 (spec §13): the Excel import centre's downloads. "import" capability only, else a plain 404.
//   GET  ?type=template           the workbook to fill (Assets, How to fill, Categories)
//   GET  ?type=report&batch=<id>  the rows a batch did not import (and the flagged ones)
//   POST (file, sheet, mapping)   the error report of a preview, before importing
function workbook(body: Uint8Array, name: string): Response {
  return new Response(new Blob([new Uint8Array(body)], { type: XLSX_MIME }), {
    status: 200,
    headers: { "Content-Type": XLSX_MIME, "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}

export async function GET(request: NextRequest) {
  const actor = await assetActionActor("import", { change: false });
  if (!actor) return apiError("NOT_FOUND", "Not found.", 404);
  try {
    const type = request.nextUrl.searchParams.get("type");
    if (type === "template") {
      const categories = (await listCategories()).filter((category) => category.active);
      return workbook(templateWorkbook(actor, categories), "ars-it-assets-import-template.xlsx");
    }
    const batch = request.nextUrl.searchParams.get("batch") ?? "";
    if (type === "report" && /^\d{1,10}$/.test(batch)) {
      const summary = await getBatchSummary(Number(batch), actor);
      if (!summary) return apiError("NOT_FOUND", "Not found.", 404);
      await recordAudit({ actorUserId: actor.id, action: "ASSET_IMPORT_REPORT_DOWNLOADED", entityType: "ASSET_IMPORT_BATCH", entityId: Number(batch), sessionId: actor.sessionId, ipAddress: actor.ipAddress });
      return workbook(reportWorkbook(summary.report.header.length ? summary.report : { header: ["Row", "Result", "Problems"], rows: [] }), `${summary.batchNo}-error-report.xlsx`);
    }
    return apiError("NOT_FOUND", "Not found.", 404);
  } catch (error) {
    logError("it-assets import download failed", error);
    return apiError("SERVER_ERROR", "The download couldn't be made. Try again.", 500);
  }
}

export async function POST(request: NextRequest) {
  const actor = await assetActionActor("import", { change: false });
  if (!actor) return apiError("NOT_FOUND", "Not found.", 404);
  try {
    if (await overLimit(`asset-import-report:${actor.id}`, LIMITS.pdf)) return apiError("RATE_LIMITED", "Too many downloads. Wait a minute and try again.", 429);
    const form = await request.formData();
    const read = await readImportFile(form.get("file"));
    if (!read.ok) return apiError("VALIDATION_ERROR", read.message, 400);
    const sheet = Number(form.get("sheet") ?? 0) || 0;
    let mapping: unknown = null;
    try {
      mapping = JSON.parse(String(form.get("mapping") ?? "null"));
    } catch {
      mapping = null;
    }
    const preview = await previewImport({ file: read.file, sheet, mapping }, actor);
    if (!preview.ok) return apiError("VALIDATION_ERROR", preview.message, 400);
    return workbook(reportWorkbook(previewReport(preview.value)), `${read.file.name.replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 60) || "import"}-error-report.xlsx`);
  } catch (error) {
    logError("it-assets import report failed", error);
    return apiError("SERVER_ERROR", "The report couldn't be made. Try again.", 500);
  }
}
