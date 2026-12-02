import Link from "next/link";
import { Building2, CheckCircle2, Clock, FileStack, Gauge, Hourglass, Percent, Trophy, UserCheck, Users } from "lucide-react";
import { KpiTile } from "@/features/analytics/kpi/KpiTile";
import { ChartFrame } from "@/features/analytics/charts/ChartFrame";
import { BarList } from "@/features/analytics/Charts";
import { StackedRows } from "@/features/analytics/charts/Composition";
import { DataGrid, type GridRow } from "@/features/analytics/grid/DataGrid";
import { ServerRegister, type RegisterColumn } from "@/features/analytics/grid/ServerRegister";
import { formatIndiaTime } from "@/server/notifications/security-messages";
import { departmentBucket } from "@/server/lists/group-rows";
import { loadApproversTab, loadDepartmentsTab, loadRaisersTab, loadUtilisationTab, type AdminContext } from "@/server/analytics/modules/admin/data";
import { approvalRate, averageOnTime, listRows, typeStatusBucket, weightedCloseHours } from "@/server/analytics/modules/admin/rules";
import { adminRowValue, adminSearchOf } from "@/server/analytics/modules/admin/columns";
import type { ApproverRow, DepartmentRow, RaiserRow, UtilisationRow } from "@/lib/db/repositories/dashboards.repository";
import { count, hoursText, linked, OutcomeBar, OutcomeLegend, pct, SearchBox, type AdminLinks } from "@/features/analytics/modules/admin/parts";

// v1.107.0 (D-613): the four dashboards (F-74, D-087; were
// /admin/insights/dashboards/*) as tabs of Admin Intelligence. Every column the
// old pages had is kept, with the same loaders; the period is the shared one
// (default this financial year to date, as before), with a comparison on the
// headline figures. The tables are server-sorted, searched, grouped and paged;
// counts with records behind them open Approval Analytics' Request Register with
// the same period, type and department (requests raised in the period, with the
// status they have now, so each count equals the register's total).
type Item<T> = { row: T; group: string | null };
const against = (context: AdminContext) => (context.compare === "LAST_YEAR" ? "same period last year" : "previous period");
const sum = <T,>(rows: readonly T[], value: (row: T) => number) => rows.reduce((total, row) => total + value(row), 0);
const groupColumn = <T,>(on: boolean, label: string): RegisterColumn<Item<T>>[] => (on ? [{ key: "group_label", label, sortable: false, cell: (item) => <span className="text-label font-semibold">{item.group}</span> }] : []);
function listOf<T>(context: AdminContext, rows: readonly T[], groupOf: ((row: T) => [string, number]) | null) {
  const { q, sort, dir, page, size } = context.query;
  return listRows(rows, { q, sort, dir, page, size, searchOf: (row) => adminSearchOf(context.tab, row), valueOf: (row, column) => adminRowValue(context.tab, row, column), groupOf });
}
const lastRaised = (at: Date | null) => (at ? <span className="whitespace-nowrap text-label text-ink-muted">{formatIndiaTime(at)}</span> : <span className="text-ink-faint">Not in period</span>);
// Status splits of the requests raised in the period: the register's "raised" view with that status now.
const outcomeLink = (links: AdminLinks, extra: Record<string, string>, status?: string) => links.approvals({ tab: "register", view: "raised", ...extra, ...(status ? { status } : {}) });

