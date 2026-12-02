import { ALL_METRICS, type Metric } from "@/server/analytics/metrics";
import type { ModuleKey } from "@/server/analytics/core/registry";
import { ADMIN_INTELLIGENCE_METRICS } from "@/server/analytics/dictionary/admin";

// v1.101.0 (D-539; owner's brief §15 "one central Metric Dictionary"; Stage 1
// audit §5): the dictionary's v2 schema. Every one of the 91 existing entries
// (server/analytics/metrics.ts 36 + center-metrics.ts 55) is carried over with
// its meaning, formula, inclusions, exclusions, timing, unit, source, scopes,
// reliability and limits UNCHANGED; v2 adds, per entry:
//  - module / modules: the Analytics module(s) showing it (from `board`);
//  - direction: is a rise good (up_good), bad (down_good) or neither (neutral)?
//    The KPI tiles colour a change by it (rising is not automatically good);
//  - timeBasis: working hours (approval response times) or calendar time;
//  - dateBasis: the date a period figure counts by ("now" for current position);
//  - numerator / denominator: for rates, read from the formula;
//  - drill: the register (and view) a number opens, or none;
//  - since: the first date the module's data exists (earlier months show
//    "Not enough historical data available", never 0).
// Pure (no database); the page, the KPI tiles, the docs generator and the
// tests all read it.
export type Direction = "up_good" | "down_good" | "neutral";
export type TimeBasis = "working" | "calendar" | "n/a";

export interface MetricV2 extends Metric {
  id: string; // = key (the brief's "ID")
  module: ModuleKey;
  modules: ModuleKey[];
  direction: Direction;
  timeBasis: TimeBasis;
  dateBasis: string;
  numerator: string | null;
  denominator: string | null;
  drill: string; // "tickets:register:overdue", "approvals:register:raised" … or "none"
  since: string; // YYYY-MM-DD
}

const BOARD_MODULE: [RegExp, ModuleKey][] = [
  [/^Approval analytics$/, "approvals"],
  [/^Executive overview$/, "executive"],
  [/^Task analytics$/, "tasks"],
  [/^Information analytics$/, "information"],
  [/^Meeting analytics$/, "meetings"],
  [/^Ticket analytics$/, "tickets"],
  [/^(Employee|Department) analytics$/, "people"],
  [/^SLA & performance$/, "sla"],
  [/^Trends & forecasts$/, "trends"],
  [/^Data quality$/, "quality"],
];
const modulesOf = (board: string | undefined): ModuleKey[] => {
  const out: ModuleKey[] = [];
  for (const part of (board ?? "Approval analytics").split(",").map((item) => item.trim())) {
    const found = BOARD_MODULE.find(([pattern]) => pattern.test(part))?.[1];
    if (found && !out.includes(found)) out.push(found);
  }
  return out.length ? out : ["approvals"];
};

// A rise is bad for these (time taken, backlog, lateness, rework, failures).
const DOWN_GOOD = new Set([
  "sent_back", "duplicate_overrides", "budget_warnings", "avg_cycle_hours", "avg_decision_hours", "median_cycle_hours", "rework_rate", "withdrawal_rate",
  "overdue_tasks", "overdue_requests", "paused", "awaiting_requester", "blocked", "stuck", "backlog", "overdue_trend", "sla_breaches",
  "x_approval_turnaround", "x_approvals_late", "x_tasks_overdue", "x_tasks_late", "x_info_awaiting", "x_ack_overdue",
  "t_no_due", "t_reopened", "t_postponed", "t_reassigned", "t_cancel_rate", "t_duration", "t_days_late", "t_blocked", "t_aging", "i_ack_time", "i_pending_age",
  "q_checks", "k_reopened", "k_overdue_now", "k_first_response", "k_resolution", "k_ageing",
]);
// A rise is good for these (completion, on time, acknowledgement, satisfaction).
const UP_GOOD = new Set([
  "approved", "approval_rate", "on_time_rate", "first_pass_rate", "x_approval_completion", "x_approvals_completed", "x_tasks_completed", "x_task_completion",
  "x_ack_rate", "t_on_time", "s_task_priority", "i_read_rate", "k_completed", "k_on_time_rate", "k_rating",
]);
// Approval response times are working hours (working calendar, holidays, paused on hold).
const WORKING = new Set(["on_time_rate", "overdue_tasks", "overdue_requests", "due_today", "due_week", "sla_status", "sla_breaches", "overdue_trend", "x_approvals_late"]);

// The register a number opens (the drill-down engine, owner's brief §10).
const DRILL: Record<string, string> = {
  raised: "approvals:register:raised", approved: "approvals:register:approved", rejected: "approvals:register:rejected", withdrawn: "approvals:register:withdrawn",
  open_requests: "approvals:register:open", pending_requests: "approvals:register:pending", overdue_requests: "approvals:register:overdue", awaiting_requester: "approvals:register:awaiting",
  paused: "approvals:register:paused", due_today: "approvals:register:due_today", due_week: "approvals:register:due_week", sent_back: "approvals:register:sent_back", withdrawal_rate: "approvals:register:withdrawn",
  k_raised: "tickets:register:raised", k_completed: "tickets:register:completed", k_reopened: "tickets:register:reopened", k_open_now: "tickets:register:open",
  // v1.104.0 (D-570): the Executive figures open the module registers (the old Overview's entries had no drill).
  x_approvals_completed: "approvals:register:decided", x_approval_completion: "approvals:register:raised", x_tasks_created: "tasks:register:created", x_tasks_completed: "tasks:register:completed",
  x_tasks_open: "tasks:register:open", x_tasks_overdue: "tasks:register:overdue", x_task_completion: "tasks:register:created", x_info_published: "information:register:published",
  k_overdue_now: "tickets:register:overdue", k_awaiting: "tickets:register:awaiting", k_timeliness: "tickets:register:raised+timely", k_closed: "tickets:register:raised+status", k_auto_closed: "tickets:register:raised+status",
};

