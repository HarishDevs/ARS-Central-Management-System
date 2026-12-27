# API reference: ARS-CMS route handlers

| | |
|---|---|
| Applies to | **Applies to v1.46.0 (2 Nov 2026)** (earlier: v1.39.0, 31 Oct 2026) |
| Source | Every `app/api/**/route.ts` file (48 routes at v1.46.0; 39 at v1.39.0). v1.46.0 adds no route; it changes `/api/auth/password/start`, `/api/admin/records/[kind]` and `/api/requests/[id]/summary.pdf` |
| Fixes | Audit defect OPS-17 ("39 API routes have no reference") |
| Keep up to date | **Refresh this list at every release.** Run a search for `app/api/**/route.ts`, compare with the summary table, and update the version line above. |

## What these routes are for

The pages do almost all their work through **Server Actions** (`"use server"` files), not through this API. The route handlers below cover what a Server Action can't:

- **Sign-in steps** (Google, User ID + password + WhatsApp code, set and forgot password), sign-out and session status.
- **Downloads**: attachments, task and information files, the request PDF summary, CSV/XLSX/PDF exports, profile photos.
- **Small JSON feeds** for the page shell: the notification bell, the command palette, Pic bot chats.
- **OAuth** start and callback for Google Calendar and Salesforce.
- **Machine calls**: the cron job runner, the CEOITBox and Google Calendar webhooks, and the health check.

There is no public, versioned API for other systems. Nothing here is meant to be called by hand except `/api/health` and the cron call to `/api/jobs/run`.

## How auth works

Three layers. Security never depends on layer 1 alone.

**Layer 1: `middleware.ts`** (every request)
- Paths under `/api/auth`, `/api/jobs`, `/api/health` and `/api/webhooks` are public. Any other `/api/...` path without the `ars_session` cookie gets `404 {"success":false,"error":{"code":"NOT_FOUND"}}`. It only checks the cookie is present.
- `POST/PUT/PATCH/DELETE` to `/api/...` (except `/api/jobs/` and `/api/webhooks/`) with `Sec-Fetch-Site: cross-site` or `same-site` gets `403 FORBIDDEN` (audit P-07).
- `OPTIONS` to `/api/...` gets `204` with no CORS headers, so no other site can call the API from a browser.
- With `ORIGIN_SECRET` set, any request without the matching `x-ars-origin` header (added by Cloudflare) gets `403`.
- Sets `x-request-id`, a signed page-path header (for page access rules) and `Cache-Control: private, no-store` on API answers.

**Layer 2: `requireApiArea(area, { change?, page? })`** in `server/authorization/guards.ts`
- Loads the session with `getCurrentSession()` (`server/auth/session.ts`): the `ars_session` cookie is an HMAC-SHA256 signed token (`lib/session/token.ts`, `SESSION_SECRET`), and the session row must be live, not idle past the limit, and the person active and not locked.
- Checks the role for the area with `evaluateAreaAccess` (`server/authorization/policy.ts`): `users` = USER, IT_ADMIN or SUPER_ADMIN; `admin` = IT_ADMIN or SUPER_ADMIN; `superadmin` = SUPER_ADMIN only.
- Checks page access (`server/authorization/page-access.ts`): the page rule for the address, and the named `page` key if given. `change: true` needs Full access (a view-only page can be read, not changed). Module rules are checked here too.
- On any failure it audits (`API_ACCESS_DENIED` or `PAGE_ACCESS_DENIED`) and throws `ForbiddenError`. Each route maps that to the same plain `404 Not found`, so protected routes don't confirm they exist.

**Layer 3: per record.** Download and view routes then check the person may see that record (for example `openAttachment`, `loadRequestView`, `loadTaskFor`, `loadInfoFor`). A refusal is again a plain 404.

**Other gates**
- **Sign-in routes** are public but rate-limited by `enforceRateLimit` (`server/auth/rate-limit.ts`), counted per IP and, where given, per User ID.
- **Signed-in costly routes** use `overLimit` / `tooManyResponse` (`server/security/limits.ts`): `429 RATE_LIMITED` with `Retry-After: 60`.
- **Downloads** also check `canExport` / `canUseReports` / `featureOn` (`server/settings/features.ts`).
- **Job runner**: header `x-job-secret` must match the `JOB_RUNNER_SECRET` env var (compared by hash in constant time).
- **CEOITBox webhook**: header `x-webhook-secret` must match the encrypted setting `whatsapp.webhook_secret` (Super Admin → WhatsApp).
- **Google Calendar webhook**: `x-goog-channel-id`, `x-goog-resource-id` and `x-goog-channel-token` must match a live calendar connection.

**Answer shape.** Most JSON routes use `apiSuccess` / `apiError` (`lib/http/api-response.ts`):
- Success: `{ "success": true, "data": ... }`
- Error: `{ "success": false, "error": { "code", "message", "requestId" } }`. Messages are generic; no stack traces or SQL.

Routes that answer differently are noted below.

## Summary

