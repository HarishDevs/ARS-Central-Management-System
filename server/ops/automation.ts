import "server-only";
import crypto from "node:crypto";
import type { RowDataPacket } from "mysql2/promise";
import { runDeliveryRetries, runHousekeeping } from "@/server/jobs/retry-deliveries";
import { runSlaChecks } from "@/server/jobs/sla";
import { auditDelegationDates } from "@/server/jobs/delegations";
import { runOutbox } from "@/server/approvals/service";
import { pruneOutbox, releaseStaleOutboxClaims } from "@/lib/db/repositories/outbox.repository";
import { closeAbandonedRuns, finishJobRun, pruneJobRuns, startJobRun, summariseJobs, type JobSummary } from "@/lib/db/repositories/job-runs.repository";
import { explainBackupError, runDailyBackup } from "@/server/ops/backup";
import { runDailyTemplateSync } from "@/server/notifications/template-registry";
import { countByReason, findStuckRequests } from "@/server/ops/stuck";
import { backfillWorkMirrors } from "@/server/approvals/work-mirror";
import { evaluateAlerts, runDueSchedules } from "@/server/reports/schedules";
import { logError } from "@/lib/logging/logger";
import { runExpiryNotices } from "@/server/approvals/expiry";
import { runExportJobs } from "@/server/reports/background";
import { runModuleReminders } from "@/server/modules/jobs";
import { runNotificationRules } from "@/server/notifications/rule-runner";
import { runCalendarStep } from "@/server/calendar/jobs";
import { runAiStep } from "@/server/ai/jobs";
import { runHodWeekly } from "@/server/reports/hod-weekly";
import { drainPushQueue } from "@/server/push/service";
import { prunePushSubscriptions } from "@/lib/db/repositories/push.repository";
import { getDbPool } from "@/lib/db/client";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { runSecurityRetentionWith, securityRetentionDoneRecently, SECURITY_RETENTION_DAYS } from "@/server/ops/security-retention";
import { runDriveBackupStep } from "@/server/ops/gdrive-backup";

// Automation inventory (unified prompt FN11, Addendum B). Every background
// job the platform runs, what it does, how it is retried and how IT
// recovers it. The job runner runs each step on its own: one failing step
// is recorded and the others still run.
export interface Automation {
  key: string;
  name: string;
  what: string;
  trigger: string;
  everyMinutes: number; // how often it is expected to succeed
  retry: string;
  idempotency: string;
  onFailure: string;
  recovery: string;
  owner: string; // who acts when it fails
}

