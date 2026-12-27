"use client";

import { Printer } from "lucide-react";
import { markLabelsPrintedAction } from "@/app/users/it-assets/actions-moves";
import { ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";

// v1.128.0 (spec §9): print the sheet (the browser's print dialog), then
// record it ("Mark as printed" adds LABEL_PRINTED to each asset's history).
export function LabelActions({ ids }: { ids: number[] }) {
  const { result, pending, formRef, onSubmit } = useActionForm(markLabelsPrintedAction);
  return (
    <form ref={formRef} onSubmit={onSubmit} className="flex flex-wrap items-center gap-2 print:hidden" aria-label="Print the labels">
      <input type="hidden" name="ids" value={ids.join(",")} />
      <button type="button" className="btn-primary" onClick={() => window.print()} data-testid="labels-print">
        <Printer aria-hidden="true" className="h-4 w-4" /> Print
      </button>
      <SubmitButton pending={pending} variant="secondary">
        Mark as printed
      </SubmitButton>
      <ResultMessage result={result} />
    </form>
  );
}
