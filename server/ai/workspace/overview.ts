import "server-only";
import { logError } from "@/lib/logging/logger";
import { approvalsList } from "@/server/ai/workspace/approvals";
import { projectsList, tasksList } from "@/server/ai/workspace/work";
import { meetingActionItems, meetingsList, ticketsList } from "@/server/ai/workspace/service-desk";
import { collaboratingItems, informationInbox, overdueItems } from "@/server/ai/workspace/personal";
import { MODULE_TITLE, moduleAccess, notAvailable, scopeIds, scopeLabel, ToolRefusal, type AiScope, type Link, type WorkspaceContext, type WorkspaceModule } from "@/server/ai/workspace/common";

// v1.119.0 (D-695): the "single go" snapshot: one call, every module the
// person can open, a few rows each (the full lists are the module tools).
// Each section reuses the module tool (so the same scope and access rules
// apply); a module the person can't open is listed as not available and never
// read; one section failing never hides the others.
type Section = { result: unknown; links: Link[] };
const FEW = 5;

export async function workspaceOverview(context: WorkspaceContext, args: Record<string, unknown>): Promise<{ result: unknown; links: Link[]; modules: string[] }> {
  const scope: AiScope = args.scope === "team" ? "team" : "mine";
  const access = await moduleAccess(context);
  const ids = await scopeIds(context, scope);
  const team = scope === "team";
  const plan: [WorkspaceModule, string, () => Promise<Section>][] = [];
  const add = (module: WorkspaceModule, part: string, load: () => Promise<Section>) => {
    if (access[module]) plan.push([module, part, load]);
  };
  if (team) {
    add("approvals", "openRequests", () => approvalsList(context, { scope: "team", view: "open", limit: FEW }));
    add("approvals", "overdueRequests", () => approvalsList(context, { scope: "team", view: "overdue", limit: FEW }));
  } else {
    add("approvals", "waitingForMe", () => approvalsList(context, { scope: "waiting_for_me", limit: FEW }));
    add("approvals", "myOpenRequests", () => approvalsList(context, { scope: "mine", view: "open", limit: FEW }));
  }
  add("tasks", "overdue", () => tasksList(context, { scope, view: "overdue", limit: FEW }));
  add("tasks", "dueToday", () => tasksList(context, { scope, view: "due_today", limit: FEW }));
  add("tasks", "open", () => tasksList(context, { scope, view: "open", limit: 1 }));
  add("projects", "projects", () => projectsList(context, { scope, limit: FEW }));
  if (team) {
    add("tickets", "open", () => ticketsList(context, { scope: "team", view: "open", limit: FEW }));
    add("tickets", "overdue", () => ticketsList(context, { scope: "team", view: "overdue", limit: FEW }));
  } else {
    add("tickets", "raisedOpen", () => ticketsList(context, { scope: "mine", view: "open", limit: FEW }));
    add("tickets", "assignedOpen", () => ticketsList(context, { scope: "assigned", view: "open", limit: FEW }));
  }
  add("meetings", "upcoming", () => meetingsList(context, { scope, when: "upcoming", limit: FEW }));
  add("meetings", "openActionItems", () => meetingActionItems(context, { scope, status: "open", limit: FEW }));
  if (!team && (access.information || access.inbox)) plan.push([access.information ? "information" : "inbox", "inbox", () => informationInbox(context, { limit: FEW })]);
  add("overdue", "overdue", () => overdueItems(context, { scope, limit: FEW }));
  if (!team) add("collaborating", "sharedWithMe", () => collaboratingItems(context, { limit: 3 }));

  const sections: Record<string, Record<string, unknown>> = {};
  const links: Link[] = [];
  const read = new Set<string>();
  await Promise.all(
    plan.map(async ([module, part, load]) => {
      const title = MODULE_TITLE[module];
      sections[title] ??= {};
      try {
        const section = await load();
        sections[title]![part] = section.result;
        links.push(...section.links);
        read.add(title);
      } catch (error) {
        if (error instanceof ToolRefusal) sections[title]![part] = { notAvailable: error.message };
        else {
          logError("Pico Bot overview section failed", error, { module, part });
          sections[title]![part] = { error: "This part couldn't be read just now." };
        }
      }
    }),
  );
  const missing = notAvailable(access).filter((title) => !["Calendar", "Analytics"].includes(title));
  return {
    result: {
      scope: scopeLabel(scope, ids),
      ...(team ? { personalOnly: "Information, Inbox and Collaborating are personal; they are not part of a team view." } : {}),
      notAvailableToThisPerson: missing,
      sections,
      more: "For more rows or other filters, use the module's own tool (approvals_list, tasks_list, tickets_list, meetings_list, overdue_items, calendar_events, analytics_metric…).",
    },
    links: links.filter((link, index, list) => list.findIndex((other) => other.href === link.href) === index).slice(0, 80),
    modules: [...read],
  };
}
