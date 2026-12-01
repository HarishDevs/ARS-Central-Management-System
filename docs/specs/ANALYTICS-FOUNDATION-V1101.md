# v1.101.0: the shared Analytics foundation (Stage 2 of the Analytics redesign)

**Inputs** (kept in `docs/specs/analytics-redesign/`): the owner's brief "ARS CMS – Complete Analytics Redesign" (`OWNER-SPEC-analytics-redesign.md`, 1 Dec 2026, with two mockups that are visual inspiration only: their sample numbers are never used), and the Stage 1 audit and plan (`STAGE1-AUDIT-AND-PLAN.md`). This release builds exactly the audit's **"v1.101.0: Shared foundation"** section, the §11 bug 1 fix it assigns to v1.101.0, and the owner's decision on "My team" (D-538). Decisions D-532..D-542.

## What it is

| Part | Where | What |
|---|---|---|
| Module registry | `server/analytics/core/registry.ts` | Ten modules (executive, approvals, tasks, information, meetings, tickets, people, sla, trends, quality), each backed by Analytics Center boards; `modulesFor(boardsFor(…))` decides what a person sees |
| Module addresses | `app/users/analytics/[module]/page.tsx`, `app/admin/insights/analytics/[module]/page.tsx` | `/users/analytics/<module>` and the Admin mirror; an unknown module is a 404 |
| Legacy redirects | `server/analytics/core/legacy.ts`, `app/users/analytics/page.tsx`, `app/admin/insights/analytics/page.tsx` | `/users/analytics?board=<key>&…` → `/users/analytics/<module>?…` (every other parameter kept; employees / departments → people `?tab=`); approval filters without a board → approvals; nothing → executive; the default DASHBOARD view still opens on a bare `/users/analytics` |
| Filter engine | `server/analytics/core/query.ts` | `parseAnalyticsQuery(raw, spec)`: one whitelist per module (ids, enums, text, page, size, dir); `periodInput` with the module's default period; `moduleHref` |
| Context | `server/analytics/core/context.ts` | `analyticsContext(viewer, raw, spec, now)`: scope from `resolveScope` (never the address), period and comparison, the validated query |
| Register | `server/analytics/core/register.ts` | `loadPagedRegister(fetch, page, size)`: count + one page; a page past the end shows the last page |
| Paging | `server/analytics/core/paging.ts` | moved from `server/tickets/paging.ts` (re-exported there) |
| Team | `server/analytics/core/team.ts`, `server/analytics/scope.ts` | "My team" = the viewer and everyone below them, all levels, cycle-safe; offered to everyone (own records with nobody below); `scope.teamIds` used by approvals, tasks, information, people, tickets and meetings (D-538) |
| Saved views | `server/analytics/core/views.ts`, `app/users/report-actions.ts`, `features/analytics/shell/SavedViewMenu.tsx` | `analytics_views` target `analytics_<module>` (Approvals keeps `DASHBOARD`); only the module's own parameters are saved; default view per module; every module has the menu (audit bug 11) |
| Export | `server/analytics/core/export.ts`, `app/api/analytics/[module]/export/route.ts`, `server/analytics/modules/exporters.ts` | one gate for every module export (area, feature, module, Can export, 20 a minute, server scope, 5,000 rows, audit); `/api/analytics/tickets/export` is the same handler |
| Dictionary v2 | `server/analytics/dictionary/index.ts`, `docs/ANALYTICS_METRIC_DICTIONARY.md` | the 91 metrics with module, direction, time basis, date basis, numerator / denominator, drill-down, since; age-bucket schemes documented (bug 7); `t_effort` text corrected (bug 4) |
| Shell | `features/analytics/shell/*` | `AnalyticsShell` (breadcrumb, header, actions, As of · Refresh), `FilterToolbar` (Apply / Reset, dependent fields, phone bottom sheet), `FilterChips`, `ModuleTabs`, `ExportMenu`, `SavedViewMenu` |
| KPI | `features/analytics/kpi/KpiTile.tsx` | value, change vs the previous period, colour by the metric's direction, definition tip, drill link |
| Charts | `features/analytics/charts/Composition.tsx` (Donut, GroupedBars, StackedRows), `features/analytics/Charts.tsx` (LineChart, BarList, StackedBar, Heatmap), `charts/ChartFrame.tsx` | one chart set; ChartFrame = title, info, action and ready / empty / error / not-enough-history |
| Grid | `features/analytics/grid/DataGrid.tsx`, `Pager.tsx`, `ServerRegister.tsx`, `sort-values.ts` | client table (small aggregated sets; `minWidth="auto"` sizes by columns), server-paged register, pager |
| States | `features/analytics/states/States.tsx` | Empty, Unavailable, Not enough historical data, Error, Loading skeleton |
| Sidebar | `features/shell/users-nav.ts` | Analytics is a collapsible group, one item per module the person may open, plus Report Centre (`/users/reports`) for people who run reports |
| Ticket Analytics | `features/analytics/modules/tickets/TicketAnalytics.tsx`, `server/analytics/modules/tickets/{spec,data,export}.ts` | the first module on the shell; same tabs, figures, drill-downs, registers and exports as v1.99.0 |

## Acceptance (from the audit) and evidence

| Criterion | Evidence |
|---|---|
| Every old `?board=` URL and saved view resolves | `tests/analytics/v1101-foundation.test.ts` (every board × filters, users and admin); e2e `v1101-analytics-foundation.spec.ts` "old Analytics addresses redirect" |
| The v1.99.0 integration test passes unchanged | `tests/integration/v199-ticket-analytics.int.test.ts` (not edited) |
| Ticket numbers identical | `tests/integration/v1101-ticket-parity.int.test.ts`: golden recorded on the untouched v1.99.0 code (11 addresses × 5 viewers, every tab, register view and choice list), compared exactly; `tests/analytics/ticket-query-parity.test.ts`: the shared parser = v1.99.0's parser on 2,000 addresses |
| Shell at 1920 / 1440 / 1024 / 768 / 390, no page overflow | e2e "no sideways page scroll" |
| Apply / Reset / chips / Back-Forward | e2e "filters: Apply, chips…" |
| Deleted tasks excluded | `tests/integration/v1101-analytics-foundation.int.test.ts` (bug 2) |
| My team (owner, D-538) | the same integration file: two-level tree, mid-level subtree, leaf = own data, URL tampering, export route called directly |
| Meeting ageing table at 1440 (bug 1) | e2e "Meeting analytics: the action-age table keeps its count column" |

## Unchanged on purpose
The other boards (Executive, Approvals, Tasks, Information, Meetings, People, SLA, Trends, Quality) still render through `CenterScreen` / `AnalyticsScreen` behind their module addresses (TD-071); rate limits (40 page loads, 20 exports a minute); Can export; the `ANALYTICS_EXPORTED` audit entries; the report catalogue; the Admin Insights pages; every figure's definition (except "My team", D-538). No migration.
