# v1.103.0: Information Analytics (4 tabs), Meeting Analytics (4 tabs) and Ticket Analytics enhancements (Stage 3, part 2 of the Analytics redesign)

**Inputs:** the owner's brief (`analytics-redesign/OWNER-SPEC-analytics-redesign.md` §7 "04 Information Analytics", "05 Meeting Analytics", "06 Ticket Analytics", §16 items 4, 7, 8, 10), the Stage 1 audit and plan (`analytics-redesign/STAGE1-AUDIT-AND-PLAN.md` §3 04 / 05 / 06, §8 "v1.103.0", §10 Q2, §11 bugs 8 and 9), the shared foundation (`ANALYTICS-FOUNDATION-V1101.md`) and the v1.102 pattern (`APPROVAL-TASK-ANALYTICS-V1102.md`). Mockups are visual inspiration only. Decisions D-558..D-567. **No migration.**

## What it is

| Part | Where | What |
|---|---|---|
| Information address | `server/analytics/modules/information/spec.ts` | tabs `overview`, `ack`, `delivery`, `register`; filters `itype`, `sender`, `dept` (sender's department, 0 = none), `ackreq`, `state`; register lists `list` (items / recipients / deliveries) with `view`, `rview`, `basis` (sent / received), `info`, `rdept`, `rperson`, `age`, `dview`, `channel`, `q`, `sort`, `dir`, `page`, `size` |
| Information loaders and SQL | `server/analytics/modules/information/data.ts`, `lib/db/repositories/analytics-information.repository.ts` | one loader per tab; every figure has a register condition of its own (KPI = register total); recipients by the recipient's scope, records by the sender's (D-559) |
| Information page | `features/analytics/modules/information/InformationAnalytics.tsx` | Overview (published, needing acknowledgement, acknowledged, pending, ack rate, opened in ARS, active, expired; trends, lifecycle, by type, by sender), Acknowledgement Performance (ack rate, time to acknowledge, pending ageing, department and employee ranking, lowest-ack records, pending register), Notification Delivery (per channel sent / delivered / delivery % / failed / skipped / queued; failure trend; email "Delivery confirmation not available"), Information Register (records, the employee-wise recipients list, notices) |
| Meeting address | `server/analytics/modules/meetings/spec.ts` | tabs `overview`, `performance`, `actions`, `register`; `mscope=all` (Management group, re-checked on the server), `mtype`, `dept`, `coord`, `mstatus`, `tick`; register `list` (meetings / actions / owners), `view`, `aview`, `owner`, `q`, `sort`, `dir`, `page`, `size` |
| Meeting loaders and SQL | `server/analytics/modules/meetings/data.ts`, `lib/db/repositories/analytics-meetings.repository.ts`, `server/analytics/modules/meetings/scope.ts` (unchanged) | one per-meeting SQL row feeds the figures and the register (audit bug 9: nothing is worked out in the UI); action items: period lists and "now" (the latest carried copy) |
| Meeting page | `features/analytics/modules/meetings/MeetingAnalytics.tsx` (`MeetingBoard.tsx` removed) | Overview (scheduled, held, cancelled, MOM pending, MOM approved, average length, action items created / completed / overdue; 12 months, status, department, type, action completion), Meeting Performance (Coordinator's ticks, extended, average extension, MOM and points approval time; Coordinator / type / department tables), Attendance & Actions (attendance, present / absent, actions, the five ageing buckets, the action-owner register on server pages), Meeting Register (11 meeting views incl. needs attention, most extended, without MOM; action items; owners) |
| TD-017 | `server/meetings/rules.ts` `timingProblem` | an extended meeting's end time (HH:MM) not after the start on the meeting day means the next India day, as long as the meeting then lasts at most 12 hours; otherwise refused as before. Only the end rolls over. Stored DATETIMEs were already right: no backfill, no migration (D-561) |
| Ticket enhancements | `server/analytics/modules/tickets/*`, `server/tickets/{analytics-board,status-summary}.ts`, `lib/db/repositories/ticket-analytics.repository.ts`, `features/analytics/modules/tickets/TicketAnalytics.tsx` | TD-057: "Completed by IT" labelled "By the IT completion date"; new KPI **Closed (by closing date)** with its register view `closed` (D-564). TD-058: Overdue now = the Target date, else the end of the Required date (`ticketOverdueNow`), in the Overview, Live Operations, Assignees (now) and the overdue register (D-565) |
| Background export | `server/reports/analytics-reports.ts`, `server/reports/{catalogue,run}.ts` | report `ticket_register` (the Analytics register with its filters, view, search and sort; up to 50,000 rows; IT only, like every report). Over 5,000 rows the Ticket register offers it to IT (D-566; audit bug 8) |
| Exports | `server/analytics/modules/{information,meetings}/export.ts`, `exporters.ts` | the shared gate (D-541): information `register`, `recipients`, `deliveries`, `employees`; meetings `register`, `actions`, `owners` |
| Dictionary | `server/analytics/dictionary/{information,meetings,tickets}.ts` | 16 + 23 + 1 new entries (150 in all), each with direction, time basis and drill |
| Routing | `features/analytics/AnalyticsScreen.tsx`, `CenterScreen.tsx` | `information` → InformationAnalytics, `meetings` → MeetingAnalytics (TD-071 retired for both); the old `?board=information|meetings` addresses redirect as before |

## Acceptance (plan §8 v1.103.0) and evidence

| Criterion | Evidence |
|---|---|
| Meeting dictionary entries exist | `server/analytics/dictionary/meetings.ts` (23 `m_*`); `tests/analytics/v1103-meetings.test.ts`; `semantics.test.ts` (every key in the generated document) |
| 23:30–00:15 saves and shows 45 minutes; old rows unchanged | `tests/meetings/meeting-rules.test.ts` (45 min; 12.5 h refused; 690 min accepted); `tests/integration/v1103-meeting-analytics.int.test.ts` (stored times unchanged after loading) |
| Email delivery reads "confirmation not available" | `tests/integration/v1103-information-analytics.int.test.ts` (email never failed, delivery % not applicable); e2e `v1103-info-meeting-analytics` |
| Management "all meetings" and the confidentiality filter | integration (member vs non-member; confidential meeting hidden from a non-member HOD and team); e2e (a member's switch; a non-member's forged `mscope=all` ignored) |
| Action ageing reconciles with the register | integration (five buckets = the "now" action lists) |
| KPI = independent SQL = register total | the three v1103 integration files |
| Permission matrix (Admin ORG, HOD DEPARTMENT, top / mid / leaf TEAM, outsider MINE), forged scope / department / sender never widen; export route called directly, audited, 404 without the module | the information and meeting integration files |
| Ticket numbers unchanged except TD-057 / TD-058 | `tests/integration/v1101-ticket-parity.int.test.ts`: golden re-recorded once; the JSON diff showed only `closedByDate` / `closedByDateBefore` added and T5 (Required date only, past) now overdue (noted in the file, D-567); `v199-ticket-analytics.int.test.ts` overdue view noted |
| Background export over 5,000 rows | `tests/integration/v1103-ticket-analytics.int.test.ts`: report = register (same rows and order), cut by the row cap, a forged scope never widens, a real background job (IT only) |

## Not supported by the stored data (never estimated)

- Acknowledgement deadlines and overdue acknowledgements (no deadline field): Not available (TD-083).
- Email delivery receipts: email is Sent / Failed / Skipped / Queued only; delivery % Not applicable (TD-084).
- Points and MOM deadline compliance from timestamps: the Coordinator's ticks are used (owner, v1.51.2), unanswered ticks left out (TD-088).
- Information and Meeting registers over 5,000 rows have no background export of their own yet (TD-085, TD-087).
