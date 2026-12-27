import type { NextRequest } from "next/server";
import { requireApiArea } from "@/server/authorization/guards";
import { assetActionActor } from "@/server/assets/context";
import { buildHandoverPdf, loadHandover } from "@/server/assets/handover-pdf";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { LIMITS, overLimit, tooManyResponse } from "@/server/security/limits";
import { apiError } from "@/lib/http/api-response";
import { logError } from "@/lib/logging/logger";

// v1.128.0 (spec §8): the handover document of one issue handover, as a PDF
// shown in the browser. Signed-in (requireApiArea) with IT Assets switched
// on; only the person it was issued to, IT Assets staff, or the person's
// managers in the reporting tree (server/assets/handover-pdf.ts
// mayViewHandover); anyone else, or an unknown number, gets the same 404.
// Rate-limited like the request summary PDF; every download audited.
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireApiArea("users", { change: false });
    if (await overLimit(`pdf:${session.user.id}`, LIMITS.pdf)) return tooManyResponse("Too many PDFs in a minute. Wait a minute and try again.");
    const actor = await assetActionActor(undefined, { change: false });
    if (!actor) return apiError("NOT_FOUND", "Not found.", 404);
    const { id } = await params;
    if (!/^\d{1,10}$/.test(id)) return apiError("NOT_FOUND", "Not found.", 404);
    const doc = await loadHandover(Number(id), actor);
    if (!doc) return apiError("NOT_FOUND", "Not found.", 404);
    const bytes = await buildHandoverPdf(doc, { generatedBy: actor.name });
    await recordAudit({ actorUserId: actor.id, action: "ASSET_HANDOVER_PDF_DOWNLOADED", entityType: "ASSET_HANDOVER", entityId: doc.id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { handoverNo: doc.handoverNo } });
    const filename = `${doc.handoverNo.replace(/[^A-Za-z0-9_-]/g, "_")}.pdf`;
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${filename}"`,
        "Content-Length": String(bytes.length),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        // No "sandbox" CSP here: browsers refuse to show a sandboxed PDF inline.
      },
    });
  } catch (error) {
    if ((error as Error)?.name !== "ForbiddenError") logError("handover pdf failed", error);
    return apiError("NOT_FOUND", "Not found.", 404);
  }
}
