# Voice dictation: integration guide for new fields and modules (v1.129.0)

**Short version: do nothing.** Any text field on a signed-in page (inside `AppShell`) gets the microphone automatically when it has focus. This includes IT Assets (v1.128.0) and every later module.

## A new field
| You write | Result |
|---|---|
| `<input>` / `<input type="text">` / `type="search"`, `<textarea>` | microphone |
| `<RichEditor>` / `TipTapEditor` (long text) | microphone; inserts through the editor's commands (registered automatically on mount) |
| an element with `contentEditable` | microphone (Range insertion) |
| `type="password"`, `email`, `tel`, `url`, `number`, `date`/`time`, `file`, `checkbox`, `radio`, `hidden`, `<select>` | no microphone |
| `inputMode="numeric" \| "decimal" \| "tel" \| "email" \| "url"` | no microphone (use this for amounts, codes and phone numbers typed in a text box) |
| a name or id containing password, otp, pin, token, secret, api key, captcha, cvv, mfa…; `autoComplete="one-time-code"` / `*-password` / `cc-*` | no microphone |
| `maxLength` under 8, a digits-only `pattern`, `role="spinbutton"`/`"slider"` | no microphone |
| `disabled` / `readOnly` | no microphone; dictation stops if a field becomes so mid-session |

## Opting out
- One field or a whole area: add `data-voice="off"` on it or any ancestor (`aria-hidden="true"` and `inert` ancestors are skipped too).
- Without a code change: Admin → Set-up → Voice dictation → **Fields without a microphone** (field name, id or CSS selector per line).

## Controlled React fields
Nothing special: insertion fires a real `input` event (via `execCommand("insertText")` or the native setter), so `onChange` runs and state stays the source of truth. Don't reset the value on every render from an outside source while the person is dictating.

## A custom rich editor (not TipTap)
Implement `RichTextVoiceTarget` (`features/voice/rich-registry.ts`: `capture()`, `insert(text)`, `alive()`) and call `registerRichText(rootElement, target)` on mount, releasing on unmount. See `features/voice/tiptap-target.ts`.

## Pages outside AppShell
Sign-in and public pages have no microphone by design. A new signed-in layout that doesn't use `AppShell` must render `<VoiceDictationProvider config={await loadVoiceConfig(user.id)} />` itself (null config = off).

## Tests
In Playwright, install a mocked `SpeechRecognition` with `page.addInitScript` (see `tests/e2e/v1129-voice-dictation.spec.ts`, `installMock`). Don't assert on the microphone's exact pixel position; use `data-testid="voice-mic"` / `voice-panel` / `voice-status`. After adding fields, re-run `node scripts/dev/voice-field-inventory.mjs`.
