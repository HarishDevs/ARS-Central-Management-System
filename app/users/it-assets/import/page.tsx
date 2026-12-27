import type { Metadata } from "next";
import { PageHeader } from "@/features/shell/PageHeader";
import { Badge, Breadcrumbs, EmptyState } from "@/features/ui/Display";
import { cellLabel } from "@/features/ui/ListPage";
import { OpsForm, Reveal } from "@/features/assets/ops/OpsForm";
import { ImportWizard } from "@/features/assets/ops/ImportWizard";
import { assetPage } from "@/server/assets/context";
import { can } from "@/server/assets/permissions";
import { listBatches } from "@/server/assets/import";
import { formatDateTime } from "@/lib/format/date";
import { previewImportAction, reverseBatchAction, runImportAction } from "@/app/users/it-assets/actions-ops";

export const metadata: Metadata = { title: "Import assets" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §13): the Excel import centre and the batches imported so far.
const STATUS: Record<string, { label: string; tone: "success" | "warning" | "neutral" }> = { IMPORTED: { label: "Imported", tone: "success" }, PARTLY_REVERSED: { label: "Partly reversed", tone: "warning" }, REVERSED: { label: "Reversed", tone: "neutral" } };

export default async function Page() {
  const { actor } = await assetPage("import");
  const batches = await listBatches(actor);
  return (
    <div className="space-y-4">
      <Breadcrumbs items={[{ href: "/users/it-assets", label: "IT Assets" }, { label: "Import" }]} />
      <PageHeader title="Import assets from Excel" description="Bring existing assets into the register. Rows with problems are never imported: they are listed with the reason, and you can download them to correct.">
        <a href="/api/it-assets/import?type=template" className="btn-secondary btn-compact" data-testid="import-template">
          Download template
        </a>
      </PageHeader>
      <ul className="card list-disc space-y-1 px-4 py-3 pl-8 text-label text-ink-muted">
        <li>A row with an existing Asset ID updates that asset (its Asset ID never changes). A new Asset ID is kept only if it follows the Asset ID format and is unused.</li>
        <li>An employee is matched by user ID or email, a location by its code. When either isn&apos;t found, the asset is imported without assignment and marked for verification.</li>
        <li>{can(actor, "view_financial") ? "Cost, depreciation start and opening accumulated depreciation (with its as-of date) can be imported for assets already in use." : "Financial columns are not offered: you don't have the financial view."}</li>
      </ul>
      <ImportWizard preview={previewImportAction} run={runImportAction} />
      <section className="space-y-2" aria-labelledby="batches-h">
        <h2 id="batches-h" className="text-body font-semibold">
          Imported batches
        </h2>
        {batches.length === 0 ? (
          <EmptyState title="No imports yet" />
        ) : (
          <div className="card overflow-x-auto">
            <table className="data-table" data-testid="import-batches">
              <caption className="sr-only">Imported batches</caption>
              <thead>
                <tr>
                  <th scope="col">Batch</th>
                  <th scope="col">File</th>
                  <th scope="col">Rows</th>
                  <th scope="col">By</th>
                  <th scope="col">Status</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {batches.map((batch) => (
                  <tr key={batch.id}>
                    <td data-card-title {...cellLabel("Batch")} className="font-mono whitespace-nowrap">
                      {batch.batchNo}
                    </td>
                    <td {...cellLabel("File")}>{batch.fileName}</td>
                    <td {...cellLabel("Rows")}>
                      {batch.rowsImported} of {batch.rowsTotal} imported{batch.rowsFlagged ? ` · ${batch.rowsFlagged} for verification` : ""} · {batch.liveAssets} in the register
                    </td>
                    <td {...cellLabel("By")}>
                      {batch.createdByName ?? "—"}
                      <span className="block text-caption text-ink-muted">{formatDateTime(batch.createdAt)}</span>
                    </td>
                    <td {...cellLabel("Status")}>
                      <Badge tone={STATUS[batch.status]?.tone ?? "neutral"}>{STATUS[batch.status]?.label ?? batch.status}</Badge>
                      {batch.reverseReason && <span className="block text-caption text-ink-muted">{batch.reverseReason}</span>}
                    </td>
                    <td {...cellLabel("Actions")}>
                      <div className="flex flex-col items-start gap-2">
                        <a href={`/api/it-assets/import?type=report&batch=${batch.id}`} className="link text-label">
                          Error report
                        </a>
                        {batch.status !== "REVERSED" && batch.liveAssets > 0 && (
                          <Reveal label="Reverse batch">
                            <OpsForm
                              action={reverseBatchAction}
                              submitLabel="Reverse"
                              danger
                              columns={1}
                              confirm="Assets of this batch that nothing has happened to since are removed from the register. Assets used since (allocated, moved, repaired, depreciated, audited) stay and are listed."
                              confirmTitle="Reverse this batch?"
                              fields={[
                                { kind: "hidden", name: "batchId", value: String(batch.id) },
                                { kind: "textarea", name: "reason", label: "Why", maxLength: 500 },
                              ]}
                            />
                          </Reveal>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
