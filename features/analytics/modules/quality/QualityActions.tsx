"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCheck, MessageSquarePlus, PlayCircle, RotateCcw, ShieldCheck, UserPlus } from "lucide-react";
import { qualityIssueAction, qualityRunChecksAction } from "@/app/users/analytics-actions";
import { NOTE_MAX, type IssueAction } from "@/server/analytics/modules/quality/spec";

// v1.106.0 (D-607, D-608; owner's brief §7 "10 Data Quality" P3): the issue
// actions of Assignment & Tracking. The page shows only the moves the issue's
// status allows; the server checks everything again (who may act, the move,
// the version shown here, the live re-check) and refuses with a reason.
type Message = { tone: "ok" | "error"; text: string } | null;

function Feedback({ message }: { message: Message }) {
  if (!message) return null;
  return (
    <p role={message.tone === "error" ? "alert" : "status"} className={`text-label ${message.tone === "error" ? "text-danger-600" : "text-success-600"}`} data-testid="quality-action-message">
      {message.text}
    </p>
  );
}

export function QualityIssueActions({ issueId, version, actions, assignees, assignedTo }: { issueId: number; version: number; actions: IssueAction[]; assignees: { id: number; name: string }[]; assignedTo: number | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<Message>(null);
  const [assignee, setAssignee] = useState(assignedTo === null ? "0" : String(assignedTo));
  const [note, setNote] = useState("");
  const send = (action: IssueAction, extra: Record<string, unknown> = {}) =>
    start(async () => {
      const result = await qualityIssueAction({ issueId, action, version, note, ...extra });
      setMessage({ tone: result.ok ? "ok" : "error", text: result.message });
      if (result.ok) {
        setNote("");
        router.refresh();
      }
    });
  const has = (action: IssueAction) => actions.includes(action);
  return (
    <div className="space-y-3" data-testid="quality-issue-actions">
      {has("assign") && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-[14rem] flex-1">
            <span className="field-label">Assigned to</span>
            <select value={assignee} onChange={(event) => setAssignee(event.target.value)} className="field-input field-compact" data-testid="quality-assignee">
              <option value="0">Nobody (unassigned)</option>
              {assignees.map((person) => (
                <option key={person.id} value={String(person.id)}>
                  {person.name}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn-secondary btn-compact inline-flex min-h-6 items-center gap-1" disabled={pending} onClick={() => send("assign", { assigneeId: Number(assignee) })} data-testid="quality-assign">
            <UserPlus aria-hidden="true" className="h-4 w-4" /> {assignedTo === null ? "Assign" : "Reassign"}
          </button>
        </div>
      )}
      <label className="block">
        <span className="field-label">Note (needed for a comment and for reopening)</span>
        <textarea value={note} onChange={(event) => setNote(event.target.value)} maxLength={NOTE_MAX} rows={3} className="field-input" data-testid="quality-note" />
      </label>
      <div className="flex flex-wrap gap-2">
        {has("comment") && (
          <button type="button" className="btn-secondary btn-compact inline-flex min-h-6 items-center gap-1" disabled={pending || !note.trim()} onClick={() => send("comment")} data-testid="quality-comment">
            <MessageSquarePlus aria-hidden="true" className="h-4 w-4" /> Add comment
          </button>
        )}
        {has("fix") && (
          <button type="button" className="btn-primary btn-compact inline-flex min-h-6 items-center gap-1" disabled={pending} onClick={() => send("fix")} data-testid="quality-fix">
            <CheckCheck aria-hidden="true" className="h-4 w-4" /> Mark fixed
          </button>
        )}
        {has("verify") && (
          <button type="button" className="btn-primary btn-compact inline-flex min-h-6 items-center gap-1" disabled={pending} onClick={() => send("verify")} data-testid="quality-verify">
            <ShieldCheck aria-hidden="true" className="h-4 w-4" /> Verify
          </button>
        )}
        {has("reopen") && (
          <button type="button" className="btn-secondary btn-compact inline-flex min-h-6 items-center gap-1" disabled={pending || !note.trim()} onClick={() => send("reopen")} data-testid="quality-reopen">
            <RotateCcw aria-hidden="true" className="h-4 w-4" /> Reopen
          </button>
        )}
      </div>
      <p className="text-caption text-ink-muted">Mark fixed and Verify first run this issue&apos;s check again for the record: a record still found can&apos;t be marked fixed or verified. Whoever marks an issue fixed doesn&apos;t verify it.</p>
      <Feedback message={message} />
    </div>
  );
}

export function RunChecksButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<Message>(null);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        className="btn-secondary btn-compact inline-flex min-h-6 items-center gap-1"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const result = await qualityRunChecksAction();
            setMessage({ tone: result.ok ? "ok" : "error", text: result.message });
            if (result.ok) router.refresh();
          })
        }
        data-testid="quality-run-checks"
      >
        <PlayCircle aria-hidden="true" className="h-4 w-4" /> {pending ? "Running the checks…" : "Run checks now"}
      </button>
      <Feedback message={message} />
    </span>
  );
}
