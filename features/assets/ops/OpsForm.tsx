"use client";

import { useState } from "react";
import { Checkbox, ErrorSummary, Field, Select } from "@/features/ui/Field";
import { DateField } from "@/features/ui/DateField";
import { PersonSelect, type PersonChoice } from "@/features/ui/PersonSelect";
import { ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";
import type { ActionResult } from "@/lib/http/action-result";

// v1.128.0 (worker B): one form for the IT Assets operations pages. The page
// (a server component) describes the fields as plain data; this draws them
// with the shared controls (Field, Select, DateField, PersonSelect, Checkbox,
// field-input), sends them to the server action and shows the result: field
// messages under each field, a summary of them, success as a toast.

type Action = (previous: ActionResult | null, formData: FormData) => Promise<ActionResult>;

export type OpsField =
  | { kind: "text" | "number" | "email" | "tel"; name: string; label: string; value?: string; hint?: string; optional?: boolean; maxLength?: number; placeholder?: string; mono?: boolean; wide?: boolean; inputMode?: "decimal" | "numeric" }
  | { kind: "textarea"; name: string; label: string; value?: string; hint?: string; optional?: boolean; maxLength?: number; rows?: number; wide?: boolean; mono?: boolean }
  | { kind: "select"; name: string; label: string; value?: string; hint?: string; optional?: boolean; options: { value: string; label: string }[]; empty?: string; wide?: boolean }
  | { kind: "date"; name: string; label: string; value?: string; hint?: string; optional?: boolean; wide?: boolean }
  | { kind: "person"; name: string; label: string; value?: number | null; hint?: string; optional?: boolean; options: PersonChoice[]; wide?: boolean }
  | { kind: "checkbox"; name: string; label: string; checked?: boolean; hint?: string; wide?: boolean }
  | { kind: "checks"; name: string; label: string; values?: string[]; hint?: string; options: { value: string; label: string }[]; wide?: boolean }
  | { kind: "hidden"; name: string; value: string }
  | { kind: "note"; text: string; tone?: "info" | "warning" };

export interface OpsFormProps {
  action: Action;
  fields: OpsField[];
  submitLabel: string;
  confirm?: string;
  confirmTitle?: string;
  confirmLabel?: string;
  danger?: boolean;
  resetOnSuccess?: boolean;
  compact?: boolean;
  secondary?: boolean;
  testId?: string;
  columns?: 1 | 2;
}

function Control({ field, result }: { field: Exclude<OpsField, { kind: "hidden" } | { kind: "note" }>; result: ActionResult | null }) {
  const error = result && !result.ok ? result.fieldErrors?.[field.name] : undefined;
  const span = field.wide ? "sm:col-span-2" : "";
  if (field.kind === "checkbox") {
    return (
      <div className={span}>
        <Checkbox name={field.name} label={field.label} hint={field.hint} defaultChecked={field.checked} value="on" />
        {error && <p className="mt-1 text-caption text-danger-600">{error}</p>}
      </div>
    );
  }
  if (field.kind === "checks") {
    return (
      <fieldset className={span}>
        <legend className="field-label">{field.label}</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {field.options.map((option) => (
            <Checkbox key={option.value} name={field.name} value={option.value} label={option.label} defaultChecked={field.values?.includes(option.value)} />
          ))}
        </div>
        {field.hint && <p className="mt-1 text-caption text-ink-muted">{field.hint}</p>}
        {error && <p className="mt-1 text-caption text-danger-600">{error}</p>}
      </fieldset>
    );
  }
  return (
    <Field label={field.label} hint={field.hint} error={error} optional={"optional" in field ? field.optional : undefined} className={span}>
      {(control) => {
        switch (field.kind) {
          case "textarea":
            return <textarea {...control} name={field.name} defaultValue={field.value ?? ""} rows={field.rows ?? 3} maxLength={field.maxLength} className={`field-input ${field.mono ? "font-mono" : ""}`} />;
          case "select":
            return (
              <Select {...control} name={field.name} defaultValue={field.value ?? ""}>
                {field.empty !== undefined && <option value="">{field.empty}</option>}
                {field.options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            );
          case "date":
            return <DateField id={control.id} name={field.name} label={field.label} defaultValue={field.value ?? ""} invalid={Boolean(error)} describedBy={control["aria-describedby"]} />;
          case "person":
            return <PersonSelect id={control.id} name={field.name} options={field.options} defaultValue={field.value ?? null} emptyLabel={field.optional ? "Nobody" : undefined} ariaInvalid={Boolean(error)} ariaDescribedBy={control["aria-describedby"]} />;
          default:
            return (
              <input
                {...control}
                type={field.kind === "number" ? "text" : field.kind}
                inputMode={field.kind === "number" ? (field.inputMode ?? "decimal") : undefined}
                name={field.name}
                defaultValue={field.value ?? ""}
                maxLength={field.maxLength}
                placeholder={field.placeholder}
                className={`field-input ${field.mono ? "font-mono" : ""}`}
              />
            );
        }
      }}
    </Field>
  );
}

export function OpsForm({ action, fields, submitLabel, confirm, confirmTitle, confirmLabel, danger, resetOnSuccess, compact, secondary, testId, columns = 2 }: OpsFormProps) {
  const { result, pending, formRef, onSubmit, confirmBar } = useActionForm(action, { confirm, confirmTitle, confirmLabel, confirmTone: danger ? "danger" : "primary", resetOnSuccess });
  const labels = Object.fromEntries(fields.filter((field): field is Extract<OpsField, { label: string }> => "label" in field).map((field) => [field.name, field.label]));
  const visible = fields.filter((field) => field.kind !== "hidden");
  return (
    <form ref={formRef} onSubmit={onSubmit} className={compact ? "space-y-3" : "space-y-4"} data-testid={testId} noValidate>
      {fields
        .filter((field): field is Extract<OpsField, { kind: "hidden" }> => field.kind === "hidden")
        .map((field) => (
          <input key={field.name} type="hidden" name={field.name} value={field.value} />
        ))}
      {result && !result.ok && result.fieldErrors && Object.keys(result.fieldErrors).length > 1 && <ErrorSummary errors={result.fieldErrors} labels={labels} />}
      {visible.length > 0 && (
        <div className={`grid gap-4 ${columns === 2 ? "sm:grid-cols-2" : ""}`}>
          {visible.map((field, index) =>
            field.kind === "note" ? (
              <p key={`note-${index}`} className={`rounded-md border px-3 py-2 text-label sm:col-span-2 ${field.tone === "warning" ? "border-warning-200 bg-warning-50 text-warning-700" : "border-line bg-surface-muted text-ink-muted"}`}>
                {field.text}
              </p>
            ) : (
              <Control key={field.name} field={field} result={result} />
            ),
          )}
        </div>
      )}
      <ResultMessage result={result} />
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton pending={pending} variant={secondary ? "secondary" : "primary"} className={danger ? "btn-danger" : ""}>
          {submitLabel}
        </SubmitButton>
      </div>
      {confirmBar}
    </form>
  );
}

// A single button that runs an action with fixed values (start, release, deactivate…).
export function OpsButton({ action, values, label, confirm, confirmTitle, danger, secondary = true, testId }: { action: Action; values: Record<string, string>; label: string; confirm?: string; confirmTitle?: string; danger?: boolean; secondary?: boolean; testId?: string }) {
  const { result, pending, formRef, onSubmit, confirmBar } = useActionForm(action, { confirm, confirmTitle, confirmLabel: label, confirmTone: danger ? "danger" : "primary" });
  return (
    <form ref={formRef} onSubmit={onSubmit} className="inline-flex flex-col gap-1" data-testid={testId}>
      {Object.entries(values).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <SubmitButton pending={pending} variant={secondary ? "secondary" : "primary"} className="btn-compact">
        {label}
      </SubmitButton>
      <ResultMessage result={result} />
      {confirmBar}
    </form>
  );
}

// Shows a form behind a button (add / edit on list pages).
export function Reveal({ label, children, open: initial = false, testId }: { label: string; children: React.ReactNode; open?: boolean; testId?: string }) {
  const [open, setOpen] = useState(initial);
  return (
    <div>
      <button type="button" className="btn-secondary btn-compact" aria-expanded={open} onClick={() => setOpen((value) => !value)} data-testid={testId}>
        {open ? "Close" : label}
      </button>
      {open && <div className="card mt-3 px-4 py-4">{children}</div>}
    </div>
  );
}
