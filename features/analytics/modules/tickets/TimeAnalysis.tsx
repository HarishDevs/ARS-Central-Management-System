import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  Hourglass,
  Ticket,
  UserX,
} from "lucide-react";
import { formatDateTime } from "@/lib/format/date";
import { ChartFrame } from "@/features/analytics/charts/ChartFrame";
import { Donut, GroupedBars } from "@/features/analytics/charts/Composition";
import { Heatmap } from "@/features/analytics/Charts";
import { DataGrid, type GridRow } from "@/features/analytics/grid/DataGrid";
import {
  ServerRegister,
  type RegisterColumn,
} from "@/features/analytics/grid/ServerRegister";
import { KpiTile } from "@/features/analytics/kpi/KpiTile";
import {
  TicketPriorityBadge,
  TicketStatusBadge,
} from "@/features/tickets/TicketParts";
import { boardHref } from "@/server/tickets/analytics-board";
import type { TicketBoardContext } from "@/server/analytics/modules/tickets/data";
import {
  loadTimeAnalysis,
  TIME_PARAMS,
} from "@/server/analytics/modules/tickets/time";
import {
  AGE_BANDS,
  CLOSE_BANDS,
  NOW_VIEWS,
  TIME_VIEWS,
  TIME_VIEW_LABEL,
  WEEKDAY_LABEL,
  hourLabel,
  hoursText,
  pctText,
  type GroupTime,
  type TicketTimes,
  type TimeSort,
  type TimeView,
} from "@/server/tickets/time-analysis";
import type { TicketStatus } from "@/server/tickets/rules";

// v1.112.0 (D-649..D-654; owner's request of 5 Dec 2026 and mock-up 121, a visual
// reference only): the Time Analysis tab of Ticket Analytics. Ten numbered sections
// on one page, under the board's own filter bar (period, department, IT employee,
// priority, category, form, reset). Every number opens the matching tickets in
// section 10 (the address carries tview / tband / wd / hr / hb). Built from the
// shared Analytics pieces (KpiTile, ChartFrame, Donut, GroupedBars, Heatmap,
// DataGrid, ServerRegister); colours are the chart tokens (validated light and
// dark); text stays in the text tokens; every chart prints its numbers.
type Query = Record<string, string | undefined>;
const count = (value: number) => value.toLocaleString("en-IN");
const exact = (value: number | null) =>
  value === null ? "N/A" : `${value.toFixed(2)} hours`;
const when = (value: Date | null) => formatDateTime(value, { empty: "N/A" });

