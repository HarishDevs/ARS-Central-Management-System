import { requireFeature } from "@/server/settings/feature-guard";
import { BarChart3 } from "lucide-react";
import { redirect } from "next/navigation";
import { boardOfModule, modulePath, type ModuleKey } from "@/server/analytics/core/registry";
import { analyticsHref, legacyAnalyticsHref } from "@/server/analytics/core/legacy";
import { viewTarget } from "@/server/analytics/core/views";
import { canExport } from "@/server/settings/features";
import { TicketAnalytics } from "@/features/analytics/modules/tickets/TicketAnalytics";
import { ApprovalAnalytics } from "@/features/analytics/modules/approvals/ApprovalAnalytics";
import { TaskAnalytics } from "@/features/analytics/modules/tasks/TaskAnalytics";
import { InformationAnalytics } from "@/features/analytics/modules/information/InformationAnalytics";
import { MeetingAnalytics } from "@/features/analytics/modules/meetings/MeetingAnalytics";
import { ExecutiveAnalytics } from "@/features/analytics/modules/executive/ExecutiveAnalytics";
import { PeopleAnalytics } from "@/features/analytics/modules/people/PeopleAnalytics";
import { SlaAnalytics } from "@/features/analytics/modules/sla/SlaAnalytics";
import { TrendsAnalytics } from "@/features/analytics/modules/trends/TrendsAnalytics";
import { QualityAnalytics } from "@/features/analytics/modules/quality/QualityAnalytics";
import { boardsFor, soonBoards, type BoardKey } from "@/server/analytics/center";
import { hasModule } from "@/server/modules/modules";
import { requireArea } from "@/server/authorization/guards";
import { PageHeader } from "@/features/shell/PageHeader";
import { resolveScope } from "@/server/analytics/scope";
import { listViews } from "@/lib/db/repositories/analytics-views.repository";
import { openedPlainly } from "@/server/lists/views";
import { withParams } from "@/server/analytics/query";
import { guardAnalyticsRate } from "@/server/analytics/rate";
import type { AnalyticsBase } from "@/server/analytics/core/registry";

// v1.109.0 (D-630; Stage 1 plan §8 "removal of the dead CenterScreen,
// AnalyticsScreen and MeetingBoard after a redirect audit"): what was
// AnalyticsScreen is now only the module page: it checks the area, the
// feature, the rate limit, the scope and the board a person may open, then
// renders the module on the shared Analytics shell. The Analytics Center
// (CenterScreen, its picker fold and the TicketBoard alias) is gone: every
// board has its module since v1.106.0 (TD-071 closed). The same page serves
// My approvals (/users/analytics/<module>) and the Admin space
// (/admin/insights/analytics/<module>), so opening Analytics never changes space.

