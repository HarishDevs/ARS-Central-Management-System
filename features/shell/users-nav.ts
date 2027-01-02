import "server-only";
import { canUseReports, enabledFeatures } from "@/server/settings/features";
import { hasModule } from "@/server/modules/modules";
import { availableScopes, type Scope } from "@/server/analytics/scope";
import { boardsFor } from "@/server/analytics/center";
import { moduleSpec, modulesFor } from "@/server/analytics/core/registry";
import { coordinatesAny, viewerCategories } from "@/lib/db/repositories/tickets.repository";
import type { NavItem } from "@/features/shell/SideNav";
import { hasCollabTabs } from "@/server/collaborating/service";
import type { ModuleCode } from "@/types/auth";
import type { SalesforceScope } from "@/server/ai/chat-access";
import { assetNav } from "@/server/assets/nav";
import { templateHubNav } from "@/server/template-hub/nav";

// The My approvals space's pages, in the owner's order. Used by the sidebar
// (Compact view) and by the Gateway and module menus (Classic view, D-210).
export async function usersNav(user: { id: number; roles: readonly string[]; modules: readonly ModuleCode[]; salesforceScope?: SalesforceScope }): Promise<NavItem[]> {
  const [features, collaborating] = await Promise.all([enabledFeatures(user), hasCollabTabs(user).catch(() => false)]);
  // v1.55.3 (D-331, owner): Ticket dashboards are for the coordinators of ticket forms (and IT).
  const ticketDashboards = user.roles.includes("IT_ADMIN") || user.roles.includes("SUPER_ADMIN") || (await coordinatesAny(user.id).catch(() => false)) || (await viewerCategories(user.id).then((named) => named === "ALL" || named.length > 0).catch(() => false));
  return [
    // v1.9.2 (owner): Overview; My Approvals, Tasks and Information as
    // collapsible groups; then Search, Calendar and Analytics.
    // D-236 (owner): Overview and Task home are one page, "Home".
    { href: "/users", label: "Home" },
    // D-237 (owner): one Inbox (notifications and the task inbox).
    { href: "/users/inbox", label: "Inbox" },
    // v1.110.0 (D-641): the daily overdue report as it is now (yours, and your team's with ?scope=team).
    { href: "/users/overdue", label: "Overdue items" },
    // D-207 (owner): this order; "My requests" is "My pending requests" here.
    { href: "/users/custom", label: "New request", section: "My Approvals" },
    { href: "/users/requests", label: "My pending requests", section: "My Approvals" },
    { href: "/users/approved", label: "My approved requests", section: "My Approvals" },
    { href: "/users/queue", label: "Waiting for me", section: "My Approvals" },
    // v1.59.1 (D-359, owner): requests you sent back for changes, on their own page.
    { href: "/users/queue/sent-back", label: "Sent back for changes", section: "My Approvals" },
    { href: "/users/approved-by-me", label: "Approved by me", section: "My Approvals" },
    { href: "/users/new", label: "Approval templates", section: "My Approvals" },
    ...(features.tasks
      ? [
          // D-206 (owner): New task first. D-215: My tasks opens My Tasks (its
          // sections, board and calendar; the filtered table is one click
          // away), then the owner's order, then projects, home and search.
          // v1.72.1 (D-395, QA F-12): the link redirects to the Create task window on My Tasks; lit there.
          { href: "/users/tasks/new", label: "New task", section: "Tasks", activeOn: "/users/work/my-tasks?create=task" },
          { href: "/users/work/my-tasks", label: "Task Summary", section: "Tasks" },
          { href: "/users/tasks", label: "Assigned to me", section: "Tasks" },
          { href: "/users/tasks/assigned", label: "Assigned by me", section: "Tasks" },
          { href: "/users/tasks/team", label: "Team tasks", section: "Tasks" },
          { href: "/users/work/projects", label: "Projects", section: "Projects" },
          // v1.69.0 (D-382): portfolios, with the "pm_portfolios" switch.
          ...(features.pm_portfolios ? [{ href: "/users/work/portfolios", label: "Portfolios", section: "Projects" }] : []),
          // v1.70.0 (D-383): the template gallery, with the "pm_extras" switch.
          ...(features.pm_extras ? [{ href: "/users/work/templates", label: "Project templates", section: "Projects" }] : []),
          { href: "/users/work/search", label: "Task search", section: "Tasks" },
          // D-219: repeating tasks have their own list.
          { href: "/users/work/periodic", label: "Periodic tasks", section: "Tasks" },
        ]
      : []),
    ...(features.information
      ? [
          { href: "/users/information", label: "Information inbox", section: "Information" },
          { href: "/users/information/sent", label: "Sent by me", section: "Information" },
          { href: "/users/information/new", label: "New information", section: "Information" },
        ]
      : []),
    // v1.55.1 (D-329): the Ticketing module (page access hides it without the module).
    { href: "/users/tickets/new", label: "New ticket", section: "Tickets" },
    { href: "/users/tickets", label: "My tickets", section: "Tickets" },
    // v1.56.0 (D-332): the coordinator board (where each ticket is now).
    ...(ticketDashboards
      ? [
          { href: "/users/tickets/board", label: "Coordinator board", section: "Tickets" },
          { href: "/users/tickets/dashboards", label: "Ticket dashboards", section: "Tickets" },
        ]
      : []),
    // v1.128.0 (D-772): IT Assets (switch it_assets): My assets for everyone, the rest by IT Assets role.
    ...(features.it_assets ? await assetNav(user).catch((): NavItem[] => []) : []),
    // v1.131.0 (D-840): Template Hub (switch template_hub): each person's links by their department and Department PC rights.
    ...(features.template_hub ? await templateHubNav(user).catch((): NavItem[] => []) : []),
    // v1.51.0 (D-300): Meeting Management (the MEETING module; page access hides it otherwise).
    { href: "/users/meetings/new", label: "New meeting", section: "Meetings" },
    { href: "/users/meetings", label: "Meetings", section: "Meetings" },
    { href: "/users/meetings/follow-ups", label: "Follow-ups", section: "Meetings" },
    // D-168: the fourth module. D-180 (owner): the assistant only; its
    // group lists the person's chats with a search (SideNav).
    ...(features.ai ? [{ href: "/users/ai/assistant", label: "AI Assistant", section: "AI Assistant", chats: true }] : []),
    // D-236 (owner): no Search in the sidebar; the header search covers it.
    // v1.91.0 (D-433, owner: "make it common for all like we have for calendar
    // and analytics"): Collaborating is a top-level item beside Calendar, for
    // anyone with a module that has collaborators or a collaboration (D-434).
    ...(collaborating ? [{ href: "/users/collaborating", label: "Collaborating" }] : []),
    { href: "/users/calendar", label: "Calendar" },
    // v1.101.0 (D-534, owner's Analytics redesign): Analytics is a collapsible
    // group, one entry per module the person may open (the same rules as the
    // pages, boardsFor). v1.101.1 (D-543): no Report Centre entry while /users/reports
    // sent IT to the Admin space with no way back. v1.108.0 (D-620): the Report
    // Centre lives in the users space (/users/analytics/reports), so its entry is
    // back, last in the group, for the people who may use reports (IT, Super Admin).
    ...(features.analytics ? await analyticsNav(user) : []),
  ];
}

export async function analyticsNav(user: { id: number; roles: readonly string[]; modules: readonly ModuleCode[] }): Promise<NavItem[]> {
  const modules = { approval: hasModule(user, "APPROVAL"), task: hasModule(user, "TASK"), information: hasModule(user, "INFORMATION"), meeting: hasModule(user, "MEETING"), ticket: hasModule(user, "TICKET") };
  const scopes: Scope[] = await availableScopes({ id: user.id, roles: user.roles }).catch((): Scope[] => [{ kind: "MINE", label: "My requests" }]);
  const boards = boardsFor({ modules, scopes: scopes.map((scope) => scope.kind), teamHasReports: scopes.find((scope) => scope.kind === "TEAM")?.hasReports });
  const items: NavItem[] = modulesFor(boards).map((key) => ({ href: `/users/analytics/${key}`, label: moduleSpec(key).label, section: "Analytics", ...(key === "approvals" ? { also: ["/users/analytics/list"] } : key === "executive" ? { also: ["/users/analytics/metrics"] } : {}) }));
  if (await canUseReports(user).catch(() => false)) items.push({ href: "/users/analytics/reports", label: "Report Centre", section: "Analytics" });
  return items;
}
