# v1.105.0: People & Departments (5 tabs) and SLA & Compliance (4 tabs) (Stage 4 of the Analytics redesign)

**Inputs:** the owner's brief (`analytics-redesign/OWNER-SPEC-analytics-redesign.md` §7 "07 People & Departments" and "08 SLA & Compliance", §10–§20), the Stage 1 audit and plan (`analytics-redesign/STAGE1-AUDIT-AND-PLAN.md` §3 07 / 08, §5 People / SLA gaps, §8 "v1.105.0", Q3, Q4; no §11 bug is assigned to v1.105; TD-075 "moves with People"), the shared foundation (`ANALYTICS-FOUNDATION-V1101.md`) and the v1.102–v1.104 modules. Mockups are visual inspiration only. Decisions D-578..D-587. **No migration.**

## What it is

| Part | Where | What |
|---|---|---|
| People address | `server/analytics/modules/people/spec.ts` | tabs `overview`, `employees`, `departments`, `workload`, `register`; `group` (`employee`, `department`, `hod`, `manager`), `dept` (the person's department today; 0 = none), `rank` (workload ranking count), `q`, `sort`, `dir`, `page`, `size`; old Employee-board sort values map to their columns |
| People rules | `server/analytics/modules/people/rules.ts` (pure) | person figures per module; grouping (sums; rates from summed numerators); stable server sort (empty last), search, pages; workload bands; concentration (share held by the top five); on-time ranking only with ≥ 5 tasks |
| People loaders | `server/analytics/modules/people/data.ts` | `peopleContext` (shared `analyticsContext`, the viewer's modules); `loadPeopleRows`: the people of the scope (`peopleScopeSql`) + each module's own grouped counts: `approvalCountsBy(raiser)`, `loadApproverPerformance`, `taskCountsBy(assignee)` (+ comparison period), `infoPublishedBySender`, `ackByEmployee`, `ownerRegister`, `assigneeLoad`; `loadWorkforce`, `registerOf`, `loadDepartments`, `loadWorkload` |
| Module additions (additive) | `analytics-tasks.repository.ts` `taskCountsBy` (department or assignee; + on time / late); `analytics-approvals.repository.ts` `approvalCountsBy` (department or raiser); `analytics.repository.ts` `requesterId` filter + exported `APPROVAL_SLA_*`; `server/analytics/query.ts` `raiser`; `analytics-information.repository.ts` `infoPublishedBySender`; `ticket-analytics.repository.ts` exported scope / due / finished / has-due SQL | each is the module register's own condition, so a figure equals the register total |
| SLA address | `server/analytics/modules/sla/spec.ts` | tabs `overview`, `modules`, `trends`, `register`; `smod`, `view` (breached, late, overdue, within, approaching, on_track, paused, closed, all), `sev`, `dept`, `person`, `prio`, `by` (department, employee, module, priority), `q`, `sort`, `dir`, `page`, `size` |
| SLA rules | `server/analytics/modules/sla/rules.ts` (pure) | approaching (approvals: the module's 75 % rule; others 24 h), severity (≤ 24 h Low, ≤ 7 days Medium, else High), compliance, time basis and period basis per module, record links |
| SLA loaders | `server/analytics/modules/sla/data.ts` | one UNION per request of the modules the viewer has: approval steps (`APPROVAL_SLA_STATE` / `_ROWS`, `where()` level task), tasks (Task Register views completed / open, `taskScope`), tickets (`ticketScopeCondition`, `TIMELINESS_SQL`, raised in the period), meetings (`meetingScopeSql`, MOM due vs submitted, scheduled in the period); counts, groups, twelve months, the paged Breach Register, filter choices |
| Pages | `features/analytics/modules/people/PeopleAnalytics.tsx`, `features/analytics/modules/sla/SlaAnalytics.tsx` | AnalyticsShell, FilterToolbar (`pf` / `sf`), chips, ModuleTabs, KpiTile, BarList / LineChart / Donut, DataGrid, ServerRegister, saved views (`analytics_people`, `analytics_sla`), export |
| Export | `server/analytics/modules/people/export.ts`, `sla/export.ts` | the shared gate: people `employees`, `departments`, `register`; sla `breaches`, `compliance` |
| Old route (TD-075) | `app/api/analytics/export/route.ts` | `employees` / `departments` → 308 to the People export (departments 404 outside Whole organisation / My department(s)); `monthly` unchanged |
| Dictionary | `server/analytics/dictionary/people.ts` (10), `sla.ts` (9) | 176 entries in all |
| Routing | `features/analytics/AnalyticsScreen.tsx`, `server/analytics/center.ts` | boards `employees` / `departments` → PeopleAnalytics, `sla` → SlaAnalytics (TD-071 retired for them); access rules (`boardsFor`) unchanged; labels "People & Departments", "Department performance", "SLA & Compliance" |

## Rules
- **People = module figures** (D-579): each column is the module's own count for the person; departments, HODs and managers are sums of their people (current department, Q3, D-578). Approval columns follow Approval Analytics' scope (TD-097, D-580).
- **No productivity score** (D-581): modules stay in separate columns; the only person ranking by performance is the task on-time rate with ≥ 5 completed tasks with a due date (labelled Partial, TD-077); workload rankings name the exact count.
- **SLA only where due rules and timestamps exist** (D-582, D-583): approvals (working hours), tasks, tickets, meeting MOMs (calendar); Information "Not available". Each module keeps its own period basis.
- **Overall compliance** is a labelled count-weighted rate (Q4 default, D-584); each module's rate is on Module Compliance.
- **Severity** (D-585) is derived, never stored.
- **Visibility** (D-586): People needs the Employee board's rule (My team with people below, My department(s), Whole organisation); Department Performance needs My department(s) / Whole organisation; SLA the SLA board's (Approvals or Tasks), each module's part only with that module. Scope re-resolved on the server for every loader and export.

## Acceptance (plan §8 v1.105.0) and evidence

| Criterion | Evidence |
|---|---|
| People figures = module figures for the same filters | `tests/integration/v1105-people-sla.int.test.ts`: four viewer / scope / period cases: every seeded person's tasks (created, completed, open, overdue, on time, late) = the Task Register totals with the assignee filter; requests (raised, open, overdue) = the Request Register with the raiser filter; decisions / waiting / overdue = Approver Performance; information published = the Information Register with the sender; acknowledgements = Acknowledgement Performance; meeting actions = action owners; tickets = assignees; the scope totals = the Task overview |
| Department / HOD / manager rows = sums; = the register with the department filter | the same file |
| SLA counts = module figures | the same file, four scopes: approvals = `loadSla`; tasks = the Task Register on time / late / overdue; tickets = the Ticket register's timeliness (DELAY, OVERDUE) and ON_TIME with a due; Breach Register total = Σ breaches |
| TEAM / DEPARTMENT can't see outside their people (API-level) | integration: My team = whole reporting line, forged ORG scope, HOD rows, export routes called directly as a leaf / manager |
| SLA labels working vs calendar; Information "Not available"; no unweighted productivity ranking | pages (e2e text), dictionary, compliance export; unit tests |
| KPI / cell → register with the same count; row → record | e2e `v1105-people-sla` |
| Old addresses and exports | unit (legacy map), e2e (redirects), integration (old route 308 / 404 / monthly) |

## Not supported by the stored data (never estimated)
- Information SLA (no acknowledgement deadline).
- Historical department attribution (no history of moves; Q3).
- Capacity / utilisation (no working hours per person).
- Months before a module's first record in SLA Trends.
