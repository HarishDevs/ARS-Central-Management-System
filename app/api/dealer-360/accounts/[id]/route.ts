import { apiError, apiSuccess } from "@/lib/http/api-response";
import { requireApiArea } from "@/server/authorization/guards";
import { CODE_STATUS, getAccount, parseView } from "@/server/salesforce/dealer360";
import { parseSub } from "@/server/salesforce/dealer360-scope";

// v1.120.0 (D-707..D-713): one account's sections, read live from Salesforce
// (GET only). NONE scope = 403; OWN scope and an account owned by someone
// else = 404 (never confirms it exists). Customer KYC is never in the answer.
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  let session;
  try {
    session = await requireApiArea("users", { change: false, page: "users.dealer360" });
  } catch {
    return apiError("FORBIDDEN", "You don't have access to this.", 403);
  }
  const { id } = await params;
  // v1.121.0 (D-719): ?fresh=1 = Refresh (skips the cache; 5 s cooldown; counts toward the 30 a minute).
  // v1.126.0 (D-754, D-763): ?view= (a tab), ?sub= (Self / All / a sub-account) and the list tabs' filters (fy, from, to, status, sstatus, exec, mde, site, q, p, lead, order).
  const url = new URL(request.url);
  const query = Object.fromEntries(url.searchParams.entries());
  const result = await getAccount({ ...session.user, sessionId: session.sessionId }, id, { fresh: query.fresh === "1", view: parseView(query.view), sub: parseSub(query.sub), params: query });
  if (!result.ok) return apiError(result.code, result.message, CODE_STATUS[result.code]);
  return apiSuccess(result.value, { headers: { "Cache-Control": "no-store" } });
}
