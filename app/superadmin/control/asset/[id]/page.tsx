import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireArea } from "@/server/authorization/guards";
import { PageHeader } from "@/features/shell/PageHeader";
import { BackLink } from "@/features/ui/BackLink";
import { Badge } from "@/features/ui/Display";
import { SafeText } from "@/features/ui/SafeText";
import { ControlActionForm } from "@/features/superadmin/ControlForms";
import { AssetStatusBadge } from "@/features/assets/AssetParts";
import { formatDate } from "@/lib/format/date";
import { formatIndiaTime } from "@/server/notifications/security-messages";
import { ASSET_REASON_MIN, ASSET_STATUSES, KEEPS_ALLOCATION, STATUS_LABEL, loadAssetForControl } from "@/server/assets/override";

export const metadata: Metadata = { title: "Control panel: asset" };
export const dynamic = "force-dynamic";

const REQUEST_KIND: Record<string, string> = { TRANSFER: "Transfer", RETIRE: "Retirement", WRITE_OFF: "Write-off", DISPOSE: "Disposal" };

// v1.128.0 (owner: "Super Admin full control"): one asset in Super Admin →
// Control. Key facts, a link to its IT Assets page, and the overrides the
// normal screens don't allow: force any status (reason required) and archive /
// un-archive. The Asset ID is never changed (spec §6).
export default async function AssetControlPage({ params }: { params: Promise<{ id: string }> }) {
  const { user } = await requireArea("superadmin");
  const { id: raw } = await params;
  const id = /^\d{1,12}$/.test(raw) ? Number(raw) : 0;
  const item = await loadAssetForControl(id, user);
  if (!item) notFound();
  const hidden = { id: item.id, version: item.rowVersion };
  const title = item.assetTag ?? `Draft #${item.id}`;
  const keeps = KEEPS_ALLOCATION.map((status) => STATUS_LABEL[status].toLowerCase()).join(" or ");
  const reasonPlaceholder = `Why? (at least ${ASSET_REASON_MIN} characters; kept in the asset's history and the audit log)`;
  return (
    <>
      <BackLink fallback="/superadmin/control/asset" label="IT Assets control" />
      <PageHeader title={`${title} · ${item.name}`} description="Super Admin control of one asset. Each change needs a reason and shows in the asset's history as changed by Super Admin." />
      <div className="space-y-6">
        <section className="card px-5 py-4" aria-labelledby="facts-heading">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <h2 id="facts-heading" className="font-semibold">
              Key facts
            </h2>
            <AssetStatusBadge status={item.status} draft={item.isDraft} />
            {item.archivedAt && <Badge tone="neutral">Archived</Badge>}
            <Link href={`/users/it-assets/${item.id}`} className="link ml-auto text-label">
              Open in IT Assets
            </Link>
          </div>
          <dl className="grid gap-x-6 gap-y-2 text-label sm:grid-cols-2">
            <div>
              <dt className="text-caption text-ink-muted">Asset ID</dt>
              <dd className="font-mono">{item.assetTag ?? "Not given yet (draft)"}</dd>
            </div>
            <div>
              <dt className="text-caption text-ink-muted">Name</dt>
              <dd>
                <SafeText text={item.name} />
              </dd>
            </div>
            <div>
              <dt className="text-caption text-ink-muted">Category</dt>
              <dd>{item.categoryName}</dd>
            </div>
            <div>
              <dt className="text-caption text-ink-muted">Serial number</dt>
              <dd>{item.serialNo ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-caption text-ink-muted">Held by</dt>
              <dd>{item.openAllocation ? `${item.openAllocation.userName} (since ${formatIndiaTime(item.openAllocation.since)}${item.openAllocation.expectedReturnOn ? `, return by ${formatDate(item.openAllocation.expectedReturnOn)}` : ""})` : "Nobody"}</dd>
            </div>
            <div>
              <dt className="text-caption text-ink-muted">Department · location</dt>
              <dd>{[item.departmentName, item.locationName].filter(Boolean).join(" · ") || "—"}</dd>
            </div>
            <div>
              <dt className="text-caption text-ink-muted">Warranty ends</dt>
              <dd>{item.warrantyEnd ? formatDate(item.warrantyEnd) : "—"}</dd>
            </div>
            <div>
              <dt className="text-caption text-ink-muted">Added</dt>
              <dd>{formatIndiaTime(item.createdAt)}</dd>
            </div>
          </dl>
          <p className="mt-3 text-caption text-ink-muted" data-testid="asset-id-note">
            The Asset ID never changes, not even from here (it is on the printed QR label and in every record). If the details are wrong, edit them in IT Assets.
          </p>
          {item.openRequests.length > 0 && (
            <p className="mt-2 text-caption text-ink-muted">
              Waiting for approval:{" "}
              {item.openRequests.map((request, index) => (
                <span key={request.requestId}>
                  {index > 0 && ", "}
                  <Link href={`/superadmin/control/request/${request.requestId}`} className="link">
                    {REQUEST_KIND[request.kind] ?? request.kind} {request.requestNo}
                  </Link>
                </span>
              ))}
              . Change those under Approvals; the asset follows when the request finishes.
            </p>
          )}
        </section>

        <section className="card space-y-3 px-5 py-4" aria-labelledby="status-heading">
          <h2 id="status-heading" className="font-semibold">
            Force the status
          </h2>
          {item.isDraft ? (
            <p className="text-label text-ink-muted">A draft has no status yet: submit it in IT Assets first.</p>
          ) : item.archivedAt ? (
            <p className="text-label text-ink-muted">It is archived (read-only). Un-archive it first.</p>
          ) : (
            <ControlActionForm
              kind="assetStatus"
              hidden={hidden}
              label="Force status"
              title="Set the status directly"
              note={`Skips the normal workflow (handover, inspection, approval). Any status except ${keeps} closes the holder's allocation. Open repairs and approval requests are not changed.`}
              submitLabel="Set status"
              danger
              reasonMin={ASSET_REASON_MIN}
              reasonPlaceholder={reasonPlaceholder}
              testId="asset-force-status"
            >
              <div>
                <label htmlFor="asset-force-status-to" className="field-label">
                  New status
                </label>
                <select id="asset-force-status-to" name="status" required defaultValue="" className="field-input">
                  <option value="" disabled>
                    Choose a status
                  </option>
                  {ASSET_STATUSES.filter((status) => status !== item.status).map((status) => (
                    <option key={status} value={status}>
                      {STATUS_LABEL[status]}
                    </option>
                  ))}
                </select>
              </div>
              <p className="text-caption text-ink-muted" data-confirm-line="">
                Now: {STATUS_LABEL[item.status]}
                {item.openAllocation ? `, held by ${item.openAllocation.userName}` : ""}.
              </p>
            </ControlActionForm>
          )}
        </section>

        <section className="card space-y-3 px-5 py-4" aria-labelledby="archive-heading">
          <h2 id="archive-heading" className="font-semibold">
            Archive
          </h2>
          {item.archivedAt ? (
            <ControlActionForm kind="assetArchive" hidden={{ id: item.id, mode: "unarchive" }} label="Un-archive" title="Un-archive (it can be changed again)" submitLabel="Un-archive" reasonMin={ASSET_REASON_MIN} reasonPlaceholder={reasonPlaceholder} testId="asset-unarchive" />
          ) : !item.isDraft && (item.status === "RETIRED" || item.status === "DISPOSED") ? (
            <ControlActionForm kind="assetArchive" hidden={{ id: item.id, mode: "archive" }} label="Archive" title="Archive: read-only here, its history is kept" submitLabel="Archive" reasonMin={ASSET_REASON_MIN} reasonPlaceholder={reasonPlaceholder} testId="asset-archive" />
          ) : (
            <p className="text-label text-ink-muted">Archive is for retired or disposed assets. Assets are never deleted (a draft can be discarded in IT Assets).</p>
          )}
        </section>

        {item.recentOverrides.length > 0 && (
          <section className="card px-5 py-4" aria-labelledby="overrides-heading">
            <h2 id="overrides-heading" className="mb-2 font-semibold">
              Earlier Super Admin changes
            </h2>
            <ul className="space-y-1 text-label">
              {item.recentOverrides.map((event, index) => (
                <li key={index}>
                  <span className="text-ink-muted">{formatIndiaTime(event.at)}</span> · {event.actorName ?? "Someone"}: <SafeText text={event.summary} />
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </>
  );
}
