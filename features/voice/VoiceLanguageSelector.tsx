"use client";

import { useId } from "react";
import { languageLabel, VOICE_LANGUAGES, type VoiceLanguage, type VoiceLanguageChoice } from "@/features/voice/languages";

// v1.129.0 (D-803): Automatic (from the browser's languages, best effort) or
// one of the seven languages; the choice is kept on the person's account.
export function VoiceLanguageSelector({ choice, automatic, onChange, compact = false }: { choice: VoiceLanguageChoice; automatic: VoiceLanguage | null; onChange: (choice: VoiceLanguageChoice) => void; compact?: boolean }) {
  const id = useId();
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <label htmlFor={id} className={compact ? "sr-only" : "text-caption text-ink-muted"}>
        Language
      </label>
      <select
        id={id}
        data-testid="voice-language"
        value={choice}
        onChange={(event) => onChange(event.target.value as VoiceLanguageChoice)}
        className="field-input field-compact min-w-0 max-w-[15rem] py-0 pl-2 pr-7 text-caption"
      >
        <option value="auto">{automatic ? `Automatic (${languageLabel(automatic)})` : "Automatic (choose one)"}</option>
        {VOICE_LANGUAGES.map((language) => (
          <option key={language.code} value={language.code}>
            {language.label}
          </option>
        ))}
      </select>
    </span>
  );
}
