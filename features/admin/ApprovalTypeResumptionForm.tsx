"use client";

import { ResumptionField } from "@/features/admin/ResumptionField";
import { ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";
import type { ActionResult } from "@/lib/http/action-result";
import type { ResubmitPolicy } from "@/lib/approvals/resumption";

// v1.132.0 (D-861): edit one approval type's "Approval resumption behaviour"
// (used for the IT Assets approval types). The action checks the permission
// and the value again on the server.
export function ApprovalTypeResumptionForm({
  action,
  hidden,
  value,
  idPrefix,
  testId,
}: {
  action: (previous: ActionResult | null, formData: FormData) => Promise<ActionResult>;
  hidden: Record<string, string>;
  value: ResubmitPolicy;
  idPrefix: string;
  testId?: string;
}) {
  const { result, pending, formRef, onSubmit } = useActionForm(action);
  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-2" data-testid={testId}>
      {Object.entries(hidden).map(([name, hiddenValue]) => (
        <input key={name} type="hidden" name={name} value={hiddenValue} />
      ))}
      <ResumptionField value={value} idPrefix={idPrefix} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pending={pending} variant="secondary">
          Save behaviour
        </SubmitButton>
        <ResultMessage result={result} inline />
      </div>
    </form>
  );
}
