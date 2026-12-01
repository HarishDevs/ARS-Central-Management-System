"use server";

import { requireApiArea } from "@/server/authorization/guards";
import type { ActionResult } from "@/lib/http/action-result";
import { countRecentActions } from "@/lib/db/repositories/audit.repository";
import { logError } from "@/lib/logging/logger";
import { sendPreviewToSelf } from "@/server/reports/overdue/service";

const NOT_FOUND: ActionResult = { ok: false, message: "Not found." };

// v1.100.0 (D-520): "Send me a preview" of a person's daily overdue report.
// Super Admin only (checked here, on the server). It goes ONLY to the Super
// Admin's own address: never to the person, never with the manager in CC.
// At most 20 an hour; audited (OVERDUE_REPORT_PREVIEW).
export async function sendOverduePreviewAction(_previous: ActionResult | null, formData: FormData): Promise<ActionResult> {
  let session;
  try {
    session = await requireApiArea("superadmin");
  } catch {
    return NOT_FOUND;
  }
  const raw = String(formData.get("userId") ?? "");
  if (!/^\d{1,12}$/.test(raw)) return { ok: false, message: "Choose a person.", fieldErrors: { userId: "Choose a person." } };
  if ((await countRecentActions(session.user.id, "OVERDUE_REPORT_PREVIEW", 60).catch(() => 0)) >= 20) return { ok: false, message: "20 previews were made in the last hour. Please wait a little." };
  try {
    return await sendPreviewToSelf({ id: session.user.id, email: session.user.email, sessionId: session.sessionId }, Number(raw));
  } catch (error) {
    logError("sendOverduePreviewAction failed", error);
    return { ok: false, message: "Couldn't send the preview. Check Connections → Email, then try again." };
  }
}
