// v1.129.0 (D-801, D-802): voice dictation settings shared by the server
// (AppShell, Admin → Set-up → Voice dictation) and the browser. Stored as
// three rows of the existing settings registry (group VOICE,
// server/settings/definitions.ts); nothing about audio is ever stored.
export type VoicePrivacyMode = "AUTO" | "ON_DEVICE_ONLY";

export const VOICE_SETTING_KEYS = {
  enabled: "voice.enabled",
  privacy: "voice.privacy_mode",
  excluded: "voice.excluded_fields",
} as const;

// Per person (user_settings): the manual language and the first-use notice.
export const VOICE_LANGUAGE_SETTING = "voice.language";
export const VOICE_NOTICE_SETTING = "voice.notice_seen";

export interface VoiceClientConfig {
  privacy: VoicePrivacyMode;
  excluded: string[]; // extra field exclusions (CSS selectors or field names), central config
  language: string | null; // the person's saved choice (a language code or "auto")
  noticeSeen: boolean;
}

export const MAX_EXCLUSIONS = 50;
export const MAX_EXCLUSION_LENGTH = 200;
// A field name or a simple CSS selector (no braces, no "<", no quotes that could break out).
const SAFE_EXCLUSION = /^[\w\s#.\-[\]="':>~+*,()^$|]+$/;

export function parsePrivacyMode(value: string | null | undefined): VoicePrivacyMode {
  return value === "ON_DEVICE_ONLY" ? "ON_DEVICE_ONLY" : "AUTO";
}

export function parseExclusions(value: string | null | undefined): string[] {
  if (!value) return [];
  return [
    ...new Set(
      value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && line.length <= MAX_EXCLUSION_LENGTH && SAFE_EXCLUSION.test(line)),
    ),
  ].slice(0, MAX_EXCLUSIONS);
}

// Admin's list is checked line by line before it is saved: the bad lines, by number.
export function invalidExclusionLines(value: string): number[] {
  return value
    .split(/\r?\n/)
    .map((line, index) => ({ line: line.trim(), number: index + 1 }))
    .filter(({ line }) => line.length > 0 && (line.length > MAX_EXCLUSION_LENGTH || !SAFE_EXCLUSION.test(line)))
    .map(({ number }) => number);
}
