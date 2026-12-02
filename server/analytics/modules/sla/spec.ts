import type { QuerySpec } from "@/server/analytics/core/query";
import { PAGE_SIZES } from "@/server/analytics/core/paging";

// v1.105.0 (D-582..D-586; owner's Analytics brief §7 "08 SLA & Compliance",
// Stage 1 audit §3 08 and §8 "v1.105.0"): the SLA & Compliance module's address
// on the shared filter engine. Four tabs. SLA compliance is shown only for the
// modules whose due rules and timestamps exist (approvals, tasks, tickets,
// meetings' MOM); Information has no acknowledgement deadline ("Not
// available"). Every row is one record against its due time, read from the
// module's own scope and rules (Approval Analytics' response-time states,
// the Task Register's due date, Ticket Analytics' timeliness, the meeting's
// MOM due time), so a module's figure here equals the module's own figure.
// Pure and import-free (apart from the page sizes).
export const SLA_TAB_KEYS = ["overview", "modules", "trends", "register"] as const;
export type SlaTab = (typeof SLA_TAB_KEYS)[number];
export const SLA_TABS: { key: SlaTab; label: string }[] = [
  { key: "overview", label: "SLA Overview" },
  { key: "modules", label: "Module Compliance" },
  { key: "trends", label: "SLA Trends" },
  { key: "register", label: "Breach Register" },
];

export const SLA_MODULE_KEYS = ["approvals", "tasks", "tickets", "meetings"] as const;
export type SlaModule = (typeof SLA_MODULE_KEYS)[number];
export const SLA_MODULE_LABEL: Record<SlaModule, string> = { approvals: "Approvals (approval steps)", tasks: "Tasks", tickets: "Tickets", meetings: "Meetings (MOM)" };
export const SLA_MODULE_SHORT: Record<SlaModule, string> = { approvals: "Approvals", tasks: "Tasks", tickets: "Tickets", meetings: "Meetings" };

// The SLA state of one record. Closed: WITHIN (by the due time) or LATE.
// Open now: OVERDUE (past due), APPROACHING (due soon), ON_TRACK, or PAUSED
// (an approval request on hold: its response time is stopped).
export const SLA_STATES = ["WITHIN", "LATE", "OVERDUE", "APPROACHING", "ON_TRACK", "PAUSED"] as const;
export type SlaState = (typeof SLA_STATES)[number];
export const SLA_STATE_LABEL: Record<SlaState, string> = {
  WITHIN: "Met (done by the due time)",
  LATE: "Breached: done late",
  OVERDUE: "Breached: open, past due",
  APPROACHING: "Approaching the due time",
  ON_TRACK: "Open, within time",
  PAUSED: "Paused (request on hold)",
};

// The register's lists (each is the exact set behind a figure).
export const SLA_VIEW_KEYS = ["breached", "late", "overdue", "within", "approaching", "on_track", "paused", "closed", "all"] as const;
export type SlaView = (typeof SLA_VIEW_KEYS)[number];
export const SLA_VIEW_STATES: Record<SlaView, readonly SlaState[]> = {
  breached: ["LATE", "OVERDUE"],
  late: ["LATE"],
  overdue: ["OVERDUE"],
  within: ["WITHIN"],
  approaching: ["APPROACHING"],
  on_track: ["ON_TRACK"],
  paused: ["PAUSED"],
  closed: ["WITHIN", "LATE"],
  all: SLA_STATES,
};
export const SLA_VIEW_LABEL: Record<SlaView, string> = {
  breached: "Breaches (done late, or open past due)",
  late: "Done late",
  overdue: "Open, past due",
  within: "Met the due time",
  approaching: "Approaching the due time",
  on_track: "Open, within time",
  paused: "Paused (on hold)",
  closed: "Done (met or late)",
  all: "Every record with a due time",
};

export const SEVERITY_KEYS = ["high", "medium", "low"] as const;
export type Severity = (typeof SEVERITY_KEYS)[number];
export const SEVERITY_LABEL: Record<Severity, string> = { high: "High (over 7 days)", medium: "Medium (1–7 days)", low: "Low (up to 24 hours)" };

// Comparisons on the SLA Trends tab.
export const SLA_COMPARE_KEYS = ["department", "employee", "module", "priority"] as const;
export type SlaCompare = (typeof SLA_COMPARE_KEYS)[number];
export const SLA_COMPARE_LABEL: Record<SlaCompare, string> = { department: "Department", employee: "Employee", module: "Module", priority: "Priority" };

// Task and ticket priorities (both modules' codes; a priority belongs to its module).
export const SLA_PRIORITY_KEYS = ["LOW", "NORMAL", "ELEVATED", "IMPORTANT", "HIGH", "URGENT"] as const;
export type SlaPriority = (typeof SLA_PRIORITY_KEYS)[number];
export const TASK_PRIORITY_LABEL: Record<string, string> = { LOW: "Low", NORMAL: "Normal", HIGH: "High", URGENT: "Urgent" };
export const TICKET_PRIORITY_NAME: Record<string, string> = { URGENT: "Critical", HIGH: "Most Important", IMPORTANT: "Important", ELEVATED: "High", NORMAL: "Normal" };
export function priorityLabel(module: string, priority: string | null): string {
  if (!priority) return "—";
  if (module === "tickets") return TICKET_PRIORITY_NAME[priority] ?? priority;
  return TASK_PRIORITY_LABEL[priority] ?? priority;
}

export const SLA_SORTS = ["ref", "module", "title", "department", "person", "priority", "due", "done", "breach", "severity", "state"] as const;
export type SlaSort = (typeof SLA_SORTS)[number];

export interface SlaQuery {
  tab: SlaTab;
  module: SlaModule | null;
  view: SlaView;
  severity: Severity | null;
  departmentId: number | null; // the responsible person's department today; 0 = none
  personId: number | null; // the responsible person
  priority: SlaPriority | null;
  compare: SlaCompare;
  q: string;
  sort: SlaSort | null;
  dir: "asc" | "desc";
  page: number;
  size: number;
}

export const SLA_QUERY_SPEC: QuerySpec = {
  defaultPeriod: "30d",
  fields: {
    tab: { kind: "enum", param: "tab", values: SLA_TAB_KEYS, fallback: "overview" },
    module: { kind: "enum", param: "smod", values: SLA_MODULE_KEYS },
    view: { kind: "enum", param: "view", values: SLA_VIEW_KEYS, fallback: "breached" },
    severity: { kind: "enum", param: "sev", values: SEVERITY_KEYS },
    departmentId: { kind: "id", param: "dept", allowZero: true },
    personId: { kind: "id", param: "person" },
    priority: { kind: "enum", param: "prio", values: SLA_PRIORITY_KEYS },
    compare: { kind: "enum", param: "by", values: SLA_COMPARE_KEYS, fallback: "department" },
    q: { kind: "text", param: "q", max: 100 },
    sort: { kind: "enum", param: "sort", values: SLA_SORTS },
    dir: { kind: "dir", param: "dir" },
    page: { kind: "page", param: "page", max: 100_000 },
    size: { kind: "size", param: "size", sizes: PAGE_SIZES, fallback: 10 },
  },
};
