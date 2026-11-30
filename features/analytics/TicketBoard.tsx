import { formatDate, formatMonth } from "@/lib/format/date";
import Link from "next/link";
import { ClientSortTable } from "@/features/ui/ClientSortTable";
import { analyticsTickets, openTicketsInScope, ticketMonths, type AnalyticsTicket, type TicketAnalyticsScope } from "@/lib/db/repositories/ticket-analytics.repository";
import { peopleOfDepartments } from "@/lib/db/repositories/meeting-analytics.repository";
import { viewerCategories } from "@/lib/db/repositories/tickets.repository";
import { teamOf } from "@/server/work/task-access";
import { TICKET_PRIORITIES, TICKET_PRIORITY_LABEL } from "@/server/modules/settings";
import { TICKET_STATUSES, TICKET_STATUS_LABEL, isOverdue } from "@/server/tickets/rules";
import { summariseStatusByDepartment, ticketFinishedAt, type PriorityFilter, type StatusTable } from "@/server/tickets/status-summary";
import { TicketStatusByDepartment } from "@/features/analytics/TicketStatusByDepartment";
import type { Scope, Viewer } from "@/server/analytics/scope";
import type { Period } from "@/server/analytics/periods";

// v1.56.0 (D-334, owner: "in the Analytics page ... it should also work as an
// access based"): the Tickets board of Analytics. The scope at the top decides
// which tickets count: Whole organisation (IT) = every ticket; otherwise the
// tickets raised by or assigned to the people in the scope (me; my reporting
// line, all levels; my departments), plus every ticket of the forms the
// viewer coordinates.
const IST = 330 * 60_000;
const istStart = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - IST);
const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : null);
const pctText = (value: number | null) => (value === null ? "—" : `${value}%`);
const avg = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const hours = (from: Date | null, to: Date | null) => (from && to ? Math.max(0, (to.getTime() - from.getTime()) / 3_600_000) : null);
const dayText = (day: string) => formatDate(day);
const hoursText = (value: number | null) => (value === null ? "—" : value < 24 ? `${Math.round(value)} h` : `${(value / 24).toFixed(1)} days`);

async function scopeFor(scope: Scope, viewer: Viewer): Promise<TicketAnalyticsScope> {
  // v1.57.0 (D-336): the IT team named in Admin → Ticket categories sees every ticket.
  const named = await viewerCategories(viewer.id).catch((): number[] => []);
  if (scope.kind === "ORGANISATION" || named === "ALL") return { all: true };
  const categoryIds = named;
  if (scope.kind === "TEAM") return { all: false, peopleIds: [viewer.id, ...(await teamOf(viewer.id))], viewerId: viewer.id, categoryIds };
  if (scope.kind === "DEPARTMENT") return { all: false, peopleIds: [viewer.id, ...(await peopleOfDepartments(scope.departmentIds ?? []))], viewerId: viewer.id, categoryIds };
  return { all: false, peopleIds: [viewer.id], viewerId: viewer.id, categoryIds };
}

