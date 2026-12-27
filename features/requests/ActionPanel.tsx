"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { isTyping } from "@/features/shell/shortcuts";
import { Check, CircleHelp, MessageSquareWarning, PauseCircle, PencilLine, PlayCircle, Power, RotateCcw, Trash2, XCircle, type LucideIcon } from "lucide-react";
import { ConfirmDialog, Dialog } from "@/features/ui/Dialog";
import { answerInfoAction, decideAction, delegateTaskAction, recallAction, reopenAction, resolveBlockedAction, resumeAction, withdrawAction } from "@/app/users/actions";
import { FieldError, ResultMessage, useActionForm } from "@/features/ui/form";
import { openedFromQueue } from "@/features/requests/next-waiting";
import { Hint } from "@/features/ui/Hint";
import { PersonSelect } from "@/features/ui/PersonSelect";
import { RichEditor } from "@/features/ui/RichEditor";
import { RichText } from "@/features/work/RichText";
import { isRichHtml } from "@/lib/richtext/detect";
import { BackButton, PlainReasonBox, ReasonCard } from "@/features/ui/ReasonCard";
import { DateField } from "@/features/ui/DateField";

// What the signed-in person can do on this request right now (F-14). The
// server decides again on every press (F-12).
// A work task (D-097) is marked done, or sent back; it can't be rejected.
export type DecisionKind = "APPROVE" | "REQUEST_CHANGES" | "HOLD" | "REJECT" | "INFO";

const DECISION_CARD: Record<DecisionKind, { icon: LucideIcon; title: (work: boolean) => string; subtitle: (work: boolean) => string; placeholder: string }> = {
  APPROVE: { icon: Check, title: (work) => (work ? "Mark as done" : "Approve"), subtitle: (work) => (work ? "Say what you did (optional)." : "Add a comment for the requester (optional)."), placeholder: "Enter a comment..." },
  REQUEST_CHANGES: { icon: MessageSquareWarning, title: () => "Ask for changes", subtitle: () => "Say what should change; the requester sees it. A reason is required.", placeholder: "Enter what should change..." },
  HOLD: { icon: PauseCircle, title: () => "Put on hold", subtitle: () => "Say why it waits (optional). The response time stops until it is resumed.", placeholder: "Enter reason for holding..." },
  REJECT: { icon: XCircle, title: () => "Reject", subtitle: () => "Say why it is rejected; the requester sees it. A reason is required, and this can't be undone.", placeholder: "Enter reason for rejection..." },
  INFO: { icon: CircleHelp, title: () => "Ask a question", subtitle: () => "Ask the requester; they answer on the request. A question is required.", placeholder: "Enter your question..." },
};

// v1.127.0 (D-766, owner): asking for changes needs a "Respond by" date AND time
// (India time), prefilled with the default (N working days at 6:00 pm, worked out
// on the server: respondBy), in the future. The server checks it again.
function RespondByField({ id, defaultValue, result, required, hint }: { id: string; defaultValue: string; result: Parameters<typeof FieldError>[0]["result"]; required: boolean; hint?: string }) {
  return (
    <div data-testid="respond-by">
      <label htmlFor={id} className="field-label">
        Respond by{hint ? <span className="font-normal text-ink-faint"> {hint}</span> : null}
      </label>
      <DateField id={id} name="respondBy" label="Respond by" defaultValue={defaultValue} withTime defaultTime="18:00" required={required} min={defaultValue ? new Date().toISOString().slice(0, 10) : undefined} testId="respond-by-field" />
      <p className="mt-1 text-label text-ink-muted">The requester has until then to make the changes and resubmit (India time). Their task is due then.</p>
      <FieldError result={result} name="respondBy" />
    </div>
  );
}