export const AUTOMATIONS: readonly Automation[] = [
  {
    key: "outbox",
    name: "Send queued messages",
    what: "Sends email and WhatsApp messages queued with each approval action that weren't sent straight away.",
    trigger: "Every job run (cron, 5 minutes); also right after each action.",
    everyMinutes: 5,
    retry: "Up to 5 tries per message; after that it waits for IT.",
    // D-243 (audit DB-014): states the real guarantee.
    idempotency:
      // v1.57.6 (D-348, owner): a stopped send is released after 15 minutes.
      "Each message is claimed before sending, so only one sender sends it, and a message recorded as sent is never sent again. A send that stopped before it was confirmed is released after 15 minutes and tried again (within the 5 tries). Emails carry a key, so the email provider drops a repeat within 24 hours.",
    onFailure: "The message stays unsent and is listed under Messages not sent.",
    recovery: "Resend (gives the message fresh tries; never sends one recorded as sent). For a message whose send stopped part-way, check first that the person didn't get it.",
    owner: "Super Admin (providers); IT team for the affected requests",
  },
  {
    key: "deliveries",
    name: "Retry failed deliveries",
    what: "Retries email and WhatsApp deliveries the provider refused or timed out.",
    trigger: "Every job run.",
    everyMinutes: 5,
    retry: "Backs off between tries; stops after the configured limit.",
    idempotency: "Each delivery is leased before a retry; a sent delivery is never retried. A retry that stopped before its result was recorded isn't retried by itself (it may have gone out): it shows as SEND_UNCONFIRMED in the delivery log for Retry now after a check.",
    onFailure: "The delivery stays FAILED in the delivery log.",
    recovery: "Retry now on Deliveries.",
    owner: "Super Admin",
  },
  // D-252: the push queue.
  {
    key: "push",
    name: "Send phone and desktop notifications",
    what: "Sends the queued Web Push notifications (one per registered device) through each browser's push service.",
    trigger: "Right after each action that notifies someone; every job run picks up the rest.",
    everyMinutes: 5,
    retry: "Up to 5 tries per device with growing waits (1, 5, 15, 60 minutes); a push service's Retry-After is respected.",
    idempotency: "Each push is leased before it is sent, so two senders never send the same one. A sender that stops mid-send lets it come due again; a repeat carries the same tag, so the device shows one notification.",
    onFailure: "The push stays FAILED in the delivery log. A device the push service says is gone (404/410) is marked expired and the app registers it again on its next visit.",
    recovery: "Nothing to resend: the message is always in the person's Inbox. Check Super Admin → Settings → Phone & desktop notifications (keys, switch) if every push fails.",
    owner: "Super Admin",
  },
  {
    key: "sla",
    name: "Reminders and escalations",
    what: "Sends due-soon notes, reminders for late tasks and escalations to managers.",
    trigger: "Every job run.",
    everyMinutes: 5,
    retry: "The next run picks up anything missed.",
    idempotency: "Each reminder and escalation level is recorded once per task (task_reminders), so it is never sent twice.",
    onFailure: "Recorded here; the next run tries again.",
    recovery: "Run the jobs now, or wait for the next run.",
    owner: "IT team",
  },
  {
    key: "templates",
    name: "WhatsApp template status sync",
    what: "Checks the approval status of WhatsApp templates with the provider once a day.",
    trigger: "Daily, inside the job run.",
    everyMinutes: 24 * 60,
    retry: "Tried again on the next day's run.",
    idempotency: "Only reads statuses and stores them.",
    onFailure: "Recorded here; templates keep their last known status.",
    recovery: "Sync now on Templates.",
    owner: "Super Admin",
  },
  {
    key: "housekeeping",
    name: "Housekeeping",
    what: "Clears expired drafts, rate-limit records, old message payloads, old sent queue rows and job history over 90 days.",
    trigger: "Every job run.",
    everyMinutes: 5,
    retry: "The next run continues.",
    idempotency: "Deletes only what is past its retention; running twice deletes nothing more.",
    onFailure: "Recorded here; nothing is lost, data is just kept a little longer.",
    recovery: "None needed.",
    owner: "Super Admin",
  },
  // DR-06 (owner, 2 Nov 2026): security and sign-in records kept 90 days.
  {
    key: "securityRetention",
    name: "Security records clean-up",
    what: "Deletes sign-in attempts, WhatsApp code records, ended sessions, used security links and used or expired set-password links older than 90 days, in batches. Requests, their history, the audit log and notifications are never touched; a person under a legal hold keeps theirs.",
    trigger: "Once a day, inside the job run (continues on the next runs if there is a lot to delete).",
    everyMinutes: 24 * 60,
    retry: "The next run continues where it stopped.",
    idempotency: "Deletes only what is past 90 days; running twice deletes nothing more.",
    onFailure: "Recorded here; nothing is lost, the records are just kept a little longer.",
    recovery: "None needed. The counts deleted are in the audit log (SECURITY_RECORDS_PURGED).",
    owner: "Super Admin",
  },
  {
    key: "delegations",
    name: "Delegation start and end",
    what: "Records in the audit log when planned delegations start and end.",
    trigger: "Every job run.",
    everyMinutes: 5,
    retry: "The next run picks up anything missed.",
    idempotency: "Each start and end is recorded once.",
    onFailure: "Recorded here; delegations still apply by date.",
    recovery: "None needed.",
    owner: "IT team",
  },
  {
    key: "backup",
    name: "Daily backup",
    what: "Makes the daily database backup and keeps the configured number of days.",
    trigger: "Daily, inside the job run.",
    everyMinutes: 24 * 60,
    retry: "Each run tries again until today's backup exists.",
    idempotency: "Makes at most one backup a day; never overwrites an existing backup.",
    onFailure: "The Super Admin is alerted (once a day).",
    recovery: "Back up now on the Super Admin home page.",
    owner: "Super Admin",
  },
  // DR-08 (owner, 2 Nov 2026): the encrypted daily backup copied to Google Drive.
  {
    key: "driveBackup",
    name: "Google Drive backup copy",
    what: "Uploads the newest encrypted daily backup (and its .sha256) to the ARS Google Drive folder with a service account, and keeps only the newest copies it made there.",
    trigger: "Daily, inside the job run, after the daily backup.",
    everyMinutes: 24 * 60,
    retry: "Each run tries again until the newest backup is in the folder.",
    idempotency: "A backup already in the folder (same name) is never uploaded again; only files this job made are deleted.",
    onFailure: "Recorded here and the Super Admin is told; the local backup stays.",
    recovery: "Check Super Admin → Settings → Google Drive backup (Test), then Run now on Automation.",
    owner: "Super Admin",
  },
  // v1.81.0 (D-408, BK-1): the Backup, restore & migrate centre's unattended work.
  {
    key: "backupCentre",
    name: "Backup centre: scheduled packages and left runs",
    what: "Makes the scheduled full package (database, every attachment and the server secrets, encrypted with BACKUP_ENCRYPTION_KEY) when due, copies it to Google Drive if asked, carries on copies and the last stages of a restore nobody is watching, stops runs a person left for 30 minutes (safely: nothing changed), and keeps only the newest packages.",
    trigger: "Every job run; the package itself daily or weekly as set in Super Admin → Backup, restore & migrate.",
    everyMinutes: 5,
    retry: "Each run carries on where the last one stopped (work is saved in steps).",
    idempotency: "One scheduled package per day/week; a step holds a lease, so two runners never work on the same run; a half-made package is never listed.",
    onFailure: "The run is marked Failed in Recent activity (a half-made package is removed; a restore is undone).",
    recovery: "Open Super Admin → Backup, restore & migrate, read the run's message, then start it again.",
    owner: "Super Admin",
  },
  {
    key: "reports",
    name: "Scheduled reports",
    what: "Emails each scheduled report when it is due, with the owner's current permissions.",
    trigger: "Every job run (reports due since the last run).",
    everyMinutes: 5,
    // v1.57.6 (D-348, owner): an interrupted run is retried once.
    retry: "Each recipient is sent to on their own, so one failure doesn't stop the others (the run shows who got it). A run that reached nobody is retried at its next slot; three such runs in a row pause the schedule. A run stopped by a crash (running over an hour) is marked failed and sent again once on the next run.",
    idempotency: "Each slot is claimed once (unique schedule + due time), so a report is never sent twice for the same slot.",
    onFailure: "Recorded in the schedule's run history; the owner sees it under Reports.",
    recovery: "Fix the cause (usually email settings), then switch the schedule on again.",
    owner: "The report's owner; Super Admin for email settings",
  },
  {
    key: "alerts",
    name: "Alert rules",
    what: "Checks people's alert rules and tells them (inbox and email) when a number crosses their line.",
    trigger: "Every job run.",
    everyMinutes: 5,
    retry: "The next run checks again.",
    idempotency: "Each firing is claimed on the rule before sending; a rule fires at most once per cool-down while over the line.",
    onFailure: "Recorded here; the rule is checked again next run.",
    recovery: "None needed.",
    owner: "Each rule's owner",
  },
  {
    key: "expiry",
    name: "Approval expiry notices",
    what: "Tells requesters 7 days before an approval stops being valid (types with \"approval valid for\" days).",
    trigger: "Every job run.",
    everyMinutes: 5,
    retry: "The next run picks up anything missed.",
    idempotency: "Each request is claimed before its notice is queued, so it is told once.",
    onFailure: "Recorded here; the next run tries again.",
    recovery: "None needed.",
    owner: "IT team",
  },
  {
    key: "rules",
    name: "Reminder and escalation rules",
    what: "Sends the reminders and escalations IT set up in Admin → Reminders & escalations, for pending approval steps and open tasks.",
    trigger: "Every job run.",
    everyMinutes: 5,
    retry: "A send that failed is logged; the next run carries on with the rest.",
    idempotency: "Each send is claimed first (one per rule, record, stage and repeat), so it is sent once.",
    onFailure: "Recorded here; other steps still run.",
    recovery: "Fix the rule or the recipient; due sends go out on the next run.",
    owner: "IT team",
  },
  {
    key: "modules",
    name: "Task and information reminders",
    what: "Reminds assignees before a task is due, tells the assignee and creator once when it is overdue, and reminds people who haven't acknowledged information (as each type is set up).",
    trigger: "Every job run.",
    everyMinutes: 5,
    retry: "The next run picks up anything missed.",
    idempotency: "Each reminder is claimed before it is queued (per task, kind and due time; per recipient), so it is sent once.",
    onFailure: "Recorded here; the next run tries again.",
    recovery: "None needed.",
    owner: "IT team",
  },
  {
    key: "calendar",
    name: "Google Calendar sync",
    what: "Two-way sync with the Google Calendars people connected: reconciles each connection on the set interval, handles Google's change notifications, renews watch channels, and retries failed syncs.",
    trigger: "Every job run, when the integration is enabled (Super Admin → Integrations → Google Calendar).",
    everyMinutes: 5,
    retry: "Exponential backoff with jitter (1, 2, 4, 8 … minutes) up to the set retry limit; then the sync is marked failed for review.",
    idempotency: "Each record has a fixed Google event id and a stored version, so a repeated sync never makes a second event; one sync per connection at a time.",
    onFailure: "Shown on the Google Calendar page (failed syncs, with Retry); the Super Admin is alerted when retries run out.",
    recovery: "Retry from the Google Calendar page, or a full resync for one person.",
    owner: "Super Admin",
  },
  {
    key: "ai",
    name: "AI module upkeep",
    what: "Marks AI proposals past their 7 days as expired, removes AI conversations older than the retention setting, and copies Salesforce data (read-only) at most hourly once it is set up.",
    trigger: "Every job run; the Salesforce copy only when the last one is an hour old.",
    everyMinutes: 5,
    // v1.57.6 (D-348, owner): stuck sync runs are closed.
    retry: "The next run tries again. A failed Salesforce object keeps its last good copy and checkpoint; a sync run still running after an hour (the process stopped) is marked failed without moving the checkpoint.",
    idempotency: "Expiry and retention are single statements; Salesforce records are stored by their own Id, so a repeat never duplicates.",
    onFailure: "Recorded here; AI → Data Sources shows each object's last run and error.",
    recovery: "Super Admin → AI settings → Sync now, after fixing the cause.",
    owner: "Super Admin",
  },
  {
    key: "exports",
    name: "Background exports",
    what: "Makes large report exports people asked for, and removes export files after 7 days.",
    trigger: "Every job run (and straight after each request).",
    everyMinutes: 5,
    // v1.57.6 (D-348, owner): at most 3 tries; the third failure is final.
    retry: "An unexpected error, or a run that died (running over 30 minutes), puts the export back in the queue, up to 3 tries in all; after the third it is marked failed and the person is told in the app. A permission problem fails it at once.",
    idempotency: "Each export is claimed (queued → running, counting the try) before it is made, so it is made once; a run that was given up on can't overwrite a newer try.",
    onFailure: "The export shows as failed on Reports and the person is told; the next run carries on with the rest.",
    recovery: "The person asks for the export again.",
    owner: "Each export's owner; Super Admin for storage",
  },
  {
    key: "hodWeekly",
    name: "Weekly HOD report",
    what: "Every Monday from 9:00 am (India time) emails each department's head their department's requests of the last 7 days: raised, approved, rejected, open and overdue now, the oldest waiting (D-247). Off until the Super Admin switches it on.",
    trigger: "Every job run; sends once a week.",
    everyMinutes: 5,
    // v1.57.6 (D-348, owner): an interrupted send is retried once.
    retry: "A department whose email failed is recorded as failed for that week (Super Admin can see it in the run counts); the next week sends again. A send stopped by a crash (still sending after an hour) is marked failed and sent again once that week.",
    idempotency: "Each department is claimed once per week (unique week + department) before the email, and the email carries a one-per-week key, so nobody gets it twice.",
    onFailure: "Recorded here with the count of failed departments.",
    recovery: "Fix the email settings or the HOD's address; the next Monday's report goes out as normal.",
    owner: "Super Admin (email settings); IT (department heads)",
  },
  // v1.100.0 (D-519..D-529, owner 1 Dec 2026): the daily overdue report.
  {
    key: "overdueDigest",
    name: "Daily overdue report",
    what: "Once each India working day from the set hour (default 9:00 am), emails every person who has something overdue ONE report (with a PDF) of only their own overdue approvals, tasks, project tasks, tickets and meeting items, with their reporting manager (else their department's head) in CC, and leaves a short notice in the app for both. Nothing overdue: nothing is sent. Off until the Super Admin switches it on (Security → General). v1.110.0 (D-640..D-645): with the channel WhatsApp or Both, the same report also goes on WhatsApp (the person's PDF as the document of template whatsapp.overdue_template) and each manager with anyone overdue below them (all levels) gets ONE team summary (team PDF, template whatsapp.overdue_team_template); the PDFs sit behind 48-hour links, deleted afterwards by this step.",
    trigger: "Every job run; each person once per India working day, from the set hour (weekly offs and holidays skipped; a missed day is not sent later).",
    everyMinutes: 5,
    retry: "A failed email is tried again on the next runs that day, up to 3 tries; a send stopped by a crash (still sending after an hour) is marked failed and tried again. A send whose outcome is unknown is not repeated.",
    idempotency: "Each person is claimed once per India day (overdue_report_runs, unique day + person) before the email, and the email carries a one-per-day key, so nobody gets it twice and the manager is copied once. WhatsApp: one claim per day, person and kind (overdue_whatsapp_runs); a failed WhatsApp send is retried by the delivery retry runner with the same userMessageId.",
    onFailure: "Recorded here with the counts (people, sent, copied, skipped, failed); the person's row in overdue_report_runs keeps the reason.",
    recovery: "Fix the email settings or the person's address; the next runs that day try again, otherwise the next working day's report goes out as normal.",
    owner: "Super Admin (email settings and the switch)",
  },
  // v1.106.0 (D-604, D-606): the Data Quality checks, recorded as issues.
  {
    key: "dataQuality",
    name: "Data quality checks",
    what: "Once each India day, runs the 14 data-quality checks over the whole organisation and brings the Data Quality issue register in line: a new record found becomes an open issue, a fixed or verified issue found again is reopened, and an open issue no longer found is set fixed (waiting for IT to verify it). IT can also run the checks from Analytics → Data Quality.",
    trigger: "Every job run; once per India day (the first run of the day).",
    everyMinutes: 24 * 60,
    retry: "A failed run is recorded and the next job run tries again the same day.",
    idempotency: "One issue per check and record (unique check + record key), so running the checks again never duplicates an issue; one run at a time (a database lock); each check is brought in line in one transaction.",
    onFailure: "Recorded here; the issue register keeps its last state and the live counts on the page still work.",
    recovery: "None needed: the next run brings the register in line. IT can run the checks from the page.",
    owner: "IT team (Data Quality)",
  },
  {
    key: "workTasks",
    name: "Work-step tasks",
    what: "Makes sure every open work step of a request has its task in Task Management (D-269): steps opened before v1.42.1, or any the request's change missed.",
    trigger: "Every job run.",
    everyMinutes: 5,
    retry: "The next run tries again.",
    idempotency: "Each request is locked and synced as on any change; a step that already has its task gets nothing new.",
    onFailure: "Recorded here; the work still shows on the request and in Waiting for me.",
    recovery: "None needed; Needs attention → Recheck also syncs one request.",
    owner: "IT team",
  },
  {
    key: "changesTasks",
    name: "Make-changes tasks",
    what: "Gives each request waiting for the requester's changes its \"Make changes\" task in Task Management (D-765, D-768): requests sent back before v1.127.0, or any the request's change missed. Only while Super Admin → General → \"Create a task for the requester when changes are requested\" is on. The task is due by the request's respond-by.",
    trigger: "Every job run.",
    everyMinutes: 5,
    retry: "The next run tries again.",
    idempotency: "Each request is locked and synced as on any change; a send-back (request, round, when asked) that has or had its task gets nothing new, even if that task was deleted; at most 100 requests a run.",
    onFailure: "Recorded here; the request still shows under Changes requested and in the overdue report.",
    recovery: "None needed: the next run picks the request up. Switching the setting off stops new tasks.",
    owner: "IT team",
  },
  {
    key: "workPurge",
    name: "Purge deleted tasks and projects",
    what: "Removes for good the tasks and projects that have been in Deleted for more than 30 days, with their comments, reactions, files, fields and links (v1.62.0, D-368). A ticket's or meeting's task, or one linked to a request under a legal hold, is kept.",
    trigger: "Every job run, while the Projects phase A switch isn't Off and Admin → Task settings has the purge on (default on).",
    everyMinutes: 5,
    retry: "Up to 500 tasks and 50 projects a run; the next run carries on with the rest.",
    idempotency: "Only rows still deleted and older than 30 days are removed; running twice removes nothing more.",
    onFailure: "Recorded here; the batch's transaction rolls back, so nothing is half-removed.",
    recovery: "None needed. Purged items can only come back from a backup.",
    owner: "IT team",
  },
  {
    key: "statusReminders",
    name: "Project status reminders",
    what: "On Fridays (India) from 9 am, tells the owner of each project that has \"Remind the project owner every Friday\" on to post a status update (v1.65.0, D-373). Also removes Undo records of dependent-task moves older than 7 days.",
    trigger: "Every job run, while the Projects phase B switch isn't Off; the reminder only on Fridays from 9 am.",
    everyMinutes: 5,
    retry: "A reminder whose message fails is retried by the delivery runner; up to 500 projects a run.",
    idempotency: "Each project is claimed once per Friday (status_reminded_on = that day) before its message, so nobody is reminded twice.",
    onFailure: "Recorded here; the next run tries the projects not yet claimed.",
    recovery: "None needed; a missed Friday is not sent later.",
    owner: "IT team",
  },
  {
    key: "projectAutomations",
    name: "Project automations",
    what: "Runs the project automations (rules) of v1.68.0 (D-380): task changes waiting in the automation outbox that the request didn't handle straight away, \"due date is approaching\" and \"task is overdue\" triggers, and scheduled rules (daily or weekly at a time, India). Each rule acts with its owner's rights as the system user ARS-CMS Automation. Also keeps each rule's last 200 runs, removes webhook calls (and their bodies) after 30 days and handled events after 7 days.",
    trigger: "Every job run, while the Projects automations switch isn't Off (the clean-up runs always).",
    everyMinutes: 5,
    retry: "Events not handled (a process that stopped) are claimed again after 10 minutes; up to 1,000 events and 200 tasks per time rule a run; the next run carries on.",
    idempotency: "One run per rule and event, due date, scheduled day or webhook call (a unique run key), so nothing runs twice. Loop protection: a rule's own changes never start it again, at most 3 rules in a chain, 500 runs an hour per rule and 5,000 in all.",
    onFailure: "Recorded here; a failing rule is recorded in its run log and its owner is told once until it works again.",
    recovery: "None needed. If a rule's owner can no longer edit the project, the rule pauses and the project's owners are told; an owner or editor chooses Become owner.",
    owner: "IT team (rules: the project's owners)",
  },
  {
    key: "myTaskRules",
    name: "Task Summary section rules",
    what: "Moves open tasks into the person's Today and Upcoming sections by their Task Summary rules (v1.76.0, D-401): \"due today\" and \"due within N working days\" (weekly offs and holidays don't count), from any section, once per due day, with a note in the task's activity that only the person sees. Only for people who use My sections.",
    trigger: "Every job run; each person once per India day, from midnight India time.",
    everyMinutes: 5,
    retry: "Up to 500 people a run; the next run carries on with the rest.",
    idempotency: "Each person's last run day is kept, and each move is marked with its rule and due day, so a task is moved once per due day and the person can move it back.",
    onFailure: "Recorded here; the person's transaction rolls back and the next run tries again.",
    recovery: "None needed. People can still move tasks by hand.",
    owner: "IT team",
  },
  {
    key: "ticketConfirmations",
    name: "Ticket confirmations",
    what: "Tickets whose work is done and wait for the requester: a reminder after 2 and after 3 working days, and the ticket closes by itself (Closed – auto closed) after 4 complete working days without an answer (Working Calendar: weekly offs and holidays skipped). v1.55.0.",
    trigger: "Every job run (works with nobody signed in).",
    everyMinutes: 5,
    retry: "The next run picks up anything not done; a failed message is retried by the delivery runner.",
    idempotency: "Each reminder and the closure are claimed once per ticket and confirmation round (unique ticket + round + stage); the closure only applies while the ticket still waits, so a last-minute confirm or reopen wins.",
    onFailure: "Recorded here; the ticket stays waiting and the next run tries again.",
    recovery: "None needed once the runner is healthy.",
    owner: "IT team",
  },
  // v1.128.0 (spec §17, D-787): IT Assets reminders and the approval backstop.
  {
    key: "assetReminders",
    name: "IT Assets reminders",
    what: "Once each India day: warranty, AMC and licence/subscription renewals coming up, scheduled maintenance due, overdue repairs (escalated to the IT Assets admins when long overdue), stock below the set level, and handovers not acknowledged after 3 days (the holder is reminded too). One digest per kind and person, in the app and by email. Nothing runs while the IT Assets switch is Off.",
    trigger: "Every job run; works once per India day (the first run of the day).",
    everyMinutes: 24 * 60,
    retry: "A failed run releases the day, so the next job run tries again; a message that fails is retried by the outbox step.",
    idempotency: "Each reminder has a key (e.g. warranty + asset + end date) claimed once in asset_alert_sends together with its queued messages, so nothing is sent twice even if two runs overlap.",
    onFailure: "Recorded here; nothing is sent for the day until a run succeeds.",
    recovery: "None needed: the next run that day tries again.",
    owner: "IT Assets admins",
  },
  {
    key: "assetApprovals",
    name: "IT Assets approval outcomes",
    what: "Applies the outcome of IT Assets approval requests (transfer, retirement, write-off, disposal, depreciation period) that the approval itself didn't apply (a Super Admin change, a retry after an error).",
    trigger: "Every job run.",
    everyMinutes: 5,
    retry: "The next run tries again.",
    idempotency: "Each request's outcome is applied once (asset_approval_links.applied_at), under a row lock.",
    onFailure: "Recorded here; the asset waits in its pending state until applied.",
    recovery: "None needed once the cause is fixed; a business failure (the asset changed meanwhile) is recorded on the request's row and the requester is told.",
    owner: "IT Assets admins",
  },
  // v1.131.0 (D-848): Template Hub retention.
  {
    key: "templateHubPurge",
    name: "Template Hub clean-up",
    what: "Removes for good the templates that have been in the Template Hub Recycle Bin longer than the set days (30 by default): the file, the files earlier replaced on it and the record (the activity keeps a line \"Deleted permanently\" by System). Also removes the files a Replace took out of use once they are older than the archive days (90 by default; 0 keeps them until the template is deleted for good). Runs whatever the Template Hub switch is, so deleted templates never stay longer than promised.",
    trigger: "Every job run (at most 200 templates and 500 old files a run).",
    everyMinutes: 5,
    retry: "The next run tries again; a template whose removal failed stays in the Recycle Bin until it succeeds.",
    idempotency: "Each template is removed in one transaction (row, archive rows, activity, audit) and its files afterwards; a file already gone counts as removed, so a second run changes nothing.",
    onFailure: "Recorded here with the count of failures; the templates stay in the Recycle Bin (still not shown anywhere else).",
    recovery: "None needed once the cause (usually file permissions under UPLOAD_DIR/template-hub) is fixed; the next run catches up.",
    owner: "IT team",
  },
  {
    key: "stuck",
    name: "Stuck-request scan",
    what: "Counts open requests that need IT (blocked steps, inactive approvers, no activity, unsent messages).",
    trigger: "Every job run.",
    everyMinutes: 5,
    retry: "The next run scans again.",
    idempotency: "Read-only.",
    onFailure: "Recorded here; the Needs attention page still works.",
    recovery: "None needed.",
    owner: "IT team (Needs attention)",
  },
];

