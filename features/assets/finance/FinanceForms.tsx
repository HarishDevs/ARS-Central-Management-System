"use client";

import { Field, Select } from "@/features/ui/Field";
import { ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";
import { computePeriodAction, submitPeriodAction } from "@/app/users/it-assets/actions-finance";

// v1.128.0 (spec §10): compute a month's book depreciation and send it for
// approval. The server checks the capability, the month order and the lock.

export function ComputePeriodForm({ months, defaultMonth }: { months: { value: string; label: string }[]; defaultMonth: string }) {
  const { result, pending, onSubmit } = useActionForm(computePeriodAction);
  return (
    <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-3" aria-label="Compute a month" data-testid="compute-period">
      <Field label="Month" error={result && !result.ok ? result.fieldErrors?.month : undefined}>
        {(control) => (
          <Select {...control} name="month" required defaultValue={defaultMonth}>
            {months.map((month) => (
              <option key={month.value} value={month.value}>
                {month.label}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <SubmitButton pending={pending}>Compute</SubmitButton>
      <div className="w-full">
        <ResultMessage result={result} />
      </div>
    </form>
  );
}

export function SubmitPeriodForm({ periodId, rowVersion, month }: { periodId: number; rowVersion: number; month: string }) {
  const { result, pending, onSubmit, formRef, confirmBar } = useActionForm(submitPeriodAction, {
    confirm: `Once approved, ${month} is locked for ever: it can't be computed again, and any later correction posts as an adjustment in a later month.`,
    confirmTitle: `Send ${month} for approval?`,
    confirmLabel: "Send for approval",
  });
  return (
    <form ref={formRef} onSubmit={onSubmit} className="flex flex-wrap items-center gap-3" aria-label="Send for approval" data-testid="submit-period">
      <input type="hidden" name="periodId" value={periodId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      <SubmitButton pending={pending} className="btn-compact">
        Send for approval
      </SubmitButton>
      <ResultMessage result={result} inline />
      {confirmBar}
    </form>
  );
}
