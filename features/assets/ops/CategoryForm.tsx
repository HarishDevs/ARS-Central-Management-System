"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Checkbox, ErrorSummary, Field, Select } from "@/features/ui/Field";
import { ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";
import type { ActionResult } from "@/lib/http/action-result";
import type { SpecFieldDef, SpecFieldType } from "@/features/assets/ops/rules";

// v1.128.0 (module 3): the category form with its specification fields
// editor (key, label, type, required, choices) and depreciation defaults.
// Percentages and money stay text all the way to the server (parseRate /
// parseMoney there), never floating-point numbers.

type Action = (previous: ActionResult | null, formData: FormData) => Promise<ActionResult>;

export interface CategoryFormValues {
  id: number | null;
  code: string;
  name: string;
  idPrefix: string;
  prefixLocked: boolean;
  isAccessory: boolean;
  isConsumable: boolean;
  specFields: SpecFieldDef[];
  depMethod: string;
  usefulLifeMonths: string;
  wdvRatePercent: string;
  residualPercent: string;
  proRata: string;
  capitaliseMin: string;
  lowStockLevel: string;
}

interface Row {
  key: string;
  label: string;
  type: SpecFieldType;
  required: boolean;
  choices: string;
}

const LABELS: Record<string, string> = { code: "Code", name: "Name", idPrefix: "Asset ID prefix", specFields: "Specification fields", depMethod: "Method", usefulLifeMonths: "Useful life", wdvRatePercent: "WDV rate", residualPercent: "Residual", proRata: "Pro-rata", capitaliseMin: "Capitalise from", lowStockLevel: "Low-stock level" };

export function CategoryForm({ action, values }: { action: Action; values: CategoryFormValues }) {
  const { result, pending, formRef, onSubmit } = useActionForm(action, { resetOnSuccess: values.id === null });
  const [rows, setRows] = useState<Row[]>(values.specFields.map((field) => ({ key: field.key, label: field.label, type: field.type, required: field.required, choices: (field.choices ?? []).join(", ") })));
  const [method, setMethod] = useState(values.depMethod);
  const errors = result && !result.ok ? result.fieldErrors : undefined;
  const json = JSON.stringify(rows.map((row) => ({ key: row.key.trim(), label: row.label.trim(), type: row.type, required: row.required, ...(row.type === "CHOICE" ? { choices: row.choices.split(",").map((choice) => choice.trim()).filter(Boolean) } : {}) })));
  const update = (index: number, patch: Partial<Row>) => setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-4" noValidate data-testid="category-form">
      {values.id !== null && <input type="hidden" name="id" value={values.id} />}
      <input type="hidden" name="specFields" value={json} />
      {errors && Object.keys(errors).length > 1 && <ErrorSummary errors={errors} labels={LABELS} />}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Code" error={errors?.code}>
          {(control) => <input {...control} name="code" defaultValue={values.code} maxLength={40} className="field-input font-mono" />}
        </Field>
        <Field label="Name" error={errors?.name}>
          {(control) => <input {...control} name="name" defaultValue={values.name} maxLength={120} className="field-input" />}
        </Field>
        <Field label="Asset ID prefix" error={errors?.idPrefix} hint={values.prefixLocked ? "Assets use this prefix, so it can't change." : "2 to 8 capital letters or digits, unique (e.g. LAP)."}>
          {(control) => <input {...control} name="idPrefix" defaultValue={values.idPrefix} maxLength={8} readOnly={values.prefixLocked} className="field-input font-mono" />}
        </Field>
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <Checkbox name="isAccessory" value="on" label="Accessory" hint="Can be fitted to another asset." defaultChecked={values.isAccessory} />
        <Checkbox name="isConsumable" value="on" label="Consumable" hint="Tracked by stock rather than one by one." defaultChecked={values.isConsumable} />
      </div>

      <fieldset className="space-y-2">
        <legend className="field-label">Specification fields</legend>
        <p className="text-caption text-ink-muted">Asked when an asset of this category is registered. Key: lower-case letters, digits and _ (e.g. ram_gb).</p>
        {rows.map((row, index) => (
          <div key={index} className="grid items-end gap-2 rounded-md border border-line p-2 sm:grid-cols-12">
            <label className="sm:col-span-2">
              <span className="field-label">Key</span>
              <input value={row.key} onChange={(event) => update(index, { key: event.target.value })} maxLength={30} className="field-input font-mono" aria-label={`Field ${index + 1} key`} />
            </label>
            <label className="sm:col-span-3">
              <span className="field-label">Label</span>
              <input value={row.label} onChange={(event) => update(index, { label: event.target.value })} maxLength={60} className="field-input" aria-label={`Field ${index + 1} label`} />
            </label>
            <label className="sm:col-span-2">
              <span className="field-label">Type</span>
              <select value={row.type} onChange={(event) => update(index, { type: event.target.value as SpecFieldType })} className="field-input" aria-label={`Field ${index + 1} type`}>
                <option value="TEXT">Text</option>
                <option value="NUMBER">Number</option>
                <option value="CHOICE">Choice</option>
              </select>
            </label>
            <label className="sm:col-span-3">
              <span className="field-label">Choices</span>
              <input value={row.choices} onChange={(event) => update(index, { choices: event.target.value })} disabled={row.type !== "CHOICE"} placeholder={row.type === "CHOICE" ? "Laser, Inkjet" : "Only for Choice"} className="field-input" aria-label={`Field ${index + 1} choices`} />
            </label>
            <label className="flex items-center gap-2 text-label sm:col-span-1">
              <input type="checkbox" checked={row.required} onChange={(event) => update(index, { required: event.target.checked })} className="h-5 w-5" /> Required
            </label>
            <button type="button" className="btn-ghost btn-compact sm:col-span-1" onClick={() => setRows((current) => current.filter((_, i) => i !== index))} aria-label={`Remove field ${index + 1}`}>
              <Trash2 aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
        ))}
        <button type="button" className="btn-secondary btn-compact" onClick={() => setRows((current) => [...current, { key: "", label: "", type: "TEXT", required: false, choices: "" }])} disabled={rows.length >= 30}>
          <Plus aria-hidden="true" className="h-4 w-4" /> Add field
        </button>
        {errors?.specFields && <p className="text-caption text-danger-600">{errors.specFields}</p>}
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="field-label">Depreciation defaults</legend>
        <p className="rounded-md border border-warning-200 bg-warning-50 px-3 py-2 text-label text-warning-700">The values supplied with the system are samples. Finance should confirm each category&apos;s method, life and rates before depreciation is run.</p>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Method" error={errors?.depMethod}>
            {(control) => (
              <Select {...control} name="depMethod" value={method} onChange={(event) => setMethod(event.target.value)}>
                <option value="SLM">Straight line (SLM)</option>
                <option value="WDV">Written-down value (WDV)</option>
                <option value="NONE">Not depreciated</option>
              </Select>
            )}
          </Field>
          <Field label="Useful life (months)" error={errors?.usefulLifeMonths}>
            {(control) => <input {...control} name="usefulLifeMonths" defaultValue={values.usefulLifeMonths} inputMode="numeric" className="field-input" />}
          </Field>
          <Field label="WDV rate (% a year)" error={errors?.wdvRatePercent} optional={method !== "WDV"}>
            {(control) => <input {...control} name="wdvRatePercent" defaultValue={values.wdvRatePercent} inputMode="decimal" className="field-input" />}
          </Field>
          <Field label="Residual value (% of cost)" error={errors?.residualPercent}>
            {(control) => <input {...control} name="residualPercent" defaultValue={values.residualPercent} inputMode="decimal" className="field-input" />}
          </Field>
          <Field label="Pro-rata in the first month" error={errors?.proRata}>
            {(control) => (
              <Select {...control} name="proRata" defaultValue={values.proRata}>
                <option value="DAY">By day</option>
                <option value="MONTH">Whole month</option>
              </Select>
            )}
          </Field>
          <Field label="Capitalise from (₹)" error={errors?.capitaliseMin} hint="Assets costing less are not depreciated.">
            {(control) => <input {...control} name="capitaliseMin" defaultValue={values.capitaliseMin} inputMode="decimal" className="field-input" />}
          </Field>
          <Field label="Low-stock level" error={errors?.lowStockLevel} optional>
            {(control) => <input {...control} name="lowStockLevel" defaultValue={values.lowStockLevel} inputMode="numeric" className="field-input" />}
          </Field>
        </div>
      </fieldset>
      <ResultMessage result={result} />
      <SubmitButton pending={pending}>{values.id === null ? "Add category" : "Save category"}</SubmitButton>
    </form>
  );
}