type StepResult = Record<string, number | string>;

// D-248 (V181-A6, audit AUD-17): a step that reports its own failure (a
// value "FAILED", or text starting "failed", like the template sync's
// "failed: …") is recorded as failed, so the Super Admin is told, just as
// for a step that throws.
export function softFailure(counts: StepResult): string | null {
  for (const [key, value] of Object.entries(counts)) {
    if (typeof value !== "string") continue;
    if (value === "FAILED" || /^failed\b/i.test(value)) {
      const detail = typeof counts[`${key}Error`] === "string" ? `: ${counts[`${key}Error`]}` : value.length > 6 ? `: ${value.replace(/^failed:?\s*/i, "")}` : "";
      return `${key.toUpperCase()}_FAILED${detail}`.slice(0, 250);
    }
  }
  return null;
}

const STEPS: Record<string, () => Promise<StepResult>> = {
  // v1.57.6 (D-348, owner): claims older than 15 minutes that were never
  // marked sent are released first, so this run picks those messages up again.
  outbox: async () => {
    const outboxClaimsReleased = await releaseStaleOutboxClaims();
    return { outboxClaimsReleased, ...(await runOutbox()) };
  },
  deliveries: async () => ({ ...(await runDeliveryRetries()) }) as StepResult,
  push: async () => ({ ...(await drainPushQueue()) }),
  sla: () => runSlaChecks(),
  templates: () => runDailyTemplateSync(),
  housekeeping: async () => ({ ...(await runHousekeeping()), outboxPruned: await pruneOutbox(), jobRunsPruned: await pruneJobRuns(), abandonedRunsClosed: await closeAbandonedRuns(), pushDevicesPruned: await prunePushSubscriptions() }),
  delegations: () => auditDelegationDates(),
  backup: () => runDailyBackup(),
  driveBackup: () => runDriveBackupStep(),
  backupCentre: async () => {
    const { runBackupCentreJob } = await import("@/server/ops/backup-centre/service");
    return { ...(await runBackupCentreJob()) };
  },
  securityRetention: () =>
    runSecurityRetentionWith({
      db: getDbPool(),
      doneRecently: () => securityRetentionDoneRecently(getDbPool()),
      audit: (counts) => recordAudit({ actorUserId: null, action: "SECURITY_RECORDS_PURGED", entityType: "RETENTION", entityId: "security", metadata: { olderThanDays: SECURITY_RETENTION_DAYS, ...counts } }),
    }),
  reports: async () => ({ ...(await runDueSchedules()) }),
  alerts: async () => ({ ...(await evaluateAlerts()) }),
  expiry: async () => ({ ...(await runExpiryNotices()) }),
  modules: async () => ({ ...(await runModuleReminders()) }),
  rules: async () => ({ ...(await runNotificationRules()) }),
  exports: async () => ({ ...(await runExportJobs()) }),
  calendar: async () => ({ ...(await runCalendarStep()) }),
  ai: () => runAiStep(),
  hodWeekly: () => runHodWeekly(),
  overdueDigest: async () => {
    const { runOverdueReport } = await import("@/server/reports/overdue/service");
    return { ...(await runOverdueReport()) };
  },
  dataQuality: async () => {
    const { runDailyQualityDetection } = await import("@/server/analytics/modules/quality/detect");
    return { ...(await runDailyQualityDetection()) };
  },
  workTasks: async () => ({ ...(await backfillWorkMirrors()) }),
  changesTasks: async () => {
    const { backfillChangesTasks } = await import("@/server/approvals/changes-task");
    return { ...(await backfillChangesTasks()) };
  },
  workPurge: async () => {
    const { runWorkPurge } = await import("@/server/work/purge");
    return { ...(await runWorkPurge()) };
  },
  statusReminders: async () => {
    const { runStatusReminders } = await import("@/server/work/schedule-service");
    return { ...(await runStatusReminders()) };
  },
  projectAutomations: async () => {
    const { runAutomationStep } = await import("@/server/work/automation-engine");
    return { ...(await runAutomationStep()) };
  },
  myTaskRules: async () => {
    const { runMyTaskRules } = await import("@/server/work/my-rules");
    return { ...(await runMyTaskRules()) };
  },
  ticketConfirmations: async () => {
    const { runTicketConfirmations } = await import("@/server/tickets/service");
    return { ...(await runTicketConfirmations()) };
  },
  assetReminders: async () => {
    const { runAssetReminders } = await import("@/server/assets/reminders");
    return { ...(await runAssetReminders()) };
  },
  assetApprovals: async (): Promise<StepResult> => {
    const { featureMode } = await import("@/server/settings/features");
    if ((await featureMode("it_assets")) === "OFF") return { skipped: "feature off" };
    const { runAssetApprovalBackstop } = await import("@/server/assets/approval-sync");
    return { ...(await runAssetApprovalBackstop()) };
  },
  templateHubPurge: async () => {
    const { purgeTemplateHub } = await import("@/server/template-hub/service");
    const result = await purgeTemplateHub();
    return { ...result, ...(result.failed > 0 ? { status: "FAILED" } : {}) };
  },
  stuck: async () => {
    const counts = countByReason(await findStuckRequests());
    return { ...counts };
  },
};

