import type { Metadata } from "next";
import Link from "next/link";
import { Download, Plus } from "lucide-react";
import { ListPage } from "@/features/ui/ListPage";
import { ListToolbar } from "@/features/ui/ListToolbar";
import { EmptyState, NoResults, Pagination } from "@/features/ui/Display";
import { PersonSelect } from "@/features/ui/PersonSelect";
import { AssetTable, ASSET_COLUMNS, type AssetColumn } from "@/features/assets/register/AssetTable";
import { BulkBar } from "@/features/assets/register/BulkBar";
import { assetPage } from "@/server/assets/context";
import { redactRow } from "@/server/assets/profile";
import { getAssetSettings, todayIndia } from "@/server/assets/core";
import { can } from "@/server/assets/permissions";
import { ASSET_STATUSES, STATUS_LABEL, isStatus } from "@/server/assets/lifecycle";
import { parseColumnSort } from "@/server/lists/sorting";
import { ASSET_PAGE_SIZE, listAssets, listCategories, listDepartmentsBasic, listSimple, type AssetFilter } from "@/lib/db/repositories/assets.repository";
import { listActiveUserOptions } from "@/lib/db/repositories/admin-users.repository";
import { personLabel } from "@/lib/people/label";

export const metadata: Metadata = { title: "Asset register" };
export const dynamic = "force-dynamic";

