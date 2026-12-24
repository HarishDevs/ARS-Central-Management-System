"use client";

import { useState } from "react";
import { PersonSelect, type PersonChoice } from "@/features/ui/PersonSelect";
import { DateField } from "@/features/ui/DateField";

// v1.125.0 (D-743..D-752): the fields of Super Admin's step, approver and date
// changes on the Control page. Each shows only what the server accepts (the
// engine's stepOptions), says why the rest can't be chosen, and keeps a plain
// "What happens" line (data-confirm-line) that the confirmation repeats.
export interface ControlStep {
  nodeId: string;
  label: string;
  statusWord: string; // "Waiting now", "Not reached", "Blocked"
  completion: { type: "ALL" | "ANY_ONE" | "ANY_N"; n?: number };
  remove: string | null;
  rule: string | null;
  earlier: string | null;
  later: string | null;
  people: number;
  work: boolean;
}

const ruleWords = (rule: ControlStep["completion"]) =>
  rule.type === "ALL"
    ? "all must approve"
    : rule.type === "ANY_ONE"
      ? "any one of them"
      : `any ${rule.n} of them`;

function StepSelect({
  id,
  steps,
  value,
  onChange,
  label = "Step",
}: {
  id: string;
  steps: ControlStep[];
  value: string;
  onChange: (nodeId: string) => void;
  label?: string;
}) {
  return (
    <>
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        name="nodeId"
        className="field-input"
        required
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {steps.map((step) => (
          <option key={step.nodeId} value={step.nodeId}>
            {step.label} ({step.statusWord.toLowerCase()})
          </option>
        ))}
      </select>
    </>
  );
}

// Steps that can't take this change, and why (so nothing looks missing).
function NotOffered({
  steps,
  why,
}: {
  steps: ControlStep[];
  why: (step: ControlStep) => string | null;
}) {
  const out = steps.filter((step) => why(step));
  if (out.length === 0) return null;
  return (
    <ul
      className="list-disc space-y-0.5 pl-5 text-caption text-ink-muted"
      data-testid="not-offered"
    >
      {out.map((step) => (
        <li key={step.nodeId}>
          {step.label}: {why(step)}
        </li>
      ))}
    </ul>
  );
}

function WhatHappens({
  children,
  testId,
}: {
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <p
      className="rounded-md border border-line bg-surface px-3 py-2 text-label"
      data-confirm-line
      data-testid={testId}
    >
      {children}
    </p>
  );
}

export function RemoveStepFields({ steps }: { steps: ControlStep[] }) {
  const allowed = steps.filter((step) => step.remove === null);
  const [nodeId, setNodeId] = useState(allowed[0]?.nodeId ?? "");
  const step = allowed.find((candidate) => candidate.nodeId === nodeId);
  return (
    <>
      <StepSelect
        id="remove-step"
        steps={allowed}
        value={nodeId}
        onChange={setNodeId}
      />
      {step && (
        <WhatHappens testId="remove-step-summary">
          &ldquo;{step.label}&rdquo; leaves this request&apos;s route.{" "}
          {step.statusWord === "Waiting now" || step.statusWord === "Blocked"
            ? "It is waiting now: its open approvals are withdrawn and the request moves to the next step."
            : "It is not reached yet, so nothing waiting changes."}{" "}
          Decisions already given on it stay on record.
        </WhatHappens>
      )}
      <NotOffered steps={steps} why={(candidate) => candidate.remove} />
    </>
  );
}

