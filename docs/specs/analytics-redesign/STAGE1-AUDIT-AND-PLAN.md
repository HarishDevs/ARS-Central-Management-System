# ARS CMS Analytics Redesign: Stage 1 audit and implementation plan

Prepared 1 Dec 2026 against `main` at `c704b960` (v1.99.0 released). Read-only audit: nothing in the repo was edited, built or run. v1.100.0 (daily overdue escalation report, D-519..D-530) is in progress in `.claude/worktrees/v1100`; it was read but not touched. Everything below assumes **v1.100.0 is merged first**, because it adds `server/reports/overdue/*`, migration `202612011000_overdue_report.sql`, and entries in `lib/routing/users-routes.ts` and `server/authorization/pages.ts`.

How to read the evidence: `path:line` points at `main`. Status words in §3: **EXISTS** means it is calculated today (the cite shows where). **DERIVABLE** means the stored data supports it but no code calculates it yet. **NOT SUPPORTED** means the data isn't stored, so the page must say "Not enough historical data available" (or "Not available") unless a migration is approved.

---

## 0. Summary of findings

1. **There are four analytics stacks, not one.**
   - Approvals: `features/analytics/AnalyticsScreen.tsx` with `lib/db/repositories/analytics.repository.ts` and `analytics-more.repository.ts`.
   - "Center" boards: `features/analytics/CenterScreen.tsx` with `analytics-center.repository.ts`.
   - Meetings: `features/analytics/MeetingBoard.tsx` with `meeting-analytics.repository.ts`. Its figures are calculated inside the UI file.
   - Tickets (v1.99.0): `TicketBoard.tsx` with `server/tickets/analytics-*.ts`.

   Admin Insights adds three more: `insights.repository.ts`, the dashboards with `server/dashboards/filters.ts`, and `ai-analytics.repository.ts`. Between them there are three table components, two chart sets and three KPI cards.
2. **Ticket Analytics v1.99.0 is the right base.** It has a parsed URL query, a context object, a filter bar with Apply/Reset, server-paged registers, CSV/XLSX export through the same loader, and pure paging maths. It still works out its aggregates in JavaScript over every row in scope (`server/tickets/analytics-data.ts:77-104`), which is a scale risk to fix while generalising it.
3. **"My team" means different things in different places.**
   - Approvals, tasks, information and people use **direct reports only**: `server/analytics/scope.ts:51-52` and `analytics-center.repository.ts:40-41`.
   - Tickets and meetings use **all levels** through `teamOf`: `server/tickets/analytics-scope.ts:22` and `features/analytics/MeetingBoard.tsx:30`.
4. **Most of what the brief asks for is EXISTS or DERIVABLE.** The genuinely unsupported items are:
   - acknowledgement deadlines;
   - email delivery confirmation;
   - historical department attribution for approvals and tasks;
   - data-quality issue lifecycle (detected date, assignment, status, history);
   - 12/24/36-month history. Data only starts on 29 Sep 2026 for approvals, 16 Oct for tasks, 11 Nov for meetings and 18 Nov for tickets, so forecasts and same-period-last-year stay "not enough history" until late 2027.
5. **Migrations genuinely required: one.** Data-quality issue tracking (2 tables).

   One more is optional: Quarterly/Financial-year schedule frequencies (an ENUM extension). A third is optional and evidence-gated: analytics indexes.

   Saved widget layouts reuse `home_layouts` with `scope='executive'`. Saved views and saved reports reuse `analytics_views`. Report history reuses `export_jobs` and `report_runs`.
6. **Bugs found:** 11 (see §11). The most important: Task analytics counts tasks that are in the Super Admin bin (`tasks.deleted_at` is never filtered in `analytics-center.repository.ts`).

---

## 1. Existing architecture audit

### 1.1 Routes and pages

| URL | File | Renders | Guard |
|---|---|---|---|
| `/users/analytics` | `app/users/analytics/page.tsx:10-12` | `AnalyticsScreen base="/users/analytics"` | `requireArea("users")` + `requireFeature("analytics")` (`AnalyticsScreen.tsx:46-48`); page key `users.analytics` (`server/authorization/pages.ts:49`) |
| `/users/analytics?board=<key>` | same | boards from `BOARDS` (`server/analytics/center.ts:5-19`): approvals goes to `AnalyticsScreen`; tickets goes to `TicketBoard` (`CenterScreen.tsx:139`); the rest go to `CenterScreen` (`CenterScreen.tsx:227-244`) | `boardsFor()` (`center.ts:29-46`) by module and scope; an unknown or forbidden board falls back to overview (`AnalyticsScreen.tsx:63-73`) |
| `/users/analytics/list` | `app/users/analytics/list/page.tsx` → `AnalyticsListScreen.tsx` | approval drill-down list, **at most 500 rows** (`analytics-more.repository.ts:209-214`, `AnalyticsListScreen.tsx:97`) | rate guard (`AnalyticsListScreen.tsx:43`) |
| `/users/analytics/metrics` | `MetricsScreen.tsx` | metric dictionary glossary | |
| `/admin/insights/analytics[/list,/metrics]` | same screens, `base="/admin/insights/analytics"` | scope defaults to ORGANISATION (`AnalyticsScreen.tsx:59`) | page key `admin.analytics` (`pages.ts:84`) |
| `/admin/insights` (Summary) | `app/admin/insights/(summary)/page.tsx` | `loadInsights()` (insights.repository); **fixed windows**: approved last 30 days, average 90 days (`:79-80`, `:107`, `:135`) | `admin.insights` (`pages.ts:86`) |
| `/admin/insights/dashboards` → `/utilisation` | `dashboards/page.tsx` (redirect); `dashboards/{utilisation,departments,approvers,raisers}/page.tsx`; frame `features/admin/dashboards/DashboardFrame.tsx:21-26` | own filter parser, **default financial year to date** (`server/dashboards/filters.ts:14-17,25`) | `admin.dashboards` (`pages.ts:87`) |
| `/admin/insights/reports[/key]` | `reports/page.tsx`, `reports/[key]/page.tsx` | report catalogue, schedules, alerts, background exports | `admin.reports` (`pages.ts:85`) |
| `/admin/insights/workload[/reassign]` | `workload/page.tsx`, `workload/reassign/page.tsx`, `features/admin/BulkReassign.tsx` | waiting now, overdue, age bands (`server/workload/summary.ts:12`), median, oldest, bulk reassign | `admin.workload` (`pages.ts:88`) |
| `/admin/insights/ai` | `app/admin/insights/ai/page.tsx` | AI analytics (`ai-analytics.repository.ts`) | `admin.ai_analytics` (`pages.ts:99`) |
| `/users/reports[/key]` | `app/users/reports/*`, `app/users/report-actions.ts` | the same report catalogue in the users space | `canUseReports` |

Navigation and URL compatibility:
- **Users nav:** one item, "Analytics" (`features/shell/users-nav.ts:81`). There is no Analytics group yet.
- **Admin hub tabs:** `insightsTabs()` (`server/panels/admin-hubs.ts:11-23`) lists Summary, Dashboards, Analytics, Reports, Workload, AI analytics.
- **Old admin URLs** already 308-redirect (`lib/routing/panel-redirects.ts:42-46`).
- **Route allow-list:** `lib/routing/users-routes.ts:1-3` is generated by `scripts/dev/write-users-routes.mjs`. Every new `/users/...` or `/admin/...` page must exist so the generator picks it up; otherwise the middleware returns 404.

### 1.2 API endpoints

| Endpoint | File | Checks |
|---|---|---|
| `GET /api/analytics/export?kind=employees\|departments\|monthly` | `app/api/analytics/export/route.ts:18-79` | `requireApiArea` (`:25`), `featureOn("analytics")` (`:30`), `canExport` (`:31`), `overLimit("report-export:<id>", 20)` (`:32`), scope re-resolved (`:35`), employees capped at 5,000 (`:43`), audit `ANALYTICS_EXPORTED` (`:65`) |
| `GET /api/analytics/tickets/export?kind=register\|overdue\|performance\|status\|assignees&format=csv\|xlsx` | `app/api/analytics/tickets/export/route.ts:23-124` | the same checks (`:37-39`) plus `hasModule("TICKET")`; **hard cap 5,000 rows, synchronous** (`:24`) |
| Report downloads and background export | `server/reports/background.ts`, `server/reports/export.ts` (`ExportFormat = csv\|xlsx\|pdf`, `:10`) | queue at most 3 per person (`background.ts:24,58-59`); 50,000 rows for CSV/XLSX, 5,000 for PDF (`background.ts:129`, `catalogue.ts:15,62-63`); 3 attempts, recovery of stuck jobs, 7-day expiry |

There is no JSON API for dashboards. Every board is a server component that loads its data in the page request. Tabs are GET navigations, so only the active tab's loaders run.

### 1.3 Server services and repositories

