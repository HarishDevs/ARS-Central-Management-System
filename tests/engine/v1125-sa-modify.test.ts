import { describe, expect, it } from "vitest";
import {
  decide,
  overrideChangeRule,
  overrideHold,
  overrideMoveStep,
  overrideRemoveApprover,
  overrideRemoveStep,
  overrideRenameStep,
  overrideResume,
  overrideRollback,
  overrideForceStatus,
  putOnHold,
  restoreTarget,
  startInstance,
  stepOptions,
} from "@/server/engine";
import type { Decision, InstanceState, WorkflowDefinition } from "@/server/engine/types";
import { approval, chain, ctx, edge, end, join, makeDirectory, split, start, user } from "../helpers/engine-fixtures";

// v1.125.0 (D-743..D-749): the rest of Super Admin's changes to one request:
// remove / rename / reorder a step, how a step decides, remove an approver,
// hold / resume, and where a cancelled or rejected request is restored from.
// Pure: a definition and state in, a new definition (the request's copy),
// state and events out. Nothing decided is ever deleted.
const directory = makeDirectory();
const SA = 99;
const why = "Owner asked for this change";
const pending = (state: InstanceState, nodeId: string) => state.tasks.filter((task) => task.nodeId === nodeId && task.status === "PENDING");
const approvers = (state: InstanceState, nodeId: string) => pending(state, nodeId).map((task) => task.approverId).sort((a, b) => a - b);
function act(definition: WorkflowDefinition, state: InstanceState, nodeId: string, approverId: number, choice: Decision = "APPROVE"): InstanceState {
  const task = pending(state, nodeId).find((item) => item.approverId === approverId);
  if (!task) throw new Error(`no pending task for ${approverId} at ${nodeId}`);
  return decide(definition, state, { taskId: task.id, actorId: approverId, decision: choice, ...(choice === "APPROVE" ? {} : { comment: "Not this way" }) }, ctx(), directory).state;
}
const begin = (definition: WorkflowDefinition) => startInstance(definition, ctx(), directory).state;
const opts = { actorId: SA, reason: why };

// start → first (7) → second (8, 9: all) → third (5) → end
const seq = chain(approval("first", [user(7)]), approval("second", [user(8), user(9)]), approval("third", [user(5)]));

describe("stepOptions: what the page offers per step not decided yet", () => {
  it("lists steps not decided yet in route order, with the moves allowed", () => {
    const state = act(seq, begin(seq), "first", 7);
    const options = stepOptions(seq, state);
    expect(options.map((option) => [option.nodeId, option.status, option.remove, option.earlier === null, option.later === null])).toEqual([
      ["second", "ACTIVE", null, false, true],
      ["third", "WAITING", null, true, false],
    ]);
    expect(options[0]!.people).toBe(2);
    expect(options[0]!.namedPeople).toEqual([8, 9]);
  });

  it("nothing on a finished request or one sent back for changes", () => {
    expect(stepOptions(seq, act(seq, begin(seq), "first", 7, "REJECT"))).toEqual([]);
    expect(stepOptions(seq, act(seq, begin(seq), "first", 7, "REQUEST_CHANGES"))).toEqual([]);
  });

  it("the only approval step can't be removed", () => {
    const one = chain(approval("only", [user(7)]));
    expect(stepOptions(one, begin(one))[0]!.remove).toMatch(/only approval step/);
  });
});

