// v1.129.0 (owner's spec, 27 Dec 2026; D-803): the dictation languages.
// "Automatic" is a best-effort pick from the browser's own language list
// (navigator.languages), never an unrestricted detection of what is spoken;
// nothing is translated. A manual choice is remembered on the account
// (user_settings "voice.language").
export const VOICE_LANGUAGES = [
  { code: "en-IN", label: "English (India)" },
  { code: "en-US", label: "English (US)" },
  { code: "ta-IN", label: "Tamil" },
  { code: "hi-IN", label: "Hindi" },
  { code: "te-IN", label: "Telugu" },
  { code: "ml-IN", label: "Malayalam" },
  { code: "kn-IN", label: "Kannada" },
] as const;

export type VoiceLanguage = (typeof VOICE_LANGUAGES)[number]["code"];
export type VoiceLanguageChoice = "auto" | VoiceLanguage;

const CODES = new Set<string>(VOICE_LANGUAGES.map((language) => language.code));

export function isVoiceLanguage(value: unknown): value is VoiceLanguage {
  return typeof value === "string" && CODES.has(value);
}

export function parseLanguageChoice(value: unknown): VoiceLanguageChoice {
  return isVoiceLanguage(value) ? value : "auto";
}

export function languageLabel(code: VoiceLanguage): string {
  return VOICE_LANGUAGES.find((language) => language.code === code)?.label ?? code;
}

// The first of the browser's languages that ARS-CMS dictates in: an exact
// match first (en-IN), then the same language in another region (ta → ta-IN;
// any English but US English → en-IN). null when none fits: the selector is shown.
export function resolveAutoLanguage(browserLanguages: readonly string[]): VoiceLanguage | null {
  const wanted = browserLanguages.map((value) => value.trim()).filter(Boolean);
  for (const value of wanted) {
    const exact = VOICE_LANGUAGES.find((language) => language.code.toLowerCase() === value.toLowerCase());
    if (exact) return exact.code;
  }
  for (const value of wanted) {
    const [primary, region] = value.toLowerCase().split(/[-_]/);
    if (primary === "en") return region === "us" ? "en-US" : "en-IN";
    const sameLanguage = VOICE_LANGUAGES.find((language) => language.code.toLowerCase().startsWith(`${primary}-`));
    if (sameLanguage) return sameLanguage.code;
  }
  return null;
}

// The language a session uses: the person's manual choice, else Automatic.
export function effectiveLanguage(choice: VoiceLanguageChoice, browserLanguages: readonly string[]): VoiceLanguage | null {
  return choice === "auto" ? resolveAutoLanguage(browserLanguages) : choice;
}
