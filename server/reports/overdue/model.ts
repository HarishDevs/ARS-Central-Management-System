import type { TeamReportScope } from "@/server/admin/team-report-scope";
import { createHash } from "node:crypto";
import { formatDate, formatDateTime, formatTime } from "@/lib/format/date";
import { addWorkingDays, type WorkingCalendar } from "@/server/workflows/calendar";

// v1.100.0 (D-519..D-529, owner's brief "Personalised Consolidated Overdue
// Escalation Report", 1 Dec 2026; one level only with the manager in CC,
// D-525). Pure and unit-tested: what an overdue item is, how one person's
// items become ONE immutable snapshot, and the rules the email and the PDF
// both follow (only modules with records, project tables, meeting
// subsections, at most 200 rows per module). The email (render-html.ts) and
// the PDF (render-pdf.ts) are both drawn from the same snapshot, so they
// always hold the same records (D-523).

// v1.113.0 (D-660): SENT_BACK = approval requests an approver sent back for
// changes, now waiting on the requester (their own section, after My Approvals).
export const MODULES = ["APPROVALS", "SENT_BACK", "TASKS", "PROJECTS", "TICKETS", "MEETINGS"] as const;
export type OverdueModule = (typeof MODULES)[number];
export const MEETING_PARTS = ["MOM_ACTIONS", "SCHEDULE", "FOLLOW_UPS"] as const;
export type MeetingPart = (typeof MEETING_PARTS)[number];

export const MODULE_TITLE: Record<OverdueModule, string> = { APPROVALS: "My Approvals", SENT_BACK: "Sent Back for Changes", TASKS: "Tasks", PROJECTS: "Projects", TICKETS: "Tickets", MEETINGS: "Meetings" };
export const PART_TITLE: Record<MeetingPart, string> = { MOM_ACTIONS: "Pending MOM Actions", SCHEDULE: "Overdue Meeting Schedule", FOLLOW_UPS: "Missed Follow-ups" };
// D-524: at most this many rows per module; the rest is "+N more, open ARS CMS".
export const MAX_ROWS_PER_MODULE = 200;

// One overdue record, as the collector reads it (server/reports/overdue/collect.ts).
// `ownerIds` are the CMS user IDs it belongs to (D-521: never names or emails).
export interface OverdueItem {
  key: string; // unique per record: APPROVAL:<step id>, SENT_BACK:<request id>, TASK:<id>, TICKET:<id>, MEETING:<id>, POINT:<id>
  module: OverdueModule;
  part?: MeetingPart; // Meetings only
  ownerIds: number[];
  delegateFor?: { userId: number; name: string } | null; // an approval a delegate sees for the person away
  ref: string; // the number people know it by (request no, task no, ticket no, meeting no)
  title: string;
  dueAt: Date; // the moment it became overdue
  dueIsDay?: boolean; // the due is a calendar day (meeting follow-ups, a ticket's Required date)
  path: string; // /users/... (the full https link is made with APP_BASE_URL)
  priority?: string | null; // enum value (URGENT, HIGH, …)
  status: string; // shown as it is (already a label)
  project?: { id: number; name: string } | null; // Projects only
  meeting?: { no: string; title: string } | null; // Meetings only
  raisedBy?: string;
  department?: string | null;
  assignee?: string; // the responsible person's name
  approver?: string;
  level?: string; // the approval step
  category?: string;
  meetingOwner?: string;
  start?: Date;
  end?: Date;
  // v1.104.0 (D-572; Executive Intelligence, Management Attention): additive,
  // never shown in the report. When the record began (the approval step
  // reached the approver, the task / ticket / point was created, the meeting
  // was set up) for its ageing, and the meeting a meeting item belongs to (so
  // Management-only meetings stay hidden from people not on them).
  createdAt?: Date;
  meetingId?: number;
  // v1.113.0 (D-660): a request sent back for changes: when, and by whom (the
  // approver who asked). dueAt is then the respond-by India day (dueIsDay).
  sentBackAt?: Date;
  sentBackBy?: string;
}

