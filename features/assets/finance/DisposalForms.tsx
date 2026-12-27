"use client";

import { useId } from "react";
import { DateField } from "@/features/ui/DateField";
import { Field, Select } from "@/features/ui/Field";
import { ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";
import { completeDisposalAction, requestDisposalAction, requestRetirementAction } from "@/app/users/it-assets/actions-finance";

// v1.128.0 (spec §7, §20): ask to retire / write off, ask to dispose, and
// complete an approved disposal. Each request goes through the approval
// engine; the asset changes only once approved (checked on the server).

type Pick = { id: number; assetTag: string; name: string };

function AssetIdField({ name, choices, defaultValue, error }: { name: string; choices: Pick[]; defaultValue: string; error?: string }) {
  const listId = useId();
  return (
    <Field label="Asset ID" error={error} hint="Type or pick the Asset ID.">
      {(control) => (
        <>
          <input {...control} name={name} list={listId} required defaultValue={defaultValue} autoCapitalize="characters" autoComplete="off" className="field-input" placeholder="e.g. ARS-LAP-00012" />
          <datalist id={listId}>
            {choices.map((choice) => (
              <option key={choice.id} value={choice.assetTag}>
                {choice.name}
              </option>
            ))}
          </datalist>
        </>
      )}
    </Field>
  );
}

export function RetireForm({ retireChoices, writeOffChoices, defaultTag }: { retireChoices: Pick[]; writeOffChoices: Pick[]; defaultTag: string }) {
  const { result, pending, onSubmit } = useActionForm(requestRetirementAction, { resetOnSuccess: true });
  const errors = result && !result.ok ? result.fieldErrors : undefined;
  return (
    <form onSubmit={onSubmit} className="space-y-4" aria-label="Ask to retire or write off" data-testid="retire-form">
      <Field label="What" hint="Retire: an available or damaged asset leaves service. Write off: a missing asset is taken off the books.">
        {(control) => (
          <Select {...control} name="kind" defaultValue="RETIRE">
            <option value="RETIRE">Retire</option>
            <option value="WRITE_OFF">Write off (missing)</option>
          </Select>
        )}
      </Field>
      <AssetIdField name="assetTag" choices={[...retireChoices, ...writeOffChoices]} defaultValue={defaultTag} error={errors?.assetTag} />
      <Field label="Reason" error={errors?.reason}>
        {(control) => <textarea {...control} name="reason" required rows={2} maxLength={1000} className="field-input" />}
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pending={pending}>Send for approval</SubmitButton>
        <ResultMessage result={result} />
      </div>
    </form>
  );
}

export function DisposeForm({ choices, defaultTag, financial }: { choices: Pick[]; defaultTag: string; financial: boolean }) {
  const { result, pending, onSubmit } = useActionForm(requestDisposalAction, { resetOnSuccess: true });
  const errors = result && !result.ok ? result.fieldErrors : undefined;
  return (
    <form onSubmit={onSubmit} className="space-y-4" aria-label="Ask to dispose" data-testid="dispose-form">
      <AssetIdField name="assetTag" choices={choices} defaultValue={defaultTag} error={errors?.assetTag} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Method" error={errors?.method}>
          {(control) => (
            <Select {...control} name="method" required defaultValue="">
              <option value="" disabled>
                Choose…
              </option>
              <option value="SALE">Sale</option>
              <option value="SCRAP">Scrap</option>
              <option value="DONATION">Donation</option>
              <option value="BUYBACK">Buy-back</option>
              <option value="E_WASTE">E-waste</option>
            </Select>
          )}
        </Field>
        <Field label="Expected value (₹)" error={errors?.proposedValue} hint={financial ? "0 if nothing is expected." : "0 if nothing is expected (Finance sees the book value)."}>
          {(control) => <input {...control} name="proposedValue" inputMode="decimal" defaultValue="0" className="field-input" />}
        </Field>
      </div>
      <Field label="Buyer or vendor" optional>
        {(control) => <input {...control} name="buyer" maxLength={200} className="field-input" />}
      </Field>
      <Field label="Reason" error={errors?.reason}>
        {(control) => <textarea {...control} name="reason" required rows={2} maxLength={1000} className="field-input" />}
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pending={pending}>Send for approval</SubmitButton>
        <ResultMessage result={result} />
      </div>
    </form>
  );
}

export function CompleteDisposalForm({ disposalId, today, disposalNo }: { disposalId: number; today: string; disposalNo: string }) {
  const { result, pending, onSubmit, formRef, confirmBar } = useActionForm(completeDisposalAction, { confirm: "The asset becomes disposed. This is final and can't be undone.", confirmTitle: `Complete ${disposalNo}?`, confirmLabel: "Complete", confirmTone: "danger" });
  const errors = result && !result.ok ? result.fieldErrors : undefined;
  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-3" aria-label={`Complete ${disposalNo}`} data-testid={`complete-${disposalNo}`}>
      <input type="hidden" name="disposalId" value={disposalId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Final value received (₹)" error={errors?.finalValue}>
          {(control) => <input {...control} name="finalValue" inputMode="decimal" required defaultValue="0" className="field-input" />}
        </Field>
        <Field label="Disposed on" error={errors?.disposedOn}>
          {(control) => <DateField id={control.id} name="disposedOn" label="Disposed on" required defaultValue={today} max={today} invalid={Boolean(errors?.disposedOn)} />}
        </Field>
      </div>
      <label className="flex items-start gap-2 text-label">
        <input type="checkbox" name="dataWiped" className="mt-1 h-4 w-4" required /> The data on it has been wiped (or it holds no data)
      </label>
      {errors?.dataWiped && <p className="text-caption text-danger-600">{errors.dataWiped}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pending={pending} className="btn-compact">
          Complete the disposal
        </SubmitButton>
        <ResultMessage result={result} inline />
      </div>
      {confirmBar}
    </form>
  );
}
