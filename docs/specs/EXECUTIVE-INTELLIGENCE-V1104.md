# v1.104.0: Executive Intelligence (4 pages) and the saveable widget layout (Stage 3, part 3 of the Analytics redesign)

**Inputs:** the owner's brief (`analytics-redesign/OWNER-SPEC-analytics-redesign.md` §7 "01 Executive Intelligence"), the Stage 1 audit and plan (`analytics-redesign/STAGE1-AUDIT-AND-PLAN.md` §3 01, §6 "Executive widget layout" and "Management attention", §7 "no migration", §8 "v1.104.0"; no §11 bug is assigned to v1.104), the shared foundation (`ANALYTICS-FOUNDATION-V1101.md`), the v1.102 / v1.103 modules (`APPROVAL-TASK-ANALYTICS-V1102.md`, `INFO-MEETING-TICKET-ANALYTICS-V1103.md`) and the v1.100 overdue report (`OVERDUE-ESCALATION-REPORT-V1100.md`). Mockups are visual inspiration only. Decisions D-569..D-576. **No migration.**

## What it is

| Part | Where | What |
|---|---|---|
| Address | `server/analytics/modules/executive/spec.ts` | tabs `overview`, `departments`, `attention`, `trends`; `amod` (attention module), `delay` (`d7`, `d30`, `over30`), `rank` (department ranking), `expand` (a department's people), `q`, `sort`, `dir`, `page`, `size`; widget registry and layout validation; who may save a layout |
| Loaders | `server/analytics/modules/executive/data.ts` | `executiveContext` (the shared `analyticsContext`, the viewer's modules, Management group); `moduleContexts` builds the Approval, Task, Information, Meeting and Ticket contexts from the **same** scope / period / comparison; `loadExecutiveOverview` calls each module's own `loadOverview` (plus approvals `loadSla`, meetings `actionAgeingCounts`); `loadDepartmentRows`; `loadDepartmentPeople` (Task Analytics' `taskWorkload` with the department filter); `loadAttention` / `attentionRows`; `loadMonthly` / `loadExecutiveTrends` (each module's trend loader with a twelve-month custom period) |
| Department counts | `approvalCountsByDepartment` (`analytics-approvals.repository.ts`), `taskCountsByDepartment` (`analytics-tasks.repository.ts`) | the Request / Task Register's own `viewCondition` per view, `GROUP BY` the raiser's / assignee's department; the completion cohort of `loadCohort` / `taskBoard` |
| Task backlog | `taskBacklogAt` (`analytics-tasks.repository.ts`) | open at each month end (Partial, TD-092) |
| Management Attention | `server/analytics/modules/executive/rules.ts` + `collectOverdue` (`server/reports/overdue/collect.ts`, additive `createdAt` and `meetingId`) | the overdue report's records, owner-scoped (ORG: all; DEPARTMENT: the departments' people; TEAM: the reporting line; else own), modules the viewer has, delegate copies de-duplicated, Management-only meetings hidden from people not on them (unless IT or the Management group); owner's department, ageing, delay (India days), search, stable sort, pages |
| Layout | `server/analytics/modules/executive/layout.ts`, `app/users/analytics-actions.ts` (`executiveLayoutAction`), `features/analytics/modules/executive/ExecutiveLayoutEditor.tsx` | `home_layouts` scope `executive` (VARCHAR(16), no migration); show / hide, order, width; optimistic `version`; saving needs a management view (TEAM with people below, DEPARTMENT, ORGANISATION or the Management group), checked on the server |
| Page | `features/analytics/modules/executive/ExecutiveAnalytics.tsx` | AnalyticsShell, FilterToolbar (prefix `ef`), chips, ModuleTabs, KpiTile, ChartFrame, DataGrid, ServerRegister, saved views (`analytics_executive`), export; the D-307 coming-soon cards kept |
| Export | `server/analytics/modules/executive/export.ts` | the shared gate: `departments`, `attention` |
| Dictionary | `server/analytics/dictionary/executive.ts` | 7 entries (`e_attention_items`, `e_delay_days`, `e_overdue_share`, `e_completion_ratio`, `e_module_growth`, `e_task_backlog`, `e_departments_attention`); the old Overview entries now drill to the module registers (157 in all) |
| Routing | `features/analytics/AnalyticsScreen.tsx` | `overview` → ExecutiveAnalytics (TD-071 retired for Executive); `CenterScreen`'s Overview removed; `?board=overview` and a bare `/users/analytics` keep landing here |
| Line chart | `features/analytics/charts/axis.ts`, `features/analytics/Charts.tsx` | x-axis labels: the last always shown and end-anchored, the first start-anchored, no label closer to the last than a full step; `null` points break the line (no history ≠ 0) |

## Pages
1. **Executive Overview:** requests raised / completed / open / overdue; tasks created / completed / open / overdue; information published, acknowledgement pending; request and task completion rates (no blended rate, audit Q4). Critical attention (overdue approvals, overdue tasks, SLA breaches: approval steps and tickets, pending MOM actions, pending acknowledgements, departments requiring attention). Module-wise performance, monthly activity, created vs completed (each module's own trend), department completion comparison, department overdue ranking, Department performance table.
2. **Department Comparison** (ORG and DEPARTMENT, as the old Overview's department table): ranking by task / request completion, overdue or open; workload; period comparison (both modules); backlog and overdue share; Show people.
3. **Management Attention:** module, record (opens it), department, owner, priority, ageing, due, delay, status, action.
4. **Executive Trends:** monthly activity, module growth, completion trend (completed per 100 created), backlog trend, department comparison: configurable widgets.

## Acceptance (plan §8 v1.104.0) and evidence

| Criterion | Evidence |
|---|---|
| Executive figures = module figures for the same filters | `tests/integration/v1104-executive.int.test.ts`: six viewer / scope / period cases (Admin ORG, HOD DEPARTMENT, top / mid TEAM all levels, leaf MINE, outsider 90 days vs last year): every Executive KPI = the module's own `loadOverview` and = its register total |
| Every KPI drills to the module register with the same filters | the same file (register totals); e2e `v1104-executive` KPI → register "of N" for four KPIs, the critical panel and a department cell |
| Department rows = the module register with that department | integration: every count of two departments = the task / approval register with `dept` / `department`; the completion rates = the module overview with that filter |
| Trends = the module figure for the month | integration: the latest month of requests and tasks = the module loaders for that month; the task backlog now = open tasks; months before a module's first record are null |
| Every attention row opens its record | e2e (task pane or the record page); integration: `path` per record |
| Owner scope, forged scope, Management-only meetings, bin, export route called directly, audit | integration (5 attention cases + 2 export cases) |
| Widget layout saves and reloads; version conflict; only management users | integration (service and the server action called directly) + e2e (save, reload, reset; staff has no Customise) |
| No blended cross-module total (Q4) | the page keeps modules apart; dictionary text |
| Line chart labels at 1440 and 390 | unit (`axisLabels`), e2e (bounding boxes at both widths) |

## Not supported by the stored data (never estimated)
- Months before a module's first record: *Not enough historical data available*; growth from a month with no data: —.
- Task backlog at past month ends: Partial (only the latest completion / cancellation time is stored; TD-092).
- Attention ageing of a meeting point: from its meeting's scheduled start (points have no creation time).
