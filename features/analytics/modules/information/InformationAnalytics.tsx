import { formatDate, formatDateTime } from "@/lib/format/date";
import { reportCentreLinks } from "@/server/reports/register-reports";
import { canUseReports } from "@/server/settings/features";
import Link from "next/link";
import { AlarmClock, BellRing, CheckCircle2, ClipboardList, Eye, FileCheck2, Hourglass, LayoutDashboard, Megaphone, Percent, Send, Timer, TimerOff, Users, XCircle } from "lucide-react";
import { AnalyticsPicker } from "@/features/analytics/AnalyticsPicker";
import { DataGrid, type GridRow } from "@/features/analytics/grid/DataGrid";
import { ServerRegister, type RegisterColumn } from "@/features/analytics/grid/ServerRegister";
import { Donut, type Slice } from "@/features/analytics/charts/Composition";
import { BarList, LineChart, hoursText } from "@/features/analytics/Charts";
import { ChartFrame } from "@/features/analytics/charts/ChartFrame";
import { KpiTile } from "@/features/analytics/kpi/KpiTile";
import { AnalyticsShell } from "@/features/analytics/shell/AnalyticsShell";
import { ModuleTabs } from "@/features/analytics/shell/ModuleTabs";
import { FilterToolbar, type FilterField } from "@/features/analytics/shell/FilterToolbar";
import { FilterChips, type FilterChip } from "@/features/analytics/shell/FilterChips";
import { ExportMenu, exportHref as moduleExportHref } from "@/features/analytics/shell/ExportMenu";
import { SavedViewMenu } from "@/features/analytics/shell/SavedViewMenu";
import { Unavailable } from "@/features/analytics/states/States";
import { BOARDS, type BoardKey } from "@/server/analytics/center";
import { bucketLabel, PERIOD_LABEL, type PeriodKey } from "@/server/analytics/periods";
import type { Viewer } from "@/server/analytics/scope";
import { analyticsHref } from "@/server/analytics/core/legacy";
import { moduleHref } from "@/server/analytics/core/query";
import { modulePath, type AnalyticsBase } from "@/server/analytics/core/registry";
import { cleanViewQuery, viewTarget } from "@/server/analytics/core/views";
import { TEAM_RULE } from "@/server/analytics/core/team";
import type { AnalyticsView } from "@/lib/db/repositories/analytics-views.repository";
import type { AckPersonRow, DeliveryRow, InfoItemRow, InfoRecipientRow } from "@/lib/db/repositories/analytics-information.repository";
import { infoBoardContext, loadAck, loadChoices, loadDelivery, loadDeliveryRegister, loadItemRegister, loadOverview, loadRecipientRegister, recipientName, type InfoBoardContext } from "@/server/analytics/modules/information/data";
import {
  deliveryRate,
  failureRate,
  INFO_DVIEW_KEYS,
  INFO_DVIEW_LABEL,
  INFO_PERIOD_VIEWS,
  INFO_QUERY_SPEC,
  INFO_RECIPIENT_PERIOD_VIEWS,
  INFO_RVIEW_KEYS,
  INFO_RVIEW_LABEL,
  INFO_STATE_KEYS,
  INFO_STATE_TEXT,
  INFO_TABS,
  INFO_VIEW_KEYS,
  INFO_VIEW_LABEL,
  type InfoBasis,
  type InfoDeliveryView,
  type InfoList,
  type InfoRecipientView,
  type InfoStateKey,
  type InfoTab,
  type InfoView,
} from "@/server/analytics/modules/information/spec";

// v1.103.0 (D-558..D-560; owner's Analytics brief §7 "04 Information
// Analytics", Stage 1 audit §3 04): Information Analytics on the shared
// Analytics foundation, in four tabs (Overview, Acknowledgement Performance,
// Notification Delivery, Information Register) under one Apply-based filter
// bar. Replaces the Analytics Center's Information board (TD-071 for this
// module). Every number with records behind it opens the register with exactly
// those records (records, recipients or notices). Only the active tab loads
// data; everything is in the address. Formatting only: the numbers come from
// server/analytics/modules/information.
type Query = Record<string, string | undefined>;

const TAB_ICON: Record<InfoTab, typeof LayoutDashboard> = { overview: LayoutDashboard, ack: FileCheck2, delivery: Send, register: ClipboardList };
const STATE_COLOR: Record<InfoStateKey, string> = { DRAFT: "--color-chart-7", SCHEDULED: "--color-chart-4", ACTIVE: "--color-chart-1", EXPIRED: "--color-chart-3", WITHDRAWN: "--color-chart-5", ARCHIVED: "--color-chart-2" };
const STATUS_TEXT: Record<string, string> = { QUEUED: "Queued", SENT: "Sent", DELIVERED: "Delivered", READ: "Read", FAILED: "Failed", SKIPPED: "Skipped" };
const LIST_LABEL: Record<InfoList, string> = { items: "Records", recipients: "Recipients", deliveries: "Notices" };
const HIDDEN = "Not shown";
const day = (value: Date | string | null) => formatDate(value, { empty: "—" });
const when = (value: Date | null) => (value ? formatDateTime(value) : "—");
const count = (value: number) => value.toLocaleString("en-IN");
const pct = (value: number | null) => (value === null ? "—" : `${value}%`);
const channelName = (channel: string) => (channel === "EMAIL" ? "Email" : "WhatsApp");
// The longest custom period (two years back to today): the recipients of one record, whenever it was published.
const twoYearsBack = (today: string) => new Date(Date.parse(`${today}T00:00:00Z`) - 730 * 86_400_000).toISOString().slice(0, 10);

type ItemDrill = (view: InfoView, changes?: Query) => string;
type RecipientDrill = (view: InfoRecipientView, basis: InfoBasis, changes?: Query) => string;
type DeliveryDrill = (view: InfoDeliveryView, changes?: Query) => string;
interface Drills {
  items: ItemDrill;
  recipients: RecipientDrill;
  deliveries: DeliveryDrill;
}

