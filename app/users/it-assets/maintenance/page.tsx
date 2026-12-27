import type { Metadata } from "next";
import Link from "next/link";
import { ListPage, cellLabel } from "@/features/ui/ListPage";
import { Badge, EmptyState } from "@/features/ui/Display";
import { inr, Withheld } from "@/features/assets/AssetParts";
import { assetPage } from "@/server/assets/context";
import { can } from "@/server/assets/permissions";
import { listMaintenance, type MaintenanceFilter } from "@/server/assets/maintenance";
import { vendorOptions } from "@/server/assets/vendors";
import { MAINTENANCE_KIND_LABEL, MAINTENANCE_KINDS, MAINTENANCE_STATUS_LABEL, type MaintenanceKind } from "@/features/assets/ops/rules";
import { formatDate } from "@/lib/format/date";

export const metadata: Metadata = { title: "Maintenance" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §11, module 13): repairs, preventive maintenance,
// inspections and upgrades. IT Assets staff see every record; anyone else
// sees only the problems they reported. Costs only for financial viewers.
const STATES = [
  ["open", "Open"],
  ["overdue", "Overdue"],
  ["closed", "Closed"],
  ["all", "All"],
] as const;
const TONE: Record<string, "neutral" | "info" | "warning" | "success"> = { OPEN: "warning", IN_PROGRESS: "info", CLOSED: "success", CANCELLED: "neutral" };

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { actor } = await assetPage();
  const params = await searchParams;
  const state = (STATES.find(([key]) => key === params.state)?.[0] ?? "open") as MaintenanceFilter["state"];
  const kind = params.kind && (MAINTENANCE_KINDS as readonly string[]).includes(params.kind) ? (params.kind as MaintenanceKind) : undefined;
  const vendorId = params.vendor && /^\d{1,10}$/.test(params.vendor) ? Number(params.vendor) : null;
  const staff = can(actor, "view_all");
  const [rows, vendors] = await Promise.all([listMaintenance({ state, kind, vendorId, q: params.q?.slice(0, 80) }, actor), staff ? vendorOptions() : Promise.resolve([])]);
  const money = can(actor, "view_financial");
  const href = (over: Record<string, string | undefined>) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries({ state, kind, vendor: vendorId ? String(vendorId) : undefined, q: params.q, ...over })) if (value) next.set(key, value);
    return `/users/it-assets/maintenance?${next.toString()}`;
  };
  return (
    <ListPage
      title="Maintenance"
      description={staff ? "Repairs, preventive maintenance, inspections and upgrades. Open a record from an asset's page, or here with its Asset ID." : "Problems you reported on your assets. IT Assets staff take them from here."}
      meta={`${rows.length} record${rows.length === 1 ? "" : "s"}`}
      action={
        can(actor, "maintenance") ? (
          <Link href="/users/it-assets/maintenance/new" className="btn-primary btn-compact" data-testid="new-maintenance">
            New record
          </Link>
        ) : undefined
      }
      toolbar={
        <div className="mb-3 space-y-2">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="State">
            {STATES.map(([key, label]) => (
              <Link key={key} href={href({ state: key })} aria-current={state === key ? "page" : undefined} className={`rounded-full border px-3 py-1 text-label ${state === key ? "border-primary-600 bg-primary-50 text-primary-700" : "border-line text-ink-muted hover:bg-surface-muted"}`}>
                {label}
              </Link>
            ))}
          </div>
          {staff && (
            <form className="flex flex-wrap items-end gap-2" action="/users/it-assets/maintenance">
              <input type="hidden" name="state" value={state} />
              <label className="text-label">
                <span className="field-label">Kind</span>
                <select name="kind" defaultValue={kind ?? ""} className="field-input">
                  <option value="">Any kind</option>
                  {MAINTENANCE_KINDS.map((value) => (
                    <option key={value} value={value}>
                      {MAINTENANCE_KIND_LABEL[value]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-label">
                <span className="field-label">Vendor</span>
                <select name="vendor" defaultValue={vendorId ? String(vendorId) : ""} className="field-input">
                  <option value="">Any vendor</option>
                  {vendors.map((vendor) => (
                    <option key={vendor.id} value={vendor.id}>
                      {vendor.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-label">
                <span className="field-label">Search</span>
                <input name="q" defaultValue={params.q ?? ""} placeholder="Asset ID, number, complaint" className="field-input" maxLength={80} />
              </label>
              <button type="submit" className="btn-secondary btn-compact">
                Show
              </button>
            </form>
          )}
        </div>
      }
    >
      {rows.length === 0 ? (
        <EmptyState title="Nothing here" body={staff ? "No maintenance records match. Change the filter, or open a record from an asset." : "You haven't reported a problem. Open your asset from My assets and choose Report a problem."} />
      ) : (
        <div className="card overflow-x-auto">
          <table className="data-table" data-testid="maintenance-list">
            <caption className="sr-only">Maintenance records</caption>
            <thead>
              <tr>
                <th scope="col">Record</th>
                <th scope="col">Asset</th>
                <th scope="col">Kind</th>
                <th scope="col">Complaint</th>
                <th scope="col">Vendor / technician</th>
                <th scope="col">Due</th>
                <th scope="col">Ticket</th>
                {money && <th scope="col" className="text-right">Cost</th>}
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td data-card-title {...cellLabel("Record")}>
                    <Link href={`/users/it-assets/maintenance/${row.id}`} className="link font-mono whitespace-nowrap">
                      {row.maintNo}
                    </Link>
                  </td>
                  <td {...cellLabel("Asset")}>
                    <span className="font-mono">{row.assetTag}</span> <span className="text-ink-muted">{row.assetName}</span>
                  </td>
                  <td {...cellLabel("Kind")}>{MAINTENANCE_KIND_LABEL[row.kind as MaintenanceKind] ?? row.kind}</td>
                  <td {...cellLabel("Complaint")} className="max-w-xs truncate" title={row.complaint}>
                    {row.complaint}
                  </td>
                  <td {...cellLabel("Vendor / technician")}>{[row.vendorName, row.technician].filter(Boolean).join(" · ") || "—"}</td>
                  <td {...cellLabel("Due")} className="whitespace-nowrap">
                    {row.dueOn ? formatDate(row.dueOn) : "—"}
                  </td>
                  <td {...cellLabel("Ticket")}>{row.ticketNo ?? "—"}</td>
                  {money && (
                    <td {...cellLabel("Cost")} className="text-right tabular-nums">
                      {row.cost === null ? <Withheld /> : inr(row.cost)}
                    </td>
                  )}
                  <td {...cellLabel("Status")}>
                    <span className="flex flex-wrap gap-1">
                      <Badge tone={TONE[row.status] ?? "neutral"}>{MAINTENANCE_STATUS_LABEL[row.status] ?? row.status}</Badge>
                      {row.overdue && <Badge tone="danger">Overdue</Badge>}
                      {row.underWarranty && <Badge tone="info">Warranty</Badge>}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </ListPage>
  );
}
