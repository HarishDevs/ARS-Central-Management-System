import type { NextRequest } from "next/server";
import { assetActionActor } from "@/server/assets/context";
import { assetScheduleReport, periodReport, parseReportFilter, runAssetReport } from "@/server/assets/reports";
import { CONTENT_TYPE, exportReport, fileName, type ExportFormat } from "@/server/reports/export";
import { LIMITS, overLimit } from "@/server/security/limits";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { apiError } from "@/lib/http/api-response";
import { canExport } from "@/server/settings/features";
import { logError } from "@/lib/logging/logger";
import type { ReportResult } from "@/server/reports/catalogue";

// v1.128.0 (spec §10): depreciation exports (Excel by default):
//   ?what=period&id=<period id>    a month's entries (regular and adjustments)
//   ?what=asset&id=<asset id>      one asset's monthly schedule
//   ?what=schedule&fy=YYYY-MM      the register-wide schedule for a financial year
// Financial viewers only ("view_financial"), else a plain 404. Audited.
const FORMATS = new Set<ExportFormat>(["csv", "xlsx", "pdf"]);

export async function GET(request: NextRequest) {
  const actor = await assetActionActor("view_financial", { change: false });
  if (!actor) return apiError("NOT_FOUND", "Not found.", 404);
  if (!(await canExport(actor))) return apiError("FORBIDDEN", "Downloads are limited to people with the Can export permission. Ask IT.", 403);
  try {
    const search = Object.fromEntries(request.nextUrl.searchParams);
    const format = (FORMATS.has(search.format as ExportFormat) ? search.format : "xlsx") as ExportFormat;
    if (await overLimit(`asset-report:${actor.id}`, LIMITS.pdf)) return apiError("RATE_LIMITED", "Too many downloads. Wait a minute and try again.", 429);
    const id = search.id && /^\d{1,10}$/.test(search.id) ? Number(search.id) : null;
    let made: { title: string; result: ReportResult } | null = null;
    if (search.what === "period" && id) made = await periodReport(id, actor);
    else if (search.what === "asset" && id) made = await assetScheduleReport(id, actor);
    else if (search.what === "schedule") {
      const ran = await runAssetReport("depreciation", parseReportFilter(search), actor);
      made = ran ? { title: `Depreciation schedule${search.fy ? ` (FY from ${search.fy})` : ""}`, result: ran.result } : null;
    }
    if (!made) return apiError("NOT_FOUND", "Not found.", 404);
    const now = new Date();
    const body = await exportReport(format, made.result, { title: `IT Assets: ${made.title}`, scopeLabel: "All assets", periodLabel: null, generatedAt: now, generatedBy: actor.name });
    await recordAudit({ actorUserId: actor.id, action: "ASSET_REPORT_EXPORTED", entityType: "ASSET_REPORT", entityId: `finance-${search.what ?? ""}`, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { format, id, fy: search.fy ?? null, rows: made.result.rows.length } });
    return new Response(typeof body === "string" ? body : Buffer.from(body), {
      status: 200,
      headers: {
        "Content-Type": CONTENT_TYPE[format],
        "Content-Disposition": `attachment; filename="${fileName(`it-assets-depreciation-${search.what ?? "export"}`, format, now)}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    logError("IT Assets depreciation export failed", error);
    return apiError("SYSTEM_ERROR", "The export couldn't be made. Please try again.", 500);
  }
}
