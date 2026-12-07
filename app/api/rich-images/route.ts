import type { NextRequest } from "next/server";
import { requireApiArea } from "@/server/authorization/guards";
import { saveRichImage } from "@/server/richtext/images";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { LIMITS, overLimit, tooManyResponse } from "@/server/security/limits";
import { apiError, apiSuccess } from "@/lib/http/api-response";
import { logError } from "@/lib/logging/logger";

// v1.114.0: a picture for a long text (the editor's Picture button or a
// pasted picture). Signed in; same-site only (the middleware refuses a
// cross-site POST); rate-limited; PNG / JPG / WEBP up to 5 MB, checked by
// its bytes. Answers the picture's address (/api/rich-images/<token>).
export async function POST(request: NextRequest) {
  try {
    const session = await requireApiArea("users");
    if (await overLimit(`rich-image:${session.user.id}`, LIMITS.quick)) return tooManyResponse();
    const form = await request.formData().catch(() => null);
    const file = form?.get("file");
    if (!file || typeof file !== "object" || !("arrayBuffer" in file) || file.size === 0) return apiError("INVALID", "Choose a picture.", 400);
    const saved = await saveRichImage(file as File, session.user.id);
    if (!saved.ok) return apiError("INVALID", saved.message, 400);
    await recordAudit({ actorUserId: session.user.id, action: "RICH_IMAGE_UPLOADED", entityType: "USER", entityId: session.user.id, sessionId: session.sessionId, metadata: { size: (file as File).size } });
    return apiSuccess({ src: saved.src }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if ((error as Error)?.name === "ForbiddenError") return apiError("NOT_FOUND", "Not found.", 404);
    logError("rich image upload failed", error);
    return apiError("SERVER_ERROR", "The picture could not be added.", 500);
  }
}
