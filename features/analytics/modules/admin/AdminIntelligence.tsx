import Link from "next/link";
import { Send } from "lucide-react";
import { requireArea } from "@/server/authorization/guards";
import { canExport } from "@/server/settings/features";
import { applyDefaultListView, currentQuery, myListViews } from "@/server/lists/views";
import { AnalyticsShell } from "@/features/analytics/shell/AnalyticsShell";
import { FilterToolbar, type FilterField } from "@/features/analytics/shell/FilterToolbar";
import { FilterChips, type FilterChip } from "@/features/analytics/shell/FilterChips";
import { ExportMenu } from "@/features/analytics/shell/ExportMenu";
import { SavedViewMenu } from "@/features/analytics/shell/SavedViewMenu";
import { formatDate } from "@/lib/format/date";
import { PERIOD_LABEL, type PeriodKey } from "@/server/analytics/periods";
import { moduleHref } from "@/server/analytics/core/query";
import { adminContext, ORG_SCOPE_LABEL, type AdminContext } from "@/server/analytics/modules/admin/data";
import { ADMIN_EXPORT_KINDS } from "@/server/analytics/modules/admin/export";
import { ADMIN_GROUPS, adminTab, SUMMARY_DEFAULT_WINDOWS, type AdminTab } from "@/server/analytics/modules/admin/spec";
import { adminLinks, periodText, type AdminLinks } from "@/features/analytics/modules/admin/parts";
import { SummaryTab } from "@/features/analytics/modules/admin/SummaryTab";
import { ApproversTab, DepartmentsTab, RaisersTab, UtilisationTab } from "@/features/analytics/modules/admin/DashboardTabs";
import { WorkloadTab } from "@/features/analytics/modules/admin/WorkloadTab";
import { AiTab } from "@/features/analytics/modules/admin/AiTab";

// v1.107.0 (D-610..D-619; owner's Analytics brief §4 / §8, Stage 1 audit §8
// "v1.107.0", audit bug 10): Admin Intelligence & AI Analytics. The Admin →
// Insights pages on the shared Analytics shell (AnalyticsShell, FilterToolbar,
// FilterChips, KpiTile, ChartFrame, DataGrid, ServerRegister, SavedViewMenu,
// ExportMenu) and the shared period engine, instead of each page's own frame and
// period rules. The Insights tab strip (the hub tabs, server/panels/admin-hubs.ts)
// is the module's tab strip; each tab keeps its address, its page-access key
// and its saved views (list_admin_…). Only the open tab's data is loaded.
// Access is exactly as before: the Admin area (IT team, Super Admin), checked
// here and by every page, loader-backed export and action on the server.
type Query = Record<string, string | undefined>;

const METRIC_ANCHOR: Record<AdminTab, string> = { summary: "ad_open_requests", utilisation: "ad_raised", departments: "ad_raised", approvers: "ad_approvals_given", raisers: "ad_people_raising", workload: "ad_waiting_now", ai: "ai_questions" };

