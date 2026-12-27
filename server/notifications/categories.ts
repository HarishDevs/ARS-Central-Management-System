// v1.9.0 (owner, D-146): every notification belongs to a module: Approval,
// Task or Information (or System: sign-in, security and operations). Pure.
// New notifications store their category; older ones get it from their event
// type with the same lists, in SQL (CATEGORY_SQL), so both always agree.
// v1.51.1 (owner): Meeting is its own category in the Inbox.
// v1.55.0 (D-326): Tickets is its own category too.
// v1.128.0 (D-787): IT Assets is its own category too.
export type NotificationCategory = "APPROVAL" | "TASK" | "MEETING" | "INFORMATION" | "TICKET" | "ASSET" | "SYSTEM";
export const CATEGORIES: readonly NotificationCategory[] = ["APPROVAL", "TASK", "MEETING", "INFORMATION", "TICKET", "ASSET", "SYSTEM"];
export const CATEGORY_LABEL: Record<NotificationCategory, string> = { APPROVAL: "Approval", TASK: "Task", MEETING: "Meeting", INFORMATION: "Information", TICKET: "Ticket", ASSET: "IT Assets", SYSTEM: "System" };
// The address word for each view (/users/notifications?type=…).
export const CATEGORY_SLUG: Record<NotificationCategory, string> = { APPROVAL: "approvals", TASK: "tasks", MEETING: "meetings", INFORMATION: "information", TICKET: "tickets", ASSET: "assets", SYSTEM: "system" };

// Task Management (not the approval engine's "work" steps, whose
// TASK_ASSIGNED belongs to the approval).
export const TASK_EVENTS: readonly string[] = [
  "WORK_TASK_ASSIGNED",
  "WORK_TASK_UPDATED",
  "WORK_TASK_COMMENT",
  "WORK_TASK_COMPLETED",
  "WORK_TASK_REOPENED",
  "WORK_TASK_CANCELLED",
  "WORK_TASK_DUE_SOON",
  "WORK_TASK_OVERDUE",
  // D-215: Task & Project Management.
  "WORK_TASK_MENTION",
  "WORK_PROJECT_MEMBER",
  "WORK_PROJECT_STATUS",
  "WORK_TASK_DIGEST", // D-218
  // v1.66.0 (D-374): project intake forms (a submission for the project's people; the submitter's confirmation).
  "WORK_FORM_SUBMITTED",
  "WORK_FORM_RECEIVED",
  // v1.68.0 (D-380): project automations ("Notify people" steps; a rule failing or paused).
  "WORK_AUTOMATION",
  "WORK_AUTOMATION_NOTICE",
  // v1.69.0 (D-382): portfolios (added to one; its status updates; a project in it off track).
  "WORK_PORTFOLIO_MEMBER",
  "WORK_PORTFOLIO_STATUS",
  "WORK_PORTFOLIO_ALERT",
  // v1.71.0 (D-384): project messages and @mentions on a project page.
  "WORK_PROJECT_MESSAGE",
  // v1.77.0 (D-404): someone shared their Task Summary with you (read-only).
  "WORK_SUMMARY_SHARED",
  // v1.78.0 (D-405): someone asks to open your Task Summary.
  "WORK_SUMMARY_ACCESS_REQUEST",
  // v1.100.0 (D-526): the daily overdue report (the person's notice; the copied manager's notice).
  "OVERDUE_REPORT",
  "OVERDUE_REPORT_COPY",
  // v1.110.0 (D-640): the same report on WhatsApp (the person's record row; a manager's team summary).
  "OVERDUE_REPORT_WHATSAPP",
  "OVERDUE_TEAM_REPORT",
];
// v1.51.0 (D-300), v1.51.1 (owner): Meeting Management, its own Inbox category.
export const MEETING_EVENTS: readonly string[] = ["MEETING_INVITED", "MEETING_UPDATED", "MEETING_CANCELLED", "MEETING_APPROVAL", "MEETING_DECIDED", "MEETING_PUBLISHED", "MEETING_REMINDER", "MEETING_ACTION"];
// D-252: IT's announcements and management notices sit with Information; its
// system notices and important alerts with System.
// v1.55.0 (D-326): the Ticketing System.
export const TICKET_EVENTS: readonly string[] = ["TICKET_SUBMITTED", "TICKET_NEW", "TICKET_ASSIGNED", "TICKET_UPDATED", "TICKET_INFO_REQUESTED", "TICKET_INFO_PROVIDED", "TICKET_COMMENT", "TICKET_REJECTED", "TICKET_CANCELLED", "TICKET_CONFIRM", "TICKET_CONFIRM_REMINDER", "TICKET_CLOSED", "TICKET_REOPENED"];
// v1.128.0 (D-787): IT Assets (handover to acknowledge, transfers, returns, repairs, audits, reminders).
export const ASSET_EVENTS: readonly string[] = ["ASSET_HANDOVER", "ASSET_ACKNOWLEDGED", "ASSET_TRANSFER", "ASSET_RETURNED", "ASSET_REPAIR", "ASSET_AUDIT", "ASSET_REMINDER", "ASSET_APPROVAL_OUTCOME", "ASSET_EXIT_CLEARANCE"];
export const INFO_EVENTS: readonly string[] = ["INFO_PUBLISHED", "INFO_UPDATED", "INFO_WITHDRAWN", "INFO_ACK_REMINDER", "ADMIN_ANNOUNCEMENT", "ADMIN_MANAGEMENT"];
export const SYSTEM_EVENTS: readonly string[] = [
  "NEW_LOGIN",
  "ACCOUNT_LOCKED",
  "ACCOUNT_SECURED",
  "SECURITY_ALERT",
  "SUPER_ADMIN_SIGNIN",
  "BREAK_GLASS_USED",
  "PASSWORD_CHANGED",
  "WHATSAPP_CHANGED",
  "SIGN_IN_METHOD_CHANGED",
  "SET_PASSWORD_LINK",
  "USER_INVITED",
  "PASSWORD_RESET_LINK",
  "OTP_LOGIN",
  "OPS_ALERT",
  "EXPORT_READY",
  "ANALYTICS_ALERT",
  "PROVIDER_TEST",
  "ADMIN_SYSTEM",
  "ADMIN_IMPORTANT",
  "PUSH_TEST",
];

