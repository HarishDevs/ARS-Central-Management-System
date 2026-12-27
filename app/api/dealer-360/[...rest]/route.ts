import { NextResponse } from "next/server";
import { apiError } from "@/lib/http/api-response";
import { requireApiArea } from "@/server/authorization/guards";

// v1.130.0 (D-820, D-821): Dealer 360 retired. Its old API addresses answer
// 410 Gone for any method, after the usual session and user-area check.
export const dynamic = "force-dynamic";

async function retired(): Promise<NextResponse> {
  try {
    await requireApiArea("users", { change: false, page: "users.dealer360_retired" });
  } catch {
    return apiError("FORBIDDEN", "You don't have access to this.", 403);
  }
  return NextResponse.json({ ok: false, message: "Dealer 360 has been retired." }, { status: 410, headers: { "Cache-Control": "no-store" } });
}

export const GET = retired;
export const HEAD = retired;
export const POST = retired;
export const PUT = retired;
export const PATCH = retired;
export const DELETE = retired;
