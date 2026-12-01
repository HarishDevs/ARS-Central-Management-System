import type { NextRequest } from "next/server";
import { requireApiArea } from "@/server/authorization/guards";
import { apiError } from "@/lib/http/api-response";
import { logError } from "@/lib/logging/logger";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { pdfFileName } from "@/server/reports/overdue/model";
import { buildPersonReport, renderReport } from "@/server/reports/overdue/service";

// v1.100.0 (D-520): Super Admin → Security → General → "Send me a preview":
// the daily overdue report of any person, shown in the browser (format=html)
// or as its PDF (format=pdf). Super Admin only (checked here, on the server);
// nothing is sent to anyone and nothing goes in the run log. Audited.
export async function GET(request: NextRequest) {
  try {
    const session = await requireApiArea("superadmin");
    const raw = request.nextUrl.searchParams.get("userId") ?? "";
    const format = request.nextUrl.searchParams.get("format") === "pdf" ? "pdf" : "html";
    if (!/^\d{1,12}$/.test(raw)) return apiError("NOT_FOUND", "Not found.", 404);
    const userId = Number(raw);
    const { person, snapshot } = await buildPersonReport(userId);
    if (!person) return apiError("NOT_FOUND", "Not found.", 404);
    await recordAudit({ actorUserId: session.user.id, action: "OVERDUE_REPORT_PREVIEW", entityType: "USER", entityId: userId, sessionId: session.sessionId, metadata: { channel: format === "pdf" ? "PDF" : "BROWSER", items: snapshot?.total ?? 0 } });
    if (!snapshot) {
      return new Response(`${person.name} has nothing overdue now, so no report (no email, no PDF) would be sent.`, { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
    }
    if (format === "pdf") {
      const { pdf } = await renderReport(snapshot, true);
      return new Response(new Uint8Array(pdf!), {
        status: 200,
        headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${pdfFileName(snapshot)}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" },
      });
    }
    const { html } = await renderReport(snapshot, false, "/branding/ars-cms-logo-192.png");
    return new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        // The email's own markup only: no scripts; images from this site; links open outside.
        "Content-Security-Policy": "default-src 'none'; img-src 'self' https: data:; style-src 'unsafe-inline'; sandbox allow-popups allow-popups-to-escape-sandbox",
      },
    });
  } catch (error) {
    if ((error as Error)?.name !== "ForbiddenError") logError("overdue report preview failed", error);
    return apiError("NOT_FOUND", "Not found.", 404);
  }
}