| Area | Loaders |
|---|---|
| Approvals | `analytics.repository.ts`: `where()` (`:39`, always `r.deleted_at IS NULL` `:41`), `loadKpis` `:108`, `loadNow` `:170`, `loadTrend` `:206`, `loadAging` `:238`, `loadSla` `:257`, `loadBreakdown` `:291`, `loadSteps` `:316`, `loadApproverLoad` `:352`. `analytics-more.repository.ts`: `loadDueSoon` `:22`, `loadQuality` `:35`, `loadStatusMix` `:47`, `loadHistory` `:59`, `loadHeatmap` `:95`, `loadFilterChoices` `:121`, `loadDrill` `:162` |
| Overview / tasks / information / people / SLA / trends / quality | `analytics-center.repository.ts`: `peopleScopeSql` `:34`, `taskScope` `:50`, `infoScope` `:59`, `approvalSummary` `:93`, `taskSummary` `:125`, `infoSummary` `:152`, `activeContributors` `:189`, `monthlyActivity` `:219`, `taskBoard` `:274`, `taskTrend` `:381`, `infoBoard` `:426`, `employeeRows` `:554` (server-paged), `departmentRows` `:630`, `slaBoard` `:682`, `qualityChecks` `:730` |
| Meetings | `meeting-analytics.repository.ts`: `meetingScopeSql` `:24`, `analyticsMeetings` `:78`, `openActionsInScope` `:139`, `meetingMonths` `:169`. The figures themselves are calculated in **`features/analytics/MeetingBoard.tsx:64-100`** (`figuresOf`, the ageing buckets at `:175-181`) |
| Tickets | `server/tickets/analytics-board.ts` (pure: tabs, query parser `:79`, figures `:167`, group-by `:192-276`, paging re-export `:121`), `analytics-data.ts` (context `:49`, loaders `:77-152`), `analytics-scope.ts:17`, `paging.ts` (`PAGE_SIZES` `:3`, `pageInfo` `:14`, `pageNumbers` `:22`), `ticket-analytics.repository.ts` (`FROM` excludes deleted tickets `:142`) |
| Admin | `insights.repository.ts`, `dashboards.repository.ts`, `server/dashboards/filters.ts`, `server/workload/summary.ts`, `ai-analytics.repository.ts` (`aiTotals` `:27`, `aiDaily` `:77`, `aiFailureReasons` `:177`) |
| Rules and dictionary | `server/analytics/center.ts` (age buckets `:68-89`, `rate` `:92`, `medianOf`/`p90Of` `:96-108`, alert rules `:116-173`, `forecastNext` `:193-207`), `semantics.ts` (`AGING_BUCKETS` `:21`), `derived.ts` (`qualityFrom`), `metrics.ts` (36) + `center-metrics.ts` (55) = **91 metrics** |

### 1.4 Permission checks

- **Area and feature:** `requireArea("users")` + `requireFeature("analytics")` (`AnalyticsScreen.tsx:46-48`). The APIs use `requireApiArea` with a page key.
- **Scope:** `availableScopes()` (`scope.ts:29-42`) offers each kind only when the person qualifies:
  - MINE: always.
  - APPROVALS: the person has approval tasks.
  - TASKS: the person has tasks.
  - TEAM: the person has direct reports.
  - DEPARTMENT: the person is HOD of an active department.
  - ORGANISATION: `IT_ADMIN` or `SUPER_ADMIN`.

  `resolveScope()` (`:70-74`) never trusts the URL; it picks from the list.
- **Boards:** `boardsFor()` (`center.ts:29-46`):
  - module boards need the module (`hasModule`);
  - Employees needs TEAM, DEPARTMENT or ORGANISATION;
  - Departments needs DEPARTMENT or ORGANISATION;
  - Data quality needs ORGANISATION.

  Boards for modules the person doesn't have are shown locked (`soonBoards` `:50-52`).
- **Filters:** `readFilter` (`server/analytics/query.ts:35-61`) only narrows the scope. The department filter only applies in ORGANISATION (`:40`).
- **Meetings:** `scopeFor` (`MeetingBoard.tsx:27-35`). Management group members can switch to all meetings (`mscope=all`); confidential MANAGEMENT meetings are filtered in `meetingScopeSql` (`meeting-analytics.repository.ts:24-42`).
- **Tickets:** `ticketScopeFor` (`analytics-scope.ts:17-25`) adds the categories the person is named for and the forms they coordinate. If they are named for all categories, they see every ticket.
- **Export:** `canExport` permission, plus the rate limit, plus audit.

### 1.5 Scope and period logic

- **Periods:** `server/analytics/periods.ts`. Keys: today, yesterday, 7d, 30d, 90d, this/last month, this/last quarter, this year, this/last FY, custom (`:14-29`). Custom is capped at two years (`:88`). Dates are in IST (`indiaToday` `:38-40`). Comparison is PREVIOUS (same-days previous month for month keys) or LAST_YEAR (`comparisonPeriod` `:150-162`). Chart grain is day up to 45 days, week up to 182, month beyond (`:107-110`). **The default is 30d everywhere except Tickets (this_month).**
- **Separate period definitions (gap §16-5):**
  - Admin dashboards: FY-to-date with plain from/to (`server/dashboards/filters.ts:25-30`).
  - Admin Summary: fixed 30 and 90 days.
  - AI analytics: its own `Range`.
- **Age buckets: four definitions.**
  - `AGING_BUCKETS`, approvals: `<24h`, `1–2d`, `3–7d`, `8–14d`, `15–30d`, `>30d` (`semantics.ts:21-28`).
  - `agingBuckets(setting analytics.aging_days)`, tasks and information (`center.ts:68-79`).
  - `AGE_BANDS`, workload: `<1d`, `1–3d`, `3–7d`, `>7d` (`server/workload/summary.ts:12-16`).
  - Meeting action ageing (`MeetingBoard.tsx:175-181`).

### 1.6 Export, saved views, caching, rate limits

- **Saved views:** `analytics_views` (user_id, target, name, query_json, shared, is_default), with up to 100 per person and listing capped at 100 (`analytics-views.repository.ts:34-54`).
  - Targets in use: `DASHBOARD` (Analytics, `AnalyticsScreen.tsx:52`), report keys (`admin/insights/reports/[key]/page.tsx:54`), and `list_admin_dash_<slug>` (`features/admin/dashboards/page-data.ts:18`).
  - A default view auto-opens when the URL has no filters (`AnalyticsScreen.tsx:55-56`).
  - Saved views are only offered on the Approvals board (`SavedViews`, `ReportForms.tsx:78`). Center boards and Tickets have none.
  - A separate `saved_views` table (v1.5, `202610100900_v150_user_comfort.sql:23`) serves request lists, not analytics.
- **Background export:** `export_jobs` (`202610140900_v170.sql:36`), 50,000 rows (`catalogue.ts:62`), one 50,000-row file per job, 7-day expiry, per-user download (`background.ts:229-231`).
- **Scheduled reports:** `report_schedules` with `frequency ENUM('DAILY','WEEKLY','MONTHLY')` (`202610121300_v160_reports.sql:18-35`, `schedule-time.ts:3`), plus recipients (v1.7). Runs are logged in `report_runs` (`:38-50`). Alerts live in `alert_rules`/`alert_events` (`schedules.ts:364-430`).
- **Caching:** none. There is no `unstable_cache`, `cache()` or memo in analytics. Each page load runs every loader (the approvals board runs 20 queries in parallel, `AnalyticsScreen.tsx:97-119`). `resolveScope` runs 4–5 existence queries per call.
- **Rate limits:**
  - Analytics pages: 40 loads per minute per person (`server/analytics/rate.ts:8-17`); a limited request shows a notice (`AnalyticsScreen.tsx:84-93`).
  - Exports: 20 per minute per person (`overLimit("report-export:…", 20)`).
  - Background exports: 3 queued per person.

### 1.7 Known tech debt relevant here

| ID | Summary |
|---|---|
| TD-012 | `INDIA_DATE()` wrapping defeats date indexes |
| TD-017 | Meeting end past midnight (`server/meetings/rules.ts`) |
| TD-056 | Super Admin close leaves an old `resolved_at` |
| TD-057 | Analytics uses IT completion, the Ticket pages use the closing date |
| TD-058 | Overdue uses the Target date only, while Status-by-department uses Target else Required date |
| TD-059 | Only the latest `resolved_at` is kept |
| TD-060 | The completion month shifts after a reopen |
| TD-061 | Ticket speeds are measured in calendar hours |
| TD-062 | Sticky headers only work inside each table box |
| TD-063 | No request cancellation |
| TD-064 | Two filter levels, not three |

All are in `docs/TECH-DEBT.md:20,25,48-56`.

---

## 2. Current-to-new page mapping

**Proposed URL scheme.** Each module gets its own route segment, so tabs lazy-load and code-split, and each tab is a `?tab=` value:
- users space: `/users/analytics/<module>?tab=<tab>`;
- admin space: the mirror `/admin/insights/analytics/<module>`.

Implementation is one dynamic segment, `app/users/analytics/[module]/page.tsx` (and the admin mirror), validated against a module registry. Anything not in the registry returns `notFound()`.

