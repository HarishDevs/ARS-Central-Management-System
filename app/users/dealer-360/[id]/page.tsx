import type { Metadata } from "next";
import { cache } from "react";
import { redirect } from "next/navigation";
import { ExternalLink } from "lucide-react";
import { PageHeader } from "@/features/shell/PageHeader";
import { Breadcrumbs } from "@/features/ui/Display";
import { requireArea } from "@/server/authorization/guards";
import { salesforceScopeOf } from "@/server/ai/chat-access";
import { getAccount, parseView, type AccountDetail, type Dealer360View } from "@/server/salesforce/dealer360";
import { parseFy } from "@/server/salesforce/dealer360-performance";
import { Dealer360Tabs } from "@/features/dealer360/performance/Tabs";
import { VIEW_TABS } from "@/features/dealer360/views";
import { AccountSelector } from "@/features/dealer360/AccountSelector";
import { ExecutivesTab, SecondaryOrderDetailView, SecondaryOrdersTab, SiteLeadDetailView, SiteLeadsTab } from "@/features/dealer360/sss/SssTabs";
import { parseSub } from "@/server/salesforce/dealer360-scope";
import { PerformanceView } from "@/features/dealer360/performance/PerformanceView";
import { displayValue, EMPTY } from "@/features/dealer360/format";
import { Dealer360Problem } from "@/features/dealer360/Problem";
import { Dealer360Freshness, Dealer360Refresh } from "@/features/dealer360/Refresh";
import { ActivityCard, ContactCard, KpiRow, OverviewCards, OverviewHeader } from "@/features/dealer360/overview/Overview";

export const dynamic = "force-dynamic";

// v1.122.0 (D-720..D-727): the account page is an analysis Overview (owner's
// mockup): a header card, six KPI tiles, Dealer Performance (month by month
// from invoices), Credit & Order Position, Account Profile, Business
// Potential, Assigned Team, Location & Address (OpenStreetMap), Contact and
// Recent Activity. One tab only, so no tab bar. The v1.120.0 sections below
// stay, folded, under "All details", so no field is lost.
// v1.120.0 (D-707..D-713): one Salesforce Account, read live, in the sections
// of its Salesforce page (dealer360-config.ts), each one collapsible; two
// columns on a desktop, one on a phone. Read-only: "Open in Salesforce" opens
// the record in the org's Lightning. Customer KYC is never shown (D-709).
// The page and its title share one read per request (React cache).
// v1.121.0 (D-719): ?fresh=1 (the Refresh button) skips the 3-minute copy.
// v1.123.0 (D-728): ?view= picks the tab (overview, sales-yearly, sss-yearly,
// sales-monthly, sss-monthly); the performance tabs also take ?fy= (a
// financial year's start) and ?measure=, read by the tab itself.
// v1.126.0 (D-754, D-757, D-758, D-763): seven tabs (Overview, Yearly
// Performance, Monthly Performance, Site Leads, Secondary Orders, Executive
// Performance, All Details); ?sub= picks Self / All / one sub-account for every
// tab; the list tabs take their filters, a page (?p=) and a record (?lead= /
// ?order=). Account Profile is gone; Contact and Recent Activity are on All
// Details, with every field section.
const load = cache(async (id: string, fresh: boolean, view: Dealer360View, key: string) => {
  const session = await requireArea("users");
  if (salesforceScopeOf(session.user) === "NONE") redirect("/users/no-access?page=users.dealer360&why=SALESFORCE");
  const params = Object.fromEntries(new URLSearchParams(key));
  return getAccount({ ...session.user, sessionId: session.sessionId }, id, { fresh, view, sub: parseSub(params.sub), params });
});
// The query as one string (React cache needs plain arguments).
const keyOf = (query: Record<string, string | string[] | undefined>) => {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query).sort(([a], [b]) => a.localeCompare(b))) {
    const one = Array.isArray(value) ? value[0] : value;
    if (typeof one === "string") params.set(name, one.slice(0, 120));
  }
  return params.toString();
};

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };
const isFresh = async (searchParams: Props["searchParams"]) => (await searchParams).fresh === "1";
const viewOf = async (searchParams: Props["searchParams"]) => parseView((await searchParams).view);

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const view = await viewOf(searchParams);
  const result = await load((await params).id, await isFresh(searchParams), view, keyOf(await searchParams));
  const tab = view === "overview" ? "" : ` · ${VIEW_TABS.find((item) => item.view === view)?.label ?? ""}`;
  return { title: result.ok ? `${result.value.name}${tab} · Dealer 360` : "Dealer 360" };
}

export default async function Dealer360AccountPage({ params, searchParams }: Props) {
  const query = await searchParams;
  const view = parseView(query.view);
  const result = await load((await params).id, await isFresh(searchParams), view, keyOf(query));
  const crumbs = [{ href: "/users/dealer-360", label: "Dealer 360" }, { label: result.ok ? result.value.name : "Account" }];
  if (!result.ok) {
    return (
      <>
        <Breadcrumbs items={crumbs} />
        <PageHeader title="Dealer 360" />
        <Dealer360Problem code={result.code} message={result.message} />
      </>
    );
  }
  const account = result.value;
  return (
    <>
      <Breadcrumbs items={crumbs} />
      <OverviewHeader
        account={account}
        actions={
          <>
            {/* v1.121.0 (D-719): Refresh and Last updated, kept in the Overview's header. */}
            <Dealer360Refresh />
            {account.salesforceUrl && (
              <a href={account.salesforceUrl} target="_blank" rel="noopener noreferrer" className="btn-secondary inline-flex items-center gap-1.5" data-testid="open-in-salesforce">
                Open in Salesforce
                <ExternalLink aria-hidden="true" className="h-4 w-4" />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            )}
            <Dealer360Freshness fetchedAt={account.fetchedAt} refresh={account.refresh} />
          </>
        }
      />
      {/* v1.123.0 (D-728): the review tabs, sticky under the top bar. */}
      <Dealer360Tabs id={account.id} view={view} />
      {/* v1.126.0 (D-754): Self / All / one sub-account, for every tab. */}
      <AccountSelector sub={account.selection.sub} capped={account.selection.capped} options={account.selection.options.map((item) => ({ id: item.id, name: item.name, code: item.consigneeCode ?? item.customerCode }))} />
      <TabBody account={account} view={view} initialFy={parseFy(query.fy, new Date())} />
    </>
  );
}