export function DecisionForm({ requestId, taskKey, label, work = false, only, idPrefix = "comment", onBack, respondBy = "" }: { requestId: number; taskKey: string; label: string; work?: boolean; only?: DecisionKind; idPrefix?: string; onBack?: () => void; respondBy?: string }) {
  // D-234 (Peak-end): once the decision is saved, the page itself says what is
  // next (the decision panel goes away as the page refreshes).
  // v1.80.0 (D-407, point 13): opened from Waiting for me, a decision moves on
  // to the next request waiting ("Next waiting for you", flow=next).
  const [flow, setFlow] = useState(false);
  useEffect(() => setFlow(openedFromQueue(requestId)), [requestId]);
  const { result, pending, onSubmit } = useActionForm(decideAction, { successHref: `/users/requests/${requestId}?decided=1${flow ? "&flow=next" : ""}` });
  // D-234 (Fitts, Von Restorff): Reject is apart from the rest, in the
  // danger style, and asks first (it can't be undone). An empty reason goes
  // straight to the server, which asks for one.
  const form = useRef<HTMLFormElement>(null);
  const rejectButton = useRef<HTMLButtonElement>(null);
  const confirmed = useRef(false);
  const [asking, setAsking] = useState(false);
  // D-234 (Doherty): the pressed button says "Working…".
  const [pressed, setPressed] = useState<DecisionKind | null>(null);
  const working = (kind: DecisionKind) => pending && (only === kind || pressed === kind);
  const text: Record<DecisionKind, string> = { APPROVE: work ? "Mark as done" : "Approve", REQUEST_CHANGES: "Ask for changes", HOLD: "Put on hold", INFO: "Ask a question", REJECT: "Reject" };
  const decisionButton = (kind: DecisionKind) => {
    const Icon = DECISION_CARD[kind].icon;
    // In a reason card the action is the primary button, except Reject: the destructive choice is
    // secondary with a danger icon and text, and Back is primary (the safe choice).
    const style = only
      ? kind === "REJECT"
        ? "btn-secondary btn-compact text-danger-600"
        : "btn-primary btn-compact"
      : kind === "APPROVE"
        ? "btn-primary btn-compact"
        : kind === "REJECT"
          ? "btn-danger-quiet btn-compact"
          : "btn-secondary btn-compact";
    return (
      <button key={kind} ref={kind === "REJECT" ? rejectButton : undefined} type="submit" name="decision" value={kind} disabled={pending} className={`${style} ${only ? "inline-flex items-center gap-1.5" : ""}`}>
        {only && <Icon aria-hidden="true" className={`h-4 w-4 ${kind === "REJECT" ? "text-danger-600" : ""}`} />}
        {working(kind) ? "Working…" : text[kind]}
      </button>
    );
  };
  return (
    <form
      ref={form}
      onSubmit={(event) => {
        const kind = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value as DecisionKind | undefined;
        const comment = new FormData(event.currentTarget).get("comment");
        if (kind === "REJECT" && !confirmed.current && typeof comment === "string" && comment.trim()) {
          event.preventDefault();
          setAsking(true);
          return;
        }
        confirmed.current = false;
        setPressed(kind ?? null);
        onSubmit(event);
      }}
      className={only ? "space-y-3" : "space-y-3 px-5 py-4"}
    >
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="taskKey" value={taskKey} />
      {work && <input type="hidden" name="work" value="1" />}
      {only ? (
        // v1.117.0 (owner's reason-card mockup, D-685): one decision in its drawer or dialog is a reason card
        // (the dialog's own title is the card's title). The server's rules stay (app/users/actions.ts
        // decideAction): a reason is required to reject, ask for changes or ask a question; up to 2,000
        // characters of text, which the counter shows.
        <ReasonCard
          embedded
          icon={DECISION_CARD[only].icon}
          title={DECISION_CARD[only].title(work)}
          subtitle={DECISION_CARD[only].subtitle(work)}
          testId={`reason-card-${only.toLowerCase()}`}
          actions={
            <>
              {only !== "REJECT" && onBack && <BackButton onBack={onBack} primary={false} />}
              {decisionButton(only)}
              {only === "REJECT" && onBack && <BackButton onBack={onBack} primary />}
            </>
          }
        >
          <div>
            <label htmlFor={`${idPrefix}-${taskKey}`} className="sr-only">
              {only === "INFO" ? "Your question for the requester" : "Comment"}
            </label>
            <RichEditor id={`${idPrefix}-${taskKey}`} name="comment" variant="reason" label={only === "INFO" ? "Your question for the requester" : "Comment"} placeholder={DECISION_CARD[only].placeholder} maxLength={2000} minHeight={120} autoFocus ariaRequired={only === "REJECT" || only === "REQUEST_CHANGES" || only === "INFO"} testId="decision-comment" />
            <FieldError result={result} name="comment" />
          </div>
          {only === "REQUEST_CHANGES" && <RespondByField id={`${idPrefix}-respond-${taskKey}`} defaultValue={respondBy} result={result} required />}
        </ReasonCard>
      ) : (
        <>
          <p className="font-medium">
            {work ? "Your task" : "Your decision"}: {label}
          </p>
          <div>
            <div className="flex items-center gap-1">
              <label htmlFor={`${idPrefix}-${taskKey}`} className="field-label">
                Comment
              </label>
              <Hint text={work ? "Say what you did. Required to ask for changes or a question." : "Required to reject, ask for changes or ask a question."} align="start" className="mb-1.5" />
            </div>
            {/* v1.114.0 (owner): the comment formats like an email (the full editor). v1.117.0 (D-685): the reason box, with the server's 2,000 limit as its counter. */}
            <RichEditor id={`${idPrefix}-${taskKey}`} name="comment" variant="reason" label="Comment" placeholder={work ? "Enter what you did..." : "Enter a comment (required to reject, ask for changes or ask a question)..."} maxLength={2000} minHeight={72} testId="decision-comment" />
            <FieldError result={result} name="comment" />
          </div>
          <RespondByField id={`${idPrefix}-respond-${taskKey}`} defaultValue={respondBy} result={result} required={false} hint="(if you ask for changes)" />
          {/* v1.42.1 (owner's sketch): the decisions as a grid of equal buttons; a single one keeps its own size.
              v1.49.5 (owner's screenshot): as many columns as fit with each label on one line, so "Ask for changes" doesn't break in the narrow side column. */}
          <div className="grid grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))] gap-2 [&>button]:h-auto [&>button]:min-h-control-md [&>button]:w-full [&>button]:justify-center [&>button]:whitespace-normal [&>button]:leading-tight" data-testid="decision-buttons">
            {(["APPROVE", "REQUEST_CHANGES", "HOLD", "INFO", "REJECT"] as const).filter((kind) => !(work && kind === "REJECT")).map((kind) => decisionButton(kind))}
          </div>
        </>
      )}
      <ResultMessage result={result} />
      <ConfirmDialog
        open={asking}
        onCancel={() => setAsking(false)}
        onConfirm={() => {
          setAsking(false);
          confirmed.current = true;
          form.current?.requestSubmit(rejectButton.current ?? undefined);
        }}
        title="Reject this request?"
        body="The requester is told and the request closes. This can't be undone."
        confirmLabel="Yes, reject"
        tone="danger"
      />
    </form>
  );
}

