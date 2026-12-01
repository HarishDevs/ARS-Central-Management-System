> Copied verbatim from the owner's brief (1 Dec 2026) for release v1.100.0. Mockup: `docs/specs/overdue-escalation-report-v1100-mockup.webp` (right-hand panels are explanatory, not part of the email).
>
> **Owner change, same day (overrides §8 "Escalation levels"):** "Only one level of escalation it should be sent to the user and user's the manager". The report goes TO the person with the reporting manager (else the department HOD) in CC; no level 2/3 reports (D-525).

# Owner's brief (1 Dec 2026), verbatim: ARS CMS – Personalized Consolidated Overdue Escalation Engine

Mockup the owner attached: mockup-escalation-report.webp in this folder (left: full email; right: "Dynamic module examples" and "Key behaviour" panels are explanatory, not part of the email).

---

Objective
Enhance the existing ARS CMS Reminder and Escalation System to generate personalized consolidated overdue escalation emails and PDF reports for individual employees.
The report must identify overdue activities specifically assigned to the email recipient.
It must not show activities assigned to other employees or approvals raised by the recipient when they are not the current approver.

1. MY APPROVALS
Include only records where: the recipient is the current assigned approver; the approval is pending with the recipient; the approval due date has passed; the approval remains actionable.
Exclude: approvals initiated or raised by the recipient when they are not the approver; approvals assigned to other approvers; approved, rejected, cancelled or closed approvals.
Fields: Approval ID, Approval Subject, Raised By, Department, Current Approver, Approval Level, Due Date, Overdue Days, Direct CMS URL.
IMPORTANT: Use the current approval assignment and approval workflow state. Do not use the approval initiator as the recipient ownership field.

2. TASKS
Include only tasks where: current recipient is the assigned user; due date is in the past; task is not completed.
Exclude: tasks assigned to other employees; completed tasks; cancelled or archived tasks; project-linked tasks that belong in the Projects section.
Fields: Task ID, Task Title, Priority, Department, Due Date, Overdue Days, Task Status, Direct CMS URL.

3. PROJECTS
Project-wise grouping and separate tables.
1. Identify projects containing overdue project tasks assigned to the recipient. 2. Filter tasks by current assignee. 3. Check due date against report execution date. 4. Exclude completed, cancelled and archived tasks. 5. Group eligible tasks by project. 6. One separate table per qualifying project. 7. Project name as the table heading. 8. Exclude projects without eligible overdue tasks.
Fields per project task: Task ID, Task Title, Priority, Assigned To, Due Date, Overdue Days, Status, Direct CMS URL.
Do not show other employees' project tasks, projects with no eligible overdue tasks, or duplicates already in the standalone Tasks section.
A project may have 100 overdue activities across employees; if only 3 are the recipient's, show only those 3.

4. TICKETS
Include only tickets where: recipient is the current assigned person; configured target/resolution date is in the past; ticket is not completed or closed; ticket remains actionable.
Exclude tickets assigned to others and tickets resolved, cancelled or closed.
Fields: Ticket ID, Ticket Category, Ticket Subject, Priority, Assigned To, Target Date, Overdue Days, Ticket Status, Direct CMS URL.
Use the actual ticket target/resolution date field. Do not calculate overdue status using ticket creation date.

5. MEETINGS — three separate subsections.
A. Pending MOM Actions on Me: MOM action items assigned to the recipient, due date passed, incomplete. Fields: Meeting Name, Action Item, Assigned To, Due Date, Overdue Days, Action Status, Direct CMS URL.
B. Overdue Meeting Schedule: meetings where the recipient is the designated organizer or responsible owner; scheduled date/time passed; not marked conducted/completed; not cancelled or rescheduled. Fields: Meeting Name, Meeting Date, Scheduled Start Time, Scheduled End Time, Meeting Owner, Meeting Status, Overdue Duration, Direct CMS URL. Do not treat every participant as the owner.
C. Missed Follow-ups: follow-up assigned to the recipient; due date/time passed; not completed; not cancelled or rescheduled. Fields: Meeting Name, Follow-up Description, Assigned To, Follow-up Date, Overdue Days, Follow-up Status, Direct CMS URL.

6. DYNAMIC MODULE VISIBILITY (mandatory)
The email and PDF display only modules containing eligible overdue records for that recipient. Only approvals → only My Approvals. Only tasks → only Tasks. Tasks + tickets → only those. Only project activities → only Projects, a table per project. Only MOM actions → Meetings with only the Pending MOM Actions subsection. No eligible records → no email or PDF.
Never display empty module headings, zero-count modules, empty tables, zero-count sections, placeholders, or other employees' records. Same rules for email and PDF.

7. RECIPIENT-SPECIFIC REPORT GENERATION
Separately per eligible recipient, using the recipient's CMS user ID (not names or emails) for matching.
Per recipient: 1 approvals; 2 standalone overdue tasks; 3 overdue project tasks grouped by project; 4 overdue tickets; 5 MOM actions, overdue meeting responsibilities, missed follow-ups; 6 apply eligibility/exclusion; 7 recipient-specific snapshot; 8 HTML email + optional PDF from that snapshot; 9 resolve recipients via the configured escalation hierarchy; 10 send and record.
Prevent duplicate inclusion across modules.

8. ESCALATION LEVELS
Retain existing levels and configurable intervals. Level 1: responsible person / current approver / assigned owner. Level 2: Reporting Manager / HOD. Level 3: Senior Management.
Module-specific eligibility and recipient rules. At manager/senior levels preserve the responsible employee's identity and the escalation context; do not change the actual assignee. Respect escalation history; no duplicate notifications at the same level.

9. REPORT GENERATION
One consolidated HTML email per configured recipient and escalation event; one corresponding PDF attachment where enabled; email and PDF from the same immutable filtered snapshot.
Include: recipient name; generated date and time; total eligible overdue count; module-wise counts for visible modules only; project-wise tables; meeting subsections only when they contain records; direct CMS links; clear overdue-day indicators; required action message.

10. NO ESCALATION CONDITION
No eligible records → no PDF, no email, no empty sections, no empty escalation event; record a lightweight execution result for monitoring if required.

11. ACCEPTANCE TESTING
1 recipient is approver but not initiator. 2 recipient raised an approval but is not its approver – excluded. 3 standalone overdue task. 4 another employee's overdue task – excluded. 5 overdue tasks in three projects → three project tables. 6 project with overdue tasks for multiple employees → only recipient's. 7 overdue ticket whose target date passed. 8 overdue ticket already completed – excluded. 9 pending overdue MOM actions. 10 recipient owns an overdue meeting schedule not conducted. 11 missed follow-up. 12 overdue MOM actions but no overdue schedule → only the MOM subsection. 13 nothing in all five modules → no email or PDF. 14 email and PDF contain exactly the same records. 15 multiple levels do not produce duplicate notifications. 16 a completed record disappears from subsequent reports.

12. IMPLEMENTATION REQUIREMENTS
Inspect schema and relationships first; identify the real approver fields, task assignee fields, project-task relationships, ticket target-date fields, MOM action assignments, meeting ownership and follow-up fields; validate statuses and date fields; reuse the existing notification and escalation infrastructure; migration-safe changes; do not invent fields or assume relationships; preserve all existing reminder, escalation and notification workflows. Implement incrementally with test evidence per module.
