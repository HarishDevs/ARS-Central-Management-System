# ARS CMS – Global Voice Dictation (owner's spec, 27 Dec 2026, finalized version)

## Approved technical decisions
- Browser-native Web Speech API (SpeechRecognition / webkitSpeechRecognition, feature-detected).
- NO server transcription, NO audio upload endpoints, NO cloud transcription API, NO DB tables for audio, NO audio retention or recording history, NO logging of spoken content.
- Language: Automatic (best-effort from navigator.languages) with manual override: en-IN, en-US, ta-IN, hi-IN, te-IN, ml-IN, kn-IN. Don't advertise unrestricted auto-detection. Don't translate. Remember the manual choice via existing CMS user preferences. If no suitable locale, show the selector. Test Tamil-English mixed speech separately (not guaranteed).
- Persistence: existing CMS save mechanisms only.
- Owner privacy decision (27 Dec 2026): ON-DEVICE FIRST, BROWSER SERVICE WITH NOTICE. Use processLocally / on-device recognition (check availability; install language packs only where the API supports it, with user action) when available. Otherwise use the browser's speech service, and on first use show a notice: "Your speech is processed by your browser's speech service (Google/Microsoft); ARS-CMS doesn't store audio." Provide an Admin/Super Admin setting to switch to "On-device only" (strict: never fall back; mic shows "Not available on this device"). Also an Admin setting to enable/disable dictation globally (and per-field exclusion via central config).
- Do not build a chatbot or voice assistant.

## Component set (adapt names/paths to repo conventions; don't duplicate shared components)
GlobalVoiceDictationProvider (central session manager), VoiceDictationButton (mic icon in field), VoiceDictationPanel (controls), VoiceDictationStatus, VoiceLanguageSelector, hooks useVoiceDictation / useSpeechRecognition / useActiveInput, services (recognition, browser support, language, insertion), adapters (input, textarea, contenteditable, rich text — TipTap — and custom form-builder fields).

## Field rules
Supported: text inputs, textareas, search boxes, comments, contenteditable, rich text editors (editor API adapter, never raw DOM), custom form builder text fields.
Excluded: password, OTP, hidden, file, date pickers, numeric-only, selects, checkboxes, radios, unsuitable structured inputs.
Insertion: capture field + cursor/selection at start; stable insertion anchor; insert only FINAL results; interim shown in the status UI only, never inserted twice; preserve existing text; insert at cursor (append when cursor at end, with sensible spacing); trigger normal React onChange / editor transaction (native value setter + input event for controlled inputs); keep undo/redo where possible; don't steal focus; stop safely if the field unmounts or becomes disabled.

## UI
Subtle mic icon inside eligible fields without changing field height or layout; states: idle, requesting permission, listening (animated), paused, processing, no speech, permission denied, unsupported browser, language unavailable; recording duration; start/stop; pause/resume only where supported; language selector; tooltips; responsive; light + dark; ARS design system; accessible (keyboard, aria-live status, aria-pressed, focus visible, reduced motion).

## Integration strategy
Level 1 shared input/textarea components; Level 2 adapters for custom components + rich text + form builder; Level 3 audit every module (tasks, meetings, tickets, approvals/requests, forms & feedback, announcements/information, admin, superadmin, PM, AI/Pico Bot input fields, search, comments, IT Assets as it lands, and any LMS/employee areas that exist). Future modules inherit via shared components. Produce an integration inventory doc listing every eligible field and its adapter.

## Session management
One active session at a time; stop + cleanup on stop, unmount, route change, modal close, tab hidden, recognition end, permission revoked. No background sessions. Release mic stream. Lazy-load recognition code on first use; no unnecessary global listeners.

## Security & performance
Client-side only; HTTPS; Permissions-Policy must allow microphone=(self) (check existing headers/CSP); no credentials; no content logging; no memory leaks; normal typing unaffected.

## Tests (Playwright with mocked SpeechRecognition events)
Support detection, activation, permission denied, start, stop, interim, final, duplicate prevention, cursor insertion, existing text preservation, multiple fields, textarea, rich text, language change, unsupported language, browser errors, network errors, unmount, route change, modal close, multiple mic instances, form submission, mobile, dark mode, accessibility, setting off, on-device-only mode. Real-device microphone testing cannot be automated: produce a manual real-device test checklist (Chrome/Edge Windows primary, Chrome Android primary, Safari iPhone/Mac, Firefox compatibility) for the owner and record it as an owner step.

## Docs
Architecture, component integration guide, browser matrix, language matrix, privacy & security (update the privacy page: browser speech service notice, no audio stored), QA report, deployment notes.

## Acceptance
Dictation in all eligible modules; correct field; text preserved; interim/final correct; languages as specified; unsupported handled gracefully; no audio stored by ARS CMS; strict mode never downgrades silently; no regressions; critical Playwright tests pass; real-device checklist delivered; docs delivered.
