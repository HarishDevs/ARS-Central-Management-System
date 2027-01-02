import { RESUBMIT_POLICIES, RESUMPTION_FIELD_LABEL, RESUMPTION_HELP, RESUMPTION_LABEL, type ResubmitPolicy } from "@/lib/approvals/resumption";

// v1.132.0 (D-861): the mandatory "Approval resumption behaviour" radio on an
// approval type's set-up. Plain radios named `resubmitPolicy` (the form's
// FormData carries the choice); the server checks it again.
const TYPE_NOTE = "What happens after an approver asks for changes and the requester resubmits. Applies to requests submitted from now on; requests already submitted keep the behaviour they were submitted with.";

export function ResumptionField({ value, idPrefix = "resumption", disabled = false, note = TYPE_NOTE }: { value: ResubmitPolicy; idPrefix?: string; disabled?: boolean; note?: string }) {
  return (
    <fieldset className="space-y-2" data-testid={`${idPrefix}-field`} aria-describedby={`${idPrefix}-note`}>
      <legend className="field-label">
        {RESUMPTION_FIELD_LABEL} <span className="text-danger-600" aria-hidden="true">*</span>
      </legend>
      <p id={`${idPrefix}-note`} className="text-caption text-ink-muted">
        {note}
      </p>
      <div className="grid gap-2 md:grid-cols-2">
        {RESUBMIT_POLICIES.map((policy) => (
          <label key={policy} htmlFor={`${idPrefix}-${policy}`} className="flex cursor-pointer gap-2 rounded-md border border-line bg-surface px-3 py-2.5 has-[:checked]:border-primary-600 has-[:checked]:bg-primary-50/40">
            <input id={`${idPrefix}-${policy}`} type="radio" name="resubmitPolicy" value={policy} defaultChecked={value === policy} required disabled={disabled} className="mt-1 shrink-0" />
            <span className="min-w-0">
              <span className="block text-label font-medium">
                {RESUMPTION_LABEL[policy]}
                {policy === "BEGINNING" ? <span className="ml-1.5 text-caption font-normal text-ink-muted">(default)</span> : null}
              </span>
              <span className="mt-0.5 block text-caption text-ink-muted">{RESUMPTION_HELP[policy]}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
