"use client";

import { useState } from "react";
import { inspectAction } from "@/app/users/it-assets/actions-moves";
import { Select } from "@/features/ui/Field";
import { ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";
import { CONDITIONS } from "@/features/assets/movements/ReturnForm";

// v1.128.0 (spec §7): IT's inspection of an asset that came back, was found
// or came out of repair: Pass (available again, or back with its holder),
// Needs repair (a maintenance record is opened) or Damaged.
const RESULTS = [
  ["PASS", "Pass"],
  ["NEEDS_REPAIR", "Needs repair"],
  ["DAMAGED", "Damaged"],
] as const;

export function InspectForm({ assetId, label, condition }: { assetId: number; label: string; condition: string }) {
  const { result, pending, formRef, onSubmit } = useActionForm(inspectAction);
  const [outcome, setOutcome] = useState<string>("PASS");
  const id = `inspect-${assetId}`;
  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-2" aria-label={`Inspect ${label}`} data-testid={`inspect-form-${assetId}`}>
      <input type="hidden" name="assetId" value={assetId} />
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <label htmlFor={`${id}-result`} className="field-label">
            Result
          </label>
          <Select id={`${id}-result`} name="result" value={outcome} onChange={(event) => setOutcome(event.target.value)}>
            {RESULTS.map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor={`${id}-condition`} className="field-label">
            Condition
          </label>
          <Select id={`${id}-condition`} name="condition" key={outcome} defaultValue={outcome === "DAMAGED" ? "DAMAGED" : condition === "DAMAGED" ? "POOR" : condition}>
            {CONDITIONS.filter(([value]) => outcome !== "PASS" || value !== "DAMAGED").map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor={`${id}-note`} className="field-label">
            Note <span className="font-normal text-ink-faint">(optional)</span>
          </label>
          <input id={`${id}-note`} name="note" maxLength={1000} className="field-input" placeholder={outcome === "NEEDS_REPAIR" ? "What is wrong" : "Checked: …"} />
        </div>
      </div>
      <SubmitButton pending={pending} variant="secondary" className="btn-compact">
        Record inspection
      </SubmitButton>
      <ResultMessage result={result} />
    </form>
  );
}
