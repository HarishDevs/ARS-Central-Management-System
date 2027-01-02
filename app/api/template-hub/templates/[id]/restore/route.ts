import type { NextRequest } from "next/server";
import { answer, idFrom, notFound, withViewer } from "@/server/template-hub/http";
import { restoreTemplate } from "@/server/template-hub/service";

// v1.131.0 (Template Hub): bring a template back from the Recycle Bin.
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withViewer(true, async (viewer) => {
    const id = idFrom((await params).id);
    return id ? answer(await restoreTemplate(viewer, id)) : notFound();
  });
}
