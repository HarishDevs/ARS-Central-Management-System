"use server";

import { revalidatePath } from "next/cache";
import { getAdminActor } from "@/server/admin/actor";
import { saveSettingsGroup } from "@/server/settings/save";
import { VOICE_SETTING_KEYS } from "@/features/voice/config";
import { logError } from "@/lib/logging/logger";
import type { ActionResult } from "@/lib/http/action-result";

// v1.129.0 (D-801, D-802): save the voice dictation switches (IT Admin and
// Super Admin; page key admin.voice_dictation). The same settings registry,
// validation, history and audit as Super Admin's settings pages.
const NOT_FOUND: ActionResult = { ok: false, message: "Not found." };

export async function saveVoiceSettingsAction(_previous: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const actor = await getAdminActor("admin.voice_dictation");
  if (!actor) return NOT_FOUND;
  const inputs: Record<string, string | undefined> = {};
  for (const key of Object.values(VOICE_SETTING_KEYS)) {
    const value = formData.get(key);
    if (typeof value === "string") inputs[key] = value.replace(/\r\n?/g, "\n");
  }
  try {
    const result = await saveSettingsGroup("VOICE", inputs, new Set(), { userId: actor.id, sessionId: actor.sessionId, ipAddress: actor.ipAddress });
    if (Object.keys(result.errors).length > 0) return { ok: false, message: "Some values need attention.", fieldErrors: result.errors };
    revalidatePath("/", "layout");
    return { ok: true, message: result.changed.length ? "Saved. It applies from the next page each person opens." : "No changes to save." };
  } catch (error) {
    logError("saveVoiceSettingsAction failed", error);
    return { ok: false, message: "Couldn't save. Please try again." };
  }
}
