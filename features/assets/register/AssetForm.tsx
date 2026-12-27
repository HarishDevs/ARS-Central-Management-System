"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Field, Select, ErrorSummary } from "@/features/ui/Field";
import { DateField } from "@/features/ui/DateField";
import { FileListInput } from "@/features/ui/FileListInput";
import { UnsavedGuard } from "@/features/ui/UnsavedGuard";
import { ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";
import { saveAssetAction } from "@/app/users/it-assets/actions-core";
import { ACCEPT_ATTRIBUTE } from "@/server/attachments/files";

// v1.128.0 (spec §6): the asset registration / edit form. Sections follow the
// spec; the category's specification fields are drawn from the category
// (switching the category redraws them here, the server checks them again).
// Financial inputs are drawn only for people with view_financial and network
// details only with view_infra; the server ignores either from anyone else.
// A person who may change only the financial fields (Finance) gets the other
// details as they are, unchanged, in hidden fields.

export interface SpecFieldOption {
  key: string;
  label: string;
  type: "TEXT" | "NUMBER" | "CHOICE";
  required: boolean;
  choices?: string[];
}
export interface AssetFormOptions {
  categories: { id: number; name: string; active: boolean; isAccessory: boolean; specFields: SpecFieldOption[] }[];
  brands: { id: number; name: string; active: boolean }[];
  models: { id: number; name: string; active: boolean; brandId: number; categoryId: number }[];
  vendors: { id: number; name: string; active: boolean }[];
  locations: { id: number; name: string; active: boolean }[];
  departments: { id: number; name: string; active: boolean }[];
}
export interface AssetFormProps {
  asset: { id: number; rowVersion: number; isDraft: boolean; assetTag: string | null } | null;
  values: Record<string, string>; // the AssetInput fields as text, plus parentAssetTag
  specs: Record<string, string>;
  options: AssetFormOptions;
  financial: boolean;
  infra: boolean;
  detailsEditable: boolean;
}

const CONDITIONS = [
  ["NEW", "New"],
  ["GOOD", "Good"],
  ["FAIR", "Fair"],
  ["POOR", "Poor"],
  ["DAMAGED", "Damaged"],
] as const;
const STARTING = [
  ["RECEIVED", "Received (IT inspects it before use)"],
  ["AVAILABLE", "Available (already inspected)"],
  ["ORDERED", "Ordered (not yet received)"],
  ["REQUESTED", "Requested (purchase not yet approved)"],
] as const;
const LABELS: Record<string, string> = {
  categoryId: "Category", name: "Name", description: "Description", brandId: "Brand", modelId: "Model", serialNo: "Serial number", partNo: "Part number",
  parentAssetId: "Fitted to", condition: "Condition", hostname: "Hostname", macAddress: "MAC address", ipAddress: "IP address", operatingSystem: "Operating system",
  vendorId: "Vendor", poNumber: "PO number", invoiceNo: "Invoice number", invoiceDate: "Invoice date", purchaseDate: "Purchase date", purchaseCost: "Purchase cost",
  capitalizedCost: "Capitalised cost", warrantyStart: "Warranty start", warrantyEnd: "Warranty end", warrantyTerms: "Warranty terms", locationId: "Location",
  departmentId: "Department", initialStatus: "Starting status", depMethod: "Depreciation method", usefulLifeMonths: "Useful life", wdvRatePercent: "WDV rate",
  residualValue: "Residual value", proRata: "Pro-rata", depStartDate: "Depreciation start", openingAccumulatedDep: "Opening accumulated depreciation",
  openingAsOf: "Opening as of", notes: "Notes", documents: "Documents",
};
const DETAIL_FIELDS = [
  "categoryId", "name", "description", "brandId", "modelId", "serialNo", "partNo", "parentAssetTag", "condition", "hostname", "macAddress", "ipAddress", "operatingSystem",
  "vendorId", "poNumber", "invoiceNo", "invoiceDate", "purchaseDate", "warrantyStart", "warrantyEnd", "warrantyTerms", "locationId", "departmentId", "notes",
];

function Section({ title, children, hint }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <fieldset className="card space-y-4 px-4 py-4">
      <legend className="sr-only">{title}</legend>
      <div>
        <h2 className="text-body font-semibold">{title}</h2>
        {hint && <p className="text-caption text-ink-muted">{hint}</p>}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">{children}</div>
    </fieldset>
  );
}