// ---- Utilisation ------------------------------------------------------------------------------
export async function UtilisationTab({ context, links }: { context: AdminContext; links: AdminLinks }) {
  const { rows, before } = await loadUtilisationTab(context);
  const live = rows.filter((row) => row.workflowId !== null && row.active && row.published);
  const used = live.filter((row) => row.raised > 0);
  const total = sum(rows, (row) => row.raised);
  const rate = approvalRate(sum(rows, (row) => row.approved), sum(rows, (row) => row.rejected));
  const rateBefore = approvalRate(sum(before, (row) => row.approved), sum(before, (row) => row.rejected));
  const close = weightedCloseHours(rows);
  const list = listOf(context, rows, context.query.group === "status" ? typeStatusBucket : null);
  const typeOf = (row: UtilisationRow) => ({ type: row.workflowId === null ? "-1" : String(row.workflowId) });
  const columns: RegisterColumn<Item<UtilisationRow>>[] = [
    ...groupColumn<UtilisationRow>(Boolean(list.groups), "Status"),
    {
      key: "name",
      label: "Approval type",
      cardTitle: true,
      cell: ({ row }) => (
        <span>
          {row.name}
          {row.workflowId !== null && (!row.active || !row.published) && <span className="badge ml-2 bg-surface-muted text-ink-muted">{row.active ? "Not published" : "Inactive"}</span>}
        </span>
      ),
    },
    { key: "raised", label: "Raised", numeric: true, cell: ({ row }) => linked(row.raised, outcomeLink(links, typeOf(row)), `raised-${row.workflowId ?? "custom"}`) },
    { key: "rate", label: "Outcome", cell: ({ row }) => <OutcomeBar approved={row.approved} rejected={row.rejected} open={row.open} withdrawn={row.withdrawn} /> },
    { key: "approved", label: "Approved", numeric: true, cell: ({ row }) => linked(row.approved, outcomeLink(links, typeOf(row), "APPROVED")) },
    { key: "rejected", label: "Rejected", numeric: true, cell: ({ row }) => linked(row.rejected, outcomeLink(links, typeOf(row), "REJECTED")) },
    { key: "open", label: "Open", numeric: true, cell: ({ row }) => <span className="tabular-nums">{count(row.open)}</span> },
    { key: "withdrawn", label: "Withdrawn", numeric: true, cell: ({ row }) => linked(row.withdrawn, outcomeLink(links, typeOf(row), "CANCELLED")) },
    { key: "close", label: "Avg to close", numeric: true, cell: ({ row }) => <span className="tabular-nums">{hoursText(row.avgCloseHours)}</span> },
    { key: "approval_rate", label: "Approval rate", numeric: true, sortable: false, cell: ({ row }) => <span className="tabular-nums">{pct(approvalRate(row.approved, row.rejected))}</span> },
    { key: "last", label: "Last raised", cell: ({ row }) => lastRaised(row.lastRaisedAt) },
  ];
  const top = [...rows].filter((row) => row.raised > 0).sort((a, b) => b.raised - a.raised).slice(0, 10);
  return (
    <div className="space-y-5">
      <section aria-label="Headline figures" className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="admin-kpis">
        <KpiTile metric="ad_raised" icon={FileStack} tint="blue" label="Requests raised" value={count(total)} href={outcomeLink(links, {})} testid="kpi-raised" compare={{ now: total, before: sum(before, (row) => row.raised), against: against(context) }} />
        <KpiTile metric="ad_live_types_used" icon={Gauge} tint="green" label="Live types used" value={`${used.length} of ${live.length}`} testid="kpi-live-used" note={live.length ? `${Math.round((used.length / live.length) * 100)}% of live approval types` : undefined} />
        <KpiTile metric="ad_approval_rate" icon={Percent} tint="green" label="Approval rate" value={pct(rate)} testid="kpi-rate" note={`approved ÷ (approved + rejected); ${pct(rateBefore)} in the ${against(context)}`} />
        <KpiTile metric="ad_avg_close" icon={Clock} tint="amber" label="Average time to close" value={hoursText(close)} testid="kpi-close" note={`raised → approved or rejected; ${hoursText(weightedCloseHours(before))} in the ${against(context)}`} />
      </section>
      <ChartFrame title="Raised vs outcome (top 10 types)" note="The requests raised in the period by type, split by their status now." testid="utilisation-chart" state={top.length ? { kind: "ready" } : { kind: "empty", text: "No requests in this period." }}>
        <StackedRows
          title="Raised vs outcome"
          rows={top.map((row) => ({ label: row.name, values: { approved: row.approved, rejected: row.rejected, open: row.open, withdrawn: row.withdrawn } }))}
          parts={[
            { key: "approved", label: "Approved", colorVar: "--color-success-600" },
            { key: "rejected", label: "Rejected", colorVar: "--color-error-600" },
            { key: "open", label: "Open", colorVar: "--color-warning-600" },
            { key: "withdrawn", label: "Withdrawn", colorVar: "--color-text-placeholder" },
          ]}
          testid="utilisation-stacked"
        />
      </ChartFrame>
      <ChartFrame title={`Approval types: ${count(list.page.total)}`} note="Every approval type, used or not, and how its requests raised in the period end. Counts open the Request Register (raised in the period, with that status now)." testid="utilisation-table">
        <SearchBox links={links} value={context.query.q} label="Search approval types" placeholder="Approval type" id="admin-q" />
        <OutcomeLegend />
        <ServerRegister rows={list.rows} rowKey={(item) => String(item.row.workflowId ?? "custom")} page={list.page} columns={columns} sort={context.query.sort} dir={context.query.dir} size={context.query.size} searched={Boolean(context.query.q)} href={links.self} noun="approval types" minWidth="min-w-[1100px]" testid="admin-register" />
      </ChartFrame>
    </div>
  );
}

