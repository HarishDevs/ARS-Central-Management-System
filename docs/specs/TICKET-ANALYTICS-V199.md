# Owner's brief (1 Dec 2026), verbatim: ARS CMS – Ticket Analytics Dashboard Redesign & Implementation

Mockups the owner attached (visual reference only; the right-hand "Build plan / Key improvements / Redesign highlights" panels are NOT UI): mockup-99.webp … mockup-105.webp in this folder.

---

ARS CMS – Ticket Analytics Dashboard Redesign & Implementation
Master Development Prompt | Production Implementation

Your task is to redesign and optimise the existing ARS CMS Ticket Analytics Dashboard without breaking existing functionality, business logic, permissions, calculations or integrations.
This is not a new dashboard development. It is a structured redesign and enhancement of the existing Ticket Analytics module.
The objective is to deliver a modern, responsive, filter-driven analytics dashboard with consolidated tables, improved navigation, pagination, accurate metrics and consistent behaviour across desktop, tablet and mobile.

## 1. FIRST: UNDERSTAND THE EXISTING APPLICATION
Before writing or modifying code: inspect the entire existing Ticket Analytics implementation; identify the frontend framework and component structure, backend APIs/endpoints, database tables and relationships, ticket status definitions, categories and forms, target date and required date logic, completion and closure timestamps, auto-closure, reopening, priority definitions, department and employee relationships, reporting hierarchy, coordinator permissions, existing analytics calculation functions; reusable components and design-system elements; duplicate API requests, unnecessary queries, frontend bottlenecks; check the current version and existing changes.

Critical instructions:
* Do not replace existing working business logic unnecessarily.
* Do not introduce duplicate APIs if existing APIs can be extended.
* Do not create mock data for production dashboard calculations.
* Do not hardcode departments, employees, categories, forms or ticket statuses.
* Do not change database structures without establishing a genuine requirement.
* Do not remove any existing analytics capability.
* Do not modify the Coordinator Board as part of this analytics-only implementation.
* Maintain backward compatibility wherever possible.
Prepare an implementation map before modifying files.

## 2. NEW DASHBOARD INFORMATION ARCHITECTURE
Reorganise the existing 11 analytical sections into five navigable categories, tab-based or segmented navigation.

### Category 1: OVERVIEW (management-level summary)
A. KPI cards: Tickets Raised, Completed by IT, Open Now, Reopened — main value, previous-period comparison, percentage or absolute difference, positive/negative indicator, short description. Preserve existing calculation rules.
B. Speed & Satisfaction: three compact cards — Average First Response, Average Resolution Time, Average Rating with total ratings received.
C. Open Tickets by Status: New, Assigned, In Progress, Awaiting Confirmation, Reopened — donut chart or compact visual distribution.
D. Assignees Overview: top five assignees by workload; columns Assignee, Open, Overdue, Awaiting Confirmation; View All → complete assignee table.
E. Twelve-Month Trend: responsive chart of Raised, Completed by IT, Auto Closed; monthly, last 12 months, dynamic, tooltips, legend, responsive.
F. Status by Department – Summary: Department, Total, On Time, Delay, Overdue, Not Due; View Details → complete target-compliance table.
G. Overdue Now: top 20 currently overdue tickets; Ticket Number, Title, Category, Priority, Assignee, Target Date, Ageing (Days); View All → every matching overdue ticket via the paginated ticket table.

## 3. CATEGORY 2: STATUS BY DEPARTMENT
Replace the multiple form-wise tables (IT Software – All Forms, Access Request, Software Issue, Laptop/Desktop Issue, Housekeeping) with ONE reusable target-compliance table.
Filters: Ticket Type, Category, Ticket Form, Department, Priority, Date Range, Group By.
Group By: Department, Category, Ticket Form, Requester, Priority, Assignee.
Columns: Group Name, Total, On Time, Delay, Overdue, Not Due — header changes with Group By.
Calculation rules (existing): Due = Target Date if available, otherwise end of Required Date. On Time = completed by IT on or before due, or no due date. Delay = completed by IT after due. Overdue = not completed and due passed. Not Due = not completed and due not passed, or no due date. Do not count a ticket as completed only because it has been closed. Completed by IT but awaiting requester confirmation counts as completed by IT.

