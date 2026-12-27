"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { ConfirmDialog } from "@/features/ui/Dialog";
import {
  archiveAction,
  binAction,
  overrideAction,
  purgeAction,
  restoreAction,
} from "@/app/superadmin/control/actions";
import { archiveAssetAction, forceAssetStatusAction } from "@/app/superadmin/control/asset-actions";
import { FieldError, ResultMessage, useActionForm } from "@/features/ui/form";
import { Spinner } from "@/features/ui/Spinner";
import { useTypedConfirm } from "@/features/ui/DangerZone";

// v1.94.0 (D-451..D-458): the Super Admin control panel's forms. Each opens
// in place, asks for a reason (always required, checked on the server too),
// and refreshes the page when done. Destructive ones are red; Delete
// permanently also asks for the item's number to be typed.
const ACTIONS = {
  archive: archiveAction,
  bin: binAction,
  restore: restoreAction,
  override: overrideAction,
  // v1.128.0: Super Admin → Control → IT Assets.
  assetStatus: forceAssetStatusAction,
  assetArchive: archiveAssetAction,
} as const;
export type ControlFormKind = keyof typeof ACTIONS;

// v1.125.0 (D-752): every change asks once more with a plain summary of what
// was chosen, read from the form itself: each field's label and value (people
// and dates from their buttons), any "What happens" line the fields keep
// (data-confirm-line), and the reason. An edit form (changesOnly) lists only
// the values that differ from when it was opened, as before → after.
const SKIP = new Set([
  "module",
  "id",
  "action",
  "version",
  "taskKey",
  "reason",
  "entryId",
]);
const clean = (text: string | null | undefined, most = 140) => {
  const flat = (text ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > most ? `${flat.slice(0, most - 1)}…` : flat;
};
function labelFor(
  form: HTMLFormElement,
  element: HTMLElement & {
    labels?: NodeListOf<HTMLLabelElement> | null;
    id: string;
  },
): string {
  const own =
    element.labels?.[0]?.textContent ??
    (element.id
      ? form.querySelector(`label[for="${CSS.escape(element.id)}"]`)
          ?.textContent
      : null) ??
    element.getAttribute("aria-label");
  if (own) return clean(own, 60);
  return clean(
    element.closest("fieldset")?.querySelector("legend")?.textContent,
    60,
  );
}
export function formChoices(form: HTMLFormElement): Map<string, string> {
  const out = new Map<string, string>();
  const put = (label: string, value: string) => {
    if (!label) return;
    out.set(out.has(label) ? `${label} (${out.size + 1})` : label, value);
  };
  for (const element of Array.from(form.elements)) {
    if (!(
      element instanceof HTMLInputElement ||
      element instanceof HTMLSelectElement ||
      element instanceof HTMLTextAreaElement
    ))
      continue;
    if (!element.name || SKIP.has(element.name) || element.disabled) continue;
    if (element instanceof HTMLSelectElement)
      put(
        labelFor(form, element),
        clean(element.selectedOptions[0]?.textContent) || "—",
      );
    else if (element instanceof HTMLTextAreaElement)
      put(labelFor(form, element), clean(element.value) || "—");
    else if (element.type === "hidden") {
      // A formatted text field (its editor sends a hidden value named field:key).
      if (element.name.startsWith("field:")) {
        const label = clean(
          form.querySelector(
            `label[for="${CSS.escape(`field-${element.name.slice(6)}`)}"]`,
          )?.textContent,
          60,
        );
        if (
          label &&
          !form.querySelector(
            `[id="${CSS.escape(`field-${element.name.slice(6)}`)}"][name]`,
          )
        )
          put(label, clean(element.value) || "—");
      }
    } else if (element.type === "radio") {
      if (!element.checked) continue;
      const box = element.closest("label");
      // The group's question (its legend) is the label; the option chosen is the value.
      put(
        clean(
          element.closest("fieldset")?.querySelector("legend")?.textContent,
          60,
        ) || element.name,
        clean(
          box?.querySelector(".font-semibold")?.textContent ?? box?.textContent,
        ),
      );
    } else if (element.type === "checkbox")
      put(labelFor(form, element), element.checked ? "Yes" : "No");
    else if (element.type === "file") {
      const names = Array.from(element.files ?? []).map((file) => file.name);
      put(
        labelFor(form, element) || "Files",
        names.length ? names.join(", ") : "none",
      );
    } else if (element.type !== "submit" && element.type !== "button")
      put(labelFor(form, element), clean(element.value) || "—");
  }
  // People and dates: their buttons read "Label: value".
  for (const button of Array.from(
    form.querySelectorAll<HTMLButtonElement>("button[aria-label]"),
  )) {
    const match = /^([^:]{1,60}): (.+?)(?:\. Change)?$/.exec(
      button.getAttribute("aria-label") ?? "",
    );
    if (match) put(clean(match[1]), clean(match[2]));
  }
  return out;
}

export function ControlActionForm({
  kind,
  hidden,
  label,
  title,
  note,
  submitLabel,
  danger = false,
  reasonPlaceholder = "Why? (at least 5 characters; it is kept in the item's history and the audit log)",
  children,
  testId,
  changesOnly = false,
  reasonMin = 5,
}: {
  changesOnly?: boolean;
  reasonMin?: number;
  kind: ControlFormKind;
  hidden: Record<string, string | number>;
  label: string; // the button that opens the form
  title: string;
  note?: string;
  submitLabel: string;
  danger?: boolean;
  reasonPlaceholder?: string;
  children?: React.ReactNode;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const { result, pending, onSubmit } = useActionForm(ACTIONS[kind]);
  const router = useRouter();
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const opened = useRef<Map<string, string> | null>(null);
  const confirmed = useRef(false);
  const [asking, setAsking] = useState<{
    lines: string[];
    notes: string[];
    reason: string;
  } | null>(null);
  useEffect(() => {
    if (result?.ok) {
      setOpen(false);
      router.refresh();
    }
  }, [result, router]);
  // What the form showed when it opened (an edit lists only what changed).
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      if (form.current) opened.current = formChoices(form.current);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open]);
  const ask = kind === "override" || kind === "assetStatus";
  function submit(event: React.FormEvent<HTMLFormElement>) {
    if (!ask || confirmed.current) {
      confirmed.current = false;
      onSubmit(event);
      return;
    }
    event.preventDefault();
    const target = event.currentTarget;
    const now = formChoices(target);
    const before = opened.current;
    const lines = changesOnly
      ? [...now]
          .filter(([label, value]) => before?.get(label) !== value)
          .map(([label, value]) =>
            before?.has(label)
              ? `${label}: ${before.get(label)} → ${value}`
              : `${label}: ${value}`,
          )
      : [...now].map(([label, value]) => `${label}: ${value}`);
    const notes = Array.from(target.querySelectorAll("[data-confirm-line]"))
      .map((node) => clean(node.textContent, 400))
      .filter(Boolean);
    const reason = clean(
      (target.elements.namedItem("reason") as HTMLTextAreaElement | null)
        ?.value,
      500,
    );
    setAsking({
      lines:
        changesOnly && lines.length === 0
          ? ["No field values changed."]
          : lines,
      notes,
      reason,
    });
  }
  if (!open) {
    return (
      <div className="space-y-2">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={`${danger ? "btn-danger-quiet" : "btn-secondary"} btn-compact`}
          data-testid={testId ? `${testId}-open` : undefined}
        >
          {label}
        </button>
        {result?.ok && <ResultMessage result={result} />}
      </div>
    );
  }
  return (
    <form
      ref={form}
      onSubmit={submit}
      aria-labelledby={`${id}-title`}
      className={`space-y-3 rounded-md border p-3 ${danger ? "border-danger-200 bg-danger-50" : "border-line bg-surface-muted"}`}
      data-testid={testId}
    >
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <p
        id={`${id}-title`}
        className={`text-label font-semibold ${danger ? "text-danger-600" : ""}`}
      >
        {title}
      </p>
      {note && <p className="text-caption text-ink-muted">{note}</p>}
      {children}
      <div>
        <label htmlFor={`${id}-reason`} className="field-label">
          Reason
        </label>
        <textarea
          id={`${id}-reason`}
          name="reason"
          rows={2}
          maxLength={500}
          required
          minLength={reasonMin}
          className="field-input h-auto py-2"
          placeholder={reasonPlaceholder}
          aria-describedby={`reason-error`}
        />
        <FieldError result={result} name="reason" />
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={pending}
          className={
            danger
              ? "btn-compact inline-flex items-center gap-2 rounded-md bg-danger-solid px-3 text-label font-semibold text-on-solid hover:bg-danger-solid-hover disabled:opacity-60"
              : "btn-primary btn-compact inline-flex items-center gap-2"
          }
        >
          {pending && <Spinner />}
          {submitLabel}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => setOpen(false)}
          className="btn-secondary btn-compact"
        >
          Cancel
        </button>
      </div>
      {result && !result.ok && <ResultMessage result={result} />}
      {ask && (
        <ConfirmDialog
          open={asking !== null}
          title={`${title}?`}
          confirmLabel={`Yes, ${submitLabel.charAt(0).toLowerCase()}${submitLabel.slice(1)}`}
          tone={danger ? "danger" : "primary"}
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            setAsking(null);
            confirmed.current = true;
            form.current?.requestSubmit();
          }}
          body={
            asking && (
              <div
                className="space-y-2 text-left"
                data-testid="control-confirm-summary"
              >
                {asking.lines.length > 0 && (
                  <ul className="list-disc space-y-0.5 pl-5">
                    {asking.lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                )}
                {asking.notes.map((note) => (
                  <p key={note}>{note}</p>
                ))}
                <p>
                  <span className="font-semibold">Reason:</span> {asking.reason}
                </p>
                <p className="text-caption text-ink-muted">
                  It is recorded as changed by Super Admin, in its history and
                  the audit log.
                </p>
              </div>
            )
          }
        />
      )}
    </form>
  );
}

