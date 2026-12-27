import "server-only";
import { getSettingValue } from "@/server/settings/values";
import { getUserSetting } from "@/lib/db/repositories/user-settings.repository";
import { parseExclusions, parsePrivacyMode, VOICE_LANGUAGE_SETTING, VOICE_NOTICE_SETTING, VOICE_SETTING_KEYS, type VoiceClientConfig } from "@/features/voice/config";

// v1.129.0 (D-801..D-803, D-808): what the browser needs to offer voice
// dictation to this person, or null when Admin has it switched off (then no
// microphone and no dictation code anywhere). Read on every page load, so a
// change applies on the next page.
export async function loadVoiceConfig(userId: number): Promise<VoiceClientConfig | null> {
  const [enabled, privacy, excluded, language, notice] = await Promise.all([
    getSettingValue(VOICE_SETTING_KEYS.enabled),
    getSettingValue(VOICE_SETTING_KEYS.privacy),
    getSettingValue(VOICE_SETTING_KEYS.excluded),
    getUserSetting(userId, VOICE_LANGUAGE_SETTING).catch(() => null),
    getUserSetting(userId, VOICE_NOTICE_SETTING).catch(() => null),
  ]);
  if (enabled === "OFF") return null;
  return { privacy: parsePrivacyMode(privacy), excluded: parseExclusions(excluded), language: language ?? null, noticeSeen: Boolean(notice) };
}
