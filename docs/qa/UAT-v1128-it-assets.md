# UAT checklist: IT Assets (v1.128.0)

| | |
|---|---|
| Release | v1.128.0 (27 Dec 2026), D-772..D-790 |
| Spec | `docs/specs/it-assets-v1128.md` (§4 modules, §23 acceptance scenario) |
| Design | `docs/specs/it-assets-v1128-design.md` |
| Where | Staging / GoDaddy **Preview** first; Live only after sign-off |
| Data | Test data only: people like "Asha Example" / "Ravi Sample", serials `SN-TEST-0001`…, vendor "Test Vendor Pvt Ltd", location code `TEST-HO`. **Never** real employees' assets on Preview. |

**Before you start (Super Admin):**
- [ ] Super Admin → Features → **IT Assets** = **IT_ONLY** (trial) or **ON**. Expected: an "IT Assets" group appears in the sidebar for the people the switch covers.
- [ ] Admin → Users: give one test person each role: IT Admin, IT Executive, IT Auditor, Finance, Management, HR, Read-only Auditor. Expected: only the Super Admin can tick IT Assets roles; an IT Admin who tries gets "Only the Super Admin can grant or remove IT Assets roles."
- [ ] Two more test people: an **employee** (no asset role) and their **HOD** (the employee reports to them, directly or further down).
- [ ] At least **two** people hold each approver role used by the routes (IT Admin, Finance, Management), so nobody is asked to approve their own request.

Tick each box when the expected result is seen. Note the browser and device for the phone steps.

---

## 1. IT Admin (`ASSET_IT_ADMIN`)

### Settings and approval types (module 30, 27)
- [ ] IT Assets → **Asset settings**: the Asset ID format shows `ARS-{PREFIX}-{SEQ5}`, financial year starts in **4**, alert days 30/30/30, overdue repair 7 days, offline scanning ON, handover terms. Expected: saving a bad value (e.g. month 13) shows the field's message; a good value saves and the audit log records before / after.
- [ ] **Set up approval types**. Expected: "Set up: IT asset transfer, IT asset retirement, IT asset write-off, IT asset disposal, IT asset depreciation period." Pressing again: "All five approval types are already set up." Admin → Workflows lists the five (codes `ASSET_*`).
- [ ] Pick the **ticket form for repairs** (a live Ticketing form). Expected: saved; an inactive form can't be chosen.

### Masters (modules 3, 4, 23)
- [ ] Masters → **Locations**: add `TEST-HO` "Test Head Office" (Office) and `TEST-HO-F1` (Floor, parent TEST-HO). Expected: a second `TEST-HO` is refused.
- [ ] Masters → **Categories**: the nine sample categories show (Laptop LAP … Accessory ACC) with **sample** depreciation values. Edit Laptop's residual %: saved and audited.
- [ ] Masters → **Brands / Models**: add brand "TestBrand", model "TB-14" for Laptop with spec defaults `ram_gb=16`. Expected: a spec key not in the category is refused.
- [ ] **Vendors**: add "Test Vendor Pvt Ltd" (Supply, Repair, AMC). Expected: duplicate code refused; a vendor in use can be deactivated but not deleted.
- [ ] Deactivate an unused master and delete another unused one. Expected: a master in use can't be deleted ("deactivate it instead").

### Import (module 25)
- [ ] Import centre → **Download template**. Expected: workbook with Assets, How to fill, Categories sheets.
- [ ] Upload a file with 5 rows: 2 valid, 1 duplicate serial (`SN-TEST-0001` twice), 1 unknown category, 1 unknown employee "nobody@example.com". Expected: preview lists every row; the 2 errors are "Not imported" with reasons; the unknown employee row is **imported, flagged** for verification (no allocation); nothing is dropped silently.
- [ ] **Download error report**. Expected: an .xlsx with the error and flagged rows.
- [ ] **Import**. Expected: one batch number, summary counts; Asset IDs given to new rows; the flagged asset shows "location / employee to verify".
- [ ] Import the **same file again**. Expected: refused ("already imported as IMP-…").
- [ ] **Reverse batch** after allocating one of its assets. Expected: untouched assets reversed; the touched one stays and is listed (Partly reversed).