export function categoryOf(eventType: string): NotificationCategory {
  if (TASK_EVENTS.includes(eventType)) return "TASK";
  if (MEETING_EVENTS.includes(eventType)) return "MEETING";
  if (INFO_EVENTS.includes(eventType)) return "INFORMATION";
  if (TICKET_EVENTS.includes(eventType)) return "TICKET";
  if (ASSET_EVENTS.includes(eventType)) return "ASSET";
  if (SYSTEM_EVENTS.includes(eventType)) return "SYSTEM";
  return "APPROVAL";
}

const quoted = (list: readonly string[]) => list.map((event) => `'${event.replace(/[^A-Z_]/g, "")}'`).join(", ");
// The category of a notification row `n` (stored, or worked out for old rows).
export const CATEGORY_SQL = `COALESCE(n.category, CASE WHEN n.event_type IN (${quoted(TASK_EVENTS)}) THEN 'TASK' WHEN n.event_type IN (${quoted(MEETING_EVENTS)}) THEN 'MEETING' WHEN n.event_type IN (${quoted(INFO_EVENTS)}) THEN 'INFORMATION' WHEN n.event_type IN (${quoted(TICKET_EVENTS)}) THEN 'TICKET' WHEN n.event_type IN (${quoted(ASSET_EVENTS)}) THEN 'ASSET' WHEN n.event_type IN (${quoted(SYSTEM_EVENTS)}) THEN 'SYSTEM' ELSE 'APPROVAL' END)`;

export function parseCategory(value: unknown): NotificationCategory | null {
  if (typeof value !== "string") return null;
  const upper = value.toUpperCase();
  const bySlug = (Object.entries(CATEGORY_SLUG) as [NotificationCategory, string][]).find(([, slug]) => slug === value.toLowerCase());
  if (bySlug) return bySlug[0];
  return (CATEGORIES as readonly string[]).includes(upper) ? (upper as NotificationCategory) : null;
}

// The record a notification is about, from its link when not given.
export type EntityRef = { type: "REQUEST" | "TASK" | "INFO" | "MEETING" | "TICKET"; id: number };
export function entityFromLink(link: string | null | undefined): EntityRef | null {
  if (!link) return null;
  const path = link.replace(/^https?:\/\/[^/]+/, "");
  const patterns: [RegExp, EntityRef["type"]][] = [
    [/^\/users\/requests\/(\d+)/, "REQUEST"],
    [/^\/users\/tasks\/(\d+)/, "TASK"],
    [/^\/users\/information\/(\d+)/, "INFO"],
    [/^\/users\/meetings\/(\d+)/, "MEETING"],
    [/^\/users\/tickets\/(\d+)/, "TICKET"],
  ];
  for (const [pattern, type] of patterns) {
    const match = pattern.exec(path);
    if (match) return { type, id: Number(match[1]) };
  }
  return null;
}

// A stored link (a full URL, for email) as an in-app path; only /users/
// pages, so a notification can never send someone off the site.
export function appPath(link: string | null): string | null {
  if (!link) return null;
  try {
    const url = new URL(link, "https://app.invalid");
    return url.pathname.startsWith("/users/") ? `${url.pathname}${url.search}` : null;
  } catch {
    return null;
  }
}

// D-308 (owner): project notifications are hidden from the Inbox, the bell
// and their counts for people without the Projects module (Super Admin
// excepted) until Projects is switched on for them; they reappear then. Uses
// the notification's own person (n.user_id), so every inbox query can add it.
// v1.94.0 (D-454): notifications about an item in the Super Admin bin are hidden
// too (the bin's active_key; they come back if the item is restored).
export const VISIBLE_TO_MODULES_SQL = `NOT ((n.event_type IN ('WORK_PROJECT_MEMBER', 'WORK_PROJECT_STATUS') OR n.deep_link LIKE '/users/work/projects%') AND NOT EXISTS (SELECT 1 FROM users pu WHERE pu.id = n.user_id AND (FIND_IN_SET('PROJECT', pu.module_access) > 0 OR EXISTS (SELECT 1 FROM user_roles pur JOIN roles pr ON pr.id = pur.role_id WHERE pur.user_id = pu.id AND pr.code = 'SUPER_ADMIN')))) AND NOT EXISTS (SELECT 1 FROM superadmin_bin sb WHERE sb.active_key = CONCAT(n.entity_type, ':', n.entity_id))`;
