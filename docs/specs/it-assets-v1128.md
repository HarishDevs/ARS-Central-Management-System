# MASTER DEVELOPMENT PROMPT — ARS IT ASSET MANAGEMENT (owner's spec, 27 Dec 2026)

Owner instruction alongside it: "Use Existing Application Modules wherever Necessary and Possible".
Owner decisions (27 Dec 2026): build as a MODULE INSIDE ARS-CMS (not a separate app); no BRD exists — this spec is the source; ONE big release; existing CMS Super Admins get full control and assign asset roles.

## 1. Identity
Name: ARS IT Asset Management. URL wish: assets.arssteels.net (can point to the module). Next.js / Node / MySQL; responsive enterprise UI; GoDaddy; ARS auth. Scope: IT assets only. Tracking dimensions: Employee, Department, Location. Financial scope: purchase cost, capitalized cost, depreciation, accumulated depreciation, net book value, maintenance expenditure, disposal value. Mobile: responsive, QR camera scanning, physical verification.

## 2. First task
Inspect codebase (architecture, auth, DB patterns, API conventions, UI components/design system, env vars, deployment, existing employee/department/location data, integration mechanisms). Don't rewrite working architecture or overwrite production functionality. Write an implementation plan (existing architecture, changes, new modules, new tables, endpoints, dependencies, risks, migrations), then implement.

## 3. Architecture (as adapted by owner decision)
Own routing, schema (own tables), API layer, dashboard, config and permissions; shared ARS auth and employee/department master. Core asset functions must keep working if other integrations are down. Integrations: retry, sync logs, idempotency.

## 4. Modules (all required, with CRUD where appropriate, validations, permissions, audit history)
1 Dashboard · 2 Asset Register · 3 Asset Categories · 4 Brand & Model Master · 5 Asset Registration · 6 Asset Specifications · 7 Allocation · 8 Transfer · 9 Return · 10 Inventory & Stock · 11 QR Code Management · 12 Mobile QR Scanner · 13 Maintenance · 14 Warranty · 15 AMC · 16 Asset Audit · 17 Audit Reconciliation · 18 Financial Management · 19 Depreciation · 20 Disposal · 21 Software Licenses · 22 Subscriptions · 23 Vendors · 24 Asset Documents · 25 Excel Import Centre · 26 Reports & Analytics · 27 Approval Management · 28 Notification Centre · 29 User & Role Management · 30 Settings · 31 Activity Logs.

## 5. Database
Normalized MySQL; PKs, FKs, unique constraints, indexes, transactions, migrations, soft delete where appropriate, immutable transaction history, created/updated by/at. Seed only configurable masters + dev test data; never fictitious production asset records. Proper DECIMAL precision. UTC stored, local display. Allocation, transfer, return, depreciation, disposal are transactional.

## 6. Asset registration
Sections: Basic Information; Asset Identification; Hardware Configuration; Purchase Information; Warranty & AMC; Location Information; Financial Information; Documents. Features: auto-generated unique Asset ID (never changes); unique QR; serial-number duplicate validation; category-dependent specifications; vendor selection; invoice upload; image upload; drafts; submission validation; registration history.

## 7. Lifecycle state machine
Statuses: REQUESTED, APPROVED, ORDERED, RECEIVED, AVAILABLE, RESERVED, ALLOCATED, UNDER_REPAIR, DAMAGED, UNDER_INSPECTION, MISSING, RETIRED, DISPOSED. Explicit transition rules, e.g. AVAILABLE→ALLOCATED; ALLOCATED→UNDER_REPAIR; ALLOCATED→UNDER_INSPECTION; ALLOCATED→AVAILABLE only after return + inspection; UNDER_REPAIR→AVAILABLE after repair closure + inspection; AVAILABLE→RETIRED after approval; RETIRED→DISPOSED after disposal completion. No direct status edits bypassing workflows. Every transition recorded in history.

## 8. Allocation & transfer
Employee search (employee master), department & location selection, multi-asset allocation, accessory allocation, digital acknowledgement, handover document generation, transfer requests, previous vs new assignment comparison, transfer approvals, return workflows, employee exit clearance. Prevent overlapping active allocations; start date and closure date; preserve all historical assignments.

## 9. QR & mobile
Unique QR per physical asset; generation, printing, bulk labels, camera scanning, manual Asset ID lookup, secure asset profile, audit verification, scan history. Stable identifiers + secure authorization; a scan must not expose financial, employee or sensitive infrastructure data to unauthorized users. Camera permission handling, camera switching, manual fallback, duplicate scan prevention, network error handling, scan confirmation, audit session tracking. Test Android/iOS browsers where available.

## 10. Financial & depreciation
Methods: Straight Line, Written Down Value. Fields: capitalized cost, residual value, useful life, depreciation start date, financial year, frequency, rate, opening book value, current depreciation, accumulated depreciation, closing book value. Monthly and annual schedules; pro-rata rules; FY configuration; rounding rules; residual value protection; disposal adjustment; approved period locking; adjustment history; Excel export. Independent calculation tests against manually verified examples. No hardcoded statutory rates. Don't confuse accounting vs tax depreciation. Never silently recalculate approved periods.