// IT moves a blocked step on (D-098): give it to people, skip it, try the
// approvers again after fixing the masters, or pick a path on a choice.
export interface BlockedStep {
  nodeId: string;
  label: string;
  kind: "APPROVAL" | "CONDITION";
  work: boolean;
  reason: string;
  paths: { edgeId: string; label: string }[];
}

export function BlockedStepForm({ requestId, step, people }: { requestId: number; step: BlockedStep; people: { id: number; label: string; detail?: string }[] }) {
  const { result, pending, onSubmit } = useActionForm(resolveBlockedAction);
  const choices = step.kind === "CONDITION" ? (["TAKE_PATH", "RETRY"] as const) : (["ASSIGN", "SKIP", "RETRY"] as const);
  const [action, setAction] = useState<(typeof choices)[number]>(choices[0]);
  const words: Record<string, string> = {
    ASSIGN: step.work ? "Give this task to:" : "These people approve this step:",
    SKIP: "Skip this step (it isn't needed)",
    RETRY: "Try again (after fixing the department, designation or group)",
    TAKE_PATH: "Send it down this path:",
  };
  return (
    <form onSubmit={onSubmit} className="space-y-3 px-5 py-4">
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="nodeId" value={step.nodeId} />
      <p className="font-medium">
        Blocked: {step.label} <span className="font-normal text-ink-muted">({step.reason})</span>
      </p>
      <fieldset className="space-y-2">
        <legend className="sr-only">How to move it on</legend>
        {choices.map((choice) => (
          <label key={choice} className="flex items-start gap-2 text-label">
            <input type="radio" name="action" value={choice} checked={action === choice} onChange={() => setAction(choice)} className="mt-1" />
            <span>{words[choice]}</span>
          </label>
        ))}
      </fieldset>
      {action === "ASSIGN" && (
        <div>
          <label htmlFor={`assign-${step.nodeId}`} className="field-label">
            People (hold Ctrl to pick several)
          </label>
          <select id={`assign-${step.nodeId}`} name="userIds" multiple className="field-input h-auto min-h-32 py-2">
            {people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.label}
              </option>
            ))}
          </select>
          <FieldError result={result} name="userIds" />
        </div>
      )}
      {action === "TAKE_PATH" && (
        <select name="edgeId" aria-label="Path" className="field-input">
          {step.paths.map((path) => (
            <option key={path.edgeId} value={path.edgeId}>
              {path.label}
            </option>
          ))}
        </select>
      )}
      <div>
        <div className="flex items-center gap-1">
          <label htmlFor={`unblock-reason-${step.nodeId}`} className="field-label">
            Reason
          </label>
          <Hint text="Shown on the timeline and to the requester." align="start" className="mb-1.5" />
        </div>
        <input id={`unblock-reason-${step.nodeId}`} name="reason" maxLength={500} className="field-input" />
        <FieldError result={result} name="reason" />
      </div>
      <button type="submit" disabled={pending} className="btn-primary btn-compact">
        {pending ? "Working…" : "Move it on"}
      </button>
      <ResultMessage result={result} />
    </form>
  );
}

