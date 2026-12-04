import type { NextRequest } from "next/server";
import { requireApiArea } from "@/server/authorization/guards";
import { canExport, featureOn } from "@/server/settings/features";
import { resolveScope } from "@/server/analytics/scope";
import { apiError } from "@/lib/http/api-response";

// v1.12.0 (Analytics Center brief §14) → v1.109.0 (D-632; TD-075 closed): the
// Analytics Center's own CSV address. Every kind now lives on the shared export
// route (/api/analytics/<module>/export, CSV or Excel, one gate: Can export, 20
// a minute, the scope re-resolved on the server, the ANALYTICS_EXPORTED audit
// entry), so this address only answers old links and bookmarks with a 308:
//  - employees, departments (v1.105.0, D-581) → People & Departments' export,
//    with the scope, period, comparison, search and sort kept (the old sort
//    values map to the same columns). A Department link from someone without
//    My department(s) / Whole organisation stays a 404, as before;
//  - monthly (the Trends board's "24 months as CSV") → Trends & Forecasts'
//    monthly history over 24 months, CSV, with the scope kept.
// It still checks sign-in, the analytics feature and Can export first, so an
// old link answers exactly as before for someone who may not download.
const KINDS = ["employees", "departments", "monthly"] as const;

// A relative Location: behind the host's proxy the request's own origin can be an internal address.
function moved(path: string, params: URLSearchParams): Response {
  return new Response(null, { status: 308, headers: { Location: `${path}?${params.toString()}`, "Cache-Control": "private, no-store" } });
}

function movedToPeople(query: Record<string, string | undefined>): Response {
  const params = new URLSearchParams();
  for (const key of ["scope", "period", "from", "to", "compare", "q", "sort", "dir"] as const) if (query[key]) params.set(key, query[key]!);
  params.set("kind", query.kind === "departments" ? "departments" : "employees");
  params.set("format", "csv");
  return moved("/api/analytics/people/export", params);
}

function movedToTrends(query: Record<string, string | undefined>): Response {
  const params = new URLSearchParams();
  if (query.scope) params.set("scope", query.scope);
  params.set("kind", "monthly");
  params.set("months", "24");
  params.set("format", "csv");
  return moved("/api/analytics/trends/export", params);
}

export async function GET(request: NextRequest) {
  const query = Object.fromEntries(request.nextUrl.searchParams) as Record<string, string | undefined>;
  const admin = query.base === "admin";
  let session;
  try {
    session = await requireApiArea(admin ? "admin" : "users", { change: false, page: admin ? "admin.analytics" : "users.analytics" });
  } catch {
    return apiError("NOT_FOUND", "Not found.", 404);
  }
  const kind = KINDS.find((item) => item === query.kind);
  if (!kind || !(await featureOn("analytics", session.user))) return apiError("NOT_FOUND", "Not found.", 404);
  if (!(await canExport(session.user))) return apiError("FORBIDDEN", "Downloads are limited to people with the Can export permission. Ask IT.", 403);
  const scoped = { ...query, scope: query.scope ?? (admin ? "ORGANISATION" : undefined) };
  if (kind === "monthly") return movedToTrends(scoped);
  if (kind === "departments") {
    const { scope } = await resolveScope(scoped.scope, { id: session.user.id, roles: session.user.roles });
    if (scope.kind !== "ORGANISATION" && scope.kind !== "DEPARTMENT") return apiError("NOT_FOUND", "Not found.", 404);
  }
  return movedToPeople(scoped);
}
