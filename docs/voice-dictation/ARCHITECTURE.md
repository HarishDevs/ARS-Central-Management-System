# Voice dictation: architecture (v1.129.0, D-800..D-810)

Spec: `docs/specs/voice-dictation.md` (owner, 27 Dec 2026). Field coverage: `FIELD-INVENTORY.md`.

## In one paragraph
Speech recognition runs **in the person's browser** (Web Speech API, `SpeechRecognition` / `webkitSpeechRecognition`). ARS-CMS has **no backend transcription, no audio upload, no audio storage and no new table**. One React provider, mounted once in `AppShell`, watches which field has focus and, when it is an eligible text field, shows a microphone over the field's right edge. Pressing it starts one **session** that turns *final* recognition results into text inserted at the field's cursor through an **adapter** (plain input / textarea, contenteditable, or the TipTap editor's own commands). The only server state is three Admin settings and two per-person preferences, all through the existing settings stores.

## Pieces

| Layer | File | Job |
|---|---|---|
| Mount | `features/shell/AppShell.tsx` | `loadVoiceConfig(user.id)` (server); renders `<VoiceDictationProvider>` unless Admin switched dictation off (then no microphone and no dictation code at all) |
| Config (server) | `server/voice/settings.ts` | reads `voice.enabled`, `voice.privacy_mode`, `voice.excluded_fields` (system settings) and `voice.language`, `voice.notice_seen` (user settings) |
| Provider (client) | `features/voice/VoiceDictationProvider.tsx` | focus tracking, mic and panel placement (portal, fixed position), keyboard shortcuts, language state, the notice flag |
| Focus | `features/voice/useActiveInput.ts` | one document `focusin` / `focusout` pair; ignores focus moving into the voice UI itself (`[data-voice-ui]`) |
| Eligibility | `features/voice/eligibility.ts` | pure rules (D-805): what gets a microphone |
| Session hook | `features/voice/useVoiceDictation.ts` | holds the one session; **lazy-loads** the engine (`import("@/features/voice/engine")`) on the first press; closes the session on route change, unmount, hidden tab, revoked permission, and when the field goes (1 s liveness check) |
| Engine (lazy) | `features/voice/engine.ts` → `session.ts`, `recognition.ts`, `adapters.ts`, `finals.ts`, `insertion.ts` | the state machine, the browser API wrapper, insertion |
| Rich text | `features/voice/rich-registry.ts`, `features/voice/tiptap-target.ts`, `features/ui/rich/TipTapEditor.tsx` | the editor registers itself on mount; dictation inserts with `editor.chain().insertContentAt(range, {type:"text", text})` (one undo step per phrase) |
| UI | `VoiceDictationButton.tsx`, `VoiceDictationPanel.tsx`, `VoiceDictationStatus.tsx`, `VoiceLanguageSelector.tsx`, `messages.ts` | the microphone, the bar under the field, all wording in one place |
| Preferences | `app/users/voice-actions.ts` | `saveVoiceLanguageAction`, `acknowledgeVoiceNoticeAction` (any signed-in person, own row only) |
| Admin | `app/admin/setup/voice-dictation/` + `features/admin/VoiceDictationSettingsForm.tsx` | the three settings through `saveSettingsGroup("VOICE")` (history + audit); also on Super Admin → Security → General |
| Header | `next.config.ts` | `Permissions-Policy: camera=(self), microphone=(self), geolocation=()` (D-810) |

## Session state machine (`session.ts`)
```
begin() ─ no API ─────────────────────────────► unsupported
        ─ no language ────────────────────────► language (pick one → begin again)
        ─ on-device available ────────────────► requesting ─► listening (local)
        ─ ON_DEVICE_ONLY, downloadable ───────► download ─(Download)─► downloading ─► listening (local)
        ─ ON_DEVICE_ONLY, not possible ───────► unavailable            (never the online service)
        ─ AUTO, notice not yet seen ──────────► notice ─(Continue)─► requesting ─► listening
        ─ AUTO ───────────────────────────────► requesting ─► listening
listening ─ pause ─► paused ─ resume ─► listening
          ─ stop / Esc / shortcut ─► processing ─► stopped
          ─ browser ends, no words ─► no-speech      ─ browser ends after words ─► stopped (Done)
          ─ error not-allowed / service-not-allowed ─► denied
          ─ audio-capture ─► no-microphone     ─ network ─► network
          ─ language-not-supported ─► language ─ other ─► error
any       ─ route change / unmount / hidden tab / field gone ─► closed (abort, microphone released)
```
Active phases (`ACTIVE_PHASES`) hold the microphone; the provider allows one session at a time: starting in another field aborts the first.

## Insertion (`insertion.ts`, `finals.ts`)
- Only **final** results are inserted; interim text is shown in the bar.
- `FinalTracker` commits each result index once, drops an identical final repeated within 1.5 s (browser double events), and for Android's cumulative finals inserts only the new tail (TD-170).
- `insertAt(value, anchor, transcript, maxLength)` replaces the selection or inserts at the caret, adds a leading space unless the text before ends in whitespace or an opening bracket/quote (or the phrase starts with punctuation), adds a trailing space before a following letter or digit, capitalises after start / `.!?…` / a newline, and respects `maxLength` (truncates and says so).
- The anchor follows the person: after each insertion the caret sits after the inserted text; typing between phrases moves it (inputs read `selectionStart`; TipTap maps the anchor through every transaction).
- Inputs and textareas use `document.execCommand("insertText")` when focused (keeps the browser's undo stack and React's `onChange`), else the native value setter plus an `InputEvent` (React-controlled fields stay in sync). TD-171 records the `execCommand` deprecation.

## Mic placement
The field's DOM is never changed (no wrapper, no padding, no attribute), so layout, labels and accessible names stay as they were (existing selectors and axe checks unaffected). The microphone is portaled (into the nearest dialog so focus traps and `inert` keep working, else `body`), fixed-positioned over the field's right edge, moved left of any control already there (`elementsFromPoint`), hidden on fields narrower than 120 px, and follows scroll / resize / the field's size. `tabIndex=-1` and `mousedown` prevented: focus never leaves the field; the keyboard path is Ctrl/⌘+Shift+Space.

## What it never does
No audio leaves the browser through ARS-CMS; no transcript is logged, sent to analytics or stored except as the text the person saves; no chatbot; no new npm package.
