import type { NextRequest } from "next/server";
import { requireApiArea } from "@/server/authorization/guards";
import { handleAdminExport } from "@/server/analytics/modules/admin/export";
import { adminTab, isAdminTab } from "@/server/analytics/modules/admin/spec";

// v1.107.0 (D-619): CSV / Excel of an Admin Intelligence tab
// (/api/admin/insights/<tab>/export?kind=…&format=csv|xlsx plus the page's own
// address). The Admin area and the tab's own page-access key first (a plain 404
// otherwise); Can export, the rate limit, the loader, the 5,000-row cap and the
// audit entry follow in server/analytics/modules/admin/export.ts.
export async function GET(request: NextRequest, { params }: { params: Promise<{ tab: string }> }) {
  const { tab } = await params;
  const session = isAdminTab(tab) ? await requireApiArea("admin", { change: false, page: adminTab(tab).pageKey }).catch(() => null) : null;
  return handleAdminExport(request, tab, session);
}