// v1.48.1 (owner: "if it is put on hold the approver should have the option to
// resume"): while a request is on hold nothing can be decided (the engine
// refuses), so the approver sees why it is paused and Resume first.
export function ResumeForm({ requestId, reason }: { requestId: number; reason?: string | null }) {
  const { result, pending, onSubmit } = useActionForm(resumeAction);
  return (
    <form onSubmit={onSubmit} className="space-y-2 px-5 py-4" data-testid="resume-form">
      <input type="hidden" name="requestId" value={requestId} />
      <p className="flex items-center gap-2 text-label font-semibold text-warning-600">
        <PauseCircle aria-hidden="true" className="h-4 w-4" /> Paused: on hold
      </p>
      {/* v1.118.0 (D-687): a formatted hold reason is drawn formatted, never as its tags. */}
      {reason && (isRichHtml(reason) ? <RichText text={reason} className="text-label text-ink-muted" /> : <p className="text-label text-ink-muted">“{reason}”</p>)}
      <p className="text-caption text-ink-muted">Resume it to approve, return or reject it.</p>
      <button type="submit" disabled={pending} className="btn-primary btn-compact">
        <PlayCircle aria-hidden="true" className="h-4 w-4" /> {pending ? "Working…" : "Resume"}
      </button>
      <ResultMessage result={result} />
    </form>
  );
}

// v1.48.1: on a phone, while the request is on hold the decision bar is one
// Resume button (the approve/return/hold/reject bar comes back after it).
export function MobileResumeBar({ requestId }: { requestId: number }) {
  const { result, pending, onSubmit } = useActionForm(resumeAction);
  useEffect(() => {
    document.body.dataset.decisionBar = "1";
    return () => {
      delete document.body.dataset.decisionBar;
    };
  }, []);
  return (
    <form
      onSubmit={onSubmit}
      role="region"
      aria-label="Your decision"
      className="mob-decision-bar fixed inset-x-0 bottom-[calc(56px+env(safe-area-inset-bottom))] z-sticky border-t border-line bg-surface px-3 py-2 shadow-overlay md:hidden"
      data-testid="resume-bar"
    >
      <input type="hidden" name="requestId" value={requestId} />
      <button type="submit" disabled={pending} className="btn-primary w-full">
        <PlayCircle aria-hidden="true" className="h-4 w-4" /> {pending ? "Working…" : "Resume (on hold)"}
      </button>
      <ResultMessage result={result} />
    </form>
  );
}

