"use client";

import { DateField } from "@/features/ui/DateField";
import { Field, Select } from "@/features/ui/Field";
import { PeoplePicker, type PersonOption } from "@/features/ui/PeoplePicker";
import { FieldError, ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";
import { approveReconciliationAction, cancelAuditAction, createAuditAction, resolveAuditItemAction, startAuditAction, submitAuditAction } from "@/app/users/it-assets/actions-finance";

// v1.128.0 (spec §12): the physical-audit forms (create, start, cancel,
// submit, resolve a discrepancy, approve the reconciliation). Every rule is
// checked again on the server.

type Option = { id: number; name: string };

export function CreateAuditForm({ locations, departments, people, today }: { locations: Option[]; departments: Option[]; people: PersonOption[]; today: string }) {
  const { result, pending, onSubmit } = useActionForm(createAuditAction);
  const errors = result && !result.ok ? result.fieldErrors : undefined;
  return (
    <form onSubmit={onSubmit} className="max-w-form space-y-5" aria-label="New physical audit" data-testid="create-audit">
      <Field label="Title" error={errors?.title}>
        {(control) => <input {...control} name="title" required maxLength={200} className="field-input" placeholder="e.g. Head office, December 2026" />}
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Location" optional hint="Assets recorded at this location are expected." error={errors?.locationId}>
          {(control) => (
            <Select {...control} name="locationId" defaultValue="">
              <option value="">Any location</option>
              {locations.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Department" optional hint="Assets of this department are expected." error={errors?.departmentId}>
          {(control) => (
            <Select {...control} name="departmentId" defaultValue="">
              <option value="">Any department</option>
              {departments.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Starts on" error={errors?.startsOn}>
          {(control) => <DateField id={control.id} name="startsOn" label="Starts on" required defaultValue={today} invalid={Boolean(errors?.startsOn)} />}
        </Field>
        <Field label="Due on" error={errors?.dueOn}>
          {(control) => <DateField id={control.id} name="dueOn" label="Due on" required defaultValue={today} min={today} invalid={Boolean(errors?.dueOn)} />}
        </Field>
      </div>
      <div>
        <PeoplePicker name="auditorIds" options={people} label="Auditors" help="The people who scan the assets on their phones." required invalid={Boolean(errors?.auditorIds)} />
        <FieldError result={result} name="auditorIds" />
      </div>
      <p className="text-label text-ink-muted">The expected list is every registered, in-service asset matching the location and department, with where it should be and who should have it. It is taken again when the audit starts.</p>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pending={pending}>Create audit</SubmitButton>
        <ResultMessage result={result} />
      </div>
    </form>
  );
}

export function StartAuditForm({ auditId }: { auditId: number }) {
  const { result, pending, onSubmit, formRef, confirmBar } = useActionForm(startAuditAction, { confirm: "The expected list is taken again now, and auditors can start scanning.", confirmTitle: "Start the audit?", confirmLabel: "Start" });
  return (
    <form ref={formRef} onSubmit={onSubmit} className="flex flex-wrap items-center gap-3" aria-label="Start the audit">
      <input type="hidden" name="auditId" value={auditId} />
      <SubmitButton pending={pending} className="btn-compact">
        Start the audit
      </SubmitButton>
      <ResultMessage result={result} inline />
      {confirmBar}
    </form>
  );
}

export function SubmitAuditForm({ auditId, pending: pendingCount }: { auditId: number; pending: number }) {
  const { result, pending, onSubmit, formRef, confirmBar } = useActionForm(submitAuditAction, {
    confirm: pendingCount ? `${pendingCount} expected asset${pendingCount === 1 ? " has" : "s have"} not been scanned and will be marked missing in this audit. Scanning stops.` : "Scanning stops and the audit goes for reconciliation.",
    confirmTitle: "Submit the audit?",
    confirmLabel: "Submit",
  });
  return (
    <form ref={formRef} onSubmit={onSubmit} className="flex flex-wrap items-center gap-3" aria-label="Submit the audit">
      <input type="hidden" name="auditId" value={auditId} />
      <SubmitButton pending={pending} className="btn-compact">
        Submit the audit
      </SubmitButton>
      <ResultMessage result={result} inline />
      {confirmBar}
    </form>
  );
}

export function CancelAuditForm({ auditId }: { auditId: number }) {
  const { result, pending, onSubmit } = useActionForm(cancelAuditAction);
  return (
    <form onSubmit={onSubmit} className="space-y-2" aria-label="Cancel the audit">
      <input type="hidden" name="auditId" value={auditId} />
      <Field label="Reason for cancelling" error={result && !result.ok ? result.fieldErrors?.reason : undefined}>
        {(control) => <input {...control} name="reason" maxLength={1000} className="field-input" />}
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pending={pending} variant="secondary" className="btn-compact">
          Cancel the audit
        </SubmitButton>
        <ResultMessage result={result} inline />
      </div>
    </form>
  );
}

const RESOLUTION_CHOICES: Record<string, { value: string; label: string }[]> = {
  MISMATCH: [
    { value: "ACCEPT_FOUND", label: "Accept what was found (update location / department)" },
    { value: "KEEP_RECORD", label: "Keep the record as it is" },
    { value: "NO_ACTION", label: "No action" },
  ],
  UNEXPECTED: [
    { value: "ACCEPT_FOUND", label: "Accept what was found (update location / department)" },
    { value: "KEEP_RECORD", label: "Keep the record as it is" },
    { value: "NO_ACTION", label: "No action" },
  ],
  MISSING: [
    { value: "MARK_MISSING", label: "Mark the asset missing" },
    { value: "KEEP_RECORD", label: "Keep the record as it is" },
    { value: "NO_ACTION", label: "No action" },
  ],
};

export function ResolveItemForm({ auditId, itemId, result: itemResult, holderDiffers }: { auditId: number; itemId: number; result: string; holderDiffers: boolean }) {
  const { result, pending, onSubmit } = useActionForm(resolveAuditItemAction);
  const choices = RESOLUTION_CHOICES[itemResult] ?? [];
  return (
    <form onSubmit={onSubmit} className="space-y-2" aria-label="Resolve the discrepancy" data-testid={`resolve-${itemId}`}>
      <input type="hidden" name="auditId" value={auditId} />
      <input type="hidden" name="itemId" value={itemId} />
      <label className="sr-only" htmlFor={`resolution-${itemId}`}>
        Resolution
      </label>
      <select id={`resolution-${itemId}`} name="resolution" required defaultValue="" className="field-input field-compact">
        <option value="" disabled>
          Choose…
        </option>
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
      <label className="sr-only" htmlFor={`note-${itemId}`}>
        Note
      </label>
      <input id={`note-${itemId}`} name="note" maxLength={500} placeholder="Note (optional)" className="field-input field-compact" />
      {holderDiffers && <p className="text-caption text-warning-700">Found with a different person: accepting is refused. Keep the record and raise a transfer (with its approval) from the asset&apos;s page.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton pending={pending} variant="secondary" className="btn-compact">
          Resolve
        </SubmitButton>
        <ResultMessage result={result} inline />
      </div>
    </form>
  );
}

export function ApproveReconciliationForm({ auditId, unresolved }: { auditId: number; unresolved: number }) {
  const { result, pending, onSubmit, formRef, confirmBar } = useActionForm(approveReconciliationAction, { confirm: "The audit closes and each audited asset's history records the result.", confirmTitle: "Approve the reconciliation?", confirmLabel: "Approve" });
  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-3" aria-label="Approve the reconciliation" data-testid="approve-reconciliation">
      <input type="hidden" name="auditId" value={auditId} />
      <Field label="Note" optional>
        {(control) => <textarea {...control} name="note" rows={2} maxLength={1000} className="field-input" />}
      </Field>
      {unresolved > 0 && (
        <p className="text-label text-warning-700">
          {unresolved} discrepanc{unresolved === 1 ? "y needs" : "ies need"} a resolution first.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pending={pending}>Approve the reconciliation</SubmitButton>
        <ResultMessage result={result} inline />
      </div>
      {confirmBar}
    </form>
  );
}
