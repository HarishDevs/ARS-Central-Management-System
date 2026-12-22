import "server-only";
import { loadBreakdown } from "@/lib/db/repositories/analytics.repository";
import { approvalContext, loadOverview as approvalOverview } from "@/server/analytics/modules/approvals/data";
import { taskBoardContext, loadOverview as taskOverview } from "@/server/analytics/modules/tasks/data";
import { infoBoardContext, loadOverview as infoOverview } from "@/server/analytics/modules/information/data";
import { meetingBoardContext, loadOverview as meetingOverview } from "@/server/analytics/modules/meetings/data";
import { ticketBoardContext, loadOverview as ticketOverview } from "@/server/analytics/modules/tickets/data";
import { metricOf } from "@/server/analytics/dictionary";
import { moduleAccess, periodRaw, scopeIds, scopeLabel, ToolRefusal, type AiScope, type Link, type ModuleAccess, type WorkspaceContext } from "@/server/ai/workspace/common";

// v1.119.0 (D-696): one Analytics tool over the Metric Dictionary, so Pico
// Bot's numbers are the Analytics pages' numbers. Each supported metric is
// read from the same module loader and the same field as its KPI tile on the
// module page (the mapping below follows features/analytics/modules/*), in
// the person's MINE or TEAM scope (resolved by the shared scope engine;
// TEAM = the reporting tree, D-538) and the period asked for. The metric's
// meaning, formula and direction come from the dictionary (server/analytics/
// dictionary). A metric whose module the person can't open is refused.
type ModuleKey = "approvals" | "tasks" | "information" | "meetings" | "tickets";
interface Entry {
  module: ModuleKey;
  path: string; // where the tile's value is in the module's overview
  before?: string; // the comparison period's value, when the page shows one
}
export const AI_METRICS: Record<string, Entry> = {
  raised: { module: "approvals", path: "kpis.raised", before: "kpisBefore.raised" },
  approved: { module: "approvals", path: "kpis.approved", before: "kpisBefore.approved" },
  rejected: { module: "approvals", path: "kpis.rejected", before: "kpisBefore.rejected" },
  withdrawn: { module: "approvals", path: "kpis.withdrawn", before: "kpisBefore.withdrawn" },
  sent_back: { module: "approvals", path: "kpis.sentBack", before: "kpisBefore.sentBack" },
  approval_rate: { module: "approvals", path: "kpis.approvalRate", before: "kpisBefore.approvalRate" },
  avg_cycle_hours: { module: "approvals", path: "kpis.avgCycleHours", before: "kpisBefore.avgCycleHours" },
  avg_decision_hours: { module: "approvals", path: "kpis.avgDecisionHours", before: "kpisBefore.avgDecisionHours" },
  open_requests: { module: "approvals", path: "now.openRequests" },
  pending_requests: { module: "approvals", path: "now.pendingRequests" },
  pending_tasks: { module: "approvals", path: "now.pendingTasks" },
  overdue_tasks: { module: "approvals", path: "now.overdueTasks" },
  overdue_requests: { module: "approvals", path: "now.overdueRequests" },
  due_today: { module: "approvals", path: "due.dueToday" },
  due_week: { module: "approvals", path: "due.dueWeek" },
  x_approval_completion: { module: "approvals", path: "cohort.completionRate", before: "cohortBefore.completionRate" },
  median_cycle_hours: { module: "approvals", path: "quality.medianCycleHours", before: "qualityBefore.medianCycleHours" },
  rework_rate: { module: "approvals", path: "quality.reworkRate", before: "qualityBefore.reworkRate" },
  first_pass_rate: { module: "approvals", path: "quality.firstPassRate", before: "qualityBefore.firstPassRate" },
  withdrawal_rate: { module: "approvals", path: "quality.withdrawalRate", before: "qualityBefore.withdrawalRate" },
  x_tasks_created: { module: "tasks", path: "now.createdInPeriod", before: "then.createdInPeriod" },
  x_tasks_completed: { module: "tasks", path: "now.completedInPeriod", before: "then.completedInPeriod" },
  x_tasks_open: { module: "tasks", path: "open" },
  x_tasks_overdue: { module: "tasks", path: "now.overdue" },
  t_due_today: { module: "tasks", path: "now.dueToday" },
  t_due_week: { module: "tasks", path: "now.dueWeek" },
  x_task_completion: { module: "tasks", path: "now.completionRate", before: "then.completionRate" },
  t_cancel_rate: { module: "tasks", path: "now.cancellationRate", before: "then.cancellationRate" },
  t_on_time: { module: "tasks", path: "now.delivery.onTimeRate", before: "then.delivery.onTimeRate" },
  t_blocked: { module: "tasks", path: "now.blocked.count" },
  t2_reopened_tasks: { module: "tasks", path: "reopenedTasks", before: "reopenedBefore" },
  x_info_published: { module: "information", path: "now.published", before: "then.published" },
  i2_ack_required: { module: "information", path: "now.ackRequired", before: "then.ackRequired" },
  i2_acknowledged: { module: "information", path: "recipients.acknowledged", before: "recipientsBefore.acknowledged" },
  i2_ack_pending: { module: "information", path: "recipients.pending", before: "recipientsBefore.pending" },
  x_ack_rate: { module: "information", path: "recipients.ackRate", before: "recipientsBefore.ackRate" },
  i2_opened: { module: "information", path: "recipients.opened", before: "recipientsBefore.opened" },
  m_scheduled: { module: "meetings", path: "now.scheduled", before: "then.scheduled" },
  m_held: { module: "meetings", path: "now.held", before: "then.held" },
  m_cancelled: { module: "meetings", path: "now.cancelled", before: "then.cancelled" },
  m_mom_pending: { module: "meetings", path: "now.momPending", before: "then.momPending" },
  m_mom_approved: { module: "meetings", path: "now.momApproved", before: "then.momApproved" },
  m_actions_created: { module: "meetings", path: "now.actions", before: "then.actions" },
  m_actions_done: { module: "meetings", path: "now.actionsDone", before: "then.actionsDone" },
  m_actions_open: { module: "meetings", path: "now.actionsOpen", before: "then.actionsOpen" },
  m_actions_overdue: { module: "meetings", path: "now.actionsOverdue", before: "then.actionsOverdue" },
  k_raised: { module: "tickets", path: "now.raised", before: "then.raised" },
  k_completed: { module: "tickets", path: "now.completed", before: "then.completed" },
  k_reopened: { module: "tickets", path: "now.reopened", before: "then.reopened" },
  k_open_now: { module: "tickets", path: "openNow" },
  k_overdue_now: { module: "tickets", path: "overdueCount" },
  k_awaiting: { module: "tickets", path: "awaiting" },
  k2_closed_by_date: { module: "tickets", path: "closedByDate", before: "closedByDateBefore" },
};
export const AI_METRIC_KEYS = Object.keys(AI_METRICS);

