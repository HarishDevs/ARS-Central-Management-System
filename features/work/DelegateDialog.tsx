"use client";

import { useMemo, useRef, useState } from "react";
import { Forward } from "lucide-react";
import { Dialog } from "@/features/ui/Dialog";
import { PeoplePicker, type PersonOption } from "@/features/ui/PeoplePicker";
import { DateField } from "@/features/ui/DateField";
import { useWorkCall, type HolidayChoice } from "@/features/work/client";
import { delegateAction } from "@/app/users/work/delegate-actions";

// v1.97.0 (D-491..D-500, owner 30 Nov 2026): Delegate a task to one or more
// people. "One subtask each" (the owner's "Subtask per person") makes a
// subtask per person under this task, each with its own due date (this
// task's by default), and you keep the task. "Hand it over" (one person)
// changes the assignee; you stay as a collaborator. The server checks it all.
const MAX = 20;
type Mode = "SUBTASKS" | "HANDOVER";

const newKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));

export function DelegateButton({
  taskId,
  title,
  dueDay,
  people,
  meId,
  assigneeId,
  canSubtasks,
  canHandOver,
}: {
  taskId: number;
  title: string;
  dueDay: string; // the task's due day (India), the default for each person
  people: PersonOption[];
  meId: number;
  assigneeId: number;
  canSubtasks: boolean;
  canHandOver: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>(canSubtasks ? "SUBTASKS" : "HANDOVER");
  const [chosen, setChosen] = useState<number[]>([]);
  const [due, setDue] = useState<Record<number, string>>({});
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const key = useRef(newKey());
  const { call, pending } = useWorkCall();
  // You and (for a hand-over) the current assignee aren't offered; the server refuses them anyway.
  const options = useMemo(() => people.filter((person) => person.id !== meId && (mode === "SUBTASKS" || person.id !== assigneeId)), [people, meId, assigneeId, mode]);
  const names = useMemo(() => new Map(people.map((person) => [person.id, person.label])), [people]);
  const limit = mode === "HANDOVER" ? 1 : MAX;

  const start = () => {
    key.current = newKey();
    setMode(canSubtasks ? "SUBTASKS" : "HANDOVER");
    setChosen([]);
    setDue({});
    setNote("");
    setError("");
    setOpen(true);
  };
  const switchMode = (next: Mode) => {
    setMode(next);
    setError("");
    if (next === "HANDOVER" && chosen.length > 1) setChosen(chosen.slice(0, 1));
    key.current = newKey();
  };
  const submit = async () => {
    if (!chosen.length) {
      setError("Choose at least one person.");
      return;
    }
    setError("");
    const result = await call(async (choice?: HolidayChoice) => {
      const moved = choice?.moveTo;
      return delegateAction({
        taskId,
        mode,
        people: chosen.map((userId) => {
          const day = mode === "SUBTASKS" ? (due[userId] ?? "") : "";
          return { userId, dueDay: moved && day.slice(0, 10) === moved.slice(0, 10) ? moved : day };
        }),
        note,
        key: key.current,
        holidayOk: choice?.holidayOk === true,
      });
    });
    if (result?.ok) setOpen(false);
    else if (result && !result.holiday) setError(result.message ?? "Couldn't delegate.");
  };

  if (!canSubtasks && !canHandOver) return null;
  return (
    <>
      <button type="button" className="btn-secondary btn-compact inline-flex items-center gap-1" onClick={start} data-testid="delegate-open">
        <Forward aria-hidden="true" className="h-4 w-4" /> Delegate
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Delegate this task"
        description={<>“{title}”</>}
        locked={pending}
        // v1.97.1: no guardDraft here: its hidden "Discard draft?" dialog sat in the pane beside the comment box's own (two data-testid="discard-draft"), which CI caught (v1860 gap 14).
        testId="delegate-dialog"
        footer={
          <>
            <button type="button" className="btn-secondary btn-compact" disabled={pending} onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button type="button" className="btn-primary btn-compact" disabled={pending || chosen.length === 0} aria-busy={pending || undefined} onClick={() => void submit()} data-testid="delegate-submit">
              {pending ? "Delegating…" : mode === "HANDOVER" ? "Hand it over" : chosen.length > 1 ? `Make ${chosen.length} subtasks` : "Make the subtask"}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <fieldset className="space-y-2">
            <legend className="field-label">How</legend>
            {canSubtasks && (
              <label className="flex items-start gap-2">
                <input type="radio" name="delegate-mode" className="mt-1" checked={mode === "SUBTASKS"} onChange={() => switchMode("SUBTASKS")} data-testid="delegate-mode-subtasks" />
                <span>
                  <span className="font-medium">One subtask each</span>
                  <span className="block text-caption text-ink-muted">Each person gets a subtask of this task, with its own due date and status. You keep this task and complete it when the subtasks are done.</span>
                </span>
              </label>
            )}
            {canHandOver && (
              <label className="flex items-start gap-2">
                <input type="radio" name="delegate-mode" className="mt-1" checked={mode === "HANDOVER"} onChange={() => switchMode("HANDOVER")} data-testid="delegate-mode-handover" />
                <span>
                  <span className="font-medium">Hand it over (one person)</span>
                  <span className="block text-caption text-ink-muted">The task becomes theirs. You stay as a collaborator: you see its progress, comment and are told how it goes.</span>
                </span>
              </label>
            )}
          </fieldset>
          <PeoplePicker
            label={mode === "HANDOVER" ? "Hand it over to" : `Delegate to (up to ${MAX} people)`}
            options={options}
            max={limit}
            value={chosen}
            onChange={(ids) => {
              setChosen(ids.slice(0, limit));
              setError("");
            }}
            required
            invalid={Boolean(error)}
          />
          {mode === "SUBTASKS" && chosen.length > 0 && (
            <div className="space-y-2" data-testid="delegate-dates">
              <p className="field-label">Due date for each person</p>
              <ul className="space-y-2">
                {chosen.map((userId) => (
                  <li key={userId} className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-label">{names.get(userId) ?? `Person ${userId}`}</span>
                    <DateField label={`Due date for ${names.get(userId) ?? "this person"}`} value={due[userId] ?? dueDay} onChange={(value) => setDue((current) => ({ ...current, [userId]: value }))} compact />
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <label htmlFor={`delegate-note-${taskId}`} className="field-label">
              Note (optional)
            </label>
            <textarea id={`delegate-note-${taskId}`} value={note} maxLength={1000} rows={2} onChange={(event) => setNote(event.target.value)} className="field-input" placeholder="What they should know" />
          </div>
          {error && (
            <p role="alert" className="text-label text-danger-600" data-testid="delegate-error">
              {error}
            </p>
          )}
        </div>
      </Dialog>
    </>
  );
}
