import { createHash } from "node:crypto";

// v1.97.0 (D-491..D-500, owner 30 Nov 2026): delegating a task. Pure rules,
// unit-tested; server/work/delegation.ts checks them again inside a locked
// transaction before anything changes.
//   SUBTASKS: one subtask per person under the task (D-492); the delegator
//             keeps the task and completes it when the subtasks are done.
//   HANDOVER: exactly one person; the task's assignee changes to them and the
//             previous assignee stays as a collaborator (D-493).
export const DELEGATION_MODES = ["SUBTASKS", "HANDOVER"] as const;
export type DelegationMode = (typeof DELEGATION_MODES)[number];
export const MAX_DELEGATES = 20; // D-494
export const MAX_DELEGATION_NOTE = 1000;
export const MAX_SUBTASK_DEPTH = 5; // D-215 / subtaskProblem: subtasks go at most 5 levels deep

export interface DelegationShape {
  mode: string;
  people: readonly { userId: number; dueDay: string }[];
  note: string;
  key: string;
}

const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}(T([01]\d|2[0-3]):[0-5]\d)?$/;

// What is wrong with the request itself (before any person or task is read).
export function delegationShapeProblem(input: DelegationShape): string | null {
  if (!(DELEGATION_MODES as readonly string[]).includes(input.mode)) return "Choose how to delegate: one subtask each, or hand the task over.";
  if (!KEY.test(input.key)) return "Reload the page and try again.";
  if (input.people.length === 0) return "Choose at least one person.";
  if (input.people.length > MAX_DELEGATES) return `Delegate to at most ${MAX_DELEGATES} people at once.`;
  if (input.mode === "HANDOVER" && input.people.length !== 1) return "A task is handed over to one person. To share it among several people, choose one subtask each.";
  const ids = input.people.map((person) => person.userId);
  if (ids.some((id) => !Number.isInteger(id) || id <= 0)) return "Choose people from the list.";
  if (new Set(ids).size !== ids.length) return "Each person once, please.";
  if (input.people.some((person) => person.dueDay !== "" && !DAY.test(person.dueDay))) return "Choose a valid due date for each person.";
  if (input.note.length > MAX_DELEGATION_NOTE) return `Keep the note to ${MAX_DELEGATION_NOTE} characters or fewer.`;
  return null;
}

// Who may delegate this task, and how (D-495). The assignee always may (while
// the task is open and changeable); its creator, project editors and IT may
// delegate it as subtasks (they may add subtasks anyway) and hand it over when
// they may reassign it. Followers, commenters and managers who are none of
// these may not.
export interface DelegatorFacts {
  isAssignee: boolean;
  canEdit: boolean; // creator / assigner, project editor or owner, IT (rights.edit)
  canReassign: boolean; // the task's REASSIGN action is open to them
  allowReassign: boolean; // the task type allows handing over
  commenter: boolean; // D-434: a collaborator without the Task module
  open: boolean;
  archived: boolean;
}
export function delegationRefusal(mode: DelegationMode, facts: DelegatorFacts): string | null {
  if (facts.commenter) return "As a commenter you can read this task and comment; delegating it needs the Tasks module.";
  if (facts.archived) return "This task is archived, so it is read-only.";
  if (!facts.open) return "Reopen the task to delegate it.";
  if (mode === "SUBTASKS") return facts.isAssignee || facts.canEdit ? null : "Only the task's assignee, its creator, project editors and IT can delegate it.";
  if (!facts.allowReassign) return "This task's type doesn't allow handing tasks over. Delegate it as subtasks instead.";
  return facts.isAssignee || facts.canReassign ? null : "Only the task's assignee, its creator and IT can hand it over.";
}

// Why a person can't receive the delegated work (null: they can). D-496.
export interface DelegateFacts {
  id: number;
  name: string;
  active: boolean;
  breakGlass: boolean;
  assignable: boolean; // the type's assignee rules (mayAssignTo) for this delegator
}
export function delegateRefusal(mode: DelegationMode, person: DelegateFacts | null, context: { actorId: number; assigneeId: number; openDelegatedTo: readonly number[] }): string | null {
  if (!person) return "not found";
  if (person.breakGlass) return "the break-glass account can't receive tasks";
  if (!person.active) return "inactive";
  if (person.id === context.actorId) return mode === "HANDOVER" ? "you already have it" : "that's you: keep the task instead";
  if (mode === "HANDOVER" && person.id === context.assigneeId) return "already assigned to them";
  if (!person.assignable) return "this task type can't be assigned to them";
  if (mode === "SUBTASKS" && context.openDelegatedTo.includes(person.id)) return "already has an open delegated subtask of this task";
  return null;
}

// One message naming everyone who can't receive it.
export function refusalMessage(refused: readonly { name: string; reason: string }[]): string {
  return `Can't delegate to ${refused.map((item) => `${item.name} (${item.reason})`).join(", ")}. Remove ${refused.length === 1 ? "them" : "those people"} and try again.`;
}

// The subtask's one-time key: the delegation key and the person together
// (tasks.submission_key is CHAR(36), unique per creator), so a double click
// or a retry finds the subtasks it already made instead of making more.
export function subtaskKey(key: string, userId: number): string {
  const hex = createHash("sha256").update(`delegate:${key.toLowerCase()}:${userId}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

// The story line on the parent ("Delegated by X to A, B (one subtask each)").
export function delegationText(mode: DelegationMode, actorName: string, names: readonly string[]): string {
  return mode === "HANDOVER" ? `Delegated by ${actorName} to ${names[0] ?? "someone"} (handed over)` : `Delegated by ${actorName} to ${names.join(", ")} (one subtask each)`;
}
