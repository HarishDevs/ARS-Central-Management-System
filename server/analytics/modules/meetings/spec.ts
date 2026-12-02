import type { QuerySpec } from "@/server/analytics/core/query";
import { PAGE_SIZES } from "@/server/analytics/core/paging";
import { MEETING_STATUSES, type MeetingStatus } from "@/server/meetings/rules";

// v1.103.0 (D-562; owner's Analytics brief §7 "05 Meeting Analytics", Stage 1
// audit §3 05, bug 9): the Meeting Analytics module's address for the shared
// filter engine. Four tabs; the board-wide filters (meeting type, organising
// department, Coordinator) narrow every figure; the Management group keeps its
// "all meetings" switch (mscope=all, checked again on the server). The register
// has three lists: meetings, action items and action owners, each with its own
// views, search, sort and paging. Pure.
export const MEETING_TAB_KEYS = ["overview", "performance", "actions", "register"] as const;
export type MeetingTab = (typeof MEETING_TAB_KEYS)[number];
export const MEETING_TABS: { key: MeetingTab; label: string }[] = [
  { key: "overview", label: "Overview" },
  { key: "performance", label: "Meeting Performance" },
  { key: "actions", label: "Attendance & Actions" },
  { key: "register", label: "Meeting Register" },
];

export const MEETING_LISTS = ["meetings", "actions", "owners"] as const;
export type MeetingList = (typeof MEETING_LISTS)[number];

// Meetings: period views use the meeting's scheduled start (India date); "all" ignores the period.
export const MEETING_VIEW_KEYS = ["scheduled", "held", "cancelled", "mom_pending", "mom_approved", "extended", "most_extended", "without_mom", "pending_actions", "needs_attention", "all"] as const;
export type MeetingView = (typeof MEETING_VIEW_KEYS)[number];
export const MEETING_VIEW_LABEL: Record<MeetingView, string> = {
  scheduled: "Scheduled in the period",
  held: "Held",
  cancelled: "Cancelled",
  mom_pending: "MOM pending",
  mom_approved: "MOM approved",
  extended: "Extended",
  most_extended: "Most extended",
  without_mom: "Without a MOM",
  pending_actions: "With open action items",
  needs_attention: "Needs attention",
  all: "Every meeting",
};
export const MEETING_PERIOD_VIEWS: readonly MeetingView[] = MEETING_VIEW_KEYS.filter((key) => key !== "all");

// The Coordinator's ticks (null = not answered: never in a rate).
export const MEETING_TICKS = ["points_on_time", "points_late", "started_on_time", "started_late", "ended_on_time", "ended_late", "mom_on_time", "mom_late"] as const;
export type MeetingTick = (typeof MEETING_TICKS)[number];
export const MEETING_TICK_LABEL: Record<MeetingTick, string> = {
  points_on_time: "Points shared in time",
  points_late: "Points not shared in time",
  started_on_time: "Started on time",
  started_late: "Didn't start on time",
  ended_on_time: "Ended on time",
  ended_late: "Didn't end on time",
  mom_on_time: "MOM in time",
  mom_late: "MOM not in time",
};

// Action items. Period views: the original action items (not carried copies)
// of the meetings held or scheduled in the period (not cancelled). "Now" views:
// every action item still open today in any meeting in scope (the latest copy
// of a carried action, its task not cancelled or in the bin): the five ageing
// buckets add up to "now".
export const ACTION_VIEW_KEYS = ["created", "completed", "confirmed", "awaiting", "open", "on_track", "overdue", "cancelled", "now", "now_open", "now_overdue", "not_due", "overdue_7", "overdue_30", "overdue_over30", "to_confirm"] as const;
export type ActionView = (typeof ACTION_VIEW_KEYS)[number];
export const ACTION_VIEW_LABEL: Record<ActionView, string> = {
  created: "Created in the period's meetings",
  completed: "Completed (done or confirmed)",
  confirmed: "Confirmed done",
  awaiting: "Done, awaiting confirmation",
  open: "Still open",
  on_track: "Open, not overdue",
  overdue: "Overdue",
  cancelled: "Task cancelled",
  now: "Open now (any meeting)",
  now_open: "Not done yet (now)",
  now_overdue: "Overdue now",
  not_due: "Not due yet or no due date",
  overdue_7: "Overdue up to 7 days",
  overdue_30: "Overdue 8 to 30 days",
  overdue_over30: "Overdue over 30 days",
  to_confirm: "Done, waiting for confirmation (now)",
};
export const ACTION_PERIOD_VIEWS: readonly ActionView[] = ["created", "completed", "confirmed", "awaiting", "open", "on_track", "overdue", "cancelled"];
export const AGEING_VIEWS = ["not_due", "overdue_7", "overdue_30", "overdue_over30", "to_confirm"] as const satisfies readonly ActionView[];

