# Voice dictation: deployment notes (v1.129.0)

Full steps: `docs/DEPLOYMENT.md` Part AY.

- **No migration, no new table, no environment variable, no cron job, no WhatsApp template, no npm package.**
- Settings (system_settings, group VOICE; absent rows = defaults): `voice.enabled` = ON, `voice.privacy_mode` = AUTO, `voice.excluded_fields` = empty. To publish with dictation off, set Admin → Set-up → Voice dictation → Off right after publishing (or before, on Preview).
- Per-person rows appear on use: `user_settings` `voice.language`, `voice.notice_seen`.
- Header change in `next.config.ts`: `Permissions-Policy: camera=(self), microphone=(self), geolocation=()`. If GoDaddy or a proxy adds its own Permissions-Policy, it must not say `microphone=()`; check with the browser's DevTools → Network → the page → Response headers.
- HTTPS is required by browsers for the microphone (the live site already is).
- Rollback: switch dictation Off (instant, no publish), or publish v1.127.1/v1.128.x; the settings rows are harmless to older versions.