// v1.117.0 (D-685): the request's own reason panels are reason cards that stay open (each is a
// side panel of its own, so there is nothing to go back to). The server keeps these reasons as
// plain text, up to 500 characters (app/users/actions.ts): Withdraw optional, Reopen required,
// Recall 3 characters or more.
export function WithdrawForm({ requestId }: { requestId: number }) {
  const { result, pending, onSubmit, confirmBar } = useActionForm(withdrawAction, {
    confirmTitle: "Withdraw this request?",
    confirmLabel: "Yes, withdraw",
    confirmTone: "danger",
    confirm: "Withdraw this request? It can't be undone; you'd raise a new one instead.",
  });
  return (
    <form onSubmit={onSubmit} className="px-5 py-4">
      <input type="hidden" name="requestId" value={requestId} />
      <ReasonCard
        icon={Power}
        frame={false}
        titleId="withdraw-title"
        title="Withdraw this request"
        subtitle="Closes it now; anyone still to approve is told it's no longer needed. Reason (optional)."
        testId="reason-card-withdraw"
        actions={
          <button type="submit" disabled={pending} className="btn-secondary btn-compact inline-flex items-center gap-1.5 text-danger-600">
            <Trash2 aria-hidden="true" className="h-4 w-4 text-danger-600" />
            {pending ? "Working…" : "Withdraw"}
          </button>
        }
      >
        <PlainReasonBox id="withdraw-reason" name="reason" label="Reason for withdrawing" placeholder="Enter reason for withdrawing (optional)..." maxLength={500} rows={3} />
        <ResultMessage result={result} />
      </ReasonCard>
      {confirmBar}
    </form>
  );
}

export function ReopenForm({ requestId }: { requestId: number }) {
  const { result, pending, onSubmit, confirmBar } = useActionForm(reopenAction, { confirm: "It goes through every level again.", confirmTitle: "Reopen this approved request?", confirmLabel: "Yes, reopen" });
  return (
    <form onSubmit={onSubmit} className="px-5 py-4">
      <input type="hidden" name="requestId" value={requestId} />
      <ReasonCard
        icon={RotateCcw}
        frame={false}
        titleId="reopen-title"
        title="Reopen (Super Admin)"
        subtitle="Starts approval again from the first level, on the same number; the earlier approvals stay in the history. A reason is required."
        testId="reason-card-reopen-request"
        actions={
          <button type="submit" disabled={pending} className="btn-primary btn-compact inline-flex items-center gap-1.5">
            <RotateCcw aria-hidden="true" className="h-4 w-4" />
            {pending ? "Working…" : "Reopen"}
          </button>
        }
      >
        <div>
          <PlainReasonBox id="reopen-reason" name="reason" label="Reason for reopening" placeholder="Enter reason for reopening..." maxLength={500} rows={3} required invalid={Boolean(result && !result.ok && result.fieldErrors?.reason)} />
          <FieldError result={result} name="reason" />
        </div>
        <ResultMessage result={result} />
      </ReasonCard>
      {confirmBar}
    </form>
  );
}

