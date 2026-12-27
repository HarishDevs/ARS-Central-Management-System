"use client";

import { Field, Select } from "@/features/ui/Field";
import { FileListInput } from "@/features/ui/FileListInput";
import { FieldError, ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";
import { changeStatusAction, discardDraftAction, uploadAssetDocumentsAction } from "@/app/users/it-assets/actions-core";
import { ACCEPT_ATTRIBUTE } from "@/server/attachments/files";

// v1.128.0: the small forms of an asset's profile: a manual status step,
// adding documents, and throwing a draft away.

// Only the steps the lifecycle allows from the asset's current status are offered (the server checks again).
export function StatusStepForm({ assetId, steps }: { assetId: number; steps: { action: string; label: string; needsNote: boolean }[] }) {
  const { result, pending, formRef, onSubmit } = useActionForm(changeStatusAction, { resetOnSuccess: true });
  if (!steps.length) return <p className="text-label text-ink-muted">No manual status step is possible from the current status; it changes through its workflow.</p>;
  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-3" data-testid="status-step-form">
      <input type="hidden" name="assetId" value={assetId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="status-action" label="Step">
          {(control) => (
            <Select {...control} name="action" required defaultValue={steps[0]?.action}>
              {steps.map((step) => (
                <option key={step.action} value={step.action}>
                  {step.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="status-note" label="Note" optional hint="Required for Marked missing and Marked damaged: say what happened." error={result && !result.ok ? result.fieldErrors?.note : undefined}>
          {(control) => <input {...control} name="note" maxLength={500} className="field-input" />}
        </Field>
      </div>
      <ResultMessage result={result} />
      <SubmitButton pending={pending} variant="secondary">
        Change status
      </SubmitButton>
    </form>
  );
}

export function DocumentUploadForm({ assetId }: { assetId: number }) {
  const { result, pending, formRef, onSubmit } = useActionForm(uploadAssetDocumentsAction, { resetOnSuccess: true });
  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-3" data-testid="asset-document-form">
      <input type="hidden" name="assetId" value={assetId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="doc-purpose" label="Kind of document" error={result && !result.ok ? result.fieldErrors?.purpose : undefined}>
          {(control) => (
            <Select {...control} name="purpose" defaultValue="INVOICE">
              <option value="INVOICE">Invoice (finance only can open it)</option>
              <option value="IMAGE">Photo</option>
              <option value="WARRANTY">Warranty card</option>
              <option value="OTHER">Other document</option>
            </Select>
          )}
        </Field>
        <Field id="doc-files" label="Files" hint="PDF or image files, up to 10 MB each.">
          {(control) => <FileListInput id={control.id} name="attachments" accept={ACCEPT_ATTRIBUTE} maxFiles={10} ariaLabel="Choose documents to add" testId="asset-doc-files" />}
        </Field>
      </div>
      <FieldError result={result} name="attachments" />
      <ResultMessage result={result} />
      <SubmitButton pending={pending}>Add documents</SubmitButton>
    </form>
  );
}

export function DiscardDraftForm({ assetId }: { assetId: number }) {
  const { result, pending, formRef, onSubmit, confirmBar } = useActionForm(discardDraftAction, {
    confirm: "The draft is removed from the register (its history is kept). This can't be undone.",
    confirmTitle: "Discard this draft?",
    confirmLabel: "Discard draft",
    confirmTone: "danger",
  });
  return (
    <form ref={formRef} onSubmit={onSubmit} className="inline-flex flex-col gap-2">
      <input type="hidden" name="assetId" value={assetId} />
      <button type="submit" disabled={pending} className="btn-secondary btn-compact text-danger-600">
        Discard draft
      </button>
      <ResultMessage result={result} />
      {confirmBar}
    </form>
  );
}