describe("Remove a step (D-743)", () => {
  it("a step not reached leaves the route; nothing waiting changes", () => {
    const state = act(seq, begin(seq), "first", 7);
    const result = overrideRemoveStep(seq, state, { nodeId: "third", ...opts }, ctx(), directory);
    expect(result.definition.nodes.map((node) => node.id)).toEqual(["start", "first", "second", "end"]);
    expect(result.state.nodes.third).toBeUndefined();
    expect(approvers(result.state, "second")).toEqual([8, 9]);
    expect(result.events[0]).toMatchObject({ type: "STEP_REMOVED", nodeId: "third", label: "third", wasStatus: "WAITING", withdrawnTaskIds: [] });
    // Approving "second" now finishes the request.
    const done = act(result.definition, act(result.definition, result.state, "second", 8), "second", 9);
    expect(done.status).toBe("APPROVED");
  });

  it("the step waiting now: its approvals withdrawn, a given approval set aside, the request moves on", () => {
    const state = act(seq, act(seq, begin(seq), "first", 7), "second", 8);
    const result = overrideRemoveStep(seq, state, { nodeId: "second", ...opts }, ctx(), directory);
    const event = result.events[0];
    expect(event).toMatchObject({ type: "STEP_REMOVED", wasStatus: "ACTIVE", withdrawnApproverIds: [9] });
    const setAside = result.state.tasks.find((task) => task.nodeId === "second" && task.approverId === 8)!;
    expect(setAside.status).toBe("CANCELLED");
    expect(setAside.rolledBack).toMatchObject({ kind: "UNDO", was: "APPROVED", reason: why });
    expect(approvers(result.state, "third")).toEqual([5]);
    expect(result.state.status).toBe("IN_PROGRESS");
  });

  it("refuses: decided step, the last approval step, a parallel branch's only step, on hold for the waiting step, own request, no reason", () => {
    const state = act(seq, begin(seq), "first", 7);
    expect(() => overrideRemoveStep(seq, state, { nodeId: "first", ...opts }, ctx(), directory)).toThrow(/already decided/);
    const one = chain(approval("only", [user(7)]));
    expect(() => overrideRemoveStep(one, begin(one), { nodeId: "only", ...opts }, ctx(), directory)).toThrow(/only approval step/);
    const par: WorkflowDefinition = {
      nodes: [start(), split("s"), approval("a", [user(7)]), approval("b", [user(8)]), join("j"), end()],
      edges: [edge("start", "s"), edge("s", "a"), edge("s", "b"), edge("a", "j"), edge("b", "j"), edge("j", "end")],
    };
    expect(() => overrideRemoveStep(par, begin(par), { nodeId: "a", ...opts }, ctx(), directory)).toThrow(/parallel branch/);
    const held = putOnHold(state, { taskId: pending(state, "second")[0]!.id, actorId: 8, reason: "Wait" }, ctx(), directory).state;
    expect(() => overrideRemoveStep(seq, held, { nodeId: "second", ...opts }, ctx(), directory)).toThrow(/Resume it first/);
    expect(overrideRemoveStep(seq, held, { nodeId: "third", ...opts }, ctx(), directory).state.status).toBe("ON_HOLD");
    expect(() => overrideRemoveStep(seq, state, { nodeId: "third", actorId: 1, reason: why }, ctx(), directory)).toThrow(/yourself/);
    expect(() => overrideRemoveStep(seq, state, { nodeId: "third", actorId: SA, reason: " " }, ctx(), directory)).toThrow(/reason/);
  });
});

