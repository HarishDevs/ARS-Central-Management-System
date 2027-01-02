import type { NextRequest } from "next/server";
import { apiSuccess } from "@/lib/http/api-response";
import { answer, idFrom, notFound, publicTemplate, withViewer } from "@/server/template-hub/http";
import { deleteTemplate, templateFor, updateTemplateDetails } from "@/server/template-hub/service";

// v1.131.0 (Template Hub): one template. GET its details; PATCH (JSON: name,
// description, category) edits them; DELETE moves it to the Recycle Bin.
type Params = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, { params }: Params) {
  return withViewer(false, async (viewer) => {
    const id = idFrom((await params).id);
    const template = id ? await templateFor(viewer, id) : null;
    return template ? apiSuccess({ template: publicTemplate(template) }) : notFound();
  });
}

export async function PATCH(request: NextRequest, { params }: Params) {
  return withViewer(true, async (viewer) => {
    const id = idFrom((await params).id);
    if (!id) return notFound();
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") return answer({ ok: false, status: 400, message: "Send the details as JSON." });
    return answer(await updateTemplateDetails(viewer, id, { name: body.name, description: body.description, category: body.category }));
  });
}

export async function DELETE(_request: NextRequest, { params }: Params) {
  return withViewer(true, async (viewer) => {
    const id = idFrom((await params).id);
    return id ? answer(await deleteTemplate(viewer, id)) : notFound();
  });
}
