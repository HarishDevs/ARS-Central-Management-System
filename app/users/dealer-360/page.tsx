import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/features/shell/PageHeader";
import { Badge, EmptyState, Pagination } from "@/features/ui/Display";
import { requireArea } from "@/server/authorization/guards";
import { salesforceScopeOf } from "@/server/ai/chat-access";
import { listAccounts } from "@/server/salesforce/dealer360";
import { parseListQuery, type ListQuery } from "@/server/salesforce/dealer360-soql";
import { displayValue } from "@/features/dealer360/format";
import { Dealer360Problem } from "@/features/dealer360/Problem";
import { Dealer360Freshness, Dealer360Refresh } from "@/features/dealer360/Refresh";

export const metadata: Metadata = { title: "Dealer 360" };
export const dynamic = "force-dynamic";

// v1.120.0 (D-707..D-713): Dealer 360, the Salesforce Accounts list, read live
// each time (a few minutes' memory cache, nothing stored). Search by name,
// customer code or city; filter by customer category, status and region.
// Read-only. Who sees what: the person's Salesforce scope (server-checked).
function hrefFor(query: ListQuery, change: Partial<ListQuery>): string {
  const next = { ...query, ...change };
  const params = new URLSearchParams();
  if (next.q) params.set("q", next.q);
  if (next.category) params.set("category", next.category);
  if (next.status) params.set("status", next.status);
  if (next.region) params.set("region", next.region);
  if (next.page > 1) params.set("page", String(next.page));
  return `/users/dealer-360${params.size ? `?${params}` : ""}`;
}

function Choice({ id, label, name, value, options }: { id: string; label: string; name: string; value: string | null; options: string[] }) {
  // A value chosen earlier that isn't in the sample stays selectable.
  const all = value && !options.includes(value) ? [value, ...options] : options;
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      <select id={id} name={name} defaultValue={value ?? ""} className="field-input">
        <option value="">All</option>
        {all.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </div>
  );
}

export default async function Dealer360Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireArea("users");
  if (salesforceScopeOf(session.user) === "NONE") redirect("/users/no-access?page=users.dealer360&why=SALESFORCE");
  const params = await searchParams;
  const query = parseListQuery(params);
  // v1.121.0 (D-719): ?fresh=1 (the Refresh button) skips the 3-minute copy, filter choices included.
  const result = await listAccounts(session.user, query, { fresh: params.fresh === "1" });
  const filtered = Boolean(query.q || query.category || query.status || query.region);
  return (
    <>
      <PageHeader
        title="Dealer 360"
        description="Salesforce dealer accounts, read live and read-only. Customer KYC is never shown here."
        badge={result.ok ? <Badge tone="neutral">{result.value.scope === "OWN" ? "Your accounts" : "All accounts you may see"}</Badge> : undefined}
      >
        {result.ok && <Dealer360Refresh />}
      </PageHeader>
      {!result.ok ? (
        <Dealer360Problem code={result.code} message={result.message} />
      ) : (
        <div className="space-y-4">
          <form method="get" action="/users/dealer-360" role="search" aria-label="Find accounts" className="card grid gap-3 px-4 py-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_repeat(3,minmax(0,1fr))_auto] lg:items-end" data-testid="dealer360-filters">
            <div className="min-w-0 sm:col-span-2 lg:col-span-1">
              <label htmlFor="dealer360-q" className="field-label">
                Search
              </label>
              <input id="dealer360-q" name="q" type="search" defaultValue={query.q} maxLength={80} placeholder="Account name, customer code or city" className="field-input" />
            </div>
            <Choice id="dealer360-category" label="Customer category" name="category" value={query.category} options={result.value.facets.categories} />
            <Choice id="dealer360-status" label="Status" name="status" value={query.status} options={result.value.facets.statuses} />
            <Choice id="dealer360-region" label="Region" name="region" value={query.region} options={result.value.facets.regions} />
            <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-1">
              <button type="submit" className="btn-primary btn-compact">
                Apply
              </button>
              {filtered && (
                <Link href="/users/dealer-360" className="btn-ghost btn-compact">
                  Clear
                </Link>
              )}
            </div>
          </form>
          <Dealer360Freshness fetchedAt={result.value.fetchedAt} refresh={result.value.refresh} />
          <p className="text-label text-ink-muted" data-testid="dealer360-count" aria-live="polite">
            {result.value.total === 1 ? "1 account" : `${result.value.total.toLocaleString("en-IN")} accounts`}
            {result.value.capped ? ". Only the first 2,000 can be paged through: search or filter to narrow them." : ""}
          </p>
          {result.value.rows.length === 0 ? (
            <EmptyState title={filtered ? "No accounts match" : "No accounts to show"} body={filtered ? "Try other words or clear the filters." : result.value.scope === "OWN" ? "No Salesforce accounts are owned by you." : "Salesforce returned no accounts."} />
          ) : (
            <>
              {/* Desktop: a table. Phone: one card per account. */}
              <div className="card hidden overflow-x-auto md:block">
                <table className="data-table" data-testid="dealer360-table">
                  <caption className="sr-only">Salesforce accounts</caption>
                  <thead>
                    <tr>
                      {result.value.columns.map((column) => (
                        <th key={column.name} scope="col">
                          {column.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.value.rows.map((row) => (
                      <tr key={row.id}>
                        {result.value.columns.map((column, index) => (
                          <td key={column.name}>
                            {index === 0 ? (
                              <Link href={`/users/dealer-360/${row.id}`} className="link font-medium">
                                {displayValue(row.values[column.name] ?? null, column.kind)}
                              </Link>
                            ) : (
                              displayValue(row.values[column.name] ?? null, column.kind)
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ul className="space-y-2 md:hidden" data-testid="dealer360-cards">
                {result.value.rows.map((row) => {
                  const [first, ...rest] = result.value.columns;
                  return (
                    <li key={row.id} className="card px-4 py-3">
                      <Link href={`/users/dealer-360/${row.id}`} className="link font-semibold">
                        {first ? displayValue(row.values[first.name] ?? null, first.kind) : "Account"}
                      </Link>
                      <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-label">
                        {rest.map((column) => (
                          <div key={column.name} className="min-w-0">
                            <dt className="text-caption text-ink-muted">{column.label}</dt>
                            <dd className="break-words">{displayValue(row.values[column.name] ?? null, column.kind)}</dd>
                          </div>
                        ))}
                      </dl>
                    </li>
                  );
                })}
              </ul>
              <Pagination page={result.value.page} pages={result.value.pages} hrefFor={(page) => hrefFor(query, { page })} />
            </>
          )}
        </div>
      )}
    </>
  );
}
