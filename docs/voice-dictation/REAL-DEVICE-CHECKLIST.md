# Voice dictation: real-device checklist for the owner (v1.129.0)

Automated tests use a simulated microphone; these checks need a real one. Use a **test** task or calendar entry (no real company data), on Preview before Live. Tick each cell; note the browser version.

Devices: **W-C** Windows Chrome · **W-E** Windows Edge · **A-C** Android Chrome · **I-S** iPhone Safari · **M-S** Mac Safari · **F** Firefox (any).

| # | Check | W-C | W-E | A-C | I-S | M-S | F |
|---|---|---|---|---|---|---|---|
| 1 | Click a task **title**: a microphone appears at the right edge; the box doesn't move or shrink | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ (shows "not supported" style) |
| 2 | Press it: the first time, the **notice** "Your speech is processed by your browser's speech service (Google/Microsoft); ARS-CMS doesn't store audio." shows (Chrome with on-device English may skip it and say "Listening (on this device)") | ☐ | ☐ | ☐ | ☐ | ☐ | — |
| 3 | Continue → the browser asks for the microphone → Allow → **Listening**, the timer runs, the language shows | ☐ | ☐ | ☐ | ☐ | ☐ | — |
| 4 | Say "check the north gate full stop and the weighbridge": words appear grey while speaking, then in the box once; a capital after the full stop; no doubled words | ☐ | ☐ | ☐ | ☐ | ☐ | — |
| 5 | Type a word in the middle, put the cursor there, dictate again: text goes in at the cursor, the rest stays | ☐ | ☐ | ☐ | ☐ | ☐ | — |
| 6 | A task **description** (formatted box): dictate, then Ctrl+Z (⌘Z) removes the last phrase; bold text around it stays bold | ☐ | ☐ | ☐ | ☐ | ☐ | — |
| 7 | Language → **Tamil** (or Hindi): speak; text comes in that script; reload: Tamil is still chosen | ☐ | ☐ | ☐ | ☐ | ☐ | — |
| 8 | **Pause / Resume / Stop** and **Esc** work; Ctrl+Shift+Space (⌘+Shift+Space) starts and stops on a computer | ☐ | ☐ | n/a | n/a | ☐ | — |
| 9 | While listening, switch tab or lock the phone: dictation stops and the browser's microphone indicator goes off | ☐ | ☐ | ☐ | ☐ | ☐ | — |
| 10 | Close the task window while listening: stops; the microphone indicator goes off | ☐ | ☐ | ☐ | ☐ | ☐ | — |
| 11 | Block the microphone for the site (address bar) → press the mic: **Microphone blocked** with how to allow it | ☐ | ☐ | ☐ | ☐ | ☐ | — |
| 12 | Disconnect the internet (not on-device): **Speech service not reachable** | ☐ | ☐ | ☐ | ☐ | ☐ | — |
| 13 | Password, OTP, amount, date, e-mail and phone boxes have **no** microphone | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| 14 | Phone: the bar fits the screen above the bottom tabs; the keyboard doesn't hide it awkwardly | — | — | ☐ | ☐ | — | — |
| 15 | Admin → Set-up → Voice dictation → **On-device only** → save: Edge, Safari and Firefox say *Not available on this device*; Chrome listens on-device or offers **Download** | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| 16 | Admin → **Off**: no microphone anywhere after reloading; switch back **On** | ☐ | ☐ | ☐ | ☐ | ☐ | ☐ |
| 17 | Save the dictated task: the title and description are saved as shown; no audio file appears anywhere in ARS-CMS | ☐ | ☐ | ☐ | ☐ | ☐ | — |
| 18 | Screen reader (NVDA on Windows or VoiceOver): the button is "Dictate, toggle button, not pressed / pressed"; "Listening" is announced once | ☐ | ☐ | — | ☐ | ☐ | — |

Report anything unexpected with the browser, device and step number.
