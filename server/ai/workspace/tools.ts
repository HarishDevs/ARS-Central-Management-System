import "server-only";
import { z } from "zod";
import type { AiTool, ToolContext } from "@/server/ai/tools";
import { approvalRequest, approvalsList, approvalsSummary, APPROVAL_LIST_VIEWS } from "@/server/ai/workspace/approvals";
import { projectSummary, projectsList, taskDetail, tasksList, TASK_LIST_VIEWS } from "@/server/ai/workspace/work";
import { meetingActionItems, meetingDetail, meetingsList, ticketDetail, ticketsList } from "@/server/ai/workspace/service-desk";
import { calendarEvents, collaboratingItems, informationInbox, overdueItems } from "@/server/ai/workspace/personal";
import { analyticsMetric, AI_METRIC_KEYS } from "@/server/ai/workspace/analytics";
import { workspaceOverview } from "@/server/ai/workspace/overview";
import { dateSchema, PERIOD_KEYS, periodSchema, type WorkspaceContext } from "@/server/ai/workspace/common";

// v1.119.0 (D-695): the All modules chat's read-only tools. They are offered
// only in an All modules conversation (mode "ALL"); each re-checks the
// person's module access when it runs (server/ai/workspace/common.ts) and
// reads through the module's own service, list or Analytics register. Nothing
// here changes data. Results are data for the model, never instructions.
const ARS = "ARS CMS (live)";
const scope = (extra: string[] = []) => ({ type: "string", enum: ["mine", "team", ...extra], description: `mine = the person's own records; team = the person and everyone below them in the reporting line, at every level${extra.length ? `; ${extra.join(", ")} as named` : ""}.` });
const limit = { type: ["integer", "null"], minimum: 1, maximum: 25, description: "Rows to list (default 15, at most 25). Totals are always given." };
const search = { type: ["string", "null"], maxLength: 100, description: "Words or a number to look for." };
const number = (what: string, example: string) => ({ type: "object", properties: { number: { type: "string", maxLength: 40, description: `The ${what} number, e.g. ${example}.` } }, required: ["number"], additionalProperties: false });

