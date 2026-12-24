import Link from "next/link";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { formatDate, formatDateTime } from "@/lib/format/date";
import { D360Card as Card, NotInSalesforce, PartNotice, Pager, ReviewTable } from "@/features/dealer360/ui";
import { BarList, cellText, FilterBar, periodText, RecordFields, StatTile, tabHref, type FilterOption } from "@/features/dealer360/sss/shared";
import { EMPTY, fmtCount, fmtMt, fmtPct, fmtQty } from "@/features/dealer360/performance/model";
import { distribution, leadTotals, orderQuantities, orderStatusDistribution, orderTotals, type RecordRow, type SssFilters, type TimelineEvent } from "@/server/salesforce/dealer360-sss";
import { ORDER_STATUS_ORDER } from "@/server/salesforce/dealer360-sss-config";
import type { Column, ExecutivePerformance, SecondaryOrderDetail, SecondaryOrderList, SiteLeadDetail, SiteLeadList } from "@/server/salesforce/dealer360-sss-loader";

// v1.126.0 (D-759..D-764; owner: "I want Site Lead wise, Secondary Order wise,
// Executive …"): the Site Leads, Secondary Orders and Executive Performance
// tabs of ONE dealer (owner decision 3: no company-wide page), for the account
// selector's choice. Read-only (owner decision 1): the workflow (leads, orders,
// dealer approval, conversion, visits, site closure) happens in Salesforce;
// ARS shows it. Each record opens in Salesforce from its detail.

interface Base {
  id: string; // the dealer's account
  sub: string;
  years: number[];
  salesforceUrl: string | null;
}
const recordUrl = (accountUrl: string | null, object: string, id: string) => (accountUrl ? accountUrl.replace(/\/lightning\/r\/Account\/[^/]+\/view$/, `/lightning/r/${object}/${id}/view`) : null);
const options = (items: { id: string; name: string | null }[]): FilterOption[] => items.map((item) => ({ value: item.id, label: item.name ?? "Name not available" })).concat([{ value: "none", label: "Not assigned" }]);
const valueOptions = (values: (string | null)[]): FilterOption[] => [...new Set(values.filter((value): value is string => value !== null))].map((value) => ({ value, label: value }));

