import type { NextRequest } from "next/server";
import { requireApiArea } from "@/server/authorization/guards";
import { findRichImage, readRichImage } from "@/server/richtext/images";
import { inlineHeaders } from "@/server/attachments/files";
import { LIMITS, overLimit, tooManyResponse } from "@/server/security/limits";
import { apiError } from "@/lib/http/api-response";
import { logError } from "@/lib/logging/logger";

// v1.114.0: a picture inside a long text. Signed-in people only; the address
// carries a 256-bit random token, so it can't be guessed. Served inline with
// the attachment headers (nosniff, its own sandboxed Content-Security-Policy,
// same-origin resource policy, no caching). Anything else: the same plain 404.
export async function GET(_request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  try {
    const session = await requireApiArea("users", { change: false });
    if (await overLimit(`download:${session.user.id}`, LIMITS.download)) return tooManyResponse();
    const { token } = await params;
    const row = await findRichImage(token);
    if (!row) return apiError("NOT_FOUND", "Not found.", 404);
    const bytes = await readRichImage(row);
    if (!bytes) return apiError("NOT_FOUND", "Not found.", 404);
    return new Response(new Uint8Array(bytes), { status: 200, headers: inlineHeaders("picture", row.contentType, bytes.length) });
  } catch (error) {
    if ((error as Error)?.name !== "ForbiddenError") logError("rich image read failed", error);
    return apiError("NOT_FOUND", "Not found.", 404);
  }
}
