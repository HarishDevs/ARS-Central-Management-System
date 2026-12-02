import Link from "next/link";
import { AlarmClock, Hourglass, Timer, Users } from "lucide-react";
import { KpiTile } from "@/features/analytics/kpi/KpiTile";
import { ChartFrame } from "@/features/analytics/charts/ChartFrame";
import { BarList } from "@/features/analytics/Charts";
import { ServerRegister, type RegisterColumn } from "@/features/analytics/grid/ServerRegister";
import { AGE_BANDS, ageText, bandOf } from "@/server/workload/summary";
import { departmentBucket } from "@/server/lists/group-rows";
import { oldestBucket } from "@/server/admin/lists";
import { loadWorkloadTab, type AdminContext, type WorkloadPerson } from "@/server/analytics/modules/admin/data";
import { listRows } from "@/server/analytics/modules/admin/rules";
import { adminRowValue, adminSearchOf } from "@/server/analytics/modules/admin/columns";
import { count, SearchBox, type AdminLinks } from "@/features/analytics/modules/admin/parts";

// v1.107.0 (D-613): the Workload tab (#12, was /admin/insights/workload; the
// address is unchanged). The same figures (server/workload/summary.ts: waiting
// now, overdue, people, median and oldest wait, the age bands), now with the
// department filter, search, server-sorted / grouped / paged table and charts.
// Bulk reassignment is unchanged: "Move pending tasks" opens
// /admin/insights/workload/reassign (its server action, permission check, audit
// entries and the approval invariants are untouched); a person's "Waiting" count
// opens it with that person's pending tasks, and their name opens their admin
// page (Hand over pending approvals).
type Item = { row: WorkloadPerson; group: string | null };

export async function WorkloadTab({ context, links }: { context: AdminContext; links: AdminLinks }) {
  const { summary, people, tasks } = await loadWorkloadTab(context);
  const { q, sort, dir, page, size, group } = context.query;
  const list = listRows(people, {
    q,
    sort,
    dir,
    page,
    size,
    searchOf: (row) => adminSearchOf("workload", row),
    valueOf: (row, column) => adminRowValue("workload", row, column),
    groupOf: group === "department" ? (row) => departmentBucket(row.department) : group === "overdue" ? (row) => (row.overdue ? ["Has overdue", 0] : ["Nothing overdue", 1]) : group === "oldest" ? (row) => oldestBucket(row.oldestHours) : null,
  });
  const bands = AGE_BANDS.map((band) => ({ label: band.label, value: tasks.filter((task) => bandOf(task.ageHours) === band.key).length }));
  const byDepartment = new Map<string, { waiting: number; overdue: number }>();
  for (const row of people) {
    const key = row.department ?? "No department";
    const entry = byDepartment.get(key) ?? { waiting: 0, overdue: 0 };
    entry.waiting += row.pending;
    entry.overdue += row.overdue;
    byDepartment.set(key, entry);
  }
  const departments = [...byDepartment].sort((a, b) => b[1].waiting - a[1].waiting || a[0].localeCompare(b[0]));
  const right = true;
  const columns: RegisterColumn<Item>[] = [
    ...(list.groups ? [{ key: "group_label", label: group === "department" ? "Department" : group === "overdue" ? "Overdue" : "Oldest wait", sortable: false, cell: (item: Item) => <span className="text-label font-semibold">{item.group}</span> } satisfies RegisterColumn<Item>] : []),
    {
      key: "name",
      label: "Person",
      cardTitle: true,
      cell: ({ row }) => (
        <span>
          <Link href={`/admin/users/${row.approverId}`} className="link" title="Open their page (Hand over pending approvals)">
            {row.name}
          </Link>
          {row.onHold > 0 && <span className="block text-caption text-ink-muted">{row.onHold} on hold</span>}
        </span>
      ),
    },
    { key: "department", label: "Department", cell: ({ row }) => row.department ?? <span className="text-ink-faint">—</span> },
    {
      key: "pending",
      label: "Waiting",
      numeric: right,
      cell: ({ row }) => (
        <Link href={`/admin/insights/workload/reassign?from=${row.approverId}`} className="link tabular-nums" title="Their pending tasks (Move pending tasks)" data-testid={`workload-waiting-${row.approverId}`}>
          {count(row.pending)}
        </Link>
      ),
    },
    { key: "overdue", label: "Overdue", numeric: right, cell: ({ row }) => <span className={`tabular-nums ${row.overdue ? "font-semibold text-danger-600" : ""}`}>{count(row.overdue)}</span> },
    ...AGE_BANDS.map((band) => ({ key: `band_${band.key}`, label: band.label, numeric: right, cell: ({ row }: Item) => <span className="tabular-nums">{row.bands[band.key] || "—"}</span> })),
    { key: "median", label: "Median wait", numeric: right, cell: ({ row }) => <span className="tabular-nums">{ageText(row.medianHours)}</span> },
    { key: "oldest", label: "Oldest", numeric: right, cell: ({ row }) => <span className="tabular-nums">{ageText(row.oldestHours)}</span> },
  ];
  return (
    <div className="space-y-5">
      <section aria-label="Headline figures" className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="admin-kpis">
        <KpiTile metric="ad_waiting_now" icon={Hourglass} tint="blue" label="Waiting now" value={count(summary.total)} href="#workload-people" testid="kpi-waiting" />
        <KpiTile metric="ad_workload_overdue" icon={AlarmClock} tint="red" label="Overdue" value={count(summary.overdue)} href={links.self({ sort: "overdue", dir: "desc", page: undefined })} testid="kpi-overdue" />
        <KpiTile metric="ad_people_waiting" icon={Users} tint="blue" label="People with something waiting" value={count(people.length)} href="#workload-people" testid="kpi-people" />
        <KpiTile metric="ad_median_wait" icon={Timer} tint="amber" label="Typical wait (median)" value={summary.total ? ageText(summary.medianHours) : "—"} testid="kpi-median" note="Ages count calendar time" />
      </section>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <BarList title="Waiting, by age" rows={summary.total ? bands : []} empty="Nothing is waiting on anyone." />
        <BarList title="Waiting, by department (overdue in the note)" rows={departments.slice(0, 15).map(([name, entry]) => ({ label: name, value: entry.waiting, note: `${count(entry.overdue)} overdue` }))} empty="Nothing is waiting on anyone." />
      </div>
      <section id="workload-people" className="scroll-mt-24">
        <ChartFrame title={`By person: ${count(list.page.total)}`} note="Approvals and work tasks waiting on each person right now. Waiting opens their pending tasks on Move pending tasks; the name opens their page, with Hand over pending approvals." testid="workload-table" state={people.length ? { kind: "ready" } : { kind: "empty", text: "Nothing is waiting on anyone." }}>
          <SearchBox links={links} value={q} label="Search people" placeholder="Name or department" id="admin-q" />
          <ServerRegister rows={list.rows} rowKey={(item) => String(item.row.approverId)} page={list.page} columns={columns} sort={sort} dir={dir} size={size} searched={Boolean(q)} href={links.self} noun="people" minWidth="min-w-[1000px]" testid="admin-register" />
        </ChartFrame>
      </section>
    </div>
  );
}
