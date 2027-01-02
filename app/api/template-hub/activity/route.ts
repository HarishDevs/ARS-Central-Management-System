import type { NextRequest } from "next/server";
import { apiSuccess } from "@/lib/http/api-response";
import { notFound, withViewer } from "@/server/template-hub/http";
import { listActivity } from "@/server/template-hub/service";
import { ACTIVITY_ACTIONS, type ActivityAction } from "@/server/template-hub/rules";

// v1.131.0 (Template Hub): the activity (Admins and Super Admin: all; a Department PC: their departments; others 404).
export async function GET(request: NextRequest) {
  return withViewer(false, async (viewer) => {
    const params = request.nextUrl.searchParams;
    const action = (ACTIVITY_ACTIONS as readonly string[]).includes(params.get("action") ?? "") ? (params.get("action") as ActivityAction) : null;
    const department = /^\d{1,10}$/.test(params.get("department") ?? "") ? Number(params.get("department")) : null;
    const page = await listActivity(viewer, { action, departmentId: department, page: Number(params.get("page") ?? 1) || 1 });
    return page ? apiSuccess(page) : notFound();
  });
}
