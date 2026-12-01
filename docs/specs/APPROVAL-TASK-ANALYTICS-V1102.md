# v1.102.0: Approval Analytics (5 tabs) and Task Analytics (4 tabs) (Stage 3, part 1 of the Analytics redesign)

**Inputs:** the owner's brief (`analytics-redesign/OWNER-SPEC-analytics-redesign.md` §7 "02 Approval Analytics" and "03 Task Analytics"), the Stage 1 audit and plan (`analytics-redesign/STAGE1-AUDIT-AND-PLAN.md` §3 02 / 03, §8 "v1.102.0", §11 bugs 3 and 5) and the shared foundation (`ANALYTICS-FOUNDATION-V1101.md`). Mockups are visual inspiration only. Decisions D-544..D-552. No migration.

## What it is

| Part | Where | What |
|---|---|---|
| Approval address | `server/analytics/modules/approvals/spec.ts` | tabs `overview`, `response`, `waiting`, `approvers`, `register`; the v1.7.0 approval filters keep their names (`type`, `department`, `status`, `approver`, `step`, `sla`, `aging`) and are validated again by `readFilter` against the real choices; register `view` (the v1.7.0 drill kinds + `decided`, `reworked`, `all`), `q`, `sort`, `dir`, `page`, `size` |
| Approval loaders | `server/analytics/modules/approvals/data.ts` | one loader per tab on the existing repositories (`analytics.repository`, `analytics-more.repository`); only the active tab runs |
| New approval SQL | `lib/db/repositories/analytics-approvals.repository.ts` | `viewCondition` (each register view = the KPI's own condition, `drillCondition` shared with v1.7.0), `approvalRegister` (COUNT + LIMIT/OFFSET, sort + `r.id` tie-break, search), `loadCohort` (funnel, completion), `loadDecisionTimes` (median, distribution), `loadHoldTimes`, `loadDepartmentResponse`, `loadApproverPerformance` |
| Approval page | `features/analytics/modules/approvals/ApprovalAnalytics.tsx` | AnalyticsShell, FilterToolbar (prefix `af`), chips, ModuleTabs, KpiTile, charts, DataGrid, ServerRegister; DASHBOARD saved views; Admin "Reports and alerts" |
| Old list | `app/users/analytics/list/page.tsx`, Admin mirror; `legacyListQuery` in `rules.ts` | 308-style redirect to `…/approvals?tab=register&view=<kind>` with every filter and the column sort (`AnalyticsListScreen` removed; audit bug 3) |
| Task address, loaders, SQL, page | `server/analytics/modules/tasks/*`, `lib/db/repositories/analytics-tasks.repository.ts`, `features/analytics/modules/tasks/TaskAnalytics.tsx` | tabs `overview`, `delivery`, `workload`, `register`; filters `prio`, `ttype`, `dept` (assignee's), `assignee`; register `view`, `tstatus`, `timely`; `taskBoard` / `taskTrend` reused with the filters (`extra` condition); workload matrix and register on server pages |
| Exports | `server/analytics/modules/{approvals,tasks}/export.ts`, `exporters.ts` | the shared gate (D-541): approvals `register`, `approvers`, `steps`; tasks `register`, `workload` |
| Dictionary | `server/analytics/dictionary/{approvals,tasks}.ts` | 8 + 11 new entries with their own direction, time basis and drill (110 in all); `approvals:list:*` drills now `approvals:register:*` |
| Routing | `features/analytics/AnalyticsScreen.tsx` | `approvals` → ApprovalAnalytics, `tasks` → TaskAnalytics, the rest → CenterScreen (TD-071 closed for these two) |

## Acceptance (plan §8 v1.102.0) and evidence

| Criterion | Evidence |
|---|---|
| Each KPI: independent SQL = KPI = register total | `tests/integration/v1102-approval-analytics.int.test.ts` (raised, approved, rejected, withdrawn, decided, open, pending, reworked; completion and rework rates; decisions, median, bands, time on hold; approver row), `tests/integration/v1102-task-analytics.int.test.ts` (the 10 Overview KPIs, with filters) |
| Sorting stable across pages | both integration files: every sort both ways, pages of 10 cover every record exactly once; a page past the end shows the last page |
| Export ≤ 5,000 synchronous; above | synchronous through the shared route; above 5,000 the register says so and points to Reports → Request register (background); TD-079 |
| Approval filters and DASHBOARD saved views still open | the spec keeps the v1.7.0 names; e2e `v1102-approval-task-analytics` saves and reopens a DASHBOARD view; `v170-abc`, `v1120-analytics`, `v160-zanalytics` updated (intended changes, noted in each) |
| Permission matrix (5 personas) for KPI, register and export | integration: Admin (ORG), HOD (DEPARTMENT), top / mid / leaf (TEAM, all levels), outsider (MINE); forged `scope=` and `department=` never widen; the export route called directly, audited, 404 without the module |
| 500-row limit removed (audit bug 3) | the register pages on the server; the old list redirects (unit + e2e) |
| Stale task note (audit bug 5) | Task Analytics' note: subtasks count, recurring occurrences count on their own |

## Not supported by the stored data (never estimated)

- Time on hold: only holds whose start is recorded (`heldSince`), Partial (TD-081).
- Task on time / late: the current due date, Partial (TD-077). Blocked time: recorded status changes only, Partial (TD-078).
- Unassigned task work: Not applicable (an assignee is required).
- Requests have no due date of their own: the register shows the current step's due time.