// The first record of each module (Stage 1 audit §3, 09): earlier months are "not enough history".
export const MODULE_SINCE: Record<ModuleKey, string> = {
  executive: "2026-09-29",
  approvals: "2026-09-29",
  tasks: "2026-10-16",
  information: "2026-10-16",
  meetings: "2026-11-11",
  tickets: "2026-11-18",
  people: "2026-09-29",
  sla: "2026-09-29",
  trends: "2026-09-29",
  quality: "2026-09-29",
};

function ratio(formula: string): { numerator: string | null; denominator: string | null } {
  const parts = formula.split("÷");
  if (parts.length !== 2) return { numerator: null, denominator: null };
  return { numerator: parts[0]!.trim(), denominator: parts[1]!.replace(/×\s*100.*$/, "").trim() };
}

function dateBasisOf(metric: Metric): string {
  if (metric.timing === "Now") return "now (current position; the period doesn't apply)";
  const date = /([a-z_]+\.)?([a-z_]+_(at|on))\b/.exec(metric.source) ?? /([a-z_]+\.)?([a-z_]+_(at|on))\b/.exec(metric.formula);
  return date ? date[0] : "the period of each record (see Source)";
}

export function toV2(metric: Metric): MetricV2 {
  const modules = modulesOf(metric.board);
  const { numerator, denominator } = metric.unit === "percent" ? ratio(metric.formula) : { numerator: null, denominator: null };
  return {
    ...metric,
    id: metric.key,
    module: modules[0]!,
    modules,
    direction: metric.direction ?? (DOWN_GOOD.has(metric.key) ? "down_good" : UP_GOOD.has(metric.key) ? "up_good" : "neutral"),
    timeBasis: metric.timeBasis ?? (WORKING.has(metric.key) ? "working" : metric.unit === "hours" || /ageing|aging|age\b/i.test(metric.key) ? "calendar" : "n/a"),
    dateBasis: dateBasisOf(metric),
    numerator,
    denominator,
    drill: metric.drill ?? DRILL[metric.key] ?? "none",
    since: MODULE_SINCE[modules[0]!],
  };
}

export const DICTIONARY: readonly MetricV2[] = ALL_METRICS.map(toV2);
export const METRIC_V2 = Object.fromEntries(DICTIONARY.map((metric) => [metric.key, metric])) as Record<string, MetricV2>;
export const metricOf = (key: string): MetricV2 | undefined => METRIC_V2[key];
export const directionOf = (key: string): Direction => METRIC_V2[key]?.direction ?? "neutral";

export const DIRECTION_LABEL: Record<Direction, string> = { up_good: "Higher is better", down_good: "Lower is better", neutral: "Neither (informational)" };
export const TIME_BASIS_LABEL: Record<TimeBasis, string> = { working: "Working hours", calendar: "Calendar time", "n/a": "—" };

// Bug 7 of the Stage 1 audit: the four age-bucket schemes, documented in one
// place. Each keeps the labels its page already promises; none is a business rule.
export const AGE_BUCKET_SCHEMES = [
  { key: "approvals", where: "Approval analytics (age since raised, time at the current step)", buckets: "<24 h, 1–2 days, 3–7 days, 8–14 days, 15–30 days, >30 days", source: "server/analytics/semantics.ts AGING_BUCKETS", kind: "time open" },
  { key: "setting", where: "Task and Information analytics (open tasks, pending acknowledgements)", buckets: "the setting analytics.aging_days (default 1, 3, 7, 14 days)", source: "server/analytics/center.ts agingBuckets", kind: "time open" },
  { key: "workload", where: "Admin → Workload", buckets: "<1 day, 1–3 days, 3–7 days, >7 days", source: "server/workload/summary.ts AGE_BANDS", kind: "time open" },
  { key: "meeting_actions", where: "Meeting analytics (open action items by age)", buckets: "not due yet, overdue ≤7 days, 8–30 days, >30 days, done awaiting confirmation", source: "server/analytics/modules/meetings/spec.ts actionAgeing; lib/db/repositories/analytics-meetings.repository.ts actionViewCondition (v1.103.0)", kind: "time overdue" },
] as const;

// v1.107.0 (D-618): the Admin Intelligence (ad_) and AI (ai_) entries, a separate
// list (not in DICTIONARY, so the module glossary and its counts are unchanged).
// Their "module" is the Admin area: "admin" for business figures, "ai" for AI
// system figures, never mixed. KPI tiles read any entry through anyMetricOf.
export type AdminArea = "admin" | "ai";
export interface AdminMetricV2 extends Omit<MetricV2, "module" | "modules"> {
  module: AdminArea;
  modules: AdminArea[];
}
export const ADMIN_DICTIONARY: readonly AdminMetricV2[] = ADMIN_INTELLIGENCE_METRICS.map((metric) => {
  const area: AdminArea = metric.key.startsWith("ai_") ? "ai" : "admin";
  const base = toV2({ ...metric, board: undefined });
  return { ...base, module: area, modules: [area], since: MODULE_SINCE.approvals };
});
const ADMIN_METRIC_V2 = Object.fromEntries(ADMIN_DICTIONARY.map((metric) => [metric.key, metric])) as Record<string, AdminMetricV2>;
export const anyMetricOf = (key: string): MetricV2 | AdminMetricV2 | undefined => METRIC_V2[key] ?? ADMIN_METRIC_V2[key];
