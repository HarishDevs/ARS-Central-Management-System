# Voice dictation: QA report (v1.129.0)

Date: 27 Dec 2026. Build: production (`next build` + `next start`, port 3129), scratch databases on Docker MySQL 3307 (`ars_approvals_test_v1129e`, `ars_approvals_test_v1129i`, dropped afterwards). Fake data only.

## Automated

| Suite | Files | Result |
|---|---|---|
| Unit: insertion engine (cursor, selection, spacing, capitalisation, maxLength, anchor remap) | `tests/voice/insertion.test.ts` | pass |
| Unit: final-result tracker (each index once, duplicate within 1.5 s, Android cumulative finals, restart) | `tests/voice/finals.test.ts` | pass |
| Unit: languages + eligibility (auto resolution, every excluded type / name / inputMode / autocomplete / role, opt-outs, Admin list) | `tests/voice/languages-eligibility.test.ts` | pass |
| Unit: session state machine with a fake recognition (notice, on-device, On-device only never falls back, download, errors, pause / resume, language switch, close) | `tests/voice/session.test.ts` | pass |
| Unit (jsdom): adapters (text control: cursor, typing meanwhile, maxlength, liveness; contenteditable spacing; eligibility on real elements) | `tests/voice/adapters.dom.test.ts` | pass |
| Unit: tour step | `tests/help/tour-steps.test.ts` | pass |
| Integration (MySQL, direct calls): settings definitions, Admin save (history + audit), invalid values refused, staff refused, preference actions (own row, language validated), `loadVoiceConfig` | `tests/integration/v1129-voice-dictation.int.test.ts` | 8 / 8 |
| e2e, mocked `SpeechRecognition` (every spec case) | `tests/e2e/v1129-voice-dictation.spec.ts` | 15 / 15 |

e2e cases covered: Permissions-Policy header; unsupported browser; first-use notice (exact text, nothing listens before Continue, saved); listening with timer and language; interim shown and never inserted; duplicate final ignored; permission denied; cursor insertion keeping text; textarea; second field; calendar entry saved with dictated title and notes; TipTap (editor commands, one undo step per phrase, redo); controlled task title; task saved with dictated description; language change mid-session (restart, saved, remembered after reload); no browser locale → choose; unsupported language; network, audio-capture, other errors, no speech, Try again; pause / resume; Ctrl+Shift+Space start / stop; Escape; focus stays in the field; axe (WCAG 2.2 AA, serious / critical) in dark mode with reduced motion; one session across two fields (the first aborted); dialog closed (unmount) stops and releases; route change stops; field disabled mid-session; Admin exclusion list; time input has no mic; Admin switch Off; on-device available (no notice, local); On-device only unavailable (nothing starts) and downloadable (Download → local); contenteditable (AI rules); Admin settings page saves (DB), exclusions box opted out, axe; staff gets 404; phone 390 × 844 (mic inside the field, panel on screen).

## Regression
Affected specs (10 files: voice, Dealer 360 general pages, public pages, changes task, tour, calendar, AI rules, settings console, accessibility, draft task): 54 / 54. One full e2e regression on the production build after the rebase: 720 passed, 2 failed (KF-111, KF-112: load timing while two other agents' Playwright runs shared the machine), 57 skipped, 10 not run (the rest of a serial file); the two files re-run alone 15 / 15. After the rebase on v1.128.0 + v1.130.0: unit 2,862 / 2,862, affected integration 29 / 29, affected e2e (14 files incl. IT Assets and Salesforce rules) 72 / 72. Before it: unit 2,858 / 2,858; integration 1,301 / 1,302 (KF-41, 22 / 22 with its documented timeout).

## Not automatable
Real microphones, real recognition quality, on-device language packs, Safari / Android behaviour, screen readers: `REAL-DEVICE-CHECKLIST.md` (owner).

## CI

Release commit 78b554c58a8105a8fdfe44af0275b15a55b0904b (tag v1.129.0): CI run 52110994365 green (lint / typecheck / unit / build, integration, QA suite and origin lock, e2e 6 / 6 shards).
