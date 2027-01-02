# Deployment guide: ARS-CMS (ARS Approval Platform) on GoDaddy (step by step)

| | |
|---|---|
| App | ARS-CMS **v1.46.0** (2 Nov 2026). **This release runs one migration on start** (Part W). Earlier: v1.39.0 (31 Oct 2026). The current version is always the top entry of `docs/RELEASE-NOTES.md`. |
| Address | **https://approval.arssteels.net** (one app: `/users`, `/admin`, `/superadmin`) |
| Hosting | GoDaddy **Node.js Hosting** ("Deploy your Node.js app"), from GitHub `HarishDevs/ARS-Approval-System`, branch `main` |
| Database | MySQL 8 in GoDaddy cPanel |
| Done by | itadmin@arssteels.co.in, with IT |
| Time | About 2 hours the first time; Part H (WhatsApp templates) finishes over the next day while Meta reviews |

Work through the parts **in order**. Tick each box as you go. Anything marked **confirm** hasn't been seen on the real GoDaddy screens yet, so check it rather than assume. Never paste a key or password into chat, email or a file in the repository.

## Contents
- **Part A:** Get ready (on your PC)
- **Part B:** The database (Hosted Database: import the SQL file)
- **Part C:** Attachments storage (Private Storage)
- **Part D:** Deploy the app (the "Deploy your Node.js app" wizard)
- **Part E:** Connect the domain and HTTPS
- **Part F:** Allow the domain in Firebase
- **Part G:** First sign-in and Super Admin settings
- **Part H:** WhatsApp templates
- **Part I:** Scheduled jobs (cron)
- **Part J:** Break-glass emergency account
- **Part K:** People and approval types
- **Part L:** Go-live checks
- **Part M:** Updating later, and rollback
- **Part N:** Troubleshooting
- **Part O:** Known limits (set in v1.5.0; open issues today: `docs/KNOWN_ISSUES.md`)
- **Part P:** Backups and restore (v1.4.0)
- **Part Q:** Google Calendar (v1.11.0)
- **Part R:** AI module (v1.15.0)
- **Part S:** Pic bot - ai (v1.16.0)
- **Part T:** v1.19.0 to v1.20.0 (analyst chat, Try as, AI Rules, clean screens)
- **Part U:** v1.21.0 to v1.39.0 (Tasks & projects, notification rules, Configuration Studio)
- **Part V:** v1.41.0 (installable app, phone and desktop notifications, daily session, road tracker)
- **Part W:** v1.42.0 to v1.46.0 (rule migration, Google Drive backup, security records clean-up, break-glass, origin lock tile)
- **Part X:** v1.47.0 to v1.54.0 (meetings, deleting request files, the Projects module, approval templates)

Related: `docs/BACKUP_RESTORE_AND_ROLLBACK.md`, `docs/AUTOMATION_INVENTORY_AND_RECOVERY.md`, `docs/RECOVERY_OBJECTIVES_AND_INCIDENT_RESPONSE.md` (draft), `docs/ARCHITECTURE.md`, `docs/DATA_MODEL.md`, `docs/API_REFERENCE.md`.

---

## Part A: Get ready (on your PC)

### A1. Check the release is green
- [ ] Open https://github.com/HarishDevs/ARS-Approval-System/actions. The latest run on `main` must show **3 green jobs**: checks, integration and end-to-end. If any is red, stop; don't deploy.
- [ ] GoDaddy deploys the **`main` branch**. Each release has a tag (`v1.0.0` … `v1.46.0`) that marks what was released; `git tag --sort=-v:refname` lists the newest first.

### A2. The secrets file (already created)
The file `D:\Omniroute\deploy-secrets\ars-approvals.production.env` was generated for you. It's outside the repository. It already holds fresh values for `SESSION_SECRET`, `ENCRYPTION_KEY` and `JOB_RUNNER_SECRET`.
- [ ] Open it in Notepad. You'll fill in the `CHANGE_ME` values in B3, C1 and A3.
- [ ] Copy **`ENCRYPTION_KEY`** into your password manager now. If it's lost, every provider key saved in the app must be entered again.

### A3. Firebase service account (for Google sign-in)
1. Open https://console.firebase.google.com → project **power-bi-dashboard-3b29f**.
2. Gear icon → **Project settings** → **Service accounts** → **Generate new private key** → **Generate key**. A `.json` file downloads.
3. Open the JSON in Notepad, and in the secrets file set:
   - `FIREBASE_CLIENT_EMAIL` = the JSON's `client_email`;
   - `FIREBASE_PRIVATE_KEY` = the JSON's `private_key`, copied **exactly**, on one line, with its `\n` sequences, inside double quotes:
     `FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nMIIE...\n-----END PRIVATE KEY-----\n"`
4. Delete the downloaded JSON once the values are copied.

### A4. A CEOITBox API key for this app
1. https://official.ceoitbox.com → **Integrations & Utilities → Developer → API Keys** → **Create API Key**.
2. Name it **`ARS Approvals - prod`**, leave Status on, then **OK**.
3. Keep the value ready for G3. Don't put it in the secrets file; it's entered in the app.
4. Switch **off** the test key that was pasted in chat on 8 Oct.
5. Your Phone ID is `558214737370188` (Connected Accounts).

### A5. Resend (email) and the sending domain
The app sends email as **no_reply@approval.arssteels.net** through Resend (replies go to itadmin@arssteels.co.in). Resend only sends for a domain you've verified in the Resend team that owns the API key: **approval.arssteels.net** (verified in the team "arssteels", 9 Oct 2026).
1. Sign up or sign in at https://resend.com → **Domains** → **Add domain** → `arssteels.co.in`.
2. Resend shows DNS records (an MX and TXT for the `send` subdomain, plus a DKIM TXT). Add each one in the DNS of `arssteels.co.in`:
   - wherever that domain's DNS is managed (GoDaddy → My Products → DNS, or your email provider's DNS);
   - **don't change** the existing MX records for your mailboxes.
3. Wait for Resend to show **Verified** (minutes to a few hours).
4. **API Keys** → **Create API key** (Sending access, domain arssteels.co.in). Keep it ready for G2.

---

## Part B: The database (the app's Hosted Database)

> **Warning (22 Nov 2026, D-403):** GoDaddy's Database Manager → **Import database** drops **every table** before it runs the file. Use it only to load a **full backup**. Never use it for the small files in `database/optional/` or any other partial SQL: the database is emptied and only the statements in that file remain.
GoDaddy's Node.js hosting provisions a MySQL database **with the app**: **App → Settings → Hosted Database**. The preview and live environments share it. Use it; the cPanel database isn't needed.

### B1. Create the tables: automatic on the first start (recommended)
Nothing to do. **`npm start` applies all database migrations and seeds before the app starts** (v1.0.2):
- it creates every table (listed in `docs/DATA_MODEL.md`), the append-only triggers, the roles, the sign-in code template and the Super Admin itadmin@arssteels.co.in;
- on later starts it applies only what's new (it records each file in `schema_migrations`), and skips what's already there.

After the first deploy (D5), open **Runtime Logs**. You should see `Done. Applied <n> migration(s).` (48 for v1.39.0 on an empty database) and `Done. Ran 3 seed file(s).` before `Ready`. On a later start that brings nothing new it says `No pending migrations.`

### B1-alt. Import the SQL file instead (optional)
`D:\Omniroute\deploy-secrets\ars-approvals-v1.0.1-database.sql` creates the same database. It's tested and contains no keys.
- **Use it only on an empty database before the first start.** GoDaddy's importer **drops all existing tables first**, so importing on a live database would **erase every request**.
- If **Start import** shows **"Unauthorized"**, GoDaddy's import service refused the session:
  - reload the page and sign in again;
  - make sure the preview app is running (**Restart Preview App**);
  - allow cookies for godaddy.com in the browser, or try another browser;
  - otherwise use B1 (automatic), which doesn't need the importer.
- If the import succeeds and the app then starts, it reports "No pending migrations"; that's correct.

### B2. Connection details: automatic
With the Hosted Database attached, GoDaddy sets **`DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER` and `DB_PASSWORD` by itself**. They're listed in the Secrets card. These are exactly the names the app reads.
- **Don't enter or override them.** If you imported a `.env` that contained `DB_…` lines (for example `CHANGE_ME` values), **delete those entries** in Settings → Secrets, so the hosted values apply.
- The app keeps a small pool of connections (10 by default) and returns each one after every query; a request waits at most 10 seconds to connect, and at most 500 queries queue (v1.43.0, QA-DB-01). **Confirm** the hosted plan's connection limit and set **`DB_POOL_SIZE`** in Settings → Secrets to fit it (for example 10–20; lower it if MySQL reports "too many connections").

### B3. If you use the cPanel MySQL instead (fallback)
Create the database and an ALL PRIVILEGES user in cPanel → MySQL Databases. Import the same `.sql` file in phpMyAdmin → Import. Then put its details in the secrets as in B2. `npm run db:check` (from your PC, after allowing your IP in cPanel → Remote MySQL) confirms the user may create triggers.

---

## Part C: Attachments storage (Private Storage)
The app's **File Manager** has two areas:
- **App (`/app`):** rebuilt on every deploy, so it's **not** for uploads.
- **Private Storage (`/private`):** never public, and kept across deploys.

1. **Settings → Secrets**: set `UPLOAD_DIR` = **`/private/uploads`**. The app creates the folder itself on the first upload.
2. G5 checks that a file survives a redeploy. **Confirm** the path: if Private Storage shows a different absolute path in File Manager → Private Storage → (i), use that path plus `/uploads`.
3. Private Storage is outside cPanel backups. Use **Export SQL** (database) regularly, and ask GoDaddy how Private Storage is backed up (**confirm**).

---

## Part D: Deploy the app (the "Deploy your Node.js app" wizard)

### D1. Start
GoDaddy → **My Products** → **Node.js Hosting** (host.godaddy.com/hosting) → **Create a New App** / **Deploy your Node.js app**.

### D2. Source: GitHub
1. Choose **Connect GitHub** → sign in to GitHub → **Install & authorise** the GoDaddy app.
2. Pick **Only select repositories** → `HarishDevs/ARS-Approval-System`. Don't give it access to every repository.
3. Repository `ARS-Approval-System`, branch **`main`**.

### D3. Runtime and commands (**confirm** the names on the screen)
| Field | Value |
|---|---|
| Node.js version | **22** |
| Install command | `npm ci` (or the platform default `npm install`) |
| Build command | `npm run build` |
| Start command | **`npm start`** (the platform default): applies new database migrations and the seeds, then starts the app |
| Port | Leave the default; the app listens on the `PORT` the platform gives |

`npm start` already includes the migrations, so the default start command is right. Nothing needs changing.

If a build log ends with **"JavaScript heap out of memory"**: since v1.92.2 (D-445) `npm run build` runs `scripts/next-build.mjs`, which gives the build 2.5 GB of heap (unless `NODE_OPTIONS` already sets `--max-old-space-size`), and `next build` skips its own lint and type pass (CI runs `npm run lint` and `npm run typecheck` as separate gates). If it still runs out, ask IT to raise the plan's memory, or set `NODE_OPTIONS=--max-old-space-size=3072` as a build-time variable. GoDaddy's build in fact keeps a ~1.5 GB heap, so since v1.129.1 (D-811) the build is also made to fit inside 1.5 GB: server-only libraries are not bundled, and production webpack builds fewer modules at once without its persistent cache (checked at 1.5 GB before every release that adds many pages).

When a release changes packages (its release notes say so, e.g. v1.92.1), every deploy (**Update Preview** / **Publish**) runs the install command against `package-lock.json`, so nothing extra is needed. Only a cPanel **Setup Node.js App** deployment, which has no install step on deploy, needs **Run NPM Install** before **Restart**.

### D4. Add secrets (the screen in your screenshot)
1. Click **Import from .env file** → choose `D:\Omniroute\deploy-secrets\ars-approvals.production.env`.
2. Check the list:
   - **9 keys from the file:** NODE_ENV, APP_BASE_URL, SESSION_SECRET, ENCRYPTION_KEY, JOB_RUNNER_SECRET, UPLOAD_DIR, FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY.
   - **v1.4.0, optional:** `BACKUP_DIR` (Part P; `/private/backups`), `BACKUP_KEEP_DAYS` (default 14), `ORIGIN_SECRET` (Part E2; add it only **after** the Cloudflare rule).
   - Plus the five `DB_…` entries that GoDaddy adds itself (B2).
   - **No value says `CHANGE_ME`.**
   - `FIREBASE_PRIVATE_KEY` starts with `-----BEGIN PRIVATE KEY-----`. If the quotes were imported as part of the value, edit it and remove them.
3. If the build later fails because `tailwindcss` or `typescript` is missing, add one more secret: `NPM_CONFIG_PRODUCTION` = `false` (see Part N).
4. **Continue**.

### D5. Deploy and watch the build
1. **Deploy** / **Publish**. Open the build log.
2. A good log ends the build with `✓ Compiled successfully` and the route list, then shows:
   ```
   Applying 202609281200_create_organisation.sql ... (one line per new file)
   Done. Applied <n> migration(s).
   Seeding 001_roles.sql ... Done. Ran 3 seed file(s).
   ▲ Next.js 15.5.29 - Local: http://localhost:<port>  ✓ Ready
   ```
3. The app shows **Running / Build status Healthy**. Its preview address looks like `30yc8vknqm.preview.c40.airoapp.ai`.
4. If it says **"Your app is redirecting"**: the site root `/` sends visitors to `/login`, so health checks need that path. Press **Open General settings** → set the root/health-check path to **`/login`** → save.
5. **Update Preview** deploys the latest `main`. When the preview is checked (Parts F–L), press **Publish to Live**.
- [ ] Open the temporary address: the **ARS Approvals sign-in page** loads.

### D6. Delete the secrets file
- [ ] With the app running, delete `D:\Omniroute\deploy-secrets\ars-approvals.production.env`. The values now live only in GoDaddy and your password manager.

---

## Part E: Connect the domain and HTTPS
1. In the app → **Settings → Domains** (or the **Connect custom domain** card) → add `approval.arssteels.net`.
2. GoDaddy shows the DNS record to add, usually a **CNAME** `approvals` → the app's address, or an A record.
   - If `arssteels.net` is managed in the same GoDaddy account, GoDaddy may add it for you.
   - Otherwise: **My Products → arssteels.net → DNS → Add** that record exactly.
3. Wait until the domain shows **Connected**, and the certificate shows **SSL active / Secure**. Usually minutes; DNS can take up to an hour.
- [ ] https://approval.arssteels.net shows the sign-in page with the padlock.
- [ ] `APP_BASE_URL` is `https://approval.arssteels.net`. It's used in every email and WhatsApp link.

### E2. Optional: lock the origin to Cloudflare (v1.4.0, D-102)
Stops anyone reaching the GoDaddy server directly, around Cloudflare (and faking their address). **Do the steps in this order**, or the site will refuse everyone.
1. Make a secret of 40+ characters (PowerShell: `-join ((1..40) | % { [char](Get-Random -Min 97 -Max 123) })`). Keep it in your password manager.
2. Cloudflare → `arssteels.net` → **Rules → Transform Rules → Modify Request Header → Create rule**:
   - name `ARS origin header`;
   - when **Hostname** equals `approval.arssteels.net`;
   - **Set static** header `x-ars-origin` = the secret;
   - **Deploy**.
3. GoDaddy → the app → secrets → add `ORIGIN_SECRET` = the same secret → **Publish** / restart.
4. Check: https://approval.arssteels.net works as before. The cron test (Part I, I2) still works, because it goes through Cloudflare.
5. To undo: remove `ORIGIN_SECRET` and publish (then delete the Cloudflare rule).
6. From v1.46.0 the **Super Admin home** has an **Origin lock** tile: "on" when `ORIGIN_SECRET` is set, "off" otherwise. It never shows the value. The lock is still optional: the app starts without it (V181-A10 waits for the owner to confirm it is set, Q-021).

---

## Part F: Allow the domain in Firebase
1. Firebase console → **power-bi-dashboard-3b29f** → **Authentication** → **Settings** → **Authorised domains** → **Add domain**:
   - `approval.arssteels.net`;
   - the preview address `30yc8vknqm.preview.c40.airoapp.ai`, so you can sign in on the preview before going live.
2. Without this, Google sign-in fails with `auth/unauthorized-domain`.

---

## Part G: First sign-in and Super Admin settings

### G1. Sign in
1. https://approval.arssteels.net → **Continue with Google** → **itsupport@arsenergy.co.in** (D-082). The seed created this Super Admin, User ID `itadmin`. `itadmin@arssteels.co.in` can't be used: it's only an alias, and Google reports the main address.
2. You land on **My approvals**. Your name at the top right opens a menu whose **Switch space** section shows Admin and Super Admin.

### G0za. Moving between servers (v1.82.0)
1. Publish v1.82.0. The migration `202611241200_backup_transfer.sql` runs on start (no triggers, nothing optional): it adds `backup_pairings`.
2. Nothing to switch on beyond the centre (G0z). No new secret or cron entry. The machine routes `/api/backup-transfer/*` answer only with a valid one-time pairing code and only while the centre is on; with Cloudflare in front (ORIGIN_SECRET), send to the public address so the request passes Cloudflare.
3. **GoDaddy → VPS:** on the VPS install v1.82.0 (`npm ci`, `npm run build`, an `.env` with at least `DB_*`, `SESSION_SECRET`, its own `ENCRYPTION_KEY`, `APP_BASE_URL`; `npm start`), sign in as the Super Admin, switch the centre on, **Receive here → Make a pairing code**. On GoDaddy: **Make a backup → Everything**, then **Move to another server → Send there** with the VPS address and the code. On the VPS: Packages → the Received package → **Restore… → Check package → Everything** → **Show the server secrets → Download .env for a VPS** → replace the VPS `.env`, restart → **Check the system now**.
4. **VPS → GoDaddy:** the same the other way; on GoDaddy set the secrets marked Different or Not set in the app → Secrets → Publish.
5. **Database to database** (optional): the target MySQL must allow this server's address (cPanel → Remote MySQL for GoDaddy). Restart/publish the target app afterwards so its migrations run, send the attachments with a package (Attachments only), and set its `ENCRYPTION_KEY` to this server's unless you typed its key to re-key.

