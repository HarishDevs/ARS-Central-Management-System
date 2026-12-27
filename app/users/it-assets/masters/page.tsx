import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/features/shell/PageHeader";
import { Badge, Breadcrumbs, EmptyState } from "@/features/ui/Display";
import { cellLabel } from "@/features/ui/ListPage";
import { OpsButton, OpsForm, Reveal } from "@/features/assets/ops/OpsForm";
import { CategoryForm, type CategoryFormValues } from "@/features/assets/ops/CategoryForm";
import { LOCATION_KIND_LABEL, LOCATION_KINDS } from "@/features/assets/ops/rules";
import { assetPage } from "@/server/assets/context";
import { listBrandsAdmin, listCategoriesAdmin, listLocationsAdmin, listModelsAdmin, type CategoryAdmin, type MasterKind } from "@/server/assets/masters";
import { masterStateAction, saveBrandAction, saveCategoryAction, saveLocationAction, saveModelAction } from "@/app/users/it-assets/actions-ops";

export const metadata: Metadata = { title: "IT Assets masters" };
export const dynamic = "force-dynamic";

// v1.128.0 (module 3): categories (Asset ID prefix, specification fields,
// depreciation defaults), brands and models, and locations. A master in use
// is deactivated, never deleted; every change is in the audit log.
const TABS = [
  ["categories", "Categories"],
  ["brands", "Brands & models"],
  ["locations", "Locations"],
] as const;

function formValues(category: CategoryAdmin | null): CategoryFormValues {
  return {
    id: category?.id ?? null,
    code: category?.code ?? "",
    name: category?.name ?? "",
    idPrefix: category?.idPrefix ?? "",
    prefixLocked: Boolean(category && category.assetCount > 0),
    isAccessory: category?.isAccessory ?? false,
    isConsumable: category?.isConsumable ?? false,
    specFields: (category?.specFields ?? []).map((field) => ({ key: field.key, label: field.label, type: field.type, required: field.required, ...(field.choices ? { choices: field.choices } : {}) })),
    depMethod: category?.depMethod ?? "SLM",
    usefulLifeMonths: category ? String(category.usefulLifeMonths) : "36",
    wdvRatePercent: category?.wdvRatePercent ?? "",
    residualPercent: category?.residualPercent ?? "5",
    proRata: category?.proRata ?? "MONTH",
    capitaliseMin: category?.capitaliseMin ?? "0",
    lowStockLevel: category?.lowStockLevel === null || category?.lowStockLevel === undefined ? "" : String(category.lowStockLevel),
  };
}

function StateButtons({ kind, id, active, used }: { kind: MasterKind; id: number; active: boolean; used: number }) {
  return (
    <span className="flex flex-wrap gap-1">
      <OpsButton action={masterStateAction} values={{ kind, id: String(id), step: active ? "deactivate" : "activate" }} label={active ? "Deactivate" : "Activate"} />
      {used === 0 && <OpsButton action={masterStateAction} values={{ kind, id: String(id), step: "delete" }} label="Delete" danger confirm="Nothing uses it, so it is deleted." confirmTitle="Delete?" />}
    </span>
  );
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await assetPage("manage_masters");
  const params = await searchParams;
  const tab = TABS.find(([key]) => key === params.tab)?.[0] ?? "categories";
  return (
    <div className="space-y-4">
      <Breadcrumbs items={[{ href: "/users/it-assets", label: "IT Assets" }, { label: "Masters" }]} />
      <PageHeader title="Masters" description="Categories, brands and models, and locations used across IT Assets. Something in use is deactivated rather than deleted." />
      <nav aria-label="Masters" className="flex flex-wrap gap-2">
        {TABS.map(([key, label]) => (
          <Link key={key} href={`/users/it-assets/masters?tab=${key}`} aria-current={tab === key ? "page" : undefined} className={`rounded-full border px-3 py-1 text-label ${tab === key ? "border-primary-600 bg-primary-50 text-primary-700" : "border-line text-ink-muted hover:bg-surface-muted"}`}>
            {label}
          </Link>
        ))}
      </nav>
      {tab === "categories" && <Categories edit={params.edit} />}
      {tab === "brands" && <Brands />}
      {tab === "locations" && <Locations />}
    </div>
  );
}

