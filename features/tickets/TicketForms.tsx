"use client";

import { useEffect, useState } from "react";
import { assignTicketAction, commentTicketAction, acceptResolutionAction, raiseTicketAction, reopenTicketAction, ticketWorkAction } from "@/app/users/tickets/actions";
import { DynamicFields } from "@/features/requests/DynamicFields";
import { FieldError, ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";
import { FileListInput } from "@/features/ui/FileListInput";
import { openFilePicker, RichEditor } from "@/features/ui/RichEditor";
import { PersonSelect, type PersonChoice } from "@/features/ui/PersonSelect";
import { Hint } from "@/features/ui/Hint";
import type { FieldLookups, FormField } from "@/server/forms/fields";
import { TICKET_PRIORITIES, TICKET_PRIORITY_LABEL, type TicketPriority } from "@/server/modules/settings";

// v1.55.0 (owner's ticketing brief): the forms of the ticket pages.
import { ACCEPT_ATTRIBUTE as ACCEPT } from "@/server/attachments/files";
import { DateField } from "@/features/ui/DateField";
import { BackButton, PlainReasonBox, ReasonCard, useReasonPanel } from "@/features/ui/ReasonCard";
import { CircleCheckBig, RotateCcw } from "lucide-react";

export function RaiseTicketForm({
  typeId,
  typeName,
  categoryName,
  form,
  people,
  lookups,
  me,
  priorityChoice,
  defaultPriority,
  submissionKey,
  today,
  onBehalfOf,
}: {
  typeId: number;
  typeName: string;
  categoryName: string;
  form: FormField[];
  people: PersonChoice[];
  lookups: FieldLookups;
  me: { name: string; loginId: string; department: string | null; email: string };
  priorityChoice: boolean;
  defaultPriority: TicketPriority;
  submissionKey: string;
  today: string;
  onBehalfOf?: number; // v1.94.0 (D-458): Super Admin raising it for this person (checked on the server)
}) {
  const { result, pending, onSubmit } = useActionForm(raiseTicketAction);
  return (
    <form onSubmit={onSubmit} className="max-w-form space-y-5" aria-label="New ticket" data-testid="raise-ticket">
      <input type="hidden" name="type" value={typeId} />
      <input type="hidden" name="submission_key" value={submissionKey} />
      {onBehalfOf ? <input type="hidden" name="onBehalfOf" value={onBehalfOf} /> : null}
      {/* Filled in from your user details (owner's brief §3). */}
      <section className="card grid gap-3 px-5 py-4 sm:grid-cols-2 lg:grid-cols-4" aria-label="Your details">
        {[
          ["Employee name", me.name],
          ["Employee ID", me.loginId],
          ["Department", me.department ?? "—"],
          ["Email", me.email],
        ].map(([label, value]) => (
          <div key={label}>
            <p className="text-caption text-ink-muted">{label}</p>
            <p className="break-words text-label font-medium">{value}</p>
          </div>
        ))}
      </section>
      <section className="card space-y-4 px-5 py-4">
        <p className="text-label">
          <span className="text-ink-muted">Ticket type:</span> <span className="font-medium">{categoryName} · {typeName}</span>
        </p>
        <div>
          <label htmlFor="ticket-title" className="field-label">
            Subject <span className="text-danger-600" aria-hidden="true">*</span>
          </label>
          <input id="ticket-title" name="title" required minLength={3} maxLength={200} className="field-input" aria-required="true" />
          <FieldError result={result} name="title" />
        </div>
        <div>
          {/* v1.55.2 (D-330, owner): the box is headed "Issue Description". */}
          <p className="field-label">
            Issue Description <span className="text-danger-600" aria-hidden="true">*</span>
          </p>
          <RichEditor id="ticket-description" name="description" label="Issue Description" placeholder="Describe the issue: what happened, where, and since when." minHeight={140} maxLength={20000} testId="ticket-description" />
          <FieldError result={result} name="description" />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {priorityChoice && (
            <div>
              <label htmlFor="ticket-priority" className="field-label">
                Priority <span className="text-danger-600" aria-hidden="true">*</span>
              </label>
              <select id="ticket-priority" name="priority" defaultValue={defaultPriority} required aria-required="true" className="field-input">
                {TICKET_PRIORITIES.map((priority) => (
                  <option key={priority} value={priority}>
                    {TICKET_PRIORITY_LABEL[priority]}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div>
            <label htmlFor="ticket-required" className="field-label">
              Required date <span className="text-danger-600" aria-hidden="true">*</span>
            </label>
            <DateField id="ticket-required" name="required_on" label="Required date" min={today} required invalid={Boolean(result && !result.ok && result.fieldErrors?.required_on)} />
            <FieldError result={result} name="required_on" />
          </div>
        </div>
        {form.length > 0 && <DynamicFields fields={form} mode="submit" people={people} lookups={lookups} result={result} />}
        <div>
          <p className="field-label">Attachments</p>
          <FileListInput id="ticket-files" name="attachments" accept={ACCEPT} maxFiles={10} />
        </div>
        <FieldError result={result} name="form" />
      </section>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pending={pending}>Raise ticket</SubmitButton>
        <ResultMessage result={result} />
      </div>
    </form>
  );
}

// Coordinator: assign (or reassign) to an employee with a target date and remarks.
export function AssignTicketForm({ ticketId, rowVersion, people, current, defaultTarget, today, reassign }: { ticketId: number; rowVersion: number; people: PersonChoice[]; current: number | null; defaultTarget: string; today: string; reassign: boolean }) {
  const { result, pending, onSubmit } = useActionForm(assignTicketAction);
  return (
    <form onSubmit={onSubmit} className="space-y-3" aria-label={reassign ? "Reassign the ticket" : "Assign the ticket"} data-testid="assign-ticket">
      <input type="hidden" name="ticketId" value={ticketId} />
      <input type="hidden" name="rowVersion" value={rowVersion} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="assign-person" className="field-label">
            Assign to <span className="text-danger-600" aria-hidden="true">*</span>
          </label>
          <PersonSelect id="assign-person" name="assignee" options={people} defaultValue={current} required ariaLabel="Assign to" testId="assign-person" />
          <FieldError result={result} name="assignee" />
        </div>
        <div>
          <label htmlFor="assign-target" className="field-label">
            Target date <span className="text-danger-600" aria-hidden="true">*</span>
          </label>
          <DateField id="assign-target" name="target" label="Target date" min={today} defaultValue={defaultTarget ?? ""} required invalid={Boolean(result && !result.ok && result.fieldErrors?.target)} />
          <FieldError result={result} name="target" />
        </div>
      </div>
      <div>
        <label htmlFor="assign-remarks" className="field-label">
          Remarks for the assignee
        </label>
        <RichEditor id="assign-remarks" name="remarks" variant="composer" label="Remarks for the assignee" placeholder="" maxLength={4000} minHeight={64} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pending={pending} className="btn-compact">
          {reassign ? "Reassign" : "Assign"}
        </SubmitButton>
        <Hint text="Assigning makes a task in the employee's Tasks, linked to this ticket. They work on it there; completing it asks the requester to confirm." align="start" />
      </div>
      <ResultMessage result={result} />
    </form>
  );
}

// Requester: confirm (optional rating 1-5 and feedback) or reopen (reason required).
export function ConfirmTicketForms({ ticketId }: { ticketId: number }) {
  const accept = useActionForm(acceptResolutionAction);
  const reopen = useActionForm(reopenTicketAction);
  const [rating, setRating] = useState<number | null>(null);
  return (
    <div className="grid gap-4 md:grid-cols-2" data-testid="confirm-ticket">
      <form onSubmit={accept.onSubmit} className="space-y-3 rounded-md border border-line p-4" aria-label="Confirm resolution">
        <input type="hidden" name="ticketId" value={ticketId} />
        <input type="hidden" name="rating" value={rating ?? ""} />
        <h3 className="font-semibold">Confirm resolution</h3>
        <fieldset>
          <legend className="field-label">Rating (optional)</legend>
          <div className="flex gap-1" role="radiogroup" aria-label="Rating">
            {[1, 2, 3, 4, 5].map((value) => (
              <button key={value} type="button" role="radio" aria-checked={rating === value} aria-label={`${value} out of 5`} onClick={() => setRating(rating === value ? null : value)} className={`h-9 w-9 rounded-md border text-label font-semibold ${rating !== null && value <= rating ? "border-warning-600 bg-warning-50 text-warning-600" : "border-line text-ink-muted hover:bg-surface-muted"}`}>
                {value}★
              </button>
            ))}
          </div>
          <FieldError result={accept.result} name="rating" />
        </fieldset>
        <div>
          <label htmlFor="confirm-feedback" className="field-label">
            Feedback (optional)
          </label>
          <textarea id="confirm-feedback" name="feedback" rows={2} maxLength={1000} className="field-input" />
        </div>
        <SubmitButton pending={accept.pending} className="btn-compact">
          Confirm and close
        </SubmitButton>
        <ResultMessage result={accept.result} />
      </form>
      {/* v1.117.0 (D-685): the reason card. The server keeps the reason as plain text, 3 to 2,000 characters (server/tickets/service.ts). */}
      <form onSubmit={reopen.onSubmit} aria-label="Reopen the ticket">
        <input type="hidden" name="ticketId" value={ticketId} />
        <ReasonCard
          icon={RotateCcw}
          title="Not solved?"
          subtitle="Say why it isn't solved (3 characters or more); it goes back to the assignee."
          testId="reason-card-reopen-ticket"
          actions={
            <SubmitButton pending={reopen.pending} variant="secondary" className="btn-compact">
              <span className="inline-flex items-center gap-1.5">
                <RotateCcw aria-hidden="true" className="h-4 w-4" />
                Reopen ticket
              </span>
            </SubmitButton>
          }
        >
          <div>
            <label htmlFor="reopen-reason" className="sr-only">
              Reason
            </label>
            <PlainReasonBox id="reopen-reason" name="reason" label="Reason" placeholder="Enter why it isn't solved..." maxLength={2000} rows={3} required minLength={3} invalid={Boolean(reopen.result && !reopen.result.ok && reopen.result.fieldErrors?.reason)} />
            <FieldError result={reopen.result} name="reason" />
          </div>
          <ResultMessage result={reopen.result} />
        </ReasonCard>
      </form>
    </div>
  );
}

// Remarks (and files) on the ticket; coordinators and the assignee may keep one internal.
// v1.92.0 (D-439): canAttach false for a Commenter (a collaborator without the Ticketing module).
export function TicketRemarkForm({ ticketId, canInternal, canAttach = true }: { ticketId: number; canInternal: boolean; canAttach?: boolean }) {
  const { result, pending, onSubmit } = useActionForm(commentTicketAction);
  const [editorKey, setEditorKey] = useState(0);
  // The box empties once the remark is saved.
  useEffect(() => {
    if (result?.ok) setEditorKey((value) => value + 1);
  }, [result]);
  return (
    <form
      onSubmit={onSubmit}
      className="space-y-3"
      aria-label="Add a remark"
      data-testid="ticket-remark"
    >
      <input type="hidden" name="ticketId" value={ticketId} />
      {/* v1.116.0 (owner's mockup A, D-683): Enter adds the remark, Shift+Enter is a new line; Attach opens the remark's files picker. */}
      <RichEditor key={editorKey} id="ticket-remark" name="body" label="Remark" variant="composer" placeholder="Write a remark..." minHeight={70} maxLength={4000} testId="ticket-remark-editor" send={{ label: "Add remark", pending }} onAttach={canAttach ? openFilePicker("#ticket-remark-files") : undefined} />
      <FieldError result={result} name="body" />
      {canAttach && <FileListInput id="ticket-remark-files" name="attachments" accept={ACCEPT} maxFiles={10} ariaLabel="Attach files to the remark" />}
      <div className="flex flex-wrap items-center gap-3">
        {canInternal && (
          <label className="flex items-center gap-2 text-label">
            <input type="checkbox" name="internal" value="yes" /> Internal (the requester doesn&apos;t see it)
          </label>
        )}
      </div>
      <ResultMessage result={result} />
    </form>
  );
}

// v1.59.3 (D-362, owner: "For Ticket assignment i dont want task to be created
// instead i want an option to update the task status in the ticket itself"):
// the assignee's controls, on the ticket page (full) and on an Assigned to me
// row (compact): Start work, then Mark resolved with what was done.
export function TicketWorkForm({ ticketId, rowVersion = null, canStart, canResolve, compact = false }: { ticketId: number; rowVersion?: number | null; canStart: boolean; canResolve: boolean; compact?: boolean }) {
  const start = useActionForm(ticketWorkAction);
  const resolve = useActionForm(ticketWorkAction);
  const resolving = useReasonPanel(!compact);
  if (!canStart && !canResolve) return null;
  const hidden = (step: "START" | "RESOLVE") => (
    <>
      <input type="hidden" name="ticketId" value={ticketId} />
      <input type="hidden" name="step" value={step} />
      {rowVersion !== null && <input type="hidden" name="rowVersion" value={rowVersion} />}
    </>
  );
  return (
    <div className={compact ? "space-y-2" : "space-y-4"} data-testid={compact ? "ticket-work-row" : "ticket-work"}>
      {canStart && (
        <form onSubmit={start.onSubmit} className={compact ? "inline" : ""}>
          {hidden("START")}
          <SubmitButton pending={start.pending} variant={compact ? "secondary" : "primary"} className="btn-compact">
            Start work
          </SubmitButton>
          {!compact && <p className="mt-1 text-caption text-ink-muted">Sets it to In progress and tells the requester.</p>}
          <ResultMessage result={start.result} />
        </form>
      )}
      {canResolve && compact && !resolving.open && (
        <button ref={resolving.opener} type="button" className="btn-secondary btn-compact ml-2" onClick={resolving.show}>
          Mark resolved
        </button>
      )}
      {canResolve && resolving.open && (
        // v1.117.0 (D-685): the reason card. The server keeps what was done as rich text, 3 to 4,000 characters (server/tickets/service.ts).
        <form onSubmit={resolve.onSubmit} aria-label="Mark resolved">
          {hidden("RESOLVE")}
          <ReasonCard
            icon={CircleCheckBig}
            title="Mark resolved"
            subtitle={compact ? "Say what was done (3 characters or more)." : "Say what was done (3 characters or more). The requester is asked to confirm (or reopen it) within 4 working days."}
            onBack={compact ? resolving.back : undefined}
            testId="reason-card-resolve"
            actions={
              <>
                {compact && <BackButton onBack={resolving.back} primary={false} />}
                <SubmitButton pending={resolve.pending} className="btn-compact">
                  <span className="inline-flex items-center gap-1.5">
                    <CircleCheckBig aria-hidden="true" className="h-4 w-4" />
                    Mark resolved
                  </span>
                </SubmitButton>
              </>
            }
          >
            <div>
              <label htmlFor={`resolve-${ticketId}${compact ? "-row" : ""}`} className="sr-only">
                What was done
              </label>
              <RichEditor id={`resolve-${ticketId}${compact ? "-row" : ""}`} name="remarks" label="What was done" variant="reason" placeholder="Enter what was done..." ariaRequired maxLength={4000} minHeight={compact ? 72 : 120} autoFocus={compact} />
              <FieldError result={resolve.result} name="remarks" />
            </div>
            <ResultMessage result={resolve.result} />
          </ReasonCard>
        </form>
      )}
    </div>
  );
}