// ---- Department-wise raised --------------------------------------------------------------------
export async function DepartmentsTab({ context, links }: { context: AdminContext; links: AdminLinks }) {
  const { rows, before } = await loadDepartmentsTab(context);
  const total = sum(rows, (row) => row.raised);
  const top = rows[0];
  const open = sum(rows, (row) => row.open);
  const list = listOf(context, rows, null);
  const deptOf = (row: DepartmentRow) => (row.departmentId === null ? null : { department: String(row.departmentId) });
  const outcome = (row: DepartmentRow, status?: string) => {
    const dept = deptOf(row);
    return dept ? outcomeLink(links, dept, status) : null;
  };
  const columns: RegisterColumn<Item<DepartmentRow>>[] = [
    { key: "name", label: "Department", cardTitle: true, cell: ({ row }) => row.name },
    { key: "raised", label: "Raised", numeric: true, cell: ({ row }) => linked(row.raised, outcome(row), `dept-raised-${row.departmentId ?? 0}`) },
    { key: "rate", label: "Outcome", cell: ({ row }) => <OutcomeBar approved={row.approved} rejected={row.rejected} open={row.open} withdrawn={row.withdrawn} /> },
    { key: "raisers", label: "Raisers", numeric: true, cell: ({ row }) => <span className="tabular-nums">{count(row.raisers)}</span> },
    { key: "approved", label: "Approved", numeric: true, cell: ({ row }) => linked(row.approved, outcome(row, "APPROVED")) },
    { key: "rejected", label: "Rejected", numeric: true, cell: ({ row }) => linked(row.rejected, outcome(row, "REJECTED")) },
    { key: "open", label: "Open", numeric: true, cell: ({ row }) => <span className="tabular-nums">{count(row.open)}</span> },
    { key: "approval_rate", label: "Approval rate", numeric: true, sortable: false, cell: ({ row }) => <span className="tabular-nums">{pct(approvalRate(row.approved, row.rejected))}</span> },
    { key: "close", label: "Avg to close", numeric: true, cell: ({ row }) => <span className="tabular-nums">{hoursText(row.avgCloseHours)}</span> },
    { key: "top", label: "Top approval types", sortable: false, cell: ({ row }) => <span className="text-label text-ink-muted">{row.topTypes.map((type) => `${type.name} (${type.raised})`).join(", ")}</span> },
  ];
  return (
    <div className="space-y-5">
      <section aria-label="Headline figures" className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="admin-kpis">
        <KpiTile metric="ad_raised" icon={FileStack} tint="blue" label="Requests raised" value={count(total)} href={outcomeLink(links, {})} testid="kpi-raised" compare={{ now: total, before: sum(before, (row) => row.raised), against: against(context) }} />
        <KpiTile metric="ad_departments_raising" icon={Building2} tint="blue" label="Departments raising" value={count(rows.filter((row) => row.departmentId !== null).length)} testid="kpi-departments" compare={{ now: rows.filter((row) => row.departmentId !== null).length, before: before.filter((row) => row.departmentId !== null).length, against: against(context) }} />
        <KpiTile metric="ad_raised" icon={Trophy} tint="green" label="Raises the most" value={top ? top.name : "—"} testid="kpi-top" note={top ? `${count(top.raised)} requests` : undefined} />
        <KpiTile metric="ad_still_open" icon={Hourglass} tint="amber" label="Still open" value={count(open)} testid="kpi-open" note="Of the requests raised in the period" />
      </section>
      <BarList title="Requests raised, by department" rows={rows.slice(0, 15).map((row) => ({ label: row.name, value: row.raised, href: outcome(row) ?? undefined, note: `${count(row.raisers)} raisers · approval rate ${pct(approvalRate(row.approved, row.rejected))}` }))} empty="No requests in this period." />
      <ChartFrame title={`Departments: ${count(list.page.total)}`} note="By the raiser's department today. Counts open the Request Register for that department (raised in the period, with that status now)." testid="departments-table">
        <SearchBox links={links} value={context.query.q} label="Search departments" placeholder="Department or approval type" id="admin-q" />
        <OutcomeLegend />
        <ServerRegister rows={list.rows} rowKey={(item) => String(item.row.departmentId ?? 0)} page={list.page} columns={columns} sort={context.query.sort} dir={context.query.dir} size={context.query.size} searched={Boolean(context.query.q)} href={links.self} noun="departments" minWidth="min-w-[1100px]" testid="admin-register" />
      </ChartFrame>
    </div>
  );
}

