import "server-only";
import type { NextRequest } from "next/server";
import { requireApiArea } from "@/server/authorization/guards";
import { canExport, featureOn } from "@/server/settings/features";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { toCsv } from "@/server/import/csv";
import { CONTENT_TYPE, exportReport, fileName, type ExportFormat } from "@/server/reports/export";
import type { Cell, Column } from "@/server/reports/catalogue";
import { overLimit, tooManyResponse } from "@/server/security/limits";
import { apiError } from "@/lib/http/api-response";
import { logError } from "@/lib/logging/logger";
import type { Viewer } from "@/server/analytics/scope";
import { isModuleKey, type ModuleKey } from "@/server/analytics/core/registry";

// v1.101.0 (D-541; Stage 1 audit §4.1 / §6): the one export route of the shared
// Analytics foundation, GET /api/analytics/<module>/export?kind=…&format=csv|xlsx
// plus the page's own address. Every module export goes through the same gate,
// in this order, exactly as v1.99.0's ticket export did:
//  1. signed in, with the Analytics page (requireApiArea, page users.analytics);
//  2. a module that exports, a known kind, the analytics feature on, and the
//     module's own check (e.g. the Ticketing module);
//  3. the Can export permission (403 otherwise);
//  4. the export rate limit, 20 a minute per person (report-export:<id>);
//  5. the module's loader, which re-resolves the scope on the server from the
//     scopes the person has (a hand-edited link can't widen it) and validates
//     every filter through the module's spec;
//  6. at most 5,000 rows, the file says when it was cut;
//  7. an ANALYTICS_EXPORTED audit entry.
// The old /api/analytics/tickets/export address calls the same handler.
// (Step 1 is requireApiArea in each route file; see analyticsExportSession.)
export const EXPORT_MAX_ROWS = 5000;

export interface ExportFile {
  title: string;
  columns: Column[];
  rows: Cell[][];
  truncated: boolean;
  scopeLabel: string;
  scopeKind: string;
  periodLabel: string;
  period: { from: string; to: string };
  fileBase: string;
  auditKey: string;
  auditExtra?: Record<string, unknown>;
}

export interface ModuleExporter {
  kinds: readonly string[];
  allowed: (user: { roles: readonly string[]; modules: readonly string[] }) => boolean;
  heading: string; // the file's first line
  build: (viewer: Viewer, raw: Record<string, string | undefined>, kind: string) => Promise<ExportFile>;
}

// Step 1 runs in each route file (the route inventory test, SEC-02, reads it
// there): `analyticsExportSession()` is requireApiArea("users", page users.analytics).
export async function analyticsExportSession() {
  try {
    return await requireApiArea("users", { change: false, page: "users.analytics" });
  } catch {
    return null;
  }
}

export async function handleAnalyticsExport(request: NextRequest, module: string, exporters: Partial<Record<ModuleKey, ModuleExporter>>, session: Awaited<ReturnType<typeof analyticsExportSession>>): Promise<Response> {
  const raw = Object.fromEntries(request.nextUrl.searchParams) as Record<string, string | undefined>;
  if (!session) return apiError("NOT_FOUND", "Not found.", 404);
  const exporter = isModuleKey(module) ? exporters[module] : undefined;
  const kind = exporter?.kinds.find((item) => item === raw.kind);
  const format: ExportFormat = raw.format === "xlsx" ? "xlsx" : "csv";
  if (!exporter || !kind || !(await featureOn("analytics", session.user)) || !exporter.allowed(session.user)) return apiError("NOT_FOUND", "Not found.", 404);
  if (!(await canExport(session.user))) return apiError("FORBIDDEN", "Downloads are limited to people with the Can export permission. Ask IT.", 403);
  if (await overLimit(`report-export:${session.user.id}`, 20)) return tooManyResponse("Too many downloads. Wait a minute and try again.");
  try {
    const viewer = { id: session.user.id, roles: session.user.roles };
    const built = await exporter.build(viewer, raw, kind);
    return await exportResponse(built, format, exporter.heading, session);
  } catch (error) {
    logError(`${module} analytics export failed`, error);
    return apiError("SYSTEM_ERROR", "The export failed. Try again, or tell IT the reference below.", 500);
  }
}

// v1.107.0 (D-619): the file, its audit entry and the download response, shared
// by the Analytics module exports and the Admin Intelligence exports (the same
// heading lines, 5,000-row note, ANALYTICS_EXPORTED entry and headers).
export async function exportResponse(built: ExportFile, format: ExportFormat, heading: string, session: { user: { id: number; name: string }; sessionId: string | number | null }): Promise<Response> {
  const now = new Date();
  const meta = { title: built.title, scopeLabel: built.scopeLabel, periodLabel: built.periodLabel, generatedAt: now, generatedBy: session.user.name };
  const file = await exportReport(format, { columns: built.columns, rows: built.rows, truncated: built.truncated }, meta);
  const body =
    typeof file === "string"
      ? `${toCsv([heading], [[built.title], [`Scope: ${built.scopeLabel}`], [`Period: ${built.periodLabel}`], [`Generated: ${now.toISOString()} by ${session.user.name}`], ...(built.truncated ? [[`Only the first ${EXPORT_MAX_ROWS} rows; narrow the filters for the rest.`]] : []), ["Definitions: Analytics → How these are worked out."]])}
${file.replace(/^﻿/, "")}`
      : file;
  await recordAudit({ actorUserId: session.user.id, action: "ANALYTICS_EXPORTED", entityType: "REPORT", entityId: built.auditKey, sessionId: session.sessionId as never, metadata: { scope: built.scopeKind, from: built.period.from, to: built.period.to, rows: built.rows.length, format, ...built.auditExtra } });
  return new Response(typeof body === "string" ? body : Buffer.from(body), {
    status: 200,
    headers: {
      "Content-Type": CONTENT_TYPE[format],
      "Content-Disposition": `attachment; filename="${fileName(built.fileBase, format, now)}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