function TabBody({ account, view, initialFy }: { account: AccountDetail; view: Dealer360View; initialFy: number }) {
  const base = { id: account.id, sub: account.selection.sub, years: account.performance?.sales.years ?? yearsTo(initialFy), salesforceUrl: account.salesforceUrl };
  if ((view === "yearly" || view === "monthly") && account.performance) {
    return (
      <PerformanceView
        key={`${view}:${account.selection.sub}`}
        view={view}
        performance={account.performance}
        dealer={{ name: account.name, code: typeof account.values.Customer_Code__c === "string" ? account.values.Customer_Code__c : null }}
        selection={account.selection.label}
        fetchedAt={account.fetchedAt}
        initialFy={initialFy}
      />
    );
  }
  if (view === "site-leads" && account.filters) {
    if (account.siteLead) return <SiteLeadDetailView base={base} filters={account.filters} detail={account.siteLead} />;
    if (account.siteLeads) return <SiteLeadsTab base={base} filters={account.filters} list={account.siteLeads} />;
  }
  if (view === "secondary-orders" && account.filters) {
    if (account.secondaryOrder) return <SecondaryOrderDetailView base={base} filters={account.filters} detail={account.secondaryOrder} />;
    if (account.secondaryOrders) return <SecondaryOrdersTab base={base} filters={account.filters} list={account.secondaryOrders} />;
  }
  if (view === "executives" && account.filters && account.executivePerformance) return <ExecutivesTab base={base} filters={account.filters} data={account.executivePerformance} />;
  if (view === "details") return <DetailsBody account={account} />;
  return (
    <>
      <KpiRow account={account} />
      <OverviewCards account={account} />
    </>
  );
}
// The five financial years up to the current one, newest first (the list tabs' year choice).
function yearsTo(current: number): number[] {
  const now = parseFy(undefined, new Date());
  return Array.from({ length: 5 }, (_, index) => Math.max(now, current) - index);
}

// v1.126.0 (D-757): All Details: Contact and Recent Activity (moved from the
// Overview), then every field Dealer 360 reads in the sections of the
// Salesforce page (the v1.120.0 sections, open; no field lost).
function DetailsBody({ account }: { account: AccountDetail }) {
  return (
    <div data-testid="dealer360-view-details">
      <div className="mb-4 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <ContactCard account={account} />
        <ActivityCard account={account} />
      </div>
      <SectionsBody account={account} />
    </div>
  );
}

function SectionsBody({ account }: { account: AccountDetail }) {
  return (
    <>
      <details open className="group/all card" data-testid="dealer360-all-details">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-[inherit] px-5 py-3 hover:bg-surface-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600 [&::-webkit-details-marker]:hidden">
          <h2 className="text-subhead font-semibold">
            All details
            <span className="block text-caption font-normal text-ink-muted">Every field Dealer 360 reads, in the sections of the Salesforce page</span>
          </h2>
          <span aria-hidden="true" className="text-ink-muted transition-transform duration-standard ease-standard group-open/all:rotate-180 motion-reduce:transition-none">
            ▾
          </span>
        </summary>
        <div className="space-y-4 border-t border-line p-3 sm:p-4" data-testid="dealer360-sections">
        {account.sections.map((section) => (
          <details key={section.key} open className="card group" data-testid={`dealer360-section-${section.key}`}>
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-[inherit] px-5 py-3 font-semibold hover:bg-surface-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600 [&::-webkit-details-marker]:hidden">
              <h2 className="text-body font-semibold">{section.title}</h2>
              <span aria-hidden="true" className="text-ink-muted transition-transform duration-standard ease-standard group-open:rotate-180 motion-reduce:transition-none">
                ▾
              </span>
            </summary>
            <dl className="grid gap-x-8 gap-y-3 border-t border-line px-5 py-4 md:grid-cols-2">
              {section.fields.map((field) => {
                const text = displayValue(field.value, field.kind);
                return (
                  <div key={field.name} className={`min-w-0 border-b border-line pb-2 ${field.wide ? "md:col-span-2" : ""}`}>
                    <dt className="text-caption text-ink-muted">{field.label}</dt>
                    <dd className={`break-words text-label ${text === EMPTY ? "text-ink-faint" : ""}`}>
                      {text !== EMPTY && field.kind === "email" ? (
                        <a href={`mailto:${text}`} className="link">
                          {text}
                        </a>
                      ) : text !== EMPTY && field.kind === "phone" ? (
                        <a href={`tel:${text.replace(/[^\d+]/g, "")}`} className="link">
                          {text}
                        </a>
                      ) : (
                        text
                      )}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </details>
        ))}
        </div>
      </details>
    </>
  );
}