export interface RunReport {
  runRef: string;
  steps: Record<string, { status: "OK" | "FAILED"; counts?: StepResult }>;
  failed: string[];
  // v1.57.6 (D-348, owner): set when another run held the lock; no step ran.
  skipped?: "already running";
}

// v1.57.6 (D-348, owner): only one job run at a time. A MySQL named lock
// (per database, so a test and a live database on one server don't block each
// other) is taken on one pooled connection and released on that same
// connection; if the process dies, MySQL drops the lock with the connection.
// Returns null when another run holds it.
export async function acquireAutomationLock(): Promise<{ release: () => Promise<void> } | null> {
  const connection = await getDbPool().getConnection();
  try {
    const [[row]] = await connection.query<RowDataPacket[]>("SELECT GET_LOCK(LEFT(CONCAT('ars_automation:', COALESCE(DATABASE(), '')), 64), 0) AS got");
    if (Number(row?.got) !== 1) {
      connection.release();
      return null;
    }
  } catch (error) {
    connection.release();
    throw error;
  }
  let released = false;
  return {
    release: async () => {
      if (released) return;
      released = true;
      try {
        await connection.query("SELECT RELEASE_LOCK(LEFT(CONCAT('ars_automation:', COALESCE(DATABASE(), '')), 64))");
        connection.release();
      } catch (error) {
        // The lock goes with the connection: drop it rather than reuse it.
        logError("automation: couldn't release the run lock", error);
        connection.destroy();
      }
    },
  };
}

