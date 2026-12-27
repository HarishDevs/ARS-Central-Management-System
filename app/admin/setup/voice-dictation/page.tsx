import type { Metadata } from "next";
import { PageHeader } from "@/features/shell/PageHeader";
import { requireArea } from "@/server/authorization/guards";
import { getSettingValue } from "@/server/settings/values";
import { parsePrivacyMode, VOICE_SETTING_KEYS } from "@/features/voice/config";
import { VoiceDictationSettingsForm } from "@/features/admin/VoiceDictationSettingsForm";

export const metadata: Metadata = { title: "Voice dictation" };
export const dynamic = "force-dynamic";

// v1.129.0 (owner's spec, 27 Dec 2026; D-801, D-802): Global Voice Dictation's
// switches. The browser recognises speech; ARS-CMS stores no audio.
export default async function VoiceDictationSetupPage() {
  await requireArea("admin");
  const [enabled, privacy, excluded] = await Promise.all([getSettingValue(VOICE_SETTING_KEYS.enabled), getSettingValue(VOICE_SETTING_KEYS.privacy), getSettingValue(VOICE_SETTING_KEYS.excluded)]);
  return (
    <>
      <PageHeader title="Voice dictation" description="A microphone in text fields: people speak, and their browser turns it into text at the cursor. Choose whether speech may go to the browser's own speech service or must stay on the device." />
      <div className="max-w-form">
        <VoiceDictationSettingsForm enabled={enabled !== "OFF"} privacy={parsePrivacyMode(privacy)} excluded={excluded ?? ""} />
      </div>
    </>
  );
}
