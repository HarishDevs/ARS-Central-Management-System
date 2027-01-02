import type { NextRequest } from "next/server";
import { idFrom, notFound, withViewer } from "@/server/template-hub/http";
import { recordDownload, templateBytes, templateFor } from "@/server/template-hub/service";
import { downloadName } from "@/server/template-hub/file-check";
import { downloadHeaders } from "@/server/attachments/files";
import { LIMITS, overLimit, tooManyResponse } from "@/server/security/limits";

// v1.131.0 (Template Hub): the original file, unchanged, as a download named
// "<template name>.<extension>". Only an active template the person may see;
// anything else (another department, deleted, purged, switch off) is 404.
// Every download is recorded (activity DOWNLOAD).
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withViewer(false, async (viewer) => {
    if (await overLimit(`download:${viewer.id}`, LIMITS.download)) return tooManyResponse();
    const id = idFrom((await params).id);
    const template = id ? await templateFor(viewer, id) : null;
    if (!template) return notFound();
    const bytes = await templateBytes(template);
    if (!bytes) return notFound();
    await recordDownload(viewer, template);
    return new Response(new Uint8Array(bytes), { status: 200, headers: downloadHeaders(downloadName(template.name, template.ext), template.contentType, bytes.length) });
  });
}