function OpenInSalesforce({ href, what }: { href: string | null; what: string }) {
  if (!href) return null;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="btn-secondary inline-flex items-center gap-1.5" data-testid="d360-record-salesforce">
      Open {what} in Salesforce
      <ExternalLink aria-hidden="true" className="h-4 w-4" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

function Records({ rows, columns, caption, testid, first, extra = [] }: { rows: RecordRow[]; columns: Column[]; caption: string; testid: string; first: (row: RecordRow) => React.ReactNode; extra?: { key: string; label: string; cell: (row: RecordRow) => string }[] }) {
  const [head, ...rest] = columns;
  return (
    <ReviewTable
      caption={caption}
      testid={testid}
      rows={rows.map((row) => ({ ...row, key: row.id, label: first(row) }))}
      columns={[
        { key: head?.name ?? "Name", label: head?.label ?? "Record", cell: () => "" },
        ...rest.map((column) => ({ key: column.name, label: column.label, align: (column.kind === "number" ? "right" : "left") as "left" | "right", cell: (row: RecordRow) => cellText(row.values[column.name], column.kind) })),
        ...extra.map((item) => ({ ...item, align: "right" as const })),
      ]}
    />
  );
}

function Timeline({ events, history, testid }: { events: TimelineEvent[]; history: boolean; testid: string }) {
  return (
    <Card title="Activity timeline" subtitle={history ? "From the records' dates and Salesforce field history" : "From the records' dates (Salesforce field history isn't readable)"} testid={testid}>
      {events.length === 0 ? (
        <p className="text-label text-ink-muted">Nothing recorded yet.</p>
      ) : (
        <ol className="relative space-y-3 border-l border-line pl-4" data-testid={`${testid}-events`}>
          {events.map((event, index) => (
            <li key={`${event.title}-${event.at}-${index}`} className="relative" data-kind={event.kind}>
              <span aria-hidden="true" className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-surface" style={{ background: event.kind === "history" ? "var(--color-text-secondary)" : "var(--color-chart-1)" }} />
              <p className="text-label font-medium">
                {event.title}
                {event.ref && <span className="ml-1.5 font-normal text-ink-muted">{event.ref}</span>}
              </p>
              {event.detail && <p className="text-caption text-ink-muted [overflow-wrap:anywhere]">{event.detail}</p>}
              <p className="text-caption text-ink-muted">{event.at ? <time dateTime={event.at}>{/T/.test(event.at) ? formatDateTime(event.at) : formatDate(event.at)}</time> : "Date not recorded"}</p>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

// ======================= Site Leads =======================
export function SiteLeadsTab({ base, filters, list }: { base: Base; filters: SssFilters; list: SiteLeadList }) {
  const summary = list.summary;
  const totals = summary ? leadTotals(summary.rows) : null;
  const statuses = summary ? distribution(summary.rows, "status") : [];
  const siteStatuses = summary ? distribution(summary.rows, "siteStatus") : [];
  return (
    <div data-testid="dealer360-view-site-leads">
      <FilterBar
        id={base.id}
        view="site-leads"
        sub={base.sub}
        filters={filters}
        years={base.years}
        statuses={valueOptions(statuses.map((item) => item.value))}
        siteStatuses={valueOptions(siteStatuses.map((item) => item.value))}
        executives={summary ? options(summary.executives) : []}
        search="Site lead or site name"
        testid="d360-lead-filters"
      />
      <PartNotice status={list.status} what="Site leads" testid="d360-leads-notice" />
      {list.status === "OK" && totals && (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6" data-testid="d360-lead-kpis">
            <StatTile label="Site leads" value={fmtCount(totals.leads)} note={periodText(filters)} testid="d360-lead-kpi-count" />
            <StatTile label="Required" value={fmtMt(totals.required)} note="Estimated steel requirement" testid="d360-lead-kpi-required" />
            <StatTile label="Converted" value={fmtMt(totals.converted)} note="Final converted quantity" testid="d360-lead-kpi-converted" />
            <StatTile label="Converted leads" value={fmtCount(totals.convertedLeads)} note={`${fmtPct(totals.conversionPct)} of leads`} testid="d360-lead-kpi-conversion" />
            <StatTile label="Active sites" value={fmtCount(totals.activeSites)} testid="d360-lead-kpi-active" />
            <StatTile label="Closed sites" value={fmtCount(totals.closedSites)} note="Site Completed or Site Lost" testid="d360-lead-kpi-closed" />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="By site status" subtitle="Only the site statuses Salesforce has for these leads" testid="d360-site-status">
              <BarList items={siteStatuses} label="Site leads by site status" testid="d360-site-status-list" href={(value) => (value ? tabHref(base.id, "site-leads", base.sub, { ...filters, siteStatus: value, page: 1 }) : null)} />
            </Card>
            <Card title="By lead status" testid="d360-lead-status">
              <BarList items={statuses} label="Site leads by status" testid="d360-lead-status-list" href={(value) => (value ? tabHref(base.id, "site-leads", base.sub, { ...filters, status: value, page: 1 }) : null)} />
            </Card>
          </div>
          <Card title="Site leads" subtitle={`${fmtCount(list.total)} for these filters, newest first`} testid="d360-leads">
            {list.rows.length === 0 ? (
              <p className="text-label text-ink-muted" data-testid="d360-leads-empty">
                No site leads for these filters.
              </p>
            ) : (
              <Records
                rows={list.rows}
                columns={list.columns}
                caption="Site leads"
                testid="d360-leads-table"
                first={(row) => (
                  <Link href={tabHref(base.id, "site-leads", base.sub, filters, { lead: row.id, p: filters.page > 1 ? filters.page : null })} className="link" data-testid="d360-lead-link">
                    {cellText(row.values.Name, "text")}
                  </Link>
                )}
              />
            )}
            <Pager page={list.page} pages={list.pages} total={list.total} noun="site leads" testid="d360-leads-pager" href={(page) => tabHref(base.id, "site-leads", base.sub, filters, { p: page })} />
            {list.capped && <p className="mt-2 text-caption text-ink-muted">Only the first 2,025 can be paged through; narrow the filters to see the rest.</p>}
          </Card>
        </>
      )}
    </div>
  );
}

export function SiteLeadDetailView({ base, filters, detail }: { base: Base; filters: SssFilters; detail: SiteLeadDetail }) {
  const back = tabHref(base.id, "site-leads", base.sub, filters, { p: filters.page > 1 ? filters.page : null });
  const lead = detail.lead;
  const q = detail.quantities;
  return (
    <div data-testid="dealer360-site-lead">
      <p className="d360-noprint mb-3">
        <Link href={back} className="link inline-flex items-center gap-1" data-testid="d360-lead-back">
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          All site leads
        </Link>
      </p>
      <PartNotice status={detail.status} what="This site lead" testid="d360-lead-notice" />
      {lead && (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-section font-semibold" data-testid="d360-lead-title">
              {cellText(lead.values.Name, "text")}
              {typeof lead.values.Site_Name__c === "string" && <span className="ml-2 font-normal text-ink-muted">{lead.values.Site_Name__c}</span>}
            </h2>
            <OpenInSalesforce href={recordUrl(base.salesforceUrl, "Site_Lead__c", lead.id)} what="site lead" />
          </div>
          {q && (
            <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5" data-testid="d360-lead-quantities">
              <StatTile label="Required" value={fmtMt(q.required)} note="Estimated steel requirement" testid="d360-lead-q-required" />
              <StatTile label="Ordered" value={fmtMt(q.ordered)} note="Its secondary orders' required quantity" testid="d360-lead-q-ordered" />
              <StatTile label="Approved" value={fmtMt(q.approved)} note={<>Orders the dealer approved · approved qty <NotInSalesforce q="Q-051" /></>} testid="d360-lead-q-approved" />
              <StatTile label="Converted" value={fmtMt(q.converted)} note={`Lead's final converted: ${fmtMt(q.finalConverted)}`} testid="d360-lead-q-converted" />
              <StatTile label="Remaining" value={fmtMt(q.remaining)} note="Required − converted" testid="d360-lead-q-remaining" />
            </div>
          )}
          <Card title="Overview" testid="d360-lead-overview">
            <RecordFields row={lead} columns={detail.fields} testid="d360-lead-fields" />
          </Card>
          <Card
            title="Secondary orders"
            subtitle="This site's orders placed with this dealer's accounts"
            testid="d360-lead-orders"
            aside={
              <Link href={tabHref(base.id, "secondary-orders", base.sub, null, { site: lead.id, fy: "all" })} className="link text-label" data-testid="d360-lead-orders-all">
                Open in Secondary Orders
              </Link>
            }
          >
            <PartNotice status={detail.orders.status} what="Secondary orders" testid="d360-lead-orders-notice" />
            {detail.orders.status === "OK" &&
              (detail.orders.rows.length === 0 ? (
                <p className="text-label text-ink-muted">No secondary orders for this site yet.</p>
              ) : (
                <OrderRecords base={base} rows={detail.orders.rows} columns={detail.orders.columns} filters={null} />
              ))}
            {detail.orders.more && <p className="mt-2 text-caption text-ink-muted">The first 100 are shown; Secondary Orders lists them all.</p>}
          </Card>
          <Card title="Visits & follow-ups" subtitle="Visits recorded against this site, newest first" testid="d360-lead-visits">
            <PartNotice status={detail.visits.status} what="Visits" testid="d360-lead-visits-notice" />
            {detail.visits.status === "OK" &&
              (detail.visits.rows.length === 0 ? (
                <p className="text-label text-ink-muted">No visits recorded for this site.</p>
              ) : (
                <Records rows={detail.visits.rows} columns={detail.visits.columns} caption="Visits to this site" testid="d360-lead-visits-table" first={(row) => cellText(row.values.Name, "text")} />
              ))}
          </Card>
          <Timeline events={detail.timeline.events} history={detail.timeline.history} testid="d360-lead-timeline" />
        </>
      )}
    </div>
  );
}

// ======================= Secondary Orders =======================
function OrderRecords({ base, rows, columns, filters }: { base: Base; rows: RecordRow[]; columns: Column[]; filters: SssFilters | null }) {
  return (
    <Records
      rows={rows}
      columns={columns}
      caption="Secondary orders"
      testid="d360-orders-table"
      first={(row) => (
        <Link href={tabHref(base.id, "secondary-orders", base.sub, filters, { order: row.id, p: filters && filters.page > 1 ? filters.page : null })} className="link" data-testid="d360-order-link">
          {cellText(row.values.Name, "text")}
        </Link>
      )}
      extra={[
        { key: "approved", label: "Approved (MT)", cell: (row) => fmtQty(orderQuantities(typeof row.values.Status__c === "string" ? row.values.Status__c : null, typeof row.values.Quantity_in_MT__c === "number" ? row.values.Quantity_in_MT__c : null, typeof row.values.Conversion_Quantity__c === "number" ? row.values.Conversion_Quantity__c : null).approved) },
        { key: "pending", label: "Pending (MT)", cell: (row) => fmtQty(orderQuantities(typeof row.values.Status__c === "string" ? row.values.Status__c : null, typeof row.values.Quantity_in_MT__c === "number" ? row.values.Quantity_in_MT__c : null, typeof row.values.Conversion_Quantity__c === "number" ? row.values.Conversion_Quantity__c : null).pending) },
      ]}
    />
  );
}

export function SecondaryOrdersTab({ base, filters, list }: { base: Base; filters: SssFilters; list: SecondaryOrderList }) {
  const summary = list.summary;
  const totals = summary ? orderTotals(summary.rows) : null;
  const statuses = summary ? orderStatusDistribution(summary.rows) : [];
  const statusOptions = [...ORDER_STATUS_ORDER].filter((value) => statuses.some((item) => item.value === value)).map((value) => ({ value, label: value }));
  return (
    <div data-testid="dealer360-view-secondary-orders">
      <FilterBar
        id={base.id}
        view="secondary-orders"
        sub={base.sub}
        filters={filters}
        years={base.years}
        statuses={statusOptions.length ? statusOptions : valueOptions(statuses.map((item) => item.value))}
        executives={summary ? options(summary.executives) : []}
        mdes={summary ? options(summary.mdes) : []}
        search="Secondary order number"
        keep={{ site: filters.site }}
        testid="d360-order-filters"
      />
      {filters.site && (
        <p className="mb-3 text-label" data-testid="d360-orders-site">
          Orders of site lead <strong>{list.siteName ?? "selected"}</strong> ·{" "}
          <Link href={tabHref(base.id, "secondary-orders", base.sub, { ...filters, site: null, page: 1 })} className="link">
            show every site
          </Link>
        </p>
      )}
      <PartNotice status={list.status} what="Secondary orders" testid="d360-orders-notice" />
      {list.status === "OK" && totals && (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6" data-testid="d360-order-kpis">
            <StatTile label="Secondary orders" value={fmtCount(totals.orders)} note={`${periodText(filters)} · drafts and cancelled left out`} testid="d360-order-kpi-count" />
            <StatTile label="Required" value={fmtMt(totals.required)} testid="d360-order-kpi-required" />
            <StatTile label="Approved" value={fmtMt(totals.approvedQty)} note={<>{fmtCount(totals.approvedCount)} orders the dealer approved · <NotInSalesforce q="Q-051" /> as a quantity</>} testid="d360-order-kpi-approved" />
            <StatTile label="Converted" value={fmtMt(totals.converted)} note={`${fmtPct(totals.conversionPct)} of required`} testid="d360-order-kpi-converted" />
            <StatTile label="Pending" value={fmtMt(totals.pending)} note="Open orders' required − converted" testid="d360-order-kpi-pending" />
            <StatTile label="Awaiting dealer approval" value={fmtCount(totals.awaitingCount)} note={`${fmtMt(totals.awaitingQty)} · rejected ${fmtCount(totals.rejectedCount)} · lost ${fmtCount(totals.lostCount)}`} testid="d360-order-kpi-awaiting" />
          </div>
          <Card title="By status" subtitle="The order lifecycle as Salesforce's Status records it; quantity is the required MT" testid="d360-order-status">
            <BarList items={statuses} label="Secondary orders by status" testid="d360-order-status-list" href={(value) => (value ? tabHref(base.id, "secondary-orders", base.sub, { ...filters, status: value, page: 1 }) : null)} />
          </Card>
          <Card title="Secondary orders" subtitle={`${fmtCount(list.total)} for these filters, newest order date first`} testid="d360-orders">
            {list.rows.length === 0 ? (
              <p className="text-label text-ink-muted" data-testid="d360-orders-empty">
                No secondary orders for these filters.
              </p>
            ) : (
              <OrderRecords base={base} rows={list.rows} columns={list.columns} filters={filters} />
            )}
            <Pager page={list.page} pages={list.pages} total={list.total} noun="secondary orders" testid="d360-orders-pager" href={(page) => tabHref(base.id, "secondary-orders", base.sub, filters, { p: page })} />
            {list.capped && <p className="mt-2 text-caption text-ink-muted">Only the first 2,025 can be paged through; narrow the filters to see the rest.</p>}
          </Card>
        </>
      )}
    </div>
  );
}

export function SecondaryOrderDetailView({ base, filters, detail }: { base: Base; filters: SssFilters; detail: SecondaryOrderDetail }) {
  const order = detail.order;
  const q = order ? orderQuantities(typeof order.values.Status__c === "string" ? order.values.Status__c : null, typeof order.values.Quantity_in_MT__c === "number" ? order.values.Quantity_in_MT__c : null, typeof order.values.Conversion_Quantity__c === "number" ? order.values.Conversion_Quantity__c : null) : null;
  return (
    <div data-testid="dealer360-secondary-order">
      <p className="d360-noprint mb-3">
        <Link href={tabHref(base.id, "secondary-orders", base.sub, filters, { p: filters.page > 1 ? filters.page : null })} className="link inline-flex items-center gap-1" data-testid="d360-order-back">
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          All secondary orders
        </Link>
      </p>
      <PartNotice status={detail.status} what="This secondary order" testid="d360-order-notice" />
      {order && (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-section font-semibold" data-testid="d360-order-title">
              {cellText(order.values.Name, "text")}
              {typeof order.values.Status__c === "string" && <span className="ml-2 font-normal text-ink-muted">{order.values.Status__c}</span>}
            </h2>
            <span className="flex flex-wrap gap-2">
              {detail.siteId && (
                <Link href={tabHref(base.id, "site-leads", base.sub, null, { lead: detail.siteId, fy: "all" })} className="btn-secondary inline-flex items-center" data-testid="d360-order-site">
                  Open its site lead
                </Link>
              )}
              <OpenInSalesforce href={recordUrl(base.salesforceUrl, "Secondary_Order__c", order.id)} what="order" />
            </span>
          </div>
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="d360-order-quantities">
            <StatTile label="Required" value={fmtMt(typeof order.values.Quantity_in_MT__c === "number" ? order.values.Quantity_in_MT__c : null)} testid="d360-order-q-required" />
            <StatTile label="Approved" value={fmtMt(q?.approved)} note={<NotInSalesforce q="Q-051" />} testid="d360-order-q-approved" />
            <StatTile label="Converted" value={fmtMt(typeof order.values.Conversion_Quantity__c === "number" ? order.values.Conversion_Quantity__c : null)} note={<>Converted by <NotInSalesforce q="Q-052" /></>} testid="d360-order-q-converted" />
            <StatTile label="Pending" value={fmtMt(q?.pending)} testid="d360-order-q-pending" />
          </div>
          <Card title="Order" testid="d360-order-overview">
            <RecordFields row={order} columns={detail.fields} testid="d360-order-fields" />
          </Card>
          <Timeline events={detail.timeline.events} history={detail.timeline.history} testid="d360-order-timeline" />
        </>
      )}
    </div>
  );
}

// ======================= Executive Performance =======================
export function ExecutivesTab({ base, filters, data }: { base: Base; filters: SssFilters; data: ExecutivePerformance }) {
  const rows = data.rows;
  const nameOf = (row: (typeof rows)[number]) => (row.id === null ? "Not assigned" : (row.name ?? "Name not available"));
  const statuses = [data.leads, data.orders, data.visits];
  return (
    <div data-testid="dealer360-view-executives">
      <FilterBar id={base.id} view="executives" sub={base.sub} filters={filters} years={base.years} testid="d360-exec-filters" />
      <PartNotice status={data.leads} what="Site leads" testid="d360-exec-leads-notice" />
      <PartNotice status={data.orders} what="Secondary orders" testid="d360-exec-orders-notice" />
      <PartNotice status={data.visits} what="Visits" testid="d360-exec-visits-notice" />
      {statuses.some((status) => status === "OK") && (
        <Card title={`Executive performance, ${periodText(filters)}`} subtitle="Each executive's site leads, secondary orders and visits for this dealer. Conversion = converted ÷ required quantity." testid="d360-executives">
          {rows.length === 0 ? (
            <p className="text-label text-ink-muted" data-testid="d360-executives-empty">
              No site leads, secondary orders or visits for this period.
            </p>
          ) : (
            <ReviewTable
              caption="Executive performance"
              testid="d360-executives-table"
              rows={rows.map((row) => ({ ...row, key: row.id ?? "none", label: nameOf(row), mark: row.designation }))}
              columns={[
                { key: "name", label: "Executive", cell: () => "" },
                { key: "leads", label: "Site leads", cell: (row) => fmtCount(row.leads) },
                { key: "cl", label: "Converted leads", cell: (row) => fmtCount(row.convertedLeads) },
                { key: "active", label: "Active sites", cell: (row) => fmtCount(row.activeSites) },
                { key: "closed", label: "Closed sites", cell: (row) => fmtCount(row.closedSites) },
                { key: "orders", label: "Secondary orders", cell: (row) => fmtCount(row.orders) },
                { key: "req", label: "Required (MT)", cell: (row) => fmtQty(row.required) },
                { key: "app", label: "Approved (MT)", cell: (row) => fmtQty(row.approved) },
                { key: "conv", label: "Converted (MT)", cell: (row) => fmtQty(row.converted) },
                { key: "pend", label: "Pending (MT)", cell: (row) => fmtQty(row.pending) },
                { key: "pct", label: "Conversion", cell: (row) => fmtPct(row.conversionPct) },
                { key: "visits", label: "Visits", cell: (row) => (row.visits === null ? EMPTY : fmtCount(row.visits)) },
              ]}
            />
          )}
          <p className="mt-2 text-caption text-ink-muted">
            Site leads count by their Executive; secondary orders by theirs (the order&apos;s MDE/BD is a filter on Secondary Orders). Site leads have no MDE/BD field in Salesforce (Q-054). Visits: those to this dealer or to one of its sites.
          </p>
        </Card>
      )}
    </div>
  );
}
