# Owner's brief (1 Dec 2026): ARS CMS – COMPLETE ANALYTICS REDESIGN (Master UI/UX + Functional + Technical Implementation Prompt)

Mockups the owner attached (visual inspiration only, NOT functional specs; do not copy their sample numbers or add fake data):
- mockup-architecture-11-modules.webp: 11 analytics modules + Report Centre, each with tab strip, KPI row, charts, "Key elements to build", plus Global Design & Functional Standards, Implementation Instructions, Acceptance Criteria.
- mockup-dashboard-12-screens.webp: 12 full-page screens with the navy ARS CMS sidebar (Analytics group: Executive, Approvals, Tasks, Information, Meetings, Tickets, People & Departments, SLA & Compliance, Trends & Forecasts, Data Quality, Report Centre, Admin Insights), page title, tab strip, filter toolbar (Scope, Period, Department, Apply, Reset, icons), 5 KPI cards with deltas, charts and a paged register.

Functional source of truth: the "ARS CMS – Analytics Pages (End-to-End, for Redesign)" document (https://claude.ai/artifact/6obhkhvxh1dio9ydQA25z5; local screenshots D:\Omniroute\reference-images\analytics-boards\). Reference implementation: Ticket Analytics v1.99.0 (server/tickets/analytics-*.ts, features/analytics/tickets/*, docs/specs/TICKET-ANALYTICS-V199.md).

## 1. Role
Principal Product Designer, UI/UX architect, full-stack dev, data analytics architect, QA. Redesign: information architecture, analytics navigation, dashboard layouts, module pages, tab structures, filters and saved views, KPI cards, charts, tables/registers, drill-down, export/reporting, mobile/tablet, Admin Insights, analytics permissions, data definitions and calculation consistency. Result must feel like a professional enterprise BI platform inside ARS CMS.

## 3. Non-negotiable rules
1 Inspect before changing. 2 Identify routes, components, hooks, APIs, DB models, permission checks. 3 Reuse backend logic. 4 No duplicate calculation logic. 5 No fake data to populate dashboards. 6 Never replace production data with mock data. 7 Never remove functionality without documenting impact. 8 Don't change unrelated modules. 9 Preserve permissions and data isolation. 10 No unnecessary migrations. 11 Filters/charts use real backend data. 12 Server-side pagination for large data. 13 Lazy-load inactive tabs. 14 Keep branding and nav conventions. 15 Existing Analytics URLs keep working or redirect. 16 A page isn't complete just because it renders. 17 Every button/filter/chart/export/nav works. 18 Don't compute missing historical metrics from assumptions. 19 Preserve audit logs and reporting permissions. 20 Never expose another department's/employee's data through drill-downs.

## 4. Target IA
Main Analytics: 1 Executive Intelligence, 2 Approval Analytics, 3 Task Analytics, 4 Information Analytics, 5 Meeting Analytics, 6 Ticket Analytics, 7 People & Departments, 8 SLA & Compliance, 9 Trends & Forecasts, 10 Data Quality. Admin Intelligence: 11 Admin Intelligence & AI Analytics (consolidates the nine existing Admin Insights pages: Summary, Utilisation Dashboard, Department-wise Raised, Approver-wise, Raiser-wise, Analytics, Workload, Reports & Alerts, AI Analytics — don't delete capabilities). Common reporting: 12 Report Centre.

## 5. Global design system
Existing ARS branding; enterprise SaaS; white/very light neutral background; navy/blue nav; professional type; consistent spacing; subtle borders; small-radius cards; restrained colour; consistent chart styling; minimal decoration.
Every page: A main nav (existing sidebar, Analytics group, active highlighted, collapsible, consistent icons). B page header (breadcrumb, module name, description, last refreshed timestamp, refresh, export, saved view). C filter toolbar (scope, period, date range, department, employee, module filters, Apply, Reset, Save View). D KPI section (consistent card: value, previous-period comparison, % change, trend indicator, definition tooltip, clickable drill-down). E content (charts, rankings, comparison tables, operational summaries, critical alerts). F register (search, filters, sort, pagination, column config, export, record navigation).

## 6. Common filter architecture (one reusable engine)
Scope (preserve exact meaning): Mine – My requests; Approvals – My approvals; Tasks – My tasks; Team – My team; Department – My department(s); Organisation – Whole organisation. Respect role visibility. My Team behaviour differs across modules today: standardise the reporting hierarchy while preserving access permissions; document intentional differences.
Periods: Today, Yesterday, Last 7/30/90 days, This month, Last month, This quarter, Previous quarter, This year, This financial year, Last financial year, Custom. IST. Custom max two years. Comparison: Previous period; Same period last year.
Additional filters (only where applicable): Department, Employee, HOD, Status, Priority, Category, Approval type, Ticket form, Assignee, Approver, Meeting type, Group by.
Behaviour: 1 no auto-run; 2 Apply runs; 3 Reset restores defaults; 4 active filter count; 5 readable selected-filter chips; 6 persist in URL; 7 back/forward; 8 saved views; 9 filters preserved into registers; 10 export respects filters.

## 7. Modules
### 01 Executive Intelligence (org-wide cockpit)
P1 Executive Overview — KPIs: total requests raised, requests completed, open requests, overdue requests, tasks created, tasks completed, open tasks, overdue tasks, information published, acknowledgement pending, completion rate. Charts: module-wise performance, monthly activity trends, created vs completed, department completion comparison, department overdue ranking. Critical attention panel: overdue approvals, overdue tasks, SLA breaches, pending MOM actions, pending acknowledgements, departments requiring attention. Department performance table: department, requests raised/completed/open/overdue, tasks created/completed/open/overdue, completion %.
P2 Department Comparison — ranking, completion rate, backlog, overdue %, workload distribution, period comparison, expandable employee details.
P3 Management Attention — operational priority register: module, record, department, owner, priority, ageing, due date, delay, current status, action; every row navigates to the original record.
P4 Executive Trends — monthly activity, module growth, completion trends, backlog trends, department comparisons. Configurable dashboard widgets; management users can save preferred widget layout.
### 02 Approval Analytics (5 tabs)
P1 Overview KPIs: raised, approved, rejected, withdrawn, open, waiting for approvers, approval completion rate, average turnaround, median turnaround, rework rate. Charts: approval funnel, raised vs decided trend, status distribution, approval type breakdown, department-wise performance.
P2 Response Times: average, median, decided within SLA, approaching SLA, breached SLA, paused response times, response time distribution, approval ageing; department-wise and step-wise comparisons.
P3 Where Requests Wait: current bottlenecks, outstanding tasks by step, average time at each step, waiting by department, heatmap Department × Approval Step, ageing distribution, longest waiting requests.
P4 Approver Performance table: approver, department, decisions, approved, rejected, sent back, pending, overdue, avg decision time, median decision time, SLA compliance. Charts: approver ranking, approver workload, decisions over time.
P5 Request Register (server-side paged): request ID, title, approval type, raised by, department, raised date, current status, current approver, current step, ageing, due date, closed date. Global search, sorting, pagination, export, record navigation. Remove the existing 500-row limit. Preserve existing approval filters, saved views and admin Reports & Alerts access.
### 03 Task Analytics (4 tabs)
P1 Overview KPIs: created, completed, open, overdue, due today, due in 7 days, completion rate, cancellation rate, reopened, blocked. Charts: status distribution, created vs completed trend, department-wise performance, priority distribution, task type distribution.
P2 Delivery Performance: completed by due date, completed late, avg days late, median completion time, 90th percentile completion time, due-date changes, reassignments, blocked duration; on-time trend, late trend, priority-wise, department-wise delivery. Never label on-time reliable when historical due-date/completion timestamps are unavailable.
P3 Workload & Capacity: employee matrix (employee, department, assigned, completed, open, overdue, due today, blocked, completion rate); department workload, top overdue assignees, highest open workload, task ageing, unassigned workload. Don't treat raw volume as productivity.
P4 Task Register: task ID, title, project, assignee, department, priority, status, created, due, completed, ageing, overdue duration. Filters, export, sorting, server paging.
### 04 Information Analytics (4 tabs)
P1 Overview KPIs: published, acknowledgements required, acknowledged, pending, ack rate, opened in ARS, active, expired. Charts: publishing trend, acknowledgement trend, lifecycle, by type, by sender.
P2 Acknowledgement Performance: ack rate, pending ageing, department ranking, employee ranking, lowest-ack records, time to acknowledge; pending-ack register.
P3 Notification Delivery: channel, sent, delivered, failed, delivery %, failure trend. Distinguish unavailable delivery confirmation from actual failures.
P4 Information Register: ID, title, type, sender, published date, recipients, acknowledged, pending, ack %, lifecycle status, expiry date; employee-wise ack drill-down. Don't invent ack-deadline compliance when deadlines are not stored.
### 05 Meeting Analytics (rebuild on common architecture; 4 tabs)
P1 Overview KPIs: scheduled, held, cancelled, MOM pending, MOM approved, avg duration, action items created, completed, overdue. Charts: monthly trend, by department, by type, status, action completion.
P2 Meeting Performance: started on time, ended on time, extended, avg extension, points shared in time, MOM submitted in time, MOM approval time; coordinator performance, type comparison, department performance.
P3 Attendance & Actions: attendance %, present vs absent, actions created/completed/awaiting confirmation/open/overdue; action ageing (not due, overdue ≤7d, 8–30d, >30d, done awaiting confirmation); employee action-owner register (person, department, open, overdue, waiting confirmation).
P4 Meeting Register: ID, title, type, coordinator, department, scheduled date, start, end, actual duration, attendance, MOM status, MOM approval time, action count, overdue actions; plus needs attention, most extended, meetings without MOM, pending MOM actions. Preserve meeting scope rules incl. Management group sees all meetings. Fix TD-017 midnight calculation without breaking history.
### 06 Ticket Analytics — keep v1.99.0 architecture; tabs Overview, Status by Department, Performance Analysis, Live Operations, Ticket Register (fields as v1.99). Preserve Apply filters, search, sorting, server paging, CSV/Excel export, drill-down. Resolve TD-057 (closed-ticket date attribution inconsistency between Ticket Dashboard and Analytics).
### 07 People & Departments (merge Employee + Department; 5 tabs)
P1 Workforce Overview KPIs: total employees, active, with assigned work, avg open workload, total overdue work, avg completion rate. Charts: department performance, workforce distribution, workload distribution, employee performance ranking.
P2 Employee Performance table: employee, department, requests raised, approval decisions, approvals waiting, approvals overdue, tasks assigned/completed/open/overdue, information published, acks pending, meeting actions, tickets assigned; comparison and period trends.
P3 Department Performance table: department, people, requests raised/open/overdue, avg turnaround, tasks created/completed/open/overdue/on time, information published, ack rate, pending actions, tickets open.
P4 Workload Distribution: department matrix, employee matrix, open vs completed, overdue distribution, assignee ranking, workload concentration.
P5 Employee Register: searchable list with department, designation, reporting manager, module-level performance. Group By: Employee, Department, HOD, Reporting manager. Current department for current workforce; keep historical attribution rules where applicable. No misleading productivity rankings from unweighted counts.
### 08 SLA & Compliance (4 tabs)
P1 Overview KPIs: overall compliance, within, approaching, breached, avg breach duration. P2 Module Compliance: approvals, tasks, tickets, meetings, information — only where SLA/deadline rules and timestamps exist. P3 SLA Trends: monthly compliance, breach trends, department/employee/module/priority comparisons. P4 Breach Register: reference ID, module, record, department, responsible person, due date, actual completion, breach duration, severity, status; drill to record. Distinguish working-time SLA from calendar-time.
### 09 Trends & Forecasts (3 tabs)
P1 Historical: 12/24/36 months where data exists; monthly activity, created vs completed, backlog trend, module performance, department trends. P2 Comparative: month/quarter/FY/department/module vs; absolute and % changes. P3 Forecasting: expected requests, task volume, completed work, backlog projection, department workload projection; documented method; show forecast period, history used, confidence indicator, assumptions, actual vs forecast. Not ML. Keep the 12-month straight-line forecast as baseline.
### 10 Data Quality Management (4 tabs)
Convert the existing 14 checks into an actionable module. P1 Overview: total, critical/high/medium/low, open, fixed, verified; charts: by module, severity, quality trend, department-wise. P2 Issue Register: issue ID, check name, module, record reference, department, severity, detected date, assigned person, status, resolution date; link to source record. P3 Assignment & Tracking: assign, reassign, comment, mark fixed, verify, reopen. P4 Quality History: issue history, correction history, user activity, recurring problems, department trends. Preserve all 14 checks; don't silently change definitions.

## 8. Admin Intelligence & AI Analytics
Admin Summary (open requests, overdue approvals, approved last 30 days, avg time to full approval; tables with search/paging/filters/drill-down). Utilisation Dashboard (requests raised, live approval types, approval rate, avg time to close, approval type performance, raised vs outcome). Department-wise Raised (raised, raisers, approved, rejected, open, approval rate, avg time to close, top approval types). Approver-wise (given, approved, rejected, changes requested, not needed, waiting, overdue, avg decision time, on-time). Raiser-wise (department-wise raisers, raised, outcomes, average per person, top raisers, open). Workload Management (waiting now, overdue, people with pending work, typical wait, ageing bands, median wait, oldest wait, bulk reassignment). AI Analytics retain: questions, active users, adoption, answered %, avg response time, conversations, tokens, est cost INR, company-data usage, model/provider breakdown, top users, usage heatmap, failed queries, daily limits; add department adoption, provider performance, failure categorisation, cost trends, usage thresholds. Don't mix AI system metrics with business metrics.

## 9. Report Centre
P1 Generate (module, report type, date range, department, employee, status, module filters). P2 Column Selection (select, reorder, group by, sort by, aggregation). P3 Preview (total, filters, columns, data preview, export options). P4 Saved Reports (save, edit, duplicate, delete with confirm, run again). P5 Scheduled Reports (daily, weekly, monthly, FY, custom). P6 Execution History (name, requested by, date, status, record count, format, download, error). Formats CSV, Excel, PDF. Preserve the existing 50,000-record background export and its permission checks; background processing for large reports.

## 10. Common drill-down engine (mandatory)
Every KPI, chart segment, bar, ranking, count opens the filtered register where record-level data exists, with exact contributing records, keeping department/employee/period context. Never a generic unfiltered register. Keep context chart → register → record.

## 11. Common KPI component
Title, value, previous-period comparison, % change, trend arrow, info tooltip, optional sparkline, click-to-drill. Green favourable, red adverse, amber warning, neutral informational. Define metric direction (rising is not automatically good). All metrics show definitions.

## 12. Common charts
Line, area, bar, horizontal bar, stacked bar, donut, funnel, heatmap, comparison, trend. Each: loading, empty, error, tooltip, legend, responsive, data-table alternative, drill-down where supported. No 3D/decoration.

## 13. Common data grid
Server paging; sizes 10/25/50/100; total count; global search; sorting; column visibility; resizing if stack supports; sticky header; export; empty state; loading skeleton; errors; row click navigation. Exports use applied filters. No loading thousands of rows to page locally.

## 14. Responsive
Desktop full toolbar, multi-column KPIs, side-by-side charts, wide tables. Tablet 2-col KPIs, responsive charts, collapsible toolbar. Mobile single-col KPIs, bottom-sheet filters, collapsible sections, horizontally scrollable charts, compact register cards, clear nav, no page horizontal overflow; not a scaled desktop.

## 15. Technical architecture
Inspect/document framework, routing, API structure, schema, analytics services, query logic, permission middleware, Ticket Analytics components, report/export logic. Shared: Analytics Shell (header, nav, filter toolbar, saved views, refresh state); shared components (KPI, charts, tables, drill-down, export, states); shared services (filter parsing, scope validation, period calc, metric calc, comparison calc, register queries, export). Module services: approval, task, information, meeting, ticket, workforce, SLA, trends, data quality, AI. One central Metric Dictionary; each metric: ID, description, formula, numerator, denominator, included, excluded, date basis, time basis, source, reliability, drill-down behaviour. No calculations copied into frontend components.

## 16. Data accuracy issues to investigate and resolve
1 My Team scope differences. 2 inconsistent comparison calculations. 3 calendar vs working time. 4 missing meeting metric dictionary definitions. 5 Admin Insights separate period definitions. 6 approval drill-down 500-row max. 7 TD-057. 8 TD-017. 9 historical due-date limits. 10 missing ack deadlines. 11 missing data-quality record links. 12 unused comparison filters. 13 current vs historical department attribution. 14 missing timestamps/incomplete data. Where unreliable show "Not enough historical data available." Never fabricate.

## 17. Performance
Lazy-load tabs; no duplicate API calls; server aggregation; server paging; cache suitable aggregates and invalidate on change; don't load all modules at once; debounced search; indexes where justified; large datasets; no slow large-table rendering. Keep current analytics rate limits and permission controls unless a documented change is approved.

## 18. Access control
Respect module permissions (employee own, manager team, HOD department, IT Admin/Super Admin org where authorised). Enforce server-side for KPI, chart, register, export, saved views, scheduled reports. Block URL tampering.

## 19. Acceptance criteria
1 common layout everywhere 2 all tabs work 3 filters apply 4 reset 5 saved views 6 KPIs match registers 7 real data in charts 8 drill-down keeps context 9 backend paging 10 sorting across pages 11 exports have correct filtered records 12 permissions enforced 13 mobile works 14 no horizontal overflow 15 no dead buttons 16 loading/empty states 17 browser navigation 18 existing routes compatible 19 no lost functionality 20 no unsupported metric shown as reliable.

## 20. Testing
Functional (nav, filters, periods, comparison, KPI, chart calc, drill-down, search, sort, paging, exports, saved views). Data tests vs DB queries and registers (numerator, denominator, exclusions, date basis, TZ, scope, dept attribution). Permission tests as Employee, Manager, HOD, IT Admin, Super Admin. Responsive 1920, 1440, 1024, 768, 390. Regression: existing URLs, Ticket Analytics, Approval Analytics filters, existing reports, permissions, other modules unaffected.

## 21. Execution order (no uncontrolled one-shot rewrite)
Stage 1 audit (source, screens, APIs, metric definitions, reusable Ticket Analytics components, existing bugs). Stage 2 shared foundation (shell, nav, filter toolbar, KPI, charts, grid, drill-down, saved views). Stage 3 core: Executive, Approval, Task, Information, Meeting, Ticket enhancement. Stage 4 People & Departments, SLA & Compliance. Stage 5 Trends & Forecasts, Data Quality. Stage 6 Admin Intelligence (Summary, Utilisation, Department-wise, Approver-wise, Raiser-wise, Workload, AI). Stage 7 Report Centre, scheduled reports, export history. Stage 8 final QA (data validation, permissions, performance, responsive, regression).

## 22. Deliverables
Before development: 1 existing architecture audit 2 current-to-new page mapping 3 module-wise feature mapping 4 reusable component architecture 5 metric dictionary gap report 6 backend/API dependency report 7 database dependency report 8 UI implementation plan 9 testing plan. During: completed modules, pending modules, known issues, API dependencies, data limitations, regression results. At completion: redesigned pages, reusable components, API changes, DB changes, metric documentation, permission results, responsive results, functional results, outstanding issues, deployment and rollback instructions.

FINAL: unified enterprise BI platform; visually consistent, analytically specialised. Executive serves management; operational dashboards serve managers/HODs; registers serve employees/owners; Admin Intelligence serves IT admins; Report Centre serves authorised reporting users. Use Ticket Analytics v1.99.0 as the technical foundation, preserve all functionality. Implement, integrate, test, validate against real data. First complete the architecture audit and present the implementation plan, then proceed phase by phase without breaking production.
