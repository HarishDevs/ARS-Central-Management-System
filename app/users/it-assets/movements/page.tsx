import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/features/shell/PageHeader";
import { Badge, Breadcrumbs, Card, EmptyState } from "@/features/ui/Display";
import { RelativeTime } from "@/features/ui/RelativeTime";
import { formatDate } from "@/lib/format/date";
import { assetPage } from "@/server/assets/context";
import { peopleOptions } from "@/server/work/page-context";
import { getAsset, listCategories } from "@/lib/db/repositories/assets.repository";
import { activeDepartments, activeLocations, assetsInStatuses, departmentOfPeople, heldBy, holderOfAsset, holdersNow, inspectionQueue, listTransfers, recentHandovers, stockByCategory } from "@/server/assets/movements-read";
import { userBasics } from "@/lib/db/repositories/assets.repository";
import { todayIndia } from "@/server/assets/core";
import { AllocateForm } from "@/features/assets/movements/AllocateForm";
import { TransferForm } from "@/features/assets/movements/TransferForm";
import { HolderPicker, ReturnForm } from "@/features/assets/movements/ReturnForm";
import { InspectForm } from "@/features/assets/movements/InspectForm";
import { AssetStatusBadge, CONDITION_LABEL } from "@/features/assets/AssetParts";
import { freeStock } from "@/features/assets/movements/stock";

export const metadata: Metadata = { title: "Allocate, transfer, return" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §8, modules 7–10): the movements hub for IT (capability
// "move"): Allocate (multi-asset, one handover), Transfer (approval),
// Return, the Inspection queue and Stock. Other pages link here with
// ?allocate=<ids>, ?transfer=<id>, ?return=<id> or ?inspect=<id>.
const TABS = { allocate: "Allocate", transfer: "Transfer", return: "Return", inspect: "Inspection queue", stock: "Stock" } as const;
type Tab = keyof typeof TABS;
const BASE = "/users/it-assets/movements";
const idOf = (value: string | undefined): number | null => (value && /^\d{1,10}$/.test(value) && Number(value) > 0 ? Number(value) : null);
const label = (asset: { assetTag: string | null; name: string }) => (asset.assetTag ? `${asset.assetTag} · ${asset.name}` : asset.name);

const TRANSFER_STATUS: Record<string, { text: string; tone: "info" | "success" | "danger" | "neutral" | "warning" }> = {
  PENDING_APPROVAL: { text: "Waiting for approval", tone: "info" },
  APPROVED: { text: "Approved", tone: "info" },
  COMPLETED: { text: "Done", tone: "success" },
  REJECTED: { text: "Rejected", tone: "danger" },
  CANCELLED: { text: "Cancelled", tone: "neutral" },
  FAILED: { text: "Failed", tone: "warning" },
};

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { actor } = await assetPage("move");
  const params = await searchParams;
  const tab: Tab =
    params.tab && params.tab in TABS ? (params.tab as Tab) : params.allocate ? "allocate" : params.transfer || params.tq ? "transfer" : params.return || params.holder ? "return" : params.inspect ? "inspect" : "allocate";

  return (
    <>
      <Breadcrumbs items={[{ href: "/users/it-assets", label: "IT Assets" }, { label: "Movements" }]} />
      <PageHeader title="Allocate, transfer, return" description="Give assets to people, move them with approval, take them back and inspect them before they are used again." />
      <nav aria-label="Movements" className="mb-6 flex flex-wrap gap-x-1 overflow-x-auto border-b border-line" data-testid="movement-tabs">
        {(Object.keys(TABS) as Tab[]).map((key) => (
          <Link key={key} href={`${BASE}?tab=${key}`} aria-current={tab === key ? "page" : undefined} className={`-mb-px inline-flex min-h-10 items-center border-b-2 px-3 text-label ${tab === key ? "border-primary-600 font-semibold text-primary-700" : "border-transparent text-ink-muted hover:text-ink"}`}>
            {TABS[key]}
          </Link>
        ))}
      </nav>
      {tab === "allocate" && <AllocateTab actor={actor} preselect={params.allocate} />}
      {tab === "transfer" && <TransferTab actor={actor} assetId={idOf(params.transfer)} q={(params.tq ?? "").trim().slice(0, 100)} />}
      {tab === "return" && <ReturnTab assetId={idOf(params.return)} holderId={idOf(params.holder)} />}
      {tab === "inspect" && <InspectTab focus={idOf(params.inspect)} />}
      {tab === "stock" && <StockTab />}
    </>
  );
}