async function Categories({ edit }: { edit?: string }) {
  const categories = await listCategoriesAdmin();
  const editing = edit && /^\d{1,10}$/.test(edit) ? (categories.find((category) => category.id === Number(edit)) ?? null) : null;
  return (
    <section className="space-y-3" aria-label="Categories">
      {editing ? (
        <div className="card space-y-3 px-4 py-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-body font-semibold">Edit {editing.name}</h2>
            <Link href="/users/it-assets/masters?tab=categories" className="btn-secondary btn-compact">
              Close
            </Link>
          </div>
          <CategoryForm action={saveCategoryAction} values={formValues(editing)} />
        </div>
      ) : (
        <Reveal label="Add category" testId="add-category">
          <CategoryForm action={saveCategoryAction} values={formValues(null)} />
        </Reveal>
      )}
      {categories.length === 0 ? (
        <EmptyState title="No categories yet" />
      ) : (
        <div className="card overflow-x-auto">
          <table className="data-table" data-testid="category-list">
            <caption className="sr-only">Categories</caption>
            <thead>
              <tr>
                <th scope="col">Category</th>
                <th scope="col">Prefix</th>
                <th scope="col">Specifications</th>
                <th scope="col">Depreciation</th>
                <th scope="col" className="text-right">Assets</th>
                <th scope="col">State</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {categories.map((category) => (
                <tr key={category.id}>
                  <td data-card-title {...cellLabel("Category")}>
                    <Link href={`/users/it-assets/masters?tab=categories&edit=${category.id}`} className="link">
                      {category.name}
                    </Link>{" "}
                    <span className="font-mono text-caption text-ink-muted">{category.code}</span>
                    {category.isAccessory && <Badge className="ml-1">Accessory</Badge>}
                    {category.isConsumable && <Badge className="ml-1">Consumable</Badge>}
                  </td>
                  <td {...cellLabel("Prefix")} className="font-mono">
                    {category.idPrefix}
                  </td>
                  <td {...cellLabel("Specifications")}>{category.specFields.map((field) => `${field.label}${field.required ? "*" : ""}`).join(", ") || "—"}</td>
                  <td {...cellLabel("Depreciation")} className="whitespace-nowrap">
                    {category.depMethod === "NONE" ? "None" : category.depMethod === "WDV" ? `WDV ${category.wdvRatePercent ?? ""}%` : `SLM ${category.usefulLifeMonths} months`}
                  </td>
                  <td {...cellLabel("Assets")} className="text-right tabular-nums">
                    {category.assetCount}
                  </td>
                  <td {...cellLabel("State")}>{category.active ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>}</td>
                  <td {...cellLabel("Actions")}>
                    <StateButtons kind="category" id={category.id} active={category.active} used={category.assetCount + category.modelCount} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

async function Brands() {
  const [brands, models, categories] = await Promise.all([listBrandsAdmin(), listModelsAdmin(), listCategoriesAdmin()]);
  const brandOptions = brands.filter((brand) => brand.active).map((brand) => ({ value: String(brand.id), label: brand.name }));
  const categoryOptions = categories.filter((category) => category.active).map((category) => ({ value: String(category.id), label: category.name }));
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="space-y-3" aria-label="Brands">
        <h2 className="text-body font-semibold">Brands</h2>
        <div className="card px-4 py-4">
          <OpsForm action={saveBrandAction} submitLabel="Add brand" resetOnSuccess compact columns={1} fields={[{ kind: "text", name: "name", label: "Brand name", maxLength: 100 }]} testId="brand-form" />
        </div>
        {brands.length === 0 ? (
          <EmptyState title="No brands yet" />
        ) : (
          <ul className="card divide-y divide-line">
            {brands.map((brand) => (
              <li key={brand.id} className="flex flex-wrap items-center gap-2 px-4 py-2 text-label">
                <span className="font-medium">{brand.name}</span>
                <span className="text-ink-muted">
                  {brand.modelCount} model{brand.modelCount === 1 ? "" : "s"} · {brand.assetCount} asset{brand.assetCount === 1 ? "" : "s"}
                </span>
                {!brand.active && <Badge>Inactive</Badge>}
                <span className="ml-auto">
                  <StateButtons kind="brand" id={brand.id} active={brand.active} used={brand.assetCount + brand.modelCount} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="space-y-3" aria-label="Models">
        <h2 className="text-body font-semibold">Models</h2>
        <div className="card px-4 py-4">
          <OpsForm
            action={saveModelAction}
            submitLabel="Add model"
            resetOnSuccess
            compact
            fields={[
              { kind: "select", name: "brandId", label: "Brand", empty: "Choose the brand", options: brandOptions },
              { kind: "select", name: "categoryId", label: "Category", empty: "Choose the category", options: categoryOptions },
              { kind: "text", name: "name", label: "Model name", maxLength: 120, wide: true },
              { kind: "textarea", name: "specDefaults", label: "Specification defaults", optional: true, rows: 2, wide: true, mono: true, hint: "key=value; key=value, using the category's specification keys (e.g. cpu=Intel i5; ram_gb=16)." },
            ]}
          />
        </div>
        {models.length === 0 ? (
          <EmptyState title="No models yet" />
        ) : (
          <ul className="card divide-y divide-line">
            {models.map((model) => (
              <li key={model.id} className="flex flex-wrap items-center gap-2 px-4 py-2 text-label">
                <span className="font-medium">
                  {model.brandName} {model.name}
                </span>
                <span className="text-ink-muted">
                  {model.categoryName} · {model.assetCount} asset{model.assetCount === 1 ? "" : "s"}
                </span>
                {Object.keys(model.specDefaults).length > 0 && (
                  <span className="text-caption text-ink-muted">
                    {Object.entries(model.specDefaults)
                      .map(([key, value]) => `${key}=${value}`)
                      .join("; ")}
                  </span>
                )}
                {!model.active && <Badge>Inactive</Badge>}
                <span className="ml-auto">
                  <StateButtons kind="model" id={model.id} active={model.active} used={model.assetCount} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

async function Locations() {
  const locations = await listLocationsAdmin();
  const parents = locations.filter((location) => location.active).map((location) => ({ value: String(location.id), label: `${location.name} (${location.code})` }));
  return (
    <section className="space-y-3" aria-label="Locations">
      <Reveal label="Add location" testId="add-location">
        <OpsForm
          action={saveLocationAction}
          submitLabel="Add location"
          resetOnSuccess
          fields={[
            { kind: "text", name: "code", label: "Code", maxLength: 40, mono: true, hint: "Capitals, digits, - or _ (e.g. PUNE-P1). Used by the Excel import." },
            { kind: "text", name: "name", label: "Name", maxLength: 120 },
            { kind: "select", name: "kind", label: "Kind", value: "OFFICE", options: LOCATION_KINDS.map((value) => ({ value, label: LOCATION_KIND_LABEL[value] })) },
            { kind: "select", name: "parentId", label: "Inside", empty: "Top level", options: parents },
            { kind: "textarea", name: "address", label: "Address", optional: true, maxLength: 500, wide: true },
          ]}
        />
      </Reveal>
      {locations.length === 0 ? (
        <EmptyState title="No locations yet" body="Add plants, offices, warehouses and rooms." />
      ) : (
        <div className="card overflow-x-auto">
          <table className="data-table" data-testid="location-list">
            <caption className="sr-only">Locations</caption>
            <thead>
              <tr>
                <th scope="col">Location</th>
                <th scope="col">Kind</th>
                <th scope="col">Inside</th>
                <th scope="col" className="text-right">Assets</th>
                <th scope="col">State</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {locations.map((location) => (
                <tr key={location.id}>
                  <td data-card-title {...cellLabel("Location")}>
                    <details>
                      <summary className="cursor-pointer">
                        {location.name} <span className="font-mono text-caption text-ink-muted">{location.code}</span>
                      </summary>
                      <div className="mt-2">
                        <OpsForm
                          action={saveLocationAction}
                          submitLabel="Save location"
                          compact
                          fields={[
                            { kind: "hidden", name: "id", value: String(location.id) },
                            { kind: "text", name: "code", label: "Code", value: location.code, maxLength: 40, mono: true },
                            { kind: "text", name: "name", label: "Name", value: location.name, maxLength: 120 },
                            { kind: "select", name: "kind", label: "Kind", value: location.kind, options: LOCATION_KINDS.map((value) => ({ value, label: LOCATION_KIND_LABEL[value] })) },
                            { kind: "select", name: "parentId", label: "Inside", value: location.parentId ? String(location.parentId) : "", empty: "Top level", options: parents.filter((parent) => parent.value !== String(location.id)) },
                            { kind: "textarea", name: "address", label: "Address", value: location.address ?? "", optional: true, maxLength: 500, wide: true },
                          ]}
                        />
                      </div>
                    </details>
                  </td>
                  <td {...cellLabel("Kind")}>{LOCATION_KIND_LABEL[location.kind as keyof typeof LOCATION_KIND_LABEL] ?? location.kind}</td>
                  <td {...cellLabel("Inside")}>{location.parentName ?? "—"}</td>
                  <td {...cellLabel("Assets")} className="text-right tabular-nums">
                    {location.assetCount}
                  </td>
                  <td {...cellLabel("State")}>{location.active ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>}</td>
                  <td {...cellLabel("Actions")}>
                    <StateButtons kind="location" id={location.id} active={location.active} used={location.assetCount + location.childCount} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