export type CellKind = "id" | "priority" | "overdue" | "status" | "text";
export interface Cell {
  text: string;
  kind?: CellKind;
  tone?: "red" | "amber" | "grey" | "blue";
}
export interface SnapshotRow {
  key: string;
  url: string;
  cells: Cell[];
}
export interface SnapshotTable {
  heading: string | null; // "Project: <name>", a meeting subsection, or none
  part?: MeetingPart;
  projectId?: number;
  columns: string[];
  count: number; // records in this table (before the 200-row cap)
  rows: SnapshotRow[];
  more: number; // records left out by the cap
}
export interface SnapshotSection {
  module: OverdueModule;
  number: number; // 1, 2, … in the order shown (visible modules only)
  title: string;
  count: number;
  tables: SnapshotTable[];
  more: number;
}
export interface SnapshotTile {
  module: OverdueModule;
  label: string;
  count: number;
  sub: string | null;
}
export interface OverdueSnapshot {
  version: 1;
  day: string; // India date of the report
  generatedAt: string; // ISO
  generatedLabel: string; // "01 Dec 2026, 9:00 am (IST)"
  recipient: { id: number; name: string };
  cc: { id: number; name: string; kind: "MANAGER" | "HOD" } | null;
  total: number;
  tiles: SnapshotTile[];
  sections: SnapshotSection[];
  intro: string;
  ccLine: string | null;
  requiredAction: string;
}

const DAY_MS = 86_400_000;
const IST_MS = 330 * 60_000;
export const indiaDay = (moment: Date) => new Date(moment.getTime() + IST_MS).toISOString().slice(0, 10);

// D-524: overdue days are India calendar days: the report day minus the India
// day it fell due (0 = it fell due earlier today).
export function overdueDays(dueAt: Date, now: Date, dueIsDay = false): number {
  const dueDay = dueIsDay ? dueAt.toISOString().slice(0, 10) : indiaDay(dueAt);
  return Math.max(0, Math.round((Date.parse(`${indiaDay(now)}T00:00:00Z`) - Date.parse(`${dueDay}T00:00:00Z`)) / DAY_MS));
}

// v1.113.0 (D-661): how long a sent-back request has waited with the requester,
// in India calendar days (0 = sent back today).
export function daysWaiting(sentBackAt: Date, now: Date): number {
  return Math.max(0, Math.round((Date.parse(`${indiaDay(now)}T00:00:00Z`) - Date.parse(`${indiaDay(sentBackAt)}T00:00:00Z`)) / DAY_MS));
}
const daysText = (days: number) => (days === 0 ? "Today" : `${days} day${days === 1 ? "" : "s"}`);

// v1.113.0 (D-661): when a request sent back for changes counts as overdue.
// It has no due date of its own, so the rule is the report's own one (a due
// that has passed) with a due made from the working calendar: the requester
// has N working days after the India day it was sent back (Super Admin →
// General: general.overdue_report_sent_back_days, default 2; weekly offs and
// holidays skipped, the same calendar as approval response times). It is
// listed from the day after that respond-by day, like the day-based items
// (meeting follow-ups): overdue days = India days past the respond-by day.
export const SENT_BACK_DAYS_DEFAULT = 2;
export function sentBackRespondBy(sentBackAt: Date, days: number, calendar: WorkingCalendar): string {
  return addWorkingDays(indiaDay(sentBackAt), Math.max(1, Math.floor(days)), calendar);
}
export const sentBackIsOverdue = (respondBy: string, now: Date) => indiaDay(now) > respondBy;

export function overdueText(item: Pick<OverdueItem, "dueAt" | "dueIsDay" | "part">, now: Date): string {
  const days = overdueDays(item.dueAt, now, item.dueIsDay);
  if (days >= 1) return `${days} day${days === 1 ? "" : "s"}`;
  // A meeting schedule late today shows hours.
  if (item.part === "SCHEDULE") {
    const hours = Math.max(1, Math.floor((now.getTime() - item.dueAt.getTime()) / 3_600_000));
    return `${hours} hour${hours === 1 ? "" : "s"}`;
  }
  return "Today";
}

// The app's priority names (owner, 10 Nov 2026), for tasks, tickets and meetings.
export const PRIORITY_WORD: Record<string, string> = { URGENT: "Critical", HIGH: "Most Important", IMPORTANT: "Important", ELEVATED: "High", NORMAL: "Normal", LOW: "Low" };
const PRIORITY_TONE: Record<string, Cell["tone"]> = { URGENT: "red", HIGH: "red", IMPORTANT: "amber", ELEVATED: "amber", NORMAL: "grey", LOW: "grey" };
const priorityCell = (value: string | null | undefined): Cell => ({ text: value ? (PRIORITY_WORD[value] ?? value) : "-", kind: "priority", tone: value ? (PRIORITY_TONE[value] ?? "grey") : "grey" });