### Retire, write-off, settings check
- [ ] Ask to **retire** an Available asset. Expected: request ASR-… raised; asset unchanged until approved.
- [ ] Ask to **retire** an **allocated** asset and approve it. Expected: the approval is recorded but the asset side fails: "…is allocated to someone: take it back first."; the requester is told; nothing changes on the asset.
- [ ] Ask to **write off** a Missing asset (ASW-…). Expected: after Finance then Management approve, status Retired; the open allocation closed "written off".
- [ ] Audit → **Approve the reconciliation** (see §4 below).

## 2. IT Executive (`ASSET_IT_EXEC`)

### Register (modules 2, 5, 6, 24)
- [ ] **Register an asset** → **Save draft** with only category Laptop and name. Expected: draft listed apart, no Asset ID yet.
- [ ] Complete and **submit**: serial `SN-TEST-0101`, brand/model, specs (Processor, RAM, Storage required), vendor, invoice no / date, purchase date, warranty dates, location TEST-HO. Expected: Asset ID `ARS-LAP-000NN` given; QR shown on the profile; History shows Registered.
- [ ] Register another Laptop with serial `sn test 0101` (spaces/case differ). Expected: refused as a duplicate serial in the category.
- [ ] Upload an **invoice** (PDF) and a **photo** on the profile. Expected: Documents card lists both; History shows Document added.
- [ ] As IT Executive, the cost fields are **not shown** and not editable (no financial right). Hostname / MAC / IP are shown.
- [ ] **Discard draft** on a draft. Expected: gone from the register; a registered asset has no Discard.

### QR labels (module 11)
- [ ] QR labels → pick 3 assets → print preview. Expected: one unique QR per asset with its Asset ID; **Mark as printed** writes "Label printed" to each asset's history.

### Allocation, transfer, return, inspection, stock (modules 7–10)
- [ ] Allocate **two assets + an accessory** to the employee "Asha Example" in one go. Expected: one handover HND-…; status Allocated; the employee gets an in-app and email message.
- [ ] Try to allocate the same asset again (second tab, at the same time). Expected: exactly one succeeds; the other gets a clear message.
- [ ] **Transfer** an allocated asset to "Ravi Sample". Expected: transfer TRF-… and request AST-…; previous vs new assignment shown; asset unchanged until approved; a second transfer of the same asset is refused while one is open.
- [ ] **Return** an asset (condition Good). Expected: allocation closed (history kept); status **Under inspection** (never straight to Available); appears in the inspection queue.
- [ ] **Inspect** it: Pass. Expected: Available. Inspect another: Needs repair. Expected: a maintenance record opens and status Under repair.
- [ ] Manual steps: Reserve → Unreserve; Mark damaged; Mark missing → Found (→ Under inspection). Expected: only allowed steps are offered; each is in History.
- [ ] **Stock** tab: counts by category; a category below its low-stock level is highlighted.

### Maintenance, warranty, AMC (modules 13–15)
- [ ] New maintenance (Repair) on an allocated laptop, **Send for repair now**. Expected: MNT-…; status Under repair; the holder keeps the allocation; with a ticket form set, a CMS ticket is raised and linked (if raising fails, the record stays and History says why; **Raise the CMS ticket** on the record tries again).
- [ ] Update: technician, vendor, parts, cost, downtime. **Close** with resolution. Expected: status Under inspection; after Inspection pass it goes back to **Allocated** (the allocation was still open).
- [ ] Warranty & AMC → Warranty tab: expiring / expired / active lists. Add an **AMC** contract with Test Vendor and add 2 assets by Asset ID. Expected: each asset's History shows it.

### Licences and subscriptions (modules 21, 22)
- [ ] Add a licence "Test Office Suite" (Per user, 2 seats) and a subscription. Expected: LIC-… numbers; **no licence key field**; a note that looks like a key is refused.
- [ ] Assign 2 seats, then a third. Expected: the third is refused (no seats free); the same person twice is refused. Release one.

## 3. Employee (no asset role)