// Role analytics (Addendum A, D-122; v1.7.0 list B). The scopes offered, and
// every query, depend on who is looking (server/analytics/scope.ts). Numbers
// follow the metric dictionary; "How these are worked out" opens it. Every
// number with a list behind it opens that list with the same filters.
export async function AnalyticsModulePage({ searchParams, base, module = "approvals" }: { searchParams: Record<string, string | undefined>; base: AnalyticsBase; module?: ModuleKey }) {
  const { user } = await requireArea("users");
  // v1.72.1 (D-395): a switched-off feature says so (not a 404).
  await requireFeature("analytics", user);
  const viewer = { id: user.id, roles: user.roles };
  const isAdmin = user.roles.includes("IT_ADMIN") || user.roles.includes("SUPER_ADMIN");
  const query = searchParams;
  const path = modulePath(base, module);
  // B07 → v1.101.0 (D-536): the Approvals module keeps the DASHBOARD saved views;
  // opened with no filters, your default view applies (not after Clear on this page).
  // Every other module keeps its own views (target analytics_<module>, D-536).
  const views = await listViews(user.id, viewTarget(module));
  const defaultView = (await openedPlainly(path, query)) ? views.find((view) => view.isDefault && Object.keys(view.query).length > 0) : undefined;
  if (defaultView) redirect(module === "approvals" ? legacyAnalyticsHref(base, { board: "approvals", ...defaultView.query }) : withParams(path, defaultView.query));
  // C04: analytics is query-heavy; a burst of reloads is slowed down.
  const limited = await guardAnalyticsRate(user.id);
  const { scope, scopes } = await resolveScope(query.scope ?? (base === "/admin/insights/analytics" ? "ORGANISATION" : undefined), viewer);
  // v1.12.0 (D-156) → v1.101.0 (D-534): each board has its own address (the module);
  // the board comes from the address, never from a ?board= parameter.
  // D-206 (owner): only the dashboards this person needs, by module and role.
  const allModules = { approval: hasModule(user, "APPROVAL"), task: hasModule(user, "TASK"), information: hasModule(user, "INFORMATION"), meeting: hasModule(user, "MEETING"), ticket: hasModule(user, "TICKET") };
  // D-262 (owner): "My tasks" is about the person's tasks only: the Overview
  // (its Tasks part) and the Tasks dashboard; approval and information numbers
  // don't apply to it, so they aren't shown as zeros.
  const tasksOnly = scope.kind === "TASKS";
  const modules = tasksOnly ? { approval: false, task: true, information: false, meeting: false, ticket: false } : allModules;
  const teamHasReports = scopes.find((item) => item.kind === "TEAM")?.hasReports;
  const kinds = scopes.map((item) => item.kind);
  const boards = tasksOnly ? (["overview", "tasks"] as const).filter((key) => boardsFor({ modules: allModules, scopes: kinds, teamHasReports }).includes(key)) : boardsFor({ modules, scopes: kinds, teamHasReports });
  const requested = boardOfModule(module, query.tab, boards);
  // A dashboard this person can't use (an old link or saved view) opens their first one, keeping scope and period.
  if (!boards.includes(requested as (typeof boards)[number])) {
    const fallback: BoardKey = tasksOnly ? "tasks" : "overview";
    redirect(analyticsHref(base, { board: fallback, scope: query.scope, period: query.period, from: query.from, to: query.to, compare: query.compare }));
  }
  const board = requested as BoardKey;
  // D-307 (owner): dashboards of modules not given yet are listed, locked.
  const soon = tasksOnly ? [] : soonBoards(allModules);
  if (limited) {
    return (
      <>
        <PageHeader title="Analytics" icon={BarChart3} meta={scope.label} />
        <p role="alert" className="card px-4 py-3 text-label text-warning-600">
          Analytics was opened many times in the last minute. Wait a minute, then reload the page.
        </p>
      </>
    );
  }
  // v1.102.0 (D-544, D-547): Approval and Task Analytics.
  if (board === "approvals") return <ApprovalAnalytics base={base} boards={boards} soon={soon} query={query} viewer={viewer} canExport={await canExport(user)} views={views} isAdmin={isAdmin} />;
  if (board === "tasks") return <TaskAnalytics base={base} boards={boards} soon={soon} query={query} viewer={viewer} canExport={await canExport(user)} views={views} />;
  // v1.103.0 (D-558, D-562; TD-071 retired for these two): Information and Meeting Analytics.
  if (board === "information") return <InformationAnalytics base={base} boards={boards} soon={soon} query={query} viewer={viewer} canExport={await canExport(user)} views={views} />;
  if (board === "meetings") return <MeetingAnalytics base={base} boards={boards} soon={soon} query={query} viewer={viewer} canExport={await canExport(user)} views={views} />;
  // v1.104.0 (D-569; TD-071 retired for the Overview): Executive Intelligence.
  if (board === "overview") return <ExecutiveAnalytics base={base} boards={boards} soon={soon} query={query} viewer={viewer} canExport={await canExport(user)} views={views} />;
  // v1.105.0 (D-578, D-582; TD-071 retired for these three): People & Departments (the
  // Employee and Department boards, merged) and SLA & Compliance. Board access unchanged.
  if (board === "employees" || board === "departments") return <PeopleAnalytics base={base} boards={boards} soon={soon} query={query} viewer={viewer} canExport={await canExport(user)} views={views} />;
  if (board === "sla") return <SlaAnalytics base={base} boards={boards} soon={soon} query={query} viewer={viewer} canExport={await canExport(user)} views={views} />;
  // v1.106.0 (D-600, D-604; TD-071 retired for these two): Trends & Forecasts and
  // Data Quality. Board access unchanged (trends: everyone; quality: Whole organisation).
  if (board === "trends") return <TrendsAnalytics base={base} boards={boards} soon={soon} query={query} viewer={viewer} canExport={await canExport(user)} views={views} />;
  if (board === "quality") return <QualityAnalytics base={base} boards={boards} soon={soon} query={query} viewer={viewer} canExport={await canExport(user)} views={views} />;
  // v1.99.0 (D-506) → v1.101.0 (D-533): Ticket Analytics, the first module on the shared shell.
  return <TicketAnalytics base={base} boards={boards} soon={soon} query={query} viewer={viewer} canExport={await canExport(user)} views={views} />;
}
