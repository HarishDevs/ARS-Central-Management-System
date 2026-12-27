import type { NextRequest } from "next/server";
import { assetActionActor } from "@/server/assets/context";
import { parseReportFilter, runAssetReport } from "@/server/assets/reports";
import { CONTENT_TYPE, exportReport, fileName, type ExportFormat } from "@/server/reports/export";
import { LIMITS, overLimit } from "@/server/security/limits";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { apiError } from "@/lib/http/api-response";
import { canExport } from "@/server/settings/features";
import { logError } from "@/lib/logging/logger";

// v1.128.0 (spec §15): an IT Assets report as CSV, Excel or PDF, made on the
// server for the signed-in person: the "reports" capability (else a plain
// 404), the Super Admin's "Can export" limit, the person's scope and the
// financial / infrastructure column rules (server/assets/reports.ts).
// Rate-limited per person and audited (key, format, row count; never the data).
const FORMATS = new Set<ExportFormat>(["csv", "xlsx", "pdf"]);

export async function GET(request: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const actor = await assetActionActor("reports", { change: false });
  if (!actor) return apiError("NOT_FOUND", "Not found.", 404);
  if (!(await canExport(actor))) return apiError("FORBIDDEN", "Downloads are limited to people with the Can export permission. Ask IT.", 403);
  try {
    const { key } = await params;
    const search = Object.fromEntries(request.nextUrl.searchParams);
    const format = (FORMATS.has(search.format as ExportFormat) ? search.format : "csv") as ExportFormat;
    if (await overLimit(`asset-report:${actor.id}`, LIMITS.pdf)) return apiError("RATE_LIMITED", "Too many downloads. Wait a minute and try again.", 429);
    const ran = await runAssetReport(key, parseReportFilter(search), actor);
    if (!ran) return apiError("NOT_FOUND", "Not found.", 404);
    const now = new Date();
    const body = await exportReport(format, ran.result, { title: `IT Assets: ${ran.info.name}`, scopeLabel: actor.staff ? "All assets" : "Your assets and your team's", periodLabel: search.from || search.to ? `${search.from ?? "…"} to ${search.to ?? "…"}` : null, generatedAt: now, generatedBy: actor.name });
    await recordAudit({ actorUserId: actor.id, action: "ASSET_REPORT_EXPORTED", entityType: "ASSET_REPORT", entityId: key, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { format, rows: ran.result.rows.length, truncated: ran.result.truncated, columns: ran.result.columns.length } });
    return new Response(typeof body === "string" ? body : Buffer.from(body), {
      status: 200,
      headers: {
        "Content-Type": CONTENT_TYPE[format],
        "Content-Disposition": `attachment; filename="${fileName(`it-assets-${key}`, format, now)}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    logError("IT Assets report export failed", error);
    return apiError("SYSTEM_ERROR", "The report couldn't be made. Please try again.", 500);
  }
}