const day = (value: Date, isDay = false) => (isDay ? formatDate(value.toISOString().slice(0, 10)) : formatDate(value));

// D-521: the columns of each table, as the owner's brief lists the fields.
// The record's link is the Open button at the end of every row.
export const COLUMNS: Record<OverdueModule | MeetingPart, string[]> = {
  APPROVALS: ["Approval ID", "Subject", "Raised By", "Department", "Current Approver", "Approval Level", "Due Date", "Overdue"],
  SENT_BACK: ["Approval ID", "Subject", "Sent Back By", "Approval Level", "Sent Back On", "Days Waiting", "Respond By", "Overdue"],
  TASKS: ["Task ID", "Task Title", "Priority", "Department", "Due Date", "Overdue", "Status"],
  PROJECTS: ["Task ID", "Task Title", "Priority", "Assigned To", "Due Date", "Overdue", "Status"],
  TICKETS: ["Ticket ID", "Category", "Subject", "Priority", "Assigned To", "Target Date", "Overdue", "Status"],
  MEETINGS: [],
  MOM_ACTIONS: ["Meeting", "Action Item", "Assigned To", "Due Date", "Overdue", "Action Status"],
  SCHEDULE: ["Meeting", "Meeting Date", "Start", "End", "Meeting Owner", "Status", "Overdue By"],
  FOLLOW_UPS: ["Meeting", "Follow-up", "Assigned To", "Follow-up Date", "Overdue", "Status"],
};

export function rowCells(item: OverdueItem, now: Date): Cell[] {
  const overdue: Cell = { text: overdueText(item, now), kind: "overdue", tone: "red" };
  const status: Cell = { text: item.status, kind: "status" };
  const due = { text: day(item.dueAt, item.dueIsDay) };
  const meeting = item.meeting ? `${item.meeting.title} (${item.meeting.no})` : "-";
  switch (item.module) {
    case "APPROVALS":
      return [
        { text: item.ref, kind: "id" },
        { text: item.title },
        { text: item.raisedBy ?? "-" },
        { text: item.department ?? "-" },
        { text: item.delegateFor ? `${item.approver ?? "-"} (you as delegate)` : (item.approver ?? "-") },
        { text: item.level ?? "-" },
        due,
        overdue,
      ];
    case "SENT_BACK":
      return [
        { text: item.ref, kind: "id" },
        { text: item.title },
        { text: item.sentBackBy ?? "-" },
        { text: item.level ?? "-" },
        { text: item.sentBackAt ? formatDate(item.sentBackAt) : "-" },
        { text: item.sentBackAt ? daysText(daysWaiting(item.sentBackAt, now)) : "-" },
        due,
        overdue,
      ];
    case "TASKS":
      return [{ text: item.ref, kind: "id" }, { text: item.title }, priorityCell(item.priority), { text: item.department ?? "-" }, due, overdue, status];
    case "PROJECTS":
      return [{ text: item.ref, kind: "id" }, { text: item.title }, priorityCell(item.priority), { text: item.assignee ?? "-" }, due, overdue, status];
    case "TICKETS":
      return [{ text: item.ref, kind: "id" }, { text: item.category ?? "-" }, { text: item.title }, priorityCell(item.priority), { text: item.assignee ?? "-" }, due, overdue, status];
    case "MEETINGS":
      if (item.part === "SCHEDULE")
        return [{ text: meeting, kind: "id" }, { text: formatDate(item.start ?? item.dueAt) }, { text: formatTime(item.start ?? item.dueAt) }, { text: formatTime(item.end ?? item.dueAt) }, { text: item.meetingOwner ?? "-" }, status, overdue];
      if (item.part === "FOLLOW_UPS") return [{ text: meeting, kind: "id" }, { text: item.title }, { text: item.assignee ?? "-" }, due, overdue, status];
      return [{ text: meeting, kind: "id" }, { text: item.title }, { text: item.assignee ?? "-" }, due, overdue, status];
  }
}

// D-522: one record appears once. The collector already puts each task in one
// module (meeting action > ticket's task (left out) > project > task); this
// keeps the first copy of a key if one ever came twice, in module order.
export function dedupe(items: readonly OverdueItem[]): OverdueItem[] {
  const seen = new Set<string>();
  const ordered = [...items].sort((a, b) => MODULES.indexOf(a.module) - MODULES.indexOf(b.module));
  return ordered.filter((item) => (seen.has(item.key) ? false : (seen.add(item.key), true)));
}