export async function AdminIntelligence({ tab, searchParams }: { tab: AdminTab; searchParams: Query }) {
  const { user } = await requireArea("admin");
  const spec = adminTab(tab);
  // Opened with nothing in the address: your default saved view (as before, D-353).
  await applyDefaultListView(user.id, spec.viewTarget, spec.path, searchParams);
  const context = await adminContext(tab, searchParams);
  const { period, previous, query } = context;
  const groups = ADMIN_GROUPS[tab];
  const listPart: Query = {
    q: query.q || undefined,
    sort: query.sort ?? undefined,
    dir: query.sort && query.dir === "desc" ? "desc" : undefined,
    size: query.size !== 25 ? String(query.size) : undefined,
    group: query.group ?? undefined,
  };
  const links = adminLinks(context, listPart);
  const [views, mayExport] = await Promise.all([myListViews(user.id, spec.viewTarget), canExport(user)]);
  const exportHref = (kind: string, format: "csv" | "xlsx") => moduleHref(`/api/admin/insights/${tab}/export`, { ...links.carry, kind, format });

  const typeName = context.workflowId === null ? null : context.workflowId === -1 ? "Custom approvals" : (context.choices.types.find((type) => type.id === context.workflowId)?.name ?? "one type");
  const departmentName = context.departmentId === null ? null : (context.choices.departments.find((item) => item.id === context.departmentId)?.name ?? "one department");
  const groupLabel = groups.find((group) => group.key === query.group)?.label ?? null;
  const chipList: (FilterChip | null)[] = [
    typeName ? { key: "type", label: `Approval type: ${typeName}`, removeHref: links.self({ type: undefined, page: undefined }) } : null,
    departmentName ? { key: "dept", label: `Department: ${departmentName}`, removeHref: links.self({ dept: undefined, page: undefined }) } : null,
    groupLabel ? { key: "group", label: `Grouped by: ${groupLabel}`, removeHref: links.self({ group: undefined, page: undefined }) } : null,
    query.q ? { key: "q", label: `Search: ${query.q}`, removeHref: links.self({ q: undefined, page: undefined }) } : null,
    context.compare === "LAST_YEAR" ? { key: "compare", label: "Compared with: same period last year", removeHref: links.self({ compare: undefined }) } : null,
  ];
  const chips = chipList.filter((chip): chip is FilterChip => Boolean(chip));
  const activeCount = chips.length + (context.explicitPeriod && period && period.key !== spec.defaultPeriod ? 1 : 0);
  const resetHref = spec.path;
  const approvalFilters = tab !== "workload" && tab !== "ai";
  const fields: FilterField[] = [
    ...(approvalFilters ? [{ id: "ai-type", name: "type", label: "Approval type", icon: "form" as const, all: "All types", value: context.global.type ?? "", options: [...context.choices.types.map((type) => ({ value: String(type.id), label: type.name })), { value: "-1", label: "Custom approvals" }] }] : []),
    ...(tab !== "ai" ? [{ id: "ai-dept", name: "dept", label: "Department", icon: "department" as const, all: "All departments", value: context.global.dept ?? "", options: context.choices.departments.map((item) => ({ value: String(item.id), label: item.name })) }] : []),
    ...(groups.length ? [{ id: "ai-group", name: "group", label: "Group by", icon: "group" as const, all: "No grouping", value: query.group ?? "", options: groups.map((group) => ({ value: group.key, label: group.label })) }] : []),
  ];
  const periods = period ? (Object.keys(PERIOD_LABEL) as PeriodKey[]).map((key) => ({ value: key, label: PERIOD_LABEL[key] })) : [{ value: "now", label: "Now (figures are live)" }];
  const meta = !period
    ? `${ORG_SCOPE_LABEL} · now (the period doesn't apply) · India time (UTC+5:30)`
    : tab === "summary" && !context.explicitPeriod
      ? `${ORG_SCOPE_LABEL} · default windows: approved and decisions ${PERIOD_LABEL[SUMMARY_DEFAULT_WINDOWS.approved]}, averages and levels ${PERIOD_LABEL[SUMMARY_DEFAULT_WINDOWS.average]}, months the last six · India time (UTC+5:30)`
      : `${ORG_SCOPE_LABEL} · ${periodText(period)} · compared with ${formatDate(previous!.from)} – ${formatDate(previous!.to)} · India time (UTC+5:30)`;

  return (
    <AnalyticsShell
      base="/admin/insights"
      module={`admin-${tab}`}
      title={spec.title}
      description={spec.description}
      meta={meta}
      crumbs={[{ href: "/admin", label: "Admin" }, { href: "/admin/insights", label: "Insights" }, { label: spec.label }]}
      refreshedAt={context.now}
      refreshHref={links.self({})}
      refreshNote={`Figures are worked out when the page opens. ${spec.departmentNote} Deleted requests (the Super Admin bin) are never counted.`}
      actions={
        <>
          {tab === "workload" && (
            <Link href="/admin/insights/workload/reassign" className="btn-secondary btn-compact" data-testid="move-pending">
              <Send aria-hidden="true" className="h-4 w-4" /> Move pending tasks
            </Link>
          )}
          <Link href={`/admin/insights/analytics/metrics#${METRIC_ANCHOR[tab]}`} className="link text-label">
            How these are worked out
          </Link>
          <SavedViewMenu target={spec.viewTarget} views={views} hrefOf={(saved) => moduleHref(spec.path, saved)} query={currentQuery(links.carry)} path={spec.path} />
          {mayExport && <ExportMenu items={[...ADMIN_EXPORT_KINDS[tab]]} href={exportHref} testid="admin-export-menu" />}
        </>
      }
      filters={
        <>
          <FilterToolbar
            id="admin-filters"
            label={`Filter ${spec.label}`}
            action={spec.path}
            keep={{ compare: context.global.compare, q: listPart.q, sort: listPart.sort, dir: listPart.dir, size: listPart.size }}
            scopes={[{ value: "ORGANISATION", label: ORG_SCOPE_LABEL }]}
            scope="ORGANISATION"
            periods={periods}
            period={period?.key ?? "now"}
            from={period?.from ?? ""}
            to={period?.to ?? ""}
            fields={fields}
            activeCount={activeCount}
            resetHref={resetHref}
            testid="admin-filter-bar"
            prefix="adf"
          />
          <FilterChips chips={chips} resetHref={resetHref} />
        </>
      }
    >
      <div data-testid="admin-intelligence" data-tab={tab}>
        <TabBody context={context} links={links} />
      </div>
    </AnalyticsShell>
  );
}

async function TabBody({ context, links }: { context: AdminContext; links: AdminLinks }) {
  switch (context.tab) {
    case "summary":
      return <SummaryTab context={context} links={links} />;
    case "utilisation":
      return <UtilisationTab context={context} links={links} />;
    case "departments":
      return <DepartmentsTab context={context} links={links} />;
    case "approvers":
      return <ApproversTab context={context} links={links} />;
    case "raisers":
      return <RaisersTab context={context} links={links} />;
    case "workload":
      return <WorkloadTab context={context} links={links} />;
    case "ai":
      return <AiTab context={context} links={links} />;
  }
}
