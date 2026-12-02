import { pageInfo, type PageInfo } from "@/server/analytics/core/paging";
import type { PeopleGroup, PeopleSort, WorkloadRank } from "@/server/analytics/modules/people/spec";

// v1.105.0 (D-578..D-581): People & Departments' pure rules: one person's
// figures (each from its module, kept apart: never added across modules into a
// "productivity score"), the grouping by department / HOD / reporting manager
// (a group's figure is the sum of its people's; a rate is recomputed from the
// summed numerator and denominator, never an average of rates), sorting,
// search, paging, the workload bands and the concentration measure.
export interface PersonFigures {
  // Approvals (Request Register by raiser; period = raised in the period, open / overdue = now)
  raised: number;
  raisedBefore: number;
  raisedOpen: number;
  raisedOverdue: number;
  // Approval steps the person holds (Approver Performance)
  decisions: number;
  decisionMinutes: number; // avg decision hours × decisions × 60 (to recompute a group average)
  waiting: number;
  approvalsOverdue: number;
  // Tasks (Task Register by assignee)
  tasksAssigned: number; // created in the period
  cohortDone: number;
  cohortCancelled: number;
  tasksCompleted: number;
  tasksCompletedBefore: number;
  tasksOpen: number;
  tasksOverdue: number;
  tasksOnTime: number;
  tasksLate: number;
  // Information (Information Register by sender; Acknowledgement Performance by recipient)
  infoPublished: number;
  ackEligible: number;
  acked: number;
  acksPending: number;
  // Meetings (action owners, now)
  actionsOpen: number;
  actionsOverdue: number;
  // Tickets (assignees, now)
  ticketsOpen: number;
  ticketsOverdue: number;
}

export const emptyFigures = (): PersonFigures => ({
  raised: 0,
  raisedBefore: 0,
  raisedOpen: 0,
  raisedOverdue: 0,
  decisions: 0,
  decisionMinutes: 0,
  waiting: 0,
  approvalsOverdue: 0,
  tasksAssigned: 0,
  cohortDone: 0,
  cohortCancelled: 0,
  tasksCompleted: 0,
  tasksCompletedBefore: 0,
  tasksOpen: 0,
  tasksOverdue: 0,
  tasksOnTime: 0,
  tasksLate: 0,
  infoPublished: 0,
  ackEligible: 0,
  acked: 0,
  acksPending: 0,
  actionsOpen: 0,
  actionsOverdue: 0,
  ticketsOpen: 0,
  ticketsOverdue: 0,
});

export function addFigures(into: PersonFigures, from: PersonFigures): PersonFigures {
  for (const key of Object.keys(into) as (keyof PersonFigures)[]) into[key] += from[key];
  return into;
}
export const hasAnyFigure = (f: PersonFigures) => Object.values(f).some((value) => value !== 0);

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);
// Task completion: the Task Analytics rule (created in the period and completed ÷ created − cancelled).
export const completionRate = (f: PersonFigures) => pct(f.cohortDone, f.tasksAssigned - f.cohortCancelled);
// On time: completed in the period by the due date ÷ completed in the period with a due date (Partial, TD-077).
export const onTimeRate = (f: PersonFigures) => pct(f.tasksOnTime, f.tasksOnTime + f.tasksLate);
export const ackRate = (f: PersonFigures) => pct(f.acked, f.ackEligible);
export const avgDecisionHours = (f: PersonFigures) => (f.decisions > 0 ? Math.round((f.decisionMinutes / f.decisions / 60) * 10) / 10 : null);

// Open work now (any module): an open task, a step waiting, an acknowledgement
// pending, an open meeting action or an open ticket assigned.
export const hasOpenWork = (f: PersonFigures) => f.tasksOpen + f.waiting + f.acksPending + f.actionsOpen + f.ticketsOpen > 0;
// Active in the period: raised a request, decided a step, completed a task,
// published information or acknowledged one (of the period's records).
export const activeInPeriod = (f: PersonFigures) => f.raised + f.decisions + f.tasksCompleted + f.infoPublished + f.acked > 0;

export interface PersonRow {
  id: number;
  name: string;
  loginId: string;
  active: boolean;
  departmentId: number; // 0 = none
  department: string | null;
  designation: string | null;
  managerId: number | null;
  manager: string | null;
  hodId: number | null; // the HOD of the person's department today
  hod: string | null;
  figures: PersonFigures;
}

export interface GroupRow {
  key: string;
  group: PeopleGroup;
  id: number | null; // person / department (0 = none) / HOD / manager id; null = none
  label: string;
  people: number; // people in the group (active)
  members: number; // rows (active, plus inactive people with figures)
  department: string | null;
  designation: string | null;
  manager: string | null;
  active: boolean;
  figures: PersonFigures;
}

const NONE: Record<PeopleGroup, string> = { employee: "", department: "No department", hod: "No head of department", manager: "No reporting manager" };