type Actor = Awaited<ReturnType<typeof assetPage>>["actor"];

async function AllocateTab({ actor, preselect }: { actor: Actor; preselect?: string }) {
  const [{ items, more }, people, departmentOf, departments, locations, categories, recent] = await Promise.all([
    assetsInStatuses(["AVAILABLE", "RESERVED"], actor),
    peopleOptions(),
    departmentOfPeople(),
    activeDepartments(),
    activeLocations(),
    listCategories(),
    recentHandovers(),
  ]);
  const accessory = new Set(categories.filter((category) => category.isAccessory).map((category) => category.id));
  const preselected = (preselect ?? "")
    .split(",")
    .map((part) => Number(part))
    .filter((id) => Number.isInteger(id) && id > 0);
  return (
    <div className="space-y-6">
      <Card title="Allocate assets" id="allocate">
        <div className="px-5 py-4">
          {items.length === 0 ? (
            <EmptyState title="Nothing in stock" body="Only available or reserved assets can be allocated. Pass new or returned assets in the Inspection queue first." action={<Link href={`${BASE}?tab=inspect`} className="btn-secondary btn-compact">Open the inspection queue</Link>} />
          ) : (
            <AllocateForm
              assets={items.map((item) => ({ id: item.id, assetTag: item.assetTag, name: item.name, categoryName: item.categoryName, isAccessory: accessory.has(item.categoryId), status: item.status, locationName: item.locationName, serialNo: item.serialNo }))}
              more={more}
              people={people}
              departmentOf={departmentOf}
              departments={departments}
              locations={locations}
              preselected={preselected}
              today={todayIndia()}
            />
          )}
        </div>
      </Card>
      <Card title="Recently issued" id="recent-handovers">
        {recent.length === 0 ? (
          <p className="px-5 py-4 text-label text-ink-muted">No handovers yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {recent.map((handover) => (
              <li key={handover.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-label">
                <span className="min-w-0">
                  <span className="font-medium">{handover.handoverNo}</span> · {handover.person} · {handover.assets} asset{handover.assets === 1 ? "" : "s"} · <RelativeTime at={handover.at} />
                </span>
                <span className="flex items-center gap-3">
                  {handover.acknowledgedAt ? <Badge tone="success">Acknowledged</Badge> : <Badge tone="warning">Not acknowledged</Badge>}
                  <a href={`/api/it-assets/handover/${handover.id}`} target="_blank" rel="noopener" className="link">
                    PDF
                  </a>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

async function TransferTab({ actor, assetId, q }: { actor: Actor; assetId: number | null; q: string }) {
  const [asset, found, transfers, people, departments, locations] = await Promise.all([
    assetId ? getAsset(assetId) : Promise.resolve(null),
    q ? assetsInStatuses(["ALLOCATED", "AVAILABLE", "RESERVED"], actor, { q, limit: 30 }) : Promise.resolve(null),
    listTransfers({}, 50),
    peopleOptions(),
    activeDepartments(),
    activeLocations(),
  ]);
  const transferable = asset && !asset.isDraft && ["ALLOCATED", "AVAILABLE", "RESERVED"].includes(asset.status);
  return (
    <div className="space-y-6">
      <Card title="Transfer an asset" id="transfer">
        <div className="space-y-4 px-5 py-4">
          <form method="get" action={BASE} className="flex flex-wrap items-end gap-2" role="search" aria-label="Find the asset to transfer">
            <input type="hidden" name="tab" value="transfer" />
            <div className="min-w-0 flex-1">
              <label htmlFor="transfer-search" className="field-label">
                Find the asset
              </label>
              <input id="transfer-search" name="tq" type="search" defaultValue={q} className="field-input" placeholder="Asset ID, name, serial number or holder" />
            </div>
            <button type="submit" className="btn-secondary">
              Search
            </button>
          </form>
          {found &&
            (found.items.length === 0 ? (
              <p className="text-label text-ink-muted" role="status">
                No asset in use or in stock matches “{q}”.
              </p>
            ) : (
              <ul className="divide-y divide-line rounded-md border border-line" aria-label="Matching assets">
                {found.items.map((item) => (
                  <li key={item.id}>
                    <Link href={`${BASE}?tab=transfer&transfer=${item.id}`} className="flex min-h-11 items-center justify-between gap-3 px-3 py-2 hover:bg-surface-muted" aria-current={item.id === assetId ? "true" : undefined}>
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{label(item)}</span>
                        <span className="block truncate text-caption text-ink-muted">{[item.custodianName ?? "In stock", item.departmentName, item.locationName].filter(Boolean).join(" · ")}</span>
                      </span>
                      <AssetStatusBadge status={item.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            ))}
          {assetId && !asset && <p className="text-label text-danger-600" role="alert">Asset not found.</p>}
          {asset && !transferable && (
            <p className="text-label text-warning-600" role="alert">
              {label(asset)} is {asset.status.replace(/_/g, " ").toLowerCase()}: only an asset in use or in stock can be transferred.
            </p>
          )}
          {asset && transferable && (
            <div className="space-y-4 border-t border-line pt-4">
              <p className="font-semibold">
                <Link href={`/users/it-assets/${asset.id}`} className="link">
                  {label(asset)}
                </Link>
              </p>
              <TransferForm
                key={asset.id}
                asset={{ id: asset.id, label: label(asset), status: asset.status, holderId: asset.custodianUserId, holderName: asset.custodianName, departmentId: asset.departmentId, departmentName: asset.departmentName, locationId: asset.locationId, locationName: asset.locationName }}
                people={people}
                departments={departments}
                locations={locations}
              />
            </div>
          )}
        </div>
      </Card>
      <Card title="Transfers" id="transfers">
        {transfers.length === 0 ? (
          <p className="px-5 py-4 text-label text-ink-muted">No transfers yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-label" data-testid="transfer-list">
              <caption className="sr-only">Transfers, newest first</caption>
              <thead>
                <tr className="border-b border-line text-left text-ink-muted">
                  <th scope="col" className="px-5 py-2 font-medium">Transfer</th>
                  <th scope="col" className="px-3 py-2 font-medium">Asset</th>
                  <th scope="col" className="px-3 py-2 font-medium">From → to</th>
                  <th scope="col" className="px-3 py-2 font-medium">Approval</th>
                  <th scope="col" className="px-3 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {transfers.map((row) => {
                  const status = TRANSFER_STATUS[row.status] ?? { text: row.status, tone: "neutral" as const };
                  const moves = [
                    row.toUser ? `${row.fromUser ?? "Stock"} → ${row.toUser}` : null,
                    row.toDepartment ? `${row.fromDepartment ?? "—"} → ${row.toDepartment}` : null,
                    row.toLocation ? `${row.fromLocation ?? "—"} → ${row.toLocation}` : null,
                  ].filter(Boolean);
                  return (
                    <tr key={row.id} className="border-b border-line align-top last:border-0">
                      <td className="px-5 py-2">
                        <span className="font-medium">{row.transferNo}</span>
                        <span className="block text-caption text-ink-muted">{formatDate(row.createdAt)}{row.requestedBy ? ` · ${row.requestedBy}` : ""}</span>
                      </td>
                      <td className="px-3 py-2">
                        <Link href={`/users/it-assets/${row.assetId}`} className="link">
                          {row.assetTag ?? row.assetName}
                        </Link>
                      </td>
                      <td className="px-3 py-2">{moves.length ? moves.map((move) => <span key={move} className="block">{move}</span>) : "—"}</td>
                      <td className="px-3 py-2">
                        {row.requestId ? (
                          <Link href={`/users/requests/${row.requestId}`} className="link">
                            {row.requestNo}
                          </Link>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <Badge tone={status.tone}>{status.text}</Badge>
                        {row.failureReason && <span className="mt-1 block text-caption text-ink-muted">{row.failureReason}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

async function ReturnTab({ assetId, holderId }: { assetId: number | null; holderId: number | null }) {
  const holder = holderId ?? (assetId ? await holderOfAsset(assetId) : null);
  const [holders, held, person] = await Promise.all([holdersNow(), holder ? heldBy(holder) : Promise.resolve([]), holder ? userBasics(holder) : Promise.resolve(null)]);
  return (
    <Card title="Receive a return" id="return">
      <div className="space-y-5 px-5 py-4">
        {holders.length === 0 ? (
          <EmptyState title="Nobody holds an asset" body="Allocated assets appear here when their holder gives them back." />
        ) : (
          <HolderPicker holders={holders} holderId={holder} path={`${BASE}?tab=return`} />
        )}
        {assetId && !holder && <p className="text-label text-ink-muted" role="status">That asset isn’t allocated to anyone.</p>}
        {holder && person && (held.length === 0 ? (
          <p className="text-label text-ink-muted" role="status">{person.name} holds nothing now.</p>
        ) : (
          <ReturnForm
            key={holder}
            preselected={assetId}
            held={held.map((row) => ({ assetId: row.assetId, label: label({ assetTag: row.assetTag, name: row.assetName }), categoryName: row.categoryName, status: row.status, since: formatDate(row.startAt), handover: row.handoverNo ? `${row.handoverNo}${row.acknowledgedAt ? "" : " (not acknowledged)"}` : null }))}
          />
        ))}
      </div>
    </Card>
  );
}

async function InspectTab({ focus }: { focus: number | null }) {
  const queue = await inspectionQueue();
  const ordered = focus ? [...queue.filter((item) => item.assetId === focus), ...queue.filter((item) => item.assetId !== focus)] : queue;
  return (
    <Card title={`Inspection queue (${queue.length})`} id="inspect">
      {ordered.length === 0 ? (
        <div className="px-5 py-4">
          <EmptyState title="Nothing waiting for inspection" body="Returned, found, repaired and newly received assets appear here until IT checks them." />
        </div>
      ) : (
        <ul className="divide-y divide-line" data-testid="inspection-queue">
          {ordered.map((item) => (
            <li key={item.assetId} id={`inspect-${item.assetId}`} className={`space-y-3 px-5 py-4 ${item.assetId === focus ? "bg-primary-50" : ""}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <Link href={`/users/it-assets/${item.assetId}`} className="link font-medium">
                    {label({ assetTag: item.assetTag, name: item.assetName })}
                  </Link>
                  <p className="text-caption text-ink-muted">
                    {item.categoryName} · condition {CONDITION_LABEL[item.condition]?.toLowerCase() ?? item.condition} · waiting since {formatDate(item.since)}
                    {item.hasOpenAllocation ? " · still allocated (passes back to its holder)" : ""}
                  </p>
                  {item.why && <p className="text-label">{item.why}</p>}
                </div>
                <AssetStatusBadge status={item.status} />
              </div>
              <InspectForm assetId={item.assetId} label={label({ assetTag: item.assetTag, name: item.assetName })} condition={item.condition} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

async function StockTab() {
  const rows = await stockByCategory();
  const low = rows.filter((row) => row.level === "LOW" || row.level === "OUT");
  return (
    <div className="space-y-4">
      {low.length > 0 && (
        <p className="rounded-md border border-line bg-warning-50 px-4 py-3 text-label text-warning-600" role="status" data-testid="low-stock-alert">
          Low stock: {low.map((row) => `${row.categoryName} (${freeStock(row)} free, level ${row.lowStockLevel})`).join(", ")}.
        </p>
      )}
      <Card title="Stock by category" id="stock">
        {rows.length === 0 ? (
          <div className="px-5 py-4">
            <EmptyState title="No categories" body="Add asset categories in Masters first." />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-label" data-testid="stock-table">
              <caption className="sr-only">Stock by category: free stock is available plus received (not yet inspected); reserved items are spoken for.</caption>
              <thead>
                <tr className="border-b border-line text-left text-ink-muted">
                  <th scope="col" className="px-5 py-2 font-medium">Category</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Available</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Received</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Reserved</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">In use</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">Low-stock level</th>
                  <th scope="col" className="px-3 py-2 font-medium">Stock</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.categoryId} className={`border-b border-line last:border-0 ${row.level === "LOW" || row.level === "OUT" ? "bg-warning-50" : ""}`}>
                    <th scope="row" className="px-5 py-2 text-left font-medium">
                      {row.categoryName}
                      {row.isConsumable && <span className="ml-2 text-caption font-normal text-ink-muted">consumable</span>}
                      {row.isAccessory && <span className="ml-2 text-caption font-normal text-ink-muted">accessory</span>}
                    </th>
                    <td className="px-3 py-2 text-right tabular-nums">{row.available}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{row.received}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{row.reserved}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{row.allocated}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{row.lowStockLevel ?? "—"}</td>
                    <td className="px-3 py-2">
                      {row.level === "OUT" ? <Badge tone="danger">Out of stock</Badge> : row.level === "LOW" ? <Badge tone="warning">Low</Badge> : row.level === "OK" ? <Badge tone="success">OK</Badge> : <span className="text-ink-muted">No level set</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