export function RenameStepFields({ steps }: { steps: ControlStep[] }) {
  const [nodeId, setNodeId] = useState(steps[0]?.nodeId ?? "");
  const step = steps.find((candidate) => candidate.nodeId === nodeId);
  const [label, setLabel] = useState(step?.label ?? "");
  return (
    <>
      <StepSelect
        id="rename-step"
        steps={steps}
        value={nodeId}
        onChange={(next) => {
          setNodeId(next);
          setLabel(
            steps.find((candidate) => candidate.nodeId === next)?.label ?? "",
          );
        }}
      />
      <label className="field-label" htmlFor="rename-label">
        New name
      </label>
      <input
        id="rename-label"
        name="label"
        className="field-input"
        required
        minLength={2}
        maxLength={80}
        value={label}
        onChange={(event) => setLabel(event.target.value)}
      />
      {step && (
        <WhatHappens testId="rename-step-summary">
          &ldquo;{step.label}&rdquo; is called &ldquo;{label.trim() || "…"}
          &rdquo; on this request (its timeline, map and the approvers&apos;
          lists).
        </WhatHappens>
      )}
    </>
  );
}

export function RuleFields({ steps }: { steps: ControlStep[] }) {
  const allowed = steps.filter((step) => step.rule === null);
  const [nodeId, setNodeId] = useState(allowed[0]?.nodeId ?? "");
  const step = allowed.find((candidate) => candidate.nodeId === nodeId);
  const [type, setType] = useState<"ALL" | "ANY_ONE" | "ANY_N">("ANY_ONE");
  const most = Math.max(2, Math.min(20, step?.people ?? 2));
  const [n, setN] = useState(2);
  const to = type === "ANY_N" ? { type, n } : { type };
  return (
    <>
      <StepSelect
        id="rule-step"
        steps={allowed}
        value={nodeId}
        onChange={setNodeId}
      />
      <fieldset className="space-y-1">
        <legend className="field-label">How it decides</legend>
        {(
          [
            ["ALL", "All must approve"],
            ["ANY_ONE", "Any one of them"],
            ["ANY_N", "Any N of them"],
          ] as const
        ).map(([value, text]) => (
          <label key={value} className="flex items-center gap-2 text-label">
            <input
              type="radio"
              name="completion"
              value={value}
              checked={type === value}
              onChange={() => setType(value)}
            />
            {text}
          </label>
        ))}
      </fieldset>
      {type === "ANY_N" && (
        <>
          <label className="field-label" htmlFor="rule-n">
            How many must approve
          </label>
          <input
            id="rule-n"
            name="n"
            type="number"
            min={2}
            max={most}
            value={n}
            onChange={(event) => setN(Number(event.target.value))}
            className="field-input w-24"
            required
          />
        </>
      )}
      {step && (
        <WhatHappens testId="rule-summary">
          &ldquo;{step.label}&rdquo; now decides with {ruleWords(to)} (it was{" "}
          {ruleWords(step.completion)}; {step.people}{" "}
          {step.people === 1 ? "person" : "people"} on it). If the approvals
          already given meet it, the step completes now.
        </WhatHappens>
      )}
      <NotOffered steps={steps} why={(candidate) => candidate.rule} />
    </>
  );
}

export function MoveStepFields({ steps }: { steps: ControlStep[] }) {
  const choices = steps.flatMap((step, index) => [
    ...(step.earlier === null && index > 0
      ? [
          {
            key: `${step.nodeId}|EARLIER`,
            step,
            direction: "EARLIER" as const,
            other: steps[index - 1]!,
          },
        ]
      : []),
    ...(step.later === null && index + 1 < steps.length
      ? [
          {
            key: `${step.nodeId}|LATER`,
            step,
            direction: "LATER" as const,
            other: steps[index + 1]!,
          },
        ]
      : []),
  ]);
  const [key, setKey] = useState(choices[0]?.key ?? "");
  const choice = choices.find((candidate) => candidate.key === key);
  return (
    <>
      <input type="hidden" name="nodeId" value={choice?.step.nodeId ?? ""} />
      <input type="hidden" name="direction" value={choice?.direction ?? ""} />
      <label className="field-label" htmlFor="move-step">
        Move
      </label>
      <select
        id="move-step"
        className="field-input"
        required
        value={key}
        onChange={(event) => setKey(event.target.value)}
      >
        {choices.map((candidate) => (
          <option key={candidate.key} value={candidate.key}>
            &ldquo;{candidate.step.label}&rdquo;{" "}
            {candidate.direction === "EARLIER" ? "before" : "after"} &ldquo;
            {candidate.other.label}&rdquo;
          </option>
        ))}
      </select>
      {choice && (
        <WhatHappens testId="move-step-summary">
          The two steps swap places on this request&apos;s route: &ldquo;
          {choice.direction === "EARLIER"
            ? choice.step.label
            : choice.other.label}
          &rdquo; comes first.
          {(choice.direction === "LATER" ? choice.step : choice.other)
            .statusWord === "Waiting now"
            ? " The step waiting now steps back (its open approvals are withdrawn) and the other one waits instead."
            : ""}
        </WhatHappens>
      )}
      <NotOffered
        steps={steps}
        why={(candidate) =>
          candidate.earlier && candidate.later ? candidate.earlier : null
        }
      />
    </>
  );
}