export async function InformationAnalytics({ base, boards, soon, query, viewer, canExport, views }: { base: AnalyticsBase; boards: readonly BoardKey[]; soon: readonly BoardKey[]; query: Query; viewer: Viewer; canExport: boolean; views: AnalyticsView[] }) {
  const context = await infoBoardContext(viewer, { ...query, scope: query.scope ?? (base === "/admin/insights/analytics" ? "ORGANISATION" : undefined) });
  const { scope, scopes, period, previous, query: iq } = context;
  const [choices, personName] = await Promise.all([loadChoices(context), recipientName(context)]);
  const tab = iq.tab;
  const path = modulePath(base, "information");

  // The address: the module-wide part (kept by every link), then the list part.
  const global: Query = {
    scope: scope.kind,
    period: period.key,
    from: period.key === "custom" ? period.from : undefined,
    to: period.key === "custom" ? period.to : undefined,
    compare: context.compare === "LAST_YEAR" ? "LAST_YEAR" : undefined,
    itype: iq.typeId ? String(iq.typeId) : undefined,
    sender: iq.senderId ? String(iq.senderId) : undefined,
    dept: iq.departmentId === null ? undefined : String(iq.departmentId),
    ackreq: iq.ackRequired ?? undefined,
    size: iq.size !== 10 ? String(iq.size) : undefined,
  };
  const onRegister = tab === "register";
  const listPart: Query = onRegister
    ? {
        list: iq.list !== "items" ? iq.list : undefined,
        view: iq.list === "items" && iq.view !== "published" ? iq.view : undefined,
        state: iq.list === "items" ? (iq.state ?? undefined) : undefined,
        rview: iq.list === "recipients" && iq.rview !== "eligible" ? iq.rview : undefined,
        basis: iq.list === "recipients" && iq.basis !== "sent" ? iq.basis : undefined,
        info: iq.list === "recipients" && iq.infoId ? String(iq.infoId) : undefined,
        rdept: iq.list === "recipients" && iq.recipientDepartmentId !== null ? String(iq.recipientDepartmentId) : undefined,
        rperson: iq.list === "recipients" && iq.recipientId ? String(iq.recipientId) : undefined,
        age: iq.list === "recipients" && iq.age ? iq.age : undefined,
        dview: iq.list === "deliveries" && iq.dview !== "all" ? iq.dview : undefined,
        channel: iq.list === "deliveries" ? (iq.channel ?? undefined) : undefined,
        q: iq.q || undefined,
        sort: iq.sort ?? undefined,
        dir: iq.sort && iq.dir === "desc" ? "desc" : undefined,
      }
    : { q: iq.q || undefined, sort: iq.sort ?? undefined, dir: iq.sort && iq.dir === "desc" ? "desc" : undefined };
  const carry: Query = { ...global, tab: tab === "overview" ? undefined : tab, ...listPart };
  const href = (changes: Query) => moduleHref(path, carry, changes);
  const tabHref = (key: InfoTab) => moduleHref(path, { ...global, tab: key === "overview" ? undefined : key });
  // Drill-downs open the Register with the same scope, period and filters (brief §10).
  const registerHref = (changes: Query) => moduleHref(path, { ...global, tab: "register" }, changes);
  const drills: Drills = {
    items: (view, changes = {}) => registerHref({ view: view === "published" ? undefined : view, ...changes }),
    recipients: (view, basis, changes = {}) => registerHref({ list: "recipients", rview: view === "eligible" ? undefined : view, basis: basis === "sent" ? undefined : basis, ...changes }),
    deliveries: (view, changes = {}) => registerHref({ list: "deliveries", dview: view === "all" ? undefined : view, ...changes }),
  };
  const exportHref = (kind: string, format: "csv" | "xlsx") => moduleExportHref("information", carry, kind, format);
  // v1.109.0 (TD-108): IT also get the same list in the Report Centre (background, up to 50,000 rows).
  const reportHref = canExport ? reportCentreLinks("information", carry, await canUseReports(viewer)) : undefined;
  const registerKind: Record<InfoList, { kind: string; label: string }> = {
    items: { kind: "register", label: "Information register" },
    recipients: { kind: "recipients", label: "Recipients (this list)" },
    deliveries: { kind: "deliveries", label: "Notices (this list)" },
  };
  const exportKinds: Record<InfoTab, { kind: string; label: string }[]> = {
    overview: [],
    ack: [{ kind: "employees", label: "Acknowledgement by employee" }],
    delivery: [],
    register: [registerKind[iq.list]],
  };

  const nameOf = (list: { id: number; name: string }[], id: number | null) => list.find((item) => item.id === id)?.name ?? `#${id}`;
  const chipList: (FilterChip | null)[] = [
    iq.typeId ? { key: "itype", label: `Type: ${nameOf(choices.types, iq.typeId)}`, removeHref: href({ itype: undefined, page: undefined }) } : null,
    iq.senderId ? { key: "sender", label: `Sender: ${nameOf(choices.senders, iq.senderId)}`, removeHref: href({ sender: undefined, page: undefined }) } : null,
    iq.departmentId !== null ? { key: "dept", label: `Sender's department: ${iq.departmentId === 0 ? "No department" : nameOf(choices.departments, iq.departmentId)}`, removeHref: href({ dept: undefined, page: undefined }) } : null,
    iq.ackRequired ? { key: "ackreq", label: iq.ackRequired === "yes" ? "Acknowledgement required" : "No acknowledgement asked", removeHref: href({ ackreq: undefined, page: undefined }) } : null,
    onRegister && iq.list === "items" && iq.state ? { key: "state", label: `Lifecycle: ${INFO_STATE_TEXT[iq.state]}`, removeHref: href({ state: undefined, page: undefined }) } : null,
    onRegister && iq.list === "recipients" && iq.recipientDepartmentId !== null ? { key: "rdept", label: `Recipient's department: ${iq.recipientDepartmentId === 0 ? "No department" : nameOf(choices.recipientDepartments, iq.recipientDepartmentId)}`, removeHref: href({ rdept: undefined, page: undefined }) } : null,
    onRegister && iq.list === "recipients" && iq.recipientId ? { key: "rperson", label: `Recipient: ${personName ?? `#${iq.recipientId}`}`, removeHref: href({ rperson: undefined, page: undefined }) } : null,
    onRegister && iq.list === "recipients" && iq.age && context.buckets.some((bucket) => bucket.key === iq.age) ? { key: "age", label: `Waiting: ${context.buckets.find((bucket) => bucket.key === iq.age)!.label}`, removeHref: href({ age: undefined, page: undefined }) } : null,
    onRegister && iq.list === "deliveries" && iq.channel ? { key: "channel", label: `Channel: ${channelName(iq.channel)}`, removeHref: href({ channel: undefined, page: undefined }) } : null,
  ];
  const chips = chipList.filter((chip): chip is FilterChip => Boolean(chip));
  const activeCount = chips.length + (period.key !== "30d" ? 1 : 0);
  const resetHref = moduleHref(path, { tab: tab === "overview" ? undefined : tab });
  const fields: FilterField[] = [
    { id: "if-type", name: "itype", label: "Information type", icon: "form", all: "All types", value: global.itype ?? "", options: choices.types.map((item) => ({ value: String(item.id), label: item.name })) },
    { id: "if-sender", name: "sender", label: "Sender", icon: "person", all: "Anyone", value: global.sender ?? "", options: choices.senders.map((item) => ({ value: String(item.id), label: item.name })) },
    { id: "if-dept", name: "dept", label: "Sender's department", icon: "department", all: "All departments", value: global.dept ?? "", options: [{ value: "0", label: "No department" }, ...choices.departments.map((item) => ({ value: String(item.id), label: item.name }))] },
    { id: "if-ackreq", name: "ackreq", label: "Acknowledgement", icon: "status", all: "Required or not", value: global.ackreq ?? "", options: [{ value: "yes", label: "Required" }, { value: "no", label: "Not asked" }] },
    ...(onRegister && iq.list === "items" ? [{ id: "if-state", name: "state", label: "Lifecycle", icon: "status" as const, all: "Any state", value: listPart.state ?? "", options: INFO_STATE_KEYS.map((key) => ({ value: key, label: INFO_STATE_TEXT[key] })) }] : []),
  ];
  const periods = (Object.keys(PERIOD_LABEL) as PeriodKey[]).map((key) => ({ value: key, label: PERIOD_LABEL[key] }));
  const scopeChoices = scopes.filter((item) => item.kind !== "APPROVALS" && item.kind !== "TASKS").map((item) => ({ value: item.kind, label: item.kind === "MINE" ? "Mine (sent by me / sent to me)" : item.label }));
  const meta = BOARDS.find((item) => item.key === "information")!;
  const viewQuery = cleanViewQuery({ ...carry }, INFO_QUERY_SPEC);

  return (
    <AnalyticsShell
      base={base}
      module="information"
      title="Information Analytics"
      description={meta.what}
      meta={`${scope.label} · ${period.key === "custom" ? period.label : `${period.label}: ${formatDate(period.from)} – ${formatDate(period.to)}`} · compared with ${formatDate(previous.from)} – ${formatDate(previous.to)} · India time (UTC+5:30)`}
      refreshedAt={context.now}
      refreshHref={href({})}
      refreshNote="Figures are worked out when the page opens. Period figures use each record's publishing date (acknowledgement trend: the date of acknowledging); “now” figures ignore the period. Drafts never count as published."
      actions={
        <>
          <AnalyticsPicker boards={BOARDS.filter((item) => boards.includes(item.key) || soon.includes(item.key)).map((item) => ({ value: item.key, label: item.label, href: analyticsHref(base, { board: item.key, scope: scope.kind, period: query.period, from: query.from, to: query.to, compare: query.compare }), disabled: !boards.includes(item.key) }))} board="information" scope={scope.kind} compact />
          <Link href={`${base}/metrics#x_info_published`} className="link text-label">
            How these are worked out
          </Link>
          <SavedViewMenu target={viewTarget("information")} views={views} hrefOf={(saved) => moduleHref(path, saved)} query={viewQuery} />
          {canExport && <ExportMenu items={exportKinds[tab]} href={exportHref} reportHref={reportHref} testid="info-export-menu" />}
        </>
      }
      filters={
        <>
          <FilterToolbar
            id="info-filters"
            label="Filter information analytics"
            action={path}
            keep={{ tab: tab === "overview" ? undefined : tab, list: listPart.list, view: listPart.view, rview: listPart.rview, basis: listPart.basis, info: listPart.info, rdept: listPart.rdept, rperson: listPart.rperson, age: listPart.age, dview: listPart.dview, channel: listPart.channel, compare: global.compare, size: global.size }}
            scopes={scopeChoices}
            scope={scope.kind}
            periods={periods}
            period={period.key}
            from={period.from}
            to={period.to}
            fields={fields}
            activeCount={activeCount}
            resetHref={resetHref}
            testid="info-filter-bar"
            prefix="if"
          />
          <FilterChips chips={chips} resetHref={resetHref} />
        </>
      }
      tabs={<ModuleTabs label="Information analytics sections" testid="info-tabs" tabTestId={(key) => `info-tab-${key}`} active={tab} tabs={INFO_TABS.map((item) => ({ key: item.key, label: item.label, href: tabHref(item.key), icon: TAB_ICON[item.key] }))} />}
    >
      <div data-testid="information-analytics" data-tab={tab}>
        <p className="mb-4 text-caption text-ink-muted">
          {scope.kind === "TEAM" ? `${TEAM_RULE} ` : ""}Records count by their sender; the Acknowledgement Performance tab counts the people in your scope as recipients. A record&apos;s title is shown to its sender and IT only; others see its number. Reading is not acknowledging, and a notice delivered is not a notice read.
        </p>
        {tab === "overview" && <Overview context={context} drills={drills} />}
        {tab === "ack" && <Ack context={context} drills={drills} href={href} />}
        {tab === "delivery" && <Delivery context={context} drills={drills} />}
        {tab === "register" && <RegisterTab context={context} href={href} path={path} personName={personName} />}
      </div>
    </AnalyticsShell>
  );
}

const Card = ChartFrame;
const compareText = (context: InfoBoardContext) => (context.compare === "LAST_YEAR" ? "same period last year" : "previous period");

// --- Overview --------------------------------------------------------------------------------
async function Overview({ context, drills }: { context: InfoBoardContext; drills: Drills }) {
  const data = await loadOverview(context);
  const { now, then, recipients: r, recipientsBefore: rb } = data;
  const against = compareText(context);
  const labels = data.trend.points.map((point) => bucketLabel(point.key, data.trend.grain));
  const lifecycle: Slice[] = INFO_STATE_KEYS.map((key) => ({ key, label: INFO_STATE_TEXT[key], value: now.states[key], colorVar: STATE_COLOR[key], href: drills.items("all", { state: key }) }));
  return (
    <div className="space-y-5">
      <section aria-label="Information in the period and now" className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="info-kpis">
        <KpiTile metric="x_info_published" icon={Megaphone} tint="blue" label="Published" value={count(now.published)} href={drills.items("published")} testid="kpi-published" note={`${count(now.withdrawn)} withdrawn in the period`} compare={{ now: now.published, before: then.published, against }} />
        <KpiTile metric="i2_ack_required" icon={BellRing} tint="blue" label="Needing acknowledgement" value={count(now.ackRequired)} href={drills.items("ack_required")} testid="kpi-ack-required" note="Published in the period, asking to acknowledge" compare={{ now: now.ackRequired, before: then.ackRequired, against }} />
        <KpiTile metric="i2_acknowledged" icon={CheckCircle2} tint="green" label="Acknowledged" value={count(r.acknowledged)} href={drills.recipients("acked", "sent")} testid="kpi-acknowledged" note={`Of ${count(r.eligible)} recipients asked`} compare={{ now: r.acknowledged, before: rb.acknowledged, against }} />
        <KpiTile metric="i2_ack_pending" icon={Hourglass} tint="amber" label="Pending" value={count(r.pending)} href={drills.recipients("pending", "sent")} testid="kpi-pending" note="Not yet acknowledged (no deadline is stored)" compare={{ now: r.pending, before: rb.pending, against }} />
        <KpiTile metric="x_ack_rate" icon={Percent} tint="green" label="Acknowledgement rate" value={pct(r.ackRate)} href={drills.recipients("eligible", "sent")} testid="kpi-ack-rate" note={`${count(r.acknowledged)} of ${count(r.eligible)}`} compare={r.ackRate !== null && rb.ackRate !== null ? { now: r.ackRate, before: rb.ackRate, against } : undefined} />
        <KpiTile metric="i2_opened" icon={Eye} tint="blue" label="Opened in ARS" value={count(r.opened)} href={drills.recipients("opened", "sent")} testid="kpi-opened" note={`${pct(r.openRate)} of ${count(r.reached)} recipients reached`} compare={{ now: r.opened, before: rb.opened, against }} />
        <KpiTile metric="i2_active" icon={FileCheck2} tint="green" label="Active now" value={count(now.states.ACTIVE)} href={drills.items("all", { state: "ACTIVE" })} testid="kpi-active" note={`${count(now.states.SCHEDULED)} scheduled (effective date ahead)`} />
        <KpiTile metric="i2_expired" icon={TimerOff} tint="amber" label="Expired now" value={count(now.states.EXPIRED)} href={drills.items("all", { state: "EXPIRED" })} testid="kpi-expired" note="Published, expiry date passed" />
      </section>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="xl:col-span-2" data-testid="info-trend">
          <LineChart
            title="Publishing and acknowledgement trend"
            help="Published: records by the India date of publishing. Acknowledged: acknowledgements by the date they were given (of any record). Days for short periods, weeks or months beyond."
            labels={labels}
            series={[
              { key: "published", label: "Published", colorVar: "--color-primary-600", marker: "circle" },
              { key: "acknowledged", label: "Acknowledgements", colorVar: "--color-success-600", marker: "square", dash: "6 3" },
            ]}
            values={{ published: data.trend.points.map((point) => point.published), acknowledged: data.trend.points.map((point) => point.acknowledged) }}
            empty="Nothing published or acknowledged in this period."
          />
          <p className="mt-1 text-caption">
            <Link href={drills.recipients("acked_period", "sent")} className="link">
              Acknowledgements given in the period
            </Link>
          </p>
        </div>
        <Card title="Lifecycle now" note="Every record in scope, whenever it was made. Expired and Scheduled are worked out from the dates (India). Each state opens its records." testid="info-lifecycle">
          <Donut title="Information by lifecycle state" slices={lifecycle} centerLabel="Records" />
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title="Published by type" note="Records published in the period by information type (the 15 largest). Acknowledged: among the recipients of records that asked for it." testid="info-by-type">
          <BarList title="Published by type" rows={data.byType.map((row) => ({ label: row.label, value: row.published, href: drills.items("published", { itype: String(row.id) }), note: `${pct(row.ackRate)} acknowledged (where required)` }))} empty="Nothing published." />
        </Card>
        <Card title="Published by sender" note="Records published in the period by sender (the 15 largest)." testid="info-by-sender">
          <BarList title="Published by sender" rows={data.bySender.map((row) => ({ label: row.label, value: row.published, href: drills.items("published", { sender: String(row.id) }), note: `${pct(row.ackRate)} acknowledged (where required)` }))} empty="Nothing published." />
        </Card>
      </div>
      <Card title="Not counted here" note="What this module can't show from the stored data.">
        <div className="space-y-2">
          <Unavailable title="Acknowledgement deadlines and overdue acknowledgements" why="Information has no acknowledgement deadline field, so nothing is called overdue. Pending acknowledgements are shown by time since publishing instead (Acknowledgement Performance)." />
          <Unavailable title="Total and repeat views" why="Only the first time each person opens a record in ARS is recorded." />
        </div>
      </Card>
    </div>
  );
}

// --- Acknowledgement Performance ---------------------------------------------------------------
async function Ack({ context, drills, href }: { context: InfoBoardContext; drills: Drills; href: (changes: Query) => string }) {
  const data = await loadAck(context);
  const r = data.recipients;
  const against = compareText(context);
  const deptRows: GridRow[] = data.departments.map((row) => {
    const rdept = { rdept: String(row.id ?? 0) };
    const link = (value: number, view: InfoRecipientView, className = "") => (value > 0 ? <Link key={view} href={drills.recipients(view, "received", rdept)} className={`link tabular-nums ${className}`}>{count(value)}</Link> : "0");
    return { key: `${row.id}`, cells: [row.name, link(row.eligible, "eligible"), link(row.acknowledged, "acked"), link(row.pending, "pending", "font-semibold text-warning-600"), pct(row.ackRate), hoursText(row.avgHours)], sort: [row.name, row.eligible, row.acknowledged, row.pending, row.ackRate, row.avgHours], search: row.name };
  });
  const who = (row: AckPersonRow) => ({ rperson: String(row.id) });
  const link = (value: number, target: string, className = "") => (value > 0 ? <Link href={target} className={`link tabular-nums ${className}`}>{count(value)}</Link> : <span className="tabular-nums">0</span>);
  const employeeColumns: RegisterColumn<AckPersonRow>[] = [
    { key: "name", label: "Employee", cardTitle: true, cell: (row) => row.name },
    { key: "department", label: "Department", cell: (row) => row.department ?? "No department" },
    { key: "eligible", label: "Asked", numeric: true, cell: (row) => link(row.eligible, drills.recipients("eligible", "received", who(row))) },
    { key: "acked", label: "Acknowledged", numeric: true, cell: (row) => link(row.acknowledged, drills.recipients("acked", "received", who(row))) },
    { key: "pending", label: "Not yet", numeric: true, cell: (row) => link(row.pending, drills.recipients("pending", "received", who(row)), "font-semibold text-warning-600") },
    { key: "rate", label: "Rate", numeric: true, cell: (row) => <span className="tabular-nums">{pct(row.ackRate)}</span> },
    { key: "hours", label: "Average time", numeric: true, cell: (row) => <span className="tabular-nums">{hoursText(row.avgHours)}</span> },
  ];
  const employeeSort = context.query.sort && employeeColumns.some((column) => column.key === context.query.sort) ? context.query.sort : null;
  return (
    <div className="space-y-5">
      <section aria-label="Acknowledgement by the people in the scope" className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="info-ack-kpis">
        <KpiTile metric="i2_ack_rate_received" icon={Percent} tint="green" label="Acknowledgement rate" value={pct(r.ackRate)} href={drills.recipients("eligible", "received")} testid="kpi-ack-rate-received" note={`${count(r.acknowledged)} of ${count(r.eligible)} asked (records published in the period)`} compare={r.ackRate !== null && data.recipientsBefore.ackRate !== null ? { now: r.ackRate, before: data.recipientsBefore.ackRate, against } : undefined} />
        <KpiTile metric="i_ack_time" icon={Timer} tint="blue" label="Time to acknowledge (median)" value={hoursText(data.times.medianHours)} href={drills.recipients("acked", "received")} testid="kpi-ack-time" note={`Average ${hoursText(data.times.avgHours)} · ${count(data.times.acknowledged)} acknowledgements · calendar time`} />
        <KpiTile metric="i2_pending_now" icon={Hourglass} tint="amber" label="Waiting now" value={count(data.pending.total)} href={drills.recipients("pending_now", "received")} testid="kpi-pending-now" note="Live records, any publishing date" />
        <KpiTile metric="x_ack_overdue" icon={AlarmClock} tint="red" label="Overdue acknowledgements" value="Not available" testid="kpi-ack-overdue" note="No acknowledgement deadline is stored" />
      </section>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card title="Waiting, by time since publishing" note="People in your scope who still have to acknowledge a live record, by how long ago it was published (the analytics.aging_days setting). There is no deadline, so this is not time overdue. Each band opens its people." testid="info-pending-ageing">
          <BarList title="Pending acknowledgements by age" rows={context.buckets.map((bucket) => ({ label: bucket.label, value: data.pending.aging[bucket.key] ?? 0, href: (data.pending.aging[bucket.key] ?? 0) > 0 ? drills.recipients("pending_now", "received", { age: bucket.key }) : undefined }))} empty="Nothing waiting for acknowledgement." />
        </Card>
        <Card className="xl:col-span-2" title="By recipient's department" note="Recipients asked to acknowledge a record published in the period, by their department today, lowest rate first. Counts open the people behind them." testid="info-ack-departments">
          <DataGrid caption="Acknowledgement by recipient's department" columns={[{ label: "Department" }, { label: "Asked", numeric: true }, { label: "Acknowledged", numeric: true }, { label: "Not yet", numeric: true }, { label: "Rate", numeric: true }, { label: "Average time", numeric: true }]} rows={deptRows} noun="departments" searchable={deptRows.length > 10} minWidth="min-w-0" dense />
        </Card>
      </div>

      <Card title={`Employees: ${count(data.employees.page.total)}`} note="Each person in your scope asked to acknowledge a record published in the period. A responsiveness indicator, not a performance score. Sorted by the most not yet acknowledged unless you sort a column." testid="info-ack-employees">
        <SearchBox path={hrefPath(href)} carry={href} value={context.query.q} placeholder="Employee name or User ID" label="Search employees" />
        <ServerRegister rows={data.employees.rows} rowKey={(row) => row.id ?? 0} page={data.employees.page} columns={employeeColumns} sort={employeeSort} dir={context.query.dir} size={context.query.size} searched={Boolean(context.query.q)} href={href} noun="employees" minWidth="min-w-[760px]" testid="info-employee-register" />
      </Card>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title="Lowest acknowledgement" note="Live records your scope sent, published 7 or more days ago, that asked for acknowledgement: the lowest rate first. Each opens who has and hasn't acknowledged." testid="info-lowest" action={<Link href={drills.items("low_ack")} className="link text-label">View all</Link>}>
          <DataGrid
            caption="Information with the lowest acknowledgement"
            columns={[{ label: "Information" }, { label: "Recipients", numeric: true }, { label: "Acknowledged", numeric: true }, { label: "Published" }]}
            rows={data.lowest.map((row) => ({
              key: String(row.id),
              cells: [
                <Link key="n" href={drills.recipients("eligible", "sent", { info: String(row.id), period: "custom", from: twoYearsBack(context.today), to: context.today })} className="link">
                  {row.infoNo}
                  {row.title ? ` · ${row.title}` : ""}
                </Link>,
                count(row.recipients),
                pct(row.ackRate),
                day(row.publishedAt),
              ],
              sort: [row.infoNo, row.recipients, row.ackRate, row.publishedAt ? row.publishedAt.getTime() : null],
              search: row.infoNo,
            }))}
            paged={false}
            searchable={false}
            minWidth="min-w-0"
            dense
          />
        </Card>
        <Card title={`Waiting for acknowledgement now: ${count(data.pendingList.page.total)}`} note="The pending-acknowledgement register (people in your scope), oldest publishing first in the full list." testid="info-pending-register" action={<Link href={drills.recipients("pending_now", "received", { sort: "age" })} className="link text-label">Open the full list</Link>}>
          <DataGrid
            caption="Pending acknowledgements"
            columns={[{ label: "Information" }, { label: "Recipient" }, { label: "Department" }, { label: "Waiting", numeric: true }]}
            rows={data.pendingList.rows.map((row) => ({ key: `${row.infoId}-${row.personId}`, cells: [<Link key="n" href={`/users/information/${row.infoId}`} className="link">{row.infoNo}</Link>, row.person ?? HIDDEN, row.department ?? "—", row.ageHours === null ? "—" : hoursText(row.ageHours)], sort: [row.infoNo, row.person, row.department, row.ageHours], search: `${row.infoNo} ${row.person ?? ""}` }))}
            paged={false}
            searchable={false}
            minWidth="min-w-0"
            dense
          />
        </Card>
      </div>
      <Unavailable title="Acknowledgement deadline compliance" why="Information has no acknowledgement deadline field (only reminder days), so no acknowledgement is ever counted as overdue or late." />
    </div>
  );
}

// --- Notification Delivery -------------------------------------------------------------------------
async function Delivery({ context, drills }: { context: InfoBoardContext; drills: Drills }) {
  const data = await loadDelivery(context);
  const against = compareText(context);
  const total = (rows: typeof data.channels, key: "failed" | "sent" | "skipped" | "queued" | "delivered") => rows.reduce((sum, row) => sum + row[key], 0);
  const failed = total(data.channels, "failed");
  const sent = total(data.channels, "sent");
  const whatsapp = data.channels.find((row) => row.channel === "WHATSAPP")!;
  const email = data.channels.find((row) => row.channel === "EMAIL")!;
  const labels = data.trend.points.map((point) => bucketLabel(point.key, data.trend.grain));
  const cell = (value: number, view: InfoDeliveryView, channel: string, className = "") => (value > 0 ? <Link key={view} href={drills.deliveries(view, { channel })} className={`link tabular-nums ${className}`}>{count(value)}</Link> : "0");
  return (
    <div className="space-y-5">
      <p role="note" className="rounded-md border border-line bg-surface-muted px-3 py-2 text-label" data-testid="info-email-note">
        <strong>Delivery confirmation not available for email.</strong> The email provider gives no delivery receipt here, so an email is Sent, Failed, Skipped or Queued, never Delivered; its delivery rate is Not applicable and it is never counted as a failure. Skipped (a person&apos;s preference, Do not disturb, no number) and Queued are not failures either.
      </p>
      <section aria-label="Notices of information published in the period" className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="info-delivery-kpis">
        <KpiTile metric="i_delivery" icon={Send} tint="blue" label="Notices sent" value={count(sent)} href={drills.deliveries("sent")} testid="kpi-sent" note={`Email ${count(email.sent)} · WhatsApp ${count(whatsapp.sent)}`} compare={{ now: sent, before: total(data.channelsBefore, "sent"), against }} />
        <KpiTile metric="i2_delivery_rate" icon={CheckCircle2} tint="green" label="WhatsApp delivered" value={pct(deliveryRate("WHATSAPP", whatsapp.sent, whatsapp.delivered))} href={drills.deliveries("delivered", { channel: "WHATSAPP" })} testid="kpi-delivery-rate" note={`${count(whatsapp.delivered)} of ${count(whatsapp.sent)} sent · email: Not applicable`} />
        <KpiTile metric="i2_delivery_failed" icon={XCircle} tint="red" label="Failed" value={count(failed)} href={drills.deliveries("failed")} testid="kpi-failed" note={`Failure rate ${pct(failureRate(sent, failed))}`} compare={{ now: failed, before: total(data.channelsBefore, "failed"), against }} />
        <KpiTile metric="i_delivery" icon={Users} tint="amber" label="Skipped or queued" value={count(total(data.channels, "skipped") + total(data.channels, "queued"))} href={drills.deliveries("skipped")} testid="kpi-skipped" note={`${count(total(data.channels, "skipped"))} skipped · ${count(total(data.channels, "queued"))} queued (not failures)`} />
      </section>
      <Card title="By channel" note="Notices of records published in the period. Sent = handed to the provider (Sent, Delivered or Read). Delivered = the WhatsApp provider's receipt. Counts open the notices behind them." testid="info-delivery-channels">
        <DataGrid
          caption="Notification delivery by channel"
          columns={[{ label: "Channel" }, { label: "Sent", numeric: true }, { label: "Delivered", numeric: true }, { label: "Delivery rate", numeric: true }, { label: "Failed", numeric: true }, { label: "Failure rate", numeric: true }, { label: "Skipped", numeric: true }, { label: "Queued", numeric: true }]}
          rows={data.channels.map((row) => ({
            key: row.channel,
            cells: [
              channelName(row.channel),
              cell(row.sent, "sent", row.channel),
              row.channel === "EMAIL" ? <span key="d" className="text-ink-muted" data-testid="email-delivered">Not available</span> : cell(row.delivered, "delivered", row.channel),
              row.channel === "EMAIL" ? <span key="r" className="text-ink-muted" data-testid="email-delivery-rate">Not applicable</span> : pct(deliveryRate(row.channel, row.sent, row.delivered)),
              cell(row.failed, "failed", row.channel, "font-semibold text-danger-600"),
              pct(failureRate(row.sent, row.failed)),
              cell(row.skipped, "skipped", row.channel),
              cell(row.queued, "queued", row.channel),
            ],
            sort: [row.channel, row.sent, row.channel === "EMAIL" ? null : row.delivered, deliveryRate(row.channel, row.sent, row.delivered), row.failed, failureRate(row.sent, row.failed), row.skipped, row.queued],
            search: row.channel,
          }))}
          paged={false}
          searchable={false}
          minWidth="min-w-0"
          dense
        />
      </Card>
      <div data-testid="info-failure-trend">
        <LineChart
          title="Failed notices"
          help="Failed notices by the India date they were made, per channel, for records published in the period."
          labels={labels}
          series={[
            { key: "email", label: "Email failed", colorVar: "--color-error-600", marker: "circle" },
            { key: "whatsapp", label: "WhatsApp failed", colorVar: "--color-warning-600", marker: "diamond", dash: "6 3" },
          ]}
          values={{ email: data.trend.points.map((point) => point.emailFailed), whatsapp: data.trend.points.map((point) => point.whatsappFailed) }}
          empty="No notices in this period."
        />
      </div>
    </div>
  );
}

// --- Register ----------------------------------------------------------------------------------
const hrefPath = (href: (changes: Query) => string) => href({}).split("?")[0]!;

function SearchBox({ path, carry, value, placeholder, label }: { path: string; carry: (changes: Query) => string; value: string; placeholder: string; label: string }) {
  const params = new URLSearchParams(carry({ q: undefined, page: undefined }).split("?")[1] ?? "");
  return (
    <form method="get" action={path} role="search" aria-label={label} className="mb-3 flex w-full max-w-sm items-center gap-2">
      {[...params.entries()].map(([name, item]) => (
        <input key={name} type="hidden" name={name} value={item} />
      ))}
      <label htmlFor="info-q" className="sr-only">
        {label}
      </label>
      <input id="info-q" name="q" type="search" defaultValue={value} maxLength={100} placeholder={placeholder} className="field-input field-compact" data-testid="info-search" />
      <button type="submit" className="btn-secondary btn-compact whitespace-nowrap">
        Search
      </button>
    </form>
  );
}

function Pill({ href, current, children, testid }: { href: string; current: boolean; children: React.ReactNode; testid: string }) {
  return (
    <Link href={href} aria-current={current ? "page" : undefined} className={`rounded-full border px-3 py-1 text-label ${current ? "border-primary-600 bg-primary-50 font-semibold text-primary-700" : "border-line text-ink-muted hover:bg-surface-muted"}`} data-testid={testid}>
      {children}
    </Link>
  );
}

const ITEM_COLUMNS: { key: string; label: string; numeric?: boolean; cell: (row: InfoItemRow, drill: (row: InfoItemRow) => string) => React.ReactNode; cardTitle?: boolean }[] = [
  { key: "number", label: "Information", cell: (row) => <Link href={`/users/information/${row.id}`} className="link whitespace-nowrap font-medium">{row.infoNo}</Link> },
  { key: "title", label: "Title", cardTitle: true, cell: (row) => (row.title ? <Link href={`/users/information/${row.id}`} className="link">{row.title}</Link> : <span className="text-ink-muted">{HIDDEN}</span>) },
  { key: "type", label: "Type", cell: (row) => row.type },
  { key: "sender", label: "Sender", cell: (row) => row.sender },
  { key: "published", label: "Published", cell: (row) => day(row.publishedAt) },
  { key: "recipients", label: "Recipients", numeric: true, cell: (row, drill) => (row.recipients > 0 && row.state !== "DRAFT" && row.state !== "WITHDRAWN" ? <Link href={drill(row)} className="link tabular-nums">{count(row.recipients)}</Link> : <span className="tabular-nums">0</span>) },
  { key: "acked", label: "Acknowledged", numeric: true, cell: (row) => (row.acknowledged === null ? <span className="text-ink-muted">Not asked</span> : <span className="tabular-nums">{count(row.acknowledged)}</span>) },
  { key: "pending", label: "Not yet", numeric: true, cell: (row) => (row.pending === null ? <span className="text-ink-muted">—</span> : <span className="tabular-nums">{count(row.pending)}</span>) },
  { key: "rate", label: "Ack %", numeric: true, cell: (row) => <span className="tabular-nums">{pct(row.ackRate)}</span> },
  { key: "state", label: "Lifecycle", cell: (row) => INFO_STATE_TEXT[row.state] ?? row.state },
  { key: "expires", label: "Expires", cell: (row) => day(row.expiresOn) },
];

async function RegisterTab({ context, href, path, personName }: { context: InfoBoardContext; href: (changes: Query) => string; path: string; personName: string | null }) {
  const { query } = context;
  const lists = (["items", "recipients", "deliveries"] as const).map((list) => (
    <Pill key={list} href={href({ list: list === "items" ? undefined : list, view: undefined, rview: undefined, dview: undefined, basis: undefined, info: undefined, rdept: undefined, rperson: undefined, age: undefined, channel: undefined, state: undefined, sort: undefined, dir: undefined, page: undefined })} current={query.list === list} testid="info-register-list">
      {LIST_LABEL[list]}
    </Pill>
  ));
  const cap = (total: number) =>
    total > 5000 ? (
      <p role="note" className="mb-2 text-caption text-ink-muted" data-testid="info-register-cap">
        A download of this list stops at 5,000 rows. Narrow the period or the filters to download the rest.
      </p>
    ) : null;

  if (query.list === "recipients") {
    const data = await loadRecipientRegister(context);
    const periodBound = INFO_RECIPIENT_PERIOD_VIEWS.includes(query.rview);
    const sort = query.sort && ["number", "person", "department", "published", "read", "acknowledged", "age"].includes(query.sort) ? query.sort : null;
    const one = query.infoId ? data.rows[0]?.infoNo ?? `#${query.infoId}` : null;
    const columns: RegisterColumn<InfoRecipientRow>[] = [
      { key: "number", label: "Information", cell: (row) => <Link href={`/users/information/${row.infoId}`} className="link whitespace-nowrap font-medium">{row.infoNo}</Link> },
      { key: "person", label: "Recipient", cardTitle: true, cell: (row) => row.person ?? <span className="text-ink-muted">{HIDDEN}</span> },
      { key: "department", label: "Department", cell: (row) => (row.departmentMasked ? <span className="text-ink-muted">{HIDDEN}</span> : (row.department ?? "No department")) },
      { key: "published", label: "Published", cell: (row) => day(row.publishedAt) },
      { key: "read", label: "Opened in ARS", cell: (row) => when(row.readAt) },
      { key: "acknowledged", label: "Acknowledged", cell: (row) => (row.ackRequired ? when(row.acknowledgedAt) : <span className="text-ink-muted">Not asked</span>) },
      { key: "age", label: "Waiting", numeric: true, cell: (row) => (row.ageHours === null ? <span className="text-ink-muted">—</span> : <span className="tabular-nums">{hoursText(row.ageHours)}</span>) },
    ];
    return (
      <Card title={one ? `Employee-wise acknowledgement: ${one}` : `Recipients: ${INFO_RVIEW_LABEL[query.rview]}`} testid="info-register" note="Server-side pages. One row per person a record reached. “Records the scope sent” counts by the sender; “People in the scope” counts by the recipient. A name is shown to the record's sender, IT, or when the person is in your own scope.">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <nav aria-label="Which register" className="flex flex-wrap gap-1.5">{lists}</nav>
          <SearchBox path={path} carry={href} value={query.q} placeholder="Information number, recipient" label="Search the register" />
        </div>
        <nav aria-label="Which recipients" className="mb-2 flex flex-wrap gap-1.5">
          {INFO_RVIEW_KEYS.map((view) => (
            <Pill key={view} href={href({ rview: view === "eligible" ? undefined : view, page: undefined })} current={query.rview === view} testid="info-register-rview">
              {INFO_RVIEW_LABEL[view]}
            </Pill>
          ))}
        </nav>
        <nav aria-label="Counted by" className="mb-2 flex flex-wrap gap-1.5">
          <Pill href={href({ basis: undefined, page: undefined })} current={query.basis === "sent"} testid="info-register-basis">
            Records the scope sent
          </Pill>
          <Pill href={href({ basis: "received", page: undefined })} current={query.basis === "received"} testid="info-register-basis">
            People in the scope
          </Pill>
        </nav>
        <p className="mb-2 text-caption text-ink-muted">
          {periodBound ? `${formatDate(context.period.from)} – ${formatDate(context.period.to)} (India time).` : "Right now: the period doesn't apply."}
          {personName ? ` Recipient: ${personName}.` : ""}
        </p>
        {cap(data.page.total)}
        <ServerRegister rows={data.rows} rowKey={(row) => `${row.infoId}-${row.personId ?? "x"}-${row.infoNo}-${row.publishedAt?.getTime() ?? 0}-${row.readAt?.getTime() ?? 0}`} page={data.page} columns={columns} sort={sort} dir={query.dir} size={query.size} searched={Boolean(query.q)} href={href} noun="recipients" testid="info-register-table" />
      </Card>
    );
  }

  if (query.list === "deliveries") {
    const data = await loadDeliveryRegister(context);
    const sort = query.sort && ["number", "person", "channel", "status", "created"].includes(query.sort) ? query.sort : null;
    const columns: RegisterColumn<DeliveryRow>[] = [
      { key: "number", label: "Information", cell: (row) => <Link href={`/users/information/${row.infoId}`} className="link whitespace-nowrap font-medium">{row.infoNo}</Link> },
      { key: "person", label: "Recipient", cardTitle: true, cell: (row) => row.person ?? <span className="text-ink-muted">{HIDDEN}</span> },
      { key: "channel", label: "Channel", cell: (row) => channelName(row.channel) },
      { key: "status", label: "Status", cell: (row) => (row.channel === "EMAIL" && row.status === "SENT" ? "Sent (confirmation not available)" : (STATUS_TEXT[row.status] ?? row.status)) },
      { key: "failure", label: "Failure reason", sortable: false, cell: (row) => row.failureCode ?? "—" },
      { key: "created", label: "Made", cell: (row) => when(row.createdAt) },
    ];
    return (
      <Card title={`Notices: ${INFO_DVIEW_LABEL[query.dview]}`} testid="info-register" note="Server-side pages. One row per email or WhatsApp notice of a record published in the period (records the scope sent).">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <nav aria-label="Which register" className="flex flex-wrap gap-1.5">{lists}</nav>
          <SearchBox path={path} carry={href} value={query.q} placeholder="Information number, recipient" label="Search the register" />
        </div>
        <nav aria-label="Which notices" className="mb-2 flex flex-wrap gap-1.5">
          {INFO_DVIEW_KEYS.map((view) => (
            <Pill key={view} href={href({ dview: view === "all" ? undefined : view, page: undefined })} current={query.dview === view} testid="info-register-dview">
              {INFO_DVIEW_LABEL[view]}
            </Pill>
          ))}
        </nav>
        <p className="mb-2 text-caption text-ink-muted">
          {formatDate(context.period.from)} – {formatDate(context.period.to)} (India time, by publishing date).
        </p>
        {cap(data.page.total)}
        <ServerRegister rows={data.rows} rowKey={(row) => row.id} page={data.page} columns={columns} sort={sort} dir={query.dir} size={query.size} searched={Boolean(query.q)} href={href} noun="notices" testid="info-register-table" />
      </Card>
    );
  }

  const data = await loadItemRegister(context);
  const periodBound = INFO_PERIOD_VIEWS.includes(query.view);
  const sort = query.sort && ITEM_COLUMNS.some((column) => column.key === query.sort) ? query.sort : null;
  // The recipients of one record, whenever it was published (the employee-wise drill).
  const recipientsOf = (row: InfoItemRow) => href({ list: "recipients", view: undefined, state: undefined, rview: row.ackRequired ? undefined : "reached", info: String(row.id), period: "custom", from: twoYearsBack(context.today), to: context.today, sort: undefined, dir: undefined, page: undefined, q: undefined });
  const columns: RegisterColumn<InfoItemRow>[] = ITEM_COLUMNS.map((column) => ({ key: column.key, label: column.label, numeric: column.numeric, cardTitle: column.cardTitle, className: column.key === "title" ? "min-w-[14rem]" : column.numeric ? "text-right" : "", cell: (row: InfoItemRow) => column.cell(row, recipientsOf) }));
  return (
    <Card title={`Information register: ${INFO_VIEW_LABEL[query.view]}`} testid="info-register" note="Server-side pages. Period lists use the record's own date (published, withdrawn); “now” lists ignore the period. Each row opens the record; Recipients opens who has and hasn't acknowledged.">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Which register" className="flex flex-wrap gap-1.5">{lists}</nav>
        <SearchBox path={path} carry={href} value={query.q} placeholder="Information number, title, sender" label="Search the register" />
      </div>
      <nav aria-label="Which records" className="mb-2 flex flex-wrap gap-1.5">
        {INFO_VIEW_KEYS.map((view) => (
          <Pill key={view} href={href({ view: view === "published" ? undefined : view, page: undefined })} current={query.view === view} testid="info-register-view">
            {INFO_VIEW_LABEL[view]}
          </Pill>
        ))}
      </nav>
      <p className="mb-2 text-caption text-ink-muted">{periodBound ? `${formatDate(context.period.from)} – ${formatDate(context.period.to)} (India time).` : "Right now: the period doesn't apply."}</p>
      {cap(data.page.total)}
      <ServerRegister rows={data.rows} rowKey={(row) => row.id} page={data.page} columns={columns} sort={sort} dir={query.dir} size={query.size} searched={Boolean(query.q)} href={href} noun="records" testid="info-register-table" />
    </Card>
  );
}