// v1.128.0 (spec §4 module 2): the asset register. Filters, sort on every
// column, pages; everything is in the address (bookmarks, Back). Financial
// and network values are removed on the server for people who may not see
// them. Export goes to the Asset Register report with the same filters.
const SORTABLE = Object.keys(ASSET_COLUMNS) as AssetColumn[];
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";
const idOf = (value: string) => (/^\d{1,10}$/.test(value) ? Number(value) : null);

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { actor } = await assetPage("view_all");
  const params = await searchParams;
  const settings = await getAssetSettings();
  const statusParam = one(params.status).toUpperCase();
  const warrantyParam = one(params.warranty).toUpperCase();
  const filter: AssetFilter = {
    q: one(params.q).trim().slice(0, 100),
    status: statusParam === "DRAFT" ? "DRAFT" : isStatus(statusParam) ? statusParam : null,
    includeDisposed: one(params.disposed) === "1",
    categoryId: idOf(one(params.category)),
    departmentId: idOf(one(params.department)),
    locationId: idOf(one(params.location)),
    custodianId: idOf(one(params.holder)),
    warranty: warrantyParam === "EXPIRING" || warrantyParam === "EXPIRED" ? warrantyParam : null,
    warrantyDays: settings.warrantyAlertDays,
    unverified: one(params.unverified) === "1",
  };
  const sort = parseColumnSort(params, SORTABLE);
  const page = Math.max(1, Math.min(10_000, Number(one(params.page)) || 1));
  const [{ items, total }, categories, departments, locations, people] = await Promise.all([
    listAssets(filter, actor.scope, { page, sort: sort.sortBy ?? "updated", dir: sort.sortBy ? sort.dir : "desc" }),
    listCategories(),
    listDepartmentsBasic(),
    listSimple("asset_locations"),
    listActiveUserOptions(),
  ]);
  const rows = items.map((item) => redactRow(actor, item));
  const pages = Math.max(1, Math.ceil(total / ASSET_PAGE_SIZE));

  // The filters as they are in the address (kept by sort, pages and export).
  const query: Record<string, string> = {};
  const keepKeys = ["q", "status", "category", "department", "location", "holder", "warranty", "unverified", "disposed"] as const;
  for (const key of keepKeys) if (one(params[key])) query[key] = one(params[key]);
  const sortKeep: Record<string, string> = sort.sortBy ? { sortBy: sort.sortBy, dir: sort.dir } : {};
  const href = (change: Record<string, string | number | null>) => {
    const merged: Record<string, string | number | null> = { ...query, ...sortKeep, ...change };
    const search = new URLSearchParams(Object.entries(merged).filter(([, value]) => value !== null && value !== "").map(([key, value]) => [key, String(value)])).toString();
    return `/users/it-assets/register${search ? `?${search}` : ""}`;
  };
  const filterCount = keepKeys.filter((key) => key !== "q" && query[key]).length;
  const exportHref = `/users/it-assets/reports?${new URLSearchParams({ report: "register", ...query, ...sortKeep }).toString()}`;
  const financial = can(actor, "view_financial");
  const selecting = can(actor, "register") || can(actor, "move");
  const holderName = filter.custodianId ? people.find((person) => person.id === filter.custodianId)?.name : null;

  const select = (name: string, label: string, list: { id: number | string; name: string }[], current: string, empty = "Any") => (
    <label className="block">
      <span className="field-label">{label}</span>
      <select name={name} defaultValue={current} className="field-input">
        <option value="">{empty}</option>
        {list.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <ListPage
      title="Asset register"
      description="Every IT asset. Filter, sort any column, tick rows to print QR labels or allocate them."
      meta={`${total.toLocaleString("en-IN")} asset${total === 1 ? "" : "s"}${holderName ? ` held by ${holderName}` : ""}`}
      action={
        <>
          <Link href={exportHref} className="btn-secondary btn-compact" data-testid="asset-export">
            <Download aria-hidden="true" className="h-4 w-4" /> Export
          </Link>
          {can(actor, "register") && (
            <Link href="/users/it-assets/register/new" className="btn-primary btn-compact">
              <Plus aria-hidden="true" className="h-4 w-4" /> Register an asset
            </Link>
          )}
        </>
      }
      toolbar={
        <ListToolbar
          id="asset-register"
          path="/users/it-assets/register"
          label="Find assets"
          keep={{ ...sortKeep }}
          search={{ name: "q", value: filter.q ?? "", placeholder: "Asset ID, name, serial, holder, model" }}
          filterCount={filterCount}
          clearHref={filterCount || filter.q ? "/users/it-assets/register" : null}
          filters={
            <>
              {select("status", "Status", [{ id: "DRAFT", name: "Draft" }, ...ASSET_STATUSES.map((status) => ({ id: status, name: STATUS_LABEL[status] }))], query.status ?? "", "Any (not disposed)")}
              {select("category", "Category", categories.map((item) => ({ id: item.id, name: item.name })), query.category ?? "")}
              {select("department", "Department", departments, query.department ?? "")}
              {select("location", "Location", locations, query.location ?? "")}
              <label className="block">
                <span className="field-label">Held by</span>
                <PersonSelect name="holder" options={people.map((person) => ({ id: person.id, label: personLabel(person), detail: person.departmentName ?? undefined }))} defaultValue={filter.custodianId ?? null} emptyLabel="Anyone" ariaLabel="Held by" />
              </label>
              {select("warranty", "Warranty", [{ id: "EXPIRING", name: `Ends in the next ${settings.warrantyAlertDays} days` }, { id: "EXPIRED", name: "Ended" }], query.warranty ?? "")}
              <label className="flex items-center gap-2 text-label">
                <input type="checkbox" name="unverified" value="1" defaultChecked={filter.unverified} className="h-4 w-4" /> Only assets whose location or holder isn&apos;t verified
              </label>
              <label className="flex items-center gap-2 text-label">
                <input type="checkbox" name="disposed" value="1" defaultChecked={filter.includeDisposed} className="h-4 w-4" /> Include disposed assets
              </label>
            </>
          }
        />
      }
    >
      {selecting && <BulkBar formId="asset-pick" labels={can(actor, "register")} allocate={can(actor, "move")} />}
      {rows.length === 0 ? (
        filterCount || filter.q ? (
          <NoResults query={filter.q} clearSearchHref={filter.q ? href({ q: null, page: null }) : null} resetHref="/users/it-assets/register" what="assets" />
        ) : (
          <EmptyState
            title="No assets yet"
            body="Registered assets appear here."
            action={
              can(actor, "register") ? (
                <Link href="/users/it-assets/register/new" className="btn-secondary btn-compact">
                  Register the first asset
                </Link>
              ) : undefined
            }
          />
        )
      ) : (
        <AssetTable items={rows} caption="Asset register" sort={{ state: sort, path: "/users/it-assets/register", query }} selectForm={selecting ? "asset-pick" : null} bookValue={financial} today={todayIndia()} />
      )}
      {pages > 1 && <Pagination page={page} pages={pages} hrefFor={(next) => href({ page: next })} />}
    </ListPage>
  );
}