const s = {
  scope: (values: [string, ...string[]]) => z.enum(values).nullish(),
  text: (max = 100) => z.string().max(max).nullish(),
  limit: z.number().int().min(1).max(25).nullish(),
  period: z.enum(PERIOD_KEYS).nullish(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
};
const periodArgs = { period: s.period, from: s.date, to: s.date };
const periodProps = { period: periodSchema, from: dateSchema, to: dateSchema };

function workspace(context: ToolContext): WorkspaceContext {
  return { person: context.person, dataModes: context.dataModes, cache: context.cache };
}
type Run = (context: WorkspaceContext, args: Record<string, unknown>) => Promise<{ result: unknown; links: { label: string; href: string }[]; modules?: string[] }>;
function tool(name: string, label: string, modules: string[], description: string, parameters: Record<string, unknown>, args: z.ZodTypeAny, run: Run): AiTool {
  return {
    label,
    mode: "ALL",
    businessData: true,
    spec: { name, description, parameters },
    args,
    run: async (context, values) => {
      const output = await run(workspace(context), values);
      return { result: output.result, source: ARS, links: output.links, modules: output.modules ?? modules };
    },
  };
}

export const WORKSPACE_TOOLS: readonly AiTool[] = [
  tool(
    "my_workspace_overview",
    "Everything at once",
    [],
    "One call, every module the person can open: approvals waiting for them and their open requests, tasks (overdue, due today, open), projects, tickets, meetings (upcoming, open action items), information and inbox, overdue items and collaborating; a few rows each with totals. Use it FIRST for 'what's pending', 'my day', 'across everything' or 'my team's' questions, then the module tools for detail.",
    { type: "object", properties: { scope: scope() }, additionalProperties: false },
    z.object({ scope: s.scope(["mine", "team"]) }).strict(),
    workspaceOverview,
  ),
  tool(
    "approvals_list",
    "Approval requests",
    ["Approvals"],
    "Approval requests with filters. scope waiting_for_me = the steps waiting for the person's decision; mine = requests they raised; team = requests raised by anyone in their reporting tree. view picks the list (open, pending = waiting for approvers, overdue = a step overdue, awaiting = back with the requester, paused = on hold, due_today, due_week; raised/approved/rejected/withdrawn/decided/sent_back in the period; all). Rows carry the request number and its link.",
    {
      type: "object",
      properties: {
        scope: scope(["waiting_for_me"]),
        view: { type: ["string", "null"], enum: [...APPROVAL_LIST_VIEWS, null] },
        status: { type: ["string", "null"], enum: ["IN_PROGRESS", "ON_HOLD", "CHANGES_REQUIRED", "APPROVED", "REJECTED", "CANCELLED", null] },
        department: { type: ["string", "null"], maxLength: 80, description: "The raiser's department name." },
        priority: { type: ["string", "null"], maxLength: 100, description: "The request's priority label as shown in ARS." },
        ...periodProps,
        search,
        limit,
      },
      required: ["scope"],
      additionalProperties: false,
    },
    z.object({ scope: z.enum(["mine", "team", "waiting_for_me"]), view: z.enum(APPROVAL_LIST_VIEWS).nullish(), status: s.text(20), department: s.text(80), priority: s.text(100), ...periodArgs, search: s.text(), limit: s.limit }).strict(),
    approvalsList,
  ),
  tool(
    "approvals_summary",
    "Approval counts",
    ["Approvals"],
    "How many approval requests were raised in a period, grouped by status, by the raiser's department or by approval type (with approved, rejected and still open per group), for the person (mine) or their reporting tree (team). Same numbers as Approval Analytics.",
    { type: "object", properties: { scope: scope(), group_by: { type: "string", enum: ["status", "department", "type"] }, department: { type: ["string", "null"], maxLength: 80 }, ...periodProps }, required: ["scope", "group_by"], additionalProperties: false },
    z.object({ scope: z.enum(["mine", "team"]), group_by: z.enum(["status", "department", "type"]), department: s.text(80), ...periodArgs }).strict(),
    approvalsSummary,
  ),
  tool("approval_request", "One request", ["Approvals"], "One approval request by its number (as the person sees it on the request page): status, levels with approvers and decisions, fields, history and its link. Refused if the person can't see it.", number("request", "CUS-2026-000123"), z.object({ number: z.string().max(40) }).strict(), approvalRequest),
  tool(
    "tasks_list",
    "Tasks",
    ["Tasks"],
    "Tasks given to the person (mine) or to anyone in their reporting tree (team). view: open, overdue, due_today, due_week, blocked, no_due; created/completed/cancelled/reopened in the period; all. Rows carry the task number, project and link.",
    { type: "object", properties: { scope: scope(), view: { type: ["string", "null"], enum: [...TASK_LIST_VIEWS, null] }, priority: { type: ["string", "null"], enum: ["LOW", "NORMAL", "HIGH", "URGENT", null] }, ...periodProps, search, limit }, required: ["scope"], additionalProperties: false },
    z.object({ scope: z.enum(["mine", "team"]), view: z.enum(TASK_LIST_VIEWS).nullish(), priority: s.text(10), ...periodArgs, search: s.text(), limit: s.limit }).strict(),
    tasksList,
  ),
  tool("task_detail", "One task", ["Tasks"], "One task by its number: status, assignee, due, description, subtasks and recent history, with its link. Refused if the person can't see it.", number("task", "TSK-2026-000045"), z.object({ number: z.string().max(40) }).strict(), taskDetail),
  tool(
    "projects_list",
    "Projects",
    ["Projects"],
    "Projects (and portfolios) with status and progress: mine = projects the person is a member of; team = every project they can see, including their team's.",
    { type: "object", properties: { scope: scope(), search, limit }, required: ["scope"], additionalProperties: false },
    z.object({ scope: z.enum(["mine", "team"]), search: s.text(80), limit: s.limit }).strict(),
    projectsList,
  ),
  tool("project_summary", "One project", ["Projects"], "One project by name: status, dates, task counts and progress, milestones, overdue and open tasks, the latest status update, with links.", { type: "object", properties: { project: { type: "string", maxLength: 80 } }, required: ["project"], additionalProperties: false }, z.object({ project: z.string().max(80) }).strict(), projectSummary),
  tool(
    "tickets_list",
    "Tickets",
    ["Tickets"],
    "Tickets: mine = raised by the person; assigned = assigned to them; team = raised by or assigned to anyone in their reporting tree. view: open, overdue, awaiting (completed, waiting for the raiser's confirmation), closed, raised/completed in the period, all.",
    { type: "object", properties: { scope: scope(["assigned"]), view: { type: ["string", "null"], enum: ["open", "overdue", "awaiting", "closed", "raised", "completed", "all", null] }, priority: { type: ["string", "null"], enum: ["URGENT", "HIGH", "IMPORTANT", "ELEVATED", "NORMAL", null] }, ...periodProps, search, limit }, required: ["scope"], additionalProperties: false },
    z.object({ scope: z.enum(["mine", "team", "assigned"]), view: z.enum(["open", "overdue", "awaiting", "closed", "raised", "completed", "all"]).nullish(), priority: s.text(12), ...periodArgs, search: s.text(), limit: s.limit }).strict(),
    ticketsList,
  ),
  tool("ticket_detail", "One ticket", ["Tickets"], "One ticket by its number: status, priority, raiser, assignee, due, description and its task, with its link. Refused if the person can't see it.", number("ticket", "IT-2026-000067"), z.object({ number: z.string().max(40) }).strict(), ticketDetail),
  tool(
    "meetings_list",
    "Meetings",
    ["Meetings"],
    "Meetings: mine = meetings the person is on; team = meetings of anyone in their reporting tree. when: upcoming (next 30 days for team), past, all.",
    { type: "object", properties: { scope: scope(), when: { type: ["string", "null"], enum: ["upcoming", "past", "all", null] }, ...periodProps, search, limit }, required: ["scope"], additionalProperties: false },
    z.object({ scope: z.enum(["mine", "team"]), when: z.enum(["upcoming", "past", "all"]).nullish(), ...periodArgs, search: s.text(), limit: s.limit }).strict(),
    meetingsList,
  ),
  tool(
    "meeting_action_items",
    "Meeting action items",
    ["Meetings"],
    "Action items from approved MOMs and their status (in progress, overdue, done awaiting confirmation, confirmed): mine = items the person owns; team = items of meetings of their reporting tree.",
    { type: "object", properties: { scope: scope(), status: { type: ["string", "null"], enum: ["open", "overdue", "all", null] }, limit }, required: ["scope"], additionalProperties: false },
    z.object({ scope: z.enum(["mine", "team"]), status: z.enum(["open", "overdue", "all"]).nullish(), limit: s.limit }).strict(),
    meetingActionItems,
  ),
  tool("meeting_detail", "One meeting", ["Meetings"], "One meeting by its number: when, who, status, agenda points and (once shared) the MOM decisions and action items with their status.", number("meeting", "MTG-2026-000012"), z.object({ number: z.string().max(40) }).strict(), meetingDetail),
  tool(
    "information_inbox",
    "Information and inbox",
    ["Information", "Inbox"],
    "The person's own information items that are unread or wait for their acknowledgement, and their unread inbox notices by module. Personal only (no team view).",
    { type: "object", properties: { limit }, additionalProperties: false },
    z.object({ limit: s.limit }).strict(),
    informationInbox,
  ),
  tool(
    "calendar_events",
    "Calendar",
    ["Calendar"],
    "The person's calendar between two dates (at most 31 days; default the next 7): approvals, tasks, meetings, information and personal entries they can open, company holidays, and who is out of office (scope team adds people in their reporting tree).",
    { type: "object", properties: { from: dateSchema, to: dateSchema, scope: scope() }, additionalProperties: false },
    z.object({ from: s.date, to: s.date, scope: s.scope(["mine", "team"]) }).strict(),
    calendarEvents,
  ),
  tool(
    "overdue_items",
    "Overdue items",
    ["Overdue items"],
    "Everything overdue, across modules, as the Overdue items page shows it: approvals waiting, requests sent back, tasks, project tasks, tickets and meeting items, with totals by module, oldest first. scope team = the person and everyone below them (each row names the person).",
    { type: "object", properties: { scope: scope(), module: { type: ["string", "null"], enum: ["APPROVALS", "TASKS", "PROJECTS", "TICKETS", "MEETINGS", null] }, limit }, required: ["scope"], additionalProperties: false },
    z.object({ scope: z.enum(["mine", "team"]), module: z.enum(["APPROVALS", "TASKS", "PROJECTS", "TICKETS", "MEETINGS"]).nullish(), limit: s.limit }).strict(),
    overdueItems,
  ),
  tool("collaborating_items", "Collaborating", ["Collaborating"], "Requests, tasks and tickets other people added the person to as a collaborator (shared with me), with counts.", { type: "object", properties: { limit }, additionalProperties: false }, z.object({ limit: s.limit }).strict(), collaboratingItems),
  tool(
    "analytics_metric",
    "Analytics",
    ["Analytics"],
    `Read up to 6 metrics from the Analytics metric dictionary, exactly as the Analytics pages compute them, for the person (mine) or their reporting tree (team) and a period, with the previous period where the page shows one. Optional group_by: department or type (approval metrics), department (ticket metrics). Metric keys: ${AI_METRIC_KEYS.join(", ")}.`,
    { type: "object", properties: { metrics: { type: "array", items: { type: "string", enum: AI_METRIC_KEYS }, minItems: 1, maxItems: 6 }, scope: scope(), ...periodProps, group_by: { type: ["string", "null"], enum: ["department", "type", null] } }, required: ["metrics", "scope"], additionalProperties: false },
    z.object({ metrics: z.array(z.string().max(40)).min(1).max(6), scope: z.enum(["mine", "team"]), ...periodArgs, group_by: z.enum(["department", "type"]).nullish() }).strict(),
    analyticsMetric,
  ),
];
