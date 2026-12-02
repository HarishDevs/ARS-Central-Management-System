# v1.108.0: Report Centre (Stage 7 of the Analytics redesign, optional migration M2)

**Inputs:** the owner's brief (`analytics-redesign/OWNER-SPEC-analytics-redesign.md` §9 "Report Centre", P1–P6), the Stage 1 audit and plan (`analytics-redesign/STAGE1-AUDIT-AND-PLAN.md` §2 redirect table "12 Report Centre", §3 "12 Report Centre", §6 "Report Centre", §7 M2, §8 "v1.108.0", Q5), the shared foundation (`ANALYTICS-FOUNDATION-V1101.md`) and the v1.102–v1.106 modules. Built in parallel with v1.107.0 (Admin Intelligence & AI); decisions D-620..D-628, tech debt TD-107..TD-110.

## What it is

| Part | Where | What |
|---|---|---|
| Address | `app/users/analytics/reports/page.tsx`, `features/analytics/reports/ReportCentre.tsx`, `links.ts` | one Report Centre, `/users/analytics/reports?tab=generate|saved|scheduled|history`, on the Analytics shell (breadcrumb Home › Analytics › Report Centre); `canUseReports` (IT, Super Admin) as before; page key `admin.reports` |
| Generate | `features/analytics/reports/GenerateTab.tsx`, `ColumnPicker.tsx` | 1 pick (catalogue grouped by module) → 2 filters (scope, period, dates, type / department, or the register's module filters) → 3 columns (tick, move, Group by, aggregation) → 4 preview (rows, scope, period, columns, first 200 rows, sort) with CSV / Excel / PDF, background export, save (or update in edit mode) and schedule |
| Column choice | `server/reports/shape.ts` | pure: `cols` (keys in order), `group`, `agg` (count / sum / avg / min / max; sum leaves percentages out), `sortBy` / `dir`, applied in `runReport` to the report's own rows, so screen, downloads, background exports, schedules and saved reports agree |
| Register reports | `server/reports/register-reports.ts` | 11 keys, each calling its module's exporter (same loader, columns, cells, scope resolution, module gate) |
| Row cap | `server/reports/row-cap.ts`, `server/analytics/core/row-limit.ts` | the module exporters read the report's cap (5,000; 50,000 in a background CSV / Excel export); the direct Analytics export keeps 5,000 |
| Query cleaning | `server/reports/run.ts` `cleanQuery` | keeps every module spec parameter (code and text rules) and `cols` / `group` / `agg`; `prepareReport` checks a register report's module gate with the person's modules read at run time |
| Module filters | `server/reports/filters.ts` | the fields of a register's own spec (choice lists, department, person, search) |
| Saved | `listReportViews`, `ownView`, `updateView`, `duplicateView` (`analytics-views.repository.ts`); `updateReportViewAction`, `duplicateReportViewAction`; `DeleteViewButton` asks first | saved reports are `analytics_views` rows (target = report key), as since v1.6.0 |
| Scheduled | `schedule-time.ts` (QUARTERLY, YEARLY, `monthOfYear`), `schedules.ts`, `ScheduleForm`; migration M2 | Daily, Weekly, Monthly, Quarterly (April / July / October / January), Financial year (month and day, default 1 April); alerts on the same tab |
| History | `server/reports/history.ts` | one UNION ALL over `audit_logs` (direct downloads), `export_jobs`, `report_runs`; own only; paged |
| Navigation | `features/shell/users-nav.ts`, `nav-icons.tsx`, `server/authorization/pages.ts`; redirects in `app/users/reports/**`, `app/admin/insights/reports/**` | sidebar Analytics → Report Centre (people who may use reports); old addresses 308 with parameters |

## Decisions
- **D-620** One Report Centre at `/users/analytics/reports` (the plan's address), in the users space under Analytics so the sidebar and Classic view's Analytics menu stay and the breadcrumb leads back (the v1.101.1 failure, D-543). Four tabs as plain links. Audience unchanged: `canUseReports` (IT Admin, Super Admin, Reports feature on); downloads and schedules keep Can export and the scheduled-reports switch. Alerts live on the Scheduled tab (nothing removed). Catalogue headings via `group`.
- **D-621** The background export's row cap (`rowCap`, 50,000 for CSV / Excel, 5,000 for PDF since v1.7.0) moved to its own file and is read by the module exporters through `exportRowLimit()`; with no cap set (the shared Analytics export route) it is the same 5,000 as before.
- **D-622** Column choice in the query (`cols`, `group`, `agg`), stored in `query_json` of saved reports, schedules and export jobs (no migration). Shaping only picks, orders, groups or totals the report's own rows; a grouped total over a cut list is flagged. The column sort (`sortBy` / `dir`, D-351) is now applied in `runReport`, so a download is ordered as the screen.
- **D-623** Catalogue keys for the v1.102–v1.106 registers call each module's own exporter (never a second calculation); the module's gate (`exporter.allowed`: has the module; Data Quality IT only) is checked whenever the report is offered or run, with the modules read at run time. Existing keys (including the v1.9 task / information reports and `ticket_register`) unchanged.
- **D-624** `cleanQuery` keeps every parameter a module spec knows (codes ≤ 40 plain characters; text ≤ 100, no control characters or angle brackets) and the column choice; each module re-validates its values through its spec when the report runs. Generate shows a register's choice lists, department, person and search fields from its spec.
- **D-625** Q5 default: QUARTERLY (day 1–28 of April, July, October, January) and YEARLY ("Financial year": month and day, default 1 April); no "custom". Migration M2 appends the ENUM values and adds `month_of_year` (backward compatible; recovery in the file).
- **D-626** `/users/reports`, `/users/reports/<key>`, `/admin/insights/reports`, `/admin/insights/reports/<key>` answer 308 to the Report Centre with every parameter (a key becomes `report=<key>&tab=generate`), after the same `canUseReports` check. Notification and email links point at the Report Centre (History for exports, Scheduled for schedules and alerts, Generate for a report).
- **D-627** History = one query over the three existing records of a run (direct downloads in the audit log, background exports, scheduled runs), the person's own only, newest first, paged; a background export downloads while kept.
- **D-628** Saved reports: Edit (Generate in edit mode → Update saved report: name, filters, columns), Duplicate (private copy "… (copy)"), Delete asks first (the app's confirm dialog, for every saved view), Run again. Owner-only changes, checked on the server.

## Acceptance (plan §8 v1.108.0) and evidence

| Criterion | Evidence |
|---|---|
| 50,000-row background export and its permissions unchanged | integration `v1108-report-centre` (cap 5,000 by default, 50,000 inside the background run; a user without Reports refused); `v1103-ticket-analytics`, `reports`, `v170-bc`, `v1576-job-states` unchanged and green |
| A scheduled report runs with the owner's permissions at run time | integration: the delivered file follows the owner's reporting line when it runs (a person moved out disappears); a run after the owner loses IT is SKIPPED, nothing sent |
| My team = the whole reporting line, server-side | integration: report run and background export, two levels down, never the outsider or the bin; forged scope and module filters can't widen |
| Register reports = module figures | integration: all 11 keys give exactly their exporter's columns and rows |
| Delete asks for confirmation | e2e `v1108-report-centre` (Cancel keeps it, Delete removes it) |
| `/users/reports` redirects | e2e (four old addresses, filters kept); unit (`legacyReportHref`) |
| Navigation with a way back | e2e (sidebar entry → Report Centre → breadcrumb Analytics); a requester: no entry, 404 |
| Saved views and existing exports keep working | integration (existing keys unchanged, saved-report actions); e2e |
| WCAG 2.2 AA, 390 px | e2e axe on every tab at 1440 and 390 once motion settled; no sideways page scroll |

## Not changed
Who may use reports; Can export; rate limits (20 downloads a minute, 3 queued exports); the 5,000 / 50,000 caps; the audit entries; the existing report keys, saved views and schedules; the Analytics module pages and their exports.