| Today | New module / tab | Redirect needed |
|---|---|---|
| `/users/analytics` (no board) | **01 Executive Intelligence**, `/users/analytics/executive` | `/users/analytics` → `/users/analytics/executive` (server `redirect` in the page, query kept; the default saved view still applies) |
| `?board=overview` | 01 Executive, tab overview | → `/executive` |
| `?board=approvals` + approval filters (`type, department, status, approver, step, sla, aging`) | **02 Approval Analytics**, overview | → `/approvals?…` (filters kept; the legacy rule at `AnalyticsScreen.tsx:62-63` moves into the redirect map) |
| `/users/analytics/list?kind=…` | 02 Approvals, Request Register tab (server-paged) | → `/approvals?tab=register&view=<kind>&…` |
| `?board=tasks` | **03 Task Analytics** | → `/tasks` |
| `?board=information` | **04 Information Analytics** | → `/information` |
| `?board=meetings` (+`mscope=all`) | **05 Meeting Analytics** (`mscope` kept) | → `/meetings` |
| `?board=tickets&tab=…&view=…` | **06 Ticket Analytics** (same tabs) | → `/tickets?tab=…` |
| `?board=employees` and `?board=departments` | **07 People & Departments**: employees go to the Employee Performance tab, departments to the Department Performance tab | → `/people?tab=employees` and `/people?tab=departments` |
| `?board=sla` | **08 SLA & Compliance** | → `/sla` |
| `?board=trends` | **09 Trends & Forecasts** | → `/trends` |
| `?board=quality` | **10 Data Quality** | → `/quality` |
| `/users/analytics/metrics` | metric dictionary page (kept), linked from every KPI info tip | none |
| `/admin/insights/analytics[...]` | same modules, `/admin/insights/analytics/<module>`, ORGANISATION default | the same board-to-module map |
| `/admin/insights` (Summary) | **11 Admin Intelligence**, Summary tab | keep URL (hub tab) |
| `/admin/insights/dashboards/utilisation` | 11, Utilisation | keep URL |
| `/admin/insights/dashboards/departments` | 11, Department-wise raised | keep URL |
| `/admin/insights/dashboards/approvers` | 11, Approver-wise | keep URL |
| `/admin/insights/dashboards/raisers` | 11, Raiser-wise | keep URL |
| `/admin/insights/workload[/reassign]` | 11, Workload (bulk reassign kept) | keep URL |
| `/admin/insights/ai` | 11, AI Analytics | keep URL |
| `/admin/insights/reports[/key]` and `/users/reports[/key]` | **12 Report Centre**: Generate, Saved, Scheduled, History | `/users/reports` → `/users/analytics/reports` (308); `/users/reports/<key>` → `/users/analytics/reports?report=<key>`; admin keeps `/admin/insights/reports` as the hub tab |
| `/admin/analytics`, `/admin/dashboards`, … (pre-v1.85) | already redirected (`panel-redirects.ts:42-46`) | chain stays valid |

**Redirect mechanism.**
- **Old board links use a query string (`?board=`).** Path rules in `PANEL_REDIRECTS` can't match query strings, so `app/users/analytics/page.tsx` does it: a pure `legacyAnalyticsRedirect(query)` in `server/analytics/core/legacy.ts`, unit-tested over every old board and filter combination.
- **Saved views stored with target `DASHBOARD`** keep working. On open, the stored `board` maps to the module. A one-off migration of `target` is not needed.

**Sidebar.** The Analytics group in `users-nav.ts:81` changes to a collapsible group with 10 items plus Report Centre, filtered by the same `boardsFor` rules. Admin Intelligence stays in the Admin space (the Insights hub), as the brief's sidebar mockup shows it as an item linking out.

---

## 3. Module-wise feature mapping

Abbreviations:
- `ACR` = `lib/db/repositories/analytics-center.repository.ts`
- `AR` = `analytics.repository.ts`
- `AMR` = `analytics-more.repository.ts`
- `CS` = `features/analytics/CenterScreen.tsx`
- `AS` = `AnalyticsScreen.tsx`
- `MB` = `MeetingBoard.tsx`
- `MAR` = `meeting-analytics.repository.ts`

### 01 Executive Intelligence

| Item | Status | Evidence / data |
|---|---|---|
| Requests raised / completed / open / overdue | EXISTS | `approvalSummary` `ACR:93`; `CS:282-287` |
| Tasks created / completed / open / overdue | EXISTS | `taskSummary` `ACR:125`; `CS:294-298` |
| Information published, acknowledgements pending | EXISTS | `infoSummary` `ACR:152`; `CS:305-306` |
| Completion rate | EXISTS per module (`x_approval_completion`, `x_task_completion`) | One blended rate across modules is **not recommended**: the existing rule keeps modules apart (`CS:351`, export header `route.ts:62`). Show per-module rates; see open question Q4 |
| Module-wise performance chart | DERIVABLE | the three summaries above, plus `MAR.analyticsMeetings`, plus ticket `figuresOf` |
| Monthly activity, created vs completed | EXISTS | `monthlyActivity` `ACR:219` (12 or 24 months) |
| Department completion comparison, overdue ranking | DERIVABLE | `departmentRows` `ACR:630` (raised/open/overdue requests; tasks created/completed/open/overdue) |
| Critical attention: overdue approvals, overdue tasks, pending acks | EXISTS | `loadNow` `AR:170`; `taskBoard`; `infoBoard` |
| Critical attention: SLA breaches | DERIVABLE | approvals `slaBoard` `ACR:682`; tickets `k_overdue_now`, kept per module |
| Critical attention: pending MOM actions | EXISTS | `openActionsInScope` `MAR:139` |
| Critical attention: departments requiring attention | EXISTS | `departmentAlerts` `center.ts:162-173` |
| Department performance table, "requests completed" column | DERIVABLE | `approval_requests.closed_at` by `rq.department_id`; the rest of the table exists in `departmentRows` |
| P2 Department comparison (+ previous period, expandable employees) | DERIVABLE | `departmentRows` run for both periods; `employeeRows` (`ACR:554`) filtered by department |
| P3 Management Attention register | DERIVABLE | v1.100.0 `collectOverdue()` (worktree `server/reports/overdue/collect.ts:54`) already reads every overdue approval, task, project task, ticket and meeting item from real fields with owner IDs. It is person-based, so it needs a scope wrapper (TEAM/DEPARTMENT/ORG people lists) and server paging |
| P4 Executive trends: monthly, module growth, completion | EXISTS / DERIVABLE | `monthlyActivity` |
| P4 Backlog trend | approvals EXISTS (`loadHistory` `AMR:59`, metric `backlog`); tasks DERIVABLE (approximation) | Tasks: open at month-end = created ≤ T and (completed_at > T or NULL) and not cancelled ≤ T. Reopens (`task_events REOPEN`) make it approximate, so label it "Partial" |
| Configurable widgets, saved layout | DERIVABLE, **no migration** | `home_layouts(user_id, scope VARCHAR(16), widgets_json, version)`; the PK became `(user_id, scope)` in `202611241000_home_overview_scope.sql`. Use `scope='executive'` |

### 02 Approval Analytics

| Item | Status | Evidence / data |
|---|---|---|
| Raised, approved, rejected, withdrawn | EXISTS | `loadKpis` `AR:108`; `AS:122-123` (withdrawn = `CANCELLED`) |
| Open; waiting for approvers | EXISTS | `loadNow`: `open_requests`, `pending_requests` (`AS:99-100`) |
| Completion rate, average turnaround | EXISTS | `x_approval_completion`; `avg_cycle_hours` (`AS:125`) |
| Median turnaround, rework rate | EXISTS | `loadQuality` → `qualityFrom` (`derived.ts`); `AS:132,134` |
| Funnel | DERIVABLE | raised → decided → approved from `loadKpis` + `loadStatusMix` (`AMR:47`) |
| Raised vs decided trend | EXISTS | `loadTrend` `AR:206`; `AS:179` |
| Status distribution | EXISTS | `AS:224-233` |
| Type breakdown | EXISTS | `loadBreakdown("type")` `AR:291` |
| Department performance | EXISTS (ORG only) | `loadBreakdown("department")` |
| P2: average decision time | EXISTS | `avg_decision_hours` |
| P2: median decision time | EXISTS per step | report `turnaround_by_step` (`catalogue.ts:157-189`) |
| P2: overall median decision time | DERIVABLE | `approval_tasks.decided_at − created_at` |
| P2: within / approaching / breached / paused | EXISTS | `loadSla` `AR:257`; `AS:236-243` |
| P2: paused response time (time spent on hold) | DERIVABLE | `approval_events` `ON_HOLD` / `RESUMED` pairs (`approval_events` `create_approvals.sql:122`) |
| P2: response-time distribution | DERIVABLE | histogram of the decision hours above |
| P2: approval ageing | EXISTS | `loadAging` `AR:238` |
| P2: department-wise | EXISTS | `slaBoard.approvalsByDepartment`; `CS:618` |
| P2: step-wise | EXISTS | `loadSteps` `AR:316` |
| SLA time basis | note | Approval due times are **working-hour** (`approval_tasks.due_at` `comments_delegation_sla.sql:56-57`; `escalate_at` "working hours" `working_calendar.sql:12-13`). Decision durations are **calendar** hours. Label both |
| P3: bottlenecks, outstanding by step, average time at step | EXISTS | `loadSteps`; `AS:257-258` |
| P3: waiting by department | DERIVABLE | rows of `loadHeatmap` |
| P3: Department × Step heatmap | EXISTS | `loadHeatmap` `AMR:95`; `AS:269-276` |
| P3: ageing distribution | EXISTS | `aging.atCurrentStep` (`AS:252`) |
| P3: longest waiting | DERIVABLE | `loadDrill("pending")` ordered by age; `findStuckRequests` |
| P4: approver, decisions, approved, rejected, sent back, average, SLA compliance | EXISTS | report `approver_performance` (`catalogue.ts:126-149`) |
| P4: pending, overdue | EXISTS | `loadApproverLoad` `AR:352` |
| P4: approver department, median decision time, decisions over time | DERIVABLE | `approval_tasks` + `users.department_id` |
| P5 Register: ID, title, type, raised by, department, raised, status, closed | EXISTS | `DrillRow` (`AMR:151`); report `request_register` (`catalogue.ts:76-102`) |
| P5 Register: current approver, current step | DERIVABLE | pending `approval_tasks.approver_id` / `node_label`. The "Waiting at" column already exists (`catalogue.ts:102`) |
| P5 Register: ageing | DERIVABLE | now − `submitted_at` |
| P5 Register: "due date" | DERIVABLE as **current step due**, the earliest pending `approval_tasks.due_at` | Requests have no request-level due date (`approval_requests` schema `create_approvals.sql:79-96`), so label it "Current step due" |
| P5: remove the 500-row limit | NEW | replace `loadDrill`'s `LIMIT 501` (`AMR:209`) with a server-paged register (count + `LIMIT/OFFSET`) |
| Preserve approval filters, saved views (`DASHBOARD` target), Admin Reports & Alerts | EXISTS | `readFilter` `query.ts:35`; `SavedViews`; `/admin/insights/reports` |

