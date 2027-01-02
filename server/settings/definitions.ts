import { z } from "zod";
import { invalidExclusionLines } from "@/features/voice/config";

// Every configurable setting, edited only in /superadmin (D-016, D-039).
// A static registry: adding a key is a code change, which keeps validation,
// type and encryption rules reviewable in one place.
export type SettingValueType = "STRING" | "NUMBER" | "BOOLEAN";

export interface SettingDefinition {
  key: string;
  group: "GENERAL" | "AUTHENTICATION" | "EMAIL" | "WHATSAPP" | "FEATURES" | "RETENTION" | "AI" | "AI_DATA" | "BACKUP" | "GDRIVE_BACKUP" | "PUSH" | "VOICE" | "TEMPLATE_HUB";
  label: string;
  valueType: SettingValueType;
  encrypted: boolean;
  schema: z.ZodTypeAny;
  defaultValue?: string;
  choices?: readonly string[]; // D-183: a comma-separated list chosen with checkboxes
}

export const SETTING_DEFINITIONS: readonly SettingDefinition[] = [
  { key: "general.app_name", group: "GENERAL", label: "Application name", valueType: "STRING", encrypted: false, schema: z.string().trim().min(1).max(150), defaultValue: "ARS CMS" },
  { key: "general.escalation_levels", group: "GENERAL", label: "Escalation levels for late approvals (1 = manager, 2 = + manager's manager, 3 = one more)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(1).max(3), defaultValue: "2" },
  // Unified prompt (BD-3): over-budget requests warn by default; BLOCK is an owner decision.
  { key: "general.budget_policy", group: "GENERAL", label: "Over-budget requests (Warn asks to confirm; Block refuses)", valueType: "STRING", encrypted: false, schema: z.enum(["WARN", "BLOCK"]), defaultValue: "WARN" },
  // FN2: an open request with no activity for this many days is listed as possibly stuck.
  // D-233 (UI states: maintenance): a notice for everyone, e.g. planned
  // downtime. Shown at the top of every page while it is filled in.
  { key: "general.maintenance_notice", group: "GENERAL", label: "Maintenance notice shown to everyone (leave empty for none), e.g. \"ARS will be unavailable on Sunday 10:00 am – 12:00 pm for an upgrade.\"", valueType: "STRING", encrypted: false, schema: z.string().trim().max(300) },
  // D-246 (audit OPS-08): the off-site copy of each daily backup (S3-compatible storage; encrypted backups only).
  { key: "backup.offsite_enabled", group: "BACKUP", label: "Copy each daily backup off-site (needs BACKUP_ENCRYPTION_KEY on the server)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF"]), defaultValue: "OFF" },
  { key: "backup.s3_endpoint", group: "BACKUP", label: "Storage endpoint (https://…, e.g. https://<account>.r2.cloudflarestorage.com or https://s3.ap-south-1.amazonaws.com)", valueType: "STRING", encrypted: false, schema: z.string().trim().url().startsWith("https://").max(300) },
  { key: "backup.s3_region", group: "BACKUP", label: "Region (\"auto\" for Cloudflare R2)", valueType: "STRING", encrypted: false, schema: z.string().trim().min(1).max(50), defaultValue: "auto" },
  { key: "backup.s3_bucket", group: "BACKUP", label: "Bucket", valueType: "STRING", encrypted: false, schema: z.string().trim().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, "Use the bucket's name (lower-case letters, numbers, dots and hyphens).") },
  { key: "backup.s3_access_key_id", group: "BACKUP", label: "Access key ID (a key that may only write to this bucket)", valueType: "STRING", encrypted: false, schema: z.string().trim().min(1).max(200) },
  { key: "backup.s3_secret_access_key", group: "BACKUP", label: "Secret access key", valueType: "STRING", encrypted: true, schema: z.string().trim().min(1).max(200) },
  // v1.81.0 (D-408): scheduled full packages (database + attachments + secrets), encrypted with BACKUP_ENCRYPTION_KEY (no person types a passphrase at night).
  { key: "backup.package_schedule", group: "BACKUP", label: "Scheduled full package (database, every attachment and the server secrets; needs BACKUP_ENCRYPTION_KEY)", valueType: "STRING", encrypted: false, schema: z.enum(["OFF", "DAILY", "WEEKLY"]), defaultValue: "OFF" },
  { key: "backup.package_keep", group: "BACKUP", label: "Scheduled packages to keep on the server (older ones are deleted)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(1).max(60), defaultValue: "7" },
  { key: "backup.package_drive", group: "BACKUP", label: "Also copy each scheduled package to the Google Drive folder (set up under Google Drive backup)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF"]), defaultValue: "OFF" },
  // D-252: phone and desktop notifications (Web Push with VAPID). The keys are made by
  // "Generate keys" on this page; the private key is stored encrypted and never leaves the server.
  // DR-08 (owner, 2 Nov 2026): the encrypted daily backup copied to an ARS Google Drive folder by a service account.
  { key: "backup.gdrive_enabled", group: "GDRIVE_BACKUP", label: "Copy each encrypted daily backup to Google Drive (needs BACKUP_ENCRYPTION_KEY on the server)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF"]), defaultValue: "OFF" },
  { key: "backup.gdrive_service_account_json", group: "GDRIVE_BACKUP", label: "Service-account key (paste the whole JSON key file from Google Cloud)", valueType: "STRING", encrypted: true, schema: z.string().trim().max(10_000).refine((value) => { try { const key = JSON.parse(value) as { type?: unknown; client_email?: unknown; private_key?: unknown }; return key.type === "service_account" && typeof key.client_email === "string" && typeof key.private_key === "string"; } catch { return false; } }, "Paste the whole service-account JSON key file.") },
  { key: "backup.gdrive_folder_id", group: "GDRIVE_BACKUP", label: "Drive folder id (the part after /folders/ in the folder's address; a folder in a shared drive, with the service account as Content manager)", valueType: "STRING", encrypted: true, schema: z.string().trim().regex(/^[A-Za-z0-9_-]{10,200}$/, "Use the folder id: the part after /folders/ in its address.") },
  { key: "backup.gdrive_keep", group: "GDRIVE_BACKUP", label: "Copies to keep in the folder (older copies this app made are deleted)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(1).max(90), defaultValue: "14" },
  { key: "push.enabled", group: "PUSH", label: "Phone and desktop notifications (Web Push)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF"]), defaultValue: "ON" },
  { key: "push.vapid_public_key", group: "PUSH", label: "VAPID public key (made by Generate keys; shared with browsers)", valueType: "STRING", encrypted: false, schema: z.string().trim().regex(/^[A-Za-z0-9_-]{80,100}$/, "Use Generate keys.") },
  { key: "push.vapid_private_key", group: "PUSH", label: "VAPID private key (made by Generate keys)", valueType: "STRING", encrypted: true, schema: z.string().trim().regex(/^[A-Za-z0-9_-]{40,50}$/, "Use Generate keys.") },
  { key: "push.vapid_subject", group: "PUSH", label: "Contact for the push services (mailto: or https:)", valueType: "STRING", encrypted: false, schema: z.string().trim().regex(/^(mailto:\S+@\S+|https:\/\/\S+)$/, "Use mailto:address or an https:// address."), defaultValue: "mailto:itadmin@arssteels.co.in" },
  { key: "push.lock_screen_detail", group: "PUSH", label: "What a notification shows on a lock screen: TITLE = the title and a short line without amounts or names of fields; FULL = the message as in the Inbox; GENERIC = only \"New in ARS CMS\"", valueType: "STRING", encrypted: false, schema: z.enum(["TITLE", "FULL", "GENERIC"]), defaultValue: "TITLE" },
  // D-247 (audit FI-D01, BD-5): off until the Super Admin switches it on (it sends real email).
  { key: "general.hod_weekly_report", group: "GENERAL", label: "Weekly report to each head of department (Mondays from 9:00, by email: their department's requests in the last 7 days)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF"]), defaultValue: "OFF" },
  // v1.100.0 (D-520, D-525): the daily overdue report. Off until the Super Admin switches it on (it sends real email).
  { key: "general.overdue_report", group: "GENERAL", label: "Daily overdue report (each person with something overdue gets one email and PDF of only their own overdue approvals, requests sent back for changes and not answered, tasks, project tasks, tickets and meeting items, on India working days; try Send me a preview below first)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF"]), defaultValue: "OFF" },
  { key: "general.overdue_report_hour", group: "GENERAL", label: "Overdue report send hour (India time, 5 to 12; a late job run still sends that day, a missed day is not sent later)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(5).max(12), defaultValue: "9" },
  { key: "general.overdue_report_pdf", group: "GENERAL", label: "Attach the PDF to the overdue report", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF"]), defaultValue: "ON" },
  { key: "general.overdue_report_cc_manager", group: "GENERAL", label: "Copy the reporting manager on the overdue report (CC on the same email; the department's head when the person has no active manager)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF"]), defaultValue: "ON" },
  // v1.110.0 (D-640): the same report on WhatsApp (templates in Connections → WhatsApp). Email by default, so nothing changes until it is switched.
  { key: "general.overdue_report_channel", group: "GENERAL", label: "Overdue report channel (Email; WhatsApp: the person's PDF and, for managers, one team PDF of their team (direct reports or whole line, per their user record) who have something overdue; Both)", valueType: "STRING", encrypted: false, schema: z.enum(["EMAIL", "WHATSAPP", "BOTH"]), defaultValue: "EMAIL" },
  // v1.113.0 (D-661): requests sent back for changes join the overdue report after this many working days with the requester.
  { key: "general.overdue_report_sent_back_days", group: "GENERAL", label: "Overdue report: working days a requester has to answer a request sent back for changes before it is listed under Sent Back for Changes (1 to 30; weekly offs and holidays skipped)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(1).max(30), defaultValue: "2" },
  // v1.127.0 (D-765, D-770): a "Make changes" task for the requester when an approver sends a request back. On by default.
  { key: "general.changes_task", group: "GENERAL", label: "Create a task for the requester when changes are requested (a \"Make changes\" task in Task Management, due by the respond-by date and time the approver chose; it closes when the request is resubmitted, or is cancelled when the request stops waiting for changes)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF"]), defaultValue: "ON" },
  // v1.129.0 (D-801, D-802): voice dictation (Admin → Set-up → Voice dictation; also here). The browser's own
  // speech recognition only: ARS-CMS receives and stores no audio. On by default (owner's spec, 27 Dec 2026).
  { key: "voice.enabled", group: "VOICE", label: "Voice dictation (a microphone in text fields; the browser turns speech into text)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF"]), defaultValue: "ON" },
  { key: "voice.privacy_mode", group: "VOICE", label: "Where speech is recognised (AUTO = on the device when the browser can, otherwise the browser's speech service after a one-time notice; ON_DEVICE_ONLY = on the device only, never the browser's online service: the microphone says \"Not available on this device\" where it can't)", valueType: "STRING", encrypted: false, schema: z.enum(["AUTO", "ON_DEVICE_ONLY"]), defaultValue: "AUTO" },
  { key: "voice.excluded_fields", group: "VOICE", label: "Fields without a microphone (one per line: a field name or a CSS selector; passwords, codes, dates, numbers and choices never have one)", valueType: "STRING", encrypted: false, schema: z.string().max(10_000).refine((value) => invalidExclusionLines(value).length === 0, "Use one field name or simple CSS selector per line (up to 200 characters each)."), defaultValue: "" },
  { key: "general.stuck_idle_days", group: "GENERAL", label: "Days without activity before a request is listed as possibly stuck", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(1).max(90), defaultValue: "7" },
  // Feature switches (Addendum B, D-124): ON, OFF, or IT_ONLY for a trial with
  // the IT team first. A switch only hides or shows a feature; who may see
  // what is still decided by the server-side access checks.
  { key: "features.analytics", group: "FEATURES", label: "Analytics", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF", "IT_ONLY"]), defaultValue: "ON" },
  { key: "features.reports", group: "FEATURES", label: "Reports and downloads", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF", "IT_ONLY"]), defaultValue: "ON" },
  { key: "features.scheduled_reports", group: "FEATURES", label: "Scheduled reports and alerts", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF", "IT_ONLY"]), defaultValue: "ON" },
  { key: "features.amendments", group: "FEATURES", label: "Amendments after approval", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF", "IT_ONLY"]), defaultValue: "ON" },
  // v1.7.0 (A9): downloads for everyone (default), or only people with the
  // "Can export" role (IT and the Super Admin always can).
  { key: "features.exports", group: "FEATURES", label: "Report downloads (By role = only people with the Can export role, plus IT)", valueType: "STRING", encrypted: false, schema: z.enum(["EVERYONE", "ROLE"]), defaultValue: "EVERYONE" },
  // v1.9.0 (owner): the Task and Information modules.
  { key: "features.tasks", group: "FEATURES", label: "Task Management", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF", "IT_ONLY"]), defaultValue: "ON" },
  { key: "features.information", group: "FEATURES", label: "Information Management", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF", "IT_ONLY"]), defaultValue: "ON" },
  // v1.55.0 (D-327): Off until the owner releases it (IT_ONLY = a pilot by the IT team).
  { key: "features.ai", group: "FEATURES", label: "AI module; people also need the AI module ticked on their user page", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF", "IT_ONLY"]), defaultValue: "ON" },
  { key: "features.templates", group: "FEATURES", label: "Request templates and raise again", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF", "IT_ONLY"]), defaultValue: "ON" },
  // v1.61.0 (D-366/D-367): Project Management phase A (tabs for every view, the faster list, row density). Off until IT releases it.
  { key: "features.pm_foundations", group: "FEATURES", label: "Projects A, views and lists: tabs for every view, faster list, row density, task pane, Home widgets (phase A)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF", "IT_ONLY"]), defaultValue: "OFF" },
  { key: "features.pm_planning", group: "FEATURES", label: "Projects B, fields and planning: custom fields, field library, dependency types and auto-shift, editable Timeline, Gantt, week calendar, fuller status updates (phase B)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF", "IT_ONLY"]), defaultValue: "OFF" },
  { key: "features.pm_forms", group: "FEATURES", label: "Projects C, intake forms: forms that turn submissions into tasks, for signed-in people (phase C)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF", "IT_ONLY"]), defaultValue: "OFF" },
  { key: "features.pm_reporting", group: "FEATURES", label: "Projects D, dashboards and workload: project dashboards with charts, and Workload against capacity (phase D)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF", "IT_ONLY"]), defaultValue: "OFF" },
  // v1.68.0 (D-380): project automations (rules with triggers, steps and paths, run on the job runner).
  { key: "features.pm_automations", group: "FEATURES", label: "Projects D, automations: rules that act on a project's tasks when something happens, on a schedule or from a webhook (phase D)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF", "IT_ONLY"]), defaultValue: "OFF" },
  { key: "features.pm_portfolios", group: "FEATURES", label: "Projects D, portfolios: group projects (and other portfolios) to follow their status, task progress, dates and figures in one place (phase D)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF", "IT_ONLY"]), defaultValue: "OFF" },
  // v1.70.0 (D-383): phase E part 1.
  { key: "features.pm_extras", group: "FEATURES", label: "Projects E, templates and extras: complete templates with a gallery, duplicate with choices, import and export (CSV, Excel, JSON), calendar feeds (phase E)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF", "IT_ONLY"]), defaultValue: "OFF" },
  // v1.80.0 (D-407, motion review point 4): page transitions. v1.89.0 (D-420): ON by default; the switch stays as the
  // kill switch. Only a saved row counts as a choice (a save writes a row only when the value differs from the
  // default in force), so an installation that never touched it gets ON, and a saved OFF is respected.
  { key: "features.page_transitions", group: "FEATURES", label: "Page transitions (on by default): the main area fades in with a small rise when the page changes, a request or ticket's title moves into the heading when opened from a list, and focus goes to the new heading (browsers with view transitions; never with Reduce motion; Back and Forward stay instant). Set Off to switch them off for everyone.", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF", "IT_ONLY"]), defaultValue: "ON" },
  // v1.81.0 (D-408, BK-1): the Backup, restore & migrate centre (Super Admin only, whatever the switch). Off until the Super Admin switches it on.
  { key: "features.backup_centre", group: "FEATURES", label: "Backup, restore & migrate centre (Super Admin): full encrypted packages with every attachment and the server secrets, restore with a dry run and a safety snapshot, and moving the system to another server", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF", "IT_ONLY"]), defaultValue: "OFF" },
  // v1.128.0 (D-772): the IT Assets module (asset register, allocation, QR, audits, depreciation, licences). Off until the owner switches it on.
  // v1.131.0 (D-840): Template Hub (default OFF). Off: no menu, and its pages and APIs answer 404.
  { key: "features.template_hub", group: "FEATURES", label: "Template Hub: department-wise Word and PDF templates that people preview and download (Department PCs and IT upload, replace and delete them)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF", "IT_ONLY"]), defaultValue: "OFF" },
  // v1.131.0 (D-843, D-848, D-847): Template Hub limits, edited by the Super Admin.
  { key: "template_hub.max_file_mb", group: "TEMPLATE_HUB", label: "Largest template file that can be uploaded (MB, 1–100)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(1).max(100), defaultValue: "20" },
  { key: "template_hub.bin_retention_days", group: "TEMPLATE_HUB", label: "Keep deleted templates in the Recycle Bin for (days, 1–365); after that the file and its record are removed for good", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(1).max(365), defaultValue: "30" },
  { key: "template_hub.archive_retention_days", group: "TEMPLATE_HUB", label: "Keep the files that a Replace took out of use for (days; 0 = until the template is deleted for good). Nobody can download them.", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(0).max(3650), defaultValue: "90" },
  { key: "features.it_assets", group: "FEATURES", label: "IT Assets: the asset register, allocation and acknowledgement, QR labels and scanning, maintenance, audits, depreciation, disposal, licences and reports (people need an IT Assets role for anything beyond their own assets)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF", "IT_ONLY"]), defaultValue: "OFF" },
  // Retention (FN10, D-126): 0 = not set, keep for ever. Setting a value only
  // changes the dry run; nothing is archived or deleted automatically.
  { key: "retention.requests_years", group: "RETENTION", label: "Keep finished requests for (years; 0 = keep for ever)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(0).max(50), defaultValue: "0" },
  { key: "retention.notifications_days", group: "RETENTION", label: "Keep in-app notifications for (days; 0 = keep for ever)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(0).max(3650), defaultValue: "0" },
  // v1.12.0 (Analytics Center): age buckets for task and information backlogs, in days (e.g. 1,3,7,14 → under 1 day, 1–3, 4–7, 8–14, over 14).
  { key: "analytics.aging_days", group: "GENERAL", label: "Analytics age buckets (days, comma-separated, e.g. 1,3,7,14)", valueType: "STRING", encrypted: false, schema: z.string().trim().regex(/^\d{1,3}(,\d{1,3}){0,5}$/, "Use up to 6 whole numbers of days, separated by commas."), defaultValue: "1,3,7,14" },
  { key: "general.timezone", group: "GENERAL", label: "Timezone", valueType: "STRING", encrypted: false, schema: z.string().trim().min(1).max(100), defaultValue: "Asia/Kolkata" },

  // OTP and sign-in security (P1-12, P1-15, P1-16, P1-17). Safe min/max bounds
  // so nobody can weaken security by accident.
  { key: "auth.otp_length", group: "AUTHENTICATION", label: "OTP length", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(4).max(8), defaultValue: "6" },
  { key: "auth.otp_expiry_seconds", group: "AUTHENTICATION", label: "OTP expiry (seconds)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(60).max(900), defaultValue: "300" },
  { key: "auth.otp_max_attempts", group: "AUTHENTICATION", label: "OTP wrong tries allowed", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(3).max(10), defaultValue: "5" },
  { key: "auth.otp_cooldown_seconds", group: "AUTHENTICATION", label: "OTP resend wait (seconds)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(15).max(300), defaultValue: "30" },
  { key: "auth.otp_max_per_hour", group: "AUTHENTICATION", label: "OTPs per user per hour", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(3).max(20), defaultValue: "5" },
  { key: "auth.password_min_length", group: "AUTHENTICATION", label: "Minimum password length", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(10).max(64), defaultValue: "10" },
  { key: "auth.lockout_threshold", group: "AUTHENTICATION", label: "Wrong passwords before lock", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(3).max(10), defaultValue: "5" },
  { key: "auth.lockout_minutes", group: "AUTHENTICATION", label: "Lock duration (minutes)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(5).max(1440), defaultValue: "15" },
  // v1.8.0 (owner): 30 minutes by default; users and IT admins only, never the Super Admin.
  // D-250 (owner): the daily session. DEVICES = phones, tablets and the installed app; EVERYONE; OFF = the idle rule for all.
  { key: "auth.daily_session_scope", group: "AUTHENTICATION", label: "Daily session (stay signed in until midnight, India time, with no sign-out for inactivity): DEVICES = phones, tablets and the installed app; EVERYONE; OFF", valueType: "STRING", encrypted: false, schema: z.enum(["DEVICES", "EVERYONE", "OFF"]), defaultValue: "DEVICES" },
  { key: "auth.idle_timeout_minutes", group: "AUTHENTICATION", label: "Sign everyone out after no activity (minutes, 5 to 480; the Super Admin too)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(5).max(480), defaultValue: "30" },
  { key: "auth.trusted_device_days", group: "AUTHENTICATION", label: "Remember a device for (days)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(1).max(90), defaultValue: "30" },

  // Email (D-037: Resend). v1.54.8 (owner): or the GoDaddy cPanel mailbox
  // over SMTP (no_reply@cms.arssteels.net), with Resend as a fallback.
  { key: "email.provider", group: "EMAIL", label: "Send email through: RESEND; SMTP (the GoDaddy cPanel mailbox over the network); or SENDMAIL (the hosting's own mail program, no network connection: use it when SMTP says EACCES)", valueType: "STRING", encrypted: false, schema: z.enum(["RESEND", "SMTP", "SENDMAIL"]), defaultValue: "RESEND" },
  { key: "email.sendmail_path", group: "EMAIL", label: "Sendmail program (SENDMAIL only)", valueType: "STRING", encrypted: false, schema: z.string().trim().regex(/^\/[A-Za-z0-9._/-]{1,200}$/, "A full path such as /usr/sbin/sendmail."), defaultValue: "/usr/sbin/sendmail" },
  { key: "email.smtp_host", group: "EMAIL", label: "SMTP server (cPanel → Email Accounts → Connect Devices → Outgoing Server)", valueType: "STRING", encrypted: false, schema: z.string().trim().min(3).max(255).regex(/^[A-Za-z0-9.-]+$/, "A server name such as bom1plzcpnl493872.prod.bom1.secureserver.net."), defaultValue: "bom1plzcpnl493872.prod.bom1.secureserver.net" },
  { key: "email.smtp_port", group: "EMAIL", label: "SMTP port (465 with SSL, or 587 with STARTTLS)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(1).max(65535), defaultValue: "465" },
  { key: "email.smtp_security", group: "EMAIL", label: "SMTP security: SSL (port 465), STARTTLS (port 587), or RELAY (GoDaddy's relay for scripts on the hosting: server localhost or relay-hosting.secureserver.net, port 25, no SSL, no password)", valueType: "STRING", encrypted: false, schema: z.enum(["SSL", "STARTTLS", "RELAY"]), defaultValue: "SSL" },
  { key: "email.smtp_user", group: "EMAIL", label: "SMTP user (the full mailbox address)", valueType: "STRING", encrypted: false, schema: z.string().trim().email(), defaultValue: "no_reply@cms.arssteels.net" },
  { key: "email.smtp_password", group: "EMAIL", label: "SMTP password (the mailbox password)", valueType: "STRING", encrypted: true, schema: z.string().min(1).max(500) },
  { key: "email.smtp_connect_host", group: "EMAIL", label: "Connect through (optional: localhost or 127.0.0.1 if the hosting blocks its own server name; the certificate is still checked against the SMTP server)", valueType: "STRING", encrypted: false, schema: z.string().trim().max(255).regex(/^[A-Za-z0-9.:-]*$/, "A server name or IP address.") },
  { key: "email.smtp_hourly_limit", group: "EMAIL", label: "SMTP emails per hour at most (0 = no limit; above it: Resend if allowed, else sent later)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(0).max(100000), defaultValue: "100" },
  { key: "email.fallback_resend", group: "EMAIL", label: "Use Resend when SMTP fails or the hourly limit is reached (needs the Resend key)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF"]), defaultValue: "ON" },
  { key: "email.resend_api_key", group: "EMAIL", label: "Resend API key", valueType: "STRING", encrypted: true, schema: z.string().min(1).max(500) },
  { key: "email.from_address", group: "EMAIL", label: "From address", valueType: "STRING", encrypted: false, schema: z.string().trim().email(), defaultValue: "no_reply@approval.arssteels.net" },
  // D-080: replies to a notification reach IT, not the no-reply sender.
  { key: "email.reply_to", group: "EMAIL", label: "Reply-to address", valueType: "STRING", encrypted: false, schema: z.string().trim().email(), defaultValue: "itadmin@arssteels.co.in" },
  { key: "email.from_name", group: "EMAIL", label: "From name", valueType: "STRING", encrypted: false, schema: z.string().trim().min(1).max(100), defaultValue: "ARS CMS" },

  // WhatsApp via CEOITBox, the same number and API as the Power BI site (D-036).
  { key: "whatsapp.ceoitbox_base_url", group: "WHATSAPP", label: "CEOITBox base URL", valueType: "STRING", encrypted: false, schema: z.string().trim().url().refine((value) => value.startsWith("https://"), "Use an https:// address: the API key is sent with every call."), defaultValue: "https://official.ceoitbox.com" },
  { key: "whatsapp.ceoitbox_phone_id", group: "WHATSAPP", label: "CEOITBox phone ID (x-phone-id)", valueType: "STRING", encrypted: false, schema: z.string().trim().min(1).max(255), defaultValue: "1057554220785929" },
  { key: "whatsapp.ceoitbox_api_key", group: "WHATSAPP", label: "CEOITBox API key (x-api-key)", valueType: "STRING", encrypted: true, schema: z.string().min(1).max(500) },
  { key: "whatsapp.ceoitbox_timeout_ms", group: "WHATSAPP", label: "Request timeout (ms)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(1000).max(60000), defaultValue: "10000" },
  { key: "whatsapp.ceoitbox_rate_limit_per_minute", group: "WHATSAPP", label: "Send limit per minute", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(1).max(1000), defaultValue: "60" },
  // S8-03: CEOITBox sends delivery/read receipts with this in the x-webhook-secret header.
  { key: "whatsapp.webhook_secret", group: "WHATSAPP", label: "Webhook secret (for delivery receipts)", valueType: "STRING", encrypted: true, schema: z.string().min(24, "Use at least 24 characters.").max(200) },
  { key: "whatsapp.retry_limit", group: "WHATSAPP", label: "Retries for a failed send", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(0).max(10), defaultValue: "3" },
  // v1.110.0 (D-640, D-643): the daily overdue report on WhatsApp (approved in CEOITBox; a new version gets a new name).
  { key: "whatsapp.overdue_template", group: "WHATSAPP", label: "Overdue report template (a person's own overdue PDF)", valueType: "STRING", encrypted: false, schema: z.string().trim().min(1).max(100).regex(/^[a-z0-9_]+$/, "Use lowercase letters, numbers and _ (the name in CEOITBox)."), defaultValue: "ars_overdue_report_pdf_v1" },
  { key: "whatsapp.overdue_team_template", group: "WHATSAPP", label: "Overdue team summary template (a manager's team PDF)", valueType: "STRING", encrypted: false, schema: z.string().trim().min(1).max(100).regex(/^[a-z0-9_]+$/, "Use lowercase letters, numbers and _ (the name in CEOITBox)."), defaultValue: "ars_overdue_team_summary_v1" },
  { key: "whatsapp.ceoitbox_media_shape", group: "WHATSAPP", label: "How a PDF header and a link button are sent to CEOITBox (CEOITBOX: fileUrl, and the button value after the body values, as CEOITBox documents it; FLAT and META are fallbacks). Change only if a test send says the header or button is missing", valueType: "STRING", encrypted: false, schema: z.enum(["CEOITBOX", "FLAT", "META"]), defaultValue: "CEOITBOX" },
  // D-169 (AI module branch): AI providers. Keys are encrypted and never shown
  // back. A provider is usable once it has a key and a model; the active one
  // answers, the fallback answers only when the active one is unavailable.
  { key: "ai.active_provider", group: "AI", label: "Active provider", valueType: "STRING", encrypted: false, schema: z.enum(["NONE", "CLAUDE", "OPENAI", "GROK", "DEEPSEEK", "GROQ", "GEMINI", "NVIDIA"]), defaultValue: "NONE" },
  { key: "ai.fallback_provider", group: "AI", label: "Fallback provider when the active one is unavailable", valueType: "STRING", encrypted: false, schema: z.enum(["NONE", "CLAUDE", "OPENAI", "GROK", "DEEPSEEK", "GROQ", "GEMINI", "NVIDIA"]), defaultValue: "NONE" },
  { key: "ai.claude.api_key", group: "AI", label: "Claude (Anthropic) API key", valueType: "STRING", encrypted: true, schema: z.string().trim().min(10).max(500) },
  { key: "ai.claude.model", group: "AI", label: "Claude model", valueType: "STRING", encrypted: false, schema: z.string().trim().min(2).max(100).regex(/^[\w.:/-]+$/, "Use the model name from the provider's documentation."), defaultValue: "claude-sonnet-5-5" },
  { key: "ai.openai.api_key", group: "AI", label: "ChatGPT (OpenAI) API key", valueType: "STRING", encrypted: true, schema: z.string().trim().min(10).max(500) },
  { key: "ai.openai.model", group: "AI", label: "ChatGPT model (from OpenAI's model list)", valueType: "STRING", encrypted: false, schema: z.string().trim().min(2).max(100).regex(/^[\w.:/-]+$/, "Use the model name from the provider's documentation.") },
  { key: "ai.grok.api_key", group: "AI", label: "Grok (xAI) API key", valueType: "STRING", encrypted: true, schema: z.string().trim().min(10).max(500) },
  { key: "ai.grok.model", group: "AI", label: "Grok model (from xAI's model list)", valueType: "STRING", encrypted: false, schema: z.string().trim().min(2).max(100).regex(/^[\w.:/-]+$/, "Use the model name from the provider's documentation.") },
  { key: "ai.deepseek.api_key", group: "AI", label: "DeepSeek API key", valueType: "STRING", encrypted: true, schema: z.string().trim().min(10).max(500) },
  { key: "ai.deepseek.model", group: "AI", label: "DeepSeek model", valueType: "STRING", encrypted: false, schema: z.string().trim().min(2).max(100).regex(/^[\w.:/-]+$/, "Use the model name from the provider's documentation."), defaultValue: "deepseek-chat" },
  // D-174: Groq, Gemini and NVIDIA (Nemotron), all OpenAI-style.
  { key: "ai.groq.api_key", group: "AI", label: "Groq API key (groq.com, starts with gsk_; not xAI's Grok)", valueType: "STRING", encrypted: true, schema: z.string().trim().min(10).max(500) },
  { key: "ai.groq.model", group: "AI", label: "Groq model (from Groq's model list)", valueType: "STRING", encrypted: false, schema: z.string().trim().min(2).max(100).regex(/^[\w.:/-]+$/, "Use the model name from the provider's documentation."), defaultValue: "openai/gpt-oss-120b" },
  { key: "ai.gemini.api_key", group: "AI", label: "Gemini API key (Google AI Studio)", valueType: "STRING", encrypted: true, schema: z.string().trim().min(10).max(500) },
  { key: "ai.gemini.model", group: "AI", label: "Gemini model (from Google AI Studio's model list)", valueType: "STRING", encrypted: false, schema: z.string().trim().min(2).max(100).regex(/^[\w.:/-]+$/, "Use the model name from the provider's documentation."), defaultValue: "gemini-2.5-flash" },
  { key: "ai.nvidia.api_key", group: "AI", label: "NVIDIA API key (build.nvidia.com, starts with nvapi-)", valueType: "STRING", encrypted: true, schema: z.string().trim().min(10).max(500) },
  { key: "ai.nvidia.model", group: "AI", label: "NVIDIA model (a Nemotron model from build.nvidia.com)", valueType: "STRING", encrypted: false, schema: z.string().trim().min(2).max(100).regex(/^[\w.:/-]+$/, "Use the model name from the provider's documentation."), defaultValue: "nvidia/nemotron-3.5-bolt-e4b" },
  // Which providers may see ARS business data (tool results). Off by default:
  // the Super Admin approves each provider explicitly (D-169, R-06, R-18).
  { key: "ai.claude.business_data", group: "AI", label: "Claude may see business data", valueType: "STRING", encrypted: false, schema: z.enum(["ALLOWED", "NOT_ALLOWED"]), defaultValue: "NOT_ALLOWED" },
  { key: "ai.openai.business_data", group: "AI", label: "ChatGPT may see business data", valueType: "STRING", encrypted: false, schema: z.enum(["ALLOWED", "NOT_ALLOWED"]), defaultValue: "NOT_ALLOWED" },
  { key: "ai.grok.business_data", group: "AI", label: "Grok may see business data", valueType: "STRING", encrypted: false, schema: z.enum(["ALLOWED", "NOT_ALLOWED"]), defaultValue: "NOT_ALLOWED" },
  { key: "ai.deepseek.business_data", group: "AI", label: "DeepSeek may see business data", valueType: "STRING", encrypted: false, schema: z.enum(["ALLOWED", "NOT_ALLOWED"]), defaultValue: "NOT_ALLOWED" },
  { key: "ai.groq.business_data", group: "AI", label: "Groq may see business data", valueType: "STRING", encrypted: false, schema: z.enum(["ALLOWED", "NOT_ALLOWED"]), defaultValue: "NOT_ALLOWED" },
  { key: "ai.gemini.business_data", group: "AI", label: "Gemini may see business data", valueType: "STRING", encrypted: false, schema: z.enum(["ALLOWED", "NOT_ALLOWED"]), defaultValue: "NOT_ALLOWED" },
  { key: "ai.nvidia.business_data", group: "AI", label: "NVIDIA may see business data", valueType: "STRING", encrypted: false, schema: z.enum(["ALLOWED", "NOT_ALLOWED"]), defaultValue: "NOT_ALLOWED" },
  { key: "ai.daily_questions_per_person", group: "AI", label: "Questions per person per day", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(1).max(1000), defaultValue: "50" },
  { key: "ai.max_question_chars", group: "AI", label: "Longest question (characters)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(100).max(20000), defaultValue: "4000" },
  { key: "ai.timeout_seconds", group: "AI", label: "How long to wait for an answer (seconds)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(5).max(180), defaultValue: "60" },
  { key: "ai.conversation_keep_days", group: "AI", label: "Keep AI conversations for (days; 0 keeps them)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(0).max(3650), defaultValue: "365" },
  // Pic bot - ai (D-172): switches and limits. Defaults deny: general chat,
  // combined chat and the emergency stop must be turned on deliberately.
  { key: "ai.emergency_stop", group: "AI", label: "Emergency stop (On refuses every AI request at once; Off for normal use)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF"]), defaultValue: "OFF" },
  { key: "ai.launcher", group: "AI", label: "Floating Pico Bot launcher on every page", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF"]), defaultValue: "ON" },
  { key: "ai.general_chat", group: "AI", label: "General AI chat (non-business questions) for people allowed it", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF"]), defaultValue: "OFF" },
  // v1.119.0 (D-694): ai.combined_chat (D-172, default OFF) is superseded by
  // ai.all_modules_chat: the "All modules" chat is ON unless an administrator
  // switches it off. The old key is kept (history) but no longer read.
  { key: "ai.combined_chat", group: "AI", label: "Combined chat (superseded in v1.119.0 by the All modules chat; not used)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF"]), defaultValue: "OFF" },
  { key: "ai.all_modules_chat", group: "AI", label: "All modules chat (the default Pico Bot chat: every module the person can open, in one answer)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF"]), defaultValue: "ON" },
  { key: "ai.module_modes", group: "AI", choices: ["APPROVAL", "TASK", "INFORMATION", "SALESFORCE"], label: "Module chats available: any of APPROVAL,TASK,INFORMATION,SALESFORCE (comma-separated; empty for none)", valueType: "STRING", encrypted: false, schema: z.string().trim().max(60).regex(/^$|^(APPROVAL|TASK|INFORMATION|SALESFORCE)(,(APPROVAL|TASK|INFORMATION|SALESFORCE))*$/, "Use APPROVAL, TASK, INFORMATION, SALESFORCE separated by commas."), defaultValue: "APPROVAL,TASK,INFORMATION,SALESFORCE" },
  { key: "ai.requests_per_minute", group: "AI", label: "Questions per person per minute", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(1).max(60), defaultValue: "6" },
  { key: "ai.concurrent_per_person", group: "AI", label: "Questions one person may have waiting at once", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(1).max(5), defaultValue: "2" },
  { key: "ai.concurrent_global", group: "AI", label: "Questions sent to providers at once, for everyone (this server)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(1).max(50), defaultValue: "10" },
  { key: "ai.history_turns", group: "AI", label: "Earlier messages sent with each question (context)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(0).max(30), defaultValue: "10" },
  { key: "ai.max_output_tokens", group: "AI", label: "Longest answer (output tokens)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().int().min(100).max(8000), defaultValue: "4000" },
  { key: "ai.price_in_per_million", group: "AI", label: "Your provider price per million input tokens, in ₹ (for the cost estimate; leave empty for none)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().min(0).max(100000) },
  { key: "ai.price_out_per_million", group: "AI", label: "Your provider price per million output tokens, in ₹ (for the cost estimate; leave empty for none)", valueType: "NUMBER", encrypted: false, schema: z.coerce.number().min(0).max(100000) },
  // Salesforce (D-172): OAuth 2.0 web server flow with PKCE, connected once by
  // the Super Admin (Connect Salesforce). Read-only queries, allowlisted
  // objects and fields, Salesforce's own sharing and field security (USER_MODE).
  { key: "ai.salesforce.environment", group: "AI_DATA", label: "Salesforce environment (test in Sandbox first)", valueType: "STRING", encrypted: false, schema: z.enum(["SANDBOX", "PRODUCTION"]), defaultValue: "SANDBOX" },
  { key: "ai.salesforce.my_domain", group: "AI_DATA", label: "Salesforce My Domain login URL (optional, e.g. https://yourcompany--uat.sandbox.my.salesforce.com)", valueType: "STRING", encrypted: false, schema: z.string().trim().url().regex(/^https:\/\/[\w.-]+\.(salesforce|force)\.com\/?$/, "Use your https://….my.salesforce.com address.") },
  { key: "ai.salesforce.client_id", group: "AI_DATA", label: "Salesforce app consumer key", valueType: "STRING", encrypted: true, schema: z.string().trim().min(10).max(300) },
  { key: "ai.salesforce.client_secret", group: "AI_DATA", label: "Salesforce app consumer secret", valueType: "STRING", encrypted: true, schema: z.string().trim().min(10).max(300) },
  { key: "ai.salesforce.scopes", group: "AI_DATA", label: "OAuth scopes (least privilege)", valueType: "STRING", encrypted: false, schema: z.string().trim().regex(/^[a-z_]+( [a-z_]+)*$/, "Space-separated scope names."), defaultValue: "api refresh_token" },
  { key: "ai.salesforce.objects", group: "AI_DATA", label: "Objects and fields Pico Bot may read: * for every object the connected Salesforce user can read, or a list such as Account:Name,Industry;Opportunity:Name,Amount,StageName,CloseDate,AccountId (Id, OwnerId, SystemModstamp are added)", valueType: "STRING", encrypted: false, schema: z.string().trim().max(2000).regex(/^(\*|(\w+:\w+(,\w+)*)(;\w+:\w+(,\w+)*)*)$/, "Use * for every object, or Object:Field,Field;Object:Field.") },
  { key: "ai.salesforce.copy_hourly", group: "AI_DATA", label: "Also copy those objects hourly for the dashboard", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF"]), defaultValue: "OFF" },
  // v1.130.0 (D-827): the Super Admin's switch for project rules that create tasks from Salesforce records (read-only).
  { key: "ai.salesforce.rules", group: "AI_DATA", label: "Project rules may create tasks from Salesforce records (read-only; OFF stops every Salesforce rule and hides the trigger)", valueType: "STRING", encrypted: false, schema: z.enum(["ON", "OFF"]), defaultValue: "ON" },

];

export function findSettingDefinition(key: string): SettingDefinition | undefined {
  return SETTING_DEFINITIONS.find((definition) => definition.key === key);
}
