import type { NextRequest } from "next/server";
import { handleAnalyticsExport } from "@/server/analytics/core/export";
import { MODULE_EXPORTERS } from "@/server/analytics/modules/exporters";

// v1.101.0 (D-541): the shared Analytics export route, one per module
// (/api/analytics/tickets/export, …). Gate, scope, filters, permission, rate
// limit, row cap and audit: server/analytics/core/export.ts.
export async function GET(request: NextRequest, { params }: { params: Promise<{ module: string }> }) {
  return handleAnalyticsExport(request, (await params).module, MODULE_EXPORTERS);
}