export function AssetForm({ asset, values, specs, options, financial, infra, detailsEditable }: AssetFormProps) {
  const { result, pending, formRef, onSubmit } = useActionForm(saveAssetAction);
  const errors = result && !result.ok ? result.fieldErrors : undefined;
  const err = (name: string) => errors?.[name];
  const [categoryId, setCategoryId] = useState(values.categoryId ?? "");
  const [brandId, setBrandId] = useState(values.brandId ?? "");
  const category = options.categories.find((item) => String(item.id) === categoryId) ?? null;
  const models = useMemo(
    () => options.models.filter((model) => (model.active || String(model.id) === values.modelId) && (!categoryId || String(model.categoryId) === categoryId) && (!brandId || String(model.brandId) === brandId)),
    [options.models, categoryId, brandId, values.modelId],
  );
  const live = <T extends { id: number; active: boolean }>(list: T[], current: string | undefined) => list.filter((item) => item.active || String(item.id) === current);
  const registering = !asset || asset.isDraft;
  // The category is chosen once, at creation (the service keeps an asset's category: its Asset ID carries the prefix).
  const editingCategory = !asset;

  const text = (name: string, label: string, props: { optional?: boolean; hint?: string; type?: string; inputMode?: "decimal" | "numeric"; maxLength?: number; wide?: boolean; placeholder?: string } = {}) => (
    <Field key={name} id={name} label={label} optional={props.optional ?? true} hint={props.hint} error={err(name)} className={props.wide ? "sm:col-span-2" : ""}>
      {(control) => <input {...control} name={name} type={props.type ?? "text"} inputMode={props.inputMode} maxLength={props.maxLength ?? 200} defaultValue={values[name] ?? ""} placeholder={props.placeholder} className="field-input" />}
    </Field>
  );
  const date = (name: string, label: string, optional = true) => (
    <Field key={name} id={name} label={label} optional={optional} error={err(name)}>
      {(control) => <DateField id={control.id} name={name} label={label} defaultValue={values[name] ?? ""} invalid={Boolean(err(name))} describedBy={control["aria-describedby"]} />}
    </Field>
  );
  const pick = (name: string, label: string, list: { id: number; name: string }[], props: { optional?: boolean; empty?: string; onChange?: (value: string) => void; value?: string } = {}) => (
    <Field key={name} id={name} label={label} optional={props.optional ?? true} error={err(name)}>
      {(control) => (
        <Select
          {...control}
          name={name}
          {...(props.value !== undefined ? { value: props.value, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => props.onChange?.(event.target.value) } : { defaultValue: values[name] ?? "" })}
        >
          <option value="">{props.empty ?? "Choose…"}</option>
          {list.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );

  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-4" noValidate data-testid="asset-form">
      <UnsavedGuard />
      {asset && <input type="hidden" name="assetId" value={asset.id} />}
      {asset && <input type="hidden" name="rowVersion" value={asset.rowVersion} />}
      <ErrorSummary errors={errors} labels={LABELS} />

      {!detailsEditable && (
        <>
          {DETAIL_FIELDS.map((name) => (
            <input key={name} type="hidden" name={name} value={values[name] ?? ""} />
          ))}
          {Object.entries(specs).map(([key, value]) => (
            <input key={key} type="hidden" name={`spec_${key}`} value={value} />
          ))}
        </>
      )}

      {detailsEditable && (
        <>
          <Section title="Basic information">
            {editingCategory ? (
              pick("categoryId", "Category", live(options.categories, values.categoryId), { optional: false, value: categoryId, onChange: setCategoryId })
            ) : (
              <>
                <input type="hidden" name="categoryId" value={categoryId} />
                <div>
                  <p className="field-label">Category</p>
                  <p className="text-label">{category?.name ?? "—"}</p>
                </div>
              </>
            )}
            {text("name", "Name", { optional: false, hint: "What people call it, e.g. Dell Latitude 5440 (Sales).", maxLength: 200 })}
            {pick("brandId", "Brand", live(options.brands, values.brandId), { value: brandId, onChange: setBrandId })}
            {pick("modelId", "Model", models.map((model) => ({ id: model.id, name: model.name })), { empty: models.length ? "Choose…" : "No models for this brand and category" })}
            <Field id="condition" label="Condition" error={err("condition")}>
              {(control) => (
                <Select {...control} name="condition" defaultValue={values.condition || "NEW"}>
                  {CONDITIONS.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field id="description" label="Description" optional error={err("description")} className="sm:col-span-2">
              {(control) => <textarea {...control} name="description" rows={2} maxLength={1000} defaultValue={values.description ?? ""} className="field-input h-auto py-2" />}
            </Field>
          </Section>

          <Section title="Asset identification" hint="The Asset ID and QR code are made when the asset is registered and never change.">
            {text("serialNo", "Serial number", { hint: "Checked for duplicates within the category.", maxLength: 100 })}
            {text("partNo", "Part number", { maxLength: 100 })}
            <Field id="parentAssetId" label="Fitted to (Asset ID)" optional hint="For an accessory or part: the main asset it goes with, e.g. ARS-LAP-00001." error={err("parentAssetId")}>
              {(control) => <input {...control} name="parentAssetTag" maxLength={40} defaultValue={values.parentAssetTag ?? ""} className="field-input font-mono" autoCapitalize="characters" />}
            </Field>
          </Section>

          <Section title="Hardware configuration" hint={category ? `Specifications for ${category.name}.` : "Choose a category to see its specification fields."}>
            {(category?.specFields ?? []).map((field) =>
              field.type === "CHOICE" ? (
                <Field key={`${categoryId}-${field.key}`} id={`spec_${field.key}`} label={field.label} optional={!field.required} error={err(`spec_${field.key}`)}>
                  {(control) => (
                    <Select {...control} name={`spec_${field.key}`} defaultValue={specs[field.key] ?? ""}>
                      <option value="">Choose…</option>
                      {(field.choices ?? []).map((choice) => (
                        <option key={choice} value={choice}>
                          {choice}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              ) : (
                <Field key={`${categoryId}-${field.key}`} id={`spec_${field.key}`} label={field.label} optional={!field.required} error={err(`spec_${field.key}`)}>
                  {(control) => <input {...control} name={`spec_${field.key}`} inputMode={field.type === "NUMBER" ? "decimal" : undefined} maxLength={200} defaultValue={specs[field.key] ?? ""} className="field-input" />}
                </Field>
              ),
            )}
            {text("operatingSystem", "Operating system", { maxLength: 100 })}
            {infra && (
              <>
                {text("hostname", "Hostname", { maxLength: 100 })}
                {text("macAddress", "MAC address", { maxLength: 40, placeholder: "00:1A:2B:3C:4D:5E" })}
                {text("ipAddress", "IP address", { maxLength: 45 })}
              </>
            )}
          </Section>

          <Section title="Purchase information">
            {pick("vendorId", "Vendor", live(options.vendors, values.vendorId))}
            {text("poNumber", "PO number", { maxLength: 60 })}
            {text("invoiceNo", "Invoice number", { maxLength: 60 })}
            {date("invoiceDate", "Invoice date")}
            {date("purchaseDate", "Purchase date")}
            {financial && text("purchaseCost", "Purchase cost (₹)", { inputMode: "decimal", maxLength: 20, hint: "e.g. 85000 or 85000.50" })}
            {financial && text("capitalizedCost", "Capitalised cost (₹)", { inputMode: "decimal", maxLength: 20, hint: "Leave blank to use the purchase cost." })}
          </Section>

          <Section title="Warranty">
            {date("warrantyStart", "Warranty start")}
            {date("warrantyEnd", "Warranty end")}
            {text("warrantyTerms", "Warranty terms", { maxLength: 500, wide: true })}
          </Section>

          <Section title="Location">
            {pick("locationId", "Location", live(options.locations, values.locationId))}
            {pick("departmentId", "Department", live(options.departments, values.departmentId))}
            <Field id="notes" label="Notes" optional error={err("notes")} className="sm:col-span-2">
              {(control) => <textarea {...control} name="notes" rows={2} maxLength={2000} defaultValue={values.notes ?? ""} className="field-input h-auto py-2" />}
            </Field>
          </Section>
        </>
      )}

      {financial && (
        <Section title="Financial information" hint="Book depreciation. Blank fields take the category's settings.">
          <Field id="depMethod" label="Depreciation method" optional error={err("depMethod")}>
            {(control) => (
              <Select {...control} name="depMethod" defaultValue={values.depMethod ?? ""}>
                <option value="">Category default</option>
                <option value="SLM">Straight line (SLM)</option>
                <option value="WDV">Written down value (WDV)</option>
                <option value="NONE">No depreciation</option>
              </Select>
            )}
          </Field>
          {text("usefulLifeMonths", "Useful life (months)", { inputMode: "numeric", maxLength: 4 })}
          {text("wdvRatePercent", "WDV rate (% a year)", { inputMode: "decimal", maxLength: 10 })}
          {text("residualValue", "Residual value (₹)", { inputMode: "decimal", maxLength: 20 })}
          <Field id="proRata" label="Pro-rata" optional error={err("proRata")}>
            {(control) => (
              <Select {...control} name="proRata" defaultValue={values.proRata ?? ""}>
                <option value="">Category default</option>
                <option value="MONTH">By month</option>
                <option value="DAY">By day</option>
              </Select>
            )}
          </Field>
          {date("depStartDate", "Depreciation start")}
          {text("openingAccumulatedDep", "Opening accumulated depreciation (₹)", { inputMode: "decimal", maxLength: 20, hint: "Carried in from an earlier system." })}
          {date("openingAsOf", "Opening as of")}
          {!detailsEditable && text("purchaseCost", "Purchase cost (₹)", { inputMode: "decimal", maxLength: 20 })}
          {!detailsEditable && text("capitalizedCost", "Capitalised cost (₹)", { inputMode: "decimal", maxLength: 20 })}
        </Section>
      )}

      {detailsEditable && !asset && (
        <Section title="Documents" hint="PDF or image files up to 10 MB each. More can be added later on the asset's Documents tab.">
          <Field id="invoice" label="Invoice" optional error={err("documents")}>
            {(control) => <FileListInput id={control.id} name="file:invoice" accept={ACCEPT_ATTRIBUTE} maxFiles={3} ariaLabel="Choose the invoice" testId="asset-invoice" />}
          </Field>
          <Field id="images" label="Photos" optional>
            {(control) => <FileListInput id={control.id} name="file:images" accept="image/*" maxFiles={6} ariaLabel="Choose photos" testId="asset-images" />}
          </Field>
        </Section>
      )}

      {registering && detailsEditable && (
        <Section title="When it is registered">
          <Field id="initialStatus" label="Starting status" error={err("initialStatus")}>
            {(control) => (
              <Select {...control} name="initialStatus" defaultValue={values.initialStatus || "RECEIVED"}>
                {STARTING.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </Section>
      )}

      <ResultMessage result={result} />
      <div className="flex flex-wrap items-center gap-3">
        {registering && detailsEditable ? (
          <>
            <button type="submit" name="intent" value="submit" disabled={pending} className="btn-primary">
              Register asset
            </button>
            <button type="submit" name="intent" value="draft" disabled={pending} className="btn-secondary">
              Save draft
            </button>
          </>
        ) : (
          <SubmitButton pending={pending}>Save changes</SubmitButton>
        )}
        <Link href={asset ? `/users/it-assets/${asset.id}` : "/users/it-assets/register"} className="link text-label">
          Cancel
        </Link>
        {pending && (
          <span role="status" className="text-label text-ink-muted">
            Saving…
          </span>
        )}
      </div>
    </form>
  );
}