export function groupPeople(rows: readonly PersonRow[], group: PeopleGroup): GroupRow[] {
  if (group === "employee") {
    return rows.map((row) => ({ key: `p${row.id}`, group, id: row.id, label: row.name, people: row.active ? 1 : 0, members: 1, department: row.department, designation: row.designation, manager: row.manager, active: row.active, figures: { ...row.figures } }));
  }
  const map = new Map<string, GroupRow>();
  for (const row of rows) {
    const [id, name] = group === "department" ? [row.departmentId, row.department] : group === "hod" ? [row.hodId, row.hod] : [row.managerId, row.manager];
    const key = `${group}:${id ?? "none"}`;
    const entry =
      map.get(key) ??
      ({ key, group, id: id ?? null, label: id && name ? name : NONE[group], people: 0, members: 0, department: null, designation: null, manager: null, active: true, figures: emptyFigures() } satisfies GroupRow);
    entry.members += 1;
    if (row.active) entry.people += 1;
    addFigures(entry.figures, row.figures);
    map.set(key, entry);
  }
  // Named groups by name; the "none" group last.
  return [...map.values()].sort((a, b) => (a.id ? 0 : 1) - (b.id ? 0 : 1) || a.label.localeCompare(b.label, "en-IN"));
}

// The value a column sorts by.
export function sortValue(row: GroupRow, sort: PeopleSort): string | number | null {
  const f = row.figures;
  switch (sort) {
    case "name":
      return row.label;
    case "department":
      return row.department ?? "";
    case "designation":
      return row.designation ?? "";
    case "manager":
      return row.manager ?? "";
    case "people":
      return row.people;
    case "raised":
      return f.raised;
    case "raised_open":
      return f.raisedOpen;
    case "raised_overdue":
      return f.raisedOverdue;
    case "decisions":
      return f.decisions;
    case "waiting":
      return f.waiting;
    case "approvals_overdue":
      return f.approvalsOverdue;
    case "tasks_assigned":
      return f.tasksAssigned;
    case "tasks_completed":
      return f.tasksCompleted;
    case "tasks_completed_before":
      return f.tasksCompletedBefore;
    case "tasks_open":
      return f.tasksOpen;
    case "tasks_overdue":
      return f.tasksOverdue;
    case "on_time":
      return onTimeRate(f);
    case "completion":
      return completionRate(f);
    case "info_published":
      return f.infoPublished;
    case "ack_rate":
      return ackRate(f);
    case "acks_pending":
      return f.acksPending;
    case "actions_open":
      return f.actionsOpen;
    case "actions_overdue":
      return f.actionsOverdue;
    case "tickets_open":
      return f.ticketsOpen;
    case "tickets_overdue":
      return f.ticketsOverdue;
  }
}

// Stable server-side sort: the column (no value last, whichever way), then the name, then the id.
export function sortGroups(rows: readonly GroupRow[], sort: PeopleSort | null, dir: "asc" | "desc"): GroupRow[] {
  const key = sort ?? "name";
  const sign = dir === "desc" ? -1 : 1;
  return [...rows].sort((a, b) => {
    const left = sortValue(a, key);
    const right = sortValue(b, key);
    if (left === null && right !== null) return 1;
    if (right === null && left !== null) return -1;
    if (left !== null && right !== null && left !== right) {
      const cmp = typeof left === "number" && typeof right === "number" ? left - right : String(left).localeCompare(String(right), "en-IN");
      if (cmp !== 0) return cmp * sign;
    }
    return a.label.localeCompare(b.label, "en-IN") || (a.id ?? 0) - (b.id ?? 0);
  });
}

export function searchGroups(rows: readonly GroupRow[], q: string): GroupRow[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [...rows];
  return rows.filter((row) => [row.label, row.department, row.designation, row.manager].some((value) => value?.toLowerCase().includes(needle)));
}

export function pageOf<T>(rows: readonly T[], page: number, size: number): { rows: T[]; page: PageInfo } {
  const info = pageInfo(rows.length, page, size);
  return { rows: rows.slice(info.offset, info.offset + size), page: info };
}

// Workload bands (people by how many open tasks they hold now).
export const WORKLOAD_BANDS = [
  { key: "0", label: "No open tasks", max: 0 },
  { key: "1-5", label: "1–5 open tasks", max: 5 },
  { key: "6-10", label: "6–10 open tasks", max: 10 },
  { key: "11-20", label: "11–20 open tasks", max: 20 },
  { key: "over20", label: "Over 20 open tasks", max: Number.POSITIVE_INFINITY },
] as const;
export const bandOf = (open: number) => WORKLOAD_BANDS.find((band) => open <= band.max)!.key;

export const rankValue = (f: PersonFigures, rank: WorkloadRank): number =>
  rank === "tasks_open" ? f.tasksOpen : rank === "tasks_overdue" ? f.tasksOverdue : rank === "waiting" ? f.waiting : rank === "acks_pending" ? f.acksPending : rank === "actions_open" ? f.actionsOpen : f.ticketsOpen;

// Workload concentration (D-581): the share of the open items held by the five
// people holding the most (one stated count at a time, never a blend). Null
// when nobody holds any.
export function concentration(values: readonly number[], top = 5): { share: number | null; holders: number; total: number } {
  const held = values.filter((value) => value > 0).sort((a, b) => b - a);
  const total = held.reduce((sum, value) => sum + value, 0);
  if (!total) return { share: null, holders: 0, total: 0 };
  const topSum = held.slice(0, top).reduce((sum, value) => sum + value, 0);
  return { share: Math.round((topSum / total) * 1000) / 10, holders: held.length, total };
}

// The on-time ranking only lists people with enough completed tasks with a due
// date (owner's brief: "no misleading productivity rankings from unweighted counts").
export const MIN_RANK_VOLUME = 5;
