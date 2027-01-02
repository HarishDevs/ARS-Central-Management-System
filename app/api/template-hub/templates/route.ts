import type { NextRequest } from "next/server";
import { apiSuccess } from "@/lib/http/api-response";
import { answer, fileFrom, notFound, publicTemplate, withViewer } from "@/server/template-hub/http";
import { listTemplates, uploadTemplate } from "@/server/template-hub/service";
import { parseFilter } from "@/server/template-hub/filters";

// v1.131.0 (Template Hub): GET lists the templates the person may see
// (search, filters, sort, page); POST uploads one (multipart: departmentId,
// name, description, category, file). Rights are checked by the service.
export async function GET(request: NextRequest) {
  return withViewer(false, async (viewer) => {
    const filter = parseFilter(request.nextUrl.searchParams);
    const page = await listTemplates(viewer, filter);
    if (!page) return notFound();
    return apiSuccess({ total: page.total, page: page.page, pages: page.pages, categories: page.categories, templates: page.rows.map(publicTemplate) });
  });
}

export async function POST(request: NextRequest) {
  return withViewer(true, async (viewer) => {
    const form = await request.formData().catch(() => null);
    if (!form) return answer({ ok: false, status: 400, message: "Send the form as multipart/form-data." });
    const result = await uploadTemplate(viewer, {
      departmentId: form.get("departmentId"),
      name: form.get("name"),
      description: form.get("description"),
      category: form.get("category"),
      file: await fileFrom(form),
    });
    return answer(result);
  });
}