### G0z. Backup, restore & migrate centre (v1.81.0)
1. Publish v1.81.0. The migration `202611241100_backup_centre.sql` runs on start (no triggers, nothing optional): it adds `backup_runs` and `backup_uploads`.
2. Super Admin → Security & access → Feature switches → **Backup, restore & migrate centre** → **On** (only the Super Admin sees it in any case).
3. Super Admin → **Backup, restore & migrate** → Make a backup → Everything → a passphrase you store in your password manager → keep on the server and download. Check it once: Restore… → Check package (nothing changes).
4. Optional: Data → Backup, restore & migrate → Off-site copies and schedule → **Scheduled full package** → Daily, **Scheduled packages to keep** (default 7), **Also copy each scheduled package to the Google Drive folder**. Needs `BACKUP_ENCRYPTION_KEY` (already set for the daily backup, D-246). Mind Private Storage space: each package holds every attachment.
5. No new secret or cron entry (the existing job runner does the scheduled work). Packages live in `/private/backups/packages`.
6. **Never use Database Manager → Import** to restore or move data: it deletes every table first. Use the centre (Part P4).

### G0y. Motion, loading and keyboard flow (v1.80.0)
1. Publish v1.80.0. **No migration.**
2. A new feature switch, **Page transitions** (`features.page_transitions`), starts **Off**: pages change as before. To try it: Super Admin → Settings → Feature switches → Page transitions → **IT team only** (then **On** for everyone). Off again at any time, with nothing to undo. **v1.89.0 (D-420): the default is now On.** An installation that never saved the switch gets On; a saved Off (a row in `system_settings`) is kept. No migration.
3. No new job or cron entry. Check: Waiting for me → J / K move between rows; a dialog fades in and out; back from a request keeps the list's place.

### G0x. The three Home overviews identically featured (v1.79.0)
1. Publish v1.79.0. The migration `202611241000_home_overview_scope.sql` runs on start (no triggers, nothing optional): it adds `scope` to `home_layouts` and makes the key (user_id, scope); existing layouts become My Work's (`tasks`).
2. Nothing to switch on: Customise and Add widgets follow the existing **Projects phase A** switch (`pm_foundations`); without it each overview shows its default layout. No new job or cron entry.
3. Check: Home → Approvals and Home → Meetings show the period picker, + Add widgets and Customise in the quick-action row, and four cards.

### G0w. Task Summary: Dashboard, Notes and Files tabs, Request access, profile Tasks card (v1.78.0)
1. Publish v1.78.0. The migration `202611231200_task_summary_r3.sql` runs on start (no triggers, nothing optional): it adds `NOTES` to `work_views.view_type` and the tables `task_summary_notes` and `task_summary_access_requests`.
2. Nothing to switch on beyond the existing switches: **Projects phase A** (`pm_foundations`) for Notes, Request access and the profile card; Dashboard tabs also need **phase D** (`pm_reporting`), Files tabs **phase E** (`pm_extras`). No new job or cron entry.
3. Check: on Task Summary, + offers Dashboard, Files and Notes; a manager sees the Tasks card on a team member's profile.

### G0v. Task Summary: Share, team members' Task Summary, Customise › Fields, Board and Calendar settings (v1.77.0)
1. Publish v1.77.0. The migration `202611231100_task_summary_r2.sql` runs on start (no triggers, nothing optional): it adds the table `task_summary_shares`.
2. Nothing to switch on beyond the existing **Projects phase A** switch (`pm_foundations`). No new job or cron entry.
3. Check: Task Summary shows **Share** and **Customise › Fields**; a manager sees **View Task Summary** on a team member's profile.

### G0u. One-time restore of the 22 Nov backup (v1.76.2, D-403)
1. GoDaddy → the app → **Secrets**: add `RESTORE_CONFIRM` = the database name (`db_30yc8vknqm`) and `RESTORE_BACKUP_KEY` = the value in the key file kept on the owner's PC (`ARS-RESTORE-KEY.txt`, never in the repository).
2. **Update Preview** (or Publish): on start the app restores the bundled backup (`database/restore/ars-db-20261122-152503.sql.gz.enc`, 22 Nov 2026 8:55 pm IST) once, then the migrations add anything newer. It takes about a minute; the log shows `[restore-on-start] restored … statements`.
3. Sign in and check requests, tasks and users are back. Then **Publish to Live**.
4. Remove both secrets (a second start skips anyway: the restore is recorded in table `ops_restores`).
5. **Skip the two optional trigger files** (`database/optional/*.sql`). The app works without them. **Never use Database Manager → Import database for them (or for any partial SQL): the importer drops every table first.** That is what emptied the database twice on 22 Nov 2026.
6. Re-enter anything done after 8:55 pm IST on 22 Nov 2026.

### G0t. Task Summary: range per tab, My sections and rules, CSV (v1.76.0)
1. Publish v1.76.0. The migration `202611231000_task_summary_r1.sql` runs on start (no triggers, nothing optional): it lets a person's own tab names repeat (projects' stay unique), adds `my_task_placements.rule_key` and the new table `my_task_rules`.
2. Nothing to switch on beyond the existing **Projects phase A** switch (`pm_foundations`). The nightly section rules run inside the existing job runner (step **myTaskRules**, each person once per India day from midnight); no new cron entry.
3. Check: Task Summary → a tab's **Show ▾** offers *All my open tasks*; Super Admin → Automation lists *Task Summary section rules* after the next run.

### G0s. Review fixes, health checks and the task-history triggers (v1.71.2)
1. Publish v1.71.2. **No migration**; nothing to switch on.
2. **If you ever ran `database/optional/v190_append_only_triggers.sql` in phpMyAdmin** (or the trigger blocks of `202611221100_pm_a_reactions_sidebar.sql`): once, in cPanel → phpMyAdmin → the app database → SQL, paste the whole of the new `database/optional/v190_append_only_triggers.sql` → Go. It replaces the four task/information history guards; the task-history one now lets the 30-day clean-up remove the history of tasks deleted more than 30 days ago (the old one stopped the clean-up on every run, shown as a job-runner failure alert). Safe to run again. Check: Database → Triggers lists trg_task_events_no_update, trg_task_events_no_delete, trg_info_events_no_update, trg_info_events_no_delete; Super Admin → Automation shows the clean-up step without errors after its next run.
3. **Uptime monitor:** nothing to change. `/api/health` and `/api/health/deep` keep their 200 / 503 answers; their body is now only `{"status":"ok","version":…}` (or `{"status":"degraded"}`) for anyone not signed in as the Super Admin, and each address may check 60 times a minute (a monitor every 1-5 minutes is far below that). Optional: to let the monitor see the details, set a GoDaddy environment variable `HEALTH_SECRET` (24+ random characters), restart, and add the request header `x-health-secret: <that value>` in the monitor (only on monitors that support custom headers; never put it in the address). Signed in as the Super Admin, opening `/api/health` in the browser shows every field.
4. **Database clock:** the app now sets each database connection to UTC. Live already reported `dbClockOffsetMinutes` 0, so nothing changes there (Q-020 closed). Check: signed in as the Super Admin, `/api/health/deep` shows `"dbClockOffsetMinutes":0`.

### G0r. Comment history and the 30-day clean-up (v1.71.1)
1. Publish v1.71.1. The migration `202611222100_comment_versions_purge.sql` is optional-only (the hosted database skips it with a warning).
2. Once, in cPanel → phpMyAdmin → the app database → SQL, paste the whole of `database/optional/v1600_comment_triggers.sql` → Go (also if you ran an earlier copy: this one fixes the clean-up and runs as pasted thanks to its DELIMITER lines). Safe to run again.
3. Check: Database → Triggers lists trg_request_comments_keep_identity, trg_comment_versions_no_update and trg_comment_versions_no_delete; editing one of your request comments shows "(edited)".

### G0q. Files, Messages and Page tabs, time tracking (v1.71.0)
1. Back up the database. Publish v1.71.0; on start the runner applies `database/migrations/202611222000_pm_e_collab.sql` (after 202611221900; no triggers, no special rights). It adds the tables `project_messages`, `project_message_versions`, `project_message_reactions`, `project_pages`, `project_page_versions` and `task_time_entries`, the column `tasks.time_estimate_minutes`, FILES / MESSAGES / PAGE as tab types (`work_views.view_type`) and PROJECT_MESSAGE as a file owner (`record_files.entity_type`). Nothing existing changes. Rollback inside.
2. Everything new is behind the existing **Super Admin → Features → "Projects E, templates and extras"**. With it on for IT: in a test project **Add tab → Messages**, send a message with a PDF and @mention someone (they get a notice), reply, edit and **Show edits**; **Add tab → Page**, write a brief, **Link a task**, save twice and restore the first version; **Add tab → Files** and check the PDF is there; open a task, **Time → Log time** and **Start timer / Stop**, set an estimate, then **Overview → Download time entries (CSV)**. Then On.
3. Message files are stored with the task files (Private Storage, the same 10 MB / 10 files rules) and served by `/api/files/<id>` after the same project check. No new job; the existing 30-day clean-up also removes a purged project's messages (with their files), page and versions, and a purged task's time entries.