## 4. CATEGORY 3: PERFORMANCE ANALYSIS
Replace the four tables (By Category, By Ticket Form, By Requester's Department, By Priority) with ONE dynamic analysis table.
"Analyse By": Category, Ticket Form, Requester's Department, Priority, Assignee.
Columns (preserve all): Group Name, Raised, Open, Completed by IT, Closed, Auto Closed, Reopened, First Response, Resolution, Rating.
Requirements: one table, dynamic grouping and aggregation, column sorting, pagination, search, correct total aggregation, export filtered data, no duplicate calculations. Averages from underlying records (never average averages without weighting). Ratings from actual rating count and values.

## 5. CATEGORY 4: LIVE OPERATIONS (current state, independent of the period filter)
A. Open Tickets by Status — status-wise current counts.
B. Assignees — complete table: Assignee, Open, Overdue, Awaiting Confirmation; sorted by workload; top 25 initially; pagination; include unassigned; clicking counts opens the filtered ticket list.
C. Overdue Tickets register: Ticket Number, Title, Category, Ticket Form, Priority, Requester, Department, Assignee, Target Date, Ageing Days; all matching; default page size 10; 10/25/50/100; search, sorting, pagination, export; number/title opens the ticket. Do not restrict to 20 (Overview keeps top 20).

## 6. CATEGORY 5: TICKET REGISTER
Reached through View All actions and drill-downs. Reuse the existing ticket listing and permission architecture wherever possible.
Columns: Ticket Number, Title, Category, Ticket Form, Priority, Requester, Requester's Department, Assignee, Status, Raised Date, Target Date, Completed Date, Closed Date.
Filters: Date Range, Ticket Type, Category, Form, Department, Priority, Assignee, Status.
Server-side pagination, search, sorting, export, correct permissions, preserve filters when navigating back, clicking opens the existing ticket detail page.

## 7. GLOBAL FILTER ENGINE
One central filter mechanism (no independent filter states per component). Prominent filter bar at top: Scope, Period, Type, Category, Group By, Reset, Apply. Priority may be an additional filter.
Scope (preserve existing logic): Everyone (every ticket); Team (raised by or assigned to anyone below the user in the reporting hierarchy, all levels); Department (tickets of departments the user heads); Me (raised by or assigned to the user). Coordinators also see every ticket of the forms they coordinate. Never weaken access controls.
Period: default Current Calendar Month. Options: This Month, Previous Month, Last 7 Days, Last 30 Days, Last 90 Days, This Quarter, This Year, Custom (From/To). Defaults computed dynamically; never hardcode a month.
Type and Category populate dynamically from configured forms and categories. Type change → update categories, dependent forms, refresh. Category change → update forms, refresh. Multi-select only if consistent with existing conventions.
Group By changes grouping/aggregation without duplicating the API or rendering another table.
Apply: validate date range → normalised filter object → send to backend → retrieve → update all components → reset pagination to page 1 → show active filters → clear Reset. Shared filter state. Avoid an API request per individual selection in an Apply workflow.

## 8. PERIOD METRICS VS CURRENT-POSITION METRICS
Period-based: Tickets Raised, Completed by IT, Closed, Auto Closed, Reopened, First Response, Resolution, Rating, monthly trends, target-compliance reporting.
Current-position (not restricted to the period): Open Now, Open Tickets by Status, Assignee open workload, Current Overdue, Awaiting Confirmation, Current Ageing.
Each follows its existing definition. Labels such as "Raised During Selected Period", "Current Position", "Current Overdue". Do not mix.

## 9. METRIC CALCULATION AND DATA ACCURACY
The existing "How these are worked out" documentation is the source of truth. Preserve terminology, formulas, inclusions, exclusions and reliability qualifications.
1. Requests and individual approval tasks must not be mixed. 2. Pending must not automatically be overdue. 3. Calendar ageing and working-hour response/resolution calculations remain separate. 4. Working-hour calculations respect configured business hours and pause periods. 5. Reopened events are not additional tickets. 6. Auto Closed distinguished from manually closed. 7. Completed by IT and Closed remain separate. 8. Completion timestamps for completion performance. 9. Actual closure timestamps for closed reporting. 10. Correct historical date field per metric. 11. Department attribution per the documented definition. 12. Missing data never becomes fabricated zero or on-time results. 13. N/A where reliable calculation is not possible. 14. No SLA compliance claims without sufficient timestamps.
Previous-period comparison: an equally long preceding period. Do not silently change formulas. Document limitations rather than inventing approximations.

## 10. TABLE DESIGN SYSTEM AND PAGINATION
Common table component: sorting, search, pagination, page size selector, row count, filtered count, loading/empty/error states, export, responsive.
Default 10 per page; options 10/25/50/100; First, Previous, page numbers, Next, Last.
Server-side pagination for large registers; server-side sort/filter where needed; client-side for small aggregated sets; preserve page size; reset page on filter change; never load every ticket to paginate; totals represent the whole filtered set. Do not paginate small summary tables unnecessarily.

## 11. UI/UX DESIGN REQUIREMENTS
Existing ARS CMS branding; premium enterprise SaaS; clean blue-and-white; clear typography and hierarchy; compact but readable; consistent radius/spacing; subtle borders/shadows; restrained colour; consistent icons; smooth transitions; clear interactive states. Avoid excessive whitespace, overcrowding, decorative graphics, too many visible tables, excessive colour, oversized KPI cards, unnecessary animation.
Desktop: use width; four KPI cards per row; balanced 2–3 column grids; readable tables; filters visible near top; sticky table headers where appropriate.
Tablet: adaptive cards, two-column KPIs, wrapping filters, usable tables.
Mobile: single column; compact KPI cards; filters in a drawer or collapsible panel; no page-level horizontal overflow; tables as compact rows/cards or controlled horizontal scroll; do not drop essential columns; follow existing mobile navigation conventions.

## 12. INTERACTION AND DRILL-DOWN
Clicking a count opens the corresponding ticket list where meaningful: Open Now → open; Overdue → overdue; Awaiting Confirmation; Reopened; Assignee open count → that assignee's open tickets; Department total; Category total. Preserve scope, date range and filters. Use the existing ticket detail route. Don't make decorative cards clickable.

## 13. BACKEND AND DATABASE OPTIMISATION
Reuse relationships; no N+1; database aggregation for large sets; parameterised queries; validate filters server-side; enforce permission/scope server-side; server-side pagination for detailed lists; avoid duplicate aggregation requests; reuse aggregation services; indexes only after reviewing real query patterns/plans. A consolidated summary endpoint is fine, but not one huge response retrieving every ticket; separate summary, aggregation and register data. Cache only where freshness and permissions hold.

## 14. PERFORMANCE
Progressive load: summary first, then charts/aggregates, detailed records on request; no duplicate calls; loading skeletons; avoid re-renders; debounce search; cancel obsolete requests; prevent races on rapid filter changes. Never trade accuracy for speed.

## 15. TESTING
A. Functional: all filters, date range, custom range, type, category, group by, priority, reset, sort, search, pagination, export, drill-down.
B. Calculation: Raised, Completed by IT, Closed, Auto Closed, Open, Awaiting Confirmation, Reopened, On Time, Delay, Overdue, Not Due, First Response, Resolution, Rating, 12-month trends — compare with the existing dashboard and the database.
C. Permission: Everyone, Team, Department, Me, coordinator form access; users cannot reach data outside permissions by altering frontend filters or API parameters.
D. Responsive: desktop, tablet, mobile, narrow mobile, long department names, large datasets, empty datasets.
E. Regression: ticket creation, updates, assignment, completion, requester confirmation, closure, auto closure, reopening, notifications, ticket detail pages, analytics permissions.

## 16. IMPLEMENTATION SEQUENCE
Phase 1 audit (implementation map, reusable components, limitations, file-level change list) → Phase 2 UI structure → Phase 3 filter engine → Phase 4 table consolidation → Phase 5 charts and interactions → Phase 6 QA and optimisation.

## 17. VERSION CONTROL AND RELEASE SAFETY
Check branch and working tree; preserve uncommitted work; feature branch if workflow permits; don't overwrite unrelated files. After: review diff, remove unused code only after verifying dependencies, lint, typecheck, tests, production build, fix regressions, deployment summary. No production deploy without explicit approval.

## 18. FINAL ACCEPTANCE CRITERIA
1. The 11 original sections preserved in the new architecture. 2. Five-category navigation works. 3. Overview presents the essential KPIs. 4. Status by Department uses one dynamic table. 5. Performance Analysis uses one configurable table instead of four. 6. Group By regroups correctly. 7. Global filters update all applicable sections. 8. Current-position metrics independent of the period. 9. Calculations preserve documented definitions. 10. Detailed tables support pagination, search, sorting. 11. Overdue Now top-20 with access to the full register. 12. Drill-downs work. 13. Scope and coordinator permissions secure. 14. Desktop, tablet, mobile usable. 15. No ticket functionality broken. 16. Production build and regression tests pass.

## 19. REQUIRED COMPLETION REPORT
1 summary; 2 architecture; 3 components created/reused; 4 files; 5 APIs; 6 DB changes; 7 filters; 8 pagination; 9 metric validation; 10 permission validation; 11 responsive results; 12 performance; 13 known limitations; 14 remaining tasks; 15 deployment procedure. Explain every incomplete requirement. Do not report a feature complete merely because its UI exists.

FINAL: work on the existing ARS CMS application, not a standalone prototype. Inspect first, implementation map, then implement incrementally, preserving functionality and business rules.
