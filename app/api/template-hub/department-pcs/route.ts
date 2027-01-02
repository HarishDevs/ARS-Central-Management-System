import type { NextRequest } from "next/server";
import { apiSuccess } from "@/lib/http/api-response";
import { answer, notFound, withViewer } from "@/server/template-hub/http";
import { listPcs, savePc } from "@/server/template-hub/pcs";

// v1.131.0 (Template Hub, D-849): the Department PCs. GET lists them; POST
// (JSON: userId, departmentId, canUpload, canReplace, canDelete, canRestore,
// active) adds or changes one. Admins (IT team) and the Super Admin only.
export async function GET() {
  return withViewer(false, async (viewer) => {
    const rows = await listPcs(viewer);
    return rows ? apiSuccess({ pcs: rows }) : notFound();
  });
}

export async function POST(request: NextRequest) {
  return withViewer(true, async (viewer) => {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") return answer({ ok: false, status: 400, message: "Send the Department PC as JSON." });
    const flag = (key: string) => body[key] === true || body[key] === "true" || body[key] === "on";
    return answer(await savePc(viewer, { userId: body.userId, departmentId: body.departmentId, canUpload: flag("canUpload"), canReplace: flag("canReplace"), canDelete: flag("canDelete"), canRestore: flag("canRestore"), active: body.active === undefined ? true : flag("active") }));
  });
}