// ---- Approver-wise -----------------------------------------------------------------------------
export async function ApproversTab({ context, links }: { context: AdminContext; links: AdminLinks }) {
  const { rows, before } = await loadApproversTab(context);
  const given = sum(rows, (row) => row.assigned);
  const pending = sum(rows, (row) => row.pending);
  const overdue = sum(rows, (row) => row.overdue);
  const decided = sum(rows, (row) => row.approved + row.rejected + row.changes);
  const decidedShare = given ? Math.round((decided / given) * 100) : null;
  const onTime = averageOnTime(rows);
  const group = context.query.group;
  const list = listOf(context, rows, group === "department" ? (row) => departmentBucket(row.department) : group === "overdue" ? (row) => (row.overdue ? ["Has overdue", 0] : ["Nothing overdue", 1]) : null);
  const columns: RegisterColumn<Item<ApproverRow>>[] = [
    ...groupColumn<ApproverRow>(Boolean(list.groups), group === "overdue" ? "Overdue now" : "Department"),
    {
      key: "name",
      label: "Approver",
      cardTitle: true,
      cell: ({ row }) => (
        <span>
          <Link href={links.approvals({ tab: "approvers", approver: String(row.approverId) })} className="link" title="Open Approval Analytics → Approver Performance for this person">
            {row.name}
          </Link>
          <span className="block text-caption text-ink-muted">{[row.designation, row.department].filter(Boolean).join(" · ") || "—"}</span>
        </span>
      ),
    },
    { key: "assigned", label: "Given", numeric: true, cell: ({ row }) => <span className="tabular-nums">{count(row.assigned)}</span> },
    { key: "approved", label: "Approved", numeric: true, cell: ({ row }) => <span className="tabular-nums">{count(row.approved)}</span> },
    { key: "rejected", label: "Rejected", numeric: true, cell: ({ row }) => <span className="tabular-nums">{count(row.rejected)}</span> },
    { key: "changes", label: "Changes asked", numeric: true, cell: ({ row }) => <span className="tabular-nums">{count(row.changes)}</span> },
    { key: "not_needed", label: "Not needed", numeric: true, cell: ({ row }) => <span className="tabular-nums" title="An any-one or any-N step that someone else in the step completed first.">{count(row.notNeeded)}</span> },
    { key: "pending", label: "Waiting now", numeric: true, cell: ({ row }) => <span className="tabular-nums">{count(row.pending)}</span> },
    { key: "overdue", label: "Overdue now", numeric: true, cell: ({ row }) => <span className={`tabular-nums ${row.overdue ? "font-semibold text-danger-600" : ""}`}>{count(row.overdue)}</span> },
    { key: "decide", label: "Avg to decide", numeric: true, cell: ({ row }) => <span className="tabular-nums">{hoursText(row.avgDecideHours)}</span> },
    { key: "on_time", label: "On time", numeric: true, cell: ({ row }) => <span className="tabular-nums" title="Decided within the step's response time.">{pct(row.onTimePercent)}</span> },
  ];
  return (
    <div className="space-y-5">
      <section aria-label="Headline figures" className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="admin-kpis">
        <KpiTile metric="ad_approvals_given" icon={UserCheck} tint="blue" label="Approvals given" value={count(given)} testid="kpi-given" note={`${count(rows.length)} approvers`} compare={{ now: given, before: sum(before, (row) => row.assigned), against: against(context) }} />
        <KpiTile metric="ad_decided" icon={CheckCircle2} tint="green" label="Decided" value={count(decided)} testid="kpi-decided" note={decidedShare === null ? undefined : `${decidedShare}% of those given`} compare={{ now: decided, before: sum(before, (row) => row.approved + row.rejected + row.changes), against: against(context) }} />
        <KpiTile metric="ad_approver_waiting" icon={Hourglass} tint="amber" label="Waiting now" value={count(pending)} testid="kpi-waiting" note={overdue ? `${count(overdue)} overdue` : "none overdue"} />
        <KpiTile metric="ad_approver_on_time" icon={Percent} tint="green" label="Decided on time" value={pct(onTime)} testid="kpi-on-time" note="average across approvers with a response time" />
      </section>
      <ChartFrame title={`Approvers: ${count(list.page.total)}`} note="Approval steps given to each person in the period (by the date the step reached them) and what became of them. A delegate's decision counts for the approver. The name opens Approval Analytics → Approver Performance for that person." testid="approvers-table">
        <SearchBox links={links} value={context.query.q} label="Search approvers" placeholder="Name, designation or department" id="admin-q" />
        <ServerRegister rows={list.rows} rowKey={(item) => String(item.row.approverId)} page={list.page} columns={columns} sort={context.query.sort} dir={context.query.dir} size={context.query.size} searched={Boolean(context.query.q)} href={links.self} noun="approvers" minWidth="min-w-[1100px]" testid="admin-register" />
      </ChartFrame>
    </div>
  );
}

