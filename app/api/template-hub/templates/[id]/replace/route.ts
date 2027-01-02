import type { NextRequest } from "next/server";
import { answer, fileFrom, idFrom, notFound, withViewer } from "@/server/template-hub/http";
import { replaceTemplateFile } from "@/server/template-hub/service";

// v1.131.0 (Template Hub, D-847): replace a template's file (multipart: file). Same record id.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withViewer(true, async (viewer) => {
    const id = idFrom((await params).id);
    if (!id) return notFound();
    const form = await request.formData().catch(() => null);
    if (!form) return answer({ ok: false, status: 400, message: "Send the file as multipart/form-data." });
    return answer(await replaceTemplateFile(viewer, id, await fileFrom(form)));
  });
}