// RA-02: on phones, the actions the person may take stay at the bottom of
// the screen. Each opens a drawer with the comment box and that one action,
// which goes through the same server action (and checks) as the full form.
// v1.43.0: "Return" (ask for changes), the mobile brief's word; in the
// mobile layout the bar sits on the taller tab bar with 48 px buttons.
export function MobileDecisionBar({ requestId, taskKey, label, work = false, respondBy = "" }: { requestId: number; taskKey: string; label: string; work?: boolean; respondBy?: string }) {
  const [open, setOpen] = useState<DecisionKind | null>(null);
  // D-234 (Fitts, Figure-ground): floating buttons (Pico Bot) move up while
  // this bar is on screen, so nothing sits over Reject.
  useEffect(() => {
    document.body.dataset.decisionBar = "1";
    return () => {
      delete document.body.dataset.decisionBar;
    };
  }, []);
  const actions: { kind: DecisionKind; label: string; icon: React.ReactNode; style: string }[] = [
    { kind: "APPROVE", label: work ? "Done" : "Approve", icon: <Check aria-hidden="true" className="h-4 w-4" />, style: "btn-primary" },
    { kind: "REQUEST_CHANGES", label: "Return", icon: <MessageSquareWarning aria-hidden="true" className="h-4 w-4" />, style: "btn-secondary" },
    { kind: "HOLD", label: "Hold", icon: <PauseCircle aria-hidden="true" className="h-4 w-4" />, style: "btn-secondary" },
    ...(work ? [] : [{ kind: "REJECT" as const, label: "Reject", icon: <XCircle aria-hidden="true" className="h-4 w-4" />, style: "btn-danger-quiet" }]),
  ];
  const titles: Record<DecisionKind, string> = { APPROVE: work ? "Mark as done" : "Approve", REQUEST_CHANGES: "Ask for changes", HOLD: "Put on hold", REJECT: "Reject", INFO: "Ask a question" };
  return (
    <>
      <div role="region" aria-label="Your decision" className="mob-decision-bar fixed inset-x-0 bottom-[calc(56px+env(safe-area-inset-bottom))] z-sticky border-t border-line bg-surface px-3 py-2 shadow-overlay md:hidden">
        <div className={`grid gap-2 ${actions.length === 4 ? "grid-cols-4" : "grid-cols-3"}`}>
          {actions.map((action) => (
            <button key={action.kind} type="button" onClick={() => setOpen(action.kind)} className={`${action.style} btn-compact flex-col !gap-0.5 !px-1 !text-[length:calc(12px*var(--text-scale,1))]`}>
              {action.icon}
              {action.label}
            </button>
          ))}
        </div>
      </div>
      <Dialog open={open !== null} onClose={() => setOpen(null)} variant="drawer" title={open ? titles[open] : ""} description={label}>
        {open && <DecisionForm requestId={requestId} taskKey={taskKey} label={label} work={work} only={open} idPrefix="drawer-comment" onBack={() => setOpen(null)} respondBy={respondBy} />}
      </Dialog>
    </>
  );
}

// WS-02: A / C on the request page (or arriving from the queue with
// ?act=approve|changes) open that one action in a dialog. Nothing is decided
// until the person presses the action's button there.
export function DecisionShortcuts({ requestId, taskKey, label, work = false, initial, respondBy = "" }: { requestId: number; taskKey: string; label: string; work?: boolean; initial?: string; respondBy?: string }) {
  const start: DecisionKind | null = initial === "approve" ? "APPROVE" : initial === "changes" ? "REQUEST_CHANGES" : null;
  const [open, setOpen] = useState<DecisionKind | null>(start);
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    // Drop ?act from the address so a reload doesn't reopen it.
    if (start) router.replace(pathname, { scroll: false });
  }, [start, router, pathname]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target) || document.querySelector("dialog[open]")) return;
      const key = event.key.toLowerCase();
      if (key === "a") setOpen("APPROVE");
      if (key === "c") setOpen("REQUEST_CHANGES");
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const title = open === "APPROVE" ? (work ? "Mark as done?" : "Approve this request?") : "Ask for changes";
  return (
    <Dialog open={open !== null} onClose={() => setOpen(null)} title={title} description={label} size="sm">
      {open && <DecisionForm requestId={requestId} taskKey={taskKey} label={label} work={work} only={open} idPrefix="shortcut-comment" onBack={() => setOpen(null)} respondBy={respondBy} />}
    </Dialog>
  );
}

