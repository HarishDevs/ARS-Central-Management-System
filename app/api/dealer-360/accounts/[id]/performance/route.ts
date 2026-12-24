import { apiError, apiSuccess } from "@/lib/http/api-response";
import { requireApiArea } from "@/server/authorization/guards";
import { CODE_STATUS, getAccount } from "@/server/salesforce/dealer360";
import { parseSub } from "@/server/salesforce/dealer360-scope";

// v1.123.0 (D-728..D-732): one dealer's performance review figures, read live
// from Salesforce (GET only). `family=sales` (Dealer Targets, Dispatch Orders,
// Invoices) or `family=sss` (Secondary Orders, Site Leads): the last five
// financial years by month, summed in Salesforce. The same checks as the
// account: NONE = 403; OWN and another owner's account = 404; `fresh=1` =
// Refresh (5 s cooldown; counts toward the 30 a minute). Never KYC.
// v1.126.0 (D-754, D-758): `sub=self|all|<sub-account id>` (default self);
// sales = Target (Dealer Targets) vs Actual (invoices mapped to a target, Total
// Line Items Quantity); sss = secondary orders (required / converted MT) and
// site leads. Quantities only, no ₹.
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  let session;
  try {
    session = await requireApiArea("users", { change: false, page: "users.dealer360" });
  } catch {
    return apiError("FORBIDDEN", "You don't have access to this.", 403);
  }
  const { id } = await params;
  const url = new URL(request.url);
  const family = url.searchParams.get("family");
  if (family !== "sales" && family !== "sss") return apiError("VALIDATION_ERROR", "family must be sales or sss.", 400);
  const result = await getAccount({ ...session.user, sessionId: session.sessionId }, id, { fresh: url.searchParams.get("fresh") === "1", view: "yearly", sub: parseSub(url.searchParams.get("sub") ?? undefined) });
  if (!result.ok) return apiError(result.code, result.message, CODE_STATUS[result.code]);
  const { name, scope, performance, selection, fetchedAt, refresh } = result.value;
  return apiSuccess({ id, name, scope, family, sub: selection.sub, accounts: selection.ids, performance: performance?.[family], fetchedAt, ...(refresh ? { refresh } : {}) }, { headers: { "Cache-Control": "no-store" } });
}
