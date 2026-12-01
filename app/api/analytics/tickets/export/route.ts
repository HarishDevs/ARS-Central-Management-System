import type { NextRequest } from "next/server";
import { requireApiArea } from "@/server/authorization/guards";
import { handleAnalyticsExport } from "@/server/analytics/core/export";
import { MODULE_EXPORTERS } from "@/server/analytics/modules/exporters";

// v1.99.0 (D-515) → v1.101.0 (D-541): the Ticket Analytics export keeps this
// address (links, bookmarks, the v1.99.0 tests). Since v1.101.0 it is the
// shared Analytics export handler for the tickets module (the same gate,
// scope, filters, permission, rate limit, 5,000-row cap and audit entry).
export async function GET(request: NextRequest) {
  // Signed in, with the Analytics page (users.analytics); otherwise a plain 404.
  const session = await requireApiArea("users", { change: false, page: "users.analytics" }).catch(() => null);
  return handleAnalyticsExport(request, "tickets", MODULE_EXPORTERS, session);
}