const MODULE_ACCESS: Record<ModuleKey, keyof ModuleAccess> = { approvals: "approvals", tasks: "tasks", information: "information", meetings: "meetings", tickets: "tickets" };
export const GROUPABLE: Record<string, string[]> = { approvals: ["department", "type"], tickets: ["department"] };

export function pick(data: unknown, path: string): number | null {
  let value: unknown = data;
  for (const part of path.split(".")) value = value && typeof value === "object" ? (value as Record<string, unknown>)[part] : undefined;
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
}

// A metric list the model can read (key: label · module), for the tool's description and refusals.
export function metricCatalogue(): string {
  return AI_METRIC_KEYS.map((key) => `${key} (${metricOf(key)?.name ?? key})`).join("; ");
}

async function overviewOf(module: ModuleKey, context: WorkspaceContext, scope: AiScope, raw: Record<string, string | undefined>): Promise<{ data: unknown; period: { label: string; from: string; to: string }; scopeKind: string; extra?: unknown }> {
  const viewer = { id: context.person.id, roles: context.person.roles };
  const scoped = { ...raw, scope: scope === "team" ? "TEAM" : "MINE" };
  switch (module) {
    case "approvals": {
      const built = await approvalContext(viewer, scoped);
      return { data: await approvalOverview(built), period: built.period, scopeKind: built.scope.kind, extra: built };
    }
    case "tasks": {
      const built = await taskBoardContext(viewer, scoped);
      return { data: await taskOverview(built), period: built.period, scopeKind: built.scope.kind };
    }
    case "information": {
      const built = await infoBoardContext(viewer, scoped);
      return { data: await infoOverview(built), period: built.period, scopeKind: built.scope.kind };
    }
    case "meetings": {
      const built = await meetingBoardContext(viewer, scoped);
      return { data: await meetingOverview(built), period: built.period, scopeKind: built.scope.kind };
    }
    case "tickets": {
      const built = await ticketBoardContext(viewer, scoped);
      // The person's own tickets or their reporting tree's, never the whole organisation (an IT
      // coordinator's Analytics scope): requester or assignee in the scope's people.
      const people = await scopeIds(context, scope);
      const narrowed = { ...built, ticketScope: { all: false as const, peopleIds: people, viewerId: viewer.id, categoryIds: [] } };
      return { data: await ticketOverview(narrowed), period: built.period, scopeKind: built.scope.kind };
    }
  }
}

