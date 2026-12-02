import Link from "next/link";
import { AlarmClock, CheckCircle2, Clock, Inbox } from "lucide-react";
import { formatMonth } from "@/lib/format/date";
import { KpiTile } from "@/features/analytics/kpi/KpiTile";
import { ChartFrame } from "@/features/analytics/charts/ChartFrame";
import { DataGrid, type GridRow } from "@/features/analytics/grid/DataGrid";
import { ServerRegister, type RegisterColumn } from "@/features/analytics/grid/ServerRegister";
import { loadSummary, type AdminContext } from "@/server/analytics/modules/admin/data";
import { count, hoursText, linked, periodText, SearchBox, type AdminLinks } from "@/features/analytics/modules/admin/parts";
import type { Insights } from "@/lib/db/repositories/insights.repository";

// v1.107.0 (D-612, D-614): the Summary tab (was /admin/insights, F-70 / D-069).
// The same four headline figures and five tables, now on the shared period
// (with no period chosen, each keeps its old window; the window is named on
// each card), the type and department filters, comparisons, and drill-down:
// Open requests and Approved open Approval Analytics' Request Register with the
// same filters; Overdue approvals is the register below (same rule, same count).
type Overdue = Insights["overdue"][number];

export async function SummaryTab({ context, links }: { context: AdminContext; links: AdminLinks }) {
  const { data, previous, overdue, windows } = await loadSummary(context);
  const against = context.compare === "LAST_YEAR" ? "same period last year" : "previous period";
  const t = data.totals;
  const overdueColumns: RegisterColumn<Overdue>[] = [
    {
      key: "request",
      label: "Request",
      cardTitle: true,
      cell: (row) => (
        <Link href={`/users/requests/${row.requestId}`} className="link" data-testid="overdue-request">
          {row.requestNo}
        </Link>
      ),
    },
    { key: "title", label: "Title", cell: (row) => <span className="line-clamp-2">{row.title}</span> },
    { key: "level", label: "Level", cell: (row) => row.level },
    { key: "approver", label: "Approver", cell: (row) => row.approver },
    { key: "overdue", label: "Overdue by", numeric: true, cell: (row) => <span className="tabular-nums font-semibold text-danger-600">{hoursText(row.hoursOverdue)}</span> },
  ];
  const stepRows: GridRow[] = data.openByStep.map((row) => ({
    key: `${row.workflowId}:${row.level}`,
    cells: [row.workflow, row.level, linked(row.requests, links.approvals({ tab: "register", view: "pending", type: String(row.workflowId), step: row.level }, null))],
    sort: [row.workflow, row.level, row.requests],
    search: `${row.workflow} ${row.level}`,
  }));
  const speedRows: GridRow[] = data.speedByLevel.map((row) => ({ key: `${row.workflowId}:${row.level}`, cells: [row.workflow, row.level, count(row.decisions), hoursText(row.avgHours), hoursText(row.maxHours)], sort: [row.workflow, row.level, row.decisions, row.avgHours, row.maxHours], search: `${row.workflow} ${row.level}` }));
  const personRows: GridRow[] = data.byPerson.map((row) => ({
    key: String(row.userId),
    cells: [<Link key="name" href={`/admin/users/${row.userId}`} className="link">{row.name}</Link>, count(row.approved), count(row.rejected), count(row.changes), hoursText(row.avgHours)],
    sort: [row.name, row.approved, row.rejected, row.changes, row.avgHours],
    search: row.name,
  }));
  const monthRows: GridRow[] = data.byMonth.map((row) => ({
    key: row.month,
    cells: [formatMonth(row.month, { empty: row.month }), count(row.raised), count(row.approved), count(row.rejected), count(row.withdrawn), count(row.open)],
    sort: [row.month, row.raised, row.approved, row.rejected, row.withdrawn, row.open],
    search: formatMonth(row.month, { empty: row.month }),
  }));
  return (
    <div className="space-y-5">
      <section aria-label="Headline figures" className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="admin-kpis">
        <KpiTile metric="ad_open_requests" icon={Inbox} tint="blue" label="Open requests" value={count(t.open)} href={links.approvals({ tab: "register", view: "open" })} testid="kpi-open" note="Now: in progress, on hold or back with the requester" />
        <KpiTile metric="ad_overdue_approvals" icon={AlarmClock} tint="red" label="Overdue approvals" value={count(t.overdue)} href="#overdue-approvals" testid="kpi-overdue" note={t.overdue > 0 ? "Steps past their due time now: the list below" : "Nothing is overdue"} />
        <KpiTile metric="ad_approved" icon={CheckCircle2} tint="green" label={`Approved, ${windows.approved.label.toLowerCase()}`} value={count(t.approved30)} href={links.approvals({ tab: "register", view: "approved" }, windows.approved)} testid="kpi-approved" note={periodText(windows.approved)} compare={{ now: t.approved30, before: previous.approved30, against }} />
        <KpiTile
          metric="ad_avg_full_approval"
          icon={Clock}
          tint="amber"
          label={`Average time to full approval (${windows.average.label.toLowerCase()})`}
          value={hoursText(t.avgHoursToApprove90)}
          href={links.approvals({ tab: "register", view: "approved" }, windows.average)}
          testid="kpi-average"
          note={`${periodText(windows.average)}; ${previous.avgHoursToApprove90 === null ? "nothing approved" : hoursText(previous.avgHoursToApprove90)} in the ${against}`}
        />
      </section>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <ChartFrame title="Waiting now, by level" note="Requests with a pending step, per approval type and level. Each count opens the Request Register (waiting for approvers, that type and step)." testid="summary-levels" state={stepRows.length ? { kind: "ready" } : { kind: "empty", text: "Nothing is waiting." }}>
          <DataGrid caption="Waiting now, by level" columns={[{ label: "Approval type" }, { label: "Level" }, { label: "Requests", numeric: true }]} rows={stepRows} noun="levels" minWidth="auto" />
        </ChartFrame>
        <ChartFrame title={`Time to decide, per level (${windows.levels.label.toLowerCase()})`} note={`${periodText(windows.levels)}. From a step reaching the approver to the decision, calendar time.`} testid="summary-speed" state={speedRows.length ? { kind: "ready" } : { kind: "empty", text: "No decisions yet." }}>
          <DataGrid caption="Time to decide, per level" columns={[{ label: "Approval type" }, { label: "Level" }, { label: "Decisions", numeric: true }, { label: "Average", numeric: true }, { label: "Slowest", numeric: true }]} rows={speedRows} noun="levels" minWidth="auto" />
        </ChartFrame>
      </div>
      <section id="overdue-approvals" className="scroll-mt-24">
        <ChartFrame title={`Overdue approvals: ${count(overdue.page.total)}`} note="Every step past its due time now, on a request in progress (requests on hold are paused). The same rule as the figure above. Search, sort and page here; each row opens its request." testid="summary-overdue">
          <SearchBox links={links} value={context.query.q} label="Search overdue approvals" placeholder="Request, title, approver or level" id="overdue-q" />
          <ServerRegister rows={overdue.rows} rowKey={(row) => `${row.requestId}:${row.level}:${row.approver}`} page={overdue.page} columns={overdueColumns} sort={context.query.sort} dir={context.query.dir} size={context.query.size} searched={Boolean(context.query.q)} href={links.self} noun="overdue approvals" minWidth="min-w-[720px]" testid="overdue-register" />
        </ChartFrame>
      </section>
      {/* Full width: five and six columns (the old page's month table was cut off at half width, D-397). */}
      <div className="grid grid-cols-1 gap-4">
        <ChartFrame title={`Decisions by person (${windows.decisions.label.toLowerCase()})`} note={`${periodText(windows.decisions)}. By who decided (a delegate's decision counts for the delegate).`} testid="summary-people" state={personRows.length ? { kind: "ready" } : { kind: "empty", text: "No decisions in this period." }}>
          <DataGrid caption="Decisions by person" columns={[{ label: "Person" }, { label: "Approved", numeric: true }, { label: "Rejected", numeric: true }, { label: "Changes asked", numeric: true }, { label: "Average time", numeric: true }]} rows={personRows} noun="people" minWidth="auto" />
        </ChartFrame>
        <ChartFrame title={windows.months ? "Requests by month (raised in the period)" : "Requests by month (last 6 months)"} note="By the month raised; Approved, Rejected, Withdrawn and Still open are those requests' status now." testid="summary-months" state={monthRows.length ? { kind: "ready" } : { kind: "empty", text: "No requests yet." }}>
          <DataGrid caption="Requests by month" columns={[{ label: "Month" }, { label: "Raised", numeric: true }, { label: "Approved", numeric: true }, { label: "Rejected", numeric: true }, { label: "Withdrawn", numeric: true }, { label: "Still open", numeric: true }]} rows={monthRows} noun="months" minWidth="auto" />
        </ChartFrame>
      </div>
    </div>
  );
}
