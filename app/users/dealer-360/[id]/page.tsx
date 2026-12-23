import type { Metadata } from "next";
import { cache } from "react";
import { redirect } from "next/navigation";
import { ExternalLink } from "lucide-react";
import { PageHeader } from "@/features/shell/PageHeader";
import { Breadcrumbs } from "@/features/ui/Display";
import { requireArea } from "@/server/authorization/guards";
import { salesforceScopeOf } from "@/server/ai/chat-access";
import { getAccount } from "@/server/salesforce/dealer360";
import { displayValue, EMPTY } from "@/features/dealer360/format";
import { Dealer360Problem } from "@/features/dealer360/Problem";
import { Dealer360Freshness, Dealer360Refresh } from "@/features/dealer360/Refresh";
import { KpiRow, OverviewCards, OverviewHeader } from "@/features/dealer360/overview/Overview";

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
const load = cache(async (id: string, fresh: boolean) => {
  const session = await requireArea("users");
  if (salesforceScopeOf(session.user) === "NONE") redirect("/users/no-access?page=users.dealer360&why=SALESFORCE");
  return getAccount({ ...session.user, sessionId: session.sessionId }, id, { fresh });
});

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };
const isFresh = async (searchParams: Props["searchParams"]) => (await searchParams).fresh === "1";

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const result = await load((await params).id, await isFresh(searchParams));
  return { title: result.ok ? `${result.value.name} · Dealer 360` : "Dealer 360" };
}

export default async function Dealer360AccountPage({ params, searchParams }: Props) {
  const result = await load((await params).id, await isFresh(searchParams));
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
      <KpiRow values={account.values} />
      <OverviewCards account={account} />
      <details className="group/all card" data-testid="dealer360-all-details">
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