## 11. Maintenance & warranty
Every event linked to Asset ID: complaint, technician, vendor, repair details, parts, expenses, downtime, resolution, documents. Configurable alerts: warranty expiry, AMC expiry, scheduled maintenance, pending repairs, overdue repairs. Integrate with CMS Ticketing.

## 12. Asset audit
Create audit; select plant/location; department; assign auditors; expected asset list; scan QR; verify location, employee, condition; capture photo; submit findings; review discrepancies; approve reconciliation; audit reports. Offline capture only if it can safely queue and reconcile without duplicates/conflicts; show unsynchronized records clearly.

## 13. Excel import centre
Upload, worksheet selection, column mapping, preview, validation, duplicate detection, error reporting, batch import, summary, rollback/controlled reversal for incomplete batches. Preserve existing valid Asset IDs. Never silently discard invalid rows; downloadable error report. Rows without verified employee/location are flagged for verification, not auto-assigned.

## 14. UI
Premium ARS-branded (navy, steel grey, white workspace), professional typography, clear tables, responsive cards, smooth transitions, accessible controls, professional charts. Desktop: collapsible sidebar, header nav, breadcrumbs, global search, notification centre, user menu. Mobile: responsive nav, touch-friendly, camera scanner, simplified audit screens, compact asset profile. Every page: loading, empty, error, success feedback, permission-denied states. (Follow the existing ARS-CMS design system.)

## 15. Dashboard & reports
Real DB-driven KPIs: Total, Allocated, Available, Under Maintenance, Damaged, Missing, Retired, Purchase Value, Accumulated Depreciation, Net Book Value, Warranty Expiry, AMC Expiry. Charts: department-wise, location-wise, category-wise, purchase trends, ageing, maintenance cost, depreciation trends, condition. Reports (working filters + exports): Asset Register, Employee Asset Register, Department, Location, Transfer, Return, Maintenance, Warranty, Audit, Missing Assets, Idle Assets, Depreciation Schedule, Disposal, Software Licenses, Subscription Renewals.

## 16. Security & roles
Roles: Super Admin, IT Admin, IT Executive, IT Auditor, HOD, Employee, Finance, Management, HR, Read-only Auditor. Server-side permission checks; department- and location-level restrictions; financial field restrictions; secure document access; audit logs; session security; input sanitization; rate limiting; secure env vars. Never rely only on hiding in the UI.

## 17. Notifications
In-app + email, configurable templates, scheduled jobs, retry, logs, escalation rules, read/unread. Warranty, AMC, license, maintenance, stock and approval reminders. No duplicates.

## 18. Testing
Playwright journeys: login/logout; role permissions; create asset; duplicate validation; invoice upload; QR generation; allocate; employee acknowledgement; transfer; return; maintenance create; maintenance close; warranty notification; Excel import; import error handling; QR scanning; asset audit; audit discrepancy; depreciation calc; depreciation approval; disposal; report filtering; Excel export; PDF generation; employee exit clearance; API integration failure; DB rollback; unauthorized API access; mobile responsive; concurrent allocation attempts. Also unit, integration, API, migration, security, performance tests. Fix failures, rerun.

## 19. Bug hunting
Duplicates, wrong statuses, missing history, invalid transfers, duplicate allocations, wrong depreciation/book values, missing audit logs, permission leaks, race conditions, QR access vulnerabilities, file upload vulnerabilities, broken filters, wrong exports, notification duplication, sync failures, mobile scanning failures. Edge cases, concurrency, interrupted workflows. Never suppress errors or return false success.

## 20. Deployment
Env config, migrations, backups, env var docs, Plesk/Node runtime, reverse proxy, SSL, background jobs, logging, health checks, rollback instructions. No exposed credentials; never overwrite production DBs; staging verification.

## 21. Execution rules
Implement real functionality (not just a plan); no mock data in production screens; no static KPIs; no dead buttons; no placeholder integrations marked complete; no hardcoded employees/departments or depreciation rates; no permission bypass; never delete historical transactions; don't change existing production functionality unnecessarily; never claim a test passed unless run; no critical TODOs; document all APIs; reusable maintainable code.

## 22. Deliverables
Working module, schema, migrations, master seeds, APIs, screens, auth integration, permissions, QR scanning, import engine, depreciation engine, notification engine, reporting, Playwright suite, unit + integration tests, API docs, deployment docs, backup/recovery docs, UAT checklist, production release checklist.

## 23. Final acceptance scenario
IT Executive registers a laptop → Asset ID + QR generated → purchase and warranty recorded → allocated to an employee → employee acknowledges → employee changes department → laptop transferred → fault → maintenance record → repair completed → laptop returned → IT verifies condition → allocated to another employee → physical audit verifies location → Finance views depreciation and book value → retired and disposed with approvals. Complete history preserved at every step.