### 03 Task Analytics

| Item | Status | Evidence / data |
|---|---|---|
| Created, completed, open, overdue, due today, due in 7 days | EXISTS | `taskBoard` `ACR:274-292`; `CS:372-383` |
| Completion rate, cancellation rate, reopened, blocked | EXISTS | same |
| Status, created vs completed, department, priority, type charts | EXISTS | `CS:393-411`; `taskTrend` `ACR:381` |
| P2: completed by due date, completed late, average days late | EXISTS, **Partial** | `t_on_time`, `t_days_late` use the due date the task has *now* (`center-metrics.ts:40-41`). Original due date: DERIVABLE from the first `task_events` `EDIT` payload (`before.dueAt`) where `dueChanged`. Show "Partial" and the limit text, never "reliable" |
| P2: median and 90th-percentile completion time | EXISTS | `t_duration` (`CS:390`); p90 needs ≥ 10 tasks (`center.ts:104-108`) |
| P2: due-date changes | EXISTS (later only, `t_postponed`) / DERIVABLE (all changes) | `task_events.payload_json.dueChanged` (`ACR:301-304`) |
| P2: reassignments | EXISTS | `t_reassigned` (`task_events REASSIGN`) |
| P2: blocked duration | EXISTS for blocked *now* (`ACR:337`); history DERIVABLE | `task_events.from_status` / `to_status` (`v190.sql:91-101`). Sum the BLOCKED intervals |
| P2: on-time trend, late trend, department-wise delivery | DERIVABLE | `tasks.completed_at`, `due_at`, assignee's department |
| P2: priority-wise delivery | EXISTS | `s_task_priority` |
| P3: employee matrix (assigned, completed, open, overdue) | EXISTS | `employeeRows` `ACR:554` |
| P3: due today, blocked, completion rate per person | DERIVABLE | same table |
| P3: department workload, top overdue assignees, highest open workload, task ageing | EXISTS | `byDepartment`, `byAssignee` (`CS:411-414`), `aging` |
| P3: unassigned workload | NOT APPLICABLE | `tasks.assignee_id` is NOT NULL (`v190.sql:57`), so it is always 0 (`CS:370` says so). Show "Not applicable", not 0 |
| P3: "not productivity" | rule | keep the existing caption (`CS:413`) |
| P3: effort | Now DERIVABLE | `tasks.time_estimate_minutes` + `task_time_entries` (`pm_e_collab.sql:114-130`). The dictionary still says "Unavailable" (stale, bug 4). Out of the brief; leave hidden unless the owner asks |
| P4 Register: task no, title, assignee, department, priority, status, created, due, completed, ageing, overdue duration | DERIVABLE | `tasks`; report `task_register` (`module-reports.ts:27`, capped at 5,000) |
| P4 Register: project | DERIVABLE, many-valued | `task_projects(task_id, project_id)` (`work_management.sql:102`). Show the first project, with "+n" |
| Exclusions | **bug** | Tasks in the Super Admin bin (`tasks.deleted_at`, `work_management.sql:16`) are not excluded anywhere in `ACR` (`:138`, `:229-230`, `:277`, `:583`). v1.100.0's collector does exclude them. Fix in v1.101.0 |

### 04 Information Analytics

| Item | Status | Evidence / data |
|---|---|---|
| Published | EXISTS | `CS:447` |
| Acknowledgements required | DERIVABLE | `info_items.ack_required` (`v190.sql:141`) |
| Acknowledged, pending, ack rate | EXISTS | `infoBoard` `ACR:426`; `CS:448` |
| Opened in ARS | EXISTS | `i_read_rate` from `info_recipients.read_at` (`v190.sql:179`) |
| Active / expired | DERIVABLE | `status` + `expires_on` (`v190.sql:143`) |
| Publishing trend, acknowledgement trend | DERIVABLE | `published_at`, `acknowledged_at` |
| Lifecycle, by type, by sender | EXISTS | `CS:454-469` |
| P2: department ranking, lowest-ack records, time to acknowledge, pending ageing | EXISTS | `CS:466-487`; `i_ack_time` |
| P2: employee ranking | DERIVABLE | `info_recipients` by `user_id` |
| P2: pending-ack register | DERIVABLE | report `outstanding_acknowledgements` (`module-reports.ts:173`) |
| P3: channel, sent, delivered, failed | EXISTS, **Partial** | `i_delivery` (`center-metrics.ts:51`); `notification_deliveries.status ENUM('QUEUED','SENT','DELIVERED','READ','FAILED','SKIPPED')` (`create_notifications.sql:55-69`) |
| P3: delivery %, failure trend | DERIVABLE | |
| P3: email delivery confirmation | **NOT SUPPORTED** | Email is only "sent" (no receipt). Show "Delivery confirmation not available for email", never counted as failure |
| P4 Register: all columns, employee-wise ack drill | DERIVABLE | `info_items` + `info_recipients`; report `information_register` (`module-reports.ts:117`) |
| Acknowledgement deadline / overdue acknowledgements | **NOT SUPPORTED** | No deadline column (`info_items` `v190.sql:134-155`); `x_ack_overdue` is "Unavailable" (`center-metrics.ts:29`). Keep it unavailable; adding a deadline is a product change, not an analytics migration |

### 05 Meeting Analytics

| Item | Status | Evidence / data |
|---|---|---|
| Meetings, held, cancelled, waiting for MOM, MOM approved, average length | EXISTS | `figuresOf` `MB:64-100` (in the UI file, so it moves to the server) |
| Scheduled | DERIVABLE | count by `scheduled_start` |
| Action items created / completed / overdue | EXISTS | `actions`, `actionsDone`, `actionsOverdue` (`MB:93-94`) |
| Monthly trend, by department, by type | EXISTS | `meetingMonths` `MAR:169`; `MB:233-237` |
| Status chart, action completion chart | DERIVABLE | |
| P2: started on time, ended on time, extended, average extension | EXISTS (Coordinator ticks) | `meetings.started_on_time`, `ended_on_time` (`meeting_on_time_ticks.sql:8-11`); `MB:215-221`. Extension = `actual_end − scheduled_end`; affected by **TD-017** |
| P2: points shared in time | EXISTS (tick `points_on_time`) | Also DERIVABLE from `points_submitted_at ≤ agenda_due_at` |
| P2: MOM submitted in time | EXISTS (tick `mom_on_time`) | Also DERIVABLE from `mom_submitted_at ≤ mom_due_at` |
| P2: MOM approval time | EXISTS | `mom_decided_at − mom_submitted_at` (`MB:75`) |
| P2: Coordinator, type, department performance | EXISTS | `MB:233-241` |
| P3: attendance % | EXISTS | `MB:86` |
| P3: present vs absent | DERIVABLE | `meeting_participants.attendance ENUM('UNMARKED','PRESENT','LATE','ABSENT','EXCUSED')` (`meetings.sql:115-124`) |
| P3: actions created / completed / awaiting confirmation / open / overdue | EXISTS | `openActionsInScope`; `meeting_actions.confirmed_at` (`meetings.sql:154-172`) |
| P3: action ageing (5 buckets exactly as in the brief) | EXISTS | `MB:175-181` |
| P3: action-owner register | EXISTS, top 25 only (`MB:174`) | needs server paging |
| P4 Register: all columns | DERIVABLE | `AnalyticsMeeting` (`MAR:45-76`) |
| P4: needs attention, most extended | EXISTS | `MB:182-183`, `:261-285` |
| P4: without MOM, pending MOM actions | DERIVABLE | |
| Management group sees all; confidential filter | EXISTS | `MB:27-29`; `meetingScopeSql` `MAR:24-42`. Preserve |
| Metric dictionary entries | **missing (0)** | no `m_*` keys in `metrics.ts` / `center-metrics.ts`. Gap §16-4 |
| TD-017 fix | DERIVABLE, **no migration** | `actual_start` / `actual_end` are full DATETIMEs. The bug is only in the HH:MM form parsing (`server/meetings/rules.ts`). Rule: an end earlier than the start means the next India day (cap at +12 h). Stored history is already correct; no backfill |