describe("Rename and how a step decides (D-744)", () => {
  it("renames a step not decided yet on the copy only", () => {
    const state = begin(seq);
    const result = overrideRenameStep(seq, state, { nodeId: "third", label: "  Plant   head ", ...opts }, ctx());
    expect(result.definition.nodes.find((node) => node.id === "third")!.label).toBe("Plant head");
    expect(seq.nodes.find((node) => node.id === "third")!.label).toBe("third");
    expect(result.events).toEqual([{ type: "STEP_RENAMED", actorId: SA, reason: why, nodeId: "third", from: "third", to: "Plant head" }]);
    expect(() => overrideRenameStep(seq, state, { nodeId: "third", label: "x", ...opts }, ctx())).toThrow(/2 to 80/);
    expect(() => overrideRenameStep(seq, act(seq, state, "first", 7), { nodeId: "first", label: "New", ...opts }, ctx())).toThrow(/already decided/);
  });

  it("All → Any one on the waiting step with one approval given: the step finishes now", () => {
    const state = act(seq, act(seq, begin(seq), "first", 7), "second", 8);
    const result = overrideChangeRule(seq, state, { nodeId: "second", completion: { type: "ANY_ONE" }, ...opts }, ctx(), directory);
    expect(result.events[0]).toMatchObject({ type: "STEP_RULE_CHANGED", from: { type: "ALL" }, to: { type: "ANY_ONE" }, completedNow: true });
    expect(result.state.nodes.second!.status).toBe("APPROVED");
    expect(result.state.tasks.find((task) => task.nodeId === "second" && task.approverId === 9)!.status).toBe("NOT_REQUIRED");
    expect(approvers(result.state, "third")).toEqual([5]);
  });

  it("N of M: within the people on the step; a rule they can't meet is refused; on hold it can't finish the step", () => {
    const state = act(seq, begin(seq), "first", 7);
    expect(() => overrideChangeRule(seq, state, { nodeId: "second", completion: { type: "ANY_N", n: 3 }, ...opts }, ctx(), directory)).toThrow(/2 or fewer/);
    expect(() => overrideChangeRule(seq, state, { nodeId: "second", completion: { type: "ALL" }, ...opts }, ctx(), directory)).toThrow(/already decides/);
    const anyN = overrideChangeRule(seq, state, { nodeId: "second", completion: { type: "ANY_N", n: 2 }, ...opts }, ctx(), directory);
    expect(anyN.definition.nodes.find((node) => node.id === "second")).toMatchObject({ completion: { type: "ANY_N", n: 2 } });
    expect(anyN.state.nodes.second!.status).toBe("ACTIVE");
    const oneGiven = act(seq, state, "second", 8);
    const held = putOnHold(oneGiven, { taskId: pending(oneGiven, "second")[0]!.id, actorId: 9, reason: "Wait" }, ctx(), directory).state;
    expect(() => overrideChangeRule(seq, held, { nodeId: "second", completion: { type: "ANY_ONE" }, ...opts }, ctx(), directory)).toThrow(/Resume the request first/);
    // A rejection on an any-one step: "all" can no longer be met.
    const anyOne = chain(approval("first", [user(7), user(8)], { type: "ANY_ONE" }), approval("next", [user(5)]));
    const rejected = act(anyOne, begin(anyOne), "first", 7, "REJECT");
    expect(() => overrideChangeRule(anyOne, rejected, { nodeId: "first", completion: { type: "ALL" }, ...opts }, ctx(), directory)).toThrow(/can't meet that rule/);
    // A step not reached naming 2 people can't need 3.
    expect(() => overrideChangeRule(seq, begin(seq), { nodeId: "second", completion: { type: "ANY_N", n: 3 }, ...opts }, ctx(), directory)).toThrow(/names 2 people/);
  });
});

describe("Move a step (D-745)", () => {
  it("two steps not reached swap places; the route stays valid", () => {
    const four = chain(approval("first", [user(7)]), approval("second", [user(8)]), approval("third", [user(5)]), approval("fourth", [user(6)]));
    const state = begin(four);
    const result = overrideMoveStep(four, state, { nodeId: "fourth", direction: "EARLIER", ...opts }, ctx(), directory);
    expect(result.definition.nodes.map((node) => node.id)).toEqual(["start", "first", "second", "fourth", "third", "end"]);
    expect(result.events[0]).toMatchObject({ type: "STEP_MOVED", nodeId: "fourth", otherNodeId: "third", direction: "EARLIER" });
    let run = act(result.definition, result.state, "first", 7);
    run = act(result.definition, run, "second", 8);
    expect(approvers(run, "fourth")).toEqual([6]);
    run = act(result.definition, run, "fourth", 6);
    expect(approvers(run, "third")).toEqual([5]);
  });

  it("the step waiting now moved later: the other one waits now; given approvals are set aside", () => {
    const state = act(seq, act(seq, begin(seq), "first", 7), "second", 8);
    const result = overrideMoveStep(seq, state, { nodeId: "second", direction: "LATER", ...opts }, ctx(), directory);
    expect(result.events[0]).toMatchObject({ type: "STEP_MOVED", nodeId: "second", otherNodeId: "third", withdrawnApproverIds: [9] });
    expect(result.state.nodes.second!.status).toBe("WAITING");
    expect(approvers(result.state, "third")).toEqual([5]);
    const back = act(result.definition, result.state, "third", 5);
    expect(approvers(back, "second")).toEqual([8, 9]);
  });

  it("refuses: past a decided step, no neighbour, on hold for the waiting step", () => {
    const state = act(seq, begin(seq), "first", 7);
    expect(() => overrideMoveStep(seq, state, { nodeId: "second", direction: "EARLIER", ...opts }, ctx(), directory)).toThrow(/already decided/);
    expect(() => overrideMoveStep(seq, state, { nodeId: "third", direction: "LATER", ...opts }, ctx(), directory)).toThrow(/no step right after/);
    const held = putOnHold(state, { taskId: pending(state, "second")[0]!.id, actorId: 8, reason: "Wait" }, ctx(), directory).state;
    expect(() => overrideMoveStep(seq, held, { nodeId: "second", direction: "LATER", ...opts }, ctx(), directory)).toThrow(/Resume it first/);
  });
});

describe("Remove an approver (D-746)", () => {
  it("waiting step: their approval closes and the step waits for the rest", () => {
    const state = act(seq, begin(seq), "first", 7);
    const result = overrideRemoveApprover(seq, state, { nodeId: "second", userId: 9, ...opts }, ctx(), directory);
    expect(approvers(result.state, "second")).toEqual([8]);
    expect(result.events[0]).toMatchObject({ type: "APPROVER_REMOVED", userId: 9, fromRoute: true, completedStep: false });
    expect(result.definition!.nodes.find((node) => node.id === "second")).toMatchObject({ approvers: [user(8)] });
  });

  it("the people left already met the rule: the step finishes now", () => {
    const state = act(seq, act(seq, begin(seq), "first", 7), "second", 8);
    const result = overrideRemoveApprover(seq, state, { nodeId: "second", userId: 9, ...opts }, ctx(), directory);
    expect(result.state.nodes.second!.status).toBe("APPROVED");
    expect(approvers(result.state, "third")).toEqual([5]);
  });

  it("never leaves a step with nobody; a step not reached drops a named person, never its only one", () => {
    const state = act(seq, begin(seq), "first", 7);
    const once = overrideRemoveApprover(seq, state, { nodeId: "second", userId: 9, ...opts }, ctx(), directory);
    expect(() => overrideRemoveApprover(once.definition!, once.state, { nodeId: "second", userId: 8, ...opts }, ctx(), directory)).toThrow(/last person/);
    expect(() => overrideRemoveApprover(seq, state, { nodeId: "third", userId: 5, ...opts }, ctx(), directory)).toThrow(/only approver/);
    const notReached = overrideRemoveApprover(seq, begin(seq), { nodeId: "second", userId: 8, ...opts }, ctx(), directory);
    expect(notReached.definition!.nodes.find((node) => node.id === "second")).toMatchObject({ approvers: [user(9)] });
    expect(notReached.events[0]).toMatchObject({ taskIds: [], fromRoute: true });
    expect(() => overrideRemoveApprover(seq, state, { nodeId: "second", userId: 42, ...opts }, ctx(), directory)).toThrow(/no approval waiting/);
  });
});

describe("Hold, resume and restore (D-748, D-749)", () => {
  it("Super Admin holds and resumes a request in progress", () => {
    const state = act(seq, begin(seq), "first", 7);
    const held = overrideHold(state, { ...opts }, ctx());
    expect(held.state.status).toBe("ON_HOLD");
    expect(held.state.hold).toMatchObject({ nodeId: "second", by: SA, reason: why, kind: "HOLD" });
    expect(held.events).toEqual([{ type: "PUT_ON_HOLD", nodeId: "second", actorId: SA, reason: why }]);
    expect(() => overrideHold(held.state, { ...opts }, ctx())).toThrow(/already on hold/);
    const resumed = overrideResume(held.state, { actorId: SA }, ctx(), directory);
    expect(resumed.state.status).toBe("IN_PROGRESS");
    expect(resumed.events[0]).toMatchObject({ type: "RESUMED", actorId: SA, pendingApproverIds: [8, 9] });
    expect(() => overrideHold(state, { actorId: 1, reason: why }, ctx())).toThrow(/yourself/);
  });

  it("restore: from the step that rejected it, or where a cancelled one stopped", () => {
    const rejected = act(seq, act(seq, begin(seq), "first", 7), "second", 8, "REJECT");
    expect(restoreTarget(seq, rejected)?.nodeId).toBe("second");
    const back = overrideRollback(seq, rejected, { nodeId: "second", ...opts }, ctx(), directory).state;
    expect(back.status).toBe("IN_PROGRESS");
    expect(approvers(back, "second")).toEqual([8, 9]);
    const cancelled = overrideForceStatus(seq, act(seq, begin(seq), "first", 7), { status: "CANCELLED", ...opts }, ctx(), directory).state;
    expect(restoreTarget(seq, cancelled)?.nodeId).toBe("second");
    expect(restoreTarget(seq, begin(seq))).toBeNull();
  });
});