// D-521 (security): only the items that belong to this person, by user ID.
export const itemsFor = (items: readonly OverdueItem[], userId: number) => dedupe(items.filter((item) => item.ownerIds.includes(userId)));

// Oldest first (most overdue at the top), then by number.
const byDue = (a: OverdueItem, b: OverdueItem) => a.dueAt.getTime() - b.dueAt.getTime() || a.ref.localeCompare(b.ref);

export function generatedLabel(now: Date): string {
  const text = formatDateTime(now); // "1 Dec 2026, 9:00 am"
  return `${text} (IST)`;
}

export interface SnapshotInput {
  recipient: { id: number; name: string };
  cc: OverdueSnapshot["cc"];
  items: readonly OverdueItem[]; // already only this person's (itemsFor)
  now: Date;
  baseUrl: string;
}

// The one snapshot per person and day (D-523). Null when there is nothing to
// report (D-527: no email, no PDF, nothing logged). Only modules with records
// get a tile and a section; only meeting subsections with records are shown;
// a project gets a table only when it has records (D-524, brief §6).
export function buildSnapshot(input: SnapshotInput): OverdueSnapshot | null {
  const items = dedupe(input.items).sort(byDue);
  if (items.length === 0) return null;
  const base = input.baseUrl.replace(/\/$/, "");
  const row = (item: OverdueItem): SnapshotRow => ({ key: item.key, url: `${base}${item.path}`, cells: rowCells(item, input.now) });
  const sections: SnapshotSection[] = [];
  const tiles: SnapshotTile[] = [];
  for (const mod of MODULES) {
    const mine = items.filter((item) => item.module === mod);
    if (mine.length === 0) continue;
    let groups: { heading: string | null; part?: MeetingPart; projectId?: number; columns: string[]; items: OverdueItem[] }[];
    if (mod === "PROJECTS") {
      const byProject = new Map<number, { name: string; items: OverdueItem[] }>();
      for (const item of mine) {
        const project = item.project ?? { id: 0, name: "Project" };
        const entry = byProject.get(project.id) ?? { name: project.name, items: [] };
        entry.items.push(item);
        byProject.set(project.id, entry);
      }
      groups = [...byProject.entries()]
        .sort((a, b) => a[1].name.localeCompare(b[1].name) || a[0] - b[0])
        .map(([projectId, entry]) => ({ heading: `Project: ${entry.name}`, projectId, columns: COLUMNS.PROJECTS, items: entry.items }));
    } else if (mod === "MEETINGS") {
      groups = MEETING_PARTS.map((part) => ({ heading: PART_TITLE[part], part, columns: COLUMNS[part], items: mine.filter((item) => (item.part ?? "MOM_ACTIONS") === part) })).filter((group) => group.items.length > 0);
    } else groups = [{ heading: null, columns: COLUMNS[mod], items: mine }];
    // D-524: at most 200 rows in the whole module.
    let budget = MAX_ROWS_PER_MODULE;
    const tables: SnapshotTable[] = groups.map((group) => {
      const shown = group.items.slice(0, Math.max(0, budget));
      budget -= shown.length;
      return { heading: group.heading, ...(group.part ? { part: group.part } : {}), ...(group.projectId !== undefined ? { projectId: group.projectId } : {}), columns: group.columns, count: group.items.length, rows: shown.map(row), more: group.items.length - shown.length };
    });
    const visible = tables.filter((table) => table.rows.length > 0 || table.more > 0);
    sections.push({ module: mod, number: sections.length + 1, title: MODULE_TITLE[mod], count: mine.length, tables: visible, more: visible.reduce((sum, table) => sum + table.more, 0) });
    const tileCount = mod === "PROJECTS" ? groups.length : mine.length;
    tiles.push({ module: mod, label: tileLabel(mod, tileCount), count: tileCount, sub: tileSub(mod, mine, groups.length) });
  }
  const cc = input.cc;
  return {
    version: 1,
    day: indiaDay(input.now),
    generatedAt: input.now.toISOString(),
    generatedLabel: generatedLabel(input.now),
    recipient: input.recipient,
    cc,
    total: items.length,
    tiles,
    sections,
    intro: `The following ${items.length === 1 ? "activity assigned to you is" : `${items.length} activities assigned to you are`} overdue and require${items.length === 1 ? "s" : ""} immediate attention.`,
    // D-525 (owner): one line under the greeting naming the person copied.
    ccLine: cc ? `Copied to your ${cc.kind === "MANAGER" ? "reporting manager" : "head of department"}, ${cc.name}.` : null,
    requiredAction: "Kindly review and complete the above overdue items and update their status in ARS CMS at the earliest.",
  };
}

