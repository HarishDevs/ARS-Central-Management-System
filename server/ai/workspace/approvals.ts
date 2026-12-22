import "server-only";
import { canViewRequest, countPendingTasksFor, findRequestByNumber, listPendingTasksFor } from "@/lib/db/repositories/approvals.repository";
import { loadBreakdown } from "@/lib/db/repositories/analytics.repository";
import { loadStatusMix } from "@/lib/db/repositories/analytics-more.repository";
import { approvalContext, loadRegister, type ApprovalContext } from "@/server/analytics/modules/approvals/data";
import type { ApprovalView } from "@/server/analytics/modules/approvals/spec";
import { loadRequestView } from "@/server/approvals/view";
import { flatSteps } from "@/server/approvals/step-map";
import { plainText } from "@/lib/richtext/text";
import { capped, href, ist, limitOf, linksOf, moduleAccess, periodRaw, refuseUnless, scopeIds, scopeLabel, ToolRefusal, type AiScope, type Link, type WorkspaceContext } from "@/server/ai/workspace/common";

// v1.119.0 (D-695): Approvals for Pico Bot's All modules chat.
// - waiting_for_me: the person's own queue (listPendingTasksFor: their steps
//   and those they hold as today's delegate), exactly as My Approvals shows it.
// - mine / team: the Analytics request register (approvalContext +
//   loadRegister) in the MINE (requests I raised) or TEAM scope (raised by me
//   or anyone below me, every level, D-538), with its filters, so the rows and
//   counts match Approval Analytics.
// - one request by number: the request page's own check (requester, IT, or
//   canViewRequest) BEFORE the view is loaded, then loadRequestView (levels,
//   people, history; confidential values masked for this viewer).
export const APPROVAL_LIST_VIEWS = ["open", "pending", "overdue", "awaiting", "paused", "due_today", "due_week", "raised", "approved", "rejected", "withdrawn", "decided", "sent_back", "all"] as const;
export type ApprovalListView = (typeof APPROVAL_LIST_VIEWS)[number];
const PERIOD_VIEWS = new Set<string>(["raised", "approved", "rejected", "withdrawn", "decided", "sent_back"]);

async function contextFor(context: WorkspaceContext, scope: AiScope, args: Record<string, unknown>): Promise<ApprovalContext> {
  const viewer = { id: context.person.id, roles: context.person.roles };
  const raw: Record<string, string | undefined> = { scope: scope === "team" ? "TEAM" : "MINE", ...periodRaw(args, "30d"), status: typeof args.status === "string" ? args.status : undefined };
  let built = await approvalContext(viewer, raw);
  if (typeof args.department === "string" && args.department.trim()) {
    const wanted = args.department.trim().toLowerCase();
    const department = built.choices.departments.find((item) => item.name.toLowerCase() === wanted) ?? built.choices.departments.find((item) => item.name.toLowerCase().includes(wanted));
    if (!department) throw new ToolRefusal(`No department called "${args.department}". Departments: ${built.choices.departments.map((item) => item.name).slice(0, 40).join(", ")}.`);
    built = await approvalContext(viewer, { ...raw, department: String(department.id) });
  }
  if (typeof args.priority === "string" && args.priority.trim()) built = { ...built, filter: { ...built.filter, priority: args.priority.trim() } };
  return built;
}

export async function approvalsList(context: WorkspaceContext, args: Record<string, unknown>): Promise<{ result: unknown; links: Link[] }> {
  refuseUnless(await moduleAccess(context), "approvals");
  const limit = limitOf(args.limit);
  if (args.scope === "waiting_for_me") {
    const [items, total] = await Promise.all([listPendingTasksFor(context.person.id, { limit, offset: 0 }), countPendingTasksFor(context.person.id)]);
    const now = Date.now();
    const rows = items.map((item) => ({
      number: item.requestNo,
      title: item.title,
      link: href.request(item.requestId),
      raisedBy: item.requesterName,
      department: item.requesterDepartment ?? null,
      type: item.typeName ?? null,
      step: item.nodeLabel,
      waitingSince: ist(item.createdAt),
      hoursWaiting: Math.max(0, Math.round((now - item.createdAt.getTime()) / 3_600_000)),
      due: ist(item.dueAt),
      overdue: item.overdue,
      onHold: item.onHold,
      forPersonAway: item.forName,
      workStep: item.work,
    }));
    return { result: { scope: "waiting for me (my approval steps, and those I hold as today's delegate; oldest first)", overdueInList: rows.filter((row) => row.overdue).length, ...capped(rows, total, "requests waiting") }, links: linksOf(items, (item) => item.requestNo, (item) => href.request(item.requestId)) };
  }
  const scope: AiScope = args.scope === "team" ? "team" : "mine";
  const view = (APPROVAL_LIST_VIEWS as readonly string[]).includes(String(args.view)) ? (String(args.view) as ApprovalListView) : "open";
  const built = await contextFor(context, scope, args);
  const page = await loadRegister({ ...built, query: { ...built.query, q: typeof args.search === "string" ? args.search.slice(0, 100) : "" } }, view as ApprovalView, limit, 1);
  const ids = await scopeIds(context, scope);
  const rows = page.rows.map((row) => ({
    number: row.requestNo,
    title: row.title,
    link: href.request(row.id),
    type: row.workflowName,
    raisedBy: row.requesterName,
    department: row.departmentName,
    status: row.status,
    raised: ist(row.submittedAt),
    closed: ist(row.closedAt),
    waitingAt: row.currentStep,
    waitingWith: row.currentApprovers,
    stepDue: ist(row.stepDueAt),
    ageDays: Math.round((row.ageHours / 24) * 10) / 10,
  }));
  return {
    result: { scope: `requests raised by ${scopeLabel(scope, ids)}`, list: view, period: PERIOD_VIEWS.has(view) ? built.period.label ?? `${built.period.from} to ${built.period.to}` : "now (the period doesn't apply)", ...capped(rows, page.page.total, "requests") },
    links: linksOf(page.rows, (row) => row.requestNo, (row) => href.request(row.id)),
  };
}

