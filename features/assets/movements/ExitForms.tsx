"use client";

import Link from "next/link";
import { useState } from "react";
import { cancelExitAction, clearExitAction, receiveExitAction, releaseExitSeatsAction, startExitAction } from "@/app/users/it-assets/actions-moves";
import { Field, Select } from "@/features/ui/Field";
import { DateField } from "@/features/ui/DateField";
import { PersonSelect, type PersonChoice } from "@/features/ui/PersonSelect";
import { ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";
import { CONDITIONS } from "@/features/assets/movements/ReturnForm";

// v1.128.0 (spec §8 "employee exit clearance"): the forms of the exit pages.
export function StartExitForm({ people }: { people: PersonChoice[] }) {
  const { result, pending, formRef, onSubmit } = useActionForm(startExitAction, { resetOnSuccess: true });
  const [person, setPerson] = useState<number | null>(null);
  const fieldErrors = result && !result.ok ? result.fieldErrors : undefined;
  const clearanceId = result?.ok && typeof result.data?.clearanceId === "number" ? result.data.clearanceId : null;
  return (
    <form ref={formRef} onSubmit={onSubmit} onReset={() => setPerson(null)} className="space-y-4" data-testid="start-exit-form" aria-label="Start an exit clearance">
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Employee who is leaving" error={fieldErrors?.userId}>
          {(control) => <PersonSelect id={control.id} name="userId" options={people} value={person} onChange={setPerson} placeholder="Search employees…" ariaInvalid={Boolean(control["aria-invalid"])} ariaDescribedBy={control["aria-describedby"]} testId="exit-person" />}
        </Field>
        <Field label="Last working day" optional error={fieldErrors?.lastWorkingDay}>
          {(control) => <DateField id={control.id} name="lastWorkingDay" label="Last working day" invalid={Boolean(control["aria-invalid"])} describedBy={control["aria-describedby"]} />}
        </Field>
      </div>
      <Field label="Note" optional>
        {(control) => <textarea {...control} name="note" rows={2} maxLength={1000} className="field-input" placeholder="E.g. resigned; handover to Priya" />}
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pending={pending}>Start exit clearance</SubmitButton>
        <span className="text-caption text-ink-muted">While it is open, nothing new can be allocated or transferred to them.</span>
      </div>
      <ResultMessage result={result} inline />
      {clearanceId && (
        <p className="text-label">
          <Link href={`/users/it-assets/exit/${clearanceId}`} className="link">
            Open the clearance
          </Link>
        </p>
      )}
    </form>
  );
}

export function ReceiveAllForm({ clearanceId, count }: { clearanceId: number; count: number }) {
  const { result, pending, formRef, onSubmit, confirmBar } = useActionForm(receiveExitAction, {
    confirm: `All ${count} asset${count === 1 ? "" : "s"} they hold are received back (each goes to IT's inspection) and their licence seats are released.`,
    confirmTitle: "Receive everything?",
    confirmLabel: "Yes, receive all",
  });
  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-3" data-testid="exit-receive-form" aria-label="Receive all">
      <input type="hidden" name="clearanceId" value={clearanceId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Condition they came back in">
          {(control) => (
            <Select {...control} name="condition" defaultValue="GOOD">
              {CONDITIONS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Note" optional>
          {(control) => <input {...control} name="note" maxLength={500} className="field-input" placeholder="E.g. bag and charger received" />}
        </Field>
      </div>
      <SubmitButton pending={pending}>Receive all</SubmitButton>
      <ResultMessage result={result} inline />
      {confirmBar}
    </form>
  );
}

export function ReleaseSeatsForm({ clearanceId }: { clearanceId: number }) {
  const { result, pending, formRef, onSubmit } = useActionForm(releaseExitSeatsAction);
  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-2" aria-label="Release licence seats">
      <input type="hidden" name="clearanceId" value={clearanceId} />
      <SubmitButton pending={pending} variant="secondary" className="btn-compact">
        Release licence seats
      </SubmitButton>
      <ResultMessage result={result} />
    </form>
  );
}

export function ClearExitForm({ clearanceId, blocked }: { clearanceId: number; blocked: string | null }) {
  const { result, pending, formRef, onSubmit, confirmBar } = useActionForm(clearExitAction, { confirm: "The clearance is closed as cleared, and the employee and their manager are told. This can't be undone.", confirmTitle: "Clear this exit?", confirmLabel: "Yes, clear" });
  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-3" data-testid="exit-clear-form" aria-label="Clear the exit">
      <input type="hidden" name="clearanceId" value={clearanceId} />
      <Field label="Note" optional>
        {(control) => <input {...control} name="note" maxLength={500} className="field-input" placeholder="E.g. all returned in good condition" />}
      </Field>
      {blocked && <p className="text-label text-ink-muted">{blocked}</p>}
      <SubmitButton pending={pending}>Clear</SubmitButton>
      <ResultMessage result={result} inline />
      {confirmBar}
    </form>
  );
}

export function CancelExitForm({ clearanceId }: { clearanceId: number }) {
  const { result, pending, formRef, onSubmit, confirmBar } = useActionForm(cancelExitAction, { confirm: "The clearance is closed as cancelled (e.g. the employee is staying). Nothing is changed on their assets.", confirmTitle: "Cancel this clearance?", confirmLabel: "Yes, cancel it", confirmTone: "danger" });
  const fieldErrors = result && !result.ok ? result.fieldErrors : undefined;
  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-3" aria-label="Cancel the clearance">
      <input type="hidden" name="clearanceId" value={clearanceId} />
      <Field label="Reason" error={fieldErrors?.reason}>
        {(control) => <input {...control} name="reason" required minLength={5} maxLength={450} className="field-input" placeholder="E.g. resignation withdrawn" />}
      </Field>
      <SubmitButton pending={pending} variant="secondary">
        Cancel clearance
      </SubmitButton>
      <ResultMessage result={result} />
      {confirmBar}
    </form>
  );
}

export function PrintButton({ label = "Print" }: { label?: string }) {
  return (
    <button type="button" className="btn-secondary btn-compact print:hidden" onClick={() => window.print()}>
      {label}
    </button>
  );
}
