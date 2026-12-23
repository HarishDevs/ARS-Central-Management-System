"use client";

import { useEffect, useMemo, useState } from "react";
import { createTaskAction, taskAction } from "@/app/users/tasks/actions";
import { RemarksField, useRemarks } from "@/features/modules/ActionRemarks";
import { DynamicFields } from "@/features/requests/DynamicFields";
import { FieldError, ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";
import { Hint } from "@/features/ui/Hint";
import { ACCEPT_ATTRIBUTE } from "@/server/attachments/files";
import { PRIORITY_LABEL, TASK_PRIORITIES, type TaskPriority } from "@/server/modules/settings";
import type { FieldLookups, FormField } from "@/server/forms/fields";
import type { TaskAction } from "@/server/modules/task-rules";
import { UnsavedGuard } from "@/features/ui/UnsavedGuard";
import { PersonSelect } from "@/features/ui/PersonSelect";
import { FileListInput } from "@/features/ui/FileListInput";
import { openFilePicker, RichEditor } from "@/features/ui/RichEditor";
import { DateField } from "@/features/ui/DateField";
import { BackButton, ReasonCard, useReasonPanel } from "@/features/ui/ReasonCard";
import { Ban, CircleCheckBig, OctagonPause, RotateCcw, XCircle, type LucideIcon } from "lucide-react";

type Option = { id: number; label: string; detail?: string };

// v1.9.0 (D-143): create a task of a chosen type.
export function CreateTaskForm({
  typeId,
  form,
  people,
  assignable,
  lookups,
  defaultPriority,
  defaultDue,
  requireDue,
  allowRelated,
  relatedDefault,
  selfId,
  onBehalfOf,
}: {
  typeId: number;
  form: FormField[];
  people: Option[];
  assignable: Option[];
  lookups: FieldLookups;
  defaultPriority: TaskPriority;
  defaultDue: string;
  requireDue: boolean;
  allowRelated: boolean;
  relatedDefault: string;
  selfId: number;
  onBehalfOf?: number; // v1.94.0 (D-458): Super Admin creating it as this person (checked on the server)
}) {
  const submissionKey = useMemo(() => crypto.randomUUID(), []);
  const { result, pending, onSubmit } = useActionForm(createTaskAction);
  return (
    <form onSubmit={onSubmit} className="card max-w-form space-y-5 px-5 py-5" encType="multipart/form-data" aria-label="New task">
      {/* D-234 (Active user): leaving with unsaved changes asks first. */}
      <UnsavedGuard />
      <input type="hidden" name="type" value={typeId} />
      <input type="hidden" name="submission_key" value={submissionKey} />
      {onBehalfOf ? <input type="hidden" name="onBehalfOf" value={onBehalfOf} /> : null}
      <div>
        <label htmlFor="task-title" className="field-label">
          Title
        </label>
        <input id="task-title" name="title" required minLength={3} maxLength={200} className="field-input" aria-invalid={result && !result.ok && result.fieldErrors?.title ? true : undefined} />
        <FieldError result={result} name="title" />
      </div>
      <div>
        <label htmlFor="task-description" className="field-label">
          Description <span className="font-normal text-ink-faint">(optional)</span>
        </label>
        <RichEditor id="task-description" name="description" label="Description" placeholder="What needs doing. Format it like an email." maxLength={4000} minHeight={110} />
        <FieldError result={result} name="description" />
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        <div>
          <label htmlFor="task-assignee" className="field-label">
            Assign to
          </label>
          <PersonSelect id="task-assignee" name="assignee" required options={assignable.map((person) => (person.id === selfId ? { ...person, label: `${person.label} (me)` } : person))} />
          <FieldError result={result} name="assignee" />
        </div>
        <div>
          <label htmlFor="task-priority" className="field-label">
            Priority
          </label>
          <select id="task-priority" name="priority" defaultValue={defaultPriority} className="field-input">
            {TASK_PRIORITIES.map((priority) => (
              <option key={priority} value={priority}>
                {PRIORITY_LABEL[priority]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="task-due" className="field-label">
            Due {!requireDue && <span className="font-normal text-ink-faint">(optional)</span>}
          </label>
          <DateField id="task-due" name="due" label="Due" withTime defaultTime="17:00" defaultValue={defaultDue} required invalid={Boolean(result && !result.ok && result.fieldErrors?.due)} />
          <FieldError result={result} name="due" />
          <HolidayKeep result={result} />
        </div>
        <div>
          <label htmlFor="task-start" className="field-label">
            Start on <span className="font-normal text-ink-faint">(optional)</span>
          </label>
          <DateField id="task-start" name="starts_on" label="Start on" />
        </div>
        {allowRelated && (
          <div className="md:col-span-2">
            <div className="flex items-center gap-1">
              <label htmlFor="task-related" className="field-label">
                Related approval request <span className="font-normal text-ink-faint">(optional)</span>
              </label>
              <Hint text="Its request number. The task stays separate: completing it doesn't approve the request." align="start" className="mb-1.5" />
            </div>
            <input id="task-related" name="related" defaultValue={relatedDefault} maxLength={40} placeholder="e.g. PUR-2026-000012" className="field-input font-mono" />
            <FieldError result={result} name="related" />
          </div>
        )}
      </div>
      {form.length > 0 && <DynamicFields fields={form} mode="submit" people={people} lookups={lookups} result={result} />}
      <div>
        <div className="flex items-center gap-1">
          <label htmlFor="task-files" className="field-label">
            Files <span className="font-normal text-ink-faint">(optional)</span>
          </label>
          <Hint text="Up to 10 files, 10 MB each." align="start" className="mb-1.5" />
        </div>
        <FileListInput id="task-files" name="attachments" accept={ACCEPT_ATTRIBUTE} maxFiles={10} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pending={pending}>Create task</SubmitButton>
        <div className="min-w-0 flex-1">
          <ResultMessage result={result} />
        </div>
      </div>
    </form>
  );
}

const ACTION_LABEL: Partial<Record<TaskAction, string>> = {
  START: "Start",
  BLOCK: "Mark blocked",
  UNBLOCK: "Back in progress",
  COMPLETE: "Complete",
  REOPEN: "Reopen",
  CANCEL: "Cancel task",
};

// One lifecycle action. Actions that need a reason or evidence open a small form first.
// v1.117.0 (owner's mockup, D-685): each action that asks for a reason opens a reason card.
// The server's rules stay (server/modules/task-rules.ts needsReason: Block and Reopen need
// 3 characters, or the Remarks above; the completion note follows the task type) and so does its
// limit (2,000 characters of text, server/modules/tasks.ts), which the counter shows.
// v1.119.5 (D-703, owner, Q-043): Cancel's reason is optional; Cancel task works with an empty box.
const REASON_CARD: Partial<Record<TaskAction, { icon: LucideIcon; title: string; subtitle: string; placeholder: string }>> = {
  CANCEL: { icon: Ban, title: "Why cancel it?", subtitle: "Reason (optional). If you give one, it goes into the task's history; you can leave the box empty.", placeholder: "Enter reason for cancellation..." },
  BLOCK: { icon: OctagonPause, title: "What is blocking it?", subtitle: "Say what is holding it up (3 characters or more), so others know what is needed.", placeholder: "Enter what is blocking the task..." },
  REOPEN: { icon: RotateCcw, title: "Why reopen it?", subtitle: "Please give a reason for reopening (3 characters or more). It goes into the task's history.", placeholder: "Enter reason for reopening..." },
  COMPLETE: { icon: CircleCheckBig, title: "Completion note", subtitle: "", placeholder: "Enter what was done..." },
};

export function TaskActionButton({
  taskId,
  rowVersion,
  action,
  needsText,
  textLabel,
  allowFiles = false,
  danger = false,
  confirm,
}: {
  taskId: number;
  rowVersion: number;
  action: TaskAction;
  needsText: boolean;
  textLabel?: string;
  allowFiles?: boolean;
  danger?: boolean;
  confirm?: string;
}) {
  const panel = useReasonPanel();
  const { result, pending, onSubmit, confirmBar } = useActionForm(taskAction, confirm ? { confirm, confirmTitle: `${ACTION_LABEL[action]}?`, confirmLabel: ACTION_LABEL[action], confirmTone: danger ? "danger" : "primary" } : {});
  const label = ACTION_LABEL[action] ?? action;
  const remarks = useRemarks();
  useEffect(() => {
    if (result?.ok) remarks?.clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);
  const asks = needsText || allowFiles;
  if (asks && !panel.open) {
    return (
      <button ref={panel.opener} type="button" className={danger ? "btn-danger-quiet btn-compact" : action === "COMPLETE" ? "btn-primary btn-compact" : "btn-secondary btn-compact"} onClick={panel.show}>
        {label}
      </button>
    );
  }
  if (!asks) {
    return (
      <form onSubmit={onSubmit} encType="multipart/form-data" aria-label={label}>
        <input type="hidden" name="taskId" value={taskId} />
        <input type="hidden" name="rowVersion" value={rowVersion} />
        <input type="hidden" name="action" value={action} />
        <RemarksField />
        <SubmitButton pending={pending} variant={action === "COMPLETE" ? "primary" : "secondary"} className="btn-compact">
          {label}
        </SubmitButton>
        <ResultMessage result={result} />
        {confirmBar}
      </form>
    );
  }
  const card = REASON_CARD[action] ?? { icon: CircleCheckBig, title: textLabel ?? label, subtitle: "", placeholder: "Enter a reason..." };
  const optional = /\(optional\)/.test(textLabel ?? "");
  const title = action === "COMPLETE" ? (textLabel ?? card.title).replace(/\s*\(optional\)$/, "") : card.title;
  const subtitle =
    action === "COMPLETE"
      ? needsText
        ? optional
          ? "Say what was done (optional)."
          : "Say what was done (3 characters or more); the task type asks for a note."
        : "Attach the evidence the task type asks for. A note is optional."
      : card.subtitle;
  const ActionIcon = danger ? XCircle : card.icon;
  return (
    <form onSubmit={onSubmit} encType="multipart/form-data" className="w-full" aria-label={label}>
      <input type="hidden" name="taskId" value={taskId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      <input type="hidden" name="action" value={action} />
      <RemarksField />
      <ReasonCard
        icon={card.icon}
        title={title}
        subtitle={subtitle}
        onBack={panel.back}
        testId={`reason-card-${action.toLowerCase()}`}
        actions={
          <>
            {!danger && <BackButton onBack={panel.back} primary={false} />}
            <SubmitButton pending={pending} variant={danger ? "secondary" : "primary"} className={`btn-compact ${danger ? "text-danger-600" : ""}`}>
              <span className="inline-flex items-center gap-1.5">
                <ActionIcon aria-hidden="true" className={`h-4 w-4 ${danger ? "text-danger-600" : ""}`} />
                {label}
              </span>
            </SubmitButton>
            {danger && <BackButton onBack={panel.back} primary />}
          </>
        }
      >
        {(needsText || allowFiles) && textLabel && (
          <div>
            <label htmlFor={`text-${action}`} className="sr-only">
              {textLabel}
            </label>
            <RichEditor id={`text-${action}`} name="reason" variant="reason" label={textLabel} placeholder={card.placeholder} maxLength={2000} minHeight={120} autoFocus ariaRequired={needsText && !optional} />
            <FieldError result={result} name="reason" />
          </div>
        )}
        {allowFiles && <FileListInput name="attachments" accept={ACCEPT_ATTRIBUTE} ariaLabel="Evidence files" maxFiles={10} />}
        <ResultMessage result={result} />
      </ReasonCard>
      {confirmBar}
    </form>
  );
}

export function ReassignForm({ taskId, rowVersion, assignable }: { taskId: number; rowVersion: number; assignable: Option[] }) {
  const { result, pending, onSubmit } = useActionForm(taskAction, { resetOnSuccess: true });
  const remarks = useRemarks();
  useEffect(() => {
    if (result?.ok) remarks?.clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);
  return (
    <form onSubmit={onSubmit} className="space-y-2" aria-label="Reassign">
      <input type="hidden" name="taskId" value={taskId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      <input type="hidden" name="action" value="REASSIGN" />
      <RemarksField />
      <div className="grid gap-2 sm:grid-cols-2">
        <PersonSelect ariaLabel="New assignee" name="assignee" options={assignable} placeholder="Reassign to…" />
        <input aria-label="Reason for reassigning" name="reason" maxLength={500} placeholder="Reason" className="field-input" />
      </div>
      <FieldError result={result} name="assignee" />
      <FieldError result={result} name="reason" />
      <SubmitButton pending={pending} variant="secondary" className="btn-compact">
        Reassign
      </SubmitButton>
      <ResultMessage result={result} />
    </form>
  );
}

export function CommentForm({ taskId }: { taskId: number }) {
  const { result, pending, onSubmit } = useActionForm(taskAction, { resetOnSuccess: true });
  return (
    <form onSubmit={onSubmit} encType="multipart/form-data" className="space-y-2" aria-label="Comment">
      <input type="hidden" name="taskId" value={taskId} />
      <input type="hidden" name="action" value="COMMENT" />
      <label htmlFor="task-comment" className="field-label">
        Add files to the history, with a note (optional)
      </label>
      <RichEditor id="task-comment" name="reason" label="Note" variant="composer" placeholder="Write a note..." maxLength={2000} minHeight={72} send={{ label: "Post", pending }} onAttach={openFilePicker('form[aria-label="Comment"] input[type="file"][aria-label="Files to add"]')} />
      <FileListInput name="attachments" accept={ACCEPT_ATTRIBUTE} ariaLabel="Files to add" maxFiles={10} />
      <FieldError result={result} name="reason" />
      <ResultMessage result={result} />
    </form>
  );
}

export function EditTaskForm({
  taskId,
  rowVersion,
  title,
  description,
  priority,
  due,
  editable,
  values,
  people,
  lookups,
}: {
  taskId: number;
  rowVersion: number;
  title: string;
  description: string;
  priority: TaskPriority;
  due: string;
  editable: FormField[];
  values: Record<string, string>;
  people: Option[];
  lookups: FieldLookups;
}) {
  const [open, setOpen] = useState(false);
  const { result, pending, onSubmit } = useActionForm(taskAction);
  if (!open)
    return (
      <button type="button" className="btn-secondary btn-compact" onClick={() => setOpen(true)}>
        Edit details
      </button>
    );
  // Editable custom fields travel as "field:<key>" so they can't collide with the standard ones.
  const renamed = editable.map((field) => ({ ...field }));
  return (
    <form
      onSubmit={(event) => {
        // The form's data is read during onSubmit; the names go back right after.
        const form = event.currentTarget;
        const changed = renamed.flatMap((field) => Array.from(form.querySelectorAll<HTMLInputElement>(`[name="${field.key}"]`)).map((element) => [element, field.key] as const));
        for (const [element, key] of changed) element.name = `field:${key}`;
        onSubmit(event);
        for (const [element, key] of changed) element.name = key;
      }}
      className="w-full space-y-3 rounded-md border border-line p-4"
      aria-label="Edit task"
    >
      <input type="hidden" name="taskId" value={taskId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      <input type="hidden" name="action" value="EDIT" />
      <div>
        <label htmlFor="edit-title" className="field-label">
          Title
        </label>
        <input id="edit-title" name="title" defaultValue={title} required minLength={3} maxLength={200} className="field-input" />
        <FieldError result={result} name="title" />
      </div>
      <div>
        <label htmlFor="edit-description" className="field-label">
          Description
        </label>
        <RichEditor id="edit-description" name="description" label="Description" initialText={description} placeholder="What needs doing." maxLength={4000} minHeight={96} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="edit-priority" className="field-label">
            Priority
          </label>
          <select id="edit-priority" name="priority" defaultValue={priority} className="field-input">
            {TASK_PRIORITIES.map((value) => (
              <option key={value} value={value}>
                {PRIORITY_LABEL[value]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="edit-due" className="field-label">
            Due
          </label>
          <DateField id="edit-due" name="due" label="Due" withTime defaultTime="17:00" defaultValue={due} required invalid={Boolean(result && !result.ok && result.fieldErrors?.due)} />
          <FieldError result={result} name="due" />
          <HolidayKeep result={result} />
        </div>
      </div>
      {renamed.length > 0 && <DynamicFields fields={renamed} mode="resubmit" initial={values} people={people} lookups={lookups} result={result} />}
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

// D-217: a due date on a holiday (warn mode) can be kept on purpose.
function HolidayKeep({ result }: { result: { ok: boolean; fieldErrors?: Record<string, string> } | null }) {
  if (!result || result.ok || !result.fieldErrors?.holiday_ok) return null;
  return (
    <label className="mt-1 flex items-center gap-2 text-label">
      <input type="checkbox" name="holiday_ok" value="1" /> Keep this date even though it is a holiday
    </label>
  );
}

// v1.54.7 (owner: "in task management an attachment adding option wherever
// necessary"): add files to a task at any time (they join its files and its
// history). Same file rules as everywhere (types, 10 MB, 5 at a time).
export function AttachFilesForm({ taskId }: { taskId: number }) {
  const { result, pending, onSubmit } = useActionForm(taskAction, { resetOnSuccess: true });
  return (
    <form onSubmit={onSubmit} encType="multipart/form-data" className="space-y-2" aria-label="Add files" data-testid="task-attach">
      <input type="hidden" name="taskId" value={taskId} />
      <input type="hidden" name="action" value="COMMENT" />
      <input type="hidden" name="reason" value="" />
      <FileListInput id="task-attach-files" name="attachments" accept={ACCEPT_ATTRIBUTE} ariaLabel="Files to add to the task" buttonLabel="Choose files" maxFiles={10} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pending={pending} variant="secondary" className="btn-compact">
          Add files
        </SubmitButton>
        <ResultMessage result={result} />
      </div>
    </form>
  );
}
