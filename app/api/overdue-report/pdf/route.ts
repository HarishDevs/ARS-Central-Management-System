import type { NextRequest } from "next/server";
import { requireApiArea } from "@/server/authorization/guards";
import { apiError } from "@/lib/http/api-response";
import { logError } from "@/lib/logging/logger";
import { LIMITS, overLimit, tooManyResponse } from "@/server/security/limits";
import { pdfFileName } from "@/server/reports/overdue/model";
import { buildPersonReport, buildTeamReport, mayViewReportOf, renderReport, renderTeamReportPdf } from "@/server/reports/overdue/service";
import { teamPdfFileName } from "@/server/reports/overdue/team";

// v1.100.0 (D-529): the PDF of the overdue report as it is now, for the
// person, or (?for=<id>) for the people the email copies (their reporting
// manager, their department's head). Anyone else: the same plain 404.
// ?scope=team (v1.110.0): the signed-in person's own team PDF only.
export async function GET(request: NextRequest) {
  try {
    const session = await requireApiArea("users");
    if (await overLimit(`pdf:${session.user.id}`, LIMITS.pdf)) return tooManyResponse("Too many PDFs in a minute. Wait a minute and try again.");
    // v1.110.0 (D-641): ?scope=team = the viewer's own team PDF, as the WhatsApp team summary:
    // their own "Team reports cover" setting (D-664); &team=direct or &team=whole picks the other, as the page's toggle.
    if (request.nextUrl.searchParams.get("scope") === "team") {
      const asked = request.nextUrl.searchParams.get("team");
      const { team } = await buildTeamReport(session.user.id, new Date(), asked === "whole" ? "WHOLE_TEAM" : asked === "direct" ? "DIRECT" : undefined);
      if (!team) return apiError("NOT_FOUND", "Nobody in your team has anything overdue.", 404);
      return pdfResponse(await renderTeamReportPdf(team), teamPdfFileName(team));
    }
    const raw = request.nextUrl.searchParams.get("for");
    if (raw !== null && !/^\d{1,12}$/.test(raw)) return apiError("NOT_FOUND", "Not found.", 404);
    const forId = raw === null ? session.user.id : Number(raw);
    if (!(await mayViewReportOf(session.user.id, forId))) return apiError("NOT_FOUND", "Not found.", 404);
    const { snapshot } = await buildPersonReport(forId);
    if (!snapshot) return apiError("NOT_FOUND", "Nothing is overdue.", 404);
    const { pdf } = await renderReport(snapshot, true);
    return pdfResponse(pdf!, pdfFileName(snapshot));
  } catch (error) {
    if ((error as Error)?.name !== "ForbiddenError") logError("overdue report pdf failed", error);
    return apiError("NOT_FOUND", "Not found.", 404);
  }
}

function pdfResponse(bytes: Uint8Array, filename: string): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
      "Content-Length": String(bytes.length),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