// EN-04 (BD-1): the requester takes it back to change it.
export function RecallForm({ requestId }: { requestId: number }) {
  const { result, pending, onSubmit, confirmBar } = useActionForm(recallAction, {
    confirmTitle: "Recall this request?",
    confirm: "The approvers waiting on it are told it isn't needed for now. Decisions already made stay. You then change it and resubmit.",
    confirmLabel: "Yes, recall",
  });
  return (
    <form onSubmit={onSubmit} className="px-5 py-4">
      <input type="hidden" name="requestId" value={requestId} />
      <ReasonCard
        icon={PencilLine}
        frame={false}
        titleId="recall-title"
        title="Need to change something?"
        subtitle="Recall it, change it and submit it again. Say why (3 characters or more)."
        testId="reason-card-recall"
        actions={
          // v1.49 (owner's layout): "Recall & change".
          <button type="submit" disabled={pending} className="btn-primary btn-compact inline-flex items-center gap-1.5">
            <RotateCcw aria-hidden="true" className="h-4 w-4" />
            {pending ? "Working…" : "Recall & change"}
          </button>
        }
      >
        <div>
          <label htmlFor="recall-reason" className="sr-only">
            Reason for recalling
          </label>
          <PlainReasonBox id="recall-reason" name="reason" label="Reason for recalling" placeholder="e.g. Wrong quote attached" maxLength={500} rows={3} required minLength={3} invalid={Boolean(result && !result.ok && result.fieldErrors?.reason)} />
          <FieldError result={result} name="reason" />
        </div>
        <ResultMessage result={result} />
      </ReasonCard>
      {confirmBar}
    </form>
  );
}

// EN-05: the approver's question, answered by the requester.
export function AnswerQuestionForm({ requestId, question, byName }: { requestId: number; question: string; byName: string }) {
  const { result, pending, onSubmit } = useActionForm(answerInfoAction);
  return (
    <form onSubmit={onSubmit} className="space-y-2 px-5 py-4">
      <input type="hidden" name="requestId" value={requestId} />
      <p className="font-medium">{byName} asked:</p>
      <blockquote className="rounded-md border-l-4 border-warning-600 bg-warning-50 px-3 py-2 text-label">
        <RichText text={question} />
      </blockquote>
      <label htmlFor="info-answer" className="field-label">
        Your answer
      </label>
      <RichEditor id="info-answer" name="answer" label="Your answer" variant="composer" placeholder="Write your answer..." maxLength={2000} minHeight={72} send={{ label: "Send answer", pending }} />
      <FieldError result={result} name="answer" />
      <ResultMessage result={result} />
    </form>
  );
}

// EN-07 (BD-10): pass my own approval to a colleague.
export function DelegateTaskForm({ requestId, taskKey, people }: { requestId: number; taskKey: string; people: { id: number; label: string; detail?: string }[] }) {
  const { result, pending, onSubmit, confirmBar } = useActionForm(delegateTaskAction, {
    confirmTitle: "Pass this approval on?",
    confirm: "Pass it on now? You can't decide it unless it comes back.",
    confirmLabel: "Yes, pass it on",
  });
  return (
    <details className="px-5 py-3">
      <summary className="cursor-pointer text-label font-semibold text-primary-600">Pass this to a colleague</summary>
      <form onSubmit={onSubmit} className="mt-3 space-y-2">
        <input type="hidden" name="requestId" value={requestId} />
        <input type="hidden" name="taskKey" value={taskKey} />
        <label htmlFor={`delegate-to-${taskKey}`} className="field-label">
          Colleague
        </label>
        <PersonSelect id={`delegate-to-${taskKey}`} name="toUserId" options={people} emptyLabel="Choose…" />
        <FieldError result={result} name="toUserId" />
        <label htmlFor={`delegate-reason-${taskKey}`} className="field-label">
          Why
        </label>
        <input id={`delegate-reason-${taskKey}`} name="reason" maxLength={500} className="field-input" placeholder="e.g. They manage this budget" />
        <FieldError result={result} name="reason" />
        <button type="submit" disabled={pending} className="btn-secondary btn-compact">
          {pending ? "Working…" : "Pass it on"}
        </button>
        <ResultMessage result={result} />
        {confirmBar}
      </form>
    </details>
  );
}
