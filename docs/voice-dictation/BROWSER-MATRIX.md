# Voice dictation: browser matrix (v1.129.0)

What each browser does with the Web Speech API as known on 27 Dec 2026. **Verified** = automated test here (mocked recognition in Chromium); real-microphone behaviour must be checked on devices (`REAL-DEVICE-CHECKLIST.md`).

| Browser | API | Where speech is recognised | On-device (`processLocally`, `available()` / `install()`) | ARS-CMS behaviour | Status |
|---|---|---|---|---|---|
| Chrome (Windows, Mac, Linux) | `webkitSpeechRecognition` (and `SpeechRecognition` in newer versions) | Google's speech service; on-device in newer versions where the language pack is installed | Yes in newer Chrome (language packs downloadable) | Automatic: on-device if available, else the notice, then the service. On-device only: local, Download offered, or "Not available on this device" | Mocked e2e ✔; real device: owner |
| Edge (Windows) | `webkitSpeechRecognition` | Microsoft's speech service | Not exposed at the time of writing | Automatic: notice, then the service. On-device only: "Not available on this device" | Real device: owner |
| Chrome (Android) | `webkitSpeechRecognition` | Google (on-device on some phones, decided by Android) | Varies | As Chrome. Android may send *cumulative* finals: handled (TD-170) | Real device: owner |
| Safari (iPhone, iPad, Mac) | `webkitSpeechRecognition` | Apple (Siri dictation; on-device on recent devices, decided by Apple) | Not exposed to pages | Automatic: notice, then recognition. On-device only: "Not available on this device" (the page can't confirm it's local) | Real device: owner |
| Firefox | none | — | — | Microphone shows a "not supported" state; pressing it says *Not supported in this browser* and suggests Chrome/Edge/Safari; typing unaffected | Mocked e2e (no API) ✔ |
| Samsung Internet, Opera, Brave | usually `webkitSpeechRecognition` (Brave blocks the Google service) | varies | varies | Feature-detected; errors map to the states below | Not tested |

## Error mapping (all browsers)
| Browser error | State shown |
|---|---|
| `not-allowed`, `service-not-allowed` | Microphone blocked (how to allow it) |
| `audio-capture` | No microphone found |
| `network` | Speech service not reachable |
| `no-speech`, or the session ends without words | No speech heard |
| `language-not-supported` | *Language* isn't available (pick another) |
| `aborted` (ours) | — (closed quietly) |
| anything else | Dictation stopped (Try again) |

## Permissions-Policy
`microphone=(self)`: ARS-CMS's own pages may ask for the microphone; any embedded frame from another site may not. The browser still asks the person the first time (and remembers per site).