// Counts and groupings (Approval Analytics' own loaders): by status, department or type.
export async function approvalsSummary(context: WorkspaceContext, args: Record<string, unknown>): Promise<{ result: unknown; links: Link[] }> {
  refuseUnless(await moduleAccess(context), "approvals");
  const scope: AiScope = args.scope === "team" ? "team" : "mine";
  const built = await contextFor(context, scope, args);
  const viewer = { id: context.person.id, roles: context.person.roles };
  const ids = await scopeIds(context, scope);
  const groupBy = args.group_by === "department" || args.group_by === "type" ? args.group_by : "status";
  const period = `${built.period.from} to ${built.period.to}`;
  if (groupBy === "status") {
    const mix = await loadStatusMix(built.scope, viewer, built.filter);
    return { result: { scope: `requests raised by ${scopeLabel(scope, ids)}`, raisedIn: period, byStatus: mix, total: Object.values(mix).reduce((sum, value) => sum + value, 0) }, links: [{ label: "Approval Analytics", href: "/users/analytics/approvals" }] };
  }
  const rows = await loadBreakdown(groupBy, built.scope, viewer, built.filter);
  return {
    result: { scope: `requests raised by ${scopeLabel(scope, ids)}`, raisedIn: period, groupedBy: groupBy, note: "open = raised in the period and still open now", rows: rows.map((row) => ({ name: row.name, raised: row.raised, approved: row.approved, rejected: row.rejected, open: row.open, avgTurnaroundHours: row.avgCycleHours === null ? null : Math.round(row.avgCycleHours * 10) / 10 })), groups: rows.length, ...(rows.length >= 25 ? { truncated: true, note2: "Only the 25 largest groups are listed." } : {}) },
    links: [{ label: "Approval Analytics", href: "/users/analytics/approvals" }],
  };
}

export const REQUEST_NUMBER = /^[A-Z][A-Z0-9]{1,9}-\d{4}-\d{3,8}$/;

export async function approvalRequest(context: WorkspaceContext, args: Record<string, unknown>): Promise<{ result: unknown; links: Link[] }> {
  refuseUnless(await moduleAccess(context), "approvals");
  const number = String(args.number ?? "").trim().toUpperCase();
  const notFound = new ToolRefusal(`No request ${number.slice(0, 40)} that this person can see. Say it wasn't found or isn't visible to them; never guess its details.`);
  const record = REQUEST_NUMBER.test(number) ? await findRequestByNumber(number) : null;
  if (!record) throw notFound;
  const person = context.person;
  const admin = person.roles.includes("IT_ADMIN") || person.roles.includes("SUPER_ADMIN");
  // The request page's own rule, checked first (so a refusal is never even loaded).
  if (!(record.requesterId === person.id || admin || (await canViewRequest(record.id, person.id)))) throw notFound;
  const view = await loadRequestView(record.id, { id: person.id, roles: [...person.roles] } as never);
  if (!view) throw notFound;
  const levels = flatSteps(view.stages).map((step) => ({
    level: step.label,
    status: step.status,
    rule: step.rule,
    people: step.people.map((who) => ({ name: who.name, status: who.status, decided: ist(who.decidedAt), ...(who.comment ? { comment: plainText(who.comment).slice(0, 200) } : {}) })),
    started: ist(step.activatedAt),
    finished: ist(step.completedAt),
    ...(step.notTaken ? { notTaken: true } : {}),
  }));
  return {
    result: {
      number: view.requestNo,
      title: view.title,
      link: href.request(view.id),
      type: view.workflowName,
      status: view.status,
      round: view.round,
      raisedBy: view.requesterName,
      priority: view.priority ? (view.priority as { label?: string }).label ?? null : null,
      progress: { summary: view.tracker.headline, detail: view.tracker.detail ?? null, levelsDone: view.tracker.done, levels: view.tracker.total },
      levels: levels.slice(0, 30),
      fields: view.fields.slice(0, 15).map((field) => ({ field: field.label, value: plainText(field.value).slice(0, 300) })),
      confidentialValuesHidden: view.confidentialHidden,
      onHold: view.holdReason ? plainText(view.holdReason).slice(0, 300) : null,
      changesAsked: view.changesComment ? plainText(view.changesComment).slice(0, 300) : null,
      validUntil: ist(view.validUntil),
      history: view.timeline.slice(-15).map((entry) => ({ at: ist(entry.at), what: plainText(entry.text).slice(0, 200) })),
    },
    links: [{ label: view.requestNo, href: href.request(view.id) }],
  };
}