export async function TimeAnalysisTab({
  context,
  raw,
  path,
  base,
  canExport,
  exportHref,
}: {
  context: TicketBoardContext;
  raw: Query;
  path: string;
  base: Query;
  canExport: boolean;
  exportHref: (kind: string, format: "csv" | "xlsx") => string;
}) {
  const data = await loadTimeAnalysis(context, raw);
  const { summary: s, before, pending } = data;
  const { query } = context;
  // The tab's address now (filters + drill + list), and a drill that opens the register.
  const current: Query = {
    ...base,
    ...Object.fromEntries(
      TIME_PARAMS.map((name) => [name, raw[name] || undefined]),
    ),
    q: query.q || undefined,
    dir: raw.dir === "desc" ? "desc" : undefined,
    size: query.size !== 10 ? String(query.size) : undefined,
  };
  const href = (changes: Query) =>
    `${boardHref(path, current, changes)}#time-register`;
  const drill = (changes: Query = {}) =>
    `${boardHref(path, base, changes)}#time-register`;
  const minutes = (hours: number | null) =>
    hours === null ? null : Math.round(hours * 60);
  const nowMinutes = minutes(s.calendar.average);
  const beforeMinutes = minutes(before.average);

  return (
    <div className="space-y-5" data-testid="time-analysis">
      <header className="flex items-start gap-3">
        <span
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary-50 text-primary-700"
          aria-hidden="true"
        >
          <Clock className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <h2 className="text-section font-semibold">Time Analysis</h2>
          <p className="text-label text-ink-muted">
            Understand how much time IT takes to handle and close tickets.
          </p>
          <p className="mt-1 text-caption text-ink-muted">
            Tickets raised in the period. Time to complete: raised → completed
            by IT (the requester&apos;s confirmation is shown apart). Calendar
            hours, with working hours (working days and holidays of Admin →
            Calendar) beside them. India time.
          </p>
        </div>
      </header>

      <section
        aria-label="Time analysis figures"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
        data-testid="time-kpis"
      >
        <KpiTile
          metric="tt_total"
          icon={Ticket}
          tint="blue"
          label="Total tickets"
          value={count(s.total)}
          href={drill()}
          testid="time-kpi-total"
          note="Raised in the period"
          compare={{ now: s.total, before: before.total }}
        />
        <KpiTile
          metric="tt_completed"
          icon={CheckCircle2}
          tint="green"
          label="Completed by IT"
          value={`${count(s.completed)} (${pctText(s.completedPct)})`}
          href={drill({ tview: "completed" })}
          testid="time-kpi-completed"
          note="Awaiting confirmation or closed"
          compare={{ now: s.completed, before: before.completed }}
        />
        <KpiTile
          metric="tt_open"
          icon={Hourglass}
          tint="amber"
          label="Open"
          value={`${count(s.open)} (${pctText(s.openPct)})`}
          href={drill({ tview: "open" })}
          testid="time-kpi-open"
          note="Not completed by IT yet"
          compare={{ now: s.open, before: before.open }}
        />
        <KpiTile
          metric="tt_to_complete"
          icon={Clock}
          tint="blue"
          label="Average time to complete"
          value={hoursText(s.calendar.average)}
          href={drill({ tview: "completed" })}
          testid="time-kpi-average"
          note={`Working hours: ${hoursText(s.working.average)} · Calendar hours: ${hoursText(s.calendar.average)}`}
          compare={
            nowMinutes !== null && beforeMinutes !== null
              ? {
                  now: nowMinutes,
                  before: beforeMinutes,
                  against: "previous period, in minutes",
                }
              : undefined
          }
        />
      </section>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Section
          n="01"
          title="Ticket Time Analysis"
          question="How many hours do tickets take?"
          note="Completed tickets raised in the period. Average, median and P90 (linear between ranks) of raised → completed by IT, calendar hours. Fastest and longest open their ticket. Within 8 / 24 hours: of the completed tickets."
          testid="time-s01"
          empty={s.calendar.count === 0}
        >
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat
              label="Average"
              value={hoursText(s.calendar.average)}
              tip={exact(s.calendar.average)}
              note={`Working: ${hoursText(s.working.average)}`}
            />
            <Stat
              label="Median"
              value={hoursText(s.calendar.median)}
              tip={exact(s.calendar.median)}
              note={`Working: ${hoursText(s.working.median)}`}
            />
            <Stat
              label="P90"
              value={hoursText(s.calendar.p90)}
              tip={exact(s.calendar.p90)}
              note="9 in 10 took this or less"
            />
            <Stat
              label="Completed"
              value={count(s.calendar.count)}
              href={drill({ tview: "completed" })}
              note="Tickets measured"
            />
            <Stat
              label="Fastest"
              value={hoursText(s.fastest?.toComplete?.calendar ?? null)}
              tip={exact(s.fastest?.toComplete?.calendar ?? null)}
              href={s.fastest ? `/users/tickets/${s.fastest.id}` : undefined}
              note={s.fastest?.ticketNo ?? "N/A"}
            />
            <Stat
              label="Longest"
              value={hoursText(s.longest?.toComplete?.calendar ?? null)}
              tip={exact(s.longest?.toComplete?.calendar ?? null)}
              href={s.longest ? `/users/tickets/${s.longest.id}` : undefined}
              note={s.longest?.ticketNo ?? "N/A"}
            />
            <Stat
              label="Within 8 hours"
              value={pctText(
                s.calendar.count ? (s.within8 / s.calendar.count) * 100 : null,
              )}
              href={drill({ tview: "within8" })}
              note={`${count(s.within8)} of ${count(s.calendar.count)}`}
            />
            <Stat
              label="Within 24 hours"
              value={pctText(
                s.calendar.count ? (s.within24 / s.calendar.count) * 100 : null,
              )}
              href={drill({ tview: "within24" })}
              note={`${count(s.within24)} of ${count(s.calendar.count)}`}
            />
          </div>
        </Section>

        <Section
          n="02"
          title="Time Distribution"
          question="How many tickets fall under each time range?"
          note="Completed tickets raised in the period, by raised → completed by IT (calendar hours). A band includes its lower bound. Each band opens its tickets."
          testid="time-s02"
          empty={s.calendar.count === 0}
        >
          <HBars
            title="Completed tickets by time to complete"
            rows={s.bands.map((band) => ({
              key: band.key,
              label: band.label,
              value: band.count,
              text: `${count(band.count)} (${pctText(band.pct)})`,
              href: band.count
                ? drill({ tview: "completed", tband: band.key })
                : undefined,
              tip: `${band.label}: ${band.count} tickets (${pctText(band.pct)} of ${s.calendar.count} completed)`,
            }))}
            testid="time-bands"
          />
        </Section>

        <Section
          n="03"
          title="Time by Department"
          question="Which department takes more time?"
          note="The requester's department. Bars: average time to complete (calendar hours), slowest first. Departments with no completed ticket show N/A. Each department opens its tickets (it also sets the Department filter)."
          testid="time-s03"
          empty={s.total === 0}
        >
          <HBars
            title="Average time to complete by department"
            rows={groupBars(s.departments.slice(0, 8), (row) =>
              drill({ dept: String(row.id) }),
            )}
            testid="time-dept-bars"
          />
          {s.departments.length > 8 && (
            <p className="mt-2 text-caption text-ink-muted">
              The 8 slowest of {s.departments.length}; every department is in
              the table.
            </p>
          )}
          <div className="mt-3">
            <DataGrid
              caption="Time by department"
              columns={[
                { label: "Department" },
                ...[
                  "Tickets",
                  "Completed",
                  "Average",
                  "Median",
                  "Over 24 h",
                ].map((label) => ({ label, numeric: true })),
              ]}
              rows={s.departments.map((row) =>
                groupRow(
                  row,
                  [
                    { value: row.total },
                    { value: row.completed, view: "completed" },
                    { value: row.average, hours: true },
                    { value: row.median, hours: true },
                    { value: row.over24, view: "over24" },
                  ],
                  { dept: String(row.id) },
                  drill,
                ),
              )}
              noun="departments"
              minWidth="min-w-[520px]"
              dense
              searchable={s.departments.length > 10}
              testid="time-dept-table"
            />
          </div>
        </Section>

        <Section
          n="04"
          title="Time by Employee"
          question="How much time does each employee take?"
          note="The current assignee of the tickets raised in the period. Assigned: their tickets; Completed / Open: by IT completion; Average and Median: time to complete (calendar hours); Over 8 h: completed in more than 8 hours; Reopened: reopened at least once. Sort any column; every count opens its tickets."
          testid="time-s04"
          empty={s.total === 0}
        >
          <DataGrid
            caption="Time by employee"
            columns={[
              { label: "Employee" },
              ...[
                "Assigned",
                "Completed",
                "Open",
                "Average",
                "Median",
                "Over 8 h",
                "Reopened",
              ].map((label) => ({ label, numeric: true })),
            ]}
            rows={s.employees.map((row) =>
              groupRow(
                row,
                [
                  { value: row.total },
                  { value: row.completed, view: "completed" },
                  { value: row.open, view: "open" },
                  { value: row.average, hours: true },
                  { value: row.median, hours: true },
                  { value: row.over8, view: "over8" },
                  { value: row.reopened, view: "reopened" },
                ],
                { assignee: String(row.id) },
                drill,
              ),
            )}
            noun="employees"
            minWidth="min-w-[640px]"
            dense
            testid="time-employee-table"
          />
        </Section>

        <Section
          n="05"
          title="Time by Ticket Type"
          question="Which issues take more time?"
          note="By the ticket's category. Bars: average time to complete (calendar hours), slowest first. Each category opens its tickets (it also sets the Category filter)."
          testid="time-s05"
          empty={s.total === 0}
        >
          <HBars
            title="Average time to complete by category"
            rows={groupBars(s.categories.slice(0, 8), (row) =>
              drill({ cat: String(row.id) }),
            )}
            testid="time-category-bars"
          />
          <div className="mt-3">
            <DataGrid
              caption="Time by ticket type"
              columns={[
                { label: "Ticket type" },
                ...["Tickets", "Average", "Median", "Longest", "Over 24 h"].map(
                  (label) => ({ label, numeric: true }),
                ),
              ]}
              rows={s.categories.map((row) =>
                groupRow(
                  row,
                  [
                    { value: row.total },
                    { value: row.average, hours: true },
                    { value: row.median, hours: true },
                    { value: row.max, hours: true },
                    { value: row.over24, view: "over24" },
                  ],
                  { cat: String(row.id) },
                  drill,
                ),
              )}
              noun="ticket types"
              minWidth="min-w-[520px]"
              dense
              searchable={s.categories.length > 10}
              testid="time-category-table"
            />
          </div>
        </Section>

        <Section
          n="06"
          title="Priority Analysis"
          question="How much time does each priority take?"
          note="The priorities used by tickets raised in the period (Critical, Most Important, Important, High, Normal; only those with tickets). Response: raised → first response. Close: raised → completed by IT. Calendar hours. No priority targets are configured, so there is no compliance figure yet."
          testid="time-s06"
          empty={s.priorities.length === 0}
        >
          <ul
            className="grid grid-cols-1 gap-2 sm:grid-cols-2"
            data-testid="time-priorities"
          >
            {s.priorities.map((row) => (
              <li
                key={row.key}
                className="rounded-lg border border-line px-3 py-2.5"
                data-testid="time-priority"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <TicketPriorityBadge priority={row.key} />
                  <Link
                    href={drill({ prio: row.key })}
                    className="link text-label tabular-nums"
                  >
                    {count(row.total)} tickets
                  </Link>
                </div>
                <dl className="mt-2 grid grid-cols-3 gap-2 text-caption">
                  <Fig
                    label="Avg response"
                    value={hoursText(row.avgResponse)}
                    tip={exact(row.avgResponse)}
                  />
                  <Fig
                    label="Avg close"
                    value={hoursText(row.average)}
                    tip={exact(row.average)}
                  />
                  <Fig
                    label="Median close"
                    value={hoursText(row.median)}
                    tip={exact(row.median)}
                  />
                </dl>
                <p className="mt-1.5 text-caption text-ink-muted">
                  No target set
                </p>
              </li>
            ))}
          </ul>
        </Section>

        <Section
          n="07"
          title="Pending Ticket Time"
          question="How long have open tickets been pending?"
          note="Now: every ticket not completed by IT (New, Assigned, In progress, Reopened), whenever raised; the period doesn't apply, the other filters do. Age: calendar time since raised. Above Normal: Critical, Most Important, Important or High."
          testid="time-s07"
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,10rem)_1fr]">
            <div className="flex flex-row flex-wrap gap-2 sm:flex-col">
              <Stat
                label="Pending now"
                value={count(pending.total)}
                href={drill({ tview: "pending" })}
                note="Open tickets"
              />
              <Stat
                label="Not assigned"
                value={count(pending.unassigned)}
                href={drill({ tview: "unassigned" })}
                note="Waiting for a coordinator"
                icon={UserX}
              />
              <Stat
                label="Above Normal"
                value={count(pending.aboveNormal)}
                href={drill({ tview: "above_normal" })}
                note="Priority above Normal"
                icon={AlertTriangle}
              />
            </div>
            <div className="min-w-0">
              <HBars
                title="Pending tickets by age"
                rows={pending.bands.map((band) => ({
                  key: band.key,
                  label: band.label,
                  value: band.count,
                  text: `${count(band.count)} (${pctText(band.pct)})`,
                  href: band.count
                    ? drill({ tview: "pending", tband: band.key })
                    : undefined,
                  tip: `${band.label}: ${band.count} pending (${pctText(band.pct)})`,
                }))}
                testid="time-ageing"
              />
              <h3 className="mb-1 mt-4 text-label font-semibold">
                Oldest pending
              </h3>
              {pending.oldest.length === 0 ? (
                <p className="text-caption text-ink-muted">
                  Nothing is pending.
                </p>
              ) : (
                <ul
                  className="divide-y divide-line text-label"
                  data-testid="time-oldest"
                >
                  {pending.oldest.map((row) => (
                    <li
                      key={row.id}
                      className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5"
                    >
                      <span className="min-w-0">
                        <Link
                          href={`/users/tickets/${row.id}`}
                          className="link font-medium"
                        >
                          {row.ticketNo}
                        </Link>{" "}
                        <span className="text-ink-muted">
                          {row.assigneeName ?? "Not assigned"}
                        </span>
                      </span>
                      <span
                        className="tabular-nums"
                        title={exact(row.ageHours)}
                      >
                        {hoursText(row.ageHours)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </Section>

        <BusySection s={s} drill={drill} />

        <Section
          n="09"
          title="Working Hours Analysis"
          question="Office hours versus total hours?"
          note="Completed tickets raised in the period. Calendar: raised → completed by IT. Working: the part on working days (Admin → Calendar: working days and holidays; a working day counts whole, as on the approval clock). Non-working: the rest. Working-time %: Σ working ÷ Σ calendar."
          testid="time-s09"
          empty={s.calendar.count === 0}
        >
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="grid grid-cols-2 gap-2">
              <Stat
                label="Calendar hours"
                value={hoursText(s.workingShare.calendar)}
                tip={exact(s.workingShare.calendar)}
                note="Average, all time"
                href={drill({
                  tview: "completed",
                  tsort: "calendar",
                  dir: "desc",
                })}
              />
              <Stat
                label="Working hours"
                value={hoursText(s.workingShare.working)}
                tip={exact(s.workingShare.working)}
                note="Average, working days"
                href={drill({
                  tview: "completed",
                  tsort: "working",
                  dir: "desc",
                })}
              />
              <Stat
                label="Non-working hours"
                value={hoursText(s.workingShare.nonWorking)}
                tip={exact(s.workingShare.nonWorking)}
                note="Weekly offs and holidays"
              />
              <Stat
                label="Working time"
                value={pctText(s.workingShare.workingPct)}
                note="Of the calendar time"
              />
            </div>
            <Donut
              title="Average time to complete: working and non-working hours"
              centerLabel="Average"
              format={(value) => hoursText(value)}
              slices={[
                {
                  key: "working",
                  label: "Working hours",
                  value: round1(s.workingShare.working),
                  colorVar: "--color-chart-1",
                },
                {
                  key: "non",
                  label: "Non-working hours",
                  value: round1(s.workingShare.nonWorking),
                  colorVar: "--color-border-strong",
                },
              ]}
              testid="time-working-donut"
            />
          </div>
        </Section>

        <Section
          n="10"
          title="Ticket Register"
          question="Detailed ticket-level information"
          note="Server-side pages of the tickets behind the figures, with every stage moment. Time to complete in calendar and working hours. Search: ticket number, subject, requester, assignee. Each row opens the ticket. The Excel file adds every stage (response, assignment, pickup, IT work, confirmation, total) and the first completion."
          testid="time-s10"
          id="time-register"
          action={
            canExport ? (
              <a
                href={exportHref("time_register", "xlsx")}
                className="btn-secondary btn-compact inline-flex items-center gap-1.5"
                data-testid="time-export"
                download
              >
                <Download aria-hidden="true" className="h-4 w-4" />
                Export to Excel
              </a>
            ) : undefined
          }
        >
          <RegisterPart
            data={data}
            href={href}
            drill={drill}
            path={path}
            current={current}
          />
        </Section>
      </div>
    </div>
  );
}

const round1 = (value: number | null) =>
  value === null ? 0 : Math.round(value * 10) / 10;

// --- Pieces -------------------------------------------------------------------------
function Section({
  n,
  title,
  question,
  note,
  testid,
  children,
  empty = false,
  action,
  id,
}: {
  n: string;
  title: string;
  question: string;
  note: string;
  testid: string;
  children: React.ReactNode;
  empty?: boolean;
  action?: React.ReactNode;
  id?: string;
}) {
  return (
    <div
      id={id}
      className="min-w-0 scroll-mt-4"
      data-testid={id ? `${id}-anchor` : undefined}
    >
      <ChartFrame
        className="h-full"
        testid={testid}
        note={note}
        action={action}
        state={
          empty
            ? { kind: "empty", text: "No tickets for this selection." }
            : { kind: "ready" }
        }
        title={
          <span className="flex items-center gap-2">
            <span
              className="inline-flex h-6 min-w-8 items-center justify-center rounded-md bg-primary-50 px-1.5 text-caption font-bold tabular-nums text-primary-700"
              aria-hidden="true"
            >
              {n}
            </span>
            <span>
              {title}
              <span className="block text-caption font-normal text-ink-muted">
                {question}
              </span>
            </span>
          </span>
        }
      >
        {children}
      </ChartFrame>
    </div>
  );
}

function Stat({
  label,
  value,
  note,
  href,
  tip,
  icon: Icon,
}: {
  label: string;
  value: string;
  note?: string;
  href?: string;
  tip?: string;
  icon?: typeof Clock;
}) {
  const body = (
    <>
      <span className="flex items-center gap-1 text-caption text-ink-muted">
        {Icon && <Icon aria-hidden="true" className="h-3.5 w-3.5" />}
        {label}
      </span>
      <span
        className="text-section font-semibold tabular-nums text-ink"
        title={tip}
      >
        {value}
      </span>
      {note && (
        <span className="text-caption text-ink-muted">{note}</span>
      )}
    </>
  );
  const box =
    "flex min-w-[7.5rem] flex-1 flex-col gap-0.5 rounded-lg border border-line px-3 py-2";
  return href ? (
    <Link
      href={href}
      className={`${box} transition-colors hover:border-primary-600 hover:bg-surface-muted`}
      data-testid="time-stat"
    >
      {body}
    </Link>
  ) : (
    <div className={box} data-testid="time-stat">
      {body}
    </div>
  );
}

function Fig({
  label,
  value,
  tip,
}: {
  label: string;
  value: string;
  tip: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="font-semibold tabular-nums text-ink" title={tip}>
        {value}
      </dd>
    </div>
  );
}

interface BarRow {
  key: string;
  label: string;
  value: number;
  text: string;
  href?: string;
  tip: string;
}
// Labelled horizontal bars in one hue (magnitude), the number always printed;
// each row is the link (a big hit target) and carries the exact value as its tooltip.
function HBars({
  title,
  rows,
  testid,
}: {
  title: string;
  rows: BarRow[];
  testid?: string;
}) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  return (
    <figure data-testid={testid}>
      <figcaption className="sr-only">{title}</figcaption>
      <ul className="space-y-1">
        {rows.map((row) => {
          const inner = (
            <>
              <span className="truncate" title={row.label}>
                {row.label}
              </span>
              <span
                className="h-2.5 overflow-hidden rounded-sm bg-surface-muted"
                aria-hidden="true"
              >
                <span
                  className="block h-full rounded-sm"
                  style={{
                    width: `${(row.value / max) * 100}%`,
                    background: "var(--color-chart-1)",
                  }}
                />
              </span>
              <span className="whitespace-nowrap text-right tabular-nums">
                {row.text}
              </span>
            </>
          );
          const grid =
            "grid grid-cols-[minmax(0,8rem)_minmax(3rem,1fr)_auto] items-center gap-2 rounded px-1 py-1 text-label";
          return (
            <li key={row.key} title={row.tip} data-testid="time-bar">
              {row.href ? (
                <Link
                  href={row.href}
                  className={`${grid} hover:bg-surface-muted`}
                >
                  {inner}
                </Link>
              ) : (
                <div className={grid}>{inner}</div>
              )}
            </li>
          );
        })}
      </ul>
    </figure>
  );
}

function groupBars(
  rows: GroupTime[],
  hrefOf: (row: GroupTime) => string,
): BarRow[] {
  return rows.map((row) => ({
    key: String(row.id),
    label: row.name,
    value: row.average ?? 0,
    text: hoursText(row.average),
    href: hrefOf(row),
    tip: `${row.name}: average ${exact(row.average)} over ${row.completed} completed of ${row.total}`,
  }));
}

// A table row: the name opens the group's tickets; a count with a view opens that view;
// hours print as hours (exact value in the tooltip), N/A when nothing was measured.
type Col = { value: number | null; hours?: boolean; view?: TimeView };
function groupRow(
  row: GroupTime,
  cols: Col[],
  filter: Query,
  drill: (changes?: Query) => string,
): GridRow {
  const cells = cols.map(({ value, hours, view }, index) => {
    if (value === null)
      return (
        <span key={index} className="text-ink-muted">
          N/A
        </span>
      );
    if (hours)
      return (
        <span key={index} title={exact(value)}>
          {hoursText(value)}
        </span>
      );
    if (view && value > 0)
      return (
        <span key={index}>
          <Link
            href={drill({ ...filter, tview: view })}
            className="link tabular-nums"
          >
            {count(value)}
          </Link>
        </span>
      );
    return (
      <span key={index} className="tabular-nums">
        {count(value)}
      </span>
    );
  });
  return {
    key: String(row.id),
    cells: [
      <Link key="name" href={drill(filter)} className="link">
        {row.name}
      </Link>,
      ...cells,
    ],
    sort: [row.name, ...cols.map((col) => col.value)],
    search: row.name,
  };
}

function BusySection({
  s,
  drill,
}: {
  s: Awaited<ReturnType<typeof loadTimeAnalysis>>["summary"];
  drill: (changes?: Query) => string;
}) {
  // Only the hours that have any ticket (received or completed), so the grids stay readable.
  const used = Array.from({ length: 24 }, (_, hour) => hour).filter(
    (hour) => s.hourly.received[hour]! + s.hourly.completed[hour]! > 0,
  );
  const hours = used.length
    ? Array.from(
        { length: used[used.length - 1]! - used[0]! + 1 },
        (_, index) => used[0]! + index,
      )
    : [];
  const columns = hours.map(hourLabel);
  const grid = (cells: number[][]) =>
    Object.fromEntries(
      WEEKDAY_LABEL.map((day, d) => [
        day,
        Object.fromEntries(
          hours.map((hour) => [hourLabel(hour), cells[d]![hour]!]),
        ),
      ]),
    );
  const cellHref =
    (basis: "received" | "completed") => (row: string, column: string) =>
      drill({
        tview: basis === "completed" ? "completed" : "raised",
        wd: String(
          WEEKDAY_LABEL.indexOf(row as (typeof WEEKDAY_LABEL)[number]) + 1,
        ),
        hr: String(Number(column.slice(0, 2))),
        hb: basis === "completed" ? "completed" : undefined,
      });
  return (
    <Section
      n="08"
      title="Busy Hours & Days"
      question="When do tickets come in and get completed?"
      note="Tickets raised in the period, by the India weekday and hour they were raised (received) and the weekday and hour IT completed them (completed). Hours with no ticket at the start and end of the day are left out. Darker = more; every cell prints its count and opens its tickets."
      testid="time-s08"
      empty={s.total === 0}
    >
      <p className="mb-3 text-label" data-testid="time-busiest">
        Busiest day:{" "}
        <strong>
          {s.busiestDay
            ? `${WEEKDAY_LABEL[s.busiestDay.weekday - 1]} (${s.busiestDay.count} received)`
            : "N/A"}
        </strong>{" "}
        · Busiest hour:{" "}
        <strong>
          {s.busiestHour
            ? `${hourLabel(s.busiestHour.hour)}–${hourLabel((s.busiestHour.hour + 1) % 24)} (${s.busiestHour.count} received)`
            : "N/A"}
        </strong>
      </p>
      <div className="grid grid-cols-1 gap-4">
        <Heatmap
          bare
          title="Tickets received"
          rows={[...WEEKDAY_LABEL]}
          columns={columns}
          cells={grid(s.heat.received)}
          cellHref={cellHref("received")}
          rowHeader="Day"
          empty="No tickets."
          testid="time-heat-received"
        />
        <Heatmap
          bare
          title="Tickets completed"
          rows={[...WEEKDAY_LABEL]}
          columns={columns}
          cells={grid(s.heat.completed)}
          cellHref={cellHref("completed")}
          rowHeader="Day"
          empty="No tickets."
          testid="time-heat-completed"
        />
        <div className="min-w-0">
          <h3 className="mb-2 text-label font-semibold">
            Incoming and completed by hour
          </h3>
          <GroupedBars
            title="Tickets received and completed by hour of the day"
            labels={columns}
            head="Hour"
            empty="No tickets."
            series={[
              {
                key: "received",
                label: "Received",
                colorVar: "--color-chart-1",
              },
              {
                key: "completed",
                label: "Completed",
                colorVar: "--color-chart-3",
              },
            ]}
            values={{
              received: hours.map((hour) => s.hourly.received[hour]!),
              completed: hours.map((hour) => s.hourly.completed[hour]!),
            }}
            testid="time-hourly"
          />
        </div>
      </div>
    </Section>
  );
}

// --- Section 10 ------------------------------------------------------------------------
const COLUMN: Record<TimeSort, string> = {
  number: "Ticket number",
  title: "Subject",
  department: "Department",
  category: "Category",
  priority: "Priority",
  assignee: "Assignee",
  status: "Status",
  raised: "Raised",
  first_response: "First response",
  assigned: "Assigned",
  started: "Work started",
  completed: "IT completed",
  closed: "Closed",
  working: "Working hours",
  calendar: "Calendar hours",
};
const REGISTER_ORDER: TimeSort[] = [
  "number",
  "title",
  "department",
  "category",
  "priority",
  "assignee",
  "raised",
  "first_response",
  "assigned",
  "started",
  "completed",
  "closed",
  "working",
  "calendar",
  "status",
];

function registerColumn(key: TimeSort): RegisterColumn<TicketTimes> {
  const cell = (row: TicketTimes): React.ReactNode => {
    switch (key) {
      case "number":
        return (
          <Link
            href={`/users/tickets/${row.id}`}
            className="link whitespace-nowrap font-medium"
          >
            {row.ticketNo}
          </Link>
        );
      case "title":
        return (
          <Link href={`/users/tickets/${row.id}`} className="link">
            {row.title}
          </Link>
        );
      case "department":
        return row.departmentName ?? "No department";
      case "category":
        return row.categoryName;
      case "priority":
        return <TicketPriorityBadge priority={row.priority} />;
      case "assignee":
        return row.assigneeName ?? "Not assigned";
      case "status":
        return (
          <TicketStatusBadge
            status={row.status as TicketStatus}
            closeKind={row.closeKind}
          />
        );
      case "raised":
        return when(row.submittedAt);
      case "first_response":
        return when(row.firstResponseAt);
      case "assigned":
        return when(row.firstAssignedAt);
      case "started":
        return when(row.firstWorkStartedAt);
      case "completed":
        return when(row.finishedAt);
      case "closed":
        return when(row.status === "CLOSED" ? row.closedAt : null);
      case "working":
        return (
          <span title={exact(row.toComplete?.working ?? null)}>
            {hoursText(row.toComplete?.working ?? null)}
          </span>
        );
      case "calendar":
        return (
          <span title={exact(row.toComplete?.calendar ?? null)}>
            {hoursText(row.toComplete?.calendar ?? null)}
          </span>
        );
    }
  };
  const numeric = key === "working" || key === "calendar";
  return {
    key,
    label: COLUMN[key],
    numeric,
    cardTitle: key === "title",
    className: numeric
      ? "text-right whitespace-nowrap"
      : key === "title"
        ? "min-w-[12rem]"
        : [
              "raised",
              "first_response",
              "assigned",
              "started",
              "completed",
              "closed",
            ].includes(key)
          ? "whitespace-nowrap"
          : "",
    cell,
  };
}

function RegisterPart({
  data,
  href,
  drill,
  path,
  current,
}: {
  data: Awaited<ReturnType<typeof loadTimeAnalysis>>;
  href: (changes: Query) => string;
  drill: (changes?: Query) => string;
  path: string;
  current: Query;
}) {
  const { register, time } = data;
  // ServerRegister names its sort "sort"; this register's is "tsort" (the board's own sort stays untouched).
  const registerHref = (changes: Query) => {
    const { sort, ...rest } = changes;
    return href("sort" in changes ? { ...rest, tsort: sort } : rest);
  };
  const keep = Object.entries(current).filter(
    ([name, value]) => name !== "q" && name !== "page" && Boolean(value),
  ) as [string, string][];
  const bandLabel = time.band
    ? [...CLOSE_BANDS, ...AGE_BANDS].find((band) => band.key === time.band)
        ?.label
    : null;
  const narrowed = [
    bandLabel,
    time.weekday ? `${WEEKDAY_LABEL[time.weekday - 1]}` : null,
    time.hour !== null
      ? `${hourLabel(time.hour)} (${time.basis === "completed" ? "completed" : "received"})`
      : null,
  ].filter(Boolean);
  return (
    <div data-testid="time-register">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Which tickets" className="flex flex-wrap gap-1.5">
          {TIME_VIEWS.map((view) => (
            <Link
              key={view}
              href={drill(view === "raised" ? {} : { tview: view })}
              aria-current={time.view === view ? "page" : undefined}
              className={`rounded-full border px-3 py-1 text-caption ${time.view === view ? "border-primary-600 bg-primary-50 font-semibold text-primary-700" : "border-line text-ink-muted hover:bg-surface-muted"}`}
              data-testid="time-view"
            >
              {TIME_VIEW_LABEL[view]}
            </Link>
          ))}
        </nav>
        <form
          method="get"
          action={`${path}#time-register`}
          role="search"
          aria-label="Search the time register"
          className="flex w-full max-w-sm items-center gap-2"
        >
          {keep.map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <label htmlFor="time-q" className="sr-only">
            Search tickets
          </label>
          <input
            id="time-q"
            name="q"
            type="search"
            defaultValue={current.q ?? ""}
            maxLength={100}
            placeholder="Ticket number, subject, requester, assignee"
            className="field-input field-compact"
            data-testid="time-search"
          />
          <button
            type="submit"
            className="btn-secondary btn-compact whitespace-nowrap"
          >
            Search
          </button>
        </form>
      </div>
      <p
        className="mb-2 text-caption text-ink-muted"
        data-testid="time-register-showing"
      >
        Showing: {TIME_VIEW_LABEL[time.view]}
        {NOW_VIEWS.includes(time.view)
          ? " (now; the period doesn't apply)"
          : ""}
        {narrowed.length ? ` · ${narrowed.join(" · ")}` : ""} ·{" "}
        {count(register.page.total)} tickets.{" "}
        {(time.view !== "raised" || narrowed.length > 0) && (
          <Link href={drill()} className="link">
            Show all
          </Link>
        )}
      </p>
      <ServerRegister
        rows={register.rows}
        rowKey={(row) => row.id}
        page={register.page}
        columns={REGISTER_ORDER.map(registerColumn)}
        sort={time.sort}
        dir={current.dir === "desc" ? "desc" : "asc"}
        size={Number(current.size ?? 10)}
        searched={Boolean(current.q)}
        href={registerHref}
        noun="tickets"
        minWidth="min-w-[1500px]"
        testid="time-register-table"
      />
    </div>
  );
}
