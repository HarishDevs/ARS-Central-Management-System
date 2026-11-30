import { describe, expect, it } from "vitest";
import { delegateRefusal, delegationRefusal, delegationShapeProblem, delegationText, MAX_DELEGATES, refusalMessage, subtaskKey, type DelegatorFacts } from "@/server/work/delegation-rules";

// v1.97.0 (D-491..D-500): the pure delegation rules (the server checks them again under a row lock).
const KEY = "0f8fad5b-d9cb-469f-a165-70867728950e";
const shape = (over: Partial<Parameters<typeof delegationShapeProblem>[0]> = {}) => ({ mode: "SUBTASKS", people: [{ userId: 2, dueDay: "" }], note: "", key: KEY, ...over });

describe("delegation request shape", () => {
  it("accepts one subtask each for 1..20 people and a hand-over for exactly one", () => {
    expect(delegationShapeProblem(shape())).toBeNull();
    expect(delegationShapeProblem(shape({ people: Array.from({ length: MAX_DELEGATES }, (_, index) => ({ userId: index + 1, dueDay: "2026-12-01" })) }))).toBeNull();
    expect(delegationShapeProblem(shape({ mode: "HANDOVER" }))).toBeNull();
  });
  it("refuses a bad mode, key, empty or too many people, duplicates, a bad date, a long note", () => {
    expect(delegationShapeProblem(shape({ mode: "EVERYONE" }))).toMatch(/Choose how/);
    expect(delegationShapeProblem(shape({ key: "nope" }))).toMatch(/Reload/);
    expect(delegationShapeProblem(shape({ people: [] }))).toMatch(/at least one/);
    expect(delegationShapeProblem(shape({ people: Array.from({ length: MAX_DELEGATES + 1 }, (_, index) => ({ userId: index + 1, dueDay: "" })) }))).toMatch(/at most 20/);
    expect(delegationShapeProblem(shape({ mode: "HANDOVER", people: [{ userId: 2, dueDay: "" }, { userId: 3, dueDay: "" }] }))).toMatch(/one person/);
    expect(delegationShapeProblem(shape({ people: [{ userId: 2, dueDay: "" }, { userId: 2, dueDay: "" }] }))).toMatch(/once/);
    expect(delegationShapeProblem(shape({ people: [{ userId: 0, dueDay: "" }] }))).toMatch(/from the list/);
    expect(delegationShapeProblem(shape({ people: [{ userId: 2, dueDay: "tomorrow" }] }))).toMatch(/valid due date/);
    expect(delegationShapeProblem(shape({ note: "x".repeat(1001) }))).toMatch(/1000/);
  });
});

describe("who may delegate (D-495)", () => {
  const base: DelegatorFacts = { isAssignee: false, canEdit: false, canReassign: false, allowReassign: true, commenter: false, open: true, archived: false };
  it("the assignee may do both; creator / IT as subtasks, hand over when they may reassign", () => {
    expect(delegationRefusal("SUBTASKS", { ...base, isAssignee: true })).toBeNull();
    expect(delegationRefusal("HANDOVER", { ...base, isAssignee: true })).toBeNull();
    expect(delegationRefusal("SUBTASKS", { ...base, canEdit: true })).toBeNull();
    expect(delegationRefusal("HANDOVER", { ...base, canEdit: true })).toMatch(/assignee, its creator and IT/);
    expect(delegationRefusal("HANDOVER", { ...base, canReassign: true })).toBeNull();
  });
  it("others, commenters, closed, archived and no-reassign types are refused", () => {
    expect(delegationRefusal("SUBTASKS", base)).toMatch(/Only the task's assignee/);
    expect(delegationRefusal("SUBTASKS", { ...base, isAssignee: true, commenter: true })).toMatch(/commenter/);
    expect(delegationRefusal("SUBTASKS", { ...base, isAssignee: true, open: false })).toMatch(/Reopen/);
    expect(delegationRefusal("SUBTASKS", { ...base, isAssignee: true, archived: true })).toMatch(/archived/);
    expect(delegationRefusal("HANDOVER", { ...base, isAssignee: true, allowReassign: false })).toMatch(/as subtasks instead/);
    expect(delegationRefusal("SUBTASKS", { ...base, isAssignee: true, allowReassign: false })).toBeNull();
  });
});

describe("who can receive it (D-496)", () => {
  const person = { id: 5, name: "Asha", active: true, breakGlass: false, assignable: true };
  const context = { actorId: 1, assigneeId: 1, openDelegatedTo: [] as number[] };
  it("an active, assignable person is fine", () => expect(delegateRefusal("SUBTASKS", person, context)).toBeNull());
  it("names each reason", () => {
    expect(delegateRefusal("SUBTASKS", null, context)).toBe("not found");
    expect(delegateRefusal("SUBTASKS", { ...person, breakGlass: true }, context)).toMatch(/break-glass/);
    expect(delegateRefusal("SUBTASKS", { ...person, active: false }, context)).toBe("inactive");
    expect(delegateRefusal("SUBTASKS", { ...person, id: 1 }, context)).toMatch(/that's you/);
    expect(delegateRefusal("HANDOVER", { ...person, id: 7 }, { ...context, actorId: 2, assigneeId: 7 })).toMatch(/already assigned/);
    expect(delegateRefusal("SUBTASKS", { ...person, assignable: false }, context)).toMatch(/can't be assigned/);
    expect(delegateRefusal("SUBTASKS", person, { ...context, openDelegatedTo: [5] })).toMatch(/open delegated subtask/);
    expect(delegateRefusal("HANDOVER", person, { ...context, openDelegatedTo: [5] })).toBeNull();
  });
  it("one message lists everyone refused", () => {
    expect(refusalMessage([{ name: "A", reason: "inactive" }, { name: "B", reason: "x" }])).toBe("Can't delegate to A (inactive), B (x). Remove those people and try again.");
  });
});

describe("one-time keys and story", () => {
  it("a subtask key is a stable 36-character key per delegation and person", () => {
    const one = subtaskKey(KEY, 5);
    expect(one).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(one).toHaveLength(36);
    expect(subtaskKey(KEY.toUpperCase(), 5)).toBe(one);
    expect(subtaskKey(KEY, 6)).not.toBe(one);
  });
  it("reads as the owner asked", () => {
    expect(delegationText("SUBTASKS", "Ravi", ["A", "B"])).toBe("Delegated by Ravi to A, B (one subtask each)");
    expect(delegationText("HANDOVER", "Ravi", ["A"])).toBe("Delegated by Ravi to A (handed over)");
  });
});
