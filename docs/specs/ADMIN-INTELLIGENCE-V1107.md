# v1.107.0: Admin Intelligence & AI Analytics (Stage 6 of the Analytics redesign)

**Inputs:** the owner's brief (`analytics-redesign/OWNER-SPEC-analytics-redesign.md` §4 "11 Admin Intelligence & AI Analytics", §8, §10–§20), the Stage 1 audit and plan (`analytics-redesign/STAGE1-AUDIT-AND-PLAN.md` §3 11, §5 "Admin Insights ~15 / AI ~15", §8 "v1.107.0", §11 bug 10 assigned to v1.107), the shared foundation (`ANALYTICS-FOUNDATION-V1101.md`) and the v1.102–v1.105 modules. Mockups are visual inspiration only. Decisions D-610..D-619. **No migration.**

## What it is

| Part | Where | What |
|---|---|---|
| Tabs and addresses | `server/analytics/modules/admin/spec.ts` | `summary` `/admin/insights` (page key `admin.insights`, views `list_admin_insights`), `utilisation` / `departments` / `approvers` / `raisers` `/admin/insights/dashboards/<slug>` (`admin.dashboards`, `list_admin_dash_<slug>`), `workload` `/admin/insights/workload` (`admin.workload`, `list_admin_workload`), `ai` `/admin/insights/ai` (`admin.ai_analytics`, `list_admin_ai_analytics`); default periods (`30d`, `this_fy` ×4, now, `30d`); sorts and Group by per tab; the old column sorts; the type filter (`-1` = custom approvals); the AI threshold (near = 80 % of the daily limit) |
| Address | `normaliseAdminAddress` + the shared `parseAnalyticsQuery` / `resolvePeriod` / `comparisonPeriod` | `period`, `from`, `to`, `compare`, `type`, `dept`, `q`, `sort`, `dir`, `page`, `size`, `group`; `from`/`to` alone = custom; `sortBy` → `sort` |
| Loaders (reused) | `server/analytics/modules/admin/data.ts` | `adminContext`; Summary = `loadInsights` with the windows of the period (or the old windows) + its comparison + `overdueApprovals`; dashboards = `loadUtilisation` / `loadDepartments` / `loadApprovers` / `loadRaisers` for the period and the comparison; Workload = `listPendingTaskAges` + `summarizeWorkload` (+ department filter); AI = the AI repository (+ `aiPeople`, `aiAdoptionByDepartment`, tokens per day, `aiLimitDays` at the limit and at 80 %) |
| Repository changes | `insights.repository.ts`, `ai-analytics.repository.ts` | `loadInsights(options)` (optional windows, type, department; a plain call is unchanged), `overdueApprovals` (server-paged, the figure's own rule); `aiDaily` + tokens; `aiPeople` (search, sort, page; `aiByPerson` = its first page); `aiAdoptionByDepartment`; `AI_ENABLED_USER` (one "allowed AI" rule) |
| Rules | `rules.ts`, `columns.ts` (pure) | `listRows` (search, stable sort, Group by, pages), weighted average to close, Status buckets, the approvers' on-time average (unchanged), cost trend, adoption %; one sort / search definition per tab, read by the page and its export |
| Pages | `features/analytics/modules/admin/*` | `AdminIntelligence` (AnalyticsShell with Admin › Insights crumbs, FilterToolbar `adf`, chips, SavedViewMenu on the list targets, ExportMenu), `SummaryTab`, `DashboardTabs` (four), `WorkloadTab`, `AiTab`; `app/admin/insights/**/page.tsx` render them (each checks the Admin area itself) |
| Tab strip | `server/panels/admin-hubs.ts` | the nine pages, with their feature switches and page-access rules |
| Export | `server/analytics/modules/admin/export.ts`, `app/api/admin/insights/[tab]/export/route.ts` | Admin area + the tab's page key, Can export, 20 a minute, the tab's loaders, 5,000 rows, `ANALYTICS_EXPORTED` (shared `exportResponse`) |
| Dictionary | `server/analytics/dictionary/admin.ts` | 25 `ad_` + 17 `ai_` entries (`ADMIN_DICTIONARY`, outside `ALL_METRICS`); `anyMetricOf` for KPI tiles; glossary sections on the Admin metrics page; `docs/ANALYTICS_METRIC_DICTIONARY.md` |
| Retired | `features/admin/dashboards/DashboardFrame.tsx`, `page-data.ts` | replaced by the shell; the old CSV route stays |

## Rules
- **Nothing recalculated** (D-610): every figure is the old page's own loader; only the period comes from the shared engine.
- **Periods** (D-612; bug 10): shared India-time periods and comparison; dashboards default this financial year; Summary keeps its old windows until a period is chosen; Workload is "now".
- **Drill-down** (D-614): counts with records behind them open Approval Analytics' Request Register (Whole organisation) with the same period, type, department, raiser and status, and are equal to its total (tested); the overdue figure opens its own register; approver counts have no step register (TD-104).
- **AI** (D-615..D-617): AI system figures only, on their own tab and in their own dictionary section; additions only from stored data; cost at today's prices (TD-106); no budget threshold (no budget stored).
- **Access** (D-610, D-619): exactly as before: the Admin area (IT team, Super Admin) and each page's own key, on every page and the export; bulk reassignment untouched.

## Acceptance (plan §8 v1.107.0) and evidence

| Criterion | Evidence |
|---|---|
| Every existing column and the bulk reassignment still work | the tabs keep every column (DashboardTabs, SummaryTab, WorkloadTab, AiTab); integration `v1107-admin-intelligence` (figures); e2e `v1107-admin-intelligence` (Move pending tasks, Waiting → reassign); existing e2e `v170-abc` A3, integration `v170-a` / `v1712-qa` (reassign action) unchanged |
| URLs unchanged | the pages at the old addresses; e2e (each tab, the dashboards redirect, old `from`/`to` + `sortBy` link); unit (tabs, legacy map) |
| `list_admin_dash_<slug>` saved views still apply | the same targets and the default-view redirect; e2e (save, reopen); unit (saved query) |
| AI metrics carry `ai_` and sit apart from business metrics | dictionary + unit (prefixes, separate list); own tab with a note |
| Figures = SQL = register (brief §19.6) | integration: Summary open / overdue / approved / by level; utilisation raised and outcomes; raisers; departments; workload; AI adoption, tokens, users register |
| Access server-side | integration: the export route asks for the Admin area and the tab's key; a plain user, an unknown tab or kind → 404; e2e: a plain user gets 404 on every page and export |
| Mobile, no overflow, axe WCAG 2.2 AA (target size) | e2e at 1440 / 390 (screenshots in `D:\Omniroute\reference-images\analytics-v1107`) |

## Not supported by the stored data (never estimated)
- A step-level register behind the approver counts (TD-104).
- Past AI prices, the past daily limit and past AI access (today's are used; TD-106).
- A monthly AI budget (no setting): the budget threshold reads "not available".