### 06 Ticket Analytics

Every v1.99.0 item EXISTS (`TICKET-ANALYTICS-V199.md`; `TicketBoard.tsx`; 15 `k_*` metrics). Enhancements:
- Move onto the shared shell and components with no metric change.
- **TD-057:** label the basis on every finished-ticket figure, and add a "Closed (by closing date)" companion count so the figures reconcile with the Ticket dashboard (Q2).
- **TD-058:** one `ticketDue()` (Target date, else end of the Required date's India day), already used by v1.100.0's collector, for both Overdue now and Status by department.
- Exports over 5,000 rows go through the 50,000-row background job. That needs a `ticket_register` key in the report catalogue (none exists today).

### 07 People & Departments

| Item | Status | Evidence / data |
|---|---|---|
| Total employees, with assigned work, average open workload, total overdue work, average completion rate | DERIVABLE | `users.active`, `is_break_glass` (`create_users_and_roles.sql:4-31`), plus the module counts. Overdue work is **shown per module, not summed** |
| Active | EXISTS (`x_active_users`, active contributors `ACR:189`) / DERIVABLE (`users.active`) | Label which is which |
| Employee performance: raised, decisions, average decision, approvals waiting / overdue, tasks assigned / completed / open / overdue, acks pending | EXISTS | `employeeRows` `ACR:554-610`; export columns `route.ts:44` |
| Employee performance: information published, meeting actions, tickets assigned | DERIVABLE | `info_items.created_by`; `meeting_actions.owner_id`; `tickets.assignee_id` |
| Department performance: people, raised, open, overdue, average turnaround, tasks created / completed / open / overdue / on time %, information | EXISTS | `departmentRows` `ACR:630-672` |
| Department performance: pending actions, tickets open | DERIVABLE | |
| Workload matrices, concentration | DERIVABLE | |
| Employee register: designation, reporting manager | EXISTS (fields) | `users.designation_id`, `reporting_manager_id` |
| Group by HOD / reporting manager | DERIVABLE | `departments.hod_user_id` |
| Historical department attribution | **NOT SUPPORTED** for approvals, tasks, information and meetings | No user-department history table. Only tickets snapshot it (`tickets.requester_department_id` "snapshot when raised", `ticketing.sql:73`). Use the current department, documented (Q3) |
| Productivity ranking from raw counts | rule | Not shown. Rankings only on rates with minimum volumes |

### 08 SLA & Compliance

| Item | Status | Evidence / data |
|---|---|---|
| Within / approaching / breached | EXISTS for approvals (`loadSla`) and tickets (`TIMELINESS` `analytics-board.ts:36`); DERIVABLE for tasks (due date) | "Approaching" has a rule only for approvals (`semantics.ts`). Tasks and tickets need a defined threshold; default 24 h before due, documented |
| Overall compliance | DERIVABLE but definitional | Show per module. An overall figure only as a clearly labelled count-weighted rate (Q4) |
| Average breach duration | DERIVABLE | approvals `decided_at − due_at` / tasks `t_days_late` / tickets `resolved_at − due_at` |
| P2: approvals | EXISTS (working-time SLA) | |
| P2: tasks | EXISTS (calendar due date) | |
| P2: tickets | EXISTS (calendar, TD-061) | |
| P2: meetings | DERIVABLE (`agenda_due_at`, `mom_due_at`, ticks) | |
| P2: information | **NOT SUPPORTED** (no deadline) | shown as "Not available" |
| P3: trends and comparisons | DERIVABLE | |
| P4 Breach register | DERIVABLE | a UNION across `approval_tasks` (`due_at`, `decided_at`), `tasks`, `tickets`, `meetings`. **Severity is not stored**; derive it by rule (e.g. > 7 days late = high), defined in the dictionary |
| Working vs calendar time | label | approvals = working hours; everything else = calendar |

### 09 Trends & Forecasts

| Item | Status | Evidence / data |
|---|---|---|
| 12 / 24 / 36 months | DERIVABLE in code; **data NOT SUPPORTED** | Earliest data: approvals ≥ 29 Sep 2026 (`create_approvals.sql`), tasks ≥ 16 Oct (`v190.sql`), meetings ≥ 11 Nov (`meetings.sql`), tickets ≥ 18 Nov (`ticketing.sql`). Months before each module's first record show "Not enough historical data available" (not 0) |
| Monthly activity, created vs completed, module and department trends | EXISTS / DERIVABLE | `monthlyActivity` |
| Backlog trend | approvals EXISTS / tasks DERIVABLE (Partial) | see 01 |
| Comparative (month / quarter / FY / department / module) | DERIVABLE | `comparisonPeriod` (`periods.ts:150`) |
| Same period last year | NOT SUPPORTED until Oct 2027 | show the message |
| Forecast (12-month straight line, range, "estimate") | EXISTS | `forecastNext` `center.ts:193-207`; `FORECAST_MIN_MONTHS = 12` → today it returns `null` for every module. Show method, history used, assumptions, "Not enough historical data" |
| Actual vs forecast | DERIVABLE without storage | back-test: recompute the forecast as of each past month |

### 10 Data Quality Management

| Item | Status | Evidence / data |
|---|---|---|
| The 14 checks (counts, module, label, fix) | EXISTS | `qualityChecks` `ACR:730-754` (approvals 3, tasks 4, information 5, people 2). Definitions preserved verbatim |
| Severity (critical / high / medium / low) | NOT STORED; static mapping, no migration | a severity per check key in the dictionary (proposal in §5) |
| Issue register with record links | DERIVABLE | turn each `COUNT(*)` into a `SELECT id, no, department…` with the same WHERE (shared SQL fragments so count = register) |
| By module / department | DERIVABLE | |
| Detected date, assigned person, status, resolution date, comments, verify, reopen | **NOT SUPPORTED** | **Migration required** (§7) |
| Quality trend, history, recurring problems | **NOT SUPPORTED** historically | starts on the migration date, through a daily detection job (`jobs` runner) |

### 11 Admin Intelligence & AI Analytics

| Item | Status | Evidence / data |
|---|---|---|
| Summary: open requests, overdue approvals, approved 30 days, average to full approval | EXISTS | `(summary)/page.tsx:79-80`. Fixed windows; add the shared period filter, defaulting to the existing windows |
| Utilisation / Department-wise / Approver-wise / Raiser-wise | EXISTS, every column in the brief present | Approver: given, approved, rejected, changes asked, not needed, waiting now, overdue now, average to decide, on time (`dashboards/approvers/page.tsx`) |
| Workload: waiting now, overdue, people, median, age bands, oldest, bulk reassign | EXISTS | `workload/page.tsx:25-123`; `workload/reassign` |
| AI: questions, active users, answered %, average time, conversations, tokens, estimated cost, company-data usage, provider / model, top users, heatmap, failed, daily limits | EXISTS | `ai/page.tsx:11,163-289` |
| AI: department adoption % | DERIVABLE | `aiByDepartment` + `aiEnabledPeople` |
| AI: provider performance | EXISTS | failure rate, average time (`ai/page.tsx:196-203`) |
| AI: failure categorisation | EXISTS | `groupFailures` (`:287`) |
| AI: cost trend | DERIVABLE | `ai_messages.input_tokens` / `output_tokens` by day (`ai-analytics.repository.ts:34-35`). `aiDaily` has no cost yet |
| AI: usage thresholds | DERIVABLE | daily limits exist (`:289`); a threshold indicator is new UI only |
| Keep AI system metrics apart from business metrics | rule | separate tab, separate dictionary prefix `ai_` |

### 12 Report Centre

| Item | Status | Evidence / data |
|---|---|---|
| Generate (16 catalogue reports) | EXISTS | `catalogue.ts:76-398` (12 approval reports) + `module-reports.ts:27-173` (4 task/info reports). **No ticket, meeting or people reports**, so add them |
| Column selection, reorder, group by, sort, aggregation | DERIVABLE, no migration | columns are fixed today. Store the choice in `query_json` (`cols`, `group`, `agg`) |
| Preview | EXISTS | `reports/[key]` page, ≤ 5,000 rows |
| Saved reports | EXISTS (`analytics_views` target = report key) | edit / duplicate DERIVABLE |
| Scheduled reports: daily / weekly / monthly | EXISTS | `report_schedules` |
| Scheduled reports: quarterly, financial-year, "custom" | **NOT SUPPORTED** | `frequency` ENUM (`v160_reports.sql:24`). Optional migration (Q5) |
| Execution history | EXISTS | `export_jobs` (`listExports` `background.ts:48`) + `report_runs` (`listRuns` `schedules.ts:128`). A unified view is DERIVABLE |
| Formats CSV / XLSX / PDF; 50,000-row background export | EXISTS | `export.ts:10`; `background.ts` |

---

## 4. Reusable component architecture

### 4.1 What to lift from Ticket Analytics v1.99.0

| v1.99.0 piece | Becomes | Notes |
|---|---|---|
| `server/tickets/paging.ts` (pure) | `server/analytics/core/paging.ts` | re-export from the old path for compatibility |
| `parseTicketBoardQuery` / `ticketPeriodInput` / `boardHref` (`analytics-board.ts:79-120`) | `core/query.ts`: `parseAnalyticsQuery(raw, moduleSpec)` with a per-module whitelist of filters, sort keys and views | one parser, so URL, saved view and export read the same thing |
| `ticketBoardContext` (`analytics-data.ts:49-58`) | `core/context.ts`: `analyticsContext(viewer, raw, module)` → `{scope, scopes, moduleScope, period, previous, compare, query, filter, now}` | `moduleScope` comes from the module's scope adapter (ticket, meeting, people, request) |
| `loadRegister` pattern (`analytics-data.ts:128-138`, last-page clamp) | `core/register.ts`: `RegisterSpec<Row>` with `count()`, `page()`, `columns`, `sorts` and `views` | the same spec drives screen, export and Report Centre |
| `TicketFilterBar.tsx` | `features/analytics/shell/FilterToolbar.tsx` (generic fields from module spec; Apply, Reset, count, chips, mobile bottom sheet) | |
| `DataGrid.tsx` (client) + `TablePager.tsx` (`PagerBar`, `LinkPager`) + `ServerRegister` (`TicketBoard.tsx:670`) | `features/analytics/grid/{DataGrid, ServerRegister, Pager, ColumnPicker}` | replaces `ClientSortTable` in analytics (fixes bug 1) |
| `TicketCharts.tsx` (Donut, GroupedBars, StackedRows, ChartTable) + `Charts.tsx` (LineChart, BarList, StackedBar, Heatmap) | `features/analytics/charts/*` with one `ChartFrame` (title, info, loading, empty, error, legend, "Show as table") | one chart set; add Funnel and Area |
| `Kpi` (`TicketBoard.tsx:284`), `KpiCard` (`Charts.tsx:29`), `Kpi` / `Change` (`MB:108-130`) | `features/analytics/kpi/KpiTile.tsx`: reads direction, unit, definition and reliability from the dictionary; previous / % change / arrow; drill href; optional sparkline | `lowerIsBetter` moves from call sites into the dictionary |
| `ExportLinks` (`TicketBoard.tsx:249`) + `app/api/analytics/tickets/export/route.ts` | `features/analytics/shell/ExportMenu.tsx` + `app/api/analytics/[module]/export/route.ts` (generic; the old routes become thin wrappers) | over 5,000 rows goes to `requestExport()` |
| `ticketScopeFor` (`analytics-scope.ts`) | `server/analytics/modules/tickets/scope.ts` (unchanged) | |

### 4.2 Proposed layout

```
server/analytics/
  core/        query.ts context.ts paging.ts register.ts drill.ts compare.ts export.ts legacy.ts cache.ts
               scope.ts → (existing server/analytics/scope.ts, kept in place) periods.ts (kept)
  dictionary/  index.ts (METRIC lookup, v2 schema) approvals.ts tasks.ts information.ts meetings.ts
               tickets.ts people.ts sla.ts trends.ts quality.ts admin.ts ai.ts
  modules/<executive|approvals|tasks|information|meetings|tickets|people|sla|trends|quality|admin|ai>/
               spec.ts (tabs, filters, sorts, views) data.ts (loaders) registers.ts
lib/db/repositories/   existing repos stay; new SQL goes in analytics-<module>.repository.ts
features/analytics/
  shell/       AnalyticsShell ModuleTabs FilterToolbar FilterChips SavedViewMenu RefreshStamp ExportMenu MobileFilterSheet
  kpi/         KpiTile KpiRow MetricInfo
  charts/      ChartFrame LineChart AreaChart BarList GroupedBars StackedBar StackedRows Donut Funnel Heatmap
  grid/        DataGrid ServerRegister Pager ColumnPicker
  states/      Loading Empty ErrorPanel NotEnoughHistory Unavailable
  modules/<module>/Page.tsx + tabs/*.tsx   (render only; no maths)
app/users/analytics/[module]/page.tsx       app/admin/insights/analytics/[module]/page.tsx
app/api/analytics/[module]/export/route.ts
```

Rules:
- Page and tab components only format numbers.
- Every number comes from `server/analytics/modules/*`.
- `MeetingBoard.figuresOf` and the ticket `figuresOf` move server-side unchanged; ticket figures are already in `server/`.

---

## 5. Metric dictionary gap report

**Today:** 91 metrics: `metrics.ts` 36 (approvals) + `center-metrics.ts` 55. By reliability: 44 Reliable, 8 Partial, 3 Unavailable among the 55. The `Metric` fields are key, name, meaning, formula, includes, excludes, timing, unit, source, scopes, board, reliability and limits (`metrics.ts:6-22`).

### Schema gaps (brief §15)

| Field the brief wants | Today | What to do |
|---|---|---|
| ID | `key` | keep `key` as the ID |
| Numerator / denominator | buried in `formula` | add `numerator`, `denominator` |
| Date basis | partly in `formula` | add `dateBasis` (e.g. `submitted_at`, `closed_at`) |
| Time basis | absent | add `timeBasis`: `calendar` \| `working` \| `n/a` |
| Direction | absent; `lowerIsBetter` at call sites | add `direction`: `up_good` \| `down_good` \| `neutral` |
| Drill-down | absent | add `drill`: register + view, or `none` |
| Module | absent | add `module` |
| Since | absent | add `since` (the first date data exists) |

`board` becomes `modules[]` and `tabs[]`. Generate `docs/ANALYTICS_METRIC_DICTIONARY.md` from it (`scripts/docs/build-metrics.ts`, as today).

### Missing metrics, about 75 new

| Group | Count | What's missing |
|---|---|---|
| Meetings | ~20 | Nothing today. Meetings, held, cancelled, scheduled, MOM pending, MOM approved, average length, points / start / end / MOM on time, extended, average extension, MOM approval hours, attendance, present / absent, actions created / done / overdue / to confirm, action ageing |
| Approvals | ~6 | funnel, paused hours, response distribution, current step due, overall median decision, approver median |
| Tasks | ~5 | all due-date changes, blocked duration (history), on-time trend, original-due-date on-time, task register ageing |
| Information | ~5 | ack required, active, expired, employee ack rate, delivery %, email "confirmation unavailable" |
| People | ~8 | headcount, with work, average open workload, concentration, information published, meeting actions, tickets assigned per person, department ack rate |
| SLA | ~6 | per-module compliance, approaching rule for tasks / tickets, breach duration, breach severity rule, meeting MOM / points due compliance |
| Trends | ~4 | backlog (tasks), comparative change, back-test accuracy, history months available |
| Data quality | 14 | one entry per check, instead of the single `q_checks`, each with a severity |
| Admin Insights | ~15 | Summary windows, utilisation, approval rate, average to close, approver on-time, raiser average per person, workload median / oldest / age bands |
| AI | ~15 | questions, active users, answered %, response time, tokens, estimated cost, adoption %, failure categories, provider failure rate, limits |

### Stale or inconsistent definitions to correct

- `t_effort` says no time logs exist (`center-metrics.ts:44`); `task_time_entries` exists since v1.71.
- The `CS:370` note "Tasks don't repeat and have no subtasks" is out of date: `recurrence_json` / `series_id` (`work_more.sql:9-12`) and `parent_task_id` (`work_management.sql:10`) exist. Decide whether subtasks count as tasks (today they do).
- There are four age-bucket schemes (§1.5). Proposal: one dictionary-level scheme per *kind*, either "time open" (the setting `analytics.aging_days`) or "time overdue" (≤ 7, 8–30, > 30 days). The approval and workload bands keep their labels only where the Admin pages already promise them.

### Proposed severity defaults for the 14 checks

| Severity | Checks |
|---|---|
| Critical | `req_no_pending`, `req_inactive_approver` |
| High | `task_inactive_assignee`, `info_no_recipients`, `info_expired_pending`, `req_closed_no_time` |
| Medium | `task_done_no_time`, `info_no_publish_time`, `info_ack_before_publish`, `info_bad_dates`, `task_no_department`, `people_no_department` |
| Low | `task_no_due`, `people_no_manager` |

---

## 6. Backend / API dependency report

| Need | Exists | New work |
|---|---|---|
| Filter parsing, scope, period | `readFilter`, `resolveScope`, `resolvePeriod`, `comparisonPeriod` | `core/query.ts` + `core/context.ts`. Call `resolveScope` once per request (wrap in React `cache()`) |
| Module scope adapters | request (`requestScopeSql`), people (`peopleScopeSql`), ticket (`ticketScopeFor`), meeting (`scopeFor` in **MB**: move to `server/analytics/modules/meetings/scope.ts`) | one `TEAM` definition (Q1) |
| Registers (server-paged) | tickets only | approvals, tasks, information, meetings, action owners, people, breaches, DQ issues, attention |
| Drill-down | `withParams` (`query.ts:64`), ticket `drill()` | `core/drill.ts`: `drillHref(module, view, contextFilters, segment)`. Drills must never widen scope (the server re-resolves scope) |
| Export | two routes, synchronous, 5,000 cap | generic `/api/analytics/[module]/export` (register spec; ≤ 5,000 synchronous, otherwise the background job). Keep `canExport`, the 20/min limit, audit `ANALYTICS_EXPORTED` |
| Report Centre | catalogue + schedules + background jobs | add report keys `ticket_register`, `meeting_register`, `meeting_actions`, `people_register`, `sla_breaches`, `dq_issues`, `attention_register`, all backed by the same `RegisterSpec`s; column / group / aggregation options in `query_json` |
| Saved views | `analytics_views` | per-module targets `analytics:<module>`; the `DASHBOARD` target still honoured (legacy map) |
| Executive widget layout | `home_layouts` + `server/home/widgets.ts` pattern | `scope='executive'`; optimistic `version` as on Home |
| Management attention | v1.100.0 `collectOverdue()` | scope wrapper + paging |
| Data quality | `qualityChecks` | record-level queries sharing the WHERE fragments; detection job; issue actions (server actions, IT only) |
| Caching | none | request-level `cache()` for scope / choices. Cross-request: a 60 s in-memory TTL **only** for ORGANISATION aggregates, keyed by (module, tab, filter hash). GoDaddy may run several processes, so the TTL is the invalidation; no tag-based invalidation is promised |
| Rate limits | 40 page loads/min, 20 exports/min, 3 queued jobs | unchanged. Lazy tabs keep one load per tab view |
| Rendering | server components, GET navigation | keep this; no client fetch layer (TD-063 stays by design) |

---

## 7. Database dependency report

**Tables read by analytics:**

| Group | Tables |
|---|---|
| Approvals | `approval_requests`, `approval_tasks`, `approval_events`, `workflow_*`, `module_types` / `module_type_versions` |
| Tasks | `tasks`, `task_events`, `task_projects` |
| Information | `info_items`, `info_recipients`, `notifications`, `notification_deliveries` |
| Meetings | `meetings`, `meeting_participants`, `meeting_actions`, `meeting_types`, `meeting_departments`, `meeting_management_members` |
| Tickets | `tickets`, `ticket_events`, `ticket_categories`, `ticket_coordinators`, `ticket_viewers` |
| People | `users`, `departments`, `designations` |
| AI | `ai_messages`, `ai_conversations` |
| Saved views, layouts, reports | `analytics_views`, `home_layouts`, `export_jobs`, `report_schedules`, `report_runs`, `alert_rules`, `alert_events` |
| Rate limits | `rate_limit_hits` |

**What already exists (no migration needed):**

| Need | Table |
|---|---|
| Saved views (all modules) | `analytics_views` (target VARCHAR(60), shared, is_default) |
| Executive widget layouts | `home_layouts(user_id, scope, widgets_json, version)` |
| Saved reports | `analytics_views` (target = report key) |
| Report history | `export_jobs` + `report_runs` |
| Schedules (D/W/M) | `report_schedules` |
| Original due date / reassignment / blocked history | `task_events` (append-only) |
| Paused approval time | `approval_events` |

**Migrations, governed per ENGINEERING-GOVERNANCE §2.1:** additive, `-- @optional` on any trigger, a recovery path, timestamps after `202612011000`.

| # | Release | Migration | Required? |
|---|---|---|---|
| M1 | v1.106.0 | `202612xx_data_quality_issues.sql`. **`dq_issues`**: id, check_key VARCHAR(40), module, entity_type, entity_id, entity_ref, department_id NULL, severity, status ENUM(OPEN, ASSIGNED, FIXED, VERIFIED, REOPENED, CLOSED_NO_LONGER_DETECTED), assigned_to NULL, detected_at, last_seen_at, fixed_at, verified_at, resolved_by, row_version, UNIQUE(check_key, entity_type, entity_id, open_marker). **`dq_issue_events`** (append-only, no triggers): issue_id, actor_id, event_type, note, created_at | **Required**: assignment, status, detected date and history are not derivable |
| M2 | v1.108.0 | `ALTER TABLE report_schedules MODIFY frequency ENUM('DAILY','WEEKLY','MONTHLY','QUARTERLY','YEARLY')` + `month_of_year TINYINT NULL` | Optional (Q5). Backward compatible |
| M3 | v1.109.0 | indexes: `task_events(event_type, created_at)`, `approval_events(event_type, created_at)`, `tasks(completed_at)`, `tasks(deleted_at)`, `tickets(submitted_at)`, `notification_deliveries(created_at)` | **Only** with EXPLAIN / perf evidence (`tests/perf/analytics.perf.test.ts`). TD-012 (`INDIA_DATE()` wrapping) should be fixed in SQL first: compare UTC ranges, as `ACR` already does with `range()` |

**Not migrated, on purpose:**
- acknowledgement deadlines (product change);
- user-department history (Q3);
- approval request department snapshot (Q3);
- stored forecasts (back-test instead);
- email delivery receipts (provider limitation).

---

## 8. UI implementation plan (releases)

Each release has the following, per BUILD-EXECUTION-POLICY:
- one build-status file;
- its own worktree, test DB and ports per worker;
- affected tests during work and the full regression once;
- living files;
- the general-pages check (privacy: no new data except M1; Help, User Guide, tour and checklist get the new nav and modules).

Old screens stay reachable until their module ships; after that, the legacy board key redirects to the new module.

### v1.101.0: Shared foundation (Stage 2), with Tickets as the proof

- **Scope:**
  - `server/analytics/core/*`;
  - dictionary v2 schema (all existing 91 entries migrated, no meaning changed);
  - `features/analytics/{shell,kpi,charts,grid,states}`;
  - `app/users/analytics/[module]` + admin mirror;
  - module registry;
  - legacy redirect map;
  - sidebar Analytics group;
  - generic export route;
  - per-module saved views.
- **Ticket Analytics ported** onto the shell with **identical numbers**.
- **Fixes:** bug 2 (deleted tasks) and bug 1 (the meeting table, by switching it to `DataGrid`).
- **Ownership:**
  - W1: `server/analytics/core/**`, `server/analytics/dictionary/**`, `app/api/analytics/[module]/**`;
  - W2: `features/analytics/{shell,kpi,charts,grid,states}/**`;
  - W3: `app/users/analytics/**`, `app/admin/insights/analytics/**`, `features/shell/users-nav.ts`, `lib/routing/*` (regenerated), `features/analytics/modules/tickets/**`.
- **Acceptance:**
  - every old `?board=` URL and saved view resolves (unit table + e2e);
  - the v1.99.0 integration test `tests/integration/v199-ticket-analytics.int.test.ts` passes unchanged;
  - ticket numbers are byte-identical against a fixture;
  - shell at 1920/1440/1024/768/390 with no page overflow;
  - Apply / Reset / chips / back-forward work;
  - deleted tasks are excluded (new int test).
- **Unchanged:** the other boards still render through `CenterScreen` / `AnalyticsScreen` behind the module routes (thin adapters).

### v1.102.0: Approval Analytics (5 tabs) + Task Analytics (4 tabs)

- **Ownership:**
  - W1: `server/analytics/modules/approvals/**`, `lib/db/repositories/analytics-approvals.repository.ts` (new), `features/analytics/modules/approvals/**`;
  - W2: the same for `tasks`.

  Neither worker edits `core/` (that is frozen for the release; requests for changes go through the lead).
- **Includes:** server-paged Request Register (the 500 limit is removed, and `/users/analytics/list` redirects), the Approver Performance table, the paused-time and distribution metrics, and the Task Register with the project column. The Partial labels on due-date metrics stay.
- **Acceptance:**
  - for each KPI, an integration test with an independent SQL count equals the KPI equals the register total;
  - sorting is stable across pages;
  - export ≤ 5,000 is synchronous, above that it is a background job;
  - the approval filters and the `DASHBOARD` saved views still open;
  - the permission matrix (5 personas) holds for KPI, register and export.

### v1.103.0: Information (4 tabs) + Meetings (4 tabs, TD-017) + Ticket enhancements

- **Ownership:**
  - W1: information;
  - W2: meetings (`server/analytics/modules/meetings/**`, `server/meetings/rules.ts` for the TD-017 fix only, `features/analytics/modules/meetings/**`; `MeetingBoard.tsx` is retired);
  - W3: tickets (TD-057 labels and companion count, TD-058 `ticketDue`, the `ticket_register` catalogue key).
- **Acceptance:**
  - meeting dictionary entries exist;
  - a 23:30–00:15 meeting saves and shows a 45-minute length, while old rows are unchanged;
  - the email delivery state reads "confirmation not available";
  - Management group "all meetings" and the confidentiality filter are tested;
  - the action ageing buckets reconcile with the register.

### v1.104.0: Executive Intelligence (4 pages)

- **Depends on:** the module loaders from v1.102 and v1.103, and v1.100.0's `collectOverdue`.
- **Ownership:** W1 `server/analytics/modules/executive/**`; W2 `features/analytics/modules/executive/**` + the widget layout (`home_layouts` scope `executive`).
- **Acceptance:**
  - every KPI drills to the module register with the same filters;
  - every attention row opens its record;
  - a widget layout saves and reloads, with a version conflict handled;
  - no blended cross-module total unless Q4 says otherwise.

### v1.105.0: People & Departments (5 tabs) + SLA & Compliance (4 tabs)

- **Ownership:** W1 people (merges the Employees and Departments boards, with Group by Employee / Department / HOD / Manager); W2 SLA (the breach register UNION and the severity rule).
- **Acceptance:**
  - TEAM / DEPARTMENT scope can't see outside its people (API-level tests);
  - SLA labels say working vs calendar;
  - Information compliance reads "Not available";
  - no unweighted productivity ranking.

### v1.106.0: Trends & Forecasts (3 tabs) + Data Quality (4 tabs, migration M1)

- **Ownership:** W1 trends (history-availability guard, comparative view, forecast panel with back-test); W2 data quality (M1, detection job in the `jobs` runner, register, assign / comment / fix / verify / reopen actions, history).
- **Acceptance:**
  - months before a module's first record show the history message;
  - the forecast shows "Not enough historical data" today;
  - the 14 check counts equal the open issues per check after detection;
  - every issue links to its source record;
  - migration recovery documented, and a `--dry-run` on a scratch DB.

### v1.107.0: Admin Intelligence & AI (Stage 6)

- **Ownership:** W1 Summary, Utilisation, Department-wise, Approver-wise, Raiser-wise and Workload on the shared shell, with the shared period filter (defaults keep today's FY-to-date / 30 / 90-day behaviour); W2 AI (department adoption %, cost trend, threshold indicator, failure categories kept).
- **Acceptance:**
  - every existing column and the bulk reassignment still work;
  - URLs unchanged;
  - `list_admin_dash_<slug>` saved views still apply;
  - AI metrics carry the `ai_` prefix and sit apart from business metrics.

### v1.108.0: Report Centre (Stage 7, optional M2)

- **Ownership:** W1 server (catalogue keys for the new registers, column / group / aggregation options, unified history query, M2); W2 UI (Generate → Columns → Preview, Saved, Scheduled, History).
- **Acceptance:**
  - the 50,000-row background export and its permissions are unchanged;
  - a scheduled report runs with the owner's permissions at run time (existing rule);
  - delete asks for confirmation;
  - `/users/reports` redirects.

### v1.109.0: Final QA and hardening (Stage 8, optional M3)

- **Scope:**
  - full permission matrix;
  - data-vs-SQL suite over the full module set;
  - perf (EXPLAIN-driven indexes);
  - visual baselines at 5 widths;
  - removal of the dead `CenterScreen`, `AnalyticsScreen` and `MeetingBoard` after a redirect audit;
  - the dictionary document regenerated.
- **Acceptance:** brief §19, items 1–20.

### Stays unchanged throughout

- Approval engine and module pages.
- Scope rules (except Q1, if approved).
- Rate limits, `canExport` and audit events.
- Admin Insights URLs.
- The report catalogue's existing keys and schedules.
- v1.100.0's overdue report.

---

## 9. Testing plan

| Layer | What |
|---|---|
| Unit (Vitest) | `core/query` parser (whitelists, tampering), `legacy` redirect map (every board × filters), paging, drill builder (never adds a wider scope), dictionary completeness (every rendered metric key exists; direction / unit set), DQ severity map, TD-017 time rule, forecast and back-test, age buckets |
| Data vs SQL (integration, test DB) | For every KPI, an independent hand-written SQL in the test with the same numerator / denominator / exclusions / IST date basis / scope gives the same value. KPI total = register `total` = export row count. Specific cases: deleted tasks excluded, withdrawn by closing date, a ticket completed then reopened (TD-059/060), a meeting past midnight, recipients without an ack requirement |
| Permission (integration, API-level per governance §4.1) | Personas: Employee (MINE / APPROVALS / TASKS), Manager (TEAM; direct and indirect reports), HOD (DEPARTMENT), IT Admin and Super Admin (ORGANISATION), and a Management-group member (meetings). Each persona calls every loader, register, export route, saved-view open and schedule run, with tampered `scope=`, `department=`, `employee=` values and drill links. Expected: no record outside scope, and the department filter is ignored outside ORG |
| E2E (Playwright, the existing pattern `tests/e2e/v1990-ticket-analytics.spec.ts`) | Per module: tabs, Apply / Reset, chips, back / forward, saved view, drill KPI → register → record, sort across pages, CSV / XLSX download. Empty, loading and error states. Legacy URLs |
| Responsive / visual | 1920, 1440, 1024, 768, 390. `scrollWidth ≤ clientWidth` on `<html>`; the meeting-ageing count column visible at 1440 (bug 1); mobile bottom-sheet filters; register cards on phone; baselines in `tests/visual` |
| Performance | `tests/perf/analytics.perf.test.ts` extended: ORG scope on a seeded 50k-request / 100k-task DB, p95 per tab under the existing budget; EXPLAIN on the new register queries |
| Regression | the full suite once per release, with the KNOWN-FAILURES registry checked first. Explicitly: Ticket Analytics v1.99 tests, the Approval Analytics filter tests (`tests/e2e/v1120-analytics.spec.ts`, `v160-zanalytics.spec.ts`), report schedules (`tests/analytics/schedule*.test.ts`), AI analytics, panel redirects, the users-route allow-list |

---

## 10. Open questions for the owner (each has a recommended default)

| # | Question | Recommended default |
|---|---|---|
| Q1 | "My team" is direct reports for approvals, tasks, information and people, but all levels for tickets and meetings. Standardise on one? | **All levels** (`teamOf`), matching tickets, meetings and the "visibility follows the multi-level reporting hierarchy" rule. This widens what managers see on 4 modules, so it is listed as a permission change needing a yes |
| Q2 | TD-057: Analytics counts a ticket finished on IT completion; the Ticket pages use the closing date. | Keep IT completion (D-501), label it on every figure, and add a "Closed (closing date)" companion count. Don't change the Ticket module pages |
| Q3 | Department attribution for history. | Current department for people, approvals, tasks and information (documented); tickets keep their snapshot; no new snapshot columns |
| Q4 | Blended "overall completion" or "overall SLA compliance" across modules? | No blended KPI. Show per-module figures side by side; an overall SLA figure only as a labelled count-weighted rate on the SLA page |
| Q5 | Scheduled reports: Financial-year and "custom" frequencies need a small ENUM migration. | Add Quarterly and Yearly (FY, 1 April); drop "custom" |
| Q6 | Default period differs (Tickets: this month; others: last 30 days). | Keep per-module defaults (the ticket brief chose this month), shown in the toolbar |

---

## 11. Known bugs found during the audit

| # | Bug | Evidence | Fix in |
|---|---|---|---|
| 1 | Meeting analytics "Open action items by age" loses its count column at 1440 px | A 2-column table forced to `min-w-[640px]` (`ClientSortTable.tsx:39,52-53`, passed by `MB:143-144`) inside a half-width `lg:grid-cols-2` cell (`MB:243-245`). At 1440 with the sidebar, the cell is under 640 px, so "Actions" scrolls out of view | v1.101.0 (`DataGrid` with a content-based min width) |
| 2 | Task analytics counts tasks in the Super Admin bin | `tasks.deleted_at` (`work_management.sql:16`) is never filtered in `ACR` (`:138`, `:229-230`, `:277`, `:583`, department / SLA / quality queries). Approvals (`AR:41`), tickets (`ticket-analytics.repository.ts:142`) and meetings (`MAR:25,42`) do filter. Affects Executive, Tasks, Employees, Departments, SLA, Trends and Quality | v1.101.0 |
| 3 | Approval drill-down register capped at 500 rows | `AMR:209-214`; `AnalyticsListScreen.tsx:97` | v1.102.0 |
| 4 | Stale dictionary: `t_effort` says "no effort estimates or time logs" | `center-metrics.ts:44` vs `pm_e_collab.sql:114-130` | v1.101.0 (text) |
| 5 | Stale board note "Tasks don't repeat and have no subtasks" | `CS:370` vs `work_more.sql:9-12`, `work_management.sql:10` | v1.102.0 |
| 6 | "My team" differs by module (direct reports vs all levels) | `scope.ts:51-52`, `ACR:40-41` vs `analytics-scope.ts:22`, `MB:30` | Q1 → v1.101.0 |
| 7 | Four age-bucket definitions for "ageing" | `semantics.ts:21`, `center.ts:68`, `server/workload/summary.ts:12`, `MB:175` | v1.101.0 dictionary |
| 8 | Ticket export capped at 5,000 rows synchronously; no background path | `tickets/export/route.ts:24` | v1.103.0 |
| 9 | Meeting metrics are calculated in a UI component and absent from the dictionary | `MB:64-100`; no `m_*` keys | v1.103.0 |
| 10 | Admin Insights use separate period rules (FY to date; fixed 30 / 90 days) and don't share the comparison | `server/dashboards/filters.ts:25`; `(summary)/page.tsx:79-80` | v1.107.0 |
| 11 | Saved views only on the Approvals board; Center boards and Tickets can't save or share a view | `AS:52,79`; none in `CS` or `TicketBoard` | v1.101.0 |

**Risks to track:**
1. Data volume. Ticket and meeting aggregates load every in-scope row into JavaScript (`analytics-data.ts:84-89`; `MB:154-160`), so push them into SQL aggregates as they are ported.
2. Thin history makes trend and forecast pages mostly empty-state for a year. Set the owner's expectations.
3. Q1 changes visibility, so it needs explicit approval before v1.101.0.
4. Parallel workers and `core/`. Freeze `core/` per release and give one owner the shared files (`users-routes.ts`, `pages.ts`, `users-nav.ts`, living files), to avoid the merge conflicts seen with generated route lists.