// v1.98.0 (D-501, D-504, owner: "the date to be considered for IT or ticket
// completion date not the Ticket closure date"): on this board a ticket is
// finished when IT completed it (Awaiting confirmation or Closed; the moment
// is resolved_at, else closed_at: ticketFinishedAt). Completed = finished;
// Open = not finished; Resolution = raised → completed by IT, finished tickets
// only. Closed and Auto closed still count the closure itself.
interface Figures {
  raised: number;
  completed: number;
  closed: number;
  autoClosed: number;
  open: number;
  reopened: number;
  firstResponse: number | null;
  resolution: number | null;
  rating: number | null;
  rated: number;
}
function figuresOf(rows: readonly AnalyticsTicket[]): Figures {
  const ratings = rows.map((row) => row.rating).filter((value): value is number => value !== null);
  const finished = rows.map((row) => ({ row, at: ticketFinishedAt(row) })).filter((item): item is { row: AnalyticsTicket; at: Date } => item.at !== null);
  return {
    raised: rows.length,
    completed: finished.length,
    closed: rows.filter((row) => row.status === "CLOSED").length,
    autoClosed: rows.filter((row) => row.status === "CLOSED" && row.closeKind === "AUTO").length,
    open: rows.length - finished.length,
    reopened: rows.filter((row) => row.reopenCount > 0).length,
    firstResponse: avg(rows.map((row) => hours(row.submittedAt, row.firstResponseAt)).filter((value): value is number => value !== null)),
    resolution: avg(finished.map((item) => hours(item.row.submittedAt, item.at)).filter((value): value is number => value !== null)),
    rating: ratings.length ? Math.round((ratings.reduce((sum, value) => sum + value, 0) / ratings.length) * 10) / 10 : null,
    rated: ratings.length,
  };
}
function groupBy(rows: readonly AnalyticsTicket[], key: (row: AnalyticsTicket) => string) {
  const groups = new Map<string, AnalyticsTicket[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return [...groups.entries()].map(([label, items]) => ({ label, figures: figuresOf(items) })).sort((a, b) => b.figures.raised - a.figures.raised);
}
const BREAKDOWN_HEAD = ["Raised", "Open", "Completed by IT", "Closed", "Auto closed", "Reopened", "First response", "Resolution", "Rating"];
const breakdownRow = (label: string, f: Figures): React.ReactNode[] => [label, f.raised, f.open, f.completed, f.closed, f.autoClosed, f.reopened, hoursText(f.firstResponse), hoursText(f.resolution), f.rating === null ? "—" : `${f.rating} / 5`];

export async function TicketBoard({ scope, viewer, period, previous }: { scope: Scope; viewer: Viewer; period: Period; previous: Period }) {
  const ticketScope = await scopeFor(scope, viewer);
  const end = (day: string) => new Date(istStart(day).getTime() + 86_400_000);
  const yearAgo = new Date(istStart(period.to).getTime() - 365 * 86_400_000);
  const [rows, before, open, months] = await Promise.all([
    analyticsTickets(ticketScope, istStart(period.from), end(period.to)),
    analyticsTickets(ticketScope, istStart(previous.from), end(previous.to)),
    openTicketsInScope(ticketScope),
    ticketMonths(ticketScope, yearAgo),
  ]);
  const now = figuresOf(rows);
  const then = figuresOf(before);
  const at = new Date();
  const overdueNow = open.filter((row) => isOverdue(row, at));
  // v1.98.0 (D-504): open now = not completed by IT (Awaiting confirmation is completed).
  const openNow = open.filter((row) => ticketFinishedAt(row) === null);
  const assignees = new Map<string, { name: string; open: number; overdue: number; awaiting: number }>();
  for (const row of open) {
    const key = row.assigneeName ?? "Not assigned";
    const entry = assignees.get(key) ?? { name: key, open: 0, overdue: 0, awaiting: 0 };
    if (row.status === "AWAITING_CONFIRMATION") entry.awaiting += 1;
    else entry.open += 1;
    if (isOverdue(row, at)) entry.overdue += 1;
    assignees.set(key, entry);
  }
  const assigneeRows = [...assignees.values()].sort((a, b) => b.overdue - a.overdue || b.open - a.open).slice(0, 25);
  const statusNow = TICKET_STATUSES.filter((status) => status !== "CLOSED").map((status) => [TICKET_STATUS_LABEL[status], open.filter((row) => row.status === status).length] as const);
  // v1.59.2 (D-360, owner: "Priority wise IT Software Issues Status"): the
  // tickets raised in the period, one table per form, a row per department.
  // Worked out here for All and each priority; ?tpriority= picks one.
  const priorityOptions: { value: PriorityFilter; label: string }[] = [{ value: "ALL", label: "All" }, ...TICKET_PRIORITIES.map((priority) => ({ value: priority, label: TICKET_PRIORITY_LABEL[priority] }))];
  const statusTables: Partial<Record<PriorityFilter, StatusTable[]>> = Object.fromEntries(priorityOptions.map((option) => [option.value, summariseStatusByDepartment(rows, option.value, at)]));
  const byPriority = TICKET_PRIORITIES.map((priority) => ({ label: TICKET_PRIORITY_LABEL[priority], figures: figuresOf(rows.filter((row) => row.priority === priority)) })).filter((row) => row.figures.raised > 0);

  return (
    <div data-testid="ticket-analytics">
      <p className="mb-4 text-label text-ink-muted">
        {ticketScope.all
          ? "Every ticket in the organisation."
          : scope.kind === "TEAM"
            ? "Tickets raised by or assigned to you or anyone below you in the reporting line (all levels), and every ticket of the forms you coordinate."
            : scope.kind === "DEPARTMENT"
              ? "Tickets raised by or assigned to the people of the departments you head, and every ticket of the forms you coordinate."
              : "Tickets you raised or were assigned, and every ticket of the forms you coordinate."}{" "}
        Period figures count tickets raised in the period; “now” figures ignore the period.
      </p>

      <Section title="Status by department">
        <p className="mb-3 text-caption text-ink-muted">
          Tickets raised in the period. Due is the Target date, or else the Required date (end of that day). A ticket counts as finished when IT completed it (the work marked done, now awaiting the requester’s confirmation or closed), not when it was closed. On time: completed by IT by the due, or with no due date. Delay: completed by IT after the due. Overdue: not completed and the due has passed. Not due: not completed, due not passed or no due date.
        </p>
        <TicketStatusByDepartment options={priorityOptions} tables={statusTables} from={dayText(period.from)} to={dayText(period.to)} />
      </Section>

      <Section title="Volume">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Kpi label="Tickets raised" value={String(now.raised)} change={<Change now={now.raised} before={then.raised} />} />
          <Kpi label="Completed by IT" value={String(now.completed)} note={`${pctText(pct(now.completed, now.raised))} of those raised · ${now.closed} closed (${now.autoClosed} auto closed)`} change={<Change now={now.completed} before={then.completed} />} />
          <Kpi label="Open now" value={String(openNow.length)} note={`${overdueNow.length} overdue · ${open.length - openNow.length} completed by IT, awaiting confirmation`} />
          <Kpi label="Reopened" value={String(now.reopened)} note="Raised in the period and reopened at least once" change={<Change now={now.reopened} before={then.reopened} lowerIsBetter />} />
        </div>
      </Section>

      <Section title="Speed and satisfaction">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Kpi label="First response (average)" value={hoursText(now.firstResponse)} note="Raised → first assigned" />
          <Kpi label="Resolution (average)" value={hoursText(now.resolution)} note="Raised → completed by IT" />
          <Kpi label="Rating (average)" value={now.rating === null ? "—" : `${now.rating} / 5`} note={`${now.rated} rated`} />
        </div>
      </Section>

      <div className="mb-8 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Section title="Where the open tickets are (now)">
          <Table caption="Open tickets by status" head={["Status", "Tickets"]} rows={statusNow.map(([label, count]) => [label, count])} testid="ticket-status-now" />
        </Section>
        <Section title="Assignees (now)">
          <Table caption="Open tickets by assignee" head={["Assignee", "Open", "Overdue", "Awaiting confirmation"]} rows={assigneeRows.map((row) => [row.name, row.open, row.overdue, row.awaiting])} testid="ticket-assignees" />
        </Section>
      </div>

      <Section title="By category">
        <Table caption="Tickets by category" head={["Category", ...BREAKDOWN_HEAD]} rows={groupBy(rows, (row) => row.categoryName).map((row) => breakdownRow(row.label, row.figures))} testid="ticket-by-category" />
      </Section>
      <Section title="By ticket form">
        <Table caption="Tickets by form" head={["Form", ...BREAKDOWN_HEAD]} rows={groupBy(rows, (row) => `${row.categoryName} · ${row.typeName}`).map((row) => breakdownRow(row.label, row.figures))} />
      </Section>
      <Section title="By requester's department">
        <Table caption="Tickets by department" head={["Department", ...BREAKDOWN_HEAD]} rows={groupBy(rows, (row) => row.departmentName ?? "No department").map((row) => breakdownRow(row.label, row.figures))} />
      </Section>
      <Section title="By priority">
        <Table caption="Tickets by priority" head={["Priority", ...BREAKDOWN_HEAD]} rows={byPriority.map((row) => breakdownRow(row.label, row.figures))} />
      </Section>

      <Section title="Twelve months">
        <Table
          caption="Tickets by month"
          head={["Month", "Raised", "Completed by IT", "Auto closed"]}
          rows={months.map((row) => [formatMonth(row.month), row.raised, row.completed, row.autoClosed])}
        />
      </Section>

      <Section title="Overdue now">
        <Table
          caption="Overdue tickets"
          head={["Ticket", "Category", "Priority", "Assignee", "Target date"]}
          rows={overdueNow.slice(0, 20).map((row) => [
            <Link key={row.id} href={`/users/tickets/${row.id}`} className="link">
              {row.ticketNo} {row.title}
            </Link>,
            row.categoryName,
            TICKET_PRIORITY_LABEL[row.priority],
            row.assigneeName ?? "—",
            formatDate(row.dueAt, { empty: "—" }),
          ])}
        />
      </Section>
    </div>
  );
}

function Change({ now, before, lowerIsBetter = false }: { now: number | null; before: number | null; lowerIsBetter?: boolean }) {
  if (now === null || before === null) return <span className="text-caption text-ink-muted">No earlier figure to compare</span>;
  const diff = now - before;
  if (diff === 0) return <span className="text-caption text-ink-muted">Same as the previous period</span>;
  const good = lowerIsBetter ? diff < 0 : diff > 0;
  return (
    <span className={`text-caption ${good ? "text-success-600" : "text-danger-600"}`}>
      {diff > 0 ? "▲" : "▼"} {Math.abs(diff)} vs previous period
    </span>
  );
}

function Kpi({ label, value, note, change }: { label: string; value: string; note?: string; change?: React.ReactNode }) {
  return (
    <div className="card px-4 py-3">
      <p className="text-caption text-ink-muted">{label}</p>
      <p className="text-stat font-semibold tabular-nums">{value}</p>
      {note && <p className="text-caption text-ink-muted">{note}</p>}
      {change}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="mb-8">
      <h2 className="mb-3 text-body font-semibold">{title}</h2>
      {children}
    </section>
  );
}

// v1.58.0 (D-351, owner): every column sorts both ways (ClientSortTable).
function Table({ caption, head, rows, testid }: { caption: string; head: string[]; rows: React.ReactNode[][]; testid?: string }) {
  return <ClientSortTable caption={caption} head={head} rows={rows} testid={testid} minWidth="min-w-[480px]" />;
}
