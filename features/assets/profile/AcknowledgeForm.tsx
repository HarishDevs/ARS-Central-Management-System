"use client";

import { Checkbox, Field } from "@/features/ui/Field";
import { FieldError, ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";
import { acknowledgeHandoverAction } from "@/app/users/it-assets/actions-core";

// v1.128.0 (spec §8): the employee acknowledges receipt of a handover, with
// the handover terms set by IT (the server records when and from where).
export function AcknowledgeForm({ handoverId, handoverNo, terms }: { handoverId: number; handoverNo: string; terms: string }) {
  const { result, pending, formRef, onSubmit } = useActionForm(acknowledgeHandoverAction);
  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-3" data-testid={`acknowledge-${handoverNo}`}>
      <input type="hidden" name="handoverId" value={handoverId} />
      <blockquote className="rounded-md border border-line bg-surface-muted px-3 py-2 text-label">{terms}</blockquote>
      <Checkbox name="agree" label={`I have received the assets on handover ${handoverNo} and accept these terms`} />
      <FieldError result={result} name="agree" />
      <Field id={`ack-note-${handoverId}`} label="Note" optional hint="Anything IT should know (e.g. a scratch on the lid).">
        {(control) => <input {...control} name="note" maxLength={500} className="field-input" />}
      </Field>
      <ResultMessage result={result} />
      <SubmitButton pending={pending}>Acknowledge receipt</SubmitButton>
    </form>
  );
}
