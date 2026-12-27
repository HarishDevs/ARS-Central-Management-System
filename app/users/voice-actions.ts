"use server";

import { requireApiArea } from "@/server/authorization/guards";
import { setUserSetting } from "@/lib/db/repositories/user-settings.repository";
import { VOICE_LANGUAGE_SETTING, VOICE_NOTICE_SETTING } from "@/features/voice/config";
import { parseLanguageChoice } from "@/features/voice/languages";
import { logError } from "@/lib/logging/logger";
import type { ActionResult } from "@/lib/http/action-result";

// v1.129.0 (D-803, D-808): the person's own dictation choices, on their
// account so they follow them to another device: the language ("auto" or a
// code from the list) and that they have read the speech-service notice.
// Nothing spoken, and no audio, ever reaches these actions.
const NOT_FOUND: ActionResult = { ok: false, message: "Not found." };

export async function saveVoiceLanguageAction(language: string): Promise<ActionResult> {
  let session;
  try {
    session = await requireApiArea("users");
  } catch {
    return NOT_FOUND;
  }
  const choice = parseLanguageChoice(language);
  if (choice !== language) return { ok: false, message: "Choose a language from the list." };
  try {
    await setUserSetting(session.user.id, VOICE_LANGUAGE_SETTING, choice);
    return { ok: true, message: "Saved.", data: { language: choice } };
  } catch (error) {
    logError("saveVoiceLanguageAction failed", error);
    return { ok: false, message: "Couldn't save. Please try again." };
  }
}

export async function acknowledgeVoiceNoticeAction(): Promise<ActionResult> {
  let session;
  try {
    session = await requireApiArea("users");
  } catch {
    return NOT_FOUND;
  }
  try {
    await setUserSetting(session.user.id, VOICE_NOTICE_SETTING, new Date().toISOString());
    return { ok: true, message: "Saved." };
  } catch (error) {
    logError("acknowledgeVoiceNoticeAction failed", error);
    return { ok: false, message: "Couldn't save. Please try again." };
  }
}
