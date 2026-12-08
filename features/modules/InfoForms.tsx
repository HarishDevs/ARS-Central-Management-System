"use client";

import { MegaphoneOff, XCircle } from "lucide-react";
import { BackButton, PlainReasonBox, ReasonCard, useReasonPanel } from "@/features/ui/ReasonCard";
import { useState } from "react";
import { informationAction, saveInformationAction } from "@/app/users/information/actions";
import { DynamicFields } from "@/features/requests/DynamicFields";
import { PeoplePicker } from "@/features/ui/PeoplePicker";
import { FieldError, ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";
import { Hint } from "@/features/ui/Hint";
import { ACCEPT_ATTRIBUTE } from "@/server/attachments/files";
import { INFO_PRIORITIES, INFO_PRIORITY_LABEL, type AckRule, type InfoPriority } from "@/server/modules/settings";
import type { FieldLookups, FormField } from "@/server/forms/fields";
import type { InfoAction } from "@/server/modules/info-rules";
import { UnsavedGuard } from "@/features/ui/UnsavedGuard";
import { FileListInput } from "@/features/ui/FileListInput";
import { RichEditor } from "@/features/ui/RichEditor";
import { DateField } from "@/features/ui/DateField";

type Option = { id: number; label: string };

// v1.9.0 (D-143): write information, save it as a draft or publish it.
export function InfoForm({
  typeId,
  infoId,
  rowVersion,
  form,
  people,
  departments,
  groups,
  lookups,
  allow,
  ack,
  defaults,
}: {
  typeId: number;
  infoId: number | null;
  rowVersion: number | null;
  form: FormField[];
  people: Option[];
  departments: Option[];
  groups: Option[];
  lookups: FieldLookups;
  allow: { people: boolean; departments: boolean; groups: boolean; everyone: boolean };
  ack: AckRule;
  defaults: { title: string; body: string; priority: InfoPriority; askAck: boolean; effectiveOn: string; expiresOn: string; people: number[]; departments: number[]; groups: number[]; everyone: boolean; values: Record<string, string> };
}) {
  const { result, pending, onSubmit, confirmBar } = useActionForm(saveInformationAction);
  const [everyone, setEveryone] = useState(defaults.everyone);
  return (
    <form onSubmit={onSubmit} encType="multipart/form-data" className="card max-w-form space-y-5 px-5 py-5" aria-label="Information">
      {/* D-234 (Active user): leaving with unsaved changes asks first. */}
      <UnsavedGuard />
      <input type="hidden" name="type" value={typeId} />
      {infoId && <input type="hidden" name="infoId" value={infoId} />}
      {rowVersion !== null && <input type="hidden" name="rowVersion" value={rowVersion} />}
      <div>
        <label htmlFor="info-title" className="field-label">
          Subject
        </label>
        <input id="info-title" name="title" defaultValue={defaults.title} required minLength={3} maxLength={200} className="field-input" />
        <FieldError result={result} name="title" />
      </div>
      <div>
        <label htmlFor="info-body" className="field-label">
          Message
        </label>
        <RichEditor id="info-body" name="body" label="Message" initialText={defaults.body} maxLength={20000} minHeight={180} placeholder="Write the notice. Format it like an email." />
        <FieldError result={result} name="body" />
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        <div>
          <label htmlFor="info-priority" className="field-label">
            Importance
          </label>
          <select id="info-priority" name="priority" defaultValue={defaults.priority} className="field-input">
            {INFO_PRIORITIES.map((priority) => (
              <option key={priority} value={priority}>
                {INFO_PRIORITY_LABEL[priority]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="info-effective" className="field-label">
            Takes effect on <span className="font-normal text-ink-faint">(optional)</span>
          </label>
          <DateField id="info-effective" name="effective_on" label="Takes effect on" defaultValue={defaults.effectiveOn ?? ""} />
        </div>
        <div>
          <label htmlFor="info-expires" className="field-label">
            Expires on <span className="font-normal text-ink-faint">(optional)</span>
          </label>
          <DateField id="info-expires" name="expires_on" label="Expires on" defaultValue={defaults.expiresOn ?? ""} invalid={Boolean(result && !result.ok && result.fieldErrors?.expires_on)} />
          <FieldError result={result} name="expires_on" />
        </div>
      </div>
      {ack === "SENDER_CHOOSES" && (
        <div className="flex items-center gap-1">
          <label className="flex items-center gap-2 text-label">
            <input type="checkbox" name="ack" value="yes" defaultChecked={defaults.askAck} />
            Ask recipients to acknowledge
          </label>
          <Hint text="A separate button; opening it only marks it read." align="start" />
        </div>
      )}
      {ack === "ALWAYS" && (
        <p className="flex items-center gap-1 text-label text-ink-muted">
          Recipients are asked to acknowledge.
          <Hint text="Set by IT for this type." align="start" />
        </p>
      )}

      <fieldset className="space-y-3 rounded-md border border-line p-4">
        <legend className="flex items-center gap-1 px-1 font-semibold">
          Recipients
          <Hint text="The list is fixed when you publish: people who join a department later won't receive it. You are never a recipient of your own information." align="start" />
        </legend>
        {allow.everyone && (
          <label className="flex items-center gap-2 text-label">
            <input type="checkbox" name="everyone" value="yes" checked={everyone} onChange={(event) => setEveryone(event.target.checked)} />
            Everyone in the organisation
          </label>
        )}
        {!everyone && (
          <>
            {allow.people && <PeoplePicker name="people" label="People" options={people} initial={defaults.people} max={500} />}
            {allow.departments && <CheckGroup name="departments" label="Departments" options={departments} initial={defaults.departments} />}
            {allow.groups && <CheckGroup name="groups" label="Groups" options={groups} initial={defaults.groups} />}
          </>
        )}
        <FieldError result={result} name="recipients" />
      </fieldset>

      {form.length > 0 && <DynamicFields fields={form} mode={infoId ? "resubmit" : "submit"} initial={infoId ? defaults.values : undefined} people={people} lookups={lookups} result={result} />}
      <div>
        <div className="flex items-center gap-1">
          <label htmlFor="info-files" className="field-label">
            Files <span className="font-normal text-ink-faint">(optional)</span>
          </label>
          <Hint text="Up to 10 files, 10 MB each." align="start" className="mb-1.5" />
        </div>
        <FileListInput id="info-files" name="attachments" accept={ACCEPT_ATTRIBUTE} maxFiles={10} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" name="intent" value="publish" disabled={pending} className="btn-primary">
          Publish
        </button>
        <button type="submit" name="intent" value="draft" disabled={pending} className="btn-secondary">
          Save draft
        </button>
        <div className="min-w-0 flex-1">
          <ResultMessage result={result} />
        </div>
      </div>
      {confirmBar}
    </form>
  );
}

function CheckGroup({ name, label, options, initial }: { name: string; label: string; options: Option[]; initial: number[] }) {
  if (options.length === 0) return null;
  return (
    <div role="group" aria-label={label}>
      <p className="field-label">{label}</p>
      <div className="flex max-h-48 flex-wrap gap-x-5 gap-y-1 overflow-y-auto rounded-md border border-line p-3">
        {options.map((option) => (
          <label key={option.id} className="flex items-center gap-2 text-label">
            <input type="checkbox" name={name} value={option.id} defaultChecked={initial.includes(option.id)} />
            {option.label}
          </label>
        ))}
      </div>
    </div>
  );
}

const LABEL: Partial<Record<InfoAction, string>> = { PUBLISH: "Publish", DELETE_DRAFT: "Delete draft", WITHDRAW: "Withdraw", ARCHIVE: "Archive", ACKNOWLEDGE: "Acknowledge" };

export function InfoActionButton({ infoId, rowVersion, action, needsReason = false, confirm, danger = false }: { infoId: number; rowVersion: number; action: InfoAction; needsReason?: boolean; confirm?: string; danger?: boolean }) {
  const panel = useReasonPanel();
  const label = LABEL[action] ?? action;
  const { result, pending, onSubmit, confirmBar } = useActionForm(informationAction, confirm ? { confirm, confirmTitle: `${label}?`, confirmLabel: label, confirmTone: danger ? "danger" : "primary" } : {});
  if (needsReason && !panel.open)
    return (
      <button ref={panel.opener} type="button" className={`btn-secondary btn-compact ${danger ? "text-danger-600" : ""}`} onClick={panel.show}>
        {label}
      </button>
    );
  if (!needsReason)
    return (
      <form onSubmit={onSubmit} aria-label={label}>
        <input type="hidden" name="infoId" value={infoId} />
        <input type="hidden" name="rowVersion" value={rowVersion} />
        <input type="hidden" name="action" value={action} />
        <SubmitButton pending={pending} variant={action === "ACKNOWLEDGE" || action === "PUBLISH" ? "primary" : "secondary"} className="btn-compact">
          {label}
        </SubmitButton>
        <ResultMessage result={result} />
        {confirmBar}
      </form>
    );
  // v1.117.0 (D-685): the reason card. The server keeps the reason as plain text, 3 to 500 characters for Withdraw (server/modules/information.ts).
  return (
    <form onSubmit={onSubmit} className="w-full" aria-label={label}>
      <input type="hidden" name="infoId" value={infoId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      <input type="hidden" name="action" value={action} />
      <ReasonCard
        icon={MegaphoneOff}
        title="Why withdraw it?"
        subtitle="Please give a reason for withdrawing (3 characters or more). Recipients see it was withdrawn."
        onBack={panel.back}
        testId={`reason-card-${action.toLowerCase()}`}
        actions={
          <>
            <SubmitButton pending={pending} variant="secondary" className="btn-compact text-danger-600">
              <span className="inline-flex items-center gap-1.5">
                <XCircle aria-hidden="true" className="h-4 w-4 text-danger-600" />
                {label}
              </span>
            </SubmitButton>
            <BackButton onBack={panel.back} primary />
          </>
        }
      >
        <div>
          <label htmlFor={`reason-${action}`} className="sr-only">
            Reason
          </label>
          <PlainReasonBox id={`reason-${action}`} name="reason" label="Reason" placeholder="Enter reason for withdrawing..." maxLength={500} required minLength={3} autoFocus />
          <FieldError result={result} name="reason" />
        </div>
        <ResultMessage result={result} />
      </ReasonCard>
      {confirmBar}
    </form>
  );
}

export function EditPublishedForm({ infoId, rowVersion, editable, values, expiresOn, people, lookups }: { infoId: number; rowVersion: number; editable: FormField[]; values: Record<string, string>; expiresOn: string; people: Option[]; lookups: FieldLookups }) {
  const [open, setOpen] = useState(false);
  const { result, pending, onSubmit } = useActionForm(informationAction, { confirm: "Recipients will be told it was updated. The history keeps what changed.", confirmTitle: "Save the changes?", confirmLabel: "Save changes" });
  if (!open)
    return (
      <button type="button" className="btn-secondary btn-compact" onClick={() => setOpen(true)}>
        Edit allowed fields
      </button>
    );
  return (
    <form
      onSubmit={(event) => {
        const form = event.currentTarget;
        const changed = editable.flatMap((field) => Array.from(form.querySelectorAll<HTMLInputElement>(`[name="${field.key}"]`)).map((element) => [element, field.key] as const));
        for (const [element, key] of changed) element.name = `field:${key}`;
        onSubmit(event);
        for (const [element, key] of changed) element.name = key;
      }}
      className="w-full space-y-3 rounded-md border border-line p-4"
      aria-label="Edit information"
    >
      <input type="hidden" name="infoId" value={infoId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      <input type="hidden" name="action" value="EDIT_PUBLISHED" />
      <div>
        <label htmlFor="edit-expires" className="field-label">
          Expires on
        </label>
        <DateField id="edit-expires" name="expires_on" label="Expires on" defaultValue={expiresOn ?? ""} className="max-w-xs" invalid={Boolean(result && !result.ok && result.fieldErrors?.expires_on)} />
        <FieldError result={result} name="expires_on" />
      </div>
      {editable.length > 0 && <DynamicFields fields={editable} mode="resubmit" initial={values} people={people} lookups={lookups} result={result} />}
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton pending={pending} className="btn-compact">
          Save changes
        </SubmitButton>
        <button type="button" className="btn-secondary btn-compact" onClick={() => setOpen(false)}>
          Close
        </button>
      </div>
      <ResultMessage result={result} />
    </form>
  );
}
