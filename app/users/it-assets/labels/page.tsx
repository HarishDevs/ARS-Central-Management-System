import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/features/shell/PageHeader";
import { Breadcrumbs, Card, EmptyState } from "@/features/ui/Display";
import { formatDate } from "@/lib/format/date";
import { assetPage } from "@/server/assets/context";
import { listCategories } from "@/lib/db/repositories/assets.repository";
import { activeLocations } from "@/server/assets/movements-read";
import { labelAssets, MAX_LABELS, parseIds } from "@/server/assets/labels";
import { ASSET_STATUSES, STATUS_LABEL, isStatus } from "@/server/assets/lifecycle";
import { AssetQr } from "@/features/assets/qr/AssetQr";
import { LabelActions } from "@/features/assets/qr/LabelActions";

export const metadata: Metadata = { title: "QR labels" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §9, module 11): a printable A4 sheet of QR labels (3 × 8),
// for ?ids=1,2,3 (from the register) or a filter (category, location,
// status). Each label: the QR (the asset's own address, nothing else), the
// Asset ID, a short name and "Property of ARS".
const PRINT_CSS = `
.label-sheet { display: grid; grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr)); gap: 0.5rem; }
.asset-label { display: flex; align-items: center; gap: 0.5rem; border: 1px dashed var(--color-border-default, #c2cfde); border-radius: 0.375rem; padding: 0.5rem; background: #fff; color: #000; break-inside: avoid; overflow: hidden; }
.asset-label svg { width: 24mm; height: 24mm; flex-shrink: 0; }
@media print {
  @page { size: A4; margin: 8mm; }
  html:has(.label-sheet) :is(header, aside, nav, .print\\:hidden) { display: none !important; }
  html:has(.label-sheet) body, html:has(.label-sheet) main { background: #fff !important; padding: 0 !important; margin: 0 !important; }
  .label-sheet { grid-template-columns: repeat(3, 1fr); gap: 0; width: 194mm; }
  .asset-label { height: 35.1mm; border: 0.2mm dashed #bbb; border-radius: 0; padding: 2mm; }
  .asset-label:nth-child(24n) { break-after: page; }
}`;

const idOf = (value: string | undefined) => (value && /^\d{1,10}$/.test(value) ? Number(value) : null);

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { actor } = await assetPage("register");
  const params = await searchParams;
  const ids = parseIds(params.ids);
  const categoryId = idOf(params.category);
  const locationId = idOf(params.location);
  const status = params.status && isStatus(params.status) ? params.status : null;
  const chosen = ids.length > 0 || categoryId !== null || locationId !== null || status !== null;
  const [categories, locations, result] = await Promise.all([listCategories(), activeLocations(), chosen ? labelAssets({ ids, categoryId, locationId, status }, actor) : Promise.resolve({ items: [], total: 0 })]);
  const items = result.items;
  return (
    <>
      <style>{PRINT_CSS}</style>
      <div className="print:hidden">
        <Breadcrumbs items={[{ href: "/users/it-assets", label: "IT Assets" }, { label: "QR labels" }]} />
        <PageHeader title="QR labels" description="Print QR labels for assets: choose assets in the register (Print labels) or filter here. Each QR opens the asset for people allowed to see it.">
          {items.length > 0 && <LabelActions ids={items.map((item) => item.id)} />}
        </PageHeader>
        <Card title="Which assets" id="label-filter" className="mb-6">
          <form method="get" className="grid gap-4 px-5 py-4 sm:grid-cols-2 lg:grid-cols-4" aria-label="Choose labels">
            {ids.length > 0 && <input type="hidden" name="ids" value={ids.join(",")} />}
            <div>
              <label htmlFor="label-category" className="field-label">
                Category
              </label>
              <select id="label-category" name="category" defaultValue={categoryId ?? ""} className="field-input">
                <option value="">Any</option>
                {categories
                  .filter((category) => category.active)
                  .map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label htmlFor="label-location" className="field-label">
                Location
              </label>
              <select id="label-location" name="location" defaultValue={locationId ?? ""} className="field-input">
                <option value="">Any</option>
                {locations.map((location) => (
                  <option key={location.id} value={location.id}>
                    {location.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="label-status" className="field-label">
                Status
              </label>
              <select id="label-status" name="status" defaultValue={status ?? ""} className="field-input">
                <option value="">Any (not disposed)</option>
                {ASSET_STATUSES.filter((value) => value !== "DISPOSED").map((value) => (
                  <option key={value} value={value}>
                    {STATUS_LABEL[value]}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-end gap-2">
              <button type="submit" className="btn-secondary">
                Show labels
              </button>
              {ids.length > 0 && (
                <Link href="/users/it-assets/labels" className="link text-label">
                  Clear the chosen assets
                </Link>
              )}
            </div>
          </form>
        </Card>
        {chosen && (
          <p className="mb-3 text-label text-ink-muted" role="status">
            {result.total === 0 ? "No registered asset matches." : `${items.length} label${items.length === 1 ? "" : "s"}${result.total > items.length ? ` (the first ${MAX_LABELS} of ${result.total}; narrow the filter for the rest)` : ""} · ${Math.ceil(items.length / 24)} A4 sheet${Math.ceil(items.length / 24) === 1 ? "" : "s"} of 24.`}
          </p>
        )}
      </div>
      {!chosen ? (
        <EmptyState title="Choose the assets" body="Pick a category, location or status above, or tick assets in the register and choose Print labels." />
      ) : items.length > 0 ? (
        <div className="label-sheet" data-testid="label-sheet">
          {items.map((item) => (
            <div key={item.id} className="asset-label" data-testid="asset-label">
              <AssetQr text={item.qr} label={`QR code of ${item.assetTag}`} />
              <div className="min-w-0">
                <p className="truncate font-bold tracking-tight">{item.assetTag}</p>
                <p className="line-clamp-2 text-caption">{item.name}</p>
                <p className="mt-1 text-caption">Property of ARS · IT</p>
                {item.lastPrintedAt && <p className="text-caption text-ink-muted print:hidden">Printed {formatDate(item.lastPrintedAt)}</p>}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}
