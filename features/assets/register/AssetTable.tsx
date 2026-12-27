import Link from "next/link";
import { SortTh } from "@/features/ui/SortTh";
import { RowSelectBox, SelectAllBox } from "@/features/ui/BulkSelect";
import { AssetStatusBadge, CONDITION_LABEL, inr } from "@/features/assets/AssetParts";
import { formatDate } from "@/lib/format/date";
import { nextDir, sortHref, type ColumnSort } from "@/server/lists/sorting";
import type { AssetListItem } from "@/lib/db/repositories/assets.repository";

// v1.128.0: the asset list of the register, My assets and My team's assets.
// Rows arrive already redacted by the server (a withheld value is null).
export const ASSET_COLUMNS = {
  tag: "Asset ID",
  name: "Name",
  category: "Category",
  status: "Status",
  holder: "Held by",
  department: "Department",
  location: "Location",
  warranty: "Warranty ends",
  purchased: "Purchased",
} as const;
export type AssetColumn = keyof typeof ASSET_COLUMNS;

export function AssetTable({
  items,
  caption,
  columns = Object.keys(ASSET_COLUMNS) as AssetColumn[],
  sort = null,
  selectForm = null,
  bookValue = false,
  today,
  testId = "asset-table",
}: {
  items: readonly AssetListItem[];
  caption: string;
  columns?: AssetColumn[];
  sort?: { state: ColumnSort; path: string; query: Record<string, string> } | null;
  selectForm?: string | null;
  bookValue?: boolean;
  today: string;
  testId?: string;
}) {
  return (
    <div className="card table-cards overflow-x-auto">
      <table className="data-table" data-testid={testId}>
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {selectForm && (
              <th scope="col" className="w-8">
                <SelectAllBox formId={selectForm} label="Select all assets on this page" />
              </th>
            )}
            {columns.map((column) =>
              sort ? (
                <SortTh key={column} label={ASSET_COLUMNS[column]} column={column} sortBy={sort.state.sortBy} dir={sort.state.dir} href={sortHref(sort.path, sort.query, column, nextDir(sort.state, column))} />
              ) : (
                <th key={column} scope="col">
                  {ASSET_COLUMNS[column]}
                </th>
              ),
            )}
            {bookValue && (
              <th scope="col" className="text-right">
                Book value
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const warrantyGone = item.warrantyEnd !== null && item.warrantyEnd < today;
            const cells: Record<AssetColumn, React.ReactNode> = {
              tag: (
                <Link href={`/users/it-assets/${item.id}`} className="link font-mono whitespace-nowrap">
                  {item.assetTag ?? "Draft"}
                </Link>
              ),
              name: (
                <span className="block min-w-[10rem]">
                  <Link href={`/users/it-assets/${item.id}`} className="font-medium hover:underline">
                    {item.name}
                  </Link>
                  <span className="block text-caption text-ink-muted">
                    {[item.brandName, item.modelName, item.serialNo ? `S/N ${item.serialNo}` : null, item.hostname].filter(Boolean).join(" · ") || CONDITION_LABEL[item.condition]}
                    {!item.locationVerified && <span className="ml-1 text-warning-600">· not verified</span>}
                  </span>
                </span>
              ),
              category: item.categoryName,
              status: <AssetStatusBadge status={item.status} draft={item.isDraft} />,
              holder: item.custodianName ?? "—",
              department: item.departmentName ?? "—",
              location: item.locationName ?? "—",
              warranty: item.warrantyEnd ? <span className={warrantyGone ? "text-ink-muted" : ""}>{formatDate(item.warrantyEnd)}{warrantyGone ? " (ended)" : ""}</span> : "—",
              purchased: item.purchaseDate ? formatDate(item.purchaseDate) : "—",
            };
            return (
              <tr key={item.id} data-asset-id={item.id}>
                {selectForm && (
                  <td>
                    <RowSelectBox formId={selectForm} value={item.id} label={`Select ${item.assetTag ?? item.name}`} />
                  </td>
                )}
                {/* Phone cards: the cell after the tick box would share the title line (styles/globals.css), so the Asset ID takes its own line; the other short cells keep their width and wrap. */}
                {columns.map((column) => (
                  <td key={column} data-label={ASSET_COLUMNS[column]} {...(column === "name" ? { "data-card-title": true } : {})} className={column === "name" ? "" : column === "tag" ? "text-label max-md:!basis-full" : "shrink-0 text-label"}>
                    {cells[column]}
                  </td>
                ))}
                {bookValue && (
                  <td data-label="Book value" className="whitespace-nowrap text-right text-label tabular-nums">
                    {inr(item.bookValue)}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
