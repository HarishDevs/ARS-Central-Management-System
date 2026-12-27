"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { returnAction } from "@/app/users/it-assets/actions-moves";
import { Field, Select } from "@/features/ui/Field";
import { PersonSelect, type PersonChoice } from "@/features/ui/PersonSelect";
import { FieldError, ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";
import { AssetStatusBadge } from "@/features/assets/AssetParts";

// v1.128.0 (spec §8 "return workflows"): pick who is giving assets back,
// tick what came back, the condition and the reason. The allocation closes
// (kept in history) and each asset waits for IT's inspection.
export function HolderPicker({ holders, holderId, path }: { holders: PersonChoice[]; holderId: number | null; path: string }) {
  const router = useRouter();
  return (
    <div className="max-w-md">
      <label className="field-label" htmlFor="return-holder">
        Who is returning assets?
      </label>
      <PersonSelect id="return-holder" options={holders} value={holderId} onChange={(id) => router.push(id ? `${path}&holder=${id}` : path)} placeholder="Search people holding assets…" testId="return-holder" />
    </div>
  );
}

export const CONDITIONS = [
  ["GOOD", "Good"],
  ["NEW", "As new"],
  ["FAIR", "Fair (signs of use)"],
  ["POOR", "Poor (works, worn)"],
  ["DAMAGED", "Damaged"],
] as const;
const REASONS = [
  ["NOT_NEEDED", "Not needed any more"],
  ["REPLACEMENT", "Being replaced"],
  ["REPAIR", "Needs repair"],
  ["EXIT", "Leaving the company"],
  ["OTHER", "Other"],
] as const;

export interface HeldRow {
  assetId: number;
  label: string;
  categoryName: string;
  status: string;
  since: string;
  handover: string | null;
}

export function ReturnForm({ held, preselected }: { held: HeldRow[]; preselected: number | null }) {
  const { result, pending, formRef, onSubmit } = useActionForm(returnAction, { resetOnSuccess: true });
  const [picked, setPicked] = useState<Set<number>>(() => new Set(preselected && held.some((row) => row.assetId === preselected) ? [preselected] : []));
  const toggle = (id: number) =>
    setPicked((old) => {
      const next = new Set(old);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const fieldErrors = result && !result.ok ? result.fieldErrors : undefined;
  return (
    <form ref={formRef} onSubmit={onSubmit} onReset={() => setPicked(new Set())} className="space-y-5" data-testid="return-form" aria-label="Receive a return">
      <fieldset>
        <legend className="field-label">What they are giving back</legend>
        <div className="mb-2 flex flex-wrap gap-3 text-label">
          <button type="button" className="link" onClick={() => setPicked(new Set(held.map((row) => row.assetId)))}>
            Tick all
          </button>
          <button type="button" className="link" onClick={() => setPicked(new Set())}>
            Clear
          </button>
        </div>
        <ul className="divide-y divide-line rounded-md border border-line">
          {held.map((row) => (
            <li key={row.assetId}>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 hover:bg-surface-muted">
                <input type="checkbox" name="assetId" value={row.assetId} checked={picked.has(row.assetId)} onChange={() => toggle(row.assetId)} className="h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{row.label}</span>
                  <span className="block truncate text-caption text-ink-muted">{[row.categoryName, `since ${row.since}`, row.handover].filter(Boolean).join(" · ")}</span>
                </span>
                <AssetStatusBadge status={row.status} />
              </label>
            </li>
          ))}
        </ul>
        <FieldError result={result} name="assetId" />
      </fieldset>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Condition it came back in" error={fieldErrors?.condition}>
          {(control) => (
            <Select {...control} name="condition" defaultValue="GOOD" required>
              {CONDITIONS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Reason">
          {(control) => (
            <Select {...control} name="reason" defaultValue="NOT_NEEDED">
              {REASONS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <Field label="Note" optional>
        {(control) => <textarea {...control} name="note" rows={2} maxLength={1000} className="field-input" placeholder="E.g. charger missing" />}
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pending={pending}>Receive {picked.size > 1 ? `${picked.size} assets` : "return"}</SubmitButton>
        <span className="text-caption text-ink-muted">Received assets go to the inspection queue; they are not available until IT passes them.</span>
      </div>
      <ResultMessage result={result} inline />
    </form>
  );
}
