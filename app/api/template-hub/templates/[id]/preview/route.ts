import type { NextRequest } from "next/server";
import { idFrom, notFound, withViewer } from "@/server/template-hub/http";
import { templateBytes, templateFor } from "@/server/template-hub/service";
import { downloadName } from "@/server/template-hub/file-check";
import { inlineHeaders } from "@/server/attachments/files";
import { LIMITS, overLimit, tooManyResponse } from "@/server/security/limits";

// v1.131.0 (Template Hub, D-851): a PDF template shown inline in the
// browser's own PDF viewer (pages, zoom, full screen), opened in a new tab:
// Content-Disposition inline, the PDF type, nosniff, no caching, and a CSP
// that lets nothing but the viewer run. Word files are previewed on the
// template's page instead (server-rendered HTML), so this answers 404 for them.
// The address has no "inline" parameter (GoDaddy's edge blocks those, D-693).
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withViewer(false, async (viewer) => {
    if (await overLimit(`download:${viewer.id}`, LIMITS.download)) return tooManyResponse();
    const id = idFrom((await params).id);
    const template = id ? await templateFor(viewer, id) : null;
    if (!template || template.ext !== "pdf") return notFound();
    const bytes = await templateBytes(template);
    if (!bytes) return notFound();
    return new Response(new Uint8Array(bytes), { status: 200, headers: inlineHeaders(downloadName(template.name, template.ext), "application/pdf", bytes.length) });
  });
}
