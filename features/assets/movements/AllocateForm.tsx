"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { FileText } from "lucide-react";
import { allocateAction } from "@/app/users/it-assets/actions-moves";
import { Field, Select } from "@/features/ui/Field";
import { DateField } from "@/features/ui/DateField";
import { PersonSelect, type PersonChoice } from "@/features/ui/PersonSelect";
import { FieldError, ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";
import { AssetStatusBadge } from "@/features/assets/AssetParts";

// v1.128.0 (spec §8): give one or more assets (accessories too) to one
// employee, with one handover document they acknowledge.
export interface StockAsset {
  id: number;
  assetTag: string | null;
  name: string;
  categoryName: string;
  isAccessory: boolean;
  status: string;
  locationName: string | null;
  serialNo: string | null;
}

export function AllocateForm({
  assets,
  more,
  people,
  departmentOf,
  departments,
  locations,
  preselected,
  today,
}: {
  assets: StockAsset[];
  more: boolean;
  people: PersonChoice[];
  departmentOf: Record<number, number | null>;
  departments: { id: number; name: string }[];
  locations: { id: number; name: string }[];
  preselected: number[];
  today: string;
}) {
  const { result, pending, formRef, onSubmit } = useActionForm(allocateAction);
  const [picked, setPicked] = useState<Set<number>>(() => new Set(preselected.filter((id) => assets.some((asset) => asset.id === id))));
  const [query, setQuery] = useState("");
  const [person, setPerson] = useState<number | null>(null);
  const [department, setDepartment] = useState<string>("");
  const shown = useMemo(() => {
    const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    return assets.filter((asset) => words.every((word) => `${asset.assetTag ?? ""} ${asset.name} ${asset.categoryName} ${asset.serialNo ?? ""} ${asset.locationName ?? ""}`.toLowerCase().includes(word)));
  }, [assets, query]);
  const main = shown.filter((asset) => !asset.isAccessory);
  const accessories = shown.filter((asset) => asset.isAccessory);
  const toggle = (id: number) =>
    setPicked((old) => {
      const next = new Set(old);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const choosePerson = (id: number | null) => {
    setPerson(id);
    // The department follows the employee's own unless changed.
    const own = id ? departmentOf[id] : null;
    setDepartment(own ? String(own) : "");
  };
  // Once allocated, the ticks are cleared (the assets leave the stock list).
  useEffect(() => {
    if (result?.ok) setPicked(new Set());
  }, [result]);
  const handoverId = result?.ok && typeof result.data?.handoverId === "number" ? result.data.handoverId : null;
  const handoverNo = result?.ok && typeof result.data?.handoverNo === "string" ? result.data.handoverNo : null;
  const fieldErrors = result && !result.ok ? result.fieldErrors : undefined;

  const list = (title: string, rows: StockAsset[], testId: string) => (
    <fieldset className="min-w-0" data-testid={testId}>
      <legend className="field-label">{title}</legend>
      {rows.length === 0 ? (
        <p className="text-label text-ink-muted">None matches.</p>
      ) : (
        <ul className="max-h-80 divide-y divide-line overflow-y-auto rounded-md border border-line">
          {rows.map((asset) => (
            <li key={asset.id}>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 hover:bg-surface-muted">
                <input type="checkbox" value={asset.id} checked={picked.has(asset.id)} onChange={() => toggle(asset.id)} className="h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">
                    {asset.assetTag} · {asset.name}
                  </span>
                  <span className="block truncate text-caption text-ink-muted">
                    {[asset.categoryName, asset.serialNo ? `S/N ${asset.serialNo}` : null, asset.locationName].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <AssetStatusBadge status={asset.status} />
              </label>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );

  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-5" data-testid="allocate-form" aria-label="Allocate assets">
      {/* The ticked assets are sent even when a search hides some of them. */}
      {[...picked].map((id) => (
        <input key={id} type="hidden" name="assetId" value={id} />
      ))}
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Employee" error={fieldErrors?.userId}>
          {(control) => <PersonSelect id={control.id} name="userId" options={people} value={person} onChange={choosePerson} placeholder="Search active employees…" ariaInvalid={Boolean(control["aria-invalid"])} ariaDescribedBy={control["aria-describedby"]} testId="allocate-person" />}
        </Field>
        <Field label="Department" hint="Defaults to the employee's department." optional>
          {(control) => (
            <Select {...control} name="departmentId" value={department} onChange={(event) => setDepartment(event.target.value)}>
              <option value="">The employee’s department</option>
              {departments.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Location" hint="Leave as is to keep each asset's current location." optional>
          {(control) => (
            <Select {...control} name="locationId" defaultValue="">
              <option value="">Keep each asset’s location</option>
              {locations.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Expected return date" optional error={fieldErrors?.expectedReturnOn}>
          {(control) => <DateField id={control.id} name="expectedReturnOn" label="Expected return date" min={today} invalid={Boolean(control["aria-invalid"])} describedBy={control["aria-describedby"]} />}
        </Field>
      </div>
      <Field label="Note" optional>
        {(control) => <textarea {...control} name="note" rows={2} maxLength={500} className="field-input" placeholder="E.g. for the new joiner in Sales" />}
      </Field>

      <div className="space-y-3">
        <Field label="Find assets in stock" hint="Available and reserved assets. Type an Asset ID, name, serial number or location.">
          {(control) => <input {...control} type="search" className="field-input" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search stock…" data-testid="allocate-search" />}
        </Field>
        {more && <p className="text-caption text-ink-muted">Only the first 500 in stock are listed; search to narrow them.</p>}
        <div className="grid gap-4 lg:grid-cols-2">
          {list("Assets", main, "allocate-assets")}
          {list("Accessories", accessories, "allocate-accessories")}
        </div>
        <FieldError result={result} name="assetIds" />
        <p className="text-label text-ink-muted" role="status" aria-live="polite">
          {picked.size === 0 ? "Nothing ticked yet." : `${picked.size} ticked.`}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pending={pending}>Allocate{picked.size > 1 ? ` ${picked.size} assets` : ""}</SubmitButton>
      </div>
      <ResultMessage result={result} inline />
      {handoverId && (
        <p className="flex flex-wrap items-center gap-2 text-label" data-testid="allocate-handover">
          <FileText aria-hidden="true" className="h-4 w-4 text-ink-muted" />
          Handover {handoverNo}:
          <Link href={`/api/it-assets/handover/${handoverId}`} target="_blank" rel="noopener" className="link" prefetch={false}>
            open the handover document (PDF)
          </Link>
        </p>
      )}
    </form>
  );
}
