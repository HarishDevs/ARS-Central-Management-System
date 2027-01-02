import { apiSuccess } from "@/lib/http/api-response";
import { withViewer } from "@/server/template-hub/http";
import { departmentsForViewer, totalTemplates } from "@/server/template-hub/service";

// v1.131.0 (Template Hub): the departments the person may browse, with active template counts.
export async function GET() {
  return withViewer(false, async (viewer) => apiSuccess({ total: await totalTemplates(viewer), departments: await departmentsForViewer(viewer) }));
}