export const MEETING_REGISTER_SORTS = ["number", "title", "type", "coordinator", "department", "scheduled", "start", "end", "duration", "attendance", "status", "mom_hours", "actions", "overdue_actions", "extension"] as const;
export type MeetingRegisterSort = (typeof MEETING_REGISTER_SORTS)[number];
export const ACTION_REGISTER_SORTS = ["meeting", "action", "owner", "owner_department", "due", "state", "overdue_days"] as const;
export type ActionRegisterSort = (typeof ACTION_REGISTER_SORTS)[number];
export const OWNER_REGISTER_SORTS = ["name", "owner_department", "open", "overdue", "to_confirm"] as const;
export type OwnerRegisterSort = (typeof OWNER_REGISTER_SORTS)[number];
const SORT_KEYS = [...new Set<string>([...MEETING_REGISTER_SORTS, ...ACTION_REGISTER_SORTS, ...OWNER_REGISTER_SORTS])];

export interface MeetingQuery {
  tab: MeetingTab;
  everything: boolean; // mscope=all (applies only to the Management group)
  typeId: number | null;
  departmentId: number | null; // organising department; 0 = none
  coordinatorId: number | null;
  status: MeetingStatus | null;
  tick: MeetingTick | null;
  list: MeetingList;
  view: MeetingView;
  actionView: ActionView;
  ownerId: number | null; // action owner (action list)
  q: string;
  sort: string | null;
  dir: "asc" | "desc";
  page: number;
  size: number;
}

export const MEETING_QUERY_SPEC: QuerySpec = {
  defaultPeriod: "30d",
  fields: {
    tab: { kind: "enum", param: "tab", values: MEETING_TAB_KEYS, fallback: "overview" },
    mscope: { kind: "enum", param: "mscope", values: ["all"] },
    typeId: { kind: "id", param: "mtype" },
    departmentId: { kind: "id", param: "dept", allowZero: true },
    coordinatorId: { kind: "id", param: "coord" },
    status: { kind: "enum", param: "mstatus", values: MEETING_STATUSES },
    tick: { kind: "enum", param: "tick", values: MEETING_TICKS },
    list: { kind: "enum", param: "list", values: MEETING_LISTS, fallback: "meetings" },
    view: { kind: "enum", param: "view", values: MEETING_VIEW_KEYS, fallback: "scheduled" },
    actionView: { kind: "enum", param: "aview", values: ACTION_VIEW_KEYS, fallback: "created" },
    ownerId: { kind: "id", param: "owner" },
    q: { kind: "text", param: "q", max: 100 },
    sort: { kind: "enum", param: "sort", values: SORT_KEYS },
    dir: { kind: "dir", param: "dir" },
    page: { kind: "page", param: "page", max: 100_000 },
    size: { kind: "size", param: "size", sizes: PAGE_SIZES, fallback: 10 },
  },
};

// The parsed address; `mscope` arrives as "all" | null and becomes a boolean.
export function meetingQueryOf(parsed: Record<string, unknown>): MeetingQuery {
  const { mscope, ...rest } = parsed as Omit<MeetingQuery, "everything"> & { mscope: string | null };
  return { ...rest, everything: mscope === "all" };
}

export const isMeetingSort = (value: string | null): value is MeetingRegisterSort => (MEETING_REGISTER_SORTS as readonly string[]).includes(value ?? "");
export const isActionSort = (value: string | null): value is ActionRegisterSort => (ACTION_REGISTER_SORTS as readonly string[]).includes(value ?? "");
export const isOwnerSort = (value: string | null): value is OwnerRegisterSort => (OWNER_REGISTER_SORTS as readonly string[]).includes(value ?? "");

// --- Pure rules (unit-tested) -------------------------------------------------------
const DAY = 86_400_000;
// The five ageing buckets of an open action item (owner's brief §7 05 P3), exactly as before (v1.52.0).
export type AgeingBucket = (typeof AGEING_VIEWS)[number];
export function actionAgeing(action: { doneUnconfirmed: boolean; dueAt: Date | null }, now: Date): AgeingBucket {
  if (action.doneUnconfirmed) return "to_confirm";
  if (!action.dueAt || action.dueAt.getTime() >= now.getTime()) return "not_due";
  const late = now.getTime() - action.dueAt.getTime();
  if (late <= 7 * DAY) return "overdue_7";
  if (late <= 30 * DAY) return "overdue_30";
  return "overdue_over30";
}

// A rate from part and whole (whole numbers, as the old board showed), null without a whole.
export const meetingRate = (part: number, whole: number): number | null => (whole > 0 ? Math.round((part / whole) * 100) : null);