// Delete permanently: allowed only after 30 days in the bin; the item's number typed to confirm.
export function PurgeForm({
  entryId,
  word,
  daysLeft,
  label,
}: {
  entryId: number;
  word: string;
  daysLeft: number;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const { result, pending, onSubmit } = useActionForm(purgeAction);
  const { field, ready } = useTypedConfirm(word);
  const router = useRouter();
  useEffect(() => {
    if (result?.ok) router.refresh();
  }, [result, router]);
  if (daysLeft > 0)
    return (
      <p className="text-caption text-ink-muted">
        Delete permanently in {daysLeft} day{daysLeft === 1 ? "" : "s"}
      </p>
    );
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="btn-danger-quiet btn-compact"
        data-testid="purge-open"
      >
        Delete permanently
      </button>
    );
  }
  return (
    <form
      onSubmit={onSubmit}
      aria-label={`Delete ${label} permanently`}
      className="space-y-3 rounded-md border border-danger-200 bg-danger-50 p-3"
      data-testid="purge-form"
    >
      <input type="hidden" name="entryId" value={entryId} />
      <p className="text-label font-semibold text-danger-600">
        Delete {label} permanently?
      </p>
      <p className="text-caption text-ink-muted">
        Its details, history, comments and files are removed for good, with
        whatever went into the bin with it. The audit log keeps the record that
        it existed. This can&apos;t be undone.
      </p>
      {field}
      <FieldError result={result} name="confirmText" />
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={pending || !ready}
          className="btn-compact inline-flex items-center gap-2 rounded-md bg-danger-solid px-3 text-label font-semibold text-on-solid hover:bg-danger-solid-hover disabled:opacity-60"
        >
          {pending && <Spinner />}
          Delete permanently
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => setOpen(false)}
          className="btn-secondary btn-compact"
        >
          Cancel
        </button>
      </div>
      {result && !result.ok && <ResultMessage result={result} />}
    </form>
  );
}
