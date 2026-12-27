import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/features/shell/PageHeader";
import { Badge, Breadcrumbs, Card, EmptyState } from "@/features/ui/Display";
import { cellLabel } from "@/features/ui/ListPage";
import { Withheld, inr } from "@/features/assets/AssetParts";
import { CompleteDisposalForm, DisposeForm, RetireForm } from "@/features/assets/finance/DisposalForms";
import { assetPage } from "@/server/assets/context";
import { todayIndia } from "@/server/assets/core";
import { can } from "@/server/assets/permissions";
import { eligibleAssets, listRetireDispose } from "@/server/assets/reports";
import { getAsset } from "@/lib/db/repositories/assets.repository";
import { formatDate, formatDateTime } from "@/lib/format/date";

export const metadata: Metadata = { title: "Retire & dispose" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §7, §20, module 20): retirement, write-off and disposal,
// each approved in the approval engine. An approved disposal is completed
// here with the final value, date and the data-wipe confirmation; the book
// value at disposal and the gain or loss are shown to financial viewers only
// (removed on the server for everyone else).
const TONE: Record<string, "neutral" | "warning" | "success" | "danger" | "info"> = { PENDING_APPROVAL: "warning", APPROVED: "info", COMPLETED: "success", REJECTED: "danger", CANCELLED: "neutral", FAILED: "danger" };
const words = (value: string) => value.charAt(0) + value.slice(1).toLowerCase().replace(/_/g, " ");

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { actor } = await assetPage("view_all");
  const query = await searchParams;
  const financial = can(actor, "view_financial");
  const retire = can(actor, "retire");
  const dispose = can(actor, "dispose");
  const [lists, retireChoices, writeOffChoices, disposeChoices, preselected] = await Promise.all([
    listRetireDispose(actor),
    retire ? eligibleAssets("RETIRE") : Promise.resolve([]),
    retire ? eligibleAssets("WRITE_OFF") : Promise.resolve([]),
    dispose ? eligibleAssets("DISPOSE") : Promise.resolve([]),
    query.asset && /^\d{1,10}$/.test(query.asset) ? getAsset(Number(query.asset)) : Promise.resolve(null),
  ]);
  const { retirements, disposals } = lists ?? { retirements: [], disposals: [] };
  const defaultTag = preselected && !preselected.isDraft ? (preselected.assetTag ?? "") : "";
  const today = todayIndia();
  const money = (value: string | null) => (financial ? inr(value) : <Withheld />);

  return (
    <>
      <Breadcrumbs items={[{ href: "/users/it-assets", label: "IT Assets" }, { label: "Retire & dispose" }]} />
      <PageHeader title="Retire & dispose" description="Retire an asset (or write off a missing one), then dispose of it. Each step is approved through the approval engine; the asset changes only once approved." />
      {(retire || dispose) && (
        <div className="mb-6 grid gap-4 lg:grid-cols-2">
          {retire && (
            <Card title="Retire or write off" bodyClassName="p-5">
              <RetireForm retireChoices={retireChoices} writeOffChoices={writeOffChoices} defaultTag={preselected && ["AVAILABLE", "DAMAGED", "MISSING"].includes(preselected.status) ? defaultTag : ""} />
            </Card>
          )}
          {dispose && (
            <Card title="Dispose of a retired asset" bodyClassName="p-5">
              {disposeChoices.length === 0 && !defaultTag ? <p className="mb-3 text-label text-ink-muted">No retired asset is waiting for disposal. An asset is retired (with approval) first.</p> : null}
              <DisposeForm choices={disposeChoices} defaultTag={preselected?.status === "RETIRED" ? defaultTag : ""} financial={financial} />
            </Card>
          )}
        </div>
      )}

      <section aria-labelledby="disposals-title" className="mb-8">
        <h2 id="disposals-title" className="mb-3 text-section">
          Disposals
        </h2>
        {disposals.length === 0 ? (
          <EmptyState title="No disposals yet" body="Disposals asked for appear here with their approval." />
        ) : (
          <div className="card table-cards overflow-x-auto">
            <table className="data-table" data-testid="disposal-list">
              <caption className="sr-only">Disposals</caption>
              <thead>
                <tr>
                  <th scope="col">Disposal</th>
                  <th scope="col">Asset</th>
                  <th scope="col">Method</th>
                  <th scope="col">Status</th>
                  <th scope="col">Approval</th>
                  <th scope="col" className="text-right">
                    Expected
                  </th>
                  <th scope="col" className="text-right">
                    Final
                  </th>
                  <th scope="col" className="text-right">
                    Book value
                  </th>
                  <th scope="col" className="text-right">
                    Gain / loss
                  </th>
                  <th scope="col">Complete</th>
                </tr>
              </thead>
              <tbody>
                {disposals.map((row) => (
                  <tr key={row.id} data-testid={`disposal-${row.disposalNo}`}>
                    <td data-card-title {...cellLabel("Disposal")}>
                      <span className="font-mono">{row.disposalNo}</span>
                      <span className="block text-caption text-ink-muted">
                        {formatDate(row.createdAt)}, {row.requestedByName ?? "—"}
                      </span>
                    </td>
                    <td {...cellLabel("Asset")}>
                      <Link href={`/users/it-assets/${row.assetId}`} className="link font-mono">
                        {row.assetTag}
                      </Link>
                      <span className="block text-caption text-ink-muted">{row.assetName}</span>
                    </td>
                    <td {...cellLabel("Method")}>
                      {words(row.method)}
                      {row.buyer && <span className="block text-caption text-ink-muted">{row.buyer}</span>}
                    </td>
                    <td {...cellLabel("Status")}>
                      <Badge tone={TONE[row.status] ?? "neutral"}>{words(row.status)}</Badge>
                      {row.completedAt && <span className="block text-caption text-ink-muted">{formatDateTime(row.completedAt)}</span>}
                    </td>
                    <td {...cellLabel("Approval")}>
                      {row.requestId ? (
                        <Link href={`/users/requests/${row.requestId}`} className="link">
                          {row.requestNo ?? "Open"}
                        </Link>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td {...cellLabel("Expected")} className="whitespace-nowrap text-right tabular-nums">
                      {money(row.proposedValue)}
                    </td>
                    <td {...cellLabel("Final")} className="whitespace-nowrap text-right tabular-nums">
                      {money(row.finalValue)}
                    </td>
                    <td {...cellLabel("Book value")} className="whitespace-nowrap text-right tabular-nums">
                      {money(row.nbvAtDisposal)}
                    </td>
                    <td {...cellLabel("Gain / loss")} className="whitespace-nowrap text-right tabular-nums" data-testid={`gain-${row.disposalNo}`}>
                      {money(row.gainLoss)}
                    </td>
                    <td {...cellLabel("Complete")} className="min-w-[16rem]">
                      {row.status === "APPROVED" && dispose ? <CompleteDisposalForm disposalId={row.id} disposalNo={row.disposalNo} today={today} /> : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="retirements-title">
        <h2 id="retirements-title" className="mb-3 text-section">
          Retirements and write-offs
        </h2>
        {retirements.length === 0 ? (
          <EmptyState title="No retirements yet" body="Retirements and write-offs asked for appear here with their approval." />
        ) : (
          <div className="card table-cards overflow-x-auto">
            <table className="data-table" data-testid="retirement-list">
              <caption className="sr-only">Retirements and write-offs</caption>
              <thead>
                <tr>
                  <th scope="col">Number</th>
                  <th scope="col">Asset</th>
                  <th scope="col">Kind</th>
                  <th scope="col">Reason</th>
                  <th scope="col">Status</th>
                  <th scope="col">Approval</th>
                </tr>
              </thead>
              <tbody>
                {retirements.map((row) => (
                  <tr key={row.id} data-testid={`retirement-${row.retireNo}`}>
                    <td data-card-title {...cellLabel("Number")}>
                      <span className="font-mono">{row.retireNo}</span>
                      <span className="block text-caption text-ink-muted">
                        {formatDate(row.createdAt)}, {row.requestedByName ?? "—"}
                      </span>
                    </td>
                    <td {...cellLabel("Asset")}>
                      <Link href={`/users/it-assets/${row.assetId}`} className="link font-mono">
                        {row.assetTag}
                      </Link>
                      <span className="block text-caption text-ink-muted">{row.assetName}</span>
                    </td>
                    <td {...cellLabel("Kind")}>{row.kind === "WRITE_OFF" ? "Write-off" : "Retirement"}</td>
                    <td {...cellLabel("Reason")}>{row.reason}</td>
                    <td {...cellLabel("Status")}>
                      <Badge tone={TONE[row.status] ?? "neutral"}>{words(row.status)}</Badge>
                      {row.failureReason && <span className="block text-caption text-danger-600">{row.failureReason}</span>}
                    </td>
                    <td {...cellLabel("Approval")}>
                      {row.requestId ? (
                        <Link href={`/users/requests/${row.requestId}`} className="link">
                          {row.requestNo ?? "Open"}
                        </Link>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