- [ ] Sidebar → IT Assets → **My assets**: only their own assets; no costs, hostname or IP; no other person's asset.
- [ ] **Acknowledge receipt** on the handover waiting for acknowledgement (optional note). Expected: "Acknowledged"; the handover shows the time; the handover **PDF** shows "Acknowledged … from <IP>".
- [ ] Open the handover PDF of someone else's handover by changing the number in the address. Expected: Not found.
- [ ] **Report a problem** on an asset they hold. Expected: an Open repair record; IT is told; the asset status does not change.
- [ ] Open `/users/it-assets/register` or another person's asset by address. Expected: Not found.
- [ ] **Scan a QR code** (see §8 phones).

## 4. IT Auditor (`ASSET_IT_AUDITOR`)

- [ ] Physical audits → **New audit**: location TEST-HO, department, auditors (two), dates. Expected: AUD-…; expected list = registered in-service assets there.
- [ ] **Start** the audit; open **Scan** on a phone. Scan an expected asset at the right place with the right person → Verified. Scan one with a different person → Mismatch. Scan an asset not on the list → Not expected here.
- [ ] Scan the same asset twice quickly. Expected: the second read within 3 s is ignored; a later deliberate re-scan updates the line.
- [ ] **Offline:** turn on airplane mode, scan two assets. Expected: "not yet sent" list shows 2. Back online: they send within 30 s; refresh: each recorded **once**.
- [ ] **Submit**. Expected: expected assets never scanned become Missing.
- [ ] As **IT Admin**: resolve each discrepancy (Accept found / Keep record / Mark missing / No action), then **Approve the reconciliation**. Expected: refused until all are resolved; Accept found moves location / department only (never the holder); Mark missing sets the asset Missing via the lifecycle.
- [ ] Audit report (Reports → Audit) shows the results.

## 5. Finance (`ASSET_FINANCE`)

- [ ] Profile of the test laptop: cost, capitalised cost, residual, life, method, **book value** and the forecast schedule show. Edit its depreciation settings (before any period is locked).
- [ ] Hand-check one asset: cost ₹1,00,000, residual ₹5,000, SLM 36 months from 15 Apr 2026 (MONTH). Expected: April 2026 charge **₹2,638.89**; FY2026-27 **₹31,666.67**; book value after 36 months exactly **₹5,000.00**.
- [ ] Depreciation → **Compute** the earliest month. Expected: DRAFT with asset count and total; computing a later month first is refused ("…isn't approved yet: months are computed and approved in order"); a future month is refused.
- [ ] **Send for approval**. Expected: request ASP-…; Management approves → the month is **Locked**; computing it again is refused.
- [ ] Change the test asset's cost after a locked month, compute the next month. Expected: an **Adjustment** entry with a note, plus the regular entry.
- [ ] **Export** the period, the asset's schedule and the FY schedule (Excel). Expected: files download; without "Can export" they are refused.
- [ ] Ask to **dispose** a Retired asset (Sale, proposed ₹5,000). After Finance → Management approve, **Complete** it with the final value and date, data wiped ticked. Expected: status **Disposed**; NBV at disposal and gain / loss shown; nothing more can change it.

## 6. HR (`ASSET_HR`)

- [ ] Exit clearance → **Start** for "Asha Example" with a last working day. Expected: the employee and their manager are told; a second open clearance for her is refused; allocating anything new to her is refused.
- [ ] As IT (`move`): **Receive all** (condition Good). Expected: every receivable asset returns (Under inspection), seats released, each asset's History mentions the clearance.
- [ ] **Clear**. Expected: refused while she still holds something; once nothing is held: Cleared, both told.
- [ ] Reports → **Employee Asset Register** works for HR; other reports and costs are not available to HR.

## 7. Management, Read-only Auditor, HOD

- [ ] **Management**: dashboard KPIs (Total, Allocated, Available, Under maintenance, Damaged, Missing, Retired, Purchase value, Accumulated depreciation, NBV, warranty / AMC expiring) and charts show real numbers; approves the Management steps.
- [ ] **Read-only Auditor**: sees register, history, audits and reports; **no** costs and no hostname / IP; no buttons that change anything; posting an action directly (e.g. replaying an allocate form) answers "Not found."
- [ ] **HOD**: **My team's assets** lists assets of everyone below them (all levels), no costs; opens a team member's handover PDF; a person outside their tree: Not found.

## 8. Phones (spec §9, §12)

