import type { NextRequest } from "next/server";
import { answer, idFrom, notFound, withViewer } from "@/server/template-hub/http";
import { permanentlyDeleteTemplate } from "@/server/template-hub/service";

// v1.131.0 (Template Hub): delete a template in the Recycle Bin for good (Super Admin only).
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withViewer(true, async (viewer) => {
    const id = idFrom((await params).id);
    return id ? answer(await permanentlyDeleteTemplate(viewer, id)) : notFound();
  });
}
