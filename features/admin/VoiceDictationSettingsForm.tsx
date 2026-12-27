"use client";

import { useState } from "react";
import { saveVoiceSettingsAction } from "@/app/admin/setup/voice-dictation/actions";
import { FieldError, ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";
import { Field, RadioGroup, Switch } from "@/features/ui/Field";
import { UnsavedGuard } from "@/features/ui/UnsavedGuard";
import type { VoicePrivacyMode } from "@/features/voice/config";

// v1.129.0 (D-801, D-802): Admin → Set-up → Voice dictation. One switch for
// the whole app, where speech may be recognised, and fields to leave out.
export function VoiceDictationSettingsForm({ enabled, privacy, excluded }: { enabled: boolean; privacy: VoicePrivacyMode; excluded: string }) {
  const { result, pending, onSubmit } = useActionForm(saveVoiceSettingsAction);
  const [on, setOn] = useState(enabled);
  return (
    <form onSubmit={onSubmit} className="card divide-y divide-line" data-testid="voice-settings">
      <UnsavedGuard />
      <input type="hidden" name="voice.enabled" value={on ? "ON" : "OFF"} />
      <section className="space-y-2 px-5 py-4">
        <h2 className="font-semibold">Voice dictation</h2>
        <Switch label="Show a microphone in text fields" checked={on} onChange={setOn} />
        <p className="text-caption text-ink-muted">Everyone can dictate into text boxes, comments and the rich text editor. Passwords, codes, dates, numbers and choices never get a microphone. Off: no microphone anywhere, from the next page.</p>
      </section>
      <section className="space-y-2 px-5 py-4">
        <RadioGroup<VoicePrivacyMode>
          legend="Where speech is recognised"
          name="voice.privacy_mode"
          defaultValue={privacy}
          options={[
            { value: "AUTO", label: "Automatic", hint: "On the device when the browser can; otherwise the browser's own speech service (Google in Chrome, Microsoft in Edge), after a one-time notice to each person." },
            { value: "ON_DEVICE_ONLY", label: "On-device only", hint: "Never the browser's online service. Where the device can't recognise the language, the microphone says \"Not available on this device\"." },
          ]}
        />
        <FieldError result={result} name="voice.privacy_mode" />
        <p className="text-caption text-ink-muted">ARS-CMS never receives, sends or stores audio. Only the words a person keeps in a field are saved, as when they type.</p>
      </section>
      <section className="px-5 py-4">
        <Field label="Fields without a microphone" optional hint="One per line: a field name (e.g. remarks) or a CSS selector (e.g. #vendor-code, [data-testid='po-number']).">
          {(control) => <textarea {...control} name="voice.excluded_fields" defaultValue={excluded} rows={4} className="field-input font-mono text-caption" spellCheck={false} data-voice="off" />}
        </Field>
        <FieldError result={result} name="voice.excluded_fields" />
      </section>
      <div className="flex flex-wrap items-center gap-3 px-5 py-4">
        <SubmitButton pending={pending}>Save</SubmitButton>
        {result && <ResultMessage result={result} inline />}
      </div>
    </form>
  );
}
