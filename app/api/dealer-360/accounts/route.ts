import type { NextRequest } from "next/server";
import { apiError, apiSuccess } from "@/lib/http/api-response";
import { requireApiArea } from "@/server/authorization/guards";
import { CODE_STATUS, listAccounts } from "@/server/salesforce/dealer360";
import { parseListQuery } from "@/server/salesforce/dealer360-soql";

// v1.120.0 (D-707..D-713): Dealer 360's account list, read live from Salesforce
// (GET only; read-only). Session, user area and the page rule first, then the
// person's Salesforce scope on the server: NONE = 403. ?q= &category= &status=
// &region= &page= are validated; nobody sends SOQL.
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  let session;
  try {
    session = await requireApiArea("users", { change: false, page: "users.dealer360" });
  } catch {
    return apiError("FORBIDDEN", "You don't have access to this.", 403);
  }
  const input = parseListQuery(Object.fromEntries(request.nextUrl.searchParams.entries()));
  // v1.121.0 (D-719): ?fresh=1 = Refresh (skips the cache; 5 s cooldown; counts toward the 30 a minute).
  const result = await listAccounts(session.user, input, { fresh: request.nextUrl.searchParams.get("fresh") === "1" });
  if (!result.ok) return apiError(result.code, result.message, CODE_STATUS[result.code]);
  return apiSuccess(result.value, { headers: { "Cache-Control": "no-store" } });
}
