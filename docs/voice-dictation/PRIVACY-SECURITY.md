# Voice dictation: privacy and security (v1.129.0, D-802, D-808, D-810)

## Owner's decision (spec, 27 Dec 2026)
On-device first; otherwise the browser's own speech service after a first-use notice; Admin can require **On-device only**; Admin can switch dictation off. Notice text (exact): *"Your speech is processed by your browser's speech service (Google/Microsoft); ARS-CMS doesn't store audio."*

## Data flow
| Data | Where it goes | Stored by ARS-CMS? |
|---|---|---|
| Microphone audio | the browser → on-device recogniser, or the browser maker's speech service (Google for Chrome/Android, Microsoft for Edge, Apple for Safari) | **Never.** ARS-CMS code never touches audio (no `getUserMedia`, no MediaRecorder, no upload) |
| Interim and final text | the browser → the page (in memory) → the field | Only the text the person leaves in the field and saves, like typing. Not logged, not in analytics, not in the audit log |
| Language choice | `user_settings.voice.language` | yes (the code only) |
| Notice read | `user_settings.voice.notice_seen` (date) | yes |
| Admin settings | `system_settings` `voice.*` + settings history + audit log | yes |

## Controls
- **On-device only** (`voice.privacy_mode = ON_DEVICE_ONLY`): the session sets `processLocally = true` and checks `SpeechRecognition.available({langs, processLocally:true})`; when not available it offers the browser's language-pack download (`install`) or shows "Not available on this device". It **never** falls back to the service (unit- and e2e-tested).
- **Off** (`voice.enabled = OFF`): the provider isn't rendered; no microphone, no dictation code loaded.
- **Fields without a microphone** (`voice.excluded_fields`): names / ids / selectors, validated (max 50 lines × 200 characters, a safe character set), matched with `matches()` inside try/catch.
- **Secrets are never dictated**: passwords, OTPs, PINs, tokens, API keys, CAPTCHA, card fields and structured inputs are excluded by `eligibility.ts`; sign-in and public pages have no provider.
- **Permissions-Policy** `microphone=(self)`: third-party frames can't use the microphone; ARS pages can. The browser's own permission prompt still applies.
- **Microphone released** on stop, pause, route change, unmount, hidden tab, a closed or disabled field, and revoked permission (`navigator.permissions` change event).
- **Server actions**: both preference actions require a signed-in person (`requireApiArea("users")`) and write only that person's own row; the language is validated against the list; the Admin action requires the `admin.voice_dictation` page (`getAdminActor`), and staff get 404 on the page and a refusal from the action (integration-tested by direct call).
- **Inserted text is text**: inserted with `insertText` / `insertContentAt({type:"text"})` / a text node, never as HTML, so a recognised phrase can't inject markup.

## Policy pages
Privacy policy section **Voice dictation** (`/privacy#voice-dictation`, effective 27 Dec 2026); Terms section **Voice dictation** (check before saving; don't dictate secrets).

## Residual risks
- The browser maker's handling of audio is under its own terms (stated in the notice and the privacy policy).
- Safari and Android may recognise on-device or not without telling the page; ARS-CMS treats them as "service" (shows the notice; On-device only blocks them).
- Speech can be overheard by people nearby (Terms).
