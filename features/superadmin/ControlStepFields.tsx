"use client";

import { useMemo, useState } from "react";
import { PersonSelect, type PersonChoice } from "@/features/ui/PersonSelect";
import { PeoplePicker } from "@/features/ui/PeoplePicker";

// v1.124.0 (D-735): "Add an approver". The people offered follow the chosen
// step, the same rules the server checks: an approval step takes people who can
// approve (approver-eligible, D-085); a work step anyone active; never the
// requester, never someone already on that step.
export interface AddApproverStep {
  nodeId: string;
  label: string;
  work: boolean;
  blocked: boolean;
  onStep: number[]; // already asked, deciding or decided this round
}

export function AddApproverFields({ steps, approvers, everyone }: { steps: AddApproverStep[]; approvers: PersonChoice[]; everyone: PersonChoice[] }) {
  const [nodeId, setNodeId] = useState(steps[0]?.nodeId ?? "");
  const step = steps.find((candidate) => candidate.nodeId === nodeId) ?? steps[0];
  const options = useMemo(() => {
    if (!step) return [];
    const taken = new Set(step.onStep);
    return (step.work ? everyone : approvers).filter((person) => !taken.has(person.id));
  }, [step, approvers, everyone]);
  return (
    <>
      <label className="field-label" htmlFor="add-step">
        Step
      </label>
      <select id="add-step" name="nodeId" className="field-input" required value={nodeId} onChange={(event) => setNodeId(event.target.value)}>
        {steps.map((candidate) => (
          <option key={candidate.nodeId} value={candidate.nodeId}>
            {candidate.label}
            {candidate.blocked ? " (blocked: nobody to approve)" : ""}
          </option>
        ))}
      </select>
      {/* A new list for each step, so a person chosen for another step isn't kept. */}
      <PersonSelect key={nodeId} name="userId" options={options} ariaLabel="Approver to add" placeholder="Approver to add…" required testId="add-approver-person" />
      <p className="text-caption text-ink-muted" data-testid="add-approver-hint">
        {options.length === 0
          ? "Nobody else can be added to this step: everyone who can approve is already on it, or raised the request."
          : step?.work
            ? `Anyone active can do work (${options.length} people). The requester and the people already on this step aren't listed.`
            : `Only people who can approve (Manager and above) are listed (${options.length}). The requester and the people already on this step aren't listed.`}
        {step?.blocked ? " The person you add unblocks the step." : ""}
      </p>
    </>
  );
}

// v1.124.0 (D-736..D-739): "Add a step". Name, approvers, how they decide, and
// where it goes, with a plain summary of the change before it is applied.
export interface AddStepAnchorChoice {
  nodeId: string;
  label: string;
  status: "WAITING" | "ACTIVE" | "BLOCKED" | string;
  before: boolean;
  after: boolean;
}

const STATUS_WORD: Record<string, string> = {
  WAITING: "not reached",
  ACTIVE: "waiting now",
  BLOCKED: "blocked",
};

export function AddStepFields({ anchors, approvers, onHold }: { anchors: AddStepAnchorChoice[]; approvers: PersonChoice[]; onHold: boolean }) {
  const [label, setLabel] = useState("");
  const [people, setPeople] = useState<number[]>([]);
  const [completion, setCompletion] = useState<"ALL" | "ANY_ONE">("ALL");
  const waiting = anchors.find((anchor) => anchor.status === "ACTIVE" || anchor.status === "BLOCKED");
  const [place, setPlace] = useState(`AFTER:${waiting?.nodeId ?? anchors[0]?.nodeId ?? ""}`);
  const [position, anchorId] = place.split(":") as ["BEFORE" | "AFTER", string];
  const anchor = anchors.find((candidate) => candidate.nodeId === anchorId);
  const names = new Map(approvers.map((person) => [person.id, person.label]));
  const chosen = people.map((id) => names.get(id) ?? `#${id}`);
  const name = label.trim() || "the new step";
  const how = completion === "ANY_ONE" ? "any one of them approves" : "all of them approve";
  const summary = !anchor
    ? ""
    : position === "BEFORE" && (anchor.status === "ACTIVE" || anchor.status === "BLOCKED")
      ? `"${name}" goes before "${anchor.label}", which is waiting now. Its open approvals are withdrawn (decisions already given on it this round stop counting, kept on record); the request waits for "${name}" (${chosen.length ? chosen.join(", ") : "choose approvers"}; ${how}); then "${anchor.label}" asks its approvers again.`
      : `"${name}" goes ${position === "BEFORE" ? "before" : "after"} "${anchor.label}" (${chosen.length ? chosen.join(", ") : "choose approvers"}; ${how}). ${anchor.status === "ACTIVE" && position === "AFTER" ? `"${anchor.label}" keeps waiting; the new step comes when it is approved.` : "Nothing waiting now changes."}`;
  return (
    <>
      <label className="field-label" htmlFor="new-step-name">
        Step name
      </label>
      <input
        id="new-step-name"
        name="label"
        className="field-input"
        required
        minLength={2}
        maxLength={80}
        value={label}
        onChange={(event) => setLabel(event.target.value)}
        placeholder="e.g. Finance check"
        data-testid="add-step-name"
      />
      <PeoplePicker
        name="userIds"
        label="Approvers"
        options={approvers.map((person) => ({
          id: person.id,
          label: person.label,
          detail: person.detail,
        }))}
        max={10}
        value={people}
        onChange={setPeople}
        required
        help="People who can approve (Manager and above); not the requester. Up to 10."
      />
      <fieldset className="space-y-1">
        <legend className="field-label">How they decide</legend>
        <label className="flex items-center gap-2 text-label">
          <input type="radio" name="completion" value="ALL" checked={completion === "ALL"} onChange={() => setCompletion("ALL")} /> All must approve
        </label>
        <label className="flex items-center gap-2 text-label">
          <input type="radio" name="completion" value="ANY_ONE" checked={completion === "ANY_ONE"} onChange={() => setCompletion("ANY_ONE")} /> Any one of them
        </label>
      </fieldset>
      <label className="field-label" htmlFor="new-step-place">
        Where
      </label>
      <select id="new-step-place" className="field-input" required value={place} onChange={(event) => setPlace(event.target.value)} data-testid="add-step-place">
        {anchors.flatMap((candidate) => [
          ...(candidate.before
            ? [
                <option key={`B${candidate.nodeId}`} value={`BEFORE:${candidate.nodeId}`}>
                  Before &ldquo;{candidate.label}&rdquo; ({STATUS_WORD[candidate.status] ?? candidate.status})
                </option>,
              ]
            : []),
          <option key={`A${candidate.nodeId}`} value={`AFTER:${candidate.nodeId}`}>
            After &ldquo;{candidate.label}&rdquo; ({STATUS_WORD[candidate.status] ?? candidate.status})
          </option>,
        ])}
      </select>
      <input type="hidden" name="position" value={position} />
      <input type="hidden" name="anchorNodeId" value={anchorId} />
      <p className="text-caption text-ink-muted">
        Only next to steps not decided yet. To put a step before one already decided, use Roll back to step first.
        {onHold ? " It is on hold, so a step can't go before the step waiting now." : ""} Only this request changes; its approval type stays as it is.
      </p>
      {summary && (
        <p className="rounded-md border border-line bg-surface px-3 py-2 text-label" data-confirm-line data-testid="add-step-summary">
          <span className="font-semibold">What happens: </span>
          {summary}
        </p>
      )}
    </>
  );
}
