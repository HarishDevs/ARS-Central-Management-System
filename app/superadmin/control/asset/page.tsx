import type { Metadata } from "next";
import Link from "next/link";
import { requireArea } from "@/server/authorization/guards";
import { PageHeader } from "@/features/shell/PageHeader";
import { BackLink } from "@/features/ui/BackLink";
import { Badge, NoResults } from "@/features/ui/Display";
import { SafeText } from "@/features/ui/SafeText";
import { AssetStatusBadge } from "@/features/assets/AssetParts";
import { formatIndiaTime } from "@/server/notifications/security-messages";
import { ASSET_CONTROL_STATES, ASSET_SEARCH_LIMIT, ASSET_STATUSES, STATUS_LABEL, searchAssetsForControl, type AssetControlState } from "@/server/assets/override";

export const metadata: Metadata = { title: "Control panel: IT Assets" };
export const dynamic = "force-dynamic";

// v1.128.0 (owner: "Super Admin full control"): find any asset (drafts,
// retired, disposed and archived ones too) and open it to force its status
// or archive it. Super Admin only (the service checks the role again).
export default async function AssetControlListPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user } = await requireArea("superadmin");
  const query = await searchParams;
  const one = (key: string) => (Array.isArray(query[key]) ? query[key]![0] : query[key]) ?? "";
  const q = one("q").slice(0, 100);
  const status = (ASSET_STATUSES as readonly string[]).includes(one("status")) ? one("status") : "";
  const state = (ASSET_CONTROL_STATES.map(([value]) => value) as string[]).includes(one("state")) ? (one("state") as AssetControlState) : "ANY";
  const items = await searchAssetsForControl({ q, status: status || null, state }, user);
  const filtered = Boolean(q || status || state !== "ANY");
  return (
    <>
      <BackLink fallback="/superadmin/control" label="Control panel" />
      <PageHeader title="IT Assets: control" description="Find any asset, including drafts, retired, disposed and archived ones, and open it to force its status (with a reason) or archive it. Asset IDs never change." />
      <div className="space-y-6">
        <section className="card px-5 py-4" aria-labelledby="asset-find-heading">
          <h2 id="asset-find-heading" className="mb-3 font-semibold">
            Find an asset
          </h2>
          <form method="get" action="/superadmin/control/asset" className="flex flex-wrap items-end gap-3" role="search">
            <div className="min-w-[220px] flex-1">
              <label htmlFor="asset-control-q" className="field-label">
                Asset ID, name, serial number or holder
              </label>
              <input id="asset-control-q" name="q" defaultValue={q} maxLength={100} className="field-input" placeholder="e.g. ARS-LAP-00012, ThinkPad, Priya" data-testid="asset-control-search" />
            </div>
            <div>
              <label htmlFor="asset-control-status" className="field-label">
                Status
              </label>
              <select id="asset-control-status" name="status" defaultValue={status} className="field-input">
                <option value="">Any status</option>
                {ASSET_STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {STATUS_LABEL[value]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="asset-control-state" className="field-label">
                Show
              </label>
              <select id="asset-control-state" name="state" defaultValue={state} className="field-input">
                {ASSET_CONTROL_STATES.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <button type="submit" className="btn-primary btn-compact">
              Search
            </button>
          </form>
          <p className="mt-3 text-caption text-ink-muted">
            Transfer, retirement, write-off, disposal and depreciation approvals are ordinary approval requests: change them under{" "}
            <Link href="/superadmin/control?module=REQUEST" className="link">
              Approvals
            </Link>
            ; the asset follows when the request finishes.
          </p>
        </section>

        <section className="card table-cards overflow-x-auto" aria-label="Matching assets">
          <p className="px-5 pt-4 text-caption text-ink-muted" role="status">
            {items.length === 0
              ? "No assets match."
              : `${items.length}${items.length === ASSET_SEARCH_LIMIT ? "+" : ""} asset${items.length === 1 ? "" : "s"} (newest first${items.length === ASSET_SEARCH_LIMIT ? `; the first ${ASSET_SEARCH_LIMIT} shown, narrow the search` : ""})`}
          </p>
          {items.length === 0 ? (
            <div className="px-5 pb-4">
              <NoResults what="assets" query={q} clearSearchHref={filtered ? "/superadmin/control/asset" : null} />
            </div>
          ) : (
            <table className="data-table max-md:p-3" data-testid="asset-control-results">
              <thead>
                <tr>
                  <th>Asset</th>
                  <th>Category</th>
                  <th>Holder</th>
                  <th>Status</th>
                  <th>Added</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td data-card-title="">
                      <Link href={`/superadmin/control/asset/${item.id}`} className="link font-mono text-label">
                        {item.assetTag ?? `Draft #${item.id}`}
                      </Link>
                      <p className="max-w-xs truncate text-caption text-ink-muted">
                        <SafeText text={item.name} />
                        {item.serialNo ? ` · ${item.serialNo}` : ""}
                      </p>
                    </td>
                    <td data-label="Category">{item.categoryName}</td>
                    <td data-label="Holder">{item.holderName ?? <span className="text-ink-muted">—</span>}</td>
                    <td data-label="Status">
                      <AssetStatusBadge status={item.status} draft={item.isDraft} />
                      {item.archivedAt && (
                        <Badge tone="neutral" className="ml-2">
                          Archived
                        </Badge>
                      )}
                    </td>
                    <td data-label="Added" className="whitespace-nowrap text-label text-ink-muted">
                      {formatIndiaTime(item.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </>
  );
}