export interface ApproverStep {
  nodeId: string;
  label: string;
  people: PersonChoice[]; // who can be removed (never all of them)
  why: string | null; // why nobody can be removed
}

export function RemoveApproverFields({ steps }: { steps: ApproverStep[] }) {
  const allowed = steps.filter((step) => step.why === null);
  const [nodeId, setNodeId] = useState(allowed[0]?.nodeId ?? "");
  const step = allowed.find((candidate) => candidate.nodeId === nodeId);
  const [userId, setUserId] = useState<number | null>(null);
  const person = step?.people.find((candidate) => candidate.id === userId);
  return (
    <>
      <label className="field-label" htmlFor="remove-approver-step">
        Step
      </label>
      <select
        id="remove-approver-step"
        name="nodeId"
        className="field-input"
        required
        value={nodeId}
        onChange={(event) => {
          setNodeId(event.target.value);
          setUserId(null);
        }}
      >
        {allowed.map((candidate) => (
          <option key={candidate.nodeId} value={candidate.nodeId}>
            {candidate.label}
          </option>
        ))}
      </select>
      <PersonSelect
        key={nodeId}
        name="userId"
        options={step?.people ?? []}
        value={userId}
        onChange={setUserId}
        ariaLabel="Approver to remove"
        placeholder="Approver to remove…"
        required
        testId="remove-approver-person"
      />
      {step && person && (
        <WhatHappens testId="remove-approver-summary">
          {person.label} is no longer an approver of &ldquo;{step.label}&rdquo;;
          their open approval closes and they are told. The step keeps its other
          approvers.
        </WhatHappens>
      )}
      {steps
        .filter((candidate) => candidate.why)
        .map((candidate) => (
          <p key={candidate.nodeId} className="text-caption text-ink-muted">
            {candidate.label}: {candidate.why}
          </p>
        ))}
    </>
  );
}

export interface DueStep {
  nodeId: string;
  label: string;
  dueText: string | null; // "12 Jan 2027", or null when none
}

export function StepDueFields({
  steps,
  today,
}: {
  steps: DueStep[];
  today: string;
}) {
  const [nodeId, setNodeId] = useState(steps[0]?.nodeId ?? "");
  const step = steps.find((candidate) => candidate.nodeId === nodeId);
  return (
    <>
      <label className="field-label" htmlFor="due-step">
        Step waiting now
      </label>
      <select
        id="due-step"
        name="nodeId"
        className="field-input"
        required
        value={nodeId}
        onChange={(event) => setNodeId(event.target.value)}
      >
        {steps.map((candidate) => (
          <option key={candidate.nodeId} value={candidate.nodeId}>
            {candidate.label}
            {candidate.dueText
              ? ` (due ${candidate.dueText})`
              : " (no due date)"}
          </option>
        ))}
      </select>
      <DateField
        id="due-on"
        name="dueOn"
        label="New due date"
        min={today}
        required
      />
      {step && (
        <WhatHappens testId="due-summary">
          The open approvals of &ldquo;{step.label}&rdquo; are due at the end of
          the day you choose (India time)
          {step.dueText ? `, instead of ${step.dueText}` : ""}. Reminders and
          escalation start again from the new date; the approvers are told.
        </WhatHappens>
      )}
    </>
  );
}
