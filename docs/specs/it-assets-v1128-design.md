# IT Assets (v1.128.0): design

| | |
|---|---|
| Release | v1.128.0 (27 Dec 2026), decisions D-772..D-790, open questions Q-059..Q-062 |
| Spec | `docs/specs/it-assets-v1128.md` (the owner's master prompt, 27 Dec 2026) |
| Owner rule | "Use Existing Application Modules wherever Necessary and Possible": a **module inside ARS-CMS**, not a separate app |
| Switch | Super Admin → Features → **IT Assets** (`features.it_assets`: OFF by default, IT_ONLY, ON) |
| Code | `server/assets/*` (services, pure rules), `app/users/it-assets/**` (pages, server actions), `app/api/it-assets/**` (downloads), `features/assets/**` (UI), `database/migrations/202612281000_it_assets.sql`, `database/seeds/004_it_assets.sql` |
| Tests | `tests/assets/*` (unit: depreciation, money, lifecycle, permissions, scan parsing, import rules, dashboard buckets, handover PDF, ops rules), integration and Playwright suites listed in the build-status file |

Contents: §1 Overview · §2 Reuse inventory · §3 Data model · §4 Lifecycle · §5 Depreciation · §6 Roles and permissions · §7 QR and scanning · §8 Approvals · §9 Notifications and automations · §10 Import · §11 Security notes · §12 Not built / open

---

## 1. Module overview

IT Assets keeps every IT asset of ARS (laptops, desktops, monitors, printers, network devices, servers, phones, UPS, accessories and stock items) from registration to disposal, tracked by **employee, department and location**, with the money side (cost, capitalised cost, book depreciation, net book value, maintenance spend, disposal value).

| Spec §4 module | Where it lives |
|---|---|
| 1 Dashboard | `/users/it-assets` (`server/assets/dashboard.ts`, every number from the database) |
| 2 Asset Register, 5 Registration, 6 Specifications | `/users/it-assets/register`, `/register/new`, `/[id]`, `/[id]/edit` (`register.ts`) |
| 3 Categories, 4 Brand & Model, locations | `/users/it-assets/masters` (`masters.ts`) |
| 7 Allocation, 8 Transfer, 9 Return, 10 Inventory & Stock | `/users/it-assets/movements` (`movements.ts`, `requests.ts`, `movements-read.ts`) |
| 11 QR Code Management | `/users/it-assets/labels` (`labels.ts`, `lib/qr/encode.ts`) |
| 12 Mobile QR Scanner | `/users/it-assets/scan`, `/users/it-assets/q/<token>` (`scan.ts`, `features/assets/qr/*`) |
| 13 Maintenance | `/users/it-assets/maintenance` (`maintenance.ts`) |
| 14 Warranty, 15 AMC | `/users/it-assets/contracts` (`contracts.ts`) |
| 16 Asset Audit, 17 Reconciliation | `/users/it-assets/audits`, `/audits/[id]/scan` (`audits.ts`) |
| 18 Financial, 19 Depreciation | `/users/it-assets/finance` (`finance.ts`, `depreciation.ts`, `money.ts`) |
| 20 Disposal | `/users/it-assets/disposals` (`requests.ts`, `reports.ts`) |
| 21 Software Licences, 22 Subscriptions | `/users/it-assets/licences` (`licences.ts`) |
| 23 Vendors | `/users/it-assets/vendors` (`vendors.ts`) |
| 24 Asset Documents | the profile's Documents card (`documents.ts`, record files) |
| 25 Excel Import Centre | `/users/it-assets/import` (`import.ts`, `features/assets/ops/import-rules.ts`) |
| 26 Reports & Analytics | `/users/it-assets/reports` (`reports.ts`, 15 reports) |
| 27 Approval Management | five approval types in the CMS engine (§8) |
| 28 Notification Centre | the CMS Inbox and email (§9) |
| 29 User & Role Management | Admin → Users (seven asset roles, Super Admin only) |
| 30 Settings | `/users/it-assets/settings` (`settings.ts`, `asset_settings`) |
| 31 Activity Logs | each asset's History (`asset_events`) + the CMS audit log |
| Employee pages | `/users/it-assets/mine` (My assets, acknowledge), `/users/it-assets/team` (HOD: whole reporting tree) |
| Exit clearance | `/users/it-assets/exit` (`exit.ts`) |
| Super Admin | Super Admin → Control → IT Assets (`server/assets/override.ts`, `app/superadmin/control/asset-actions.ts`) |

---

## 2. Reuse inventory

### 2.1 Reused CMS pieces

| Piece | How IT Assets uses it |
|---|---|
| **Login and sessions** | `requireArea("users")` / `requireApiArea("users")` through `server/assets/context.ts` (`assetPage`, `assetActionActor`). No separate sign-in; the same HMAC session, idle limit and page-access rules. |
| **Users, departments, reporting hierarchy** | The employee master. Allocations point at `users.id` and `departments.id`; HOD scope is `teamOf()` (the whole reporting tree, "My team = full hierarchy", D-579). People are never copied into asset tables. |
| **Roles** | Seven ordinary CMS roles (`roles` / `user_roles`, seed 004), assigned in **Admin → Users** by a **Super Admin only** (`server/admin/user-rules.ts checkRoleChange`, D-774). |
| **Approval engine** | Five PREDEFINED approval types (`ASSET_TRANSFER`, `ASSET_RETIRE`, `ASSET_WRITE_OFF`, `ASSET_DISPOSE`, `ASSET_DEPRECIATION`) with ROLE approvers, created once from IT Assets → Settings (`approvals.ts`). The engine's `mutate()` calls `syncAssetApproval` inside its own transaction; the `assetApprovals` automation is the backstop (§8). No new approval system (owner, D-783). |
| **Tickets** | A repair can raise a CMS ticket on the form chosen in settings (`maintenance_ticket_type_id` → `raiseTicket`); `asset_maintenance.ticket_id` links them. A failure never undoes the repair record (written to history, retry button). |
| **Working calendar** | `loadWorkingCalendar` + `addWorkingDays` give a raised ticket's needed-by date (3 working days when the repair has no due date). |
| **CMS calendar** | `server/assets/calendar.ts` is an **IT Assets** source of the existing calendar (kind `asset`, label "IT Assets"), only while the switch is on for the person: everyone sees the expected return date of each asset they hold; IT Assets staff (`view_all`) also warranty ends, AMC / extended-warranty ends, licence renewals, maintenance due dates and audit due dates. Bounded to the dates asked, capped at 200, no costs in titles, not synced to Google Calendar. |
| **Notifications outbox** | In-app + email, category `ASSET` (`notify.ts queueAssetMessages`), written inside the business transaction, delivered after commit; the outbox's claim, retry and logs apply. No WhatsApp (no template, Q-062). |
| **Record files** | Asset documents are `record_files` rows with `entity_type = 'ASSET'` (invoice, photo, warranty card, other); same size, type and signature checks and storage; served by `GET /api/files/[id]` with an ASSET branch. Never deleted. |
| **Import helpers** | `server/import/xlsx-read.ts` rules (numbers as typed, dates as YYYY-MM-DD) extended to any worksheet; CSV and XLSX. |
| **Exports** | `server/reports/export.ts` (CSV / XLSX / PDF) for the 15 reports and the depreciation exports; `canExport` ("Can export") applies. |
| **Charts** | The hand-drawn SVG chart components of Analytics (`KpiTile`, `ChartFrame`, `Donut`, `GroupedBars`, `BarList`). No chart library added. |
| **PDF** | `pdf-lib` with the request-summary look (A4, Helvetica, ARS logo) for the handover document (`handover-pdf.ts`). |
| **QR** | `lib/qr/encode.ts` (`encodeQr`, `qrPath`) draws the QR as SVG on labels and the profile. No QR library added. |
| **Audit log** | `recordAudit` for every change, download and denied access (`ASSET_*` actions). |
| **Ctrl+K quick search** | `/api/me/quick` returns `assets` (Asset ID, name, serial) in the register's scope (`search.ts`) while the switch is on. |
| **Super Admin Control** | Control → IT Assets: find any asset, force its status with a reason (≥10 characters), archive / un-archive. Asset approval requests are ordinary requests, so Control → Approvals changes them. |
| **Feature switch** | `features.it_assets` ON / OFF / IT_ONLY like every module switch (`server/settings/features.ts`); `requireFeature` on pages; switched-off modules show as Coming soon. |
| **Page-access registry** | Two page keys in `server/authorization/pages.ts`: `users.assets_mine` (My assets, team, QR page, scanner) and `users.assets` (everything else, plus `/api/it-assets/*`). |
| **Sidebar and Classic menu** | `server/assets/nav.ts` adds an "IT Assets" group (only links the person may open); `features/shell/classic-modules.ts` adds the Classic "IT Asset Management" menu. |
| **Rate limits** | `server/security/limits.ts` `overLimit` (`LIMITS.pdf` = 20 a minute) on every download. |

### 2.2 What is new, and why

| New piece | Why nothing existing fitted |
|---|---|
| `asset_*` tables (30) | Assets, allocations, depreciation and audits have no home in requests, tasks or tickets; reusing those tables would bend their meaning and their invariants. |
| **Locations master** (`asset_locations`) | No location master existed in the CMS (D-773): plant → building → floor → room, with codes. |
| **Depreciation engine** (`depreciation.ts`, `money.ts`) | No money arithmetic existed; it had to be integer paise, pure and hand-checked (§5). |
| **Lifecycle** (`lifecycle.ts`) | An explicit transition table so no status is ever set directly (§4). |
| **Scanner** (`features/assets/qr/Scanner.tsx`, `fallback.ts`, `AuditScan.tsx`) | No camera feature existed. BarcodeDetector where the browser has it, `@zxing/library` 0.23.0 (Apache-2.0, pure JS) otherwise (§7). |
| Module settings (`asset_settings`) | `system_settings` stay Super Admin only (D-016); IT Assets admins need their own small settings. |
| Reminder de-duplication (`asset_alert_sends`) | One key per reminder so no job run sends twice (§9). |

---

## 3. Data model

Migration `202612281000_it_assets.sql`: additive only, **no trigger**, rollback SQL in its header. Money is `DECIMAL(15,2)` (handled in code as integer paise), rates `DECIMAL(9,4)`, every timestamp UTC (dates are India calendar dates). Two existing ENUMs widened: `record_files.entity_type` + `'ASSET'`, `notifications.category` + `'ASSET'`.

### 3.1 Masters and settings

| Table | Key columns | Unique keys / what they enforce |
|---|---|---|
| `asset_settings` | `setting_key` PK, `value`, `updated_by` | One value per setting. |
| `asset_locations` | `code`, `name`, `kind` (PLANT, OFFICE, WAREHOUSE, BUILDING, FLOOR, ROOM, OTHER), `parent_id` (self), `address`, `active` | `uq_asset_locations_code`: one location per code. |
| `asset_vendors` | `code`, `name`, `services` SET(SUPPLY, REPAIR, AMC, SOFTWARE, DISPOSAL), contact, email, phone, `gstin`, `active` | `uq_asset_vendors_code`. |
| `asset_categories` | `code`, `name`, `id_prefix`, `is_accessory`, `is_consumable`, `spec_fields_json`, `dep_method` (SLM, WDV, NONE), `useful_life_months`, `wdv_rate_percent`, `residual_percent`, `pro_rata` (DAY, MONTH), `capitalise_min`, `low_stock_level` | `uq_asset_categories_code`; `uq_asset_categories_prefix` (each prefix gives distinct Asset IDs). |
| `asset_brands` | `name`, `active` | `uq_asset_brands_name`. |
| `asset_models` | `brand_id`, `category_id`, `name`, spec defaults | `uq_asset_models (brand_id, name)`. |
| `asset_sequences` | `series` PK, `next_value` | Number series claimed under a row lock: Asset IDs and TRF / HND / MNT / AUD / DSP / RET / LIC / IMP numbers never repeat. |

### 3.2 The register and its history

| Table | Key columns | Unique keys / what they enforce |
|---|---|---|
| `assets` | `asset_tag` (Asset ID; NULL only while a draft), `qr_token` CHAR(22), `is_draft`, category / brand / model, `serial_no` and generated `serial_key` (upper-case, spaces and dashes removed), `status` (13 values, §4), `asset_condition`, `specs_json`, `hostname` / `mac_address` / `ip_address` (infra), purchase (`vendor_id`, PO, invoice, dates, `purchase_cost`, `capitalized_cost`), warranty, where and with whom (`location_id`, `department_id`, `custodian_user_id`, `location_verified`), book depreciation (`dep_method`, `useful_life_months`, `wdv_rate_percent`, `residual_value`, `pro_rata`, `dep_start_date`, `opening_accumulated_dep`, `opening_as_of`), `disposal_value`, `retired_at`, `disposed_at`, `import_batch_id`, `row_version`, `archived_at`, `deleted_at` | `uq_assets_tag`: an Asset ID is given once and never changes. `uq_assets_qr`: one QR per physical asset. `uq_assets_serial (category_id, serial_key)`: a serial number can't repeat within a category, however it is typed (the database decides a race). `row_version`: a stale edit is refused. |
| `asset_events` | `asset_id`, `event_type`, `from_status`, `to_status`, `actor_id`, `summary`, `payload_json`, `created_at` DATETIME(3) | **Immutable history**: never updated or deleted (every registration, status change, allocation, transfer, return, repair, audit finding, depreciation post, label print, document, override). |

### 3.3 Movements

| Table | Key columns | Unique keys / what they enforce |
|---|---|---|
| `asset_handovers` | `handover_no`, `kind` (ISSUE, RETURN), `user_id`, `issued_by`, `acknowledged_at`, `ack_note`, `ack_ip` | `uq_asset_handovers_no`. The acknowledgement (time and IP) is the employee's digital receipt. |
| `asset_allocations` | `asset_id`, `user_id`, `department_id`, `location_id`, `handover_id`, `start_at`, `expected_return_on`, `end_at`, `end_reason` (RETURNED, TRANSFERRED, EXIT, MISSING, WRITTEN_OFF, CORRECTION), generated `open_asset_id` = `IF(end_at IS NULL, asset_id, NULL)` | `uq_asset_allocations_open (open_asset_id)`: **at most one open allocation per asset**. Two simultaneous allocations: the database lets exactly one win. Rows are never deleted (history kept). |
| `asset_transfers` | `transfer_no`, `asset_id`, from / to user, department, location, `reason`, `status` (PENDING_APPROVAL, APPROVED, COMPLETED, REJECTED, CANCELLED, FAILED), `request_id`, generated `open_asset_id` (while PENDING_APPROVAL or APPROVED) | `uq_asset_transfers_open`: **one open transfer per asset**. `uq_asset_transfers_request`: one transfer per approval request. |
| `asset_returns` | `asset_id`, `allocation_id`, `returned_by_user`, `received_by`, `returned_at`, `reported_condition`, `reason` (NOT_NEEDED, REPLACEMENT, EXIT, TRANSFER, REPAIR, OTHER), `exit_clearance_id`, `inspection_result` (PASS, NEEDS_REPAIR, DAMAGED), inspector, note | Pending inspections are rows with `inspection_result IS NULL`. |
| `asset_exit_clearances` | `user_id`, `last_working_day`, `status` (OPEN, CLEARED, CANCELLED), generated `open_user_id` | `uq_asset_exit_open`: **one open exit clearance per person**; while open nothing new is allocated or transferred to them. |

### 3.4 Maintenance, contracts and licences

| Table | Key columns | Unique keys / what they enforce |
|---|---|---|
| `asset_maintenance` | `maint_no`, `asset_id`, `kind` (REPAIR, PREVENTIVE, INSPECTION, UPGRADE), `complaint`, `reported_by`, `technician`, `vendor_id`, `ticket_id` → tickets, `status` (OPEN, IN_PROGRESS, CLOSED, CANCELLED), `status_before`, `under_warranty`, `scheduled_on`, `due_on`, `started_at`, `closed_at`, `resolution`, `parts`, `cost`, `downtime_hours` | `uq_asset_maint_no`. |
| `asset_contracts` | `contract_no`, `kind` (AMC, EXTENDED_WARRANTY), `vendor_id`, `start_date`, `end_date`, `cost`, `coverage`, `visits_per_year`, `active` | `uq_asset_contracts_no (vendor_id, contract_no)`. |
| `asset_contract_items` | PK (`contract_id`, `asset_id`) | An asset is on a contract once. |
| `asset_licenses` | `license_no`, `kind` (LICENSE, SUBSCRIPTION), `name`, `publisher`, `vendor_id`, `license_type`, `seats`, `cost`, `billing_cycle`, `start_date`, `renewal_date`, `auto_renew`, `owner_user_id`, `department_id`, `status` | `uq_asset_licenses_no`. **No licence key is stored** (Q-061); a note that looks like one is refused. |
| `asset_license_assignments` | `license_id`, `user_id` or `asset_id`, `assigned_by`, `assigned_at`, `released_at`, generated `open_key` = `license:U<user>` or `license:A<asset>` while held | `uq_asset_lic_assign_open`: a person or device holds one seat of a licence at a time. Seats are given under a row lock on the licence (two people can't both take the last seat). |

### 3.5 Retirement, disposal, depreciation, approvals

| Table | Key columns | Unique keys / what they enforce |
|---|---|---|
| `asset_retirements` | `retire_no`, `asset_id`, `kind` (RETIRE, WRITE_OFF), `reason`, `status`, `request_id`, generated `open_asset_id` | `uq_asset_retire_open`: one open retirement / write-off per asset; `uq_asset_retire_request`. |
| `asset_disposals` | `disposal_no`, `asset_id`, `method` (SALE, SCRAP, DONATION, BUYBACK, E_WASTE), `proposed_value`, `final_value`, `buyer`, `vendor_id`, `data_wiped`, `status`, `request_id`, `nbv_at_disposal`, `gain_loss`, generated `open_asset_id` | `uq_asset_disposals_open`: one open disposal per asset; `uq_asset_disposals_request`. |
| `asset_dep_periods` | `period_month` (YYYY-MM), `fy_label`, `book` (BOOK only), `status` (DRAFT, PENDING_APPROVAL, LOCKED, REJECTED), `request_id`, `total_charge`, `asset_count`, `computed_by/at`, `locked_at`, `row_version` | `uq_asset_dep_periods (book, period_month)`: one period per month; `uq_asset_dep_periods_request`. |
| `asset_dep_entries` | `period_id`, `asset_id`, `kind` (REGULAR, ADJUSTMENT, DISPOSAL), `method`, `days_in_use`, `opening_value`, `charge`, `closing_value`, `accumulated`, `note` | `uq_asset_dep_entries (period_id, asset_id, kind)`: one regular and at most one adjustment per asset and month. A LOCKED period's entries never change. |
| `asset_approval_links` | `request_id` PK → approval_requests, `kind` (TRANSFER, RETIRE, WRITE_OFF, DISPOSE, DEPRECIATION), `ref_id`, `outcome`, `applied_at` | One link per request; `applied_at` marks the **one** time the asset side was applied (idempotency). |

### 3.6 Audits, scans, imports, reminders

| Table | Key columns | Unique keys / what they enforce |
|---|---|---|
| `asset_audits` | `audit_no`, `title`, `location_id`, `department_id`, `status` (PLANNED, IN_PROGRESS, SUBMITTED, RECONCILED, CANCELLED), dates, submitter, reconciler, `reconcile_note` | `uq_asset_audits_no`. |
| `asset_audit_auditors` | PK (`audit_id`, `user_id`) | An auditor is on an audit once. |
| `asset_audit_items` | `audit_id`, `asset_id`, `expected`, expected location / person, `result` (PENDING, VERIFIED, MISMATCH, MISSING, UNEXPECTED), found location / person / condition, `note`, `photo_file_id` (reserved, not used in v1.128.0), `scanned_by`, `scanned_at`, `scan_key`, `resolution` (ACCEPT_FOUND, KEEP_RECORD, MARK_MISSING, NO_ACTION), resolver | `uq_asset_audit_items (audit_id, asset_id)`: one line per asset per audit; a later scan (by the device's scan time) wins. |
| `asset_scan_log` | `scan_key`, `asset_id`, `raw_value`, `user_id`, `context` (LOOKUP, AUDIT), `audit_id`, `outcome`, `scanned_at` (device time), `created_at` | `uq_asset_scan_key (user_id, scan_key)`: **the same scan sent twice (a retry, an offline queue) is stored once** and answers the first result. |
| `asset_import_batches` | `batch_no`, `file_name`, `file_sha256`, `status` (IMPORTED, REVERSED, PARTLY_REVERSED), row counts, `summary_json` (the error report), reversal fields | `uq_asset_import_batches_no`; the same file (by SHA-256) can't be imported twice while a live batch of it exists. |
| `asset_alert_sends` | `alert_key` PK, `alert_type`, `sent_to` | One row per reminder key (e.g. `warranty:<asset>:<end date>`) and per India day's run: **no reminder is sent twice**. |

---

## 4. Lifecycle

No status is ever set directly. `core.ts transition()` is the only writer of `assets.status`: it checks the (from, to, action) triple against `lifecycle.ts TRANSITIONS`, bumps `row_version`, writes `asset_events` and the audit log. The one exception is **Super Admin → Control → Force status** (reason required, `SA_OVERRIDE` event).

| From | Action | To | Who triggers it (capability) |
|---|---|---|---|
| REQUESTED | APPROVE_PURCHASE | APPROVED | IT (`move`, manual step) |
| APPROVED | ORDER | ORDERED | IT (`move`) |
| ORDERED | RECEIVE | RECEIVED | IT (`move`) |
| RECEIVED | SEND_FOR_INSPECTION | UNDER_INSPECTION | IT (`move`) |
| RECEIVED | INSPECT_PASS | AVAILABLE | IT inspection (`move`) |
| UNDER_INSPECTION | INSPECT_PASS | AVAILABLE (no open allocation) / ALLOCATED (allocation still open, e.g. after a repair) | IT inspection (`move`) |
| UNDER_INSPECTION | INSPECT_REPAIR | UNDER_REPAIR (a maintenance record is opened) | IT inspection (`move`) |
| UNDER_INSPECTION | INSPECT_DAMAGED | DAMAGED | IT inspection (`move`) |
| AVAILABLE | RESERVE | RESERVED | IT (`move`) |
| RESERVED | UNRESERVE | AVAILABLE | IT (`move`) |
| AVAILABLE / RESERVED | ALLOCATE | ALLOCATED | IT allocation (`move`); an approved transfer from stock; an import row with a verified employee and location (`import`) |
| ALLOCATED | RETURN | UNDER_INSPECTION (never straight to AVAILABLE) | IT receives it back (`move`), also Receive all in exit clearance |
| UNDER_REPAIR | RETURN | UNDER_INSPECTION | IT receives it back while away for repair (`move`) |
| ALLOCATED / AVAILABLE | SEND_FOR_INSPECTION | UNDER_INSPECTION | IT (`move`) |
| AVAILABLE / ALLOCATED / DAMAGED | REPAIR_START | UNDER_REPAIR (an allocated asset keeps its holder) | IT maintenance (`maintenance`) |
| UNDER_REPAIR | REPAIR_CLOSE | UNDER_INSPECTION (unless another repair on it is still in progress) | IT closes the maintenance record (`maintenance`) |
| UNDER_REPAIR / AVAILABLE / ALLOCATED | MARK_DAMAGED | DAMAGED | IT (`move`) |
| AVAILABLE / ALLOCATED / RESERVED | MARK_MISSING | MISSING | IT (`move`); audit reconciliation MARK_MISSING (`audit_reconcile`) |
| MISSING | FOUND | UNDER_INSPECTION | IT (`move`) |
| AVAILABLE / DAMAGED | RETIRE_APPROVED | RETIRED | The approval engine when an `ASSET_RETIRE` request is approved (asked by `retire`); refused while allocated |
| MISSING | WRITE_OFF_APPROVED | RETIRED (open allocation closed WRITTEN_OFF) | The approval engine when an `ASSET_WRITE_OFF` request is approved (asked by `retire`) |
| RETIRED | DISPOSE_COMPLETED | DISPOSED (final) | `dispose`: Complete disposal with the final value, after an `ASSET_DISPOSE` request is approved |

Notes: a **transfer** of an allocated asset keeps it ALLOCATED (old allocation closed TRANSFERRED, new one opened with a new handover); a department / location move keeps the status. DISPOSED is the only final status. Allocatable statuses: AVAILABLE, RESERVED.

---

## 5. Depreciation rules (book only)

Source: `server/assets/depreciation.ts` (pure), `money.ts`, `finance.ts`; hand-worked examples in `tests/assets/depreciation.test.ts`. **Tax depreciation is a different book and is not built** (Q-059): `asset_dep_periods.book` is always `BOOK`. No statutory rate is coded: every rate, life, residual and pro-rata rule comes from the asset (copied from its category at registration; the seeded categories carry **sample** values for Finance to confirm, Q-060).

1. **Money.** `DECIMAL(15,2)` in the database, **integer paise** (`bigint`) in code; rates are percent × 10,000 (40% = 400000). No floating point anywhere.
2. **Rounding.** Half away from zero, to the paisa, at the end of each calculation (`divRound`), never in between.
3. **Financial year.** Starts in `fy_start_month` (setting, default 4 = April: India FY April–March, label `FY2026-27`); configurable 1–12 (`FY2026` when it starts in January).
4. **SLM (straight line).** Depreciable amount D = starting book value − residual, spread over the remaining life N with **cumulative rounding**: charge for step i = round(D × (i+1) / N) − round(D × i / N). The total is exactly D (cost − residual) and no separate true-up is needed. Example: cost ₹1,00,000, residual ₹5,000, 36 months from 15 Apr 2026: D = ₹95,000; month 1 = round(9,500,000 × 1/36) = 263,889 paise = ₹2,638.89; FY2026-27 = ₹31,666.67; after 36 months (Mar 2029) the book value is exactly ₹5,000.00.
5. **MONTH pro-rata.** The **start month counts in full**; the **disposal month not at all**. Example: disposed 20 Jun 2026 → April and May only (₹5,277.78); book value on disposal ₹94,722.22.
6. **DAY pro-rata.** SLM: N = remaining days of life; a month's charge covers its days in use (disposal day excluded). Example: cost ₹36,500, residual 0, 12 months from 1 Apr 2026 = ₹100 a day; April = ₹3,000.00. From 16 Apr 2026: April 2026 = 15 days = ₹1,500.00 and April 2027 = 15 days. WDV: charge = FY opening × rate × days in use / days in the FY (Oct 2026 on ₹1,00,000 at 40% = 3,397.26).
7. **WDV (written down value).** Charge = book value at the start of the financial year (or the starting value if the asset started within that year) × annual rate × 1/12 a month (MONTH) or × days / days in FY (DAY). Example: ₹1,00,000 at 40%: FY2026-27 ₹3,333.33 a month, closing ₹60,000.04; FY2027-28 ₹2,000.00 a month. A mid-year start (1 Oct 2026) uses the cost as that year's opening. The useful life does not stop WDV; the residual floor does.
8. **Residual floor.** No charge ever takes the book value below the residual value (cost ₹10,000, residual ₹5,000, 50%: the 12th month is capped at ₹416.63, then nothing).
9. **Carried-in assets.** `opening_accumulated_dep` as of `opening_as_of`: the schedule starts the day after (MONTH: the month after) and spreads what is left over the remaining life (cost ₹1,20,000, 60 months from 1 Apr 2024, ₹48,000 as of 31 Mar 2026 → ₹2,000.00 a month for 36 months).
10. **Monthly periods.** Finance (`depreciation`) **computes** a month (DRAFT: one REGULAR entry per depreciating asset from the same schedule used for forecasts), **sends it for approval** (`ASSET_DEPRECIATION`), and on approval it is **LOCKED** for ever. Months are computed **in order**: every earlier computed month must be locked first; a future month can't be computed; a stale page (row_version) can't be sent.
11. **Adjustments.** Approved periods are never recalculated. If what is posted differs from the schedule (cost or settings changed after an approved period, or the first computed month is after the asset started), the difference posts as a separate **ADJUSTMENT** entry with a note in the **next open month**. Book value is always cost − accumulated.
12. **Disposal.** Book value on the disposal date (`bookValueOn`) and gain / loss = final value − NBV are worked out in DECIMAL when the disposal is completed.
13. **Exports.** Period entries, one asset's schedule and the register-wide FY schedule as Excel / CSV / PDF (`/api/it-assets/finance/export`).

---

## 6. Roles and permissions

`server/assets/permissions.ts CAPABILITY_MATRIX` (unit-tested). The server checks it on every page (`assetPage`, 404 when missing), action and route (`assetActionActor`, "Not found."), and the service checks it again. Hiding a link is never the protection.

| Capability | Super Admin | IT Admin | IT Executive | IT Auditor | Finance | Management | HR | Read-only Auditor | HOD (data) | Employee (data) |
|---|---|---|---|---|---|---|---|---|---|---|
| view_all (whole register, history) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | team only | own only |
| view_financial | ✓ | ✓ | | | ✓ | ✓ | | | | |
| view_infra (hostname, MAC, IP) | ✓ | ✓ | ✓ | ✓ | | | | | | |
| manage_masters | ✓ | ✓ | | | | | | | | |
| manage_settings (settings, approval types) | ✓ | ✓ | | | | | | | | |
| register (assets, documents, QR labels) | ✓ | ✓ | ✓ | | | | | | | |
| move (allocate, transfer, return, inspect, status steps) | ✓ | ✓ | ✓ | | | | | | | |
| maintenance (records, warranty, AMC) | ✓ | ✓ | ✓ | | | | | | report a problem | report a problem |
| licences | ✓ | ✓ | ✓ | | | | | | | |
| audit_manage (create, run audits) | ✓ | ✓ | | ✓ | | | | | | |
| audit_reconcile | ✓ | ✓ | | | | | | | | |
| depreciation (compute, send periods) | ✓ | | | | ✓ | | | | | |
| retire (ask to retire / write off) | ✓ | ✓ | | | | | | | | |
| dispose (ask, complete) | ✓ | ✓ | | | ✓ | | | | | |
| import | ✓ | ✓ | | | | | | | | |
| reports | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | | |
| exit_clearance | ✓ | ✓ | | | | | ✓ | | | |
| Acknowledge own handover, scan, My assets | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

- **Employee** (everyone with the switch on): My assets (their open allocations), acknowledge their handovers, open their handover PDF, report a problem, scan.
- **HOD** = anyone with reportees: also **My team's assets**, the whole reporting tree at every level (D-579); no reportees = own data only. Managers above a person may open that person's handover PDF.
- **Scope:** staff (any asset role or Super Admin) see every asset; everyone else sees only assets held by them or their reporting tree (`scopeFor`, `inScope`) in SQL, not after the fact.
- **Field redaction on the server** (`redact`): without `view_financial` the costs, residual, life, rate, method, pro-rata, dates, opening depreciation, disposal value, book value, accumulated depreciation and maintenance cost are nulled before anything leaves the server (pages, exports, API, scans); without `view_infra` hostname, MAC and IP. Invoices (documents of purpose INVOICE) also need `view_financial`. Contract and licence costs are financial.
- **Roles** are assigned in Admin → Users by the **Super Admin only** (D-774); IT Admins can't grant them.
- **Approval invariants hold**: nobody approves their own asset request (engine rule); every approval is transactional and applied once.

---

## 7. QR and scanning

- **Stable URL.** Every asset gets a random 22-character `qr_token` at creation (unique, never changed). The QR encodes `<APP_BASE_URL>/users/it-assets/q/<token>`: no Asset ID, person or money in it. QR codes use the configured base URL (`APP_BASE_URL`, `https://approval.arssteels.net`), so labels keep pointing at the main host even if `assets.arssteels.net` is added as an alias.
- **Opening a QR** needs sign-in and the switch; someone who may see the asset (staff, or the holder / their managers) goes straight to its profile; anyone else sees only that it is an ARS asset and its Asset ID. Every QR open is logged like a scan; a scan never returns financial, infrastructure or another person's data.
- **Decoding.** The browser's `BarcodeDetector` where available; otherwise `@zxing/library` **0.23.0** (Apache-2.0, pure JavaScript, loaded on demand, no CSP change). Frames are decoded **in the browser**: no image is uploaded or stored; only the decoded text goes to the server.
- **Camera permission.** `Permissions-Policy: camera=(self)` (next.config.ts, D-790): only ARS pages may ask for the camera. The scanner explains before asking, handles refused / blocked / busy / missing cameras with Try again, switches cameras (back camera first), and always offers manual Asset ID entry.
- **Duplicate scans.** The same code read again within **3 seconds** is ignored on the device (`DUPLICATE_WINDOW_MS`); each read is confirmed (vibration, flash, announcement).
- **Logging and idempotency.** Every scan is logged in `asset_scan_log` with the device's `scan_key` (UUID); unique (user, scan_key), so a retry stores nothing new and gets the first answer.
- **Offline audit queue** (setting `offline_scanning`, ON by default): an audit scan that can't be sent is kept on the phone (localStorage, per audit and person) with its scan key and device time, shown as "not yet sent", and sent when back online (online event, retry every 30 s). A later scan of the same asset wins by device time.
- **Labels.** `/users/it-assets/labels`: up to 240 labels (10 A4 sheets of 24); "Mark as printed" writes LABEL_PRINTED to each asset's history.

---

## 8. Approvals

| Type code | Name | Prefix | Default route (ROLE approvers, any one) | Raised by | Applied on approval |
|---|---|---|---|---|---|
| `ASSET_TRANSFER` | IT asset transfer | AST | IT Assets admin (`ASSET_IT_ADMIN`) | `move` | Old allocation closed TRANSFERRED, new one opened with a handover; or the department / location moves. FAILED (nothing changes) if the asset is no longer where the request said. |
| `ASSET_RETIRE` | IT asset retirement | ASR | Management | `retire` | RETIRE_APPROVED → RETIRED (refused while allocated) |
| `ASSET_WRITE_OFF` | IT asset write-off | ASW | Finance → Management | `retire` | WRITE_OFF_APPROVED → RETIRED; open allocation closed WRITTEN_OFF |
| `ASSET_DISPOSE` | IT asset disposal | ASD | Finance → Management | `dispose` | Disposal APPROVED; then Complete disposal (final value, date, data wiped) → DISPOSED |
| `ASSET_DEPRECIATION` | IT asset depreciation period | ASP | Management | `depreciation` | Period LOCKED, DEPRECIATION_POSTED on each asset |

- Created once from **IT Assets → Settings → Set up approval types** (`manage_settings`); routes are then changed freely in **Admin → Workflows** like any type (any number of levels, any approvers).
- A pending asset row is saved first (one open request per asset and kind, by unique key), then the request is raised with `submissionKey = asset-<kind>-<id>`. If the type isn't set up or the request can't be raised, the pending row is cancelled (never left blocking the asset).
- **Sync hook:** `server/approvals/service.ts mutate()` calls `syncAssetApproval` in the engine's own transaction when a request finishes; the asset side runs in a savepoint and is applied once (`applied_at`). A business failure marks the asset row FAILED and tells the requester; an unexpected error is left for the backstop. The decision itself is never undone.
- **Backstop:** automation `assetApprovals` (every job run) applies any finished request not yet applied (a Super Admin change, a retry). Rejected / cancelled requests close the asset row; a request reopened before anything was applied simply waits again.

---

## 9. Notifications and automations

- Messages go through `notification_outbox` (category `ASSET`): in the app (Inbox) and by email; no WhatsApp (Q-062). Written inside the business transaction, delivered after commit; outbox retries and logs apply.
- **`assetReminders`** (once per India day; the first job run of the day): warranty ending, AMC / extended warranty ending, licence / subscription renewal (each within its alert days), scheduled maintenance due, overdue repairs (escalated to the IT Assets admins when overdue by the period again), stock below the category's level (weekly key), handovers not acknowledged after 3 days (the holder is reminded too). One digest per kind and person. Idempotent through `asset_alert_sends` (key claimed with INSERT IGNORE in the same transaction as its messages). Switch OFF: nothing runs; IT_ONLY: only IT staff are told.
- **`assetApprovals`**: §8 backstop. Skipped while the switch is OFF.
- Event messages: allocation (handover to acknowledge), acknowledgement, transfer / retirement / disposal / depreciation outcomes, repair reported, exit clearance started and cleared.

---

## 10. Import rules (`/users/it-assets/import`, `import` capability)

1. Upload `.xlsx` or `.csv` (at most 2 MB and 2,000 rows) → choose the worksheet → map columns (auto-matched by header; aliases) → preview every row with its problems → import → summary. The browser keeps the file and sends it with each step; nothing half-done is stored.
2. **Never silently dropped:** invalid rows are listed in the preview and in a downloadable **error report** (also kept with the batch). Checked: category (exists, active), Asset ID (format, not repeated in the file, existing asset not disposed and same category), name, brand / model, **serial number duplicates** (in the file and in the register, per category), condition, starting status (Available or Received), specifications (category's fields, required, number / choice), MAC / IP format, vendor, dates, amounts, depreciation inputs.
3. **Existing Asset IDs are preserved:** a row with an existing Asset ID updates that asset; the Asset ID never changes; the employee column never moves an existing asset (use Allocate / Transfer).
4. **Employee / location not verified → flagged, not assigned:** an unknown or inactive employee or location is imported without it and flagged for verification (`location_verified = FALSE`); an allocation is made only when both are verified.
5. **One transaction** for the whole batch (all or nothing). The same file (SHA-256) can't be imported twice while a live batch of it exists.
6. **Controlled reversal:** "Reverse batch" soft-deletes the assets the batch created if nothing has happened to them since; touched assets stay and are listed (PARTLY_REVERSED). Updates to existing assets are not undone (their history shows them).

---

## 11. Security notes

- Every page, action and route checks the session, the switch and the capability on the server; refusals are a plain 404 / "Not found." (never confirms what exists). Authorisation is tested by calling the services and routes directly (`tests/assets`, integration and e2e suites).
- Financial and infrastructure fields are removed on the server (§6) for screens, exports, scans and the API.
- Documents: record-file checks (size, type, signature), served only through `/api/files/[id]` after the asset scope check; invoices need `view_financial`.
- Rate limits: every download (handover PDF, reports, finance exports, import reports) 20 a minute per person; quick search 90 a minute.
- Concurrency: row locks in id order (`lockAssets`), unique generated keys for "one open X", `row_version` for stale edits, idempotency keys for scans, approvals, reminders and import files.
- History is immutable (`asset_events`), allocations / handovers / scans are never deleted, registered assets are never deleted (drafts are soft-deleted), masters in use are deactivated not deleted.
- No licence keys stored; no secrets added; **no new environment variable**. The camera is allowed for ARS's own pages only.
- The Super Admin's override (Control → IT Assets) needs a reason of at least 10 characters, is written to the asset's history and the audit log, and never changes the Asset ID; there is no Deleted-items bin for assets (it would need to delete immutable history).

## 12. Not built / open

- Tax depreciation book (Q-059). Sample depreciation values in the seeded categories await Finance (Q-060). Licence keys are never stored (Q-061). WhatsApp messages for assets need owner templates (Q-062).
- Audit **photos**: the column `asset_audit_items.photo_file_id` is reserved; capturing a photo during an audit scan is not built in v1.128.0 (asset photos can be added as documents on the profile).
- `assets.arssteels.net`: an owner DNS / cPanel step (DEPLOYMENT Part AX); the app itself needs no change for it.
