# Voice dictation: language matrix (v1.129.0, D-803)

Source of truth: `features/voice/languages.ts` (`VOICE_LANGUAGES`).

| Choice | BCP-47 tag sent to the browser | Label | Notes |
|---|---|---|---|
| Automatic (default) | resolved from `navigator.languages` | "Automatic (English (India))" etc. | Exact match first; any `en-*` → en-IN, except `en-US` → en-US; then the same primary language (`ta` → ta-IN …); nothing fits → the person picks |
| English (India) | `en-IN` | English (India) | Indian English, names and places |
| English (US) | `en-US` | English (US) | |
| Tamil | `ta-IN` | Tamil | Tamil script output |
| Hindi | `hi-IN` | Hindi | Devanagari output |
| Telugu | `te-IN` | Telugu | |
| Malayalam | `ml-IN` | Malayalam | |
| Kannada | `kn-IN` | Kannada | |

- The manual choice is saved per person (`user_settings.voice.language`) and applies on every device ("auto" when Automatic is chosen again).
- Changing the language during a session restarts recognition in the new language without losing text already inserted.
- Spacing and capitalisation rules apply to Latin script; Indic scripts have no case, so only spacing applies.
- Availability depends on the browser: Chrome (service) supports all seven; on-device packs vary by Chrome version and OS; Edge and Safari support depends on the OS's installed languages. If the browser refuses (`language-not-supported`), the bar says so and keeps the selector open.
- Mixed speech (e.g. Tamil with English words) is recognised as the chosen language; English words may come out transliterated.
