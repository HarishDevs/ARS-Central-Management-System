# Production release checklist: v1.128.0 (IT Assets)

For the owner / Super Admin. Tick each box in order. Full technical steps: `docs/DEPLOYMENT.md` **Part AX**. Design: `docs/specs/it-assets-v1128-design.md`. UAT: `docs/qa/UAT-v1128-it-assets.md`.

**What this release does:** adds the IT Assets module (register, allocation and acknowledgement, transfers, returns, QR labels and phone scanning, maintenance, warranty / AMC, licences, physical audits, depreciation, retirement and disposal, import, reports). It arrives **switched Off**: nobody sees anything until you switch it on. Nothing existing changes.

**What it needs from you:** no new environment variable, no cron job, no WhatsApp template, no npm step beyond the normal deploy. One migration and one seed run by themselves on start.

---

## 1. Before publishing

- [ ] CI for v1.128.0 is green (the release notes give the run number).
- [ ] **Back up first**, with the existing backup centre: Super Admin → **Backup, restore & migrate** → **Make a backup** → Everything → your passphrase → keep on the server **and download**. Check it once: Restore… → **Check package** (nothing changes).
- [ ] Also Super Admin → Overview → Backups → **Back up now** (the daily database backup) and note the time.
- [ ] Decide who gets which IT Assets role (IT Admin, IT Executive, IT Auditor, Finance, Management, HR, Read-only Auditor). At least **two** people for each approver role (IT Admin, Finance, Management), so nobody has to approve their own request.

## 2. Publish

- [ ] GoDaddy → the app → **Update Preview**.
- [ ] Runtime Logs show the migration `202612281000_it_assets.sql` applied once and `Done. Ran N seed file(s).` before `Ready`.
  - The migration is **additive**: 30 new `asset_*` tables and two lists widened (files may belong to an asset; notifications may be of category "IT Assets"). **No trigger**, no change to existing rows. Rollback SQL is in the file's header.
  - The seed `004_it_assets.sql` adds the seven IT Assets roles, nine **sample** categories and the module's default settings. It is idempotent (running again changes nothing you edited) and adds **no** asset, vendor, location or person.
- [ ] Preview: sign in as the Super Admin; the app works as before; IT Assets is not in the sidebar (switch Off).

## 3. Switch on and set up (on Preview first)

- [ ] Super Admin → **Features** → **IT Assets** → **IT team only** (a trial) — later **On** for everyone.
- [ ] Admin → **Users** → open each chosen person → tick their **IT Assets** role → Save. **Only the Super Admin can do this** (an IT Admin can't grant asset roles).
- [ ] As an IT Assets **IT Admin**: IT Assets → **Asset settings** → **Set up approval types**. Expected: the five types are created (IT asset transfer, retirement, write-off, disposal, depreciation period). Change any route in **Admin → Workflows** if you want different approvers.
- [ ] Asset settings → **Ticket form for repairs**: pick the Ticketing form repairs should raise (e.g. IT Hardware), or leave empty for no ticket.
- [ ] Check the other settings: Asset ID format `ARS-{PREFIX}-{SEQ5}`, financial year starts in **April (4)**, alert days, offline scanning, handover terms (the words employees acknowledge).
- [ ] **Confirm the sample depreciation settings with Finance** (IT Assets → Masters → Categories: method, useful life, WDV rate, residual %, pro-rata). They are placeholders, not statutory rates (Q-060). Change them **before** registering real assets: each asset copies its category's values when registered.
- [ ] Masters → add your real **locations** (plant / office / floor) and **vendors**; check brands and models.

## 4. Try it (Preview)

- [ ] Register one test laptop (serial `SN-TEST-0001`), allocate it to a test person, acknowledge as that person, open the handover PDF.
- [ ] **QR labels** → print a test label (any printer; A4 sheet of 24) → scan it with an **iPhone** (Safari) and an **Android** phone (Chrome), from IT Assets → **Scan a QR code** and from the phone's own camera app. Expected: the asset opens after sign-in; refusing the camera shows how to allow it, and the Asset ID can be typed.
- [ ] Super Admin → Automation: **IT Assets reminders** and **IT Assets approval outcomes** ran without errors.
- [ ] Run the UAT checklist's role sections you care about most (at least §1 settings, §2 register / allocate / return, §5 Finance hand-check).
- [ ] Remove or retire the test data you don't want on Live (drafts: Discard draft; registered test assets: retire / dispose, or ask IT to mark them via Super Admin → Control → IT Assets → Archive).

## 5. Go live

- [ ] **Publish to Live**. Never Database Manager → Import.
- [ ] Switch **IT Assets** → **On** when the IT team is ready (or keep **IT team only** while you load data).
- [ ] Load existing assets with the **Import centre** (IT Admin): download the template, fill it, preview, fix the error report, import. Rows whose employee or location can't be matched are imported **flagged for verification**, not assigned.

## 6. Optional: assets.arssteels.net

The app is one app; `assets.arssteels.net` can point at it as a second address. This is an owner step in GoDaddy / cPanel, no code change:

- [ ] GoDaddy → the app → **Settings → Domains** (or cPanel → Domains → Create a new domain / alias) → add `assets.arssteels.net` for the **same** app.
- [ ] GoDaddy DNS for `arssteels.net` (or Cloudflare, if it manages the zone) → add the record GoDaddy shows: a **CNAME** `assets` → the app's address, or an **A** record. Wait for **Connected** and **SSL active**.
- [ ] If the origin lock (Part E2) is on, add the same Cloudflare header rule for the hostname `assets.arssteels.net`.
- [ ] Firebase → Authentication → Settings → **Authorised domains** → add `assets.arssteels.net` (only if people will sign in with Google there).
- [ ] Open https://assets.arssteels.net → sign in → IT Assets works.
- **QR codes keep pointing at the main host.** Labels encode `APP_BASE_URL` (`https://approval.arssteels.net`)/users/it-assets/q/…, so printed labels work whatever address people use; don't change `APP_BASE_URL` for this. If you want `assets.arssteels.net` to open the IT Assets page directly, a redirect from `/` to `/users/it-assets` can be added later (ask IT; not in v1.128.0).

## 7. Rollback (only if something is wrong)

1. **Switch it off** first: Super Admin → Features → IT Assets → **Off**. Pages, routes, reminders and the approval backstop stop at once; nothing else in the app is affected; asset data is kept. This is usually all you need.
2. If the code itself must go back: GoDaddy → publish the previous version (v1.127.1). The asset tables stay and are simply unused (the older code never reads them).
3. **Restore the backup only if data is damaged**, from Super Admin → Backup, restore & migrate → Restore… (the package made in step 1). It puts everything back to that moment for everyone and signs everyone out.
4. To remove the module's tables completely (rarely needed): run the rollback SQL from the header of `database/migrations/202612281000_it_assets.sql` in **phpMyAdmin → SQL**, after rolling the code back.
5. **Never use GoDaddy DB Manager → Import** for partial SQL: it drops every table first and has emptied the live database before.

**Signed off:** ______ (owner) · Date ______