### G0p. Templates, duplicate, import and export, calendar feeds (v1.70.0)
1. Back up the database. Publish v1.70.0; on start the runner applies `database/migrations/202611221900_pm_e_extras.sql` (after 202611221800; no triggers, no special rights). It adds `projects.template_shared` and the table `calendar_feeds`. Nothing existing changes; templates saved before keep working. Rollback inside.
2. Everything new is behind **Super Admin → Features → "Projects E, templates and extras"** (default Off). Try IT only first: in a test project, **⋯ → Save as template**, open **Projects → Project templates**, **Preview**, **Use template**; **Project settings → Duplicate it** with a few boxes unticked; **Import and export → CSV / Excel / JSON**, then import a small CSV (check the rows first); **Task Summary → Calendar feed → Make a calendar address** and add it to a calendar. Mark a good template as an organisation one (**Share with everyone**, IT only). Then On.
3. Calendar feeds are public addresses like the webhooks: `GET https://approval.arssteels.net/api/calendar/<secret>.ics` (Cloudflare and the origin secret rules still apply; calendar apps call it from Google's or Microsoft's servers, so don't block them by country or bot rules on `/api/calendar/`). Only a hash of each secret is stored. No new job; imports run while the person waits (at most 500 rows).

### G0o. Portfolios (v1.69.0)
1. Back up the database. Publish v1.69.0; on start the runner applies `database/migrations/202611221800_pm_d_portfolios.sql` (after 202611221700; no triggers, no special rights). It adds the tables `portfolios`, `portfolio_members`, `portfolio_items`, `portfolio_fields`, `portfolio_field_values` and `portfolio_status_updates`, and PORTFOLIO as a kind of star (`work_favourites.object_type`). Nothing existing changes. Rollback inside.
2. Everything new is behind **Super Admin → Features → "Projects D, portfolios"** (default Off). Portfolios need the Projects module and follow the Projects page access (Super Admin → Page access → "Projects"). Try IT only first: **+ Create → Portfolio**, add two projects, check the List's task progress against each project, post a status update on Progress; then sign in as someone who sees only one of the projects and check the other reads "Private project". Then On.
3. No new job: figures are worked out when a page is shown. The existing 30-day clean-up (job runner, Admin → Task settings) now also removes portfolios deleted more than 30 days ago, and takes a purged project out of every portfolio.

### G0n. Project automations (v1.68.0)
1. Back up the database. Publish v1.68.0; on start the runner applies `database/migrations/202611221700_pm_d_automations.sql` (after 202611221600; no triggers, no special rights). It adds the tables `project_automations`, `automation_events`, `automation_runs` and `automation_webhook_deliveries`. Nothing existing changes. Rollback inside.
2. Everything new is behind **Super Admin → Features → "Projects D, automations"** (default Off). Try IT only first: in a test project, **Settings → Automations → Add automation**, e.g. "Task is moved to a section → In progress" with a step "Add a comment"; Publish; move a task; the task's activity shows "<rule> (automation)" and the rule's **Run log** shows the run. Then On.
3. Rules normally run right after the change that starts them. The job runner (every 5 minutes) has a new step **Project automations**: it handles anything left waiting, "due date approaching" / "overdue" and scheduled rules (India time), and the clean-up (run logs to 200 per rule; webhook calls after 30 days). Check it on Super Admin → Health → Job runs.
4. Webhooks: `POST https://approval.arssteels.net/api/webhooks/automations/<token>` is public like the other `/api/webhooks/*` routes (Cloudflare and the origin secret rules still apply). Each rule has its own address and secret (stored encrypted with `ENCRYPTION_KEY`: losing that key means making new secrets). Limits: Admin → Task settings → Project automation limits.

### G0m. Project dashboards and Workload (v1.67.0)
1. Back up the database. Publish v1.67.0; on start the runner applies `database/migrations/202611221600_pm_d_dashboards.sql` (after 202611221500; no triggers, no special rights). It adds `projects.dashboard_set`, the tables `project_dashboard_widgets` and `project_capacity`, and DASHBOARD and WORKLOAD as tab types (`work_views.view_type`). Nothing existing changes. Rollback inside.
2. Everything new is behind **Super Admin → Features → "Projects D, dashboards and workload"** (default Off). Try IT only first: in a project, **+ Add tab → Dashboard** (8 default widgets appear; compare *Total tasks* with the List) and **+ Add tab → Workload**; then On.
3. Charts and Workload are worked out from the database each time they are shown (no job, no stored figures). A very large project (thousands of tasks) still answers in one query per chart.

### G0l. Project intake forms (v1.66.0)
1. Back up the database. Publish v1.66.0; on start the runner applies `database/migrations/202611221500_pm_c_intake_forms.sql` (after 202611221400; no triggers, no special rights). It adds `users.is_system` and **one system user, "ARS-CMS Automation"** (User ID `ars-cms-automation`; inactive, no password, an email that can't exist: it never signs in and is hidden from Admin → Users), the tables `project_forms`, `project_form_versions` and `project_form_submissions`, `tasks.source_form_id`, and FORM as a follower source. Nothing existing changes. Rollback inside.
2. Check (phpMyAdmin): `SELECT id, active, is_system FROM users WHERE login_id = 'ars-cms-automation';` shows one row, active 0, is_system 1. Never reactivate it.
3. Everything new is behind **Super Admin → Features → "Projects: intake forms … (phase C)"** (default Off). Try IT only first: a project's **Settings → Forms → Add form**, publish, open the link as another person, submit; then On.
4. Forms are for signed-in people only. A link for people without an account (C-1) is not built; it would need the owner's approval and its own release.

### G0k. Dependencies, auto-shift, Timeline/Gantt, week calendar, status updates (v1.65.0)
1. Back up the database. Publish v1.65.0; on start the runner applies `database/migrations/202611221400_pm_b_schedule.sql` (after 202611221300; no triggers, no special rights). It adds the link type and lag to `task_dependencies` (every existing link becomes finish-to-start, lag 0), the scheduling settings and the weekly reminder to `projects` (Off for every project), the table `task_shift_batches` (Undo of moved dates), GANTT as a tab type, and the new status update parts. Nothing existing changes. Rollback inside.
2. Everything new is behind **Super Admin → Features → "Projects: custom fields, … (phase B)"** (the same switch as v1.64.0, default Off). Try IT only first: a project's **Settings → Dependencies** and **Scheduling**, a **Gantt** tab, the Calendar's **Weeks**.
3. The Friday status reminder runs inside the existing job runner (step `statusReminders`, Part I); no new cron. It also removes Undo records older than 7 days.

### G0j. Custom fields, field library and typed values (v1.64.0)
1. Back up the database. Publish v1.64.0; on start the runner applies `database/migrations/202611221300_pm_b_custom_fields.sql` (after 202611221200; no triggers, no special rights). It adds `project_field_links`, `project_field_options`, `task_field_timer_runs`, new columns on `project_fields` and typed columns on `task_field_values`, and **copies every existing field value into the typed columns side by side**. The old column `task_field_values.value` is kept and still written (a plain-text copy), so rolling back to v1.63 loses nothing. Fields removed before v1.64 become "removed from the project" (values kept, can be added back). Rollback inside.
2. Check (phpMyAdmin): `SELECT COUNT(*) FROM task_field_values WHERE typed_at IS NULL;` should be 0 or only odd values (those are still read from the old column).
3. **Owner confirmation pending:** when you are happy with the typed values, tell us; a later release drops `task_field_values.value`. Until then nothing is removed.
4. Everything new is behind **Super Admin → Features → "Projects: custom fields with 11 types… (phase B)"** (default Off). Try IT only first. Limits: **Admin → Task settings → Custom field limits** (150 / 60 / 500). The 30-day clean-up (G0g) also removes fields deleted more than 30 days ago.

### G0i. Startup fix for hosted MySQL (v1.63.1)
1. Publish v1.63.1. On start, `scripts/database/migrate.js` applies the pending migrations; the trigger blocks of `202611211000_comment_edits.sql` are skipped with a warning when the database user can't create triggers (it resumes from the statement where the failed start stopped).
2. Once, in cPanel → phpMyAdmin → the app database → SQL, run `database/optional/v1600_comment_triggers.sql`. It drops the old `trg_request_comments_no_update` (which would block comment edits) and adds the comment triggers. Safe to run twice.
3. Check: open a request, edit one of your comments, and see "(edited)".

### G0h. Home widgets, private notepad and Task Summary tabs (v1.63.0)
1. Back up the database, then run `database/migrations/202611221200_pm_a_home_widgets.sql` (after 202611221100). It adds `home_layouts` and `home_notes` (both empty until people customise Home or write a note). Task Summary tabs need no schema change. Rollback inside.
2. Publish v1.63.0. Everything new is behind the same switch as v1.61.0 and v1.62.0 (**"Projects: tabs for every view, faster list and row density (phase A)"**): the Home greeting and widgets, the notepad, Task Summary tabs and Recently assigned. With it Off, Home and Task Summary are as before.

### G0g. Reactions, task pane, sidebar and the 30-day clean-up (v1.62.0)
1. Back up the database, then run `database/migrations/202611221100_pm_a_reactions_sidebar.sql`. It adds `comment_reactions` and `work_project_order` and replaces the `task_events` delete trigger so the clean-up can remove the history of a task deleted more than 30 days ago (nothing else may delete it). If the migration skips the two trigger blocks for lack of rights, run `database/optional/v190_append_only_triggers.sql` once in phpMyAdmin instead (v1.71.2: the same trigger, written so phpMyAdmin accepts it; pasting the migration's blocks fails there). Rollback inside.
2. Publish v1.62.0. Everything new is behind the same switch as v1.61.0 (**"Projects: tabs for every view, faster list and row density (phase A)"**), except Undo after deleting a task.
3. **Before switching it on (IT only or On):** the job runner starts removing tasks and projects that have been in Deleted for more than 30 days at its next run. Restore anything you want to keep first, or untick **Admin → Task settings → Deleted tasks and projects** to keep them. The default celebrations (Occasional) are set on the same page.

### G0f. Project tabs for every view (v1.61.0)
1. Back up the database, then run `database/migrations/202611221000_pm_a_views_prefs.sql`. It adds `work_views.view_type` and `work_views.is_default`, and `projects.view_tabs_set` (existing saved tabs stay List tabs; no data changes). Rollback inside.
2. Publish v1.61.0. The new behaviour is behind **Super Admin → Settings → Feature switches → "Projects: tabs for every view, faster list and row density (phase A)"**, which is **Off** until you switch it to IT team only (a trial) or On. The faster refresh (every 15 s while a project view, My Tasks or a task is open) and the new project colours apply to everyone at once.

### G0e. Edit and delete comments (v1.60.0)
1. Back up the database, then run `database/migrations/202611211000_comment_edits.sql`. It adds `comment_versions` (append-only), edit/delete columns on request, ticket and task comments, and swaps the request-comment "no update" trigger for one that lets only the text change (rows still can't be deleted). Rollback inside.
2. Publish v1.60.0.

### G0d. Tickets without tasks (v1.59.3)
1. Back up the database, then run `database/migrations/202611201000_ticket_tasks_retired.sql`. It cancels the tasks still open that belong to a ticket, each with a note in its history; data only, safe to run twice, rollback inside.
2. Publish v1.59.3. Assigning a ticket no longer makes a task; the assignee starts and resolves it on the ticket.

### G0c. Job state recovery (v1.57.6)
1. Back up the database, then run `database/migrations/202611191200_job_state_recovery.sql` (adds `attempts` to `export_jobs`, `report_runs` and `hod_report_runs`; rollback inside).
2. Publish v1.57.6. The job runner now takes a database lock for each run, so a second cron call while one is running is skipped (recorded nowhere, by design). If the host's MySQL `wait_timeout` is shorter than a full run, raise it (the lock lives as long as its connection).

### G0b. Item lists and ticket viewers (v1.57.0)
1. Back up the database, then run `database/migrations/202611191000_item_checks_ticket_viewers.sql` (new tables `record_item_checks` and `ticket_viewers`; rollback inside).
2. Publish v1.57.0.
3. (v1.57.1) Run `database/migrations/202611191100_ticket_viewer_categories.sql`, publish v1.57.1.
4. Admin → Ticket categories → **Who else sees tickets**: choose the IT department (and anyone else) and tick the categories they see (e.g. IT Software and IT Hardware).

### G0a. Upload size (v1.55.2)
Up to 10 files of 10 MB go in one upload, so the app accepts request bodies up to 102 MB (`next.config.ts`). If the hosting (or a proxy in front of it) has a smaller request size limit, raise it to at least 102 MB, or large uploads are cut off.

### G0. Ticketing System (v1.55.0)
1. Back up the database, then run `database/migrations/202611181000_ticketing.sql`. It is additive: new ticket tables, a `tasks.ticket_id` link, and new list values. The rollback is in the file.
2. Publish v1.55.0, then (v1.55.1) run `database/migrations/202611190900_ticket_module_priorities.sql` and publish v1.55.1. Nobody sees tickets until they have the Ticketing module.
3. Admin → Ticket categories: check IT Software (IT-SW), IT Hardware (IT-HW), Admin (ADM).
4. Admin → Ticket forms: create each form (request type), set its **Category** and **Coordinators**, build the fields, and publish.
5. Admin → Users & roles → **Module access → Ticketing** for IT and the coordinators first (a trial), then for everyone who raises tickets (bulk: tick people → **Modules → Add → Ticketing**).
6. The job runner (cron, Part I) sends the confirmation reminders and auto-closes after 4 working days; check its health in Super Admin.

### G1b. Email through the GoDaddy cPanel mailbox (SMTP, v1.54.8)
The app can send from the hosting's own mailbox, **no_reply@cms.arssteels.net**, instead of Resend.
1. **cPanel → Email Accounts:** the mailbox exists. Its **Connect Devices** page gives the outgoing server (`bom1plzcpnl493872.prod.bom1.secureserver.net`) and port **465 (SSL)**. IMAP, POP3 and SMTP need the mailbox password.
2. **DNS for cms.arssteels.net** (where arssteels.net is managed): SPF `v=spf1 +a +mx +ip4:<hosting IP> ~all`, the DKIM record (cPanel Zone Editor, or ask GoDaddy support; Email Deliverability is not offered on this plan) and DMARC `_dmarc.cms` = `v=DMARC1; p=none; rua=mailto:itadmin@arssteels.co.in`. Check with a Roundcube email to Gmail → Show original: SPF and DKIM PASS.
3. **Super Admin → Settings → Email:**
   - Send email through **SMTP**;
   - server, port 465, security SSL and user `no_reply@cms.arssteels.net` (the defaults);
   - the mailbox password (stored encrypted);
   - emails per hour (start at 100, or GoDaddy's limit for the plan);
   - "Use Resend when SMTP fails" **ON** while the Resend key is set.

   **Save**, then **Send test email**: the message says whether it went through SMTP or fell back to Resend.
4. **If the test fails** (from v1.54.9 the test uses SMTP only and shows its reason; v1.54.8 fell back to Resend and showed Resend's error): ECONNREFUSED or a timeout means the hosting blocks the connection: set "Connect through" to `localhost` and test again. EAUTH or 535 means a wrong password.
4+. **Working setting (verified 14 Nov 2026):** SMTP server **`relay-hosting.secureserver.net`**, port **25**, security **RELAY**, user `no_reply@cms.arssteels.net`, 100 per hour, Resend fallback ON. **Not `localhost`**: the Node.js app runs in a container whose `localhost:25` accepts mail and drops it.
4-. **Email diagnostics (v1.54.14):** Super Admin → Settings → Email diagnostics shows, from the live server, which routes are open and the relay's queue id. Use it before contacting GoDaddy (docs/GODADDY_SUPPORT_REQUEST.md).
4a. **GoDaddy's way (v1.54.12): RELAY.** Send email through = SMTP, SMTP server `localhost`, port `25`, security **RELAY** (no SSL, no password), SMTP user `no_reply@cms.arssteels.net`. If localhost is refused, use `relay-hosting.secureserver.net` (port 25, RELAY). GoDaddy limits: 500 a day per sender, 500 an hour per hosting account, so keep "emails per hour" at 100 or lower. SPF already includes secureserver.net.
4b. **"connect EACCES …" (seen on live, 14 Nov 2026):** the hosting blocks the app's mail connections. Try Connect through = `localhost`. If that is blocked too, choose **Send email through = SENDMAIL** (v1.54.10). It uses the hosting's mail program (`/usr/sbin/sendmail`), needs no password, and sends as the SMTP user. Check the result in cPanel → Track Delivery.
5. **The From address is the SMTP user.** The mail server sends only as its own mailbox. Replies still go to the Reply-to address.

### G2. Email (Resend)
1. **Super Admin → Connections → Email**:
   - paste the Resend key (A5);
   - From address **`no_reply@approval.arssteels.net`** (already the default; it needs `approval.arssteels.net` verified in Resend);
   - Reply-to `itadmin@arssteels.co.in` (the default), so replies reach IT;
   - From name `ARS Approvals`;
   - **Save**.
2. **Send test email**: it arrives in the itadmin inbox. If not, see Part N.
3. **If it says "Resend rejected the email (HTTP 403)"** (seen live on 9 Oct 2026): the From domain isn't verified in the **Resend account that owns this API key**.
   - In that account: **Domains → Add domain** → `arssteels.net` (or a subdomain such as `mail.arssteels.net`, and then set the From address to match, e.g. `approvals@mail.arssteels.net`).
   - Add the DNS records Resend shows, where arssteels.net's DNS is managed → **Verify**.
   - If you verified it in a different Resend team, create an API key there (Sending access) and paste it here.
   - Then **Send test email** again.

### G3. WhatsApp (CEOITBox)
1. **Admin → Users & roles → IT Admin (Super Admin)** → WhatsApp number **9150091870** → **Save changes**. The app stores it as 919150091870.
2. **Super Admin → Connections → WhatsApp**:
   - base URL `https://official.ceoitbox.com`;
   - Phone ID `558214737370188`;
   - API key: the **new** key from A4;
   - **Save**.
3. **Send test WhatsApp**: you receive the sign-in code template.

### G4. Security settings
Review the **Authentication** group. The defaults are fine: lockout after 5 wrong passwords for 15 minutes, 6-digit codes. **Save** only if you change something.

### G5. Attachments work and survive a redeploy
1. **My approvals → New request** → any type → attach a small PDF → **Submit request**. The file is listed and downloads.
2. In the Node.js app, **Redeploy** / **Restart**. Open the same request: the file **still downloads**. If it's gone, `UPLOAD_DIR` isn't persistent; fix it before go-live (Part C).

---

### G6. Optional: WhatsApp delivery receipts (v1.4.0, S8-03)
Message deliveries can then show **DELIVERED** and **READ** for WhatsApp, not only SENT.
1. Make a secret of 24+ characters. **Super Admin → Connections → WhatsApp → Webhook secret** → paste → **Save**.
2. In CEOITBox, set the delivery/read webhook to `https://approval.arssteels.net/api/webhooks/ceoitbox`, with header `x-webhook-secret` = the same secret.
3. Send a test WhatsApp (G3). Within a minute its row on **Message deliveries** should change to DELIVERED, then READ. If it stays SENT, send CEOITBox's sample payload to IT: the app reads Meta's format and a flat `{ id, status }` one.

### G7. Uptime monitor (v1.4.0, D-103)
`https://approval.arssteels.net/api/health` answers `200 {"status":"ok"…}` when the app and the database are up, and `503` when the database isn't. It also says whether the job runner ran in the last 15 minutes (v1.71.2: only to a signed-in Super Admin or a monitor sending `x-health-secret`; anyone else sees status and version, at most 60 checks a minute; G0s). Point any uptime monitor at it (e.g. UptimeRobot, free: HTTP(s) monitor, every 5 minutes, alert to itadmin@ by email or WhatsApp). With the origin lock on (E2), monitor the public address only.

## Part H: WhatsApp templates
"Approval needed" (`ars_approval_needed_v1`) is already approved at CEOITBox: it was created during testing on the same account.
1. **Super Admin → WhatsApp templates → "A request is waiting for this person's approval" → Save draft**. Keep the name `ars_approval_needed_v1`.
2. Press **Sync status from Meta**: it shows **Live**. Then **Send a test to my WhatsApp**.
3. For each of the other **19** messages: **Create** → check the wording (change it if you like) → **Save draft** → **Submit to Meta for approval** → **Yes, continue**.
4. Over the next hours, press **Sync status from Meta**. Approved ones go **Live** by themselves; rejected ones show Meta's reason, so edit and resubmit (it becomes `_v2`). The job runner also syncs once a day.
- Until a template is live, that message goes by email and in-app only.

---

## Part I: Scheduled jobs (cron)
Every 5 minutes, GoDaddy calls the app's job runner (`/api/jobs/run`). Without it there are **no reminders, escalations, retries of failed email/WhatsApp, outbox catch-up, daily template sync or daily backup** (Part P).

**Before you start:** publish **v1.3.4 or later**. It adds the "Job runner" line on Super Admin → Message deliveries, which is how you check the cron job works (step I6).

### I1. Find the job secret
The app accepts the call only with the secret `JOB_RUNNER_SECRET` (at least 24 characters). Get its value from either place:
- **GoDaddy:** your Node.js app → **Settings / Environment variables (secrets)** → `JOB_RUNNER_SECRET` → reveal and copy; or
- **your PC:** `D:\Omniroute\deploy-secrets\ars-approvals.production.env` → the line `JOB_RUNNER_SECRET=...` (copy only the part after `=`).

Keep it private: don't paste it in chat, email or WhatsApp.
If it's missing or still `CHANGE_ME`: make a new one (PowerShell: `[Convert]::ToBase64String((1..32 | % { Get-Random -Max 256 }))`), add it as `JOB_RUNNER_SECRET` in GoDaddy's secrets, and **Publish** again so the app picks it up.

### I2. Test it once by hand (from your PC)
In PowerShell, replace `PASTE_SECRET_HERE` with the secret (keep the quotes):
```powershell
curl.exe -s -X POST -H "x-job-secret: PASTE_SECRET_HERE" https://approval.arssteels.net/api/jobs/run
```
| You see | Meaning |
|---|---|
| `{"success":true,"data":{"outbox":…,"retries":…,"sla":…,"templates":…,"housekeeping":…}}` | Works. Go to I3. |
| `{"success":false,…"Not found."}` (404) | The secret is wrong, or `JOB_RUNNER_SECRET` isn't set on GoDaddy (I1). |
| An HTML page from Cloudflare ("Just a moment…", 403) | Cloudflare blocked a non-browser call. See I7. |
| `"Job run failed."` (500) | The app hit an error. GoDaddy → app → **Logs**, search "job runner failed". |

### I3. Open Cron Jobs in cPanel
1. https://account.godaddy.com → **My Products** → your hosting → **Manage** (or **cPanel Admin**).
2. In cPanel, scroll to **Advanced** → **Cron Jobs** (or type "cron" in the cPanel search box).
3. **Cron Email** (top of the page): leave it empty, or put your address only while testing. Each run would otherwise send you a mail every 5 minutes.

### I4. Add the cron job
1. **Add New Cron Job** → **Common Settings** → **Once Per Five Minutes (`*/5 * * * *`)**. The five boxes fill as `*/5`, `*`, `*`, `*`, `*`.
2. **Command**: paste this as one line, with your secret in place of `PASTE_SECRET_HERE`:
   ```
   curl -s -X POST --max-time 120 -H "x-job-secret: PASTE_SECRET_HERE" https://approval.arssteels.net/api/jobs/run > /dev/null 2>&1
   ```
3. Click **Add New Cron Job**. It appears under **Current Cron Jobs**.

### I5. Optional: keep a log for the first day
To see what each run returned, use this command instead (Current Cron Jobs → **Edit**):
```
curl -s -X POST --max-time 120 -H "x-job-secret: PASTE_SECRET_HERE" https://approval.arssteels.net/api/jobs/run >> $HOME/ars-job-runner.log 2>&1
```
cPanel → **File Manager** → your home folder → `ars-job-runner.log` shows one JSON line every 5 minutes. When it all looks right, switch back to the I4 command (the log keeps growing) and delete the file.

### I6. Check it is running
After 5–10 minutes, open **Super Admin → Message deliveries**. The line at the top shows:
- green **"Job runner: last ran N min ago."** → it works;
- amber **"has never run"** or **"last ran 20 min ago…"** → the cron job isn't reaching the app. Run the I2 test again, and check the I4 command for a typo or a missing secret.

Failed email/WhatsApp rows then retry by themselves: the **Tries** count goes up, and the row becomes SENT once the provider accepts it.

### I7. If Cloudflare blocks the call
Calls from GoDaddy's server go through Cloudflare like any visitor's. If I2 or the log shows a Cloudflare page:
1. Cloudflare → `arssteels.net` → **Security → WAF → Custom rules → Create rule**:
   - name `ARS job runner`;
   - field **URI Path**, operator **equals**, value `/api/jobs/run`;
   - action **Skip** → tick all remaining custom rules, rate limiting rules, managed rules and Super Bot Fight Mode → **Deploy**.
2. If **Security → Bots → Bot Fight Mode** is **On** (free plan), a skip rule can't bypass it. Turn it Off, or use I8 instead.
   The runner is still safe without these protections: without the exact secret it answers "Not found".

### I8. Alternative: a Cloudflare cron trigger (if cPanel has no Cron Jobs)
1. Cloudflare → **Workers & Pages** → **Create** → **Create Worker** → name `ars-job-runner` → **Deploy** → **Edit code**. Replace the code with:
   ```js
   export default {
     async scheduled(event, env, ctx) {
       ctx.waitUntil(fetch("https://approval.arssteels.net/api/jobs/run", { method: "POST", headers: { "x-job-secret": env.JOB_RUNNER_SECRET } }));
     },
   };
   ```
   Then **Deploy**.
2. The Worker → **Settings → Variables and Secrets → Add** → type **Secret**, name `JOB_RUNNER_SECRET`, value = the secret → **Deploy**.
3. **Settings → Trigger events (Cron Triggers) → Add** → `*/5 * * * *` → **Add**.
4. Check as in I6.

## Part J: Break-glass emergency account
A sealed admin account for when Google sign-in or itadmin@ isn't available. Run from your PC, with Remote MySQL access as in B4, inside `D:\Omniroute\ARS Approval System`, with the same `$env:DB_*` values set:
```powershell
node scripts/admin/break-glass.js create --email <a separate mailbox, not itadmin@> --whatsapp <the holder's number>
node scripts/admin/break-glass.js set-password
node scripts/admin/break-glass.js status
```
- Write the password down and seal it offline. Leave the account **disabled**. `enable --minutes 60` opens it only in an emergency, and alerts every Super Admin.
- ~~Signing in still needs the WhatsApp code (Q-015, open).~~ Superseded in v1.46.0 (Q-015, owner decision 2 Nov 2026): **while the window is open, the break-glass account signs in with the password alone**, with no WhatsApp code, because WhatsApp may be what is down. Each such sign-in is audited `BREAK_GLASS_SIGNIN_NO_OTP` and every Super Admin is alerted ("Break-glass sign-in without a WhatsApp code"). Outside the window it can't sign in at all. Every other password account still needs the code.

---

## Part K: People and approval types
Choose one:
- **Try first with demo staff (recommended now):** **Super Admin → Demo data → Load demo data**.
  - This adds 20 demo people, 7 departments, 8 approver groups and 12 published approval types, including Purchase & SCM with its DoA matrix.
  - Use **Try as** to act as any demo person.
  - Demo emails go to itadmin+demo…@arssteels.co.in.
- **Real staff** (when the list arrives):
  1. **Admin → Departments**: add departments and designations; set each department's HOD after its people exist.
  2. **Admin → Users & roles → New user**: name, email, User ID, WhatsApp number, department, designation, reporting manager, and sign-in method (Google, or password: they get a set-password link). Roles: USER; IT team: IT_ADMIN.
  3. **Admin → Approver groups**: MD office, ED office, Finance desks and so on, with the real members.
  4. **Admin → Workflows → New workflow**: form fields; the **DoA matrix** (limits across, levels down, tick the bands); **test mode**; **Publish**.
  5. If demo data was loaded: swap the real people into the groups and HOD slots, then **Super Admin → Demo data → Retire demo staff**.
- **Approver designations (v1.2.0):** in **Admin → Departments → Designations**, tick **Approver** on Manager and above, and untick the rest. Only people with a ticked designation can be picked as approvers, HODs, reporting managers, group members or delegates. Give the Super Admin a ticked designation if they approve.
- **Real staff in bulk (v1.1.0):** **Super Admin → Data → Import data** (v1.84.0: the only one; Admin → Import data moved there). Import in this order, because each step uses codes from the one before:
  1. **Designations**;
  2. **Departments**, with the HOD column empty;
  3. **Users**: a manager can be another row of the same file;
  4. **Departments again**, now with `hod_login_id`;
  5. **Approver groups**: members are User IDs separated by `;`;
  6. **Holidays**.

  For each step:
  - **Download template**, fill it in Excel, and save it as **CSV UTF-8**.
  - Upload it and press **Check file**. Nothing is saved; every problem is listed by row, and **Download problem list** gives you the list for fixing.
  - When the check is clean, press **Import** → **Yes, import**. All rows are saved, or none.
  - **Download current …** gives the existing records in the same columns: edit them and upload again to update many at once.
  - Granting SUPER_ADMIN by import works only for the Super Admin. Import never deletes or deactivates anything.

### K2. Optional: Power BI reporting views (v1.4.0, P7-04)
Two read-only views give Power BI one row per request (`reporting_requests`) and one per task (`reporting_tasks`), with names instead of ids. Deleted requests are left out, and times are in UTC.
1. cPanel → **phpMyAdmin** → the app's database → **SQL** → paste `database/optional/reporting_views.sql` from the repository → **Go**. (It's not a migration: creating views needs a privilege some plans don't give the app.)
2. cPanel → **MySQL Databases** → add a user `…_powerbi` with a strong password. phpMyAdmin → SQL: `GRANT SELECT ON <db>.reporting_requests TO '<user>'@'%'; GRANT SELECT ON <db>.reporting_tasks TO '<user>'@'%';`
3. In Power BI Desktop: **Get data → MySQL database** → the GoDaddy database host (cPanel → Remote MySQL: allow the Power BI gateway's IP) → that user → the two views.
4. After an upgrade that changes the tables, run step 1 again (the views are replaced).

---

## Part L: Go-live checks
Run these at https://approval.arssteels.net. They come from the Smoke suite, `docs/qa/QA-TEST-SUITE.md` §33.
- [ ] HTTPS padlock. Security headers present: in browser DevTools → Network → a page → Response headers, look for `content-security-policy`, `strict-transport-security`, `x-frame-options: DENY`.
- [ ] Google sign-in works for itadmin@.
- [ ] A **password** user: the set-password email arrives → WhatsApp code → signed in.
- [ ] Signing in on a new browser sends the **new sign-in** alert (email, plus WhatsApp once that template is live).
- [ ] A plain user gets **404** for `/admin` and `/superadmin`; an IT Admin gets 404 for `/superadmin`.
- [ ] One request end to end: raise → each level approves → the requester is told → the timeline is complete.
- [ ] A DoA type: ₹1,00,000 and ₹1,00,001 go to the levels the **DoA view** shows; **−5,000 is refused** ("Enter 0 or more.").
- [ ] Submit **without** a file and **with** a PDF; both work, and the PDF downloads.
- [ ] Double-click **Submit request**: only one request appears in **My requests**.
- [ ] **Super Admin → Message deliveries** shows SENT rows; **Audit log** shows the sign-ins and changes.
- [ ] The cron job ran: in the Message deliveries / audit log after 10 minutes, or check the cron email in cPanel.
- [ ] **Super Admin → Overview → Backups** shows a backup from today (press **Back up now** once), and Part P's restore drill was done.
- [ ] `https://approval.arssteels.net/api/health` returns `"status":"ok"` and `"jobRunner":"OK"`; an uptime monitor watches it (G7).
- [ ] A stuck request (e.g. a level whose HOD isn't set) shows **Stuck: needs IT** to an IT Admin, who can give it to a person or skip it.
- [ ] Remove the test requests' traces: Super Admin → Requests → **Delete** (with a reason); make any test users **inactive**.

When all are ticked: **live**. Tell the staff the address, and who to contact (IT).

---

## Part M: Updating later, and rollback

### Release a new version
Never re-import the database file: it's for the very first setup only. New migrations are applied by the start command.
To rebuild a full import file for a brand-new environment: apply the migrations and seeds to an empty local database, `mysqldump --triggers --no-tablespaces --set-gtid-purged=OFF`, then `python scripts/database/release-sql-clean.py <dump> <out>`. That removes DEFINER, DELIMITER, DROP and LOCK statements, and adds one-line triggers.

1. Changes are pushed to `main` → GitHub Actions must be **green on every job**: Lint, typecheck, unit tests, build; Integration tests; End-to-end tests 1/6 … 6/6; QA suite and origin lock.
   - CI split (23 Dec 2026): the e2e suite runs as 6 parallel shards (`npx playwright test --shard=N/6`), each on its own runner with its own MySQL, fresh test database (`tests/e2e/global-setup.ts`) and build, so a spec must make the data it needs (helpers `ensureApprovedRequest`, `ensureLaptopJourney`, `ensureRequestsBy` in `tests/e2e/db.ts`) instead of relying on files in another shard. The longest shard is the one holding `v1730-crawl` (about 35 min); the others take about 10-20 min. To reproduce one shard locally: build once, then `npx playwright test --shard=N/6` with your own `TEST_DB_NAME`. A shard's composition follows the total test count, so adding tests can move files between shards.
2. Tag it with the version in `package.json` (e.g. `v1.39.0`).
3. GoDaddy redeploys from `main`: automatically, or press **Redeploy** (**confirm** which).
4. The start command applies any new migrations by itself. Migrations only ever **add**, so older code keeps working on a newer database. **Exception: v1.46.0's `202611021000_unify_condition_rules.sql` converts saved form rules** (Part W); going back from v1.46.0 needs its rollback statements.
5. Run the Smoke suite (Part L, short version).

### v1.5.0 notes
- One new migration (`202610100900_v150_user_comfort.sql`), additive. The start command applies it.
- One new package, `pdf-lib`, which is pure JavaScript. Nothing extra to set in GoDaddy.
- Every response carries `x-request-id`: Cloudflare's CF-Ray, or a new id. Error lines in the runtime log carry the same `requestId`, and users see it as "Reference" in **Copy details for IT**.
- Checklist: `docs/development/GO_LIVE_CHECKLIST.md`.

### Roll back
- In GoDaddy, redeploy the previous good commit or tag. Or, on GitHub, revert the bad commit on `main` and let it redeploy.
- The database doesn't need rolling back: migrations are additive.
- If a provider key leaks: switch it off at the provider, create a new one, and paste it on its page in **Super Admin → Connections**.

---

## Part N: Troubleshooting
| Symptom | Likely cause | Fix |
|---|---|---|
| Build fails: `Cannot find module 'tailwindcss'` / `typescript` / `eslint` | The platform installed production packages only | Add the secret `NPM_CONFIG_PRODUCTION=false` and redeploy |
| App won't start: `Invalid environment configuration: DB_HOST: Required` (or another key) | A secret is missing, or still `CHANGE_ME` | Fix that secret in the app's settings; restart |
| `Invalid ENCRYPTION_KEY: must be a base64-encoded 32-byte key` | Value cut or changed while copying | Paste it again from the password manager |
| `Migration failed: … ECONNREFUSED` / `ENOTFOUND` / `Access denied` | Wrong DB host, user or password, or the DB isn't reachable from the app | Check Part B2/B3; try the server hostname instead of `localhost` |
| `Migration failed: … TRIGGER command denied` | The user can't create triggers | GoDaddy support: allow triggers (B4) |
| Google sign-in: `auth/unauthorized-domain` | Domain not allowed in Firebase | Part F |
| Google sign-in fails on the server; log mentions the private key | `FIREBASE_PRIVATE_KEY` mangled | Re-enter it on one line with the `\n` sequences and **no** surrounding quotes |
| "Google sign-in failed" (403); `login_logs.failure_reason` = `UNKNOWN_ACCOUNT` | The Google account's **primary** email matches no user. An alias such as itadmin@arssteels.co.in never matches | Sign in with the primary address; for staff, create the user in Admin → Users with their **primary** Google email |
| Test email fails; deliveries show `EMAIL_REQUEST_FAILED` | Resend domain not verified, or wrong key | Part A5: wait for **Verified**; check the key |
| WhatsApp test: "CEOITBox refused the API key (401)" | Wrong or switched-off key | Paste the new key again; check it's on in CEOITBox |
| WhatsApp: `CEOITBOX_BLOCKED` | Wallet balance low, or the number opted out | Top up in CEOITBox → Money → Credit Center |
| WhatsApp messages skipped: `TEMPLATE_NOT_CONFIGURED` | That message's template isn't live yet | Part H |
| Every submit or delete says "Couldn't reach the server" (before v1.12.5), or "ARS was updated since this page opened" | The page was opened before the last Publish; its form actions belong to the old build | Reload the page (the **Reload page** banner does it). If it still fails after a reload, the message now names the cause or gives a reference to look up in the app log |
| Uploads fail ("Your files couldn't be stored on the server"; a request says its files couldn't be stored; a task form used to say "Couldn't reach the server") | The app can't write to the upload folder: `UPLOAD_DIR` unset, wrong path, or not writable | Super Admin → Overview → **File storage** names the cause and the folder in use. Set `UPLOAD_DIR` to the Private Storage path (Part C), Restart, check the panel turns green, try an upload. `/api/health` shows `"storage":"ok"`. |
| Attachments vanish after a redeploy | `UPLOAD_DIR` points inside `/app` | Part C: `/private/uploads` |
| "Your app is redirecting" warning | Root `/` redirects to `/login` | Settings → General → root path `/login` |
| Import SQL shows "Unauthorized" | GoDaddy's import service refused the session | Skip the import: the first start creates the database (B1) |
| Runtime log: `Migration failed: … TRIGGER command denied` | Hosted DB user can't create triggers | GoDaddy support ticket: the triggers protect the audit log and are required |
| Runtime log: `WARNING: skipped optional statement … (CREATE TRIGGER …): You do not have the SUPER privilege and binary logging is enabled` | Binary logging is on and the app's user has no SUPER (v1.9.0+) | Nothing breaks. To add the optional history guards: cPanel → phpMyAdmin → app database → SQL → paste `database/optional/v190_append_only_triggers.sql` (v1.71.2 copy: it lets the 30-day clean-up through and has the DELIMITER lines phpMyAdmin needs; also run `database/optional/v1600_comment_triggers.sql`) → Go |
| No reminders or escalations | Cron missing, or wrong secret (the job answers 404) | Part I |
| Build fails: `ENOENT … rename '/app/.next/export/500.html'` | GoDaddy reused the old `.next` folder | Fixed in v1.0.3 (the build cleans `.next` first): **Retry build** / **Update Preview** |
| `Cannot find module 'mysql2/promise'` for a minute during Publish | The platform restarted the app before its packages were in place | Recovers by itself; if it repeats for more than 2 minutes, **Restart Published App** |
| `The Server Reference ID did not match … Received "y"` | A page opened before a deploy (or a bot) sent an old form | Harmless; reload the page |
| A file preview (or any address) shows a bare text page "404 page not found" | The host's edge blocks a query parameter named `inline` (D-693); an old `?inline=1` preview link (before v1.118.1) | Open the file again from its page (links use `?view=1` since v1.118.1). See Part AL, known host quirks |
| 502 / "Application error" right after deploy | App still starting (migrations on the first start), or crashed | Wait 1 minute; read the app's runtime log |

---

## Part O: Known limits (set in v1.5.0)
These limits date from v1.5.0 and still hold unless noted. For issues found since, see `docs/KNOWN_ISSUES.md`.

- **Break-glass** sign-in needs the WhatsApp code (Q-015).
- **WhatsApp** messages go out only once their template is live (Part H): 26 templates, 6 of them new in v1.4.0 (work task, FYI, resumed, changes made, removed, moving again). Email and in-app always go out.
- **Owner decisions kept (D-078):**
  - one person may approve more than one level;
  - requests don't expire;
  - rejection is final;
  - no admin cancel or auditor role. Drafts were added in v1.5.0 (D-108).
- **v1.5.0 messages without WhatsApp templates:** "You were mentioned", "Approval due soon" and the Super Admin's job/backup alert go by email and in-app only (D-112).
- **PDF summary** uses the built-in Helvetica font: ₹ is written "Rs.", and other scripts (e.g. Hindi) as "?" (D-111).
- **Choices** can be nested up to 3 deep; a rule has up to 10 conditions, all or any (D-099).
- **Approving from WhatsApp** (reply buttons) isn't available; the message links to the request.
- **Delivery receipts** depend on CEOITBox's webhook (G6); until it's set, WhatsApp rows stay SENT.
- **Dev-only advisories:** `npm audit` (with dev tools) lists 7 high for `braces` under Tailwind 3 and ESLint. They run only at build time on our own files; no fixed version exists; the production audit is clean (D-105).

---

## Part P: Backups and restore (v1.4.0, D-104)
**What happens by itself:** once a day the job runner (Part I) writes a gzipped SQL copy of the whole database, `ars-db-YYYYMMDD-HHMMSS.sql.gz`, into `BACKUP_DIR`. It also copies new attachment files to `BACKUP_DIR/attachments`. Files older than `BACKUP_KEEP_DAYS` (default 14) are deleted.

### P1. Set it up
1. The app runs in a container (`/app`) and can only write, persistently, to **Private Storage (`/private`)**. A cPanel home path such as `/home/<cpanel-user>/…` does **not** exist inside the app and fails with `ENOENT … mkdir` (found on live, 10 Oct 2026).
2. GoDaddy → the app → secrets → `BACKUP_DIR` = **`/private/backups`** → **Publish**. From v1.6.2, leaving `BACKUP_DIR` unset also works: backups go to a `backups` folder beside `UPLOAD_DIR` (i.e. `/private/backups`).
3. **Super Admin → Overview → Backups → Back up now**. The line turns green, showing the time and size.
4. Every week or so, download the newest file from File Manager → **Private Storage** → `backups` to a safe place off GoDaddy (e.g. the IT Google Drive). The server copy alone doesn't protect against losing the hosting account. From v1.46.0 the app can copy each encrypted daily backup to a Google Drive folder by itself (Part W, W3); once that runs, the weekly download is a spare, not the only off-site copy.

### P2. Restore drill (do it once now, then every quarter)
Restore into a **new, empty** database, never straight over the live one.
1. cPanel → **MySQL Databases** → create `…_restoretest` and give the app's database user all rights on it.
2. Either:
   - **phpMyAdmin:** select `…_restoretest` → **Import** → the `.sql.gz` file → **Go**. The file is standard SQL with `DELIMITER` blocks, which phpMyAdmin accepts.
   - **or** on a PC with Node and the repository: set `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME=<…_restoretest>`, then run `node scripts/database/restore.js ars-db-….sql.gz --confirm-database=<…_restoretest>`.
3. Check it: in phpMyAdmin, `…_restoretest` has the same tables, and `SELECT COUNT(*)` on `approval_requests`, `users` and `audit_logs` matches the live database.
4. Drop `…_restoretest`. Note the date in PLAN-CHECKLIST (GL-04).

The automated version of this drill runs in every CI build (`tests/integration/backup.int.test.ts`). It restores the test database and compares every table's checksum.

### P3. A real restore (after data loss)
1. Tell staff to pause for a while. Everything up to the backup's time is in the file.
2. Restore the chosen file into a new database (P2), and check it.
3. GoDaddy → the app → change the `DB_…` secrets to the restored database → **Publish**.
4. Copy `BACKUP_DIR/attachments/*` back into `UPLOAD_DIR` (File Manager), keeping the folder structure.
5. Anything done after the backup's time must be redone; the audit log of the old database (if it still exists) shows what.

### P4. The Backup, restore & migrate centre (v1.81.0, D-408)
The preferred way from v1.81.0: Super Admin → **Backup, restore & migrate**.
- **Full backup:** Make a backup → Everything (database, every attachment, the server secrets) → passphrase → download it and keep it off GoDaddy. Scheduled packages: Data → Backup, restore & migrate → Off-site copies and schedule.
- **Restore on the same server:** Restore… → Check package → choose what → type the database's name → Restore now. A safety snapshot comes first; a failure undoes itself.
- **Move to a VPS (or back to GoDaddy):** on the new server install the same version, `npm ci && npm run build && npm start` with an `.env` holding at least `DB_*`, `SESSION_SECRET`, `ENCRYPTION_KEY` (its own) and `APP_BASE_URL`; sign in as the Super Admin (the seed makes `itadmin`), switch the centre on, **Upload a package** → Restore… → Everything. Then **Show the server secrets** and copy the ones marked Different or Not set (**Copy as .env**), keep that server's own `DB_*` and `ENCRYPTION_KEY`, and restart. On GoDaddy: the same, with Secrets → Publish.
- **Without the app (command line or start-up):** `node scripts/database/restore.js <package.arsbak> --confirm-database=<DB_NAME> [--mode=full|database|files]` asks for the passphrase (or reads `RESTORE_PASSPHRASE`). On GoDaddy at start-up: put the package in the app folder and set the secrets `RESTORE_CONFIRM` = the database name, `RESTORE_FILE` = its path, `RESTORE_PASSPHRASE` (or `RESTORE_BACKUP_KEY` for a scheduled package / safety snapshot), optional `RESTORE_MODE`; remove them after the log says `[restore-on-start] restored`.
- **v1.82.0, app to app:** Move to another server → Receive here (code) on the new server, Send there on the old one; or Offer + Pull from there; also From a link, To/From S3, Database to database (G0za).
- **Never** Database Manager → Import (it drops every table first).

---

## Part Q: Google Calendar (v1.11.0)
Optional. Nothing changes until the Super Admin enables it.
1. **Google Cloud Console** (console.cloud.google.com) → the ARS project:
   - APIs & Services → Library → **Google Calendar API** → **Enable**.
   - **OAuth consent screen** (Google Auth Platform):
     - **Audience → User type: External.** ARS people sign in from more than one domain (arssteels.com, arsenergy.co.in, …). **Internal** lets in only the project's own Workspace; everyone else gets **"Error 403: org_internal"**. If it was created as Internal: Audience → **Make external**.
     - **Scopes:** `openid`, `email`, `.../auth/calendar.events.owned` (calendars the person owns only), `.../auth/calendar.calendarlist.readonly`.
     - **Publishing:**
       - In "Testing", only listed test users (up to 100) can connect, for 7 days at a time.
       - **Publish app** to open it to everyone.
       - Calendar scopes are sensitive: until Google verifies the app, people see "Google hasn't verified this app" (Advanced → continue), for up to 100 users.
       - Verification needs the home page, a privacy-policy link and the verified domain.
   - **Credentials** → Create credentials → **OAuth client ID** → **Web application**.
     - Authorised redirect URI: `https://approval.arssteels.net/api/integrations/google-calendar/callback`
2. **Check:** `APP_BASE_URL` is `https://approval.arssteels.net` in the GoDaddy secrets. The cron job (Part I) must be running.
3. **Super Admin → Integrations → Google Calendar:**
   - paste the Client ID and secret → **Save configuration**;
   - **Test configuration** (all green) → **Enable integration**.
4. **Cloudflare:** Google posts change notifications to `/api/webhooks/google-calendar`. If a WAF or bot rule challenges POSTs there, add a skip rule for that path.
5. **Verify:** connect your own account (Profile → Calendar). An approval or task with a due date appears in Google as "Approval due: …" / "Task due: …" within a few minutes.

**Troubleshooting**
- **"Google rejected the client ID or secret":** copy both again from Credentials.
- **`redirect_uri_mismatch` on Google's screen:** the URI in Google must match the one shown on the ARS page exactly.
- **Everyone shows "Needs reauthorising" after a week:** the consent screen is still in "Testing". Publish the app.
- **`ENCRYPTION_KEY` changed:** enter the client secret again; everyone reconnects.

## Part R: AI module (v1.15.0)

Nothing new is needed on GoDaddy: no new environment variables and no new services.
- **Migrations** (additive) run on the first start after Publish:
  - `users.module_access` (everyone keeps Approval, Task and Information; nobody gets AI);
  - the AI tables.
- **Provider keys** are entered in the app (encrypted), never in GoDaddy secrets.
- **Outbound HTTPS:** the app calls the providers over HTTPS from the server: `api.anthropic.com`, `api.openai.com`, `api.x.ai` and `api.deepseek.com`. Later, if set up, it also calls your Salesforce My Domain.

After publishing:

1. Open `/api/health` and check it shows `"version":"1.15.0"`.
2. **Super Admin → AI settings:**
   - enter one provider's **API key** and **model**;
   - set **Active provider** to it;
   - optionally choose a **Fallback provider**;
   - **Save**, then press **Test**. A green "answered in … s" means it works.
3. Decide **"may see business data"** for each provider. The default is NOT_ALLOWED: the assistant then answers without ARS data. Set ALLOWED only for providers your information-security review approves. DeepSeek, Grok, Groq, Gemini and NVIDIA run under their own jurisdictions and terms (v1.17.0 added Groq, Gemini and NVIDIA). Reasoning models (e.g. gpt-oss, Nemotron) need a larger "Longest answer" if answers are cut off.
4. **Admin → Users & roles:** open a person and tick **AI** under Module access (start with a few people). The AI group appears in their sidebar.
5. Optional: **Questions per person per day** (50), **Keep AI conversations** (365 days).
6. **Salesforce** (when approved):
   - create a read-only integration user and a connected app with client credentials, in a sandbox first;
   - enter the four Salesforce settings, then press **Sync now**;
   - check AI → Data Sources.

**If anything goes wrong:**
- Security & access → Feature switches → **AI module: OFF** hides AI at once.
- Rollback: redeploy v1.14.0. The new tables and column are ignored by the old version.
- Details: `docs/ai-module/release-and-rollback.md`.

## Part S: Pic bot - ai (v1.16.0)

The full guide is in `docs/CHATBOT_DEPLOYMENT_GUIDE.md`. In short:
- Nothing new on GoDaddy; the migrations are additive.
- After publishing:
  - AI settings → provider key, then Test; decide business data;
  - tick **AI** and the person's **Pic bot** chats on their user page;
  - Salesforce: create a sandbox Connected App with the callback URL shown in AI settings and PKCE, then Connect and Test.
- **Emergency:** AI settings → **Emergency stop: ON**.

## Part T: v1.19.0 to v1.20.0 (analyst chat, Try as, AI Rules, clean screens)

Nothing new on GoDaddy (no new environment variables). Publish as usual; on start the app applies three additive migrations:
- `202610251200_ai_chat_pins.sql` (chat pinning),
- `202610251300_try_as.sql` (Try as sessions),
- `202610251400_ai_rules.sql` (AI Rules).

After publishing:
1. `/api/health` shows the new version.
2. **Super Admin → Salesforce Settings** (moved out of AI settings): for production, add `https://approval.arssteels.net/api/integrations/salesforce/callback` to the production Salesforce app, then Connect and Test.
3. **Super Admin → AI settings**: one card per provider; set the active (and fallback) provider and its "May see business data".
4. **Admin → AI Rules**: write the company rules (all chats, then per chat).
5. Try **Try as** on a staff member's page: copy the link into a private window; the session is view-only.
6. Remove test provider keys; rotate any key or secret that was shared in a chat.

Rollback: redeploy v1.18.0. The new column, enum value and table are ignored by it.

## Part U: v1.21.0 to v1.39.0 (Tasks & projects, notification rules, Configuration Studio)

Nothing new on GoDaddy: no new environment variables (the full list is in `config/environment.ts`) and no new cron job. Publish as usual. **`npm start` applies the migrations on start**, in file-name order, each once; you don't run anything by hand. Since v1.20.0 these were added:
- `202610261500_ai_rules_salesforce.sql` (Salesforce guide as AI Rules, only if none were written),
- `202610281000_sign_in_both.sql` (sign-in method "Both": widens an ENUM),
- `202610281200_notification_rules.sql` (reminder and escalation rules),
- `202610301000_work_management.sql`, `202610301200_work_more.sql`, `202610301400_work_views.sql`, `202610301600_task_kinds_permissions.sql`, `202610311000_my_tasks_overdue.sql` (Tasks & projects),
- `202610311200_profile_notifications.sql` (profile photo, About me, notification settings),
- **`202611010900_outbox_claim_token.sql` (v1.40.0, D-243):** adds the nullable `notification_outbox.claim_token`. A queued message is claimed before it is sent, and a message whose send may have gone out is never sent again automatically (Super Admin → Automation shows "may have been sent").
- **`202611011000_hod_weekly_report.sql` (v1.40.0, D-247):** adds the table `hod_report_runs` (one row per department and week), so each head of department gets the weekly report once.
- **`202610311400_workflow_draft_revision.sql` (v1.39.0):** adds `workflow_versions.draft_revision` (`INT UNSIGNED NOT NULL DEFAULT 0`). Each save of the open workflow draft raises it, and a save from an older revision is refused, so two editors can't overwrite each other. Existing rows get 0 and v1.38.0 never reads the column.

All of them only add tables, columns or ENUM values, so rolling back the code (Part M) leaves a database the older version still works with.

**v1.40.0 server settings (optional, D-246):**
- **`BACKUP_ENCRYPTION_KEY`:** 32 random bytes, base64-encoded, for example `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Set it in cPanel → Node.js app → Environment variables. Daily backups are then encrypted (`.sql.gz.enc`), and every backup gets a `.sha256`.
  - Keep a copy of this key **outside the server**: without it an encrypted backup can't be restored.
  - Never reuse `ENCRYPTION_KEY`.
  - `restore.js` and `verify-backup.js` read the same variable.
- **Off-site copy:** Super Admin → Settings → Off-site backup takes an S3-compatible bucket (AWS S3, Cloudflare R2, Backblaze B2, Wasabi) with a key that may only write. It needs `BACKUP_ENCRYPTION_KEY`. A failed copy marks the backup run failed, and the Super Admin is told.
- **Monitoring:**
  - `/api/health/deep` answers 503 when the job runner is late, the newest backup is over 26 hours old or uploads can't be written. Point an uptime monitor at it.
  - `/api/health` stays 200 while the app and the database answer.

After publishing:
1. Runtime log: `Done. Applied <n> migration(s).` (or `No pending migrations.`), then `Ready`.
2. `/api/health` shows the new version.
3. Super Admin → **Automation**: every job has a recent "last run" (see `docs/AUTOMATION_INVENTORY_AND_RECOVERY.md`).
4. Admin → Approval types & workflows: open a workflow, change a label, wait a few seconds: "Saved" appears and nothing is published.

Rollback: redeploy the previous tag (Part M). The rollback note for v1.39.0's column is in the migration file itself; dropping it is never needed for the older code to run.

## Part V: v1.41.0 (installable app, phone and desktop notifications, daily session, road tracker)

**Nothing new in cPanel.** No new environment variable is required and no new cron job: the existing job runner also sends the push queue. HTTPS (already on, through Cloudflare) is required for the service worker and for push.

**Migration (runs on start):** `202611011200_v141_pwa_push_session.sql`
- `user_sessions.session_policy` (`IDLE` / `DAILY`);
- new table `push_subscriptions` (one row per browser endpoint; keys stored encrypted);
- `notification_deliveries.channel` gains `PUSH`, plus `subscription_id` and an index;
- `notification_preferences.channel` gains `PUSH`;
- new table `admin_broadcasts`; `notifications.broadcast_id` and `notifications.priority`.

All additive; the rollback statements are at the top of the file.

**After publishing, as Super Admin:**
1. **Settings → Phone & desktop notifications → Generate keys** (right-hand panel). This makes the VAPID key pair; the private key is stored encrypted like the other secrets and is never shown or sent to browsers. No outside account (Firebase or other) is needed.
   - Keep "Phone and desktop notifications" ON.
   - Choose what a lock screen shows: TITLE (default), FULL or GENERIC.
   - "Make new keys" only if the private key may have leaked: every device then registers again by itself on its next visit.
2. **Settings → Sign-in security → Daily session:**
   - DEVICES (default): phones, tablets and the installed app stay signed in until midnight (India time), with no idle sign-out;
   - EVERYONE: computers too;
   - OFF: the idle rule for everyone, as before.
   Computers keep the idle time and the 12-hour limit unless EVERYONE is chosen.
3. On your own phone: open ARS-CMS, install it (Android: Install app; iPhone: Share → Add to Home Screen), open it from the home screen, then **Profile → App & devices → Turn on notifications** and **Send a test**.
4. **Admin → Notifications → Send** a test to yourself, then check **History**: "accepted" means the push service took it (it does not prove the person saw it).

**Files served from the site root:**
- `/sw.js` (the service worker, sent with `Cache-Control: no-cache` so updates are seen at once);
- `/offline.html`;
- `/manifest.webmanifest`.

The middleware lets these through without a session. The CSP adds `worker-src 'self'` and `manifest-src 'self'`.

**What the service worker keeps:** only build files and brand images. Never pages, API answers, attachments or anything personal. A new build gets a new cache and the old one is deleted.

**Limits:**
- iPhone and iPad show web push only for the installed app (iOS/iPadOS 16.4 or later).
- Firefox can't install web apps.
- A push service may drop messages for a device that has been off for weeks; the message is always in the Inbox.

**Rollback:** redeploy v1.40.0 (Part M). Browsers keep the service worker until it updates; v1.40.0 doesn't register one, so it stays inert apart from showing pushes. To remove it, open DevTools → Application → Service workers → Unregister.

## Part W: v1.42.0 to v1.46.0 (rule migration, Google Drive backup, security records clean-up, break-glass, origin lock tile)

### W1. What changed for IT, release by release
- **v1.42.0 to v1.45.0:** no migration and no new environment variable. v1.43.0 added the `DB_POOL_SIZE` setting (B2) and `dbClockOffsetMinutes` on `/api/health/deep`, and the optional index script `database/optional/v1421_qa_indexes.sql` (run by hand once the owner approves; not a migration). The phone screens (v1.43.0 to v1.45.0) need nothing on the server; a phone list's Compact mode is kept in the small cookie `ars_m_compact` (privacy policy says so).
- **v1.46.0 (2 Nov 2026):**
  - one migration (W2);
  - two new job steps: `securityRetention` and `driveBackup` (W3, W4); still the same cron call, no new cron job;
  - four new Super Admin settings for the Google Drive backup (W3);
  - break-glass signs in without the WhatsApp code while its window is open (Part J);
  - two tiles on the Super Admin home: **Origin lock** (on/off, Part E2) and **WhatsApp templates** (the templates not yet live, each linking to its page, Part H);
  - Admin → Records → Requests: an **Amount** column (confidential amounts show "Hidden" to anyone who may not see confidential values), on screen and in the CSV;
  - page access: a person with any page restriction is refused an address that is no configured page (V181-A7). If a restricted person reports a 404 on a page that used to open, check Super Admin → Page access for that person;
  - "Load demo data" needs the typed word `LOAD DEMO` and is refused when more than 25 active real people exist;
  - phone screens (no server impact): the comment box stays at the bottom of a task, Information, Analytics and New request phone layouts, Pico Bot opens at 75% of the screen, the calendar's Show is one dropdown.
  - No new environment variable is **required**. `BACKUP_ENCRYPTION_KEY` (v1.40.0) is needed for the Drive copy.

### W2. The v1.46.0 migration (runs on start)
`database/migrations/202611021000_unify_condition_rules.sql`. **This time a migration runs on start**, and it changes data, not only the schema:
- It moves every saved form rule ("show only when", "required when") from the older shape `{ field, op, value }` to the one shape the workflow rules use, `{ field, operator, value? }` or `{ match, conditions }` (`server/conditions/rule.ts`).
- Tables: `form_json` in `workflow_versions`, `module_type_versions` and `custom_approval_settings`.
- Before changing a row, it copies that row's `form_json` once into the new table **`condition_rules_backup`** (table name, row id, form, time).
- It is idempotent: only rows that still hold an older rule are touched; a second run finds nothing. `updated_at` is kept.
- The app also converts older rules when it reads them, so the order of deploy and migration doesn't matter.

**Rollback.** v1.45.0 and earlier can't read the new shape (their loaders would fall back to an empty or default form). To go back to v1.45.0:
1. Redeploy `v1.45.0` (Part M).
2. In phpMyAdmin, run the rollback statements in the **header of the migration file** (three `UPDATE … JOIN condition_rules_backup` statements and one `DELETE FROM schema_migrations`).
3. Rules saved after the migration are lost by this rollback (the backup holds the forms as they were before it).

Drop `condition_rules_backup` once the release has settled; nothing reads it.

After publishing: runtime log `Done. Applied 1 migration(s).`; then open a workflow with "show only when" rules and check they show and behave as before.

### W3. Google Drive backup (DR-08, owner decision 2 Nov 2026)
What it does: after the daily backup (job step `backup`), the job step `driveBackup` uploads the newest **encrypted** backup (`ars-db-….sql.gz.enc`) and its `.sha256` to an ARS Google Drive folder, using a Google **service account**. It keeps the newest N copies there (default 14) and deletes older ones, but only files it uploaded itself (they carry a private tag). An unencrypted backup is never uploaded. Code: `server/ops/gdrive.ts`, `server/ops/gdrive-backup.ts`.

Set it up once:
1. **`BACKUP_ENCRYPTION_KEY`** must be set on the server (Part U, "v1.40.0 server settings"). The owner keeps a copy **off the server** (password manager): without it no backup can be restored. Without the key the backups are `.sql.gz` and the Drive step fails with "Only encrypted backups go to Google Drive: set BACKUP_ENCRYPTION_KEY first."
2. **Google Cloud Console** → the ARS project → APIs & Services → Library → **Google Drive API** → **Enable**.
3. IAM & Admin → **Service accounts** → **Create service account** (e.g. `ars-cms-backup`; no project role needed) → its **Keys** → **Add key** → **JSON**. A `.json` file downloads.
4. **Google Drive** → **Shared drives** → create or open one (e.g. "ARS-CMS backups") → a folder inside it → **Manage members** → add the service account's email (`…@….iam.gserviceaccount.com`) as **Content manager**. Use a **shared drive**: a service account has no storage of its own, so uploads to a folder in someone's My Drive may be refused.
5. Copy the **folder id**: the part after `/folders/` in the folder's address.
6. **Super Admin → Settings → Google Drive backup:**
   - **Copy each encrypted daily backup to Google Drive:** ON;
   - **Service-account key:** paste the whole JSON file (stored encrypted, never shown again);
   - **Drive folder id:** the id from step 5 (stored encrypted);
   - **Copies to keep:** 14 (1–90);
   - **Save**, then **Test** (right-hand panel). It signs in as the service account and reads the folder; it uploads nothing. Expect "Connected as … It can add files to "…"". The test is audited `GDRIVE_BACKUP_TESTED`.
7. Delete the downloaded JSON key from the PC.
8. Next day: Super Admin → **Automation** → **Google Drive backup copy** is OK, and the folder holds the night's `.enc` and `.sha256`. Each copy is audited `BACKUP_COPIED_TO_DRIVE`.

If it fails: Automation shows the step failed with Google's message, and the Super Admin is alerted (once a day). The local backup is unaffected. Fix the cause (key, folder sharing, the encryption key), press **Test**, then **Run now** on Automation. Copies beyond the number kept are moved to the shared drive's **trash** (a Content manager may do that; Google empties it after 30 days), so no extra role is needed.

To restore from a Drive copy: download the `.enc` and its `.sha256` into the same folder on a PC, set `BACKUP_ENCRYPTION_KEY` there, and follow Part P2 (`restore.js` and `verify-backup.js` check the `.sha256` and decrypt).

The S3-compatible off-site copy (Part U) still works and can run alongside.

### W4. Security records clean-up (DR-06, owner decision 2 Nov 2026)
Job step `securityRetention`, once a day. Deletes sign-in attempts, WhatsApp code records, ended sessions, used security links, and used or expired set-password links **older than 90 days**, in batches. Requests, their history, the audit log, devices and notifications are never touched; a person under an active legal hold keeps theirs. Each run that deletes anything writes one audit entry, `SECURITY_RECORDS_PURGED`, with the counts. There is no switch and nothing to set. See `docs/AUTOMATION_INVENTORY_AND_RECOVERY.md`.

### W5. After publishing v1.46.0
1. Runtime log: `Applied 1 migration(s)`, then `Ready`. `/api/health` shows 1.46.0.
2. `/api/health/deep`: `dbClockOffsetMinutes` = 0 (QA-DB-02; since v1.71.2 shown only to a signed-in Super Admin or with `x-health-secret`).
3. Super Admin home: **Origin lock** and **WhatsApp templates** tiles.
4. Super Admin → Automation: 21 automations, including **Security records clean-up** and **Google Drive backup copy** ("OFF" until set up is normal).
5. The go-live list for this release is `docs/GO_LIVE_READINESS_CHECKLIST.md` (top section).

## Part X: v1.47.0 to v1.54.0 (meetings, deleting request files, the Projects module, approval templates)

### X1. Migrations (all run by themselves on start, in this order; additive)
- `202611101200_task_priority_important.sql`: task priority gains IMPORTANT.
- `202611110900_meetings.sql` (v1.51.0): Meeting Management tables; `users.module_access` gains MEETING for everyone.
- `202611111000_meeting_notifications.sql`: the inbox category MEETING.
- `202611111100_meeting_on_time_ticks.sql`: the Coordinator's on-time ticks.
- `202611111200_attachment_delete.sql` (v1.52.3): `request_attachments.deleted_at` / `deleted_by` (deleted files are kept, hidden).
- `202611111400_approval_templates.sql` (v1.54.0): the requester's own approval templates (new table).
- `202611111300_project_module.sql` (v1.53.0): `users.module_access` gains PROJECT; nobody gets it; new people default to `APPROVAL,TASK`.
Each file has its rollback SQL at the top. No new environment variable, cron job or provider setting.

### X2. After deploying v1.53.0 (D-307)
1. Projects is now a separate module and **nobody has it**. When Projects is released: Admin → Users → tick people → **Modules → Add → Projects**.
2. People without a module see it as a locked **Coming soon** card or choice (Home, Classic menu, Analytics); the Super Admin always sees everything.
3. Check with a test person who has only Approvals and Tasks: Home → Task Management shows a locked Projects card; `/users/work/projects` says "coming soon for you".

## Part Y: v1.94.0 (Super Admin full control: control panel, Deleted items, archive, on behalf)

### Y1. Migration (runs by itself on start; additive)
- `202611271000_superadmin_control.sql` (D-451..D-460): new table `superadmin_bin`; `archived_at`, `archived_by`, `created_on_behalf_by` on `approval_requests`, `tasks`, `tickets`; `deleted_at`, `deleted_by` on `tickets`; requests deleted before (D-086) are put in the bin. Its rollback / recovery SQL is at the top of the file.
- Its three trigger blocks (the append-only guards on `approval_events`, `request_comments`, `comment_versions`, changed to allow Super Admin's permanent delete after 30 days in the bin) are **`-- @optional`**: on GoDaddy they are skipped with a warning ("skipped optional statement"), which is expected; the app checks the same rules itself. To add the database guards: **phpMyAdmin → the app database → SQL**, paste `database/optional/v1940_purge_triggers.sql`, then `database/optional/v1600_comment_triggers.sql` (updated), **Go**. **Never** use Database Manager → Import (it empties the database).
- No new environment variable, cron job or provider setting. No scheduled purge: Delete permanently is manual only.

### Y2. After deploying v1.94.0
1. Sign in as the Super Admin → the sidebar has **Control** → **Control panel** and **Deleted items**.
2. Control panel → search a request number → open it: Modify, Archive / Un-archive, Move to Deleted items are there; an IT admin opening `/superadmin/control` gets the 404.
3. Deleted items lists the requests deleted earlier from Danger zone (each with its days until Delete permanently).

## Part Z: v1.97.0 (subtasks and Delegate for a task's assignee)

### Z1. Migration (runs by itself on start; additive)
- `202611301000_task_delegation.sql` (D-491..D-500): three nullable columns on `tasks` (`delegated_by` with a foreign key to `users`, `delegation_kind`, `delegated_at`). No trigger, no data change; the v1.96 code ignores them. Its recovery SQL is at the top of the file.
- No new environment variable, cron job or provider setting.

### Z2. After deploying v1.97.0
1. Open a task assigned to you by someone else → Subtasks shows **Add subtask** and **Delegate**.
2. Delegate → one subtask each → two people → **Make 2 subtasks**: both appear, marked **Delegated**; each person gets *Task for you*.
3. On another task: Delegate → **Hand it over** → one person: the task shows **Delegated by** you, and you still open it as a collaborator.

## Part AA: v1.100.0 (the daily overdue report)

### AA1. Migration (runs by itself on start; additive)
- `202612041000_overdue_whatsapp.sql` (v1.110.0, D-640..D-645): two new tables, `overdue_whatsapp_runs` (one row per India day, person and kind for the WhatsApp overdue messages) and `overdue_report_links` (the PDFs behind 48-hour links). No trigger, no data change; the v1.109 code never reads them; recovery SQL at the top of the file. Applied by the start command, **never by Database Manager → Import**. After publishing, the overdue report channel stays **Email** until the Super Admin changes it (Security → General → Overdue report channel); the WhatsApp templates `ars_overdue_report_pdf_v1` and `ars_overdue_team_summary_v1` must be APPROVED in CEOITBox, and the public route `/api/overdue-file/` must be reachable from the internet (CEOITBox / Meta fetch the PDF from it).
- `202612011000_overdue_report.sql` (D-519..D-530): one new table `overdue_report_runs` (one row per India day and person: who was copied, status, counts, record keys, the snapshot's hash). No trigger, no data change; the v1.99 code never reads it. Its recovery SQL is at the top of the file. **Never use GoDaddy's Database Manager → Import for it**: the app's start command applies it (`npm start` runs `migrate.js`).
- No new environment variable, cron job or provider setting. The report uses the existing job runner (`POST /api/jobs/run`, every 5 minutes), the existing email settings (Connections → Email) and `APP_BASE_URL` for its links and logo.

### AA2. Settings (Super Admin → Security → General)
| Setting | Default | What it does |
|---|---|---|
| Daily overdue report | **Off** | On: the job step `overdueDigest` emails each person with something overdue one report a working day |
| Overdue report send hour | 9 | India time, 5 to 12; a later job run still sends that day; a missed day is not sent later |
| Attach the PDF to the overdue report | On | The PDF of the same list goes with the email |
| Copy the reporting manager on the overdue report | On | CC: the active reporting manager, else the active head of the person's department, else nobody |

Every change is in the settings history and the audit log. **Send me a preview** (same page): choose a person → Show in the browser / Download the PDF / Email it to me (only to the Super Admin's own address; audited `OVERDUE_REPORT_PREVIEW`).

### AA3. After deploying v1.100.0 (owner)
1. GoDaddy → **Update Preview** (the migration runs on start).
2. Super Admin → Security → General → **Send me a preview**: pick yourself, then a person with overdue work; check Show in the browser and the PDF; press **Email it to me** and check the email in Outlook / Gmail (logo, tables, Open links, the PDF).
3. Switch **Daily overdue report** On and **Save** (the send hour, PDF and CC as wanted).
4. The next working day after the send hour, check Super Admin → Monitoring → Automation: **Daily overdue report** shows the counts (people, sent, copied, skipped, failed).
5. **Publish to Live**.
To stop it at once: switch it Off (nothing else changes; the run table stays).

## Part AB: v1.106.0 (Trends & Forecasts, Data Quality Management)

### AB1. Migration (runs by itself on start; additive)
- `202612021000_data_quality_issues.sql` (D-604..D-609, the Stage 1 plan's M1): three new tables, `dq_issues`, `dq_issue_events` (append-only) and `dq_detection_runs`. Nothing existing changes and no data is inserted; the v1.105 code never reads them. Its two trigger blocks (refusing UPDATE / DELETE on the events) are marked `-- @optional`, so a host that refuses triggers skips them and the start still succeeds. The recovery SQL is at the top of the file. **Never use GoDaddy's Database Manager → Import for it**: the app's start command applies it (`npm start` runs `migrate.js`).
- No new environment variable, cron job, setting or provider. The checks run in the existing job runner (step `dataQuality`, once per India day) and from **Run checks now** on the page.

### AB2. After deploying v1.106.0 (owner)
1. GoDaddy → **Update Preview** (the migration runs on start).
2. Analytics → **Trends & Forecasts**: the three pages open; Historical shows the months since each module began (earlier months: *Not enough historical data available*); Forecasting says not enough history (12 complete months are needed).
3. As IT: Analytics → **Data Quality** → **Run checks now**: the message gives the records found; the 14 checks' *Records now* equal their *Open issues*. Open one issue in **Assignment & Tracking** and assign it.
4. **Publish to Live**. The next day, Super Admin → Monitoring → Automation shows **Data quality checks** with its counts.
To roll back the code: publish the previous version; leave the three tables (harmless).

## Part AC: v1.108.0 (Report Centre)

### AC1. Migration (runs by itself on start; additive)
- `202612031000_report_schedule_frequencies.sql` (D-625, the Stage 1 plan's M2): `report_schedules.frequency` gains QUARTERLY and YEARLY at the end of its ENUM, and `month_of_year` (NULL) is added. No trigger, no data change; the v1.107 code never writes the new values. Recovery in the file header (pause the new schedules first).
- No new environment variable, cron job, setting or provider. Scheduled reports keep running in the existing job runner.

### AC2. After deploying v1.108.0 (owner)
1. GoDaddy → **Update Preview** (the migration runs on start; never Database Manager → Import).
2. As IT: Analytics → **Report Centre** (last in the Analytics group). Generate → pick **Task register (Task Analytics)** → Apply → Columns: untick one, Group by Assignee → Apply columns → download **Excel**.
3. **Save this view**, then Saved → Duplicate, Edit, Delete (it asks first).
4. **Email this to me regularly** → Every quarter → Schedule; Scheduled shows the next run. History lists the download.
5. Old links: `/admin/insights/reports` opens the Report Centre.
6. **Publish to Live**. To roll back the code: pause any Quarterly / Financial-year schedules first (file header), then publish the previous version.

## Part AD: v1.109.0 (Analytics final QA and hardening)

### AD1. Migration (runs by itself on start; additive)
- `202612031100_analytics_indexes.sql` (D-634, the Stage 1 plan's M3): three secondary indexes, `task_events (event_type, created_at)`, `tasks (completed_at)`, `tickets (submitted_at)`. No column, data or trigger change; InnoDB builds them in place (seconds at ARS volume). The v1.108 code runs unchanged with them, so rolling back the code needs nothing. Recovery in the file header.
- No new environment variable, cron job, setting or provider.

### AD2. After deploying v1.109.0 (owner)
1. GoDaddy → **Update Preview** (the migration runs on start; never Database Manager → Import).
2. Open Analytics → each module (Approvals, Tasks, Tickets, Information, Meetings, People, SLA, Quality, Trends, Executive): every page loads on the shared layout; old bookmarks (`/users/analytics?board=…`) open the matching module.
3. As IT: a module's **Export** menu shows "… in the Report Centre (up to 50,000 rows)"; it opens Generate with the page's filters.
4. Old monthly download: `/api/analytics/export?kind=monthly` now downloads the Trends monthly CSV (24 months).
5. **Publish to Live**.

## Part AE: v1.111.0 (out of office without a delegate for non-approvers)

### AE1. Migration (runs by itself on start; backward compatible)
- `202612051000_delegation_optional_delegate.sql` (v1.111.0, D-648): `delegations.delegate_id` becomes nullable (NULL = the person away isn't an approver, so nobody covers). Existing rows keep their delegate; the foreign key and index stay; no data change, no trigger. Recovery SQL at the top of the file. Applied by the start command, **never by Database Manager → Import**.
- No new environment variable, cron job, setting or provider.

### AE2. After publishing
1. GoDaddy → **Update Preview** (the migration runs on start, a second or two).
2. Sign in as someone who is not an approver (designation not ticked Approver, nothing waiting, not a HOD / reporting manager / approver-group member) → Profile → **Out of office**: there is no "Who approves while you're away" field; set two days and **Set out of office** → "Saved. You've been told."; **End now** ends it.
3. As an approver: the field is still there and required.
4. **Publish to Live**.

## Part AF: v1.113.0 (pending matrix, link fields, sent back, Team reports cover)

### AF1. Migration (runs by itself on start; backward compatible)
- `202612071000_user_team_report_scope.sql` (v1.113.0, D-664): `users.team_report_scope` ENUM('DIRECT','WHOLE_TEAM') NOT NULL DEFAULT 'DIRECT' is added. Everyone starts on DIRECT (the owner's default); the v1.112 code never reads it, so rolling back the code needs nothing. No trigger, no data change. Recovery SQL at the top of the file. Applied by the start command, **never by Database Manager → Import**.
- New setting `general.overdue_report_sent_back_days` (default 2; Super Admin → Security → General): no migration.

### AF2. After publishing
1. GoDaddy → **Update Preview** (the migration runs on start, a second or two).
2. Admin → Users → open a manager → **Team reports cover**: Direct reports only (default) or Whole team (every level); save. Set Whole team for anyone who should keep the every-level team report (for example the MD). Bulk: tick people → **Team reports**.
3. Overdue items → **My team** as that manager opens on their setting; the toggle shows the other view; **Download team PDF** matches.
4. Classic view → **Approvals**: the pending matrix and trend; a Link field on a request; Super Admin → Security → General → **Send me a preview** (Sent Back for Changes part, team PDF).

## Part AG: v1.114.0 (every long text formats like an email)

### AG1. Migration (runs by itself on start; backward compatible)
- `202612071400_rich_text.sql` (v1.114.0, D-671): eight long-text columns VARCHAR → TEXT (`request_comments.body`, `approval_tasks.comment`, `consultations.question` / `answer`, `task_events.body`, `tasks.completion_note`, `meeting_actions.description`, `users.about_me`) and one new table `rich_images`. Every value is kept; no trigger, no data change; the v1.113 code reads and writes TEXT the same way. Recovery SQL at the top of the file. Applied by the start command, **never by Database Manager → Import**.
- No new environment variable, cron job, setting or provider. Pictures are stored in UPLOAD_DIR like attachments (they are in the backups like every upload).

### AG2. After publishing
1. GoDaddy → **Update Preview** (the migration runs on start, a few seconds).
2. Open a request → Discussion: type a line, select it, **B**; Enter; **Bulleted list**; add a small table (Table → 2 × 2) → **Post comment**: it shows formatted.
3. Switch to dark mode, and open the same request on a phone: the toolbar shows the basics; **All formatting options** opens the rest.
4. Raise a test ticket with a heading and a numbered list; open your email: the comment / ticket shows formatted, and WhatsApp (if on) shows the words only.
5. **Publish to Live**.

## Part BA: v1.132.0 (ticket requester's mobile; Approval resumption behaviour)
Built on v1.131.0 (Template Hub, Part AZ): publish Part AZ's steps too if v1.131.0 isn't live yet.

### BA1. What changes on the server
- **One migration, run by itself when the app starts** (`npm run db:migrate` in the start script): `database/migrations/202701021400_approval_resumption.sql`.
  - New column `approval_requests.resubmit_policy` (nullable); every request already in the database is set to `REQUESTING_STEP` (they keep resuming from the approver who asked, as before).
  - `workflow_definitions.resubmit_policy` default becomes `BEGINNING`, and every approval type is set to `BEGINNING` (Restart from first approver, the owner's default).
  - No trigger (nothing for database/optional), nothing deleted. It runs once (schema_migrations). Never paste it into GoDaddy's Database Manager → Import (that empties the database).
- No environment variable, cron job, WhatsApp template or npm package.
- Custom approval set-up keeps its choice inside its existing row (`custom_approval_settings.policy_json.resubmitPolicy`); until IT saves it, it reads as Restart.

### BA2. After publishing
1. GoDaddy → **Update Preview**. The start log shows `Applying 202701021400_approval_resumption.sql ...` then `Done.` (or "No pending migrations" on a later start).
2. Admin → Set-up → **Custom approval**: the card **After changes are requested** shows **Approval resumption behaviour** with **Restart from first approver** selected. To keep the old behaviour for new requests, choose **Resume from requesting approver** and **Save**.
3. IT Assets → Settings → **Approval types**: each set-up type shows its behaviour (Restart); change any with **Save behaviour**.
4. Open any ticket you may see: **Mobile** is next to Email (or "—").
5. Open a request that was sent back and resubmitted: the **Review cycle** card shows the round and resubmissions.
6. **Publish to Live.**

### BA3. Recovery
Forward fix preferred. Only if the schema must go, after rolling the code back to v1.131.x: the statements at the top of the migration file (set types back to `REQUESTING_STEP`, restore the old default, drop `approval_requests.resubmit_policy`, delete its `schema_migrations` row), run one at a time in phpMyAdmin → SQL (never Import). v1.131 code ignores the new column, so leaving it in place is harmless.
## Part AZ: v1.131.0 (Template Hub module)

### AZ1. What changes
- A new, **independent** module, **Template Hub** (owner spec, 2 Jan 2027; D-840..D-852): each department's standard Word / PDF templates. Employees preview and download their own department's; **Department PCs** (named per department), the IT team and the Super Admin upload, edit, replace, delete and restore; the Super Admin alone deletes permanently. Spec: `docs/specs/template-hub-v1131.md`.
- It arrives **switched Off** (`features.template_hub` = OFF): no menu, and every Template Hub page and API answers Not found. Nothing existing changes when it is Off.
- One npm package added: **`mammoth` 1.13.1** (BSD-2-Clause, pure JavaScript; the server-side Word preview). It is loaded at run time on the server only (`serverExternalPackages`), so the build's memory is unchanged in practice. The normal deploy installs it from `package-lock.json`; nothing to run by hand.
- No security header changes: PDFs open in the browser's own viewer in a new tab (`X-Frame-Options: DENY` stays).

### AZ2. Migration, settings, storage, automation
- **One migration, applied by the start script**: `202701021000_template_hub.sql`. Additive: four new tables (`department_template_permissions`, `department_templates`, `department_template_archive`, `department_template_activity`). **No trigger**, so no `-- @optional` block is needed; no existing table changes. Recovery SQL (four `DROP TABLE`) is in the file's header. Applied by the start command, **never by Database Manager → Import**.
- **One feature switch** (Super Admin → Features): **Template Hub** (Off / IT team only / On, default Off).
- **Three settings** (Super Admin → Security → General → **Template Hub**): largest file 20 MB, Recycle Bin days 30, days to keep replaced files 90 (0 = until the template is deleted for good).
- **Files** go under the existing upload folder: `UPLOAD_DIR/template-hub/<department id>/<random name>` (created by the app). Nothing to configure. They are in every backup with the other uploads.
- **One automation** on the existing job-runner call: `templateHubPurge` (every run; removes Recycle Bin templates older than the set days and old replaced files; runs even with the switch Off). See `docs/AUTOMATION_INVENTORY_AND_RECOVERY.md`.
- **No environment variable, cron job, WhatsApp template, email or provider.** The start script is unchanged.

### AZ3. Owner steps
1. **Back up first**: Super Admin → **Backup, restore & migrate** → Make a backup → Everything → keep on the server and download → Check package.
2. GoDaddy → **Update Preview**; Runtime Logs show `202701021000_template_hub.sql` applied once; `schema_migrations` lists it once.
3. Super Admin → Features → **Template Hub** → **IT team only** (trial).
4. Sidebar → **Template Hub → All Departments**: every active department is a card with 0 templates.
5. **Department PCs** (same group): add one or two people per department with the rights they need (upload, replace, delete, restore).
6. **Try it** with a sample file: Upload New Template → a PDF → open it → **Open the PDF preview** (new tab, pages and zoom work) → **Download** (the same file). Upload a Word .docx → the preview shows its text. Upload an old .doc → "Preview is unavailable for this document. Please download the file to view it." Replace a file, Delete it, find it in the **Recycle Bin**, **Restore** it. Try a renamed .exe as .pdf → refused.
7. Check the settings (Super Admin → Security → General → Template Hub).
8. **Publish to Live**; switch Template Hub **On** when the departments' templates are loaded.

### AZ4. Rollback
1. Switch **Template Hub Off** (Super Admin → Features): menu, pages and `/api/template-hub/*` stop at once (Not found); data and files are kept; the clean-up automation still honours the Recycle Bin days. Usually enough.
2. Code rollback: publish v1.130.0 / v1.129.1 again. The four tables and the `template-hub` folder stay unused.
3. Removing the tables (rare): the recovery SQL in the migration's header, in phpMyAdmin → SQL, after the code rollback; then delete `UPLOAD_DIR/template-hub` in File Manager.
4. **Never Database Manager → Import** for partial SQL (it drops every table first).

### AZ5. After publishing (verification)
1. `schema_migrations` lists `202701021000_template_hub.sql` once; `SHOW TABLES LIKE 'department_template%'` returns 4 rows.
2. With the switch Off: no Template Hub group in the sidebar; `/users/template-hub` answers Not found.
3. With IT team only: an IT Admin sees All Departments; an employee (switch On) lands on their own department and sees no Upload button.
4. Super Admin → Job runner shows **Template Hub clean-up** running OK.

## Part AY: v1.129.0 (Global Voice Dictation)
v1.128.0 is reserved for IT Assets (a separate, later release); v1.129.0 can be published on its own.

### AY1. What changes on the server
- **No migration, no new table, no environment variable, no cron job, no WhatsApp template, no npm package.**
- **Three settings** (group VOICE, `system_settings`; no row = the default): `voice.enabled` (On), `voice.privacy_mode` (Automatic), `voice.excluded_fields` (empty). Edited at **Admin → Set-up → Voice dictation** or Super Admin → Security → General → Voice dictation; history and audit as for every setting.
- **Two per-person keys** in `user_settings`, written when someone uses dictation: `voice.language`, `voice.notice_seen`.
- **Header:** `Permissions-Policy: camera=(self), microphone=(self), geolocation=()` (was `camera=(self), microphone=()` after v1.128.0), from `next.config.ts`. Browsers need HTTPS for the microphone (the site already is).
- Speech is recognised by the person's browser (on the device, or the browser maker's service after a one-time notice); nothing audio-related reaches the server.

### AY2. After publishing
1. GoDaddy → **Update Preview**. In the browser's DevTools → Network → any page → Response headers: `permissions-policy` contains `microphone=(self)`.
2. Admin → Set-up → **Voice dictation** shows On / Automatic. To keep it off for now, switch Off and Save.
3. On a test task in Chrome: click the title → microphone → the notice → Continue → Allow → speak → the words appear. Then run `docs/voice-dictation/REAL-DEVICE-CHECKLIST.md` on the devices you have.
4. **Publish to Live.**
## Part AX: v1.128.0 (IT Assets module)

### AX1. What changes
- A new module, **IT Assets**, inside ARS-CMS (owner, 27 Dec 2026: a module, not a separate app; D-772..D-790): asset register and registration, allocation with a handover the employee acknowledges, transfers, returns and inspection, stock, QR labels and phone scanning, maintenance (optionally raising a CMS ticket), warranty and AMC, licences and subscriptions, vendors, physical audits with reconciliation, book depreciation by month, retirement / write-off / disposal, the Excel import centre, 15 reports, exit clearance, and Super Admin → Control → IT Assets. Design: `docs/specs/it-assets-v1128-design.md`; owner checklist: `docs/ops/RELEASE-CHECKLIST-v1128.md`; UAT: `docs/qa/UAT-v1128-it-assets.md`.
- It arrives **switched Off** (`features.it_assets` = OFF): nothing shows until the Super Admin switches it on. Nothing existing changes when it is Off.
- Approvals use five ordinary **predefined approval types** in the existing engine (`ASSET_TRANSFER`, `ASSET_RETIRE`, `ASSET_WRITE_OFF`, `ASSET_DISPOSE`, `ASSET_DEPRECIATION`), created by an IT Assets admin from IT Assets → Settings.
- Security header: `Permissions-Policy` now allows the camera for the app's own pages only (`camera=(self)`, D-790), for the QR scanner.
- One npm package added: `@zxing/library` 0.23.0 (Apache-2.0, pure JavaScript; the QR decoder for browsers without BarcodeDetector, e.g. iPhone Safari). The normal deploy installs it from `package-lock.json`; nothing to run by hand.

### AX2. Migration, seed and settings
- **One migration, applied by the start script**: `202612281000_it_assets.sql`. Additive: 30 new `asset_*` tables, and two ENUMs widened (`record_files.entity_type` + `ASSET`, `notifications.category` + `ASSET`). **No trigger**, so no `-- @optional` block is needed; no existing row changes. Rollback SQL is in the file's header. Applied by the start command, **never by Database Manager → Import**.
- **One seed, run by the start script**: `004_it_assets.sql`: the seven IT Assets roles (IT Admin, IT Executive, IT Auditor, Finance, Management, HR, Read-only Auditor), nine **sample** categories with **sample** depreciation values (Finance to confirm, Q-060) and the module settings' defaults (Asset ID format `ARS-{PREFIX}-{SEQ5}`, financial year from April, 30-day alerts, 7-day overdue repairs, offline scanning on, handover terms). Idempotent: it never overwrites what an admin changed; it adds no asset, vendor, location or person.
- **One feature switch** (Super Admin → Features): **IT Assets** (OFF / IT team only / ON, default OFF).
- **Two automations** on the existing job runner call: `assetReminders` (once per India day: warranty, AMC, licence renewals, scheduled and overdue maintenance, low stock, unacknowledged handovers; one digest per kind and person; no duplicates) and `assetApprovals` (every run: applies any finished IT Assets approval not applied yet). Both do nothing while the switch is Off. See `docs/AUTOMATION_INVENTORY_AND_RECOVERY.md`.
- **No environment variable, cron job, WhatsApp template or provider.** QR codes use the existing `APP_BASE_URL`. Messages are in-app and email only (no WhatsApp template was supplied, Q-062).
- Publish v1.128.0 (it includes v1.127.1).

### AX3. Owner steps
1. **Back up first**: Super Admin → **Backup, restore & migrate** → Make a backup → Everything → keep on the server and download → Check package. Also Overview → Backups → **Back up now**.
2. GoDaddy → **Update Preview**; Runtime Logs show `202612281000_it_assets.sql` applied once and the seeds ran; `schema_migrations` lists it once.
3. Super Admin → Features → **IT Assets** → **IT team only** (trial).
4. Admin → Users → give the chosen people their **IT Assets roles** (Super Admin only). At least two people per approver role (IT Admin, Finance, Management).
5. As an IT Assets IT Admin: IT Assets → **Asset settings** → **Set up approval types**; choose the **Ticket form for repairs**; check the other settings.
6. Finance confirms the **sample depreciation settings** (IT Assets → Masters → Categories) **before** real assets are registered.
7. Add locations and vendors (Masters, Vendors).
8. Print a test label and **scan it on an iPhone and an Android phone**.
9. **Optional `assets.arssteels.net`** (owner DNS / cPanel step, no code change): GoDaddy → the app → Settings → Domains (or cPanel → Domains) → add `assets.arssteels.net` to the **same** app; add the **CNAME** `assets` (or A record) GoDaddy shows in the `arssteels.net` DNS (or Cloudflare); wait for Connected and SSL; if the origin lock is on, add the Cloudflare header rule for that hostname too (Part E2); add it to Firebase's authorised domains if people will use Google sign-in there (Part F). **QR codes keep pointing at the main host** (`APP_BASE_URL`, https://approval.arssteels.net): leave `APP_BASE_URL` unchanged.
10. **Publish to Live**; switch IT Assets **On** when the IT team is ready; load existing assets with the Import centre.

### AX4. Backups
- The asset tables are in every database backup and backup-centre package (nothing to add). Asset documents (invoices, photos, warranty cards) are record files in UPLOAD_DIR, in the backups like every attachment.
- The import centre keeps each batch's summary and error report; a batch can be reversed in a controlled way from the import page (no restore needed).

### AX5. Rollback
1. Switch **IT Assets Off** (Super Admin → Features): pages, `/api/it-assets/*`, reminders and the approval backstop stop at once; data is kept. Usually enough.
2. Code rollback: publish v1.127.1 again. The asset tables stay unused.
3. Restore the backup from AX3 step 1 **only if data is damaged** (Super Admin → Backup, restore & migrate → Restore…).
4. Removing the tables (rare): the rollback SQL in the migration's header, in phpMyAdmin → SQL, after the code rollback.
5. **Never Database Manager → Import** for partial SQL (it drops every table first).

### AX6. After publishing (verification)
1. `schema_migrations` lists `202612281000_it_assets.sql` once; `SELECT code FROM roles WHERE code LIKE 'ASSET\_%'` returns 7 rows; `SELECT COUNT(*) FROM asset_categories` returns 9 (or more).
2. With the switch Off: no IT Assets group in the sidebar; `/users/it-assets/mine` answers Not found.
3. With IT team only: an IT Admin sees the IT Assets group; Settings → Set up approval types creates the five types (Admin → Workflows lists them).
4. Register, allocate and acknowledge a test asset; the handover PDF opens; a person without access gets Not found for it.
5. Scan a printed label on an iPhone and an Android phone; the scan appears in "Your recent scans".
6. Super Admin → Automation: **IT Assets reminders** and **IT Assets approval outcomes** ran without errors.
7. **Publish to Live**. Never Database Manager → Import.

## Part AW: v1.130.0 (Dealer 360 removed; tasks from Salesforce records in project rules)

**Order of versions:** v1.128.0 (IT Assets) and v1.129.0 (Global Voice Dictation) are being built in parallel and may not be released yet. v1.130.0 was built on top of v1.127.1 and works on its own; versions don't have to be published in order. Publish whichever is green; a later one includes the earlier ones that were already on `main` when it was tagged (see the release notes).

### AW1. What the removal means
- **Dealer 360 is gone:** its sidebar entry, pages, tabs, the tour step, Help and guide topics. Anyone opening an old Dealer 360 link (bookmarks, old Pico Bot answers) sees **"Dealer 360 has been retired"** with **Home** (and **Open Salesforce** when connected). Its API answers `410`.
- **Kept:** the Salesforce connection (Super Admin → Connections → Salesforce: the integration user, token refresh), and **Pico Bot's Salesforce answers**, with each person's "Salesforce records Pico Bot may read" setting (that setting no longer decides Dealer 360).
- **Data left in place, nothing dropped** (TD-180): the audit rows `DEALER360_ACCOUNT_VIEWED`, old rate-limit counters `dealer360:<id>` (they expire by themselves), and any per-person page override for `users.dealer360` (now unused). A later clean-up can remove them.
- No dealer location is sent to OpenStreetMap any more (the page's map is gone; the CSP no longer allows it).

### AW2. Migration and settings
- **One migration, applied by the start script:** `202612281200_salesforce_rules.sql`: two new tables, `salesforce_rule_links` (one task per Salesforce record per rule) and `salesforce_rule_state` (each rule's schedule, cursor and back-off). Additive; no trigger, so no `-- @optional` block is needed. Detection and recovery are in the file's header.
- **One setting** (Super Admin → Connections → Salesforce): **Project rules may create tasks from Salesforce records** (`ai.salesforce.rules`), **On** by default. Off stops every Salesforce rule's checks and the task panels' live reads, at once.
- No environment variable, cron job, provider, WhatsApp template or npm package. The checks run on the existing job runner call (every 5 minutes) under **Project automations**.
- **Projects automations must be on** for the project (`features.pm_automations`), as for any rule.
- Publish v1.130.0 (it includes v1.127.1).

### AW3. Salesforce: what the integration user must be able to read (owner step)
Rules read **as the integration user** the Super Admin connected (Pico Bot's), never as the person. Read-only: no Create / Edit / Delete permission is needed and nothing is ever written.
- **Read** on each object you want rules on (for example Order, Secondary_Order__c, Site_Lead__c, Case, Lead), with field-level read on the fields the rules use (the builder only lists fields the integration user can read).
- **Read on User** (Email, Name): to match a record's Owner (or any user lookup) to an ARS user by email.
- **Read on Employee__c** (Name / Employee_Code__c, Email_Address__c): to match an Executive lookup to an ARS user by User ID (employee code) or email.
- "API Enabled" (already true for Pico Bot). Never give the integration user access to KYC fields it doesn't need; ARS never reads them anyway.

### AW4. After publishing: build a first rule
1. GoDaddy → **Update Preview**; `schema_migrations` lists `202612281200_salesforce_rules.sql` once.
2. Super Admin → Connections → Salesforce: **Connected**, and **Project rules may create tasks from Salesforce records** shows On.
3. Open an old Dealer 360 link (`/users/dealer-360`): the retired page shows; the sidebar has no Dealer 360.
4. As a **project owner**: the project → settings → **Automations** → **Add automation**. Name it. Trigger → **A Salesforce record matches conditions**.
5. Object: search and pick (e.g. **Secondary Order**). Add a condition (e.g. *Status equals Approved*). Keep **Only records created or changed after the rule is published** ticked for a first test. **How many match now?** shows a count.
6. Title `Follow up {{Name}}`; Due: *N working days after* = 2; Assignee from: the record's **Executive** (or **Owner**); fallback: yourself. Add 2–3 **panel fields**.
7. **Publish**, then **Check Salesforce now**. Change a matching record in Salesforce (or create one), wait a minute, press **Check Salesforce now** again: one task appears in the project, with a **Salesforce** panel and **Open in Salesforce**. Press it again later: no second task for the same record.
8. The rule's **Run log** shows "Created T-… from Salesforce …". If the card shows an error (for example the connection needs a new sign-in), fix it in Super Admin → Connections → Salesforce; the rule tries again by itself.
9. **Publish to Live**. Never Database Manager → Import.

## Part AV: v1.127.0 (a "Make changes" task for the requester; respond-by date and time)

### AV1. Migration and settings
- **One migration, applied by the start script**: `202612271000_changes_respond_by.sql`: `approval_tasks.respond_by_at` DATETIME NULL (the respond-by an approver gave with Ask for changes). Additive; no trigger, so no `-- @optional` block is needed. Detection and recovery are in the file's header.
- **One setting** (Super Admin → Security → General): `general.changes_task`, "Create a task for the requester when changes are requested", **On** by default. Off: no new task (open ones still close or cancel with their request); the respond-by still applies.
- **One automation** (`changesTasks`, "Make-changes tasks", on the existing job runner call every 5 minutes): gives a request already waiting for changes its task, once (idempotent: one task per send-back; up to 100 requests a run). On the first run after publishing, requests already sent back get their task, due at their existing respond-by day at 6:00 pm. **To avoid that, switch the setting Off before publishing** (owner step, D-768).
- No environment variable, cron job, WhatsApp template or npm package. The "Changes needed" WhatsApp template (`WA_CHANGES_REQUESTED_V1`) carries the respond-by and the task link in its existing reason variable.
- Publish v1.127.0 (it includes v1.126.1).

### AV2. After publishing
1. GoDaddy → **Update Preview**; `schema_migrations` lists `202612271000_changes_respond_by.sql` once.
2. Super Admin → Security → General: **Create a task for the requester when changes are requested** shows On.
3. On a test request, as the approver: **Ask for changes** shows **Respond by** prefilled (2 working days, 6:00 pm); send it back.
4. As the requester: My Tasks lists **Make changes: …**; open it: **Changes requested** shows the comment, the respond-by and the form; change a value and press **Resubmit for approval** → the task shows Done and the request is back with the approver.
5. Super Admin → Automation: **Make-changes tasks** ran without errors.
6. **Publish to Live**. Never Database Manager → Import.

## Part AU: v1.126.0 (Dealer 360: sub-accounts, quantity-only performance, Site Leads, Secondary Orders, Executive Performance)

### AU1. Migration and settings
- None. No table, migration, environment variable, cron job, setting, WhatsApp template or npm package. Nothing from Salesforce is stored in the database; pages are kept in the server's memory for 3 minutes (Refresh reads again).
- **Read-only:** Dealer 360 never writes to Salesforce and needs no new Salesforce object or field. The work (site leads, secondary orders, dealer approval, conversion, visits, site closure) stays in Salesforce.
- **The connected Salesforce integration user needs read access** (object Read + field-level Read) to:
  - **Account**: `ParentId`, `Consignee_Code__c`, `Customer_Code__c`, `Eligible_Limit__c`, `Ledger_Balance__c`, `Employee__c`, `MDE__c` (plus the fields of v1.120.0–v1.122.0).
  - **Dealer_Target__c**: `Dealer__c`, `Start_Date__c`, `Target__c`, `Status__c`.
  - **Invoice__c**: `Dealer_TargetInvoice__c`, `Invoice_Date__c`, `Total_Quantity__c`, `Status__c`.
  - **Secondary_Order__c**: `Name`, `Dealer_Distributor__c`, `Site__c` (its site lead), `Executive__c`, `MDE__c`, `Status__c`, `Order_date__c`, `Required_Date__c`, `Quantity_in_MT__c`, `Requested_Dealer_Approval_Date__c`, `Approved_Date__c`, `Conversion_Date__c`, `Conversion_Quantity__c`, `Order_Type__c`, `Source__c`, `Dealer_Rejected_Reason__c`, `Converted_Dealer_Distributor__c`, `Item__c`, `CreatedDate`, `LastModifiedDate`.
  - **Site_Lead__c**: `Name`, `Site_Name__c`, `Dealer__c`, `Executive__c`, `Created_by__c`, `Status__c`, `Site_Status__c`, `Sub_Status__c`, `Site_Conversion_Status__c`, `Leadstage__c`, `ARS_Lead_Stage__c`, `Total_Estimated_Steel_Requirement_MT__c`, `Immediate_Steel_Requirement_MT__c`, `Final_Converted_Qty__c`, `Next_Required_Quantity__c`, `Next_Requirement_Date__c`, `Required_Grade__c`, `Conversion_Date__c`, `Conversion_Number__c`, `Lost_Reason__c`, `Site_Type__c`, `Type_of_Building__c`, `Construction_Stage__c`, `Source__c`, `Site_Refered_by__c`, `Contact_PersonType__c`, `City__c`, `Last_Visit_Detail__c`, `CreatedDate`, `LastModifiedDate`. (The contact person's name and mobile are never read.)
  - **Visit__c**: `Name`, `Site__c` (and `Site__r.Dealer__c`), `Account__c`, `Executive__c`, `Visit_date__c`, `Visit_Type__c`, `Visit_Status__c`, `Visit_Activity__c`, `Lead_Conversion_Status__c`, `Next_Followup_Date__c`.
  - **Employee__c** (label "Executive"): `Employee_Name__c`, `Designation__c` (`Name` is the employee code and is not shown).
  - **Site_Lead__History**, **Secondary_Order__History** and **AccountHistory** (field history, for the timelines).
  A field or object the user can't read is left out or shows "not readable" with a note; the rest still show.
- Publish v1.126.0 (it includes v1.125.0).

### AU2. After publishing
1. GoDaddy → **Update Preview** (nothing to migrate).
2. Dealer 360 → a parent dealer: the **Accounts** box shows Self, All and its sub-accounts (with consignee codes); pick one and switch tabs: the choice stays in the address.
3. Overview: Target, Actual (MT), Achievement, Average monthly sales, Eligible Credit Limit, Ledger Balance; **Assigned Sales Executive** and **Assigned MDE/BD** show names, never employee codes; no Account Profile card.
4. Compare one dealer's current-year Actual with a Salesforce report of the Total Line Items Quantity of its invoices tagged to its Dealer Target (cancelled left out), and the Target with its Dealer Targets.
5. Site Leads, Secondary Orders, Executive Performance: the counts match a Salesforce list view for the same dealer; open a site lead and an order; the timeline and visits show.
6. **Print / Save as PDF** on Yearly Performance shows "Accounts: …".
7. **Publish to Live**. Never Database Manager → Import. Answer Q-051..Q-056 (see DEVELOPMENT-MEMORY).

## Part AT: v1.125.0 (Super Admin: every change to one request, grouped)

### AT1. Migration and settings
- **One migration, applied by the start script**: `202612251000_superadmin_request_changes.sql`. `request_comments` gets `hidden_at`, `hidden_by`, `hidden_reason` (NULL); `request_attachments` gets `delete_reason` (NULL). Additive; no trigger, so no `-- @optional` block is needed; the existing `trg_request_comments_keep_identity` trigger allows these columns to change. Recovery steps are in the file's header.
- No environment variable, cron job, setting, WhatsApp template or npm package. Messages use the existing "Changed by Super Admin" and "Approval needed" templates.
- Publish v1.125.0 (it includes v1.124.0).

### AT2. After publishing
1. GoDaddy → **Update Preview**; `schema_migrations` lists `202612251000_superadmin_request_changes.sql` once.
2. Super Admin → Control → an open test request: the six groups show (Steps, Approvers, Dates, Details, Status, Files & comments).
3. **Rename a step** with a reason → the confirmation repeats the new name and the reason → **Yes, rename step**; the request's timeline shows "Changed by Super Admin: renamed the step …".
4. **Put on hold** → **Resume** on the same test request; the requester gets one "Changed by Super Admin" message for each.
5. On a test request with a comment: **Hide a comment** → the request page shows "Hidden by Super Admin." to others; the Super Admin sees the text and the reason.
6. **Publish to Live**. Never Database Manager → Import.

## Part AS: v1.124.0 (Super Admin: Add an approver fixed, Add a step)

### AS1. Migration and settings
- **One migration, applied by the start script** (`node scripts/database/migrate.js` runs before `next start`): `202612241000_request_route_copies.sql`. One `ALTER TABLE workflow_versions`: two NULL columns (`instance_request_id`, `based_on_version_id`), a generated column `template_version_no`, the unique key `uq_workflow_versions_template_no (workflow_id, template_version_no)` in place of `uq_workflow_versions_no`, and an index on `instance_request_id`. Existing rows are the approval types' own versions; nothing in them changes. No trigger, so no `-- @optional` block is needed. Recovery steps are in the file's header.
- No environment variable, cron job, setting, WhatsApp template or npm package. Messages use the existing "Changed by Super Admin" and "Approval needed" templates.
- Publish v1.124.0 (it includes v1.123.0).

### AS2. After publishing
1. GoDaddy → **Update Preview**; the log shows the migration applied once (`schema_migrations` has `202612241000_request_route_copies.sql`).
2. Super Admin → Control → an open test request → **Add an approver**: the step's list shows only people who can approve (Manager and above), not the requester or the step's own approvers.
3. **Add a step** on the same test request: name, one approver, All must approve, "Before … (waiting now)", a reason; check the What happens line → **Add step**. The request page's journey shows the new step; the timeline shows "Changed by Super Admin: added the step …"; the new approver has it in Waiting for me.
4. Admin → the approval type's versions: unchanged (no new version).
5. **Publish to Live**. Never Database Manager → Import.

## Part AR: v1.123.0 (Dealer 360 performance review dashboard)

### AR1. Migration and settings
- None. No table, migration, environment variable, cron job, setting or npm package. A review tab makes up to three (Sales) or two (SSS) aggregate Salesforce queries per dealer, cached with the account for 3 minutes.
- The connected Salesforce user needs read access to **Dealer_Target__c** (Dealer, Start Date, Target, Status), **Order** (Account, Type, Status, Order Start Date, Total Quantity, Total Order Amount), **Invoice__c** (Dealer / Distributor, Invoice Date, Total Weight in MT, Invoice Amount Without GST (LC), Status), **Secondary_Order__c** (Dealer / Distributor, Order Date, Quantity in MT, Total Price, Status) and **Site_Lead__c** (Dealer, Created Date, Status, Total Estimated Steel Requirement MT, Final Converted Qty). A source it can't read shows "—" with a note; the rest still show.
- Publish v1.123.0 (it includes v1.122.0).

### AR2. After publishing
1. GoDaddy → **Update Preview** (nothing to migrate).
2. Dealer 360 → an account: the tab bar under the account card (Overview first). Each review tab: the year selector, Quantity / Value (or Count), tiles, chart (point at a year or month; Show as a table) and the table.
3. Compare one dealer's invoiced MT for last year, and one month's dispatched MT, with a Salesforce report; Achievement = invoiced ÷ target.
4. **Print / Save as PDF**: the print preview shows the dealer, code, year, generated time and "Data from Salesforce", with no menus.
5. Copy a tab's address into a new window: the same tab, year and measure open. **Refresh** works on every tab.
6. **Publish to Live**. Never Database Manager → Import. Answer Q-046..Q-048 if the figures should be counted differently.

## Part AQ: v1.122.0 (Dealer 360 account page as an analysis Overview)

### AQ1. Migration and settings
- None. No table, migration, environment variable, cron job, setting or npm package. Two more live Salesforce reads per account opened (the dealer's invoices summed by month, and the account's field history), cached with the account for 3 minutes; the connected Salesforce user needs read access to **Invoice__c** (Dealer / Distributor, Invoice Date, Total Weight in MT, Status) for the monthly chart, and **Account field history** for Recent Activity. Without them the page shows the yearly figures and the account's own dates instead.
- **CSP:** `frame-src` now also allows `https://www.openstreetmap.org` (the map embed; nothing else may be framed). No other header changes.
- Publish v1.122.0 (it includes v1.120.0 and v1.121.0).

### AQ2. After publishing
1. GoDaddy → **Update Preview** (nothing to migrate).
2. Open Dealer 360 → an account: the account card, six figures, Dealer Performance (month by month, "from invoices"), Credit & Order Position, Account Profile, Business Potential, Assigned Team, Location & Address, Contact, Recent Activity.
3. Compare Target Achievement with Current Year Actual ÷ Target in Salesforce, and a month in **Show as a table** with that month's invoices in Salesforce.
4. An account with a location: the OpenStreetMap map shows a pin (if the map is blank, check the browser console for a CSP message), **Open in Google Maps** opens the same place. An account without one: "No location saved".
5. **Refresh** still works and **Last updated** shows under the name; **All details** opens the v1.120.0 sections.
6. **Publish to Live**. Never Database Manager → Import.

## Part AP: v1.121.0 (Super Admin roll back: to a step, or undo the last decision)

### AP1. Migration and settings
- None. No table, migration, environment variable, cron job, setting or npm package. The new engine events (`ROLLED_BACK`, `DECISION_UNDONE`) are rows in the existing `approval_events`; the work-task note is a `task_events` row (`REQUEST_ROLLED_BACK`).
- Two optional WhatsApp templates: `ars_request_rolled_back_v1`, `ars_approval_rolled_back_v1` (wording in docs/NOTIFICATION-TEMPLATES.md). Until they are approved and recorded, those messages go by email and in the app only.
- Publish v1.121.0 (it includes v1.120.0).

### AP2. After publishing
1. GoDaddy → **Update Preview** (nothing to migrate).
2. Raise a test request with three steps (a custom request); approve steps 1 and 2 as their approvers.
3. Super Admin → Control panel → find it → open → **Roll back to step…**: three steps listed with their state and who decided; the box lists what was already set off. Pick step 2, give a reason, **Roll back**. The request shows In progress, round 2; step 2's approver has it under Waiting for me; the timeline has the rollback line and the old approval tagged Rolled back. The requester and step 2's approver got messages.
4. Step 2 approves again → **Undo last decision** shows that approval → reason → **Undo decision**: step 2 waits again; step 3's approval was withdrawn.
5. As an IT admin, `/superadmin/control` is Not found (the server refuses the action too).
6. Dealer 360 (D-719): open an account → **Last updated** shows a time → **Refresh** → "Updated just now · from Salesforce"; a second click straight away says "You just refreshed …". No setting needed.
7. **Publish to Live**. Never Database Manager → Import.

## Part AO: v1.120.0 (Dealer 360: Salesforce Accounts, live and read-only)

### AO1. Migration and settings
- None. No table, migration, environment variable, cron job, setting, provider or npm package. Dealer 360 reads Salesforce live through the existing connection (Super Admin → Connections → Salesforce) and keeps nothing in the database (a few minutes in the server's memory only). It uses the existing OAuth scopes (`api refresh_token`).
- Publish v1.120.0 (it includes v1.119.5).

### AO2. After publishing
1. GoDaddy → **Update Preview** (nothing to migrate).
2. Super Admin → Connections → Salesforce: the status is **Connected** (Test connection passes). Disconnected = Dealer 360 is off for everyone.
3. Admin → Users → a person → **Salesforce records Pico Bot may read for this person**: **Records they own** or **All** gives them Dealer 360 (None hides it). For "Records they own", their ARS email must be the email of exactly one active Salesforce user. The Super Admin always sees all.
4. Open **Dealer 360** in the sidebar: the account count and the first 25 accounts; search a customer code; filter a region; open an account and compare a few sections with Salesforce; **Open in Salesforce** opens the same record. No Customer KYC section (Aadhaar, PAN, bank details) is shown.
5. As a person with None: no Dealer 360 in the sidebar; `/users/dealer-360` says Salesforce access isn't set up.
6. **Publish to Live**. Never Database Manager → Import.

## Part AN: v1.119.4 (repeating tasks continue from the date a person set)

### AN1. Migration and settings
- None. No new environment variable, cron job, setting, provider or npm package. The repeat rule (`tasks.recurrence_json`) loses its `planned` day when a person changes the due date; nothing else in the data changes, and no existing task is rewritten (D-702).
- Publish v1.119.4 (it includes v1.119.0, the v1.119.2 driver pin and the v1.119.3 test fix).

### AN2. After publishing
1. GoDaddy → **Update Preview** (nothing to migrate).
2. On a daily periodic task due on an earlier day, change its due date to today and complete it: the next task is due tomorrow (or the next working day), not the day after the old date.
3. Undo: the next task goes and the task repeats again; complete it again: one next task.
4. **Publish to Live**. Never Database Manager → Import.

## Part AM: v1.119.0 (Pico Bot's All modules chat)

### AM1. Migration and settings
- None to run. No new environment variable, cron job, provider or npm package. One new setting, `ai.all_modules_chat` (Super Admin → Connections → AI providers → **All modules chat**), **ON by default**: an install that never set it gets the All modules chat at once. Set it OFF to go back to the single-module chats only. `ai.combined_chat` is no longer read (left in place, harmless).
- AI Rules gain three scopes (Projects, Tickets, Meetings, used by All modules chats); stored in the existing `ai_rules.chat_mode` column (VARCHAR(20)), no schema change.
- What the AI provider receives grows (privacy policy updated, 22 Dec 2026): compact lists from every module the person can open. The provider must still have business data allowed (unchanged).

- **Publish v1.119.3** (it includes v1.119.0 and v1.119.2; v1.119.3 only fixes a test). v1.119.1 moved the MySQL driver to 3.27.0, which can refuse the database sign-in after a MySQL restart (no TLS); v1.119.2 holds it at 3.25.0 (D-701, TD-147). After Update Preview, check that the app opens and signs in before trying Pico Bot.

### AM2. After publishing
1. GoDaddy → **Update Preview** (nothing to migrate).
2. Open Pico Bot as a person with the AI module: the header says **Using: All modules** and three suggested questions show.
3. Ask **What's pending with me today across everything?**: the answer has a part per module, record numbers open their record, and a **Sources:** line names the modules read.
4. As a person without, say, Tickets: ask about tickets; Pico Bot says it can't see that module.
5. **Publish to Live**. Never Database Manager → Import.

## Part AL: v1.118.1 (attachment preview on live; known host quirks)

### AL1. Known host quirks
- **Query parameter `inline` is blocked (17 Dec 2026, D-693).** On the live host, any address whose query string has a parameter named `inline` (any path, any value: `/api/attachments/2751?inline=1`, `/login?inline=1`, `/api/health?inline=1`) is answered by the hosting edge (GoDaddy's platform proxy behind Cloudflare) with `404`, `Content-Type: text/plain; charset=utf-8`, body `404 page not found`; the app never receives it. Other names pass (`?view=1`, `?preview=1`, `?view=inline`, `?disposition=inline`). The app's previews use `?view=1` since v1.118.1, and `tests/security/v11181-preview-param.test.ts` fails if any address in the code uses `inline`. The app still reads `?inline=1` for local runs, but on live such a link stops at the edge (TD-142).
- How to tell the edge from the app: the app's own 404 is JSON (`{"ok":false,…}`); the edge's is the plain text `404 page not found`.
- If another parameter name stops working the same way, probe it read-only (`/api/health?<name>=1`) before changing code.

### AL2. Migration
- None. No new environment variable, cron job, setting, provider or npm package.

### AL3. After publishing
1. GoDaddy → **Update Preview** (nothing to migrate).
2. Open a request with a picture and a PDF attached: **Preview** shows the picture; **Open** shows the PDF in a new tab (its address ends in `?view=1`); **Download** downloads.
3. A project's **Files** tab (if switched on): gallery pictures show; Preview and Open work.
4. Optional, read-only: `https://approval.arssteels.net/api/attachments/99999?view=1` without signing in answers the app's JSON 404, not the text page.
5. **Publish to Live**. Never Database Manager → Import.

## Part AK: v1.118.0 (formatted text never shows its tags; cleaner request PDF)

### AK1. Migration
- None. No new environment variable, cron job, setting, provider or npm package. Render and export time only: stored values are not rewritten (a long text saved from now on uses LF line ends; older values are cleaned when read).

### AK2. After publishing
1. GoDaddy → **Update Preview** (nothing to migrate).
2. **Custom approval:** copy a formatted line from another request, paste it into **Details**; the summary (Review & submit) shows it formatted, never `<p>`.
3. Open that request in **dark** mode: no white box behind the text.
4. **Download PDF** on a request whose long answer has several lines: no "?" at line ends or on blank lines; the answer spans the page; empty fields are not listed.
5. Admin → Records → open the request beside the table: words only.
6. **Publish to Live**. Never Database Manager → Import.

## Part AJ: v1.117.0 (one reason card)

### AJ1. Migration
- None. No new environment variable, cron job, setting, provider or npm package. Client-side only (`features/ui/ReasonCard.tsx`, the editor's `reason` layout and the hosts); every server action, rule and limit is unchanged.

### AJ2. After publishing
1. GoDaddy → **Update Preview** (nothing to migrate).
2. A task: **Cancel task** opens *Why cancel it?* (icon, subtitle, box with Emoji and *0 / 2000*, Cancel task outlined in red, Back blue); Esc closes it. **Mark blocked**: Back outlined, Mark blocked blue.
3. On a phone, an approval waiting for you: **Reject** in the bottom bar opens the drawer with the card.
4. A request you raised: the **Withdraw** card (*0 / 500*).
5. Check light and dark, then **Publish to Live**. Never Database Manager → Import.

## Part AI: v1.116.0 (three editor layouts)

### AI1. Migration
- None. No new environment variable, cron job, setting, provider or npm package. Client-side only (the editor's chrome, `features/ui/rich/TipTapEditor.tsx`); the server's rich-text sanitiser is unchanged.

### AI2. After publishing
1. GoDaddy → **Update Preview** (nothing to migrate).
2. Open an approval: the **Discussion** header shows the count; type in its box, Shift+Enter adds a line, Enter posts.
3. A task's comment box: Undo / Redo, B I U, lists, ⋯ (More formatting), Attach, @, Emoji, "Enter to send" and the round Send.
4. **New approval** → Details: the chips Normal / Default font / Size / Line spacing, Attach / Picture / Table / Link, "Rich text enabled".
5. Check light and dark and a phone, then **Publish to Live**. Never Database Manager → Import.

## Part AH: v1.115.0 (Waiting at my end on Approval Management)

### AH1. Migration
- None. No new environment variable, cron job, setting or provider. Reads only (`approval_tasks`, `approval_requests`, `delegations`, `users`, `departments`, the working calendar).

### AH2. After publishing
1. GoDaddy → **Update Preview** (nothing to migrate).
2. As an approver in the Classic view → **Approvals**: **Waiting at my end** with the chips **All / Pending / Hold / Changes requested** and their counts; Pending + Hold = the Waiting for me list's count.
3. Click a number under Pending: Waiting for me opens filtered (Show: Waiting (not on hold), the department and priority); under Hold: Show: Put on hold at my step; under Changes requested: Sent back for changes.
4. **By due date:** Today marked, overdue days shaded, Show as a table; switch to dark mode and check on a phone.
5. **Publish to Live**.