export async function analyticsMetric(context: WorkspaceContext, args: Record<string, unknown>): Promise<{ result: unknown; links: Link[] }> {
  const access = await moduleAccess(context);
  if (!access.analytics) throw new ToolRefusal("Analytics isn't available to this person, so no metric was read. Say so plainly.");
  const keys = (Array.isArray(args.metrics) ? args.metrics : [args.metric]).map(String).filter(Boolean).slice(0, 6);
  if (!keys.length) throw new ToolRefusal(`Name a metric. Supported: ${metricCatalogue()}`);
  const unknown = keys.filter((key) => !AI_METRICS[key]);
  if (unknown.length) throw new ToolRefusal(`Not supported here: ${unknown.join(", ")}. Supported metrics: ${metricCatalogue()}`);
  const scope: AiScope = args.scope === "team" ? "team" : "mine";
  const raw = periodRaw(args, "30d");
  const ids = await scopeIds(context, scope);
  const modules = [...new Set(keys.map((key) => AI_METRICS[key]!.module))];
  const blocked = modules.filter((module) => !access[MODULE_ACCESS[module]]);
  if (blocked.length) throw new ToolRefusal(`No access to ${blocked.join(", ")} for this person, so those metrics were not read. Say Pico Bot can't see that module for them.`);
  const loaded = new Map(await Promise.all(modules.map(async (module) => [module, await overviewOf(module, context, scope, raw)] as const)));
  const rows = keys.map((key) => {
    const entry = AI_METRICS[key]!;
    const read = loaded.get(entry.module)!;
    const meta = metricOf(key);
    return {
      metric: key,
      label: meta?.name ?? key,
      module: entry.module,
      value: pick(read.data, entry.path),
      previousPeriod: entry.before ? pick(read.data, entry.before) : null,
      unit: meta?.unit ?? null,
      timing: meta?.timing === "Now" ? "now (current position; the period doesn't apply)" : "in the period",
      meaning: meta?.meaning ?? null,
      higherIsBetter: meta ? meta.direction === "up_good" : null,
    };
  });
  const first = loaded.values().next().value!;
  const out: Record<string, unknown> = { scope: `${scopeLabel(scope, ids)} (Analytics ${scope === "team" ? "My team" : "My records"})`, period: `${first.period.label} (${first.period.from} to ${first.period.to})`, metrics: rows };
  // Group by (approvals: department or type, from Approval Analytics' breakdown; tickets: department).
  const groupBy = typeof args.group_by === "string" ? args.group_by : null;
  if (groupBy) {
    const groupModule = AI_METRICS[keys[0]!]!.module;
    if (!(GROUPABLE[groupModule] ?? []).includes(groupBy)) out.groupNote = `Grouping by ${groupBy} isn't available for ${groupModule} here (available: ${Object.entries(GROUPABLE).map(([name, groups]) => `${name}: ${groups.join(", ")}`).join("; ")}).`;
    else if (groupModule === "approvals") {
      const built = loaded.get("approvals")!.extra as Awaited<ReturnType<typeof approvalContext>>;
      const breakdown = await loadBreakdown(groupBy as "department" | "type", built.scope, { id: context.person.id, roles: context.person.roles }, built.filter);
      out.groups = { by: groupBy, of: "requests raised in the period", rows: breakdown.map((row) => ({ name: row.name, raised: row.raised, approved: row.approved, rejected: row.rejected, stillOpen: row.open })) };
    } else {
      const data = loaded.get("tickets")!.data as { departments: { rows: { group: { label: string }; total: number; overdue: number; onTimeRate: number | null }[] } };
      out.groups = { by: "department", of: "tickets raised in the period", rows: data.departments.rows.slice(0, 25).map((row) => ({ name: row.group.label, raised: row.total, overdue: row.overdue, onTimePercent: row.onTimeRate })) };
    }
  }
  return { result: out, links: modules.map((module) => ({ label: `${module[0]!.toUpperCase()}${module.slice(1)} analytics`, href: `/users/analytics/${module}` })) };
}