const TILE_WORD: Record<OverdueModule, [string, string]> = { APPROVALS: ["Approval", "Approvals"], SENT_BACK: ["Sent back", "Sent back"], TASKS: ["Task", "Tasks"], PROJECTS: ["Project", "Projects"], TICKETS: ["Ticket", "Tickets"], MEETINGS: ["Meetings", "Meetings"] };
const tileLabel = (module: OverdueModule, count: number) => TILE_WORD[module][count === 1 ? 0 : 1];

function tileSub(module: OverdueModule, items: OverdueItem[], projects: number): string | null {
  // The tile counts projects; the line under it counts their tasks.
  if (module === "PROJECTS") return projects > 0 ? `(${items.length} task${items.length === 1 ? "" : "s"})` : null;
  if (module !== "MEETINGS") return null;
  const count = (part: MeetingPart) => items.filter((item) => (item.part ?? "MOM_ACTIONS") === part).length;
  const words = [
    [count("MOM_ACTIONS"), "MOM"],
    [count("SCHEDULE"), "Overdue"],
    [count("FOLLOW_UPS"), "Follow-up"],
  ]
    .filter(([n]) => Number(n) > 0)
    .map(([n, word]) => `${n} ${word}${word === "Follow-up" && Number(n) > 1 ? "s" : ""}`);
  return `(${words.join(", ")})`;
}

// D-523: what the run log keeps: the record keys in order, the counts per
// module and the hash of the whole snapshot (email and PDF are drawn from it).
export function snapshotKeys(snapshot: OverdueSnapshot): string[] {
  return snapshot.sections.flatMap((section) => section.tables.flatMap((table) => table.rows.map((row) => row.key)));
}
export function snapshotCounts(snapshot: OverdueSnapshot): Record<string, number> {
  return Object.fromEntries(snapshot.sections.map((section) => [section.module, section.count]));
}
export function snapshotHash(snapshot: OverdueSnapshot): string {
  return createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
}
// The snapshot can't change after it is built (both renderers read the same object).
export function freeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) freeze(child);
  }
  return value;
}

export function subjectFor(snapshot: OverdueSnapshot): string {
  return `ACTION REQUIRED: your overdue items in ARS CMS (${snapshot.total}) – ${formatDate(snapshot.day)}`;
}
export const pdfFileName = (snapshot: OverdueSnapshot) => `Overdue_Escalation_Report_${snapshot.day}.pdf`;

// ---- when it is sent (D-519) ------------------------------------------------------------
// Once per India working day, from the set hour (India time). A job run later
// that day still sends; a day with no run is not sent later (the next run is
// another day). Weekly offs and holidays (Working Calendar) send nothing.
export interface DueCalendar {
  isWorkingDay: (day: string) => boolean;
}
export function reportDueDay(now: Date, sendHour: number, calendar: DueCalendar): string | null {
  const local = new Date(now.getTime() + IST_MS);
  const today = local.toISOString().slice(0, 10);
  if (!calendar.isWorkingDay(today)) return null;
  return local.getUTCHours() >= sendHour ? today : null;
}

// ---- who is copied (D-525, owner: "it should be sent to the user and user's the manager") ----
export interface PersonFacts {
  id: number;
  name: string;
  email: string | null;
  active: boolean;
  manager: { id: number; name: string; email: string | null; active: boolean } | null;
  hod: { id: number; name: string; email: string | null; active: boolean } | null;
  // v1.113.0 (D-664): who a team report to this person covers (users.team_report_scope); absent = DIRECT.
  teamReportScope?: TeamReportScope;
}
// The active reporting manager; with none, the active head of the person's
// department; with neither, nobody. Never the person themselves.
export function ccFor(person: PersonFacts, ccOn: boolean): OverdueSnapshot["cc"] {
  if (!ccOn) return null;
  const usable = (who: PersonFacts["manager"]) => Boolean(who && who.active && who.id !== person.id && who.email);
  if (usable(person.manager)) return { id: person.manager!.id, name: person.manager!.name, kind: "MANAGER" };
  if (usable(person.hod)) return { id: person.hod!.id, name: person.hod!.name, kind: "HOD" };
  return null;
}