// Runs every step, recording each one. Errors are summarised by name and
// message only (no payloads); details stay in the server log.
export async function runAutomations(input: { runRef?: string | null; trigger?: "CRON" | "MANUAL"; only?: readonly string[] } = {}): Promise<RunReport> {
  const runRef = input.runRef || crypto.randomUUID();
  // v1.57.6 (D-348, owner): a second run while one is going is skipped.
  const lock = await acquireAutomationLock();
  if (!lock) return { runRef, steps: {}, failed: [], skipped: "already running" };
  try {
    return await runSteps(runRef, input);
  } finally {
    await lock.release();
  }
}

async function runSteps(runRef: string, input: { trigger?: "CRON" | "MANUAL"; only?: readonly string[] }): Promise<RunReport> {
  const report: RunReport = { runRef, steps: {}, failed: [] };
  for (const automation of AUTOMATIONS) {
    if (input.only && !input.only.includes(automation.key)) continue;
    let runId: number | null = null;
    try {
      runId = await startJobRun({ runRef, jobKey: automation.key, trigger: input.trigger ?? "CRON" });
    } catch (error) {
      logError("automation: couldn't record the run", error, { job: automation.key });
    }
    try {
      const counts = await STEPS[automation.key]!();
      // backup "FAILED" is reported as a value, not thrown.
      const failure = softFailure(counts);
      report.steps[automation.key] = { status: failure ? "FAILED" : "OK", counts };
      if (failure) report.failed.push(automation.key);
      if (runId) await finishJobRun(runId, { status: failure ? "FAILED" : "OK", counts, errorCode: failure });
    } catch (error) {
      logError("automation step failed", error, { job: automation.key, runRef });
      report.steps[automation.key] = { status: "FAILED" };
      report.failed.push(automation.key);
      const summary = automation.key === "backup" ? explainBackupError(error) : error instanceof Error ? `${error.name}: ${error.message}` : "Unknown error";
      if (runId) await finishJobRun(runId, { status: "FAILED", errorCode: summary }).catch(() => undefined);
    }
  }
  return report;
}

export type AutomationHealth = "OK" | "LATE" | "FAILING" | "NEVER";

// Missed-run detection: an automation is LATE when its last good run is
// older than three of its intervals (at least 20 minutes), FAILING when its
// latest run failed, NEVER when it has no record.
export function healthOf(automation: Automation, summary: JobSummary | undefined, now = new Date()): AutomationHealth {
  if (!summary?.lastRun) return "NEVER";
  if (summary.lastRun.status === "FAILED") return "FAILING";
  const limitMinutes = Math.max(automation.everyMinutes * 3, 20);
  const okAt = summary.lastOkAt ?? null;
  if (!okAt || now.getTime() - okAt.getTime() > limitMinutes * 60_000) return "LATE";
  return "OK";
}

export async function loadAutomationBoard(): Promise<{ automation: Automation; summary: JobSummary | undefined; health: AutomationHealth }[]> {
  const summaries = await summariseJobs(AUTOMATIONS.map((automation) => automation.key));
  return AUTOMATIONS.map((automation) => {
    const summary = summaries.get(automation.key);
    return { automation, summary, health: healthOf(automation, summary) };
  });
}
