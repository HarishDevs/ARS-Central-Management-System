import type { NextRequest } from "next/server";
import { requireApiArea } from "@/server/authorization/guards";
import { canExport, featureOn } from "@/server/settings/features";
import { resolveScope } from "@/server/analytics/scope";
import { indiaToday, resolvePeriod } from "@/server/analytics/periods";
import { monthlyActivity } from "@/lib/db/repositories/analytics-center.repository";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { CSV_MIME, toCsv } from "@/server/import/csv";
import { overLimit, tooManyResponse } from "@/server/security/limits";
import { apiError } from "@/lib/http/api-response";
import { logError } from "@/lib/logging/logger";

// v1.12.0 (Analytics Center brief §14): CSV of a board's summary table, with
// the same scope, period and filters as the page (the scope is resolved on
// the server, so a hand-edited link can't widen it), the reporting period,
// the scope and the generation time at the top, and the metric dictionary
// named for definitions. Rate-limited and audited.
const KINDS = ["employees", "departments", "monthly"] as const;

// v1.105.0 (D-581, TD-075 for employees / departments): the Employee and
// Department CSVs moved to People & Departments' shared export route
// (/api/analytics/people/export?kind=employees|departments, CSV or Excel, the
// same gate). An old link redirects there with its scope, period, comparison,
// search and sort (the old sort values map to the same columns). A Department
// link from someone without My department(s) / Whole organisation stays a 404,
// as before. Only kind=monthly (Trends) is still answered here until v1.106.
function movedToPeople(query: Record<string, string | undefined>): Response {
  // A relative Location: behind the host's proxy the request's own origin can be an internal address.
  const params = new URLSearchParams();
  for (const key of ["scope", "period", "from", "to", "compare", "q", "sort", "dir"] as const) if (query[key]) params.set(key, query[key]!);
  params.set("kind", query.kind === "departments" ? "departments" : "employees");
  params.set("format", "csv");
  return new Response(null, { status: 308, headers: { Location: `/api/analytics/people/export?${params.toString()}`, "Cache-Control": "private, no-store" } });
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
  if (kind === "employees" || kind === "departments") {
    if (kind === "departments") {
      const { scope } = await resolveScope(query.scope ?? (admin ? "ORGANISATION" : undefined), { id: session.user.id, roles: session.user.roles });
      if (scope.kind !== "ORGANISATION" && scope.kind !== "DEPARTMENT") return apiError("NOT_FOUND", "Not found.", 404);
    }
    return movedToPeople({ ...query, scope: query.scope ?? (admin ? "ORGANISATION" : undefined) });
  }
  if (await overLimit(`report-export:${session.user.id}`, 20)) return tooManyResponse("Too many downloads. Wait a minute and try again.");
  try {
    const viewer = { id: session.user.id, roles: session.user.roles };
    const { scope } = await resolveScope(query.scope ?? (admin ? "ORGANISATION" : undefined), viewer);
    const now = new Date();
    const today = indiaToday(now);
    const period = resolvePeriod({ key: query.period, from: query.from, to: query.to }, today);
    const result = await monthlyActivity(scope, viewer, today, 24);
    const header = ["Month", "Requests raised", "Requests completed", "Tasks created", "Tasks completed", "Information published", "Acknowledgements"];
    const rows: (string | number | null)[][] = result.map((row) => [row.month, row.requestsRaised, row.requestsClosed, row.tasksCreated, row.tasksCompleted, row.infoPublished, row.acknowledgements]);
    const intro = toCsv(["ARS CMS analytics export"], [
      [`Board: ${kind}`],
      [`Scope: ${scope.label}`],
      ["Period: last 24 months (India time)"],
      [`Generated: ${now.toISOString()} by ${session.user.name}`],
      ["Definitions: Analytics → How these are worked out (docs/ANALYTICS_METRIC_DICTIONARY.md). Approvals, tasks and information are separate measures, never combined."],
    ]);
    const body = `${intro}\r\n${toCsv(header, rows).replace(/^﻿/, "")}`;
    await recordAudit({ actorUserId: session.user.id, action: "ANALYTICS_EXPORTED", entityType: "REPORT", entityId: `analytics:${kind}`, sessionId: session.sessionId, metadata: { scope: scope.kind, from: period.from, to: period.to, rows: rows.length } });
    return new Response(body, {
      status: 200,
      headers: {
        "Content-Type": CSV_MIME,
        "Content-Disposition": `attachment; filename="ars-analytics-${kind}-${today}.csv"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    logError("analytics export failed", error);
    return apiError("SYSTEM_ERROR", "The export failed. Try again, or tell IT the reference below.", 500);
  }
}