| Path | Methods | Auth | Purpose |
|---|---|---|---|
| `/api/auth/google` | POST | Public, rate-limited | Sign in with a Firebase Google ID token |
| `/api/auth/password/start` | POST | Public, rate-limited | User ID + password check, send WhatsApp code (break-glass inside its window: signed in at once, v1.46.0) |
| `/api/auth/password/resend` | POST | Public, rate-limited | Resend the WhatsApp sign-in code |
| `/api/auth/password/verify` | POST | Public, rate-limited | Check the code and start a session |
| `/api/auth/set-password/start` | POST | Public, rate-limited, set-password link token | Check link and new password, send code |
| `/api/auth/set-password/complete` | POST | Public, rate-limited, link + challenge | Check code, save password, sign in |
| `/api/auth/forgot/start` | POST | Public, rate-limited | Forgot password: send code |
| `/api/auth/forgot/complete` | POST | Public, rate-limited, challenge | Check code, save password, sign in |
| `/api/auth/logout` | POST | Session if present | Sign out this browser |
| `/api/auth/not-me` | POST | Public, signed alert token | "This wasn't me" from a new-login alert |
| `/api/auth/status` | GET | Public (reads own cookie) | Is this browser signed in; idle time left; build |
| `/api/auth/keep-alive` | POST | Live session | "Stay signed in" |
| `/api/auth/try/[token]` | GET | Public, one-time signed token | Open a view-only "Try as" session |
| `/api/me/notifications` | GET, POST | `requireApiArea("users")` | Bell dropdown; mark read |
| `/api/me/quick` | GET | `requireApiArea("users")` | Command palette search / recent items |
| `/api/me/sign-out-everywhere` | POST | `requireApiArea("users", change)` | End all of the person's sessions |
| `/api/users/[id]/photo` | GET | `requireApiArea("users")` | A person's profile photo |
| `/api/attachments/[id]` | GET | `requireApiArea("users")` + record check | Download or preview a request attachment |
| `/api/files/[id]` | GET | `requireApiArea("users")` + record check | Download or preview a task/information file |
| `/api/forms/[token]/cover` | GET | `requireApiArea("users")` + the form's fill rule (or a builder) | A project form's cover image (v1.66.0, D-374) |
| `/api/requests/[id]/summary.pdf` | GET | `requireApiArea("users")` + record check | PDF summary of a request |
| `/api/exports/[id]` | GET | `requireApiArea("users")` + reports + export permission, owner only | Download a background export |
| `/api/reports/[key]` | GET | `requireApiArea("users")` + reports + export permission | Export a catalogue report (CSV/XLSX/PDF); v1.103.0 (D-566): `ticket_register` reads the Ticket Analytics register's own filters (`cat`, `form`, `dept`, `prio`, `assignee`, `requester`, `tstatus`, `timely`, `view`, `sort`, `dir`, `q`) |
| `/api/analytics/export` | GET | `requireApiArea("users"` or `"admin")` + analytics + export permission | Old board CSV address: `308` to the People and Trends exports since v1.109.0 |
| `/api/analytics/tickets/export` | GET | `requireApiArea("users")` + analytics + Ticketing module + export permission | CSV / Excel of a Ticket Analytics table (v1.99.0, D-515; the shared handler since v1.101.0) |
| `/api/analytics/[module]/export` | GET | `requireApiArea("users")` + analytics + the module's own check + export permission | CSV / Excel of an Analytics module table (v1.101.0, D-541; tickets; approvals and tasks since v1.102.0, D-549) |
| `/api/admin/dashboards/[slug]` | GET | `requireApiArea("admin", page admin.dashboards)` | CSV of an admin dashboard |
| `/api/admin/insights/[tab]/export` | GET | `requireApiArea("admin", page = the tab's key)` + export permission | CSV / Excel of an Admin Intelligence table (v1.107.0, D-619) |
| `/api/admin/import/[kind]` | GET | `requireApiArea("superadmin")` (v1.84.0) | Import template or current data as an Excel workbook (.xlsx: the sheet and "How to fill") |
| `/api/admin/records/[kind]` | GET | `requireApiArea("admin", page admin.records)` + export permission | CSV of an Admin register |
| `/api/admin/workflows/[id]/export` | GET | `requireApiArea("admin", page admin.workflows)` | Approval type configuration as JSON |
| `/api/superadmin/audit` | GET | `requireApiArea("superadmin")` | Audit log CSV export |
| `/api/ai/chat` | POST | `requireApiArea("users", change, page users.ai_assistant)` + `aiAccess` | Ask Pic bot a question |
| `/api/ai/conversations` | GET | `requireApiArea("users", page users.ai_assistant)` + `aiAccess` | List own chats and usable modes |
| `/api/ai/conversations/[id]` | GET, PATCH, DELETE | As above (`change` for PATCH/DELETE) | Read, rename/pin, delete one own chat |
| `/api/dealer-360/accounts` | GET | `requireApiArea("users", page users.dealer360)` + Salesforce scope (NONE = 403) | Dealer 360: Salesforce accounts, live (v1.120.0) |
| `/api/dealer-360/accounts/[id]` | GET | As above; OWN and another owner's account = 404 | Dealer 360: one account's sections and Overview (no KYC); tabs, sub-accounts, site leads, secondary orders, executives (v1.126.0) |
| `/api/dealer-360/accounts/[id]/performance` | GET | As above; OWN and another owner's account = 404 | Dealer 360: one dealer's performance review figures, Sales or SSS (v1.123.0); quantity only, `sub` (v1.126.0) |
| `/api/integrations/google-calendar/connect` | GET | `requireApiArea("users", change, page users.profile)` | Start Google Calendar OAuth |
| `/api/integrations/google-calendar/callback` | GET | `requireApiArea("users")` + state + nonce cookie | Google Calendar OAuth return |
| `/api/integrations/salesforce/connect` | GET | `requireApiArea("superadmin")` | Start Salesforce OAuth (PKCE) |
| `/api/integrations/salesforce/callback` | GET | `requireApiArea("superadmin")` + state | Salesforce OAuth return |
| `/api/jobs/run` | POST | `x-job-secret` header | Cron entry point: run all automations |
| `/api/webhooks/ceoitbox` | POST | `x-webhook-secret` header | WhatsApp delivery/read receipts |
| `/api/webhooks/google-calendar` | POST | Google channel headers | Calendar change notification |
| `/api/health` | GET | Public | Uptime check: 200 while the app and database answer. Anyone: `{ status, version }`; the details for a signed-in Super Admin or the `x-health-secret` header (v1.71.2, D-389). 60 a minute per address |
| `/api/health/deep` | GET | Public | Alerting check (D-246): 503 when `degraded` (job runner late, backup over 26 h old, files can't be written, database down). Anyone: `{ status: "ok" | "degraded" }`; the details as for `/api/health` (v1.71.2) |
| `/robots.txt`, `/sitemap.xml` | GET | Public | Crawlers: only `/`, `/privacy` and `/terms` (D-246) |

---

## Sign-in and session (`/api/auth/...`)

All public (middleware), all `POST` with a JSON body unless stated. Bodies are checked with the zod schemas in `features/auth/schemas.ts`. Failures from the sign-in services come back through `authErrorResponse` (`server/auth/http.ts`) with the status from `AUTH_ERROR_STATUS` (`server/auth/errors.ts`):

| Code | Status |
|---|---|
| `AUTH_INVALID_CREDENTIALS`, `AUTH_INVALID_TOKEN`, `AUTH_INVALID_OTP` | 401 |
| `AUTH_NOT_ALLOWED` | 403 |
| `AUTH_NO_WHATSAPP` | 409 |
| `AUTH_CHALLENGE_EXPIRED`, `AUTH_LINK_INVALID` | 410 |
| `AUTH_ACCOUNT_LOCKED` | 423 |
| `AUTH_OTP_COOLDOWN`, `AUTH_OTP_RATE_LIMITED`, `AUTH_OTP_LOCKED`, `AUTH_RATE_LIMITED` | 429 (with `Retry-After` where set) |
| `AUTH_PASSWORD_MISMATCH`, `AUTH_PASSWORD_POLICY` | 400 |
| `AUTH_OTP_DELIVERY_FAILED` | 502 |
| anything else | 500 `SYSTEM_ERROR` |

Rate limits (`server/auth/rate-limit.ts`): SIGNIN 20/IP and 10/User ID per 15 min; CODE 30/IP per 15 min; FORGOT 10/IP per 15 min and 5/User ID per hour; SET_PASSWORD 10/IP per 15 min; GOOGLE 30/IP per 15 min.

A successful sign-in (`google`, `password/verify`, `set-password/complete`, `forgot/complete`) answers `200 { success: true, data: { redirectTo } }` and sets the `ars_session` cookie (HttpOnly, SameSite=Lax, Secure in production), plus a device cookie on a new device.

Where a step sends a WhatsApp code, the answer is `200 { success: true, data: { challengeToken, maskedNumber, expiresInSeconds, resendAfterSeconds } }`.

### POST `/api/auth/google`
- Body: `{ idToken }` (string, 20–5000). Bad body: `400 AUTH_INVALID_TOKEN`.
- Verifies the Firebase ID token and signs in an admin-created, active user. No OTP.

### POST `/api/auth/password/start`
- Body: `{ loginId (1–100), password (1–200) }`. Bad body: `400 AUTH_INVALID_CREDENTIALS` with the generic "user ID or password is incorrect" message.
- Checks the password, then sends the WhatsApp code. Returns the challenge shape above.
- **v1.46.0 (Q-015):** for the break-glass account while its window is open, no code is sent: the answer is `{ redirectTo }` and the session cookie is set at once, as `/password/verify` does. The client follows `redirectTo` when it is present. Audited `BREAK_GLASS_SIGNIN_NO_OTP`; every Super Admin is alerted. Every other account still gets the challenge.

### POST `/api/auth/password/resend`
- Body: `{ challengeToken (20–200) }`. Bad body: `400 AUTH_CHALLENGE_EXPIRED`.
- Returns a fresh challenge shape.

### POST `/api/auth/password/verify`
- Body: `{ challengeToken, code }` (code 4–8 digits). Bad body: `400 AUTH_INVALID_OTP`.
- Returns `{ redirectTo }` and sets the session cookie.

### POST `/api/auth/set-password/start`
- Body: `{ token, password, confirm }` (token = the set-password link token). Bad body: `400 AUTH_LINK_INVALID`.
- Checks the link and the new password, sends a WhatsApp code. Returns the challenge shape.

### POST `/api/auth/set-password/complete`
- Body: `{ token, challengeToken, code, password, confirm }`. Bad body: `400 AUTH_INVALID_OTP`.
- Saves the password and signs in. Returns `{ redirectTo }` and sets the session cookie.

### POST `/api/auth/forgot/start`
- Body: `{ loginId }`. Bad body: `400 VALIDATION_FAILED`.
- Same answer whether or not the User ID exists: `200 { challengeToken, expiresInSeconds }`.

### POST `/api/auth/forgot/complete`
- Body: `{ challengeToken, code, password, confirm }`. Bad body: `400 AUTH_INVALID_OTP`.
- Saves the password and signs in. Returns `{ redirectTo }` and sets the session cookie.

### POST `/api/auth/logout`
- No body. If a session exists it is revoked and audited (`LOGOUT`); errors are logged, not shown.
- Always `200 { redirectTo: "/login" }` and clears the session cookie.

### POST `/api/auth/not-me`
- Body: `{ token }` (20–2000), from the confirm page opened by the new-login alert link. The link itself changes nothing.
- `200 { secured: true }` and clears the session cookie; `400 INVALID_LINK` for a bad or expired token; `500 SYSTEM_ERROR`.

### GET `/api/auth/status`
- No input. Doesn't count as activity and says nothing about who.
- Always `200` (not the usual envelope): `{ signedIn, idleSecondsLeft (number or null), reason (null, or why this browser's session ended: idle, signed_out, revoked, expired, deactivated, locked, unknown), build }`.

### POST `/api/auth/keep-alive`
- No input. Counts as activity for a live session.
- `200 { signedIn: true }` or `401 { signedIn: false }` (not the usual envelope).

### GET `/api/auth/try/[token]`
- `token`: a one-time, signed "Try as" link (D-185), valid 5 minutes, single use. Refused where someone is already signed in in this browser.
- Success: sets a view-only session cookie and redirects to `/users`. Refusal: redirects to `/try?reason=...` (`REFUSED` on an unexpected error). `Referrer-Policy: no-referrer`.

---

## The signed-in person (`/api/me/...`, `/api/users/...`)

### GET, POST `/api/me/notifications`
- Auth: `requireApiArea("users", { change: false })`; 120 calls a minute per person. Only the caller's own notifications.
- GET query: `type` (optional notification category). Answer (no envelope): `{ items: [{ id, title, message (first 200 chars), category, createdAt, read, path }] (latest 10), unread: { ALL, ...per category } }`.
- POST body: `{ action: "read-all" }` or `{ action: "read", ids: number[] }` (up to 100). Answer: `{ ok: true, changed }`. Nothing to mark: `400 VALIDATION_ERROR`.
- Denied or failed: `404`; over limit: `429`.

### GET `/api/me/quick`
- Auth: `requireApiArea("users")`; 90 calls a minute per person.
- Query: `q` (trimmed, up to 100 chars). Under 2 characters returns recently viewed requests.
- Answer (no envelope): `{ kind: "search" | "recent", items: [{ id, requestNo, title, status }] (up to 8), tasks, projects, people: [{ id, name, email, detail, photo }], information: [{ id, infoNo, title }] (up to 6) }`. Tasks/projects and information only when the person has the module and the feature is on. Access uses the same rules as search and the record pages.

### POST `/api/me/sign-out-everywhere`
- Auth: `requireApiArea("users", { change: true })`.
- Ends every session of the person, audited. `200 { redirectTo: "/login" }` and clears the cookie; otherwise `404`.

### GET `/api/users/[id]/photo`
- Auth: `requireApiArea("users")` (anyone signed in). `id`: up to 10 digits.
- Returns the image bytes (active people only), `Cache-Control: private, max-age=86400`. Anything else: `404`.

---

## Downloads

All answer a file with `Content-Disposition: attachment` (or `inline` where noted), `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`. Any refusal is a plain `404` unless stated.

### GET `/api/attachments/[id]`
- Auth: `requireApiArea("users")`, then `openAttachment` checks the person may see the request. 120 downloads a minute per person.
- Query: `view=1` shows an image or PDF in the browser; other types still download. Middleware leaves this route's own sandbox CSP in place. v1.118.1 (D-693): renamed from `inline=1`, which the live host's edge answers with its own text 404 before the app; the app still reads `inline=1` (local runs, old links). Never build an address with a query parameter named `inline`.
- `200` file bytes; `404`; `429`.

### GET `/api/files/[id]`
- Auth: `requireApiArea("users")`, then `loadTaskFor` / `loadInfoFor` (same rule as the task or information page). 120 downloads a minute. Denials are audited (`RECORD_FILE_ACCESS_DENIED`).
- Query: `view=1` as above (`inline=1` still read; blocked at the live edge).
- `200` file bytes; `404`; `429`.

### GET `/api/requests/[id]/summary.pdf`
- Auth: `requireApiArea("users")`, then `loadRequestView` (same check as the request page). 20 a minute per person. Audited (`REQUEST_SUMMARY_DOWNLOADED`).
- `200 application/pdf` with `Content-Security-Policy: default-src 'none'; sandbox`; `404`; `429`.
- v1.46.0 (DR-05): an approved request past its valid-until date shows the status "Expired (approved; valid until …)".

### GET `/api/exports/[id]`
- Auth: `requireApiArea("users")`, then `canUseReports` (IT_ADMIN or SUPER_ADMIN, Reports feature on) and `canExport`. Owner only, while kept (7 days). Audited (`EXPORT_DOWNLOADED`).
- `200` file (format from the stored export); `403 FORBIDDEN` without the export permission; `404` (also "no longer kept"); `500 SYSTEM_ERROR`.

### GET `/api/reports/[key]`
- Auth: `requireApiArea("users")`, then `canUseReports` and `canExport`. 20 exports a minute (`429 RATE_LIMITED`, no `Retry-After` here). Scoped to the person on the server. Audited (`REPORT_EXPORTED`: key, format, rows; never the data).
- Query: `format` = `csv` (default), `xlsx` or `pdf`; the report's own filters are passed through `cleanQuery`.
- `200` file; `403`; `404` (unknown report); `500 SYSTEM_ERROR`.
- v1.108.0 (D-622..D-624): the query may also carry the column choice (`cols` = column keys in order, dot-separated, ≤ 600 chars; `group` = a column key; `agg` = `count` | `sum` | `avg` | `min` | `max`) and the module filters of a register report (every parameter its module's `QuerySpec` knows, codes ≤ 40 plain characters, text ≤ 100 without control characters or angle brackets); `sortBy` / `dir` now order the file as on screen. New keys (each built by its module's exporter, module gate `exporter.allowed` checked first, `404` otherwise): `approval_register`, `task_analytics_register`, `information_item_register`, `information_recipients`, `information_deliveries`, `meeting_register`, `meeting_actions`, `people_register`, `sla_breaches`, `dq_issues` (IT), `attention_register`. A register report's file header names the scope and period its module used. Auth, limits, caps and audit unchanged.

### GET `/api/analytics/export`
- Auth: `requireApiArea("users", page users.analytics)`, or with `base=admin` `requireApiArea("admin", page admin.analytics)`; then `featureOn("analytics")` and `canExport`. 20 a minute. Audited (`ANALYTICS_EXPORTED`).
- Query: `kind` = `employees` | `departments` | `monthly` (required); `scope`, `period`, `from`, `to`; for employees `q` (person search, up to 60 chars) and `sort`. The scope is resolved on the server, so editing the link can't widen it.
- `200` CSV with a header block (board, scope, period, filters, generated by/at); `403`; `404`; `429`; `500 SYSTEM_ERROR`.
- v1.105.0 (D-581, TD-075 partly closed): `employees` and `departments` answer `308` to `/api/analytics/people/export?kind=employees|departments&format=csv` with `scope`, `period`, `from`, `to`, `compare`, `q`, `sort`, `dir` (relative `Location`; the old sort values map to the same columns); `departments` stays `404` outside Whole organisation / My department(s). Only `monthly` is still answered here (until Trends moves, v1.106).
- v1.109.0 (D-632, TD-075 closed): the address only redirects. After sign-in, the Analytics feature and Can export (`403` otherwise), `monthly` answers `308` to `/api/analytics/trends/export?kind=monthly&months=24&format=csv` (with `scope` when given); the old monthly calculation is removed. `employees` / `departments` unchanged (308 to People).

### GET `/api/analytics/<module>/export` (v1.101.0, D-541)
- One handler for every Analytics module (`server/analytics/core/export.ts`; exporters in `server/analytics/modules/exporters.ts`; today `tickets`). Auth: `requireApiArea("users", page users.analytics)`; then a module that exports and a known `kind`, `featureOn("analytics")`, the module's own check (Tickets: `hasModule TICKET`) and `canExport`. 20 a minute (`report-export`). The module's loader re-resolves the scope from the person's scopes (a forged `scope=` falls back) and validates every filter through the module's spec. Audited (`ANALYTICS_EXPORTED`).
- Query: `kind`, `format=csv|xlsx`, plus the page's own parameters.
- v1.113.0 (D-656..D-658): Approval Analytics (page and `approvals` export) also reads `priority` (a priority label, at most 100 characters; `__none` = no priority, `__hidden` = a confidential priority the caller may not see) and `department` in every scope except My tasks (`none` = the raiser has no department); both only narrow the re-resolved scope. New register `view` `pending_all` = requests IN_PROGRESS or ON_HOLD (the pending approvals matrix on `/users/menu/approvals` links here, `?scope=…&tab=register&view=pending_all&department=…&priority=…`).
- v1.102.0 (D-549): `approvals` (`hasModule APPROVAL`; kinds `register` (the register view in `view`), `approvers`, `steps`) and `tasks` (`hasModule TASK`; kinds `register`, `workload`). Audit entity ids `analytics:approvals:<kind>` and `analytics:tasks:<kind>`.
- v1.106.0 (D-603, D-608): `trends` (everyone with Analytics, as the old Trends board; kinds `monthly` (12 / 24 / 36 months in `months`), `comparative` (`basis` = period | month | quarter | fy), `forecast`) and `quality` (IT Admin and Super Admin, and the loader answers nothing without the Whole organisation view; kinds `issues` (the Issue Register with `check`, `qmod`, `sev`, `st`, `dview`, `dept`, `assignee`, `q`, `sort`, `dir`) and `history` (the events with `ev`)). Audit entity ids `analytics:trends:<kind>`, `analytics:quality:<kind>`. The old `/api/analytics/export?kind=monthly` redirects here since v1.109.0.
- v1.104.0 (D-569, D-572): `executive` (everyone with Analytics, as the old Overview; kinds `departments` (the Department performance table, Whole organisation and My department(s) only) and `attention` (the Management Attention register with `amod`, `delay`, `q`, `sort`, `dir`)). Audit entity ids `analytics:executive:<kind>`.
- v1.105.0 (D-578, D-581, D-586): `people` (everyone with Analytics; the rows are the people of the re-resolved scope; kinds `employees` (Employee Performance), `departments` (Department Performance, empty outside Whole organisation / My department(s)) and `register` (the Employee Register with `group` = `employee` | `department` | `hod` | `manager`); `dept`, `q`, `sort`, `dir` as on the page) and `sla` (kinds `breaches` (the Breach Register with `view`, `smod`, `sev`, `dept`, `person`, `prio`, `q`, `sort`, `dir`) and `compliance` (Module Compliance; Information listed as not available)). Audit entity ids `analytics:people:<kind>` and `analytics:sla:<kind>`.
- v1.103.0 (D-558, D-562): `information` (`hasModule INFORMATION`; kinds `register`, `recipients`, `deliveries`, `employees`) and `meetings` (`hasModule MEETING`; kinds `register`, `actions`, `owners`). Audit entity ids `analytics:information:<kind>` and `analytics:meetings:<kind>`. Tickets: the register `view` may be `closed` (closed in the period by the closing date, D-564).
- `200` CSV (header block) or XLSX; at most 5,000 rows; `403` (no Can export); `404` (unknown module, module that doesn't export, unknown kind, analytics off, module missing, not signed in); `429`; `500 SYSTEM_ERROR`.

### GET `/api/analytics/tickets/export` (v1.99.0, D-515; since v1.101.0 the shared handler above for `tickets`)
- Auth: `requireApiArea("users", page users.analytics)`; then `featureOn("analytics")`, the Ticketing module (`hasModule TICKET`) and `canExport`. 20 a minute (the shared `report-export` bucket). Audited (`ANALYTICS_EXPORTED`, entity `analytics:tickets:<kind>`).
- Query: `kind` = `register` | `overdue` | `performance` | `status` | `assignees` | (v1.112.0, Time Analysis) `time_register` | `time_employees` | `time_departments` | `time_categories` | `time_priorities` (required); the Time Analysis kinds also read `tview`, `tband`, `wd`, `hr`, `hb`, `tsort` and `assignee` (validated by `TIME_QUERY_SPEC`, only narrowing); `format` = `csv` (default) | `xlsx`; the board's own parameters: `scope`, `period`, `from`, `to`, `compare`, `cat`, `form`, `dept`, `prio`, `group`, and for the register `view`, `assignee`, `requester`, `tstatus`, `timely`, `q`, `sort`, `dir`. The scope is resolved on the server from the person's own scopes (`resolveScope`), so a hand-edited link can't widen it; every other value is validated (`parseTicketBoardQuery`) and only narrows.
- `200` CSV (a header block: title, scope, period, generated by/at) or XLSX (`server/reports/export.ts`); at most 5,000 rows (the file says when it was cut); `403` (no Can export); `404` (unknown kind, analytics off, no Ticketing module); `429`; `500 SYSTEM_ERROR`.

---

## Admin (`/api/admin/...`)

### GET `/api/admin/dashboards/[slug]`
- Auth: `requireApiArea("admin", { page: "admin.dashboards" })`. 20 a minute. Audited (`DASHBOARD_EXPORTED`).
- Query: dashboard filters (date range etc., read by `parseDashboardFilter`).
- `200` CSV `ars-<slug>-<from>-to-<to>.csv`; `404` (unknown slug or denied); `429`.
- v1.107.0 (D-619): kept unchanged for old links; the pages now download through `/api/admin/insights/<tab>/export`.

### GET `/api/admin/insights/[tab]/export` (v1.107.0, D-619)
- `tab`: `summary` (page key `admin.insights`), `utilisation` / `departments` / `approvers` / `raisers` (`admin.dashboards`), `workload` (`admin.workload`), `ai` (`admin.ai_analytics`). Auth: `requireApiArea("admin", { page })` (the API paths are mapped to the same keys in `server/authorization/pages.ts`), then the Can export permission (`403`), 20 downloads a minute per person (`report-export:<id>`, `429`).
- Query: `kind` (summary: `overdue`, `levels`, `months`; each dashboard: `table`; workload: `people`; ai: `providers`, `people`, `departments`), `format` = `csv` (default) or `xlsx`, plus the page's own address (`period`, `from`, `to`, `compare`, `type` (-1 = custom approvals), `dept`, `q`, `sort`, `dir`, `group`), read by the same spec and loaders as the page.
- `200` the file (`admin-<tab>-<kind>-…`), at most 5,000 rows (the file says when it was cut), with the heading lines of the Analytics exports; audited as `ANALYTICS_EXPORTED` (entity `admin:<tab>:<kind>`). `404` for an unknown tab or kind, someone outside the Admin area or a hidden page; `500` with a reference if the build fails.

### GET `/api/admin/import/[kind]`
- Auth: `requireApiArea("superadmin")` (v1.84.0, D-411: Import data is the Super Admin's alone; the address is unchanged).
- `kind`: an import kind (`isImportKind`). Query: `type` = `template` (header row only) or `data` (current records, audited as `IMPORT_DATA_DOWNLOADED`).
- `200` CSV; `404` for anything else.

### GET `/api/admin/records/[kind]`
- Auth: `requireApiArea("admin", { page: "admin.records" })` and `canExport`. 20 a minute. Audited (`RECORDS_EXPORTED`).
- v1.46.0 (PB-34): the requests CSV has an **Amount** column after Approval type. A confidential amount reads `Hidden` unless the caller's roles may see confidential values (`rolesSeeConfidential`), the same rule as on screen (`server/records/columns.ts`, `server/records/amount.ts`).
- `kind`: `requests` | `tasks` | `information`. Query: the register's filters (`readRecordFilter`).
- `200` CSV with a UTF-8 byte-order mark (for Excel); header `X-Rows-Truncated: 1` when cut short; `404`; `429`.

### GET `/api/admin/workflows/[id]/export`
- Auth: `requireApiArea("admin", { page: "admin.workflows" })`. Audited inside `exportApprovalType` (`WORKFLOW_EXPORTED`).
- `id`: up to 10 digits (approval type). Exports the live version.
- `200` JSON file `approval-type-<code>-v<n>.json`; `400 VALIDATION` when the workflow points at inactive or missing items; `404`; `500 SYSTEM_ERROR`.

---

## Super Admin (`/api/superadmin/...`)

### GET `/api/superadmin/audit`
- Auth: `requireApiArea("superadmin")`. The export is itself audited (`AUDIT_EXPORTED`).
- Query: `from`, `to` (`YYYY-MM-DD`; default the last 30 days, India time), `action` (optional, `A–Z` and `_`).
- `200` CSV, at most 50,000 rows; `404`.

---

## Dealer 360 (`/api/dealer-360/...`, v1.120.0, D-707..D-713)

Read-only, GET only. Both use `requireApiArea("users", { change: false, page: "users.dealer360" })` (any failure, including no session, answers `403 FORBIDDEN`), then `server/salesforce/dealer360.ts`: the person's Salesforce scope (`salesforceScopeOf`; Super Admin = ALL), the Salesforce connection, a limit of 30 requests a minute a person, and the person's Salesforce user (OWN, matched by email). Nobody sends SOQL: the query is built from `server/salesforce/dealer360-config.ts` and validated input, runs WITH USER_MODE, and never names a Customer KYC field (Aadhaar, PAN, party bank name, bank account number, IFSC, MICR), a password or session field, or VAN Number. Answers are cached in memory for 3 minutes per scope and Salesforce owner; nothing is stored in the database. `Cache-Control: no-store`.

Errors (`{ success: false, error: { code, message, requestId } }`): `NO_ACCESS` 403 (scope None), `NOT_MATCHED` 403 (OWN, the email matches no single active Salesforce user), `NOT_FOUND` 404, `RATE_LIMITED` 429, `NOT_CONNECTED` 503 (the Super Admin disconnected Salesforce), `UNAVAILABLE` 503 (reconnect needed, outage, API limit). Messages are plain words.

### GET `/api/dealer-360/accounts`
- Query: `q` (≤ 80 characters; account name, customer code or city contains it), `category`, `status`, `region` (exact values, ≤ 120), `page` (1..81; 25 a page; Salesforce's OFFSET stops at 2,000).
- `200 { success: true, data: { scope: "OWN" | "ALL", columns: [{ name, label, kind }], rows: [{ id, values: { <field>: string | number | boolean | null } }], total, page, pages, capped, facets: { categories, statuses, regions } } }`. Lookups (Region, City, Employee) are names, never ids. Columns the connected Salesforce user can't read are left out.

- v1.121.0 (D-719): `fresh=1` = Refresh (skips the 3-minute copy, reads Salesforce, replaces the copy; also the filter choices). Every answer has `fetchedAt` (ISO time the rows were read from Salesforce); a Refresh adds `refresh: { status: "REFRESHED" | "COOLDOWN" | "UNAVAILABLE", message }` (COOLDOWN: the same person refreshed within 5 s, answered from the copy; UNAVAILABLE: Salesforce unreachable, the earlier copy with a notice; with no copy, the usual 503). Refresh counts toward the 30 a minute (429).

### GET `/api/dealer-360/accounts/[id]`
- `id`: an Account id (`001…`, 15 or 18 characters); anything else is 404. OWN scope: an account the person doesn't own is 404 (never "not yours").
- v1.121.0 (D-719): `fresh=1` as for the list (Refresh; `fetchedAt`, `refresh`).
- v1.122.0 (D-720..D-727): the answer also carries `values` (every readable configured field by API name, lookups as names; never KYC) and `insights`: `monthly` = `{ source: "INVOICES", unit: "MT", labels (Apr…Mar), currentLabel, previousLabel, current[12] (null = month to come), previous[12], currentTotal, previousTotal, previousSamePeriod }` or `{ source: "YEARLY", reason: "NOT_READABLE" | "UNAVAILABLE" }`; `activity` = `{ source: "HISTORY" | "DERIVED", events: [{ at, title, detail? }] }` (at most 5); `links` = `{ parent, visit, employee, mde }` (an in-app path for the parent, Lightning addresses for the others, or null). Two extra Salesforce reads, after the account is found and cached with it (Refresh renews them): `SELECT CALENDAR_YEAR(Invoice_Date__c), CALENDAR_MONTH(Invoice_Date__c), SUM(Total_Weight_in_MT__c) FROM Invoice__c WHERE Dealer_Distributor__c = :id AND <two financial years> AND Status__c != 'Canceled' [AND Dealer_Distributor__r.OwnerId = :owner] WITH USER_MODE GROUP BY …` and `SELECT Field, OldValue, NewValue, CreatedDate FROM AccountHistory WHERE AccountId = :id AND Field IN (<shown fields>, 'created') WITH USER_MODE ORDER BY CreatedDate DESC LIMIT 25`. Either failing never fails the request.
- `200 { success: true, data: { id, name, scope, salesforceUrl, sections: [{ key, title, fields: [{ name, label, kind, wide, value }] }] } }`. `salesforceUrl` is the record in the org's Lightning (null for an unknown instance). Writes one audit row `DEALER360_ACCOUNT_VIEWED` (entity `SALESFORCE_ACCOUNT`, the id; no account data).

### GET `/api/dealer-360/accounts/[id]/performance` (v1.123.0, D-728..D-732)
- `family`: `sales` (Dealer Targets, Dispatch Orders, Invoices) or `sss` (Secondary Orders, Site Leads); anything else is `400 VALIDATION_ERROR`. `fresh=1` = Refresh (as for the account). The account is read first with the same checks (NONE = 403, OWN and someone else's account = 404, 30 a minute, audited as `DEALER360_ACCOUNT_VIEWED` with `metadata.view`).
- One aggregate SOQL per source (COUNT and SUM grouped by `CALENDAR_YEAR` / `CALENDAR_MONTH` of its date; a date-time through `convertTimezone`), the account's lookup, the last five Indian financial years, the source's record-type / status rules, OWN adds `<lookup>.OwnerId`, WITH USER_MODE. Rules: `server/salesforce/dealer360-performance-config.ts`.
- `200 { success: true, data: { id, name, scope, family, fetchedAt, refresh?, performance: { family, currentFy, monthIndex (0 = April), years: [start years, newest first], unit: "MT", sources: [{ key, label, status: "OK" | "NOT_READABLE" | "UNAVAILABLE", hasQuantity, hasValue, years: [{ fy, label, months: [12 × ({ count, quantity, value, converted?, convertedQuantity? } | null = a month to come)], total, groups? (site leads by status) }] }] } } }`. Quantities in MT, values in ₹; `null` = the field isn't readable. Never KYC, never a single record.

### v1.126.0 changes (D-753..D-764)
- **`GET /api/dealer-360/accounts/[id]`** takes `view` = `overview` (default) | `yearly` | `monthly` | `site-leads` | `secondary-orders` | `executives` | `details` (old `sales-yearly`, `sss-yearly`, `sales-monthly`, `sss-monthly` map to `yearly` / `monthly`; anything else = overview), and `sub` = `self` (default) | `all` | a sub-account id (an Account whose `ParentId` is this account; anything else = self). List tabs take `fy` (a start year or `all`), `from`, `to` (YYYY-MM-DD), `exec` (an Employee__c id), `status`, `sstatus`, `q` (≤ 80), `p` (page, 25 a page), and `lead` / `order` (a Site_Lead__c / Secondary_Order__c id) for a detail; every value is validated, picklist values must be Salesforce's own. The answer adds `selection` (`{ sub, label, ids, accounts: [{ id, name, code }] }`), `assigned` (`{ sales, mde }`: `{ id, name, designation, url }` or null; names from Employee__c, never the code), `performance` (`{ sales, sss }` on overview / yearly / monthly) and, per tab, `siteLeads`, `siteLead`, `secondaryOrders`, `secondaryOrder`, `executivePerformance` (each `{ status: "OK" | "NOT_READABLE" | "UNAVAILABLE", … }`; a lead or order outside the selected accounts is `NOT_FOUND`). `insights.monthly` is removed (the Overview chart uses `performance.sales`). Executive lookups in `values` are names. The audit row's metadata is `{ scope, view, sub: "self" | "all" | "one" }`.
- Reads (all WITH USER_MODE, all through `assertSafe`, read-only): `Account` (`ParentId` children, at most 199), `Site_Lead__c`, `Secondary_Order__c`, `Visit__c`, `Employee__c` (`Name` is never shown, only `Employee_Name__c` and `Designation__c`; `Password__c` and `Session_ID__c` are never read), `Site_Lead__History`, `Secondary_Order__History`; a site contact's name or mobile is never read. The rows of one page are kept in the 3-minute memory copy with the account (D-763), never in the database.
- **`GET /api/dealer-360/accounts/[id]/performance`**: `family` as before; `sub` as above (`IN (…)` over the selected accounts, each record once). Sales = Dealer Targets (`Target__c`) and Invoices booked against a Dealer Target (`Dealer_TargetInvoice__r.Dealer__c`, `Total_Quantity__c`, `Status__c != 'Canceled'`); Dispatch Orders and every value (₹) measure are removed (`hasValue: false`, `value: null`). SSS adds `convertedQuantity` (`Conversion_Quantity__c`). The answer adds `sub` and `accounts`.

## Pic bot (`/api/ai/...`)

All three use `requireApiArea("users", { change, page: "users.ai_assistant" })` and then `aiAccess` (`server/ai/api.ts`), which reads the person's chat modes now. Who is asking always comes from the session, never the body. Denied: `404`.

### POST `/api/ai/chat`
- Body (zod): `{ conversationId: number | null, mode?: "GENERAL" | "APPROVAL" | "TASK" | "INFORMATION" | "SALESFORCE" | "COMBINED" | null, question: string (≤ 20,000), requestKey: uuid }`. Bad body or a mode not allowed: `400 VALIDATION_FAILED`.
- The browser can cancel the request; the provider call is then aborted.
- v1.119.0 (D-694, D-697): `COMBINED` is the **All modules** chat (offered first; `ai.all_modules_chat`, default ON). Each assistant message's `evidence[]` item is `{ tool, label, source, asOf, modules, links }` (`modules`: the modules that lookup read, for the Sources line; `links`: in-app paths only). The data read is never sent to the browser.
- Success: `200 { success: true, data: { conversationId, duplicate, messages } }`.
- Refused by the assistant: `{ success: false, error: { code, message }, data: { conversationId, messages } }` with status by code: `EMPTY` 400, `NO_ACCESS`/`MODE_DENIED`/`MODE_REVOKED` 403, `NOT_FOUND` 404, `LEGACY`/`IN_PROGRESS` 409, `TOO_LONG` 413, `RATE_LIMITED`/`DAILY_LIMIT`/`PERSON_BUSY` 429 (`Retry-After: 60`), `CANCELLED` 499, `STOPPED`/`SERVER_BUSY`/`NO_PROVIDER` 503, other 502. Unexpected error: `500 FAILED`.

### GET `/api/ai/conversations`
- Returns `{ stopped, modes: [{ mode, label }], conversations: [{ id, title, mode, updatedAt, usable }] }` (latest 30, own only).

### GET, PATCH, DELETE `/api/ai/conversations/[id]`
- `id`: up to 12 digits; another person's chat is `404`.
- GET: `{ id, mode, usable, messages }`.
- PATCH body: `{ title?: string (1–200) }` or `{ pinned?: boolean }`. Bad: `400 VALIDATION_ERROR`. Answer `{ id, title, pinned }`. Audited.
- DELETE: `{ deleted: true }`. Audited.

---

## Integrations (OAuth)

These answer with redirects. Denied: `404` JSON.

### GET `/api/integrations/google-calendar/connect`
- Auth: `requireApiArea("users", { change: true, page: "users.profile" })`. 10 a minute per person.
- Success: `303` to Google's consent screen, with a nonce cookie (HttpOnly, path `/api/integrations/google-calendar`, 10 minutes). Over limit or not set up: redirect to `/users/profile/calendar?error=LIMIT` or `?error=UNAVAILABLE`.

### GET `/api/integrations/google-calendar/callback`
- Auth: `requireApiArea("users", { change: false })`. Query from Google: `code`, `state`, `error`. The state must be the person's, unused, unexpired and match the nonce cookie. Tokens are stored encrypted on the server.
- Redirect to `/users/profile/calendar?connected=1` or `?error=<reason>`; clears the nonce cookie; `Referrer-Policy: no-referrer`.

### GET `/api/integrations/salesforce/connect`
- Auth: `requireApiArea("superadmin")`. Starts OAuth 2.0 with PKCE; the state is tied to this Super Admin for 10 minutes. Audited.
- `303` to Salesforce; not set up: redirect to `/superadmin/connections/salesforce?salesforce=CONFIG`; error: `?salesforce=ERROR`.

### GET `/api/integrations/salesforce/callback`
- Auth: `requireApiArea("superadmin")`. Query: `code`, `state`, `error`. Code exchanged with the PKCE verifier; tokens stored encrypted. Audited (connected or failed).
- Redirect to `/superadmin/connections/salesforce?salesforce=CONNECTED` or `?salesforce=<reason>`; `Referrer-Policy: no-referrer`.

---

## Phone and desktop notifications, request progress (v1.41.0, D-252, D-253)

Push uses standard Web Push with VAPID; the server queues one delivery per device (`notification_deliveries`, channel `PUSH`) and the job runner and an in-process drain send them. The owner of a device is always the signed-in person; no request can name another person.

### GET `/api/push/key`
- Auth: `requireApiArea("users")`. `{ enabled, publicKey }`. `enabled` is false when push is off or has no keys.

### POST `/api/push/subscribe`
- Auth: `requireApiArea("users")`.
- Body: `{ subscription: { endpoint, keys: { p256dh, auth } }, installed, permission, touch }`.
- The endpoint must be a browser push service (Google, Mozilla, Microsoft, Apple); anything else is refused, so the server never posts to an address of the caller's choosing.
- Rate-limited (30 a minute). Upserts by endpoint: the same browser updates its row, and another person signing in on it takes it over.
- Audited when new or moved. Answers `409` when push isn't set up.

### GET `/api/push/subscriptions`
- Auth: `requireApiArea("users")`. The caller's devices: type, browser, OS, installed, status, the push service's host, and dates.
- Never the endpoint or the keys.

### DELETE `/api/push/subscriptions/{id}`
- Auth: `requireApiArea("users")`. Removes one of the caller's own devices. Audited. Someone else's device answers `404`.

### POST `/api/push/status`
- Auth: `requireApiArea("users")`. Body `{ endpoint }`.
- Whether that browser is registered to the caller. POST, so the endpoint is never in an address or a log.

### POST `/api/push/resubscribe`
- No session, because it is called by the service worker, possibly after midnight.
- Body `{ oldEndpoint, subscription }`.
- Proven by the old endpoint. It can only swap that row's endpoint and keys; the owner never changes.
- Rate-limited per IP; listed in the route inventory test.

### POST `/api/push/test`
- Auth: `requireApiArea("users")`. Sends "Test notification" to the caller's Inbox and devices. 5 a minute.

### GET `/api/requests/{id}/progress`
- Auth: `requireApiArea("users")` plus the request page's record check (requester, a participant, IT, an FYI recipient or a background-task holder); anyone else gets `404`. Any failure also answers `404` (nothing about the record leaks).
- Answers `{ road, updatedAt, journey }`: the road's checkpoints, the van's place, levels done, percent and outcome, from the same level map as the page; v1.44.0 (D-273) `journey` adds the request's linked work tasks (`tasks`: status, assignee, due, overdue, `blocking`), its FYI messages with delivery per person (`fyi`: DELIVERED / PENDING / FAILED), `cursor` (the newest `approval_events` id: older answers are ignored) and `version`. Polled every 10 s while the page is visible (at once on return and reconnect). Read-only: it changes nothing. See `docs/journey/ARS_APPROVAL_JOURNEY.md`.
- Rate-limited (60 a minute).

### Server actions
- `/admin/setup/notifications`: `previewBroadcastAction` (who an audience reaches) and `sendBroadcastAction` (IT Admin and Super Admin; 5 a minute; audited `NOTIFICATION_BROADCAST`; queued through the notification outbox).
- `/superadmin/connections/email`: `generatePushKeysAction` (Super Admin; keys saved through the settings store, audited).
- `/users`:
  - `dismissInstallInviteAction` ("Maybe later" remembered on the account);
  - `saveListColumnsAction` (a list's columns);
  - `qualityIssueAction` (v1.106.0, D-607, D-608; `app/users/analytics-actions.ts`): `{ issueId, action: assign | comment | fix | verify | reopen, version, assigneeId?, note? }` → `{ ok, message, version?, conflict? }`. Page users.analytics, the analytics switch and the Whole organisation view (the Data Quality board) are checked on the server; the move from the issue's status, `row_version` (conflict), assignees = active IT Admin / Super Admin, a live re-check of the record before fix and verify, a different person to verify, a note for comment and reopen. One append-only event and one audit entry (`DQ_ISSUE_*`) per action;
  - `qualityRunChecksAction` (v1.106.0): runs the 14 checks now (the same detection run as the daily job; one at a time); audited `DQ_CHECKS_RUN`.

---

## Jobs, webhooks and health

These are called by machines. The middleware's cross-site check doesn't apply to `/api/jobs/` and `/api/webhooks/`. A wrong or missing secret looks like a missing route (`404`).

### POST `/api/jobs/run`
- Auth: header `x-job-secret` equal to the `JOB_RUNNER_SECRET` env var (never put the value in a file in the repository). Unset secret: always `404`. cPanel cron calls it every 5 minutes (see `docs/DEPLOYMENT.md`, Part I).
- No body. Runs each automation separately (one failure doesn't stop the rest), records the runner heartbeat, and alerts the Super Admin on failures.
- `200 { success: true, data: <run report: runRef, failed, ...> }`; `500 SYSTEM_ERROR`. The full report shape comes from `runAutomations` (`server/ops/automation.ts`) and isn't listed here.

### POST `/api/webhooks/ceoitbox`
- Auth: header `x-webhook-secret` equal to the setting `whatsapp.webhook_secret`. 600 calls a minute in total.
- Body: CEOITBox receipt JSON (read by `parseReceipts`), up to 256,000 characters. Receipts only move a delivery forward (SENT → DELIVERED → READ).
- `200 { success: true, data: { receipts, updated } }`; `400 INVALID` (not JSON); `404`; `413 TOO_LARGE`; `429`; `500`.

### POST `/api/webhooks/google-calendar`
- Auth: Google's channel headers (`x-goog-channel-id`, `x-goog-resource-id`, `x-goog-channel-token`, `x-goog-resource-state`) must match a live connection; the token is compared by hash. 1,200 a minute.
- No body (a notification is only a signal). Queues one sync.
- Empty answers: `200`, `404` (unknown channel), `429`, `500` (Google retries).

### GET `/api/health`
- Public, cheap, says nothing private. For an uptime monitor.
- **v1.71.2 (D-389, QA L-4):** an anonymous caller gets only `{ status, version }` (same 200 / 503), and at most 60 checks a minute per address (`429` after). The full body below is for a signed-in Super Admin, or a caller sending `x-health-secret` equal to the env var `HEALTH_SECRET` (24+ characters; compared in constant time; unset = Super Admin only). Signed-in people are not counted per address.
- `200` when the database answers, `503` when it doesn't. Body (no envelope): `{ status: "ok" | "error", version, database: "ok" | "down", dbClockOffsetMinutes, jobRunner: "OK" | "LATE" | "NEVER" | "UNKNOWN", storage: "ok" | "failed", backupAgeHours, degraded, ms }`. `LATE` means no run in the last 15 minutes and also alerts the Super Admin after the answer is sent. `dbClockOffsetMinutes` (v1.43.0, QA-DB-02): the database session clock minus UTC; anything but `0` means some times are stored in two clocks.

### GET `/api/health/deep`
- Public (D-246), for an uptime monitor that should alert on more than "the site answers". v1.71.2: anyone gets `{ status: "ok" | "degraded" }` with the same status code; the full body (as `/api/health`) only with the Super Admin session or `x-health-secret`; 60 a minute per address. Full body: `503` when `degraded` (database down, job runner late or never run, files can't be written, or the newest backup older than 26 hours).

---

## Not covered or not verified

- Exact query fields for report, dashboard and records filters live in `server/reports/run.ts` (`cleanQuery`), `server/dashboards/filters.ts` and `server/records/filters.ts`; only the route-level fields are listed here.
- The full `jobs/run` report shape and the CEOITBox receipt body format were not traced.
- Which modules the page rules need (for example for Pic bot) is decided in `server/authorization/page-access.ts` and the page catalogue, not in the routes.

## GET /api/calendar/{secret}.ics (v1.70.0, D-383)

A person's calendar feed (iCalendar, RFC 5545) for calendar apps. Public (no session): the `{secret}` (43 characters, 256 random bits, base64url; `.ics` optional) is the key. It is shown once when the person makes it (**Task Summary → Calendar feed** or **Project settings → Calendar feed**); only its SHA-256 hash is stored. Making a new one stops the old one; **Stop the address** stops it.

- **Answer:** `200` with `Content-Type: text/calendar; charset=utf-8`, `Cache-Control: private, no-store`: a `VCALENDAR` (`X-WR-CALNAME` "My Tasks (ARS-CMS)" or "<project> (ARS-CMS)", refresh hint 1 hour) with one all-day `VEVENT` per open task (Open, In progress, Blocked) with a due date, on its due day (India): `UID task-<id>@ars-cms`, `SUMMARY` "<task number> <title>", `DESCRIPTION` assignee, priority and link, `URL`. At most 1,000 events, soonest first. Text is escaped and lines folded at 75 octets.
- **What it lists is decided at each request:** My Tasks = open tasks assigned to the person; a project = the project's open tasks and subtasks the person may see now. The person must still be active, with Tasks (and Projects for a project feed), and the **Projects E** switch on; the project must still be visible to them.
- **Errors:** `404` (plain text) for an unknown, stopped or no-longer-allowed address; `429` more than 30 requests a minute for one address.
- Read-only: there is no way to change anything through it.

## GET /api/work/calendar (v1.75.0, D-399)

Signed in (users area). The organisation's holidays from about 400 days back to 800 days ahead as `{ "holidays": { "YYYY-MM-DD": "Name" }, "workingWeekdays": [1, 2, 3, 4, 5, 6] }` (0 = Sunday; empty = every day works), for the shared date picker's dimmed days. `Cache-Control: private, max-age=300`. `404` when not signed in. Nothing is changed or audited.

## GET /api/work/projects/{id}/time (v1.71.0, D-384)

Signed in (users area, Tasks, Projects module, **Projects E** switch). Anyone who sees the project. A CSV (with a BOM; formula-looking cells prefixed with ') of the time entries on the project's tasks and subtasks that the person may see, stopped entries only: Date (India day), Person, Task ID, Task, Section, Hours (2 decimals), Minutes, Note, How (By hand / Timer), Logged on. Ordered by day and person; at most 20,000 rows. `404` not found or switched off, `429` more than 10 downloads a minute (shared with the export). Audited (`PROJECT_TIME_EXPORTED`).

**`/api/files/{id}` (v1.71.0):** a file on a project message (`record_files.entity_type` PROJECT_MESSAGE) opens for anyone who sees the message's project while the message (and its conversation) is not deleted; otherwise `404` (audited `RECORD_FILE_ACCESS_DENIED`).

**`/api/files/{id}` (v1.92.0, D-439):** a ticket file also opens for an active collaborator on that ticket (`ticket_collaborators`, not removed), with or without the Ticketing module (a Commenter downloads); internal-remark files never; a removed collaborator or another ticket's file: `404` (audited). **Server actions** (no HTTP API): `addTicketCollaboratorsAction` / `removeTicketCollaboratorAction` in `app/users/tickets/actions.ts` (form fields `ticketId`, `collaborator` × n / `userId`); the service decides who may (`server/tickets/collaborators.ts`).

## GET /api/work/projects/{id}/export?format=csv|xlsx|json (v1.70.0, D-383)

Signed in (users area, Tasks, Projects module, **Projects E** switch). `csv` and `xlsx`: anyone who sees the project; the List's columns (Task ID, Name, Section, Assignee, Assignee email, Due date, Start date, Priority, Status, Completed on, Parent task, Tags, Description) and every custom field as shown, for tasks and subtasks the person may see (CSV with a BOM; cells that start with = + - @ are prefixed with ' so spreadsheets don't run them). `json`: owners and editors; the full structure in the template shape (`version: 2`, see DATA_MODEL). `404` not found, `403` not allowed, `429` more than 10 downloads a minute. Audited (`PROJECT_EXPORTED`).

## POST /api/webhooks/automations/{token} (v1.68.0, D-380)

The incoming webhook of one project automation whose trigger is **Web request received**. Public (no session); the `{token}` (22 characters, 128 random bits) is shown on the rule's page after publishing. "Not found" (404) for an unknown token, a rule that isn't a published webhook rule, or while the **Projects D, automations** switch is Off.

**Authentication** (either; both compared in constant time):
- `X-ARS-Signature: sha256=<hex HMAC-SHA256 of the raw request body, keyed with the rule's secret>`
- `Authorization: Bearer <the rule's secret>`

The secret (`whsec_…`) is shown once when the rule is first published or when **Make a new secret** is used; it is stored encrypted.

**Body** (JSON object, at most 16,000 bytes):
- Create mode: `title` (or `name`, required, ≤ 200), `description` (≤ 4000), `dueDate` (`YYYY-MM-DD`; default 3 working days from today), `priority` (`NORMAL`, `ELEVATED`, `IMPORTANT`, `HIGH`, `URGENT`). The task goes to the rule's section (or the first), assigned to the rule's chosen person (or its owner).
- Update mode: `task` (the task number `TSK-…`, or the value of the project's ID field such as `PO-12`; required), and optionally `title`, `dueDate`, `priority`.
- Optional header `Idempotency-Key` (8–100 of `A-Z a-z 0-9 _ . : -`): the same key again returns the first answer and does nothing twice.

Then the rule's steps run on that task, with the rule owner's rights.

**Answers:** `201` created / `200` updated: `{"success": true, "data": {"taskId", "taskNo", "created", "run": "SUCCEEDED" | "FAILED" | "SKIPPED" | "ALREADY_RECEIVED", "error"}}`; `400` not a JSON object or a bad field; `401` signature or token missing or wrong; `404` not found (or no task with that number / ID); `409` rule switched off or paused; `413` body too large; `422` the task couldn't be created or changed (the reason); `429` more than 60 calls a minute for the rule (or the app-wide webhook limit). Every call is logged on the rule (accepted bodies kept 30 days).

Example: `curl -X POST "$URL" -H "content-type: application/json" -H "authorization: Bearer $SECRET" -d '{"title":"New order 4411","dueDate":"2026-12-01"}'`


## Backup, restore & migrate (v1.81.0, D-408)
Super Admin only (a plain `404` for anyone else, and while `features.backup_centre` is OFF). Same-site requests only. Answers use the usual envelope; nothing returned or logged holds a passphrase or key, except the secrets call below, which returns the package's server secrets to the Super Admin's screen.
- `GET /api/superadmin/backup-centre/runs`: packages on the server and the latest 25 runs.
- `POST /api/superadmin/backup-centre/runs` with `{action: "backup", include: "full"|"database", keepOnServer, copyToDrive, passphrase}`, `{action: "verify", name, passphrase}`, `{action: "restore", verifyRunId, mode: "full"|"database"|"files"|"tables", tables, confirm: <DB_NAME>, acceptWarnings, passphrase?}`, `{action: "drive-copy", name}` or `{action: "drive-fetch", fileId, name, size}`: starts a run, does its first step, returns `{run, token}`.
- `GET|POST|DELETE /api/superadmin/backup-centre/runs/{id}`: the run; one more step (`{passphrase?}`; header `x-run-token` lets the person who started a restore carry on after the switch signed everyone out); stop it (only before anything changed). `PASSPHRASE_NEEDED` (400) means type the passphrase again.
- `GET /api/superadmin/backup-centre/packages/{name}`: download (streamed; audited and alerted). `DELETE` removes it.
- `POST /api/superadmin/backup-centre/packages/{name}/secrets` `{passphrase}`: `{env, here}` (audited and alerted).
- `POST /api/superadmin/backup-centre/uploads` `{fileName, size}` → `{id, pieceSize}`; `PUT /api/superadmin/backup-centre/uploads/{id}?offset=N` with a piece (at most 8 MiB) → `{received, size, packageName}` (a piece that doesn't start at `received` isn't written: carry on from there); `DELETE` cancels.
- `GET /api/superadmin/backup-centre/drive`: the packages in the Google Drive backup folder.

### Moving between servers (v1.82.0, D-409)
- `GET|POST /api/superadmin/backup-centre/pairings`: list open codes; `{action: "create", purpose: "RECEIVE"|"OFFER", name?}` → `{code, expiresAt}` (shown once); `{action: "revoke", id}`.
- `GET /api/superadmin/backup-centre/s3`: packages in the bucket.
- `POST /api/superadmin/backup-centre/runs` also takes `{action: "send", name, url, code}`, `{action: "pull", url, code}`, `{action: "url-fetch", url}`, `{action: "s3-copy", name}`, `{action: "s3-fetch", key, size}`, `{action: "db-copy", host, port, user, database, password, confirm, targetKey?}`, `{action: "live-check", restoreRunId}`; steps take `{secret}` (the code or the target password) like the passphrase; `SECRET_NEEDED` (400) asks for it again.
- **Machine routes** (another ARS-CMS; no session; header `x-pairing-code`; 404 while the switch is off; `403 PAIRING_REFUSED`, `429 RATE_LIMITED` after 20 wrong codes per address in 15 minutes):
  - `POST /api/backup-transfer/receive` `{fileName, size}` → `{id, received}` (a RECEIVE code; again with the same code resumes).
  - `PUT /api/backup-transfer/receive/{id}?offset=N` with ≤8 MiB → `{received, size, packageName}`.
  - `GET /api/backup-transfer/offer` → `{name, size, sha256}`; `GET /api/backup-transfer/offer?offset=N&length=L` → the bytes (≤16 MiB; an OFFER code).

## Super Admin control panel (v1.94.0, D-451..D-460)
No new route handler: the control panel works through Server Actions in `app/superadmin/control/actions.ts` (`archiveAction`, `binAction`, `restoreAction`, `purgeAction`, `overrideAction`), each checking the session, the `/superadmin` area and the Super Admin role, then `server/superadmin/control/service.ts` checks the role, the reason and the item's state again under its row lock. Creating on someone's behalf adds an optional `onBehalfOf` field to the existing create actions (`submitCustomAction`, `submitRequestAction`, `createTaskAction`, `raiseTicketAction`), honoured only for a Super Admin (`server/superadmin/control/on-behalf.ts`). The route count is unchanged.

## Delegate a task (v1.97.0, D-491..D-500)
No new route handler: the task pane's Delegate dialog calls the Server Action `delegateAction` in `app/users/work/delegate-actions.ts` (`{ taskId, mode: "SUBTASKS" | "HANDOVER", people: [{ userId, dueDay }], note, key (UUID), holidayOk }`). It checks the session (`requireApiArea("users")`) and the Tasks switch, then `server/work/delegation.ts` `delegateTask` checks the person's rights on the task and every person chosen (D-495, D-496) inside one transaction with a row lock on the task. Answers `{ ok, message, value: { mode, subtaskIds, repeated? }, holiday? }`; the same `key` again answers "Already delegated" without changing anything.

## Daily overdue report (v1.100.0, D-519..D-529)
- `GET /api/overdue-report/pdf?scope=team[&team=direct|whole]` (v1.110.0, D-641; v1.113.0, D-663, D-664): the caller's own team PDF, as the WhatsApp team summary carries it. Without `team` it follows the caller's own **Team reports cover** setting (`users.team_report_scope`): DIRECT = their direct reports with overdue items (no Reports To column), WHOLE_TEAM = everyone below them at every level (with Reports To). `&team=direct` / `&team=whole` picks one explicitly (the page's toggle). Signed in; 404 when nobody in that team has anything overdue. Never for someone else's team. Since v1.113.0 every overdue PDF also has a **Sent Back for Changes** part (D-660).
- `GET /api/overdue-file/<token>` (v1.110.0, D-645): the PDF of one WhatsApp overdue message, fetched by CEOITBox / Meta. **Public** (no session): the 43-character token (256 random bits; only its SHA-256 hash is stored) is the key; one recipient, one day; works for 48 hours. Unknown, malformed or expired: 404. 60 a minute per IP, 30 per token. `Content-Type: application/pdf`, `Content-Security-Policy: default-src 'none'; sandbox`, `X-Robots-Tag: noindex`.
- `GET /api/overdue-report/pdf[?for=<userId>]`: the PDF of a person's overdue report as it is now. Signed in (users area). Without `for`: the caller's own. With `for`: only that person's reporting manager or their department's HOD; anyone else gets 404 (as for a missing report). Rate-limited with the other PDFs (20 a minute). `Content-Security-Policy: default-src 'none'; sandbox`.
- `GET /api/superadmin/overdue-report/preview?userId=<id>&format=html|pdf|team-pdf`: (`team-pdf`, v1.110.0: that person's team PDF); any person's report, as HTML (the email itself, scripts not allowed) or its PDF. Super Admin only (others 404); audited `OVERDUE_REPORT_PREVIEW`; sends nothing. A person with nothing overdue gets a plain-text "would not be sent" answer.
- Server Action `sendOverduePreviewAction` (`app/superadmin/security/general/actions.ts`, form field `userId`): emails the preview only to the Super Admin's own address. Super Admin only; 20 an hour; audited.
- The page `/users/overdue[?for=<id>]` uses the same access rule as the PDF route.

## Report Centre (v1.108.0, D-620..D-628)
- Page `GET /users/analytics/reports?tab=generate|saved|scheduled|history` (page key `admin.reports`; `requireArea("users")` then `canUseReports`, `404` otherwise). Generate: `report=<key>` plus the report's filters and `cols`, `group`, `agg`, `sortBy`, `dir`; `edit=<saved report id>` (own only). History: `page`.
- Old addresses answer `308` to it with every parameter kept: `/users/reports`, `/admin/insights/reports` → `?…`; `/users/reports/<key>`, `/admin/insights/reports/<key>` → `?…&report=<key>&tab=generate` (same `canUseReports` check first, `404` otherwise).
- Server actions (`app/users/report-actions.ts`, all re-checked on the server):
  - `createScheduleAction` / `updateScheduleAction`: `frequency` = `DAILY` | `WEEKLY` | `MONTHLY` | `QUARTERLY` | `YEARLY`; `monthDay` 1–28 for monthly, quarterly and yearly; `monthOfYear` 1–12 for yearly (D-625). Audit `REPORT_SCHEDULED` / `REPORT_SCHEDULE_CHANGED` (+ `monthOfYear`).
  - `updateReportViewAction` `{ viewId, viewName, q_* }` (owner, a report target, the report runnable now; `NAME_TAKEN` → field error). Audit `REPORT_VIEW_CHANGED`.
  - `duplicateReportViewAction` `{ viewId }` (own or shared with you; a private copy "… (copy)"; 100-view limit).
  - `deleteViewAction` unchanged (owner only); the page asks first.
- History (`server/reports/history.ts`, `listHistory(userId, page, size)`): one `UNION ALL` over `audit_logs` (`REPORT_EXPORTED`, not background), `export_jobs` and `report_runs` of the person's own schedules; newest first; nothing new stored.

## Analytics final QA (v1.109.0, D-630..D-637)
- **Report Centre links (D-633, TD-108):** every Analytics module's Export menu adds, for each list that has a register report and only for people who may use reports (`canUseReports`), a link to `/users/analytics/reports?<the page's filters>&report=<key>&tab=generate` (`reportCentreLinks` / `reportCentreHref` in `server/reports/register-reports.ts`; `tab`, `page`, `size`, `kind`, `format` dropped). Nothing new on the server: the Report Centre checks `canUseReports` and each report's module gate as before.
- **Report changes (D-633, TD-079):** `task_register` and the Task workload report leave out tasks in the Super Admin bin (`deleted_at IS NULL`), as every Analytics page does.
- **Removed (D-630, D-631):** the old Analytics Center screen (no address of its own; every old `/users/analytics?board=…` address keeps redirecting to its module, D-535) and the board loaders `employeeRows`, `departmentRows`, `slaBoard`, `monthlyActivity`. No API changed except `/api/analytics/export` above.
- **Indexes (D-634):** migration `202612031100_analytics_indexes.sql` (DATA_MODEL).

## Pictures in long text (v1.114.0, D-669)
- **POST /api/rich-images**: signed in (`requireApiArea("users")`), same-origin, rate-limited (`LIMITS.quick`) and at most 60 pictures per person per hour. Body: multipart `file` (PNG, JPG or WEBP, at most 5 MB; the type is checked by name and by the first bytes; SVG refused). Answer `{ ok: true, data: { src: "/api/rich-images/<token>" } }`; errors as `apiError` (400 with the reason, 429 when too many). Audited as `RICH_IMAGE_UPLOADED`.
- **GET /api/rich-images/{token}**: signed in; `token` is 43 base64url characters; answers the picture with `inlineHeaders` (its stored content type, `nosniff`, private cache), else 404. Download rate limit as for attachments. Listed in `lib/security/file-routes.ts`.
- Every server action and route that saves a long text now cleans it with `cleanLongText` / `fitLongText` (`lib/richtext/field.ts`): formatted values are sanitised (allowlist), limits count the words. No request or response shape changed.

## Make-changes task and respond-by (v1.127.0, D-765..D-770)
- No new route handler. `decideAction` (`app/users/actions.ts`) takes `respondBy` (`YYYY-MM-DDTHH:mm`, India time) with `decision=REQUEST_CHANGES`: empty, unreadable, not in the future or more than a year ahead answers `{ ok: false, fieldErrors: { respondBy } }`; left out (a channel that can't send it), the default is used (sent-back working days at 18:00) and marked `respondByDefault`. Ignored for other decisions.
- `decideTask` (`server/approvals/service.ts`) is now async in its validation; the engine's `REQUEST_CHANGES` keeps `respondBy` (ISO) on `state.changesRequested` and on the `CHANGES_REQUESTED` event.
- `resubmitAction` is unchanged and is also posted by the task page's "Changes requested" panel (same `RequestForm`, same checks, files, history, messages, audit); it now revalidates `/users/tasks` too.
- `overrideAction` (Super Admin) accepts `SET_RESPOND_BY` with `respondBy` (`YYYY-MM-DDTHH:mm`), `reason` and `version`; only on a request in "changes required" sent back by an approver; the task's due date follows.
- Task actions (`actOnTask`, `setTaskFields`, `deleteTask`, Super Admin task overrides, hand-over) refuse COMPLETE, REASSIGN, CANCEL, REOPEN, EDIT, due / priority / title changes and deletion on a make-changes task ("This task closes when you resubmit …"); COMMENT works.
- Audit: `CHANGES_TASK_CREATED`, `CHANGES_TASK_DONE`, `CHANGES_TASK_CANCELLED`.

## Super Admin changes to one request, grouped (v1.125.0, D-743..D-752)
- No new route handler. `overrideAction` (`app/superadmin/control/actions.ts`) accepts these request actions, each with `reason` (5–500) and `version` (stale page refused): `REMOVE_STEP` (`nodeId`), `RENAME_STEP` (`nodeId`, `label` 2–80), `CHANGE_RULE` (`nodeId`, `completion` `ALL` | `ANY_ONE` | `ANY_N`, `n` 2–20 and at most the people on it), `MOVE_STEP` (`nodeId`, `direction` `EARLIER` | `LATER`), `REMOVE_APPROVER` (`nodeId`, `userId`), `SET_STEP_DUE` (`nodeId` = the step waiting now, `dueOn` YYYY-MM-DD, today or later, within a year), `CHANGE_REQUESTER` (`userId`), `ADD_ATTACHMENT` (`files`, multipart; the usual type / size / count checks), `REMOVE_ATTACHMENT` (`attachmentId`), `HOLD`, `RESUME`, `RESTORE_TO_PROGRESS` (cancelled or rejected only), `ADD_WATCHER` (`userIds`, repeated), `REMOVE_WATCHER` (`userId`), `HIDE_COMMENT` (`commentId`).
- `overrideRequestItem` and `overrideRequest` check the Super Admin role (others: "Not found."); the Super Admin's own request is refused; everything runs under the request's row lock in one transaction (`mutate`), route changes save a new route copy (v1.124.0), and other rows (task due dates, requester, files, watchers, comments) are written in the same transaction. Answers `{ ok, message }`.
- Engine events (after `SUPER_ADMIN_OVERRIDE` with the action): `STEP_REMOVED`, `STEP_RENAMED`, `STEP_RULE_CHANGED`, `STEP_MOVED`, `APPROVER_REMOVED`; hold / resume use `PUT_ON_HOLD` / `RESUMED`; restore uses `ROLLED_BACK`. Audit: `REQUEST_SUPER_ADMIN_OVERRIDE` with `override` and the action's details.
- Comments: `changeComment` / `commentVersions` refuse a hidden comment (others: "Not found."); `listComments(requestId, { seeHidden })` returns `hidden: true` (no text) or, for the Super Admin, `{ byName, at, reason }` with the text. The route count is unchanged.

## Super Admin add a step / add an approver (v1.124.0, D-735..D-742)
- No new route handler. `overrideAction` (`app/superadmin/control/actions.ts`) accepts one more request action, `ADD_STEP`: `label` (2–80), `userIds` (repeated; 1–10 approver-eligible, active people, never the requester), `completion` (`ALL` | `ANY_ONE`), `position` (`BEFORE` | `AFTER`), `anchorNodeId` (a step not decided yet: waiting, waiting now or blocked; not the DR-02 human check), with `reason` (5–500) and `version` (stale page: "Someone else just changed this request"). `overrideRequestItem` and then `overrideRequest` check the Super Admin role; the Super Admin's own request is refused; the engine's `overrideAddStep` runs under the request's row lock in one transaction, and the request moves to a new route copy (`workflow_versions` row with `instance_request_id`, `insertRouteCopy`). Refused when the request is sent back for changes, finished, or on hold with the step placed before the step waiting now.
- `ADD_APPROVER` (unchanged fields `nodeId`, `userId`): an empty `userId` answers "Choose the person to add."; a **blocked** step is now accepted (the person unblocks it).
- Engine events: `STEP_ADDED` (`nodeId`, `label`, `position`, `anchorNodeId`, `approverIds`, `completion`, `waitingNow`, `withdrawnTaskIds`, `withdrawnApproverIds`, `setAsideTaskIds`), after the `SUPER_ADMIN_OVERRIDE` event (`action: "ADD_STEP"`). The route count is unchanged.

## Super Admin roll back (v1.121.0, D-714..D-718)
- No new route handler. `overrideAction` (`app/superadmin/control/actions.ts`) accepts two more request actions: `ROLLBACK_TO_STEP` (field `nodeId`: a step the request has reached) and `UNDO_DECISION` (optional `taskKey`: the decision the page showed; a different last decision is refused as a stale page). Both carry `reason` (5–500) and `version` (the request's state version; a changed request answers "Someone else just changed this request"). `server/superadmin/control/service.ts overrideRequestItem` checks the Super Admin role, then `server/approvals/service.ts overrideRequest` checks it again, refuses the Super Admin's own request and runs the engine's `overrideRollback` / `overrideUndoDecision` under the request's row lock in one transaction. Answers as the other overrides (`{ ok, message }`). The route count is unchanged.