- [ ] **iPhone (Safari)**: Scan a QR code → allow the camera → scan a printed label. Expected: the asset opens (or "ARS asset ARS-…" for someone who may not see it). Camera switch button works; refusing the camera shows the instructions and manual Asset ID entry.
- [ ] **Android (Chrome)**: same. Also scan with the phone's own camera app: the link opens the app (sign-in first if needed).
- [ ] Type an Asset ID instead of scanning. Expected: same result; logged in "Your recent scans".
- [ ] Pages are usable at phone width: register cards, compact profile, audit scan screen.

## 9. Reports, notifications, search, control

- [ ] Reports: run each of the 15 (Asset register, Employee, Department, Location, Transfer, Return, Maintenance, Warranty, Audit, Missing, Idle, Depreciation schedule, Disposal, Software licences, Subscription renewals) with a filter; download CSV, Excel and PDF. Expected: filtered rows; financial columns only for financial viewers; infra columns only for IT.
- [ ] Notifications: set a test asset's warranty end within 30 days; after the next morning's job run the IT team gets **one** "Warranties ending soon" digest (in-app + email); a second run that day sends nothing.
- [ ] A handover not acknowledged for 3 days: the holder and IT are reminded once.
- [ ] **Ctrl K**, type an Asset ID or serial: the asset appears (only for people who may see it).
- [ ] **Super Admin → Control → IT Assets**: find the test asset, **Force status** with a reason under 10 characters (refused) then a proper reason. Expected: status changed, History shows "Super Admin override" with the reason; the Asset ID can't be changed. **Archive / Un-archive** works.
- [ ] Switch IT Assets **OFF**: the sidebar group disappears, IT Assets pages and `/api/it-assets/*` answer Not found, reminders stop; data is kept. Switch back ON: everything is back.

---

## 10. Final acceptance scenario (spec §23)

Use one laptop, serial `SN-TEST-0230`, employees "Asha Example" (Dept A) and "Ravi Sample" (Dept B). After each step check the asset's **History** shows the step with who and when.

| # | Step (who) | Expected | ✓ |
|---|---|---|---|
| 1 | IT Executive registers the laptop (purchase: Test Vendor, invoice, cost ₹85,000; warranty 3 years) | Asset ID `ARS-LAP-…` and a QR are generated; purchase and warranty recorded (cost visible to Finance only) | [ ] |
| 2 | IT Executive allocates it to Asha Example | Status Allocated; handover HND-…; Asha is told | [ ] |
| 3 | Asha acknowledges | Handover acknowledged with time and IP; PDF shows it | [ ] |
| 4 | Admin moves Asha to Dept B (Admin → Users) | Asha's department changes; asset record unchanged until transferred | [ ] |
| 5 | IT Executive asks to transfer the laptop to Dept B (same holder) or to Ravi; IT Admin approves | Request AST-… approved; department / holder updated; new handover if the holder changed; comparison kept in History | [ ] |
| 6 | Holder reports a fault | Open repair record; IT told | [ ] |
| 7 | IT Executive starts the repair (ticket raised if set) | Under repair; holder keeps the allocation | [ ] |
| 8 | IT Executive closes the repair (cost ₹2,500) | Under inspection → inspection pass → Allocated again | [ ] |
| 9 | IT Executive receives the laptop back | Allocation closed; Under inspection | [ ] |
| 10 | IT verifies condition (inspection Pass) | Available | [ ] |
| 11 | IT allocates it to Ravi Sample; Ravi acknowledges | Allocated to Ravi; earlier allocations still listed | [ ] |
| 12 | IT Auditor audits the location and scans it | Verified (location and holder match) | [ ] |
| 13 | Finance computes and sends the month; Management approves | Month locked; laptop's depreciation and **book value** shown to Finance | [ ] |
| 14 | IT receives it back from Ravi, inspection Pass; IT Admin asks to retire; Management approves | Retired | [ ] |
| 15 | IT Admin / Finance asks to dispose (E-waste); Finance → Management approve; Finance completes (final value ₹0, data wiped) | Disposed; NBV at disposal and loss recorded; no further change possible | [ ] |
| 16 | Open the asset's History and the Transfer, Return, Maintenance, Depreciation and Disposal reports | Every step above is there, in order, with who and when; nothing missing | [ ] |

**Sign-off:** IT Admin ______ · Finance ______ · HR ______ · Owner ______ · Date ______