// ---- Raiser-wise, by department ------------------------------------------------------------------
export async function RaisersTab({ context, links }: { context: AdminContext; links: AdminLinks }) {
  const { rows, before } = await loadRaisersTab(context);
  const raised = sum(rows, (row) => row.raised);
  const top = [...rows].sort((a, b) => b.raised - a.raised)[0];
  const list = listOf(context, rows, context.query.group === "department" ? (row) => departmentBucket(row.department === "No department" ? null : row.department) : null);
  const raiser = (row: RaiserRow) => ({ raiser: String(row.requesterId) });
  // Department subtotals (the old page's subtotal rows), over the rows found by the search.
  const byDepartment = new Map<string, RaiserRow[]>();
  for (const row of list.all) byDepartment.set(row.department, [...(byDepartment.get(row.department) ?? []), row]);
  const subtotals: GridRow[] = [...byDepartment].map(([department, people]) => {
    const total = (key: "raised" | "approved" | "rejected" | "open" | "withdrawn") => sum(people, (row) => row[key]);
    return {
      key: department,
      cells: [department, count(people.length), count(total("raised")), <OutcomeBar key="bar" approved={total("approved")} rejected={total("rejected")} open={total("open")} withdrawn={total("withdrawn")} />, count(total("approved")), count(total("rejected")), count(total("open")), pct(approvalRate(total("approved"), total("rejected")))],
      sort: [department, people.length, total("raised"), approvalRate(total("approved"), total("rejected")), total("approved"), total("rejected"), total("open"), approvalRate(total("approved"), total("rejected"))],
      search: department,
    };
  });
  const columns: RegisterColumn<Item<RaiserRow>>[] = [
    ...groupColumn<RaiserRow>(Boolean(list.groups), "Department"),
    { key: "name", label: "Raised by", cardTitle: true, cell: ({ row }) => row.name },
    { key: "department", label: "Department", cell: ({ row }) => row.department },
    { key: "raised", label: "Raised", numeric: true, cell: ({ row }) => linked(row.raised, outcomeLink(links, raiser(row)), `raiser-raised-${row.requesterId}`) },
    { key: "rate", label: "Outcome", cell: ({ row }) => <OutcomeBar approved={row.approved} rejected={row.rejected} open={row.open} withdrawn={row.withdrawn} /> },
    { key: "approved", label: "Approved", numeric: true, cell: ({ row }) => linked(row.approved, outcomeLink(links, raiser(row), "APPROVED")) },
    { key: "rejected", label: "Rejected", numeric: true, cell: ({ row }) => linked(row.rejected, outcomeLink(links, raiser(row), "REJECTED")) },
    { key: "open", label: "Open", numeric: true, cell: ({ row }) => <span className="tabular-nums">{count(row.open)}</span> },
    { key: "approval_rate", label: "Approval rate", numeric: true, sortable: false, cell: ({ row }) => <span className="tabular-nums">{pct(approvalRate(row.approved, row.rejected))}</span> },
    { key: "close", label: "Avg to close", numeric: true, cell: ({ row }) => <span className="tabular-nums">{hoursText(row.avgCloseHours)}</span> },
    { key: "last", label: "Last raised", cell: ({ row }) => lastRaised(row.lastRaisedAt) },
  ];
  return (
    <div className="space-y-5">
      <section aria-label="Headline figures" className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="admin-kpis">
        <KpiTile metric="ad_raised" icon={FileStack} tint="blue" label="Requests raised" value={count(raised)} href={outcomeLink(links, {})} testid="kpi-raised" compare={{ now: raised, before: sum(before, (row) => row.raised), against: against(context) }} />
        <KpiTile metric="ad_people_raising" icon={Users} tint="blue" label="People raising" value={count(rows.length)} testid="kpi-people" compare={{ now: rows.length, before: before.length, against: against(context) }} />
        <KpiTile metric="ad_raised_per_person" icon={Gauge} tint="blue" label="Average per person" value={rows.length ? (raised / rows.length).toFixed(1) : "—"} testid="kpi-average" />
        <KpiTile metric="ad_raised" icon={Trophy} tint="green" label="Raises the most" value={top ? top.name : "—"} testid="kpi-top" note={top ? `${count(top.raised)} · ${top.department}` : undefined} />
      </section>
      <ChartFrame title="Department-wise raisers" note="Each department's raisers (today's department) and how their requests raised in the period end." testid="raisers-departments" state={subtotals.length ? { kind: "ready" } : { kind: "empty", text: "No requests in this period." }}>
        <DataGrid caption="Raisers by department" columns={[{ label: "Department" }, { label: "People", numeric: true }, { label: "Raised", numeric: true }, { label: "Outcome" }, { label: "Approved", numeric: true }, { label: "Rejected", numeric: true }, { label: "Open", numeric: true }, { label: "Approval rate", numeric: true }]} rows={subtotals} noun="departments" minWidth="min-w-[760px]" />
      </ChartFrame>
      <ChartFrame title={`Raisers: ${count(list.page.total)}`} note="Who raised requests in the period. Counts open the Request Register for that person (raised in the period, with that status now). Group by Department to list them under their department." testid="raisers-table">
        <SearchBox links={links} value={context.query.q} label="Search raisers" placeholder="Name or department" id="admin-q" />
        <OutcomeLegend />
        <ServerRegister rows={list.rows} rowKey={(item) => String(item.row.requesterId)} page={list.page} columns={columns} sort={context.query.sort} dir={context.query.dir} size={context.query.size} searched={Boolean(context.query.q)} href={links.self} noun="raisers" minWidth="min-w-[1100px]" testid="admin-register" />
      </ChartFrame>
    </div>
  );
}
