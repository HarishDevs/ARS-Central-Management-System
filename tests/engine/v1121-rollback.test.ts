import { describe, expect, it } from "vitest";
import { decide, lastDecision, overrideForceStatus, overrideRollback, overrideUndoDecision, putOnHold, rollbackTargets, startInstance, withdraw } from "@/server/engine/engine";
import { EngineError, type Decision, type InstanceState, type WorkflowDefinition } from "@/server/engine/types";
import { approval, chain, ctx, decision, edge, end, join, makeDirectory, split, start, user } from "../helpers/engine-fixtures";

// v1.121.0 (D-714, D-715): Super Admin Roll back to step and Undo last
// decision, across the graph shapes the engine supports. Pure: state in, a new
// state and events out; nothing deleted (decisions marked rolled back).
const directory = makeDirectory();
const SA = 99;
const why = "Approved by mistake";
const pending = (state: InstanceState, nodeId: string) => state.tasks.filter((task) => task.nodeId === nodeId && task.status === "PENDING");
const approvers = (state: InstanceState, nodeId: string) => pending(state, nodeId).map((task) => task.approverId).sort((a, b) => a - b);

// Each decision a second later than the one before (as in real use).
let clock = Date.parse("2026-12-23T05:00:00.000Z");
const later = (formData = {}) => ({ ...ctx(formData), now: new Date((clock += 1000)).toISOString() });
function act(definition: WorkflowDefinition, state: InstanceState, nodeId: string, approverId: number, choice: Decision = "APPROVE", formData = {}): InstanceState {
  const task = pending(state, nodeId).find((item) => item.approverId === approverId);
  if (!task) throw new Error(`no pending task for ${approverId} at ${nodeId}`);
  return decide(definition, state, { taskId: task.id, actorId: approverId, decision: choice, ...(choice === "APPROVE" ? {} : { comment: "Not this way" }) }, later(formData), directory).state;
}
const rollback = (definition: WorkflowDefinition, state: InstanceState, nodeId: string, formData = {}) => overrideRollback(definition, state, { nodeId, actorId: SA, reason: why }, ctx(formData), directory);
const undo = (definition: WorkflowDefinition, state: InstanceState, taskId?: string) => overrideUndoDecision(definition, state, { actorId: SA, reason: why, ...(taskId ? { taskId } : {}) }, ctx(), directory);

// start → first (7) → second (8) → third (9) → end
const seq = chain(approval("first", [user(7)]), approval("second", [user(8)]), approval("third", [user(9)]));
const begin = (definition: WorkflowDefinition, formData = {}) => startInstance(definition, ctx(formData), directory).state;

describe("Roll back to step: sequential (D-714)", () => {
  it("rolls an in-progress request back to step 2 of 3 in a new round; step 1 stands, step 3's approval is withdrawn", () => {
    let state = act(seq, act(seq, begin(seq), "first", 7), "second", 8);
    expect(approvers(state, "third")).toEqual([9]);
    const { state: next, events } = rollback(seq, state, "second");
    expect(next.status).toBe("IN_PROGRESS");
    expect(next.round).toBe(2);
    expect(next.nodes.first!.status).toBe("APPROVED");
    expect(next.nodes.second!.status).toBe("ACTIVE");
    expect(next.nodes.third!.status).toBe("WAITING");
    expect(approvers(next, "second")).toEqual([8]);
    expect(pending(next, "third")).toHaveLength(0);
    // Earlier decisions stay on record: step 2's approval is marked rolled back, step 1's is not.
    const old = next.tasks.find((task) => task.nodeId === "second" && task.round === 1)!;
    expect(old.status).toBe("APPROVED");
    expect(old.rolledBack).toMatchObject({ kind: "ROLLBACK", by: SA, reason: why, round: 2 });
    expect(next.tasks.find((task) => task.nodeId === "first")!.rolledBack).toBeUndefined();
    expect(next.tasks.find((task) => task.nodeId === "third")!.status).toBe("CANCELLED");
    expect(events[0]).toMatchObject({ type: "ROLLED_BACK", nodeId: "second", fromStatus: "IN_PROGRESS", round: 2, resetNodeIds: ["second", "third"], rolledBackApproverIds: [8], withdrawnApproverIds: [9] });
    expect(events.map((event) => event.type)).toEqual(["ROLLED_BACK", "TASKS_CLOSED", "NODE_ACTIVATED", "TASK_CREATED"]);
    // The workflow carries on as normal: 8 and then 9 decide again (one vote per round).
    state = act(seq, act(seq, next, "second", 8), "third", 9);
    expect(state.status).toBe("APPROVED");
    expect(state.tasks.filter((task) => task.status === "PENDING")).toHaveLength(0);
  });

  it("works from every state: approved, rejected, sent back, on hold and cancelled", () => {
    const approved = act(seq, act(seq, act(seq, begin(seq), "first", 7), "second", 8), "third", 9);
    const fromApproved = rollback(seq, approved, "third").state;
    expect([fromApproved.status, approvers(fromApproved, "third")]).toEqual(["IN_PROGRESS", [9]]);
    const rejected = act(seq, act(seq, begin(seq), "first", 7), "second", 8, "REJECT");
    const fromRejected = rollback(seq, rejected, "first").state;
    expect([fromRejected.status, fromRejected.nodes.second!.status, approvers(fromRejected, "first")]).toEqual(["IN_PROGRESS", "WAITING", [7]]);
    const sentBack = act(seq, act(seq, begin(seq), "first", 7), "second", 8, "REQUEST_CHANGES");
    const fromSentBack = rollback(seq, sentBack, "first").state;
    expect([fromSentBack.status, fromSentBack.changesRequested]).toEqual(["IN_PROGRESS", undefined]);
    const firstDone = act(seq, begin(seq), "first", 7);
    const held = putOnHold(firstDone, { taskId: pending(firstDone, "second")[0]!.id, actorId: 8, reason: "Wait" }, ctx(), directory).state;
    const fromHold = rollback(seq, held, "first").state;
    expect([fromHold.status, fromHold.hold]).toEqual(["IN_PROGRESS", undefined]);
    const cancelled = withdraw(firstDone, { actorId: 1, reason: "No longer needed" }).state;
    const fromCancelled = rollback(seq, cancelled, "second").state;
    expect([fromCancelled.status, approvers(fromCancelled, "second"), fromCancelled.nodes.first!.status]).toEqual(["IN_PROGRESS", [8], "APPROVED"]);
  });

  it("refuses: the actor's own request, a step not reached, a step that isn't an approval, no reason", () => {
    const state = act(seq, begin(seq), "first", 7);
    expect(() => overrideRollback(seq, state, { nodeId: "first", actorId: 1, reason: why }, ctx(), directory)).toThrow(/yourself/);
    expect(() => rollback(seq, state, "third")).toThrow(/already reached/);
    expect(() => rollback(seq, state, "start")).toThrow(EngineError);
    expect(() => overrideRollback(seq, state, { nodeId: "first", actorId: SA, reason: "  " }, ctx(), directory)).toThrow(/reason/);
  });

  it("lists the steps reached, in route order, with the decisions that stand", () => {
    const state = act(seq, act(seq, begin(seq), "first", 7), "second", 8);
    const targets = rollbackTargets(seq, state);
    expect(targets.map((target) => [target.nodeId, target.status])).toEqual([["first", "APPROVED"], ["second", "APPROVED"], ["third", "ACTIVE"]]);
    expect(targets[0]!.decisions).toEqual([expect.objectContaining({ approverId: 7, decidedBy: 7, status: "APPROVED" })]);
    const after = rollback(seq, state, "first").state;
    expect(rollbackTargets(seq, after).map((target) => [target.nodeId, target.decisions.length])).toEqual([["first", 0]]);
  });

  it("re-approval doesn't execute twice: one INSTANCE_APPROVED per approval, none from the rollback itself", () => {
    const approved = act(seq, act(seq, act(seq, begin(seq), "first", 7), "second", 8), "third", 9);
    const back = rollback(seq, approved, "third");
    expect(back.events.some((event) => event.type === "INSTANCE_APPROVED")).toBe(false);
    const third = pending(back.state, "third")[0]!;
    const again = decide(seq, back.state, { taskId: third.id, actorId: 9, decision: "APPROVE" }, ctx(), directory);
    expect(again.events.filter((event) => event.type === "INSTANCE_APPROVED")).toHaveLength(1);
    expect(() => decide(seq, again.state, { taskId: third.id, actorId: 9, decision: "APPROVE" }, ctx(), directory)).toThrow(EngineError);
  });
});

describe("Undo last decision: sequential (D-715)", () => {
  it("undoes the approval that opened step 2: step 2's approval is withdrawn, the approver decides again", () => {
    const state = act(seq, begin(seq), "first", 7);
    const last = lastDecision(state)!;
    expect(last.nodeId).toBe("first");
    const { state: next, events } = undo(seq, state, last.id);
    expect(next.round).toBe(1);
    expect(next.status).toBe("IN_PROGRESS");
    expect(next.nodes.first!.status).toBe("ACTIVE");
    expect(next.nodes.second!.status).toBe("WAITING");
    expect(approvers(next, "first")).toEqual([7]);
    expect(pending(next, "second")).toHaveLength(0);
    const old = next.tasks.find((task) => task.id === last.id)!;
    expect(old).toMatchObject({ status: "CANCELLED", decidedBy: 7, rolledBack: { kind: "UNDO", was: "APPROVED", by: SA, reason: why } });
    expect(events[0]).toMatchObject({ type: "DECISION_UNDONE", nodeId: "first", taskId: last.id, approverId: 7, decision: "APPROVE", fromStatus: "IN_PROGRESS", resetNodeIds: ["second"], withdrawnApproverIds: [8] });
    // The same person decides again (their undone vote doesn't block them), and the route carries on.
    const again = act(seq, next, "first", 7);
    expect(approvers(again, "second")).toEqual([8]);
    expect(lastDecision(next)).toBeNull();
  });

  it("undoes a final approval, a rejection and a send-back", () => {
    const approved = act(seq, act(seq, act(seq, begin(seq), "first", 7), "second", 8), "third", 9);
    const a = undo(seq, approved).state;
    expect([a.status, approvers(a, "third"), a.nodes.end!.status]).toEqual(["IN_PROGRESS", [9], "WAITING"]);
    const rejected = act(seq, act(seq, begin(seq), "first", 7), "second", 8, "REJECT");
    const r = undo(seq, rejected).state;
    expect([r.status, approvers(r, "second"), r.nodes.second!.status]).toEqual(["IN_PROGRESS", [8], "ACTIVE"]);
    const sentBack = act(seq, act(seq, begin(seq), "first", 7), "second", 8, "REQUEST_CHANGES");
    const s = undo(seq, sentBack).state;
    expect([s.status, s.changesRequested, approvers(s, "second")]).toEqual(["IN_PROGRESS", undefined, [8]]);
  });

  it("refuses: no decision this round, a cancelled request, a decision that is no longer the last, the own request", () => {
    expect(() => undo(seq, begin(seq))).toThrow(/no decision/);
    const firstDone = act(seq, begin(seq), "first", 7);
    expect(() => undo(seq, withdraw(firstDone, { actorId: 1 }).state)).toThrow(/cancelled/);
    const two = act(seq, firstDone, "second", 8);
    expect(() => undo(seq, two, lastDecision(firstDone)!.id)).toThrow(/no longer the last/);
    expect(() => overrideUndoDecision(seq, two, { actorId: 1, reason: why }, ctx(), directory)).toThrow(/yourself/);
    // After a rollback (a new round) nothing in the new round is undoable yet.
    expect(() => undo(seq, rollback(seq, two, "first").state)).toThrow(/no decision/);
  });

  it("a forced status is not a decision: undo takes the last person's decision", () => {
    const forced = overrideForceStatus(seq, act(seq, begin(seq), "first", 7), { status: "REJECTED", actorId: SA, reason: "No budget" }, ctx(), directory).state;
    const next = undo(seq, forced).state;
    expect([next.status, approvers(next, "first")]).toEqual(["IN_PROGRESS", [7]]);
  });
});

// start → split → (left: 4, right: 5) → join → final (9) → end
function parallel(completion: "ALL" | "ANY_ONE"): WorkflowDefinition {
  return {
    nodes: [start(), split("split"), approval("left", [user(4)]), approval("right", [user(5)]), join("join", { type: completion }), approval("final", [user(9)]), end()],
    edges: [edge("start", "split"), edge("split", "left"), edge("split", "right"), edge("left", "join"), edge("right", "join"), edge("join", "final"), edge("final", "end")],
  };
}

describe("Parallel branches", () => {
  const all = parallel("ALL");
  const anyOne = parallel("ANY_ONE");

  it("all-of join: undo the branch approval that completed the join; the other branch's arrival is kept", () => {
    const state = act(all, act(all, begin(all), "left", 4), "right", 5);
    expect(approvers(state, "final")).toEqual([9]);
    const next = undo(all, state).state;
    expect(next.nodes.final!.status).toBe("WAITING");
    expect(next.nodes.join!.status).toBe("ACTIVE");
    expect(next.joins.join).toHaveLength(1);
    expect(approvers(next, "right")).toEqual([5]);
    expect(next.nodes.left!.status).toBe("APPROVED");
    expect(approvers(act(all, next, "right", 5), "final")).toEqual([9]);
  });

  it("all-of join: roll back one branch while the next step waits; the other branch stays approved", () => {
    const state = act(all, act(all, begin(all), "left", 4), "right", 5);
    const next = rollback(all, state, "left").state;
    expect([next.nodes.left!.status, next.nodes.right!.status, next.nodes.join!.status, next.nodes.final!.status]).toEqual(["ACTIVE", "APPROVED", "ACTIVE", "WAITING"]);
    expect(approvers(act(all, next, "left", 4), "final")).toEqual([9]);
  });

  it("all-of join: undo a branch rejection that ended the request; the branch it closed opens again", () => {
    const rejected = act(all, begin(all), "left", 4, "REJECT");
    expect(rejected.status).toBe("REJECTED");
    expect(rejected.nodes.right!.status).toBe("CANCELLED");
    const next = undo(all, rejected);
    expect(next.state.status).toBe("IN_PROGRESS");
    expect(approvers(next.state, "left")).toEqual([4]);
    expect(approvers(next.state, "right")).toEqual([5]);
    expect(next.events[0]).toMatchObject({ type: "DECISION_UNDONE", reopenedNodeIds: ["right"] });
  });

  it("any-one join: roll back the winning branch; the branch closed as not needed runs again", () => {
    const state = act(anyOne, begin(anyOne), "left", 4);
    expect(state.nodes.right!.status).toBe("CANCELLED");
    const back = rollback(anyOne, state, "left");
    expect(approvers(back.state, "left")).toEqual([4]);
    expect(approvers(back.state, "right")).toEqual([5]);
    expect(back.events[0]).toMatchObject({ restartNodeIds: ["right"] });
    const undone = undo(anyOne, state).state;
    expect([approvers(undone, "left"), approvers(undone, "right"), undone.nodes.final!.status]).toEqual([[4], [5], "WAITING"]);
    // Either branch finishes it again.
    expect(approvers(act(anyOne, undone, "right", 5), "final")).toEqual([9]);
  });
});

describe("Any-one and N-of-M steps", () => {
  const anyOne = chain(approval("finance", [user(4), user(5), user(6)], { type: "ANY_ONE" }), approval("md", [user(8)]));
  const twoOfThree = chain(approval("panel", [user(4), user(5), user(6)], { type: "ANY_N", n: 2 }), approval("md", [user(8)]));

  it("any-one: undo the approval that completed it; everyone not decided is asked again", () => {
    const state = act(anyOne, begin(anyOne), "finance", 5);
    expect(approvers(state, "md")).toEqual([8]);
    const next = undo(anyOne, state).state;
    expect(approvers(next, "finance")).toEqual([4, 5, 6]);
    expect(next.nodes.md!.status).toBe("WAITING");
    expect(approvers(act(anyOne, next, "finance", 6), "md")).toEqual([8]);
  });

  it("N-of-M: undo the second approval; the first stands, and one more approval completes it", () => {
    const state = act(twoOfThree, act(twoOfThree, begin(twoOfThree), "panel", 4), "panel", 5);
    expect(state.nodes.panel!.status).toBe("APPROVED");
    const next = undo(twoOfThree, state).state;
    expect(next.nodes.panel!.status).toBe("ACTIVE");
    expect(approvers(next, "panel")).toEqual([5, 6]);
    expect(next.tasks.find((task) => task.approverId === 4)!.status).toBe("APPROVED");
    const done = act(twoOfThree, next, "panel", 6);
    expect([done.nodes.panel!.status, approvers(done, "md")]).toEqual(["APPROVED", [8]]);
  });

  it("N-of-M: roll back to the step asks all three again in the new round", () => {
    const state = act(twoOfThree, act(twoOfThree, begin(twoOfThree), "panel", 4), "panel", 5);
    const next = rollback(twoOfThree, state, "panel").state;
    expect([next.round, approvers(next, "panel")]).toEqual([2, [4, 5, 6]]);
    expect(next.tasks.filter((task) => task.rolledBack).map((task) => task.approverId).sort()).toEqual([4, 5]);
  });
});

describe("Conditional and hybrid routes", () => {
  // start → first (7) → route: amount > 100 → big (9), otherwise → small (8) → end
  const conditional: WorkflowDefinition = {
    nodes: [start(), approval("first", [user(7)]), decision("route"), approval("big", [user(9)]), approval("small", [user(8)]), end()],
    edges: [
      edge("start", "first"),
      edge("first", "route"),
      edge("route", "big", { condition: { field: "amount", operator: "GT", value: 100 }, order: 1 }),
      edge("route", "small", { isDefault: true, order: 2 }),
      edge("big", "end"),
      edge("small", "end"),
    ],
  };

  it("conditions are evaluated again after a rollback", () => {
    const state = act(conditional, begin(conditional, { amount: 500 }), "first", 7, "APPROVE", { amount: 500 });
    expect(approvers(state, "big")).toEqual([9]);
    // The amount was corrected (an edit that doesn't re-run the route); the rollback re-runs it.
    const next = rollback(conditional, state, "first", { amount: 50 }).state;
    const routed = act(conditional, next, "first", 7, "APPROVE", { amount: 50 });
    expect([approvers(routed, "small"), routed.nodes.big!.status]).toEqual([[8], "WAITING"]);
    expect(rollbackTargets(conditional, state).map((target) => target.nodeId)).toEqual(["first", "big"]);
  });

  // start → first (7) → split → (a: any one of 4, 5 | b: 6 → b2: 3) → join ALL → route (amount > 100 → cfo 9, else → end) → end
  const hybrid: WorkflowDefinition = {
    nodes: [start(), approval("first", [user(7)]), split("split"), approval("a", [user(4), user(5)], { type: "ANY_ONE" }), approval("b", [user(6)]), approval("b2", [user(3)]), join("join"), decision("route"), approval("cfo", [user(9)]), end()],
    edges: [
      edge("start", "first"),
      edge("first", "split"),
      edge("split", "a"),
      edge("split", "b"),
      edge("b", "b2"),
      edge("a", "join"),
      edge("b2", "join"),
      edge("join", "route"),
      edge("route", "cfo", { condition: { field: "amount", operator: "GT", value: 100 }, order: 1 }),
      edge("route", "end", { isDefault: true, order: 2 }),
      edge("cfo", "end"),
    ],
  };

  it("hybrid: roll back an approved request to one branch's second step; it re-runs to Approved through the join and the condition", () => {
    const f = { amount: 500 };
    let state = act(hybrid, begin(hybrid, f), "first", 7, "APPROVE", f);
    state = act(hybrid, state, "a", 4, "APPROVE", f);
    state = act(hybrid, state, "b", 6, "APPROVE", f);
    state = act(hybrid, state, "b2", 3, "APPROVE", f);
    state = act(hybrid, state, "cfo", 9, "APPROVE", f);
    expect(state.status).toBe("APPROVED");
    const back = rollback(hybrid, state, "b2", f).state;
    expect([back.nodes.a!.status, back.nodes.b!.status, back.nodes.b2!.status, back.nodes.cfo!.status]).toEqual(["APPROVED", "APPROVED", "ACTIVE", "WAITING"]);
    expect(back.tasks.filter((task) => task.rolledBack).map((task) => task.nodeId).sort()).toEqual(["b2", "cfo"]);
    let again = act(hybrid, back, "b2", 3, "APPROVE", f);
    expect(approvers(again, "cfo")).toEqual([9]);
    again = act(hybrid, again, "cfo", 9, "APPROVE", f);
    expect(again.status).toBe("APPROVED");
  });

  it("hybrid: undo the branch approval that completed the join while the CFO waits", () => {
    const f = { amount: 500 };
    let state = act(hybrid, begin(hybrid, f), "first", 7, "APPROVE", f);
    state = act(hybrid, act(hybrid, act(hybrid, state, "b", 6, "APPROVE", f), "b2", 3, "APPROVE", f), "a", 5, "APPROVE", f);
    expect(approvers(state, "cfo")).toEqual([9]);
    const next = undo(hybrid, state).state;
    expect([next.nodes.cfo!.status, next.nodes.route!.status, next.nodes.join!.status]).toEqual(["WAITING", "WAITING", "ACTIVE"]);
    expect(approvers(next, "a")).toEqual([4, 5]);
  });
});

describe("Background work and the DR-02 human check", () => {
  it("a background work step handed out again after a rollback is marked rerun", () => {
    const definition = chain(approval("first", [user(7)]), approval("pack", [user(6)], { type: "ALL" }, { mode: "WORK", background: true }), approval("md", [user(8)]));
    const state = act(definition, begin(definition), "first", 7);
    expect(state.nodes.pack!.assigned).toEqual([6]);
    const back = rollback(definition, state, "first").state;
    const again = decide(definition, back, { taskId: pending(back, "first")[0]!.id, actorId: 7, decision: "APPROVE" }, ctx(), directory);
    expect(again.events).toContainEqual(expect.objectContaining({ type: "WORK_ASSIGNED", nodeId: "pack", rerun: true }));
  });

  it("undoing the head of department's check approval puts the check back", () => {
    const definition = chain(approval("finance", [{ type: "ROLE", roleCode: "EMPTY" }], { type: "ALL" }, { onNoApprover: "SKIP" }));
    const state = begin(definition);
    expect(state.humanCheck?.nodeId).toBe("finance");
    const approved = act(definition, state, "finance", 3);
    expect(approved.status).toBe("APPROVED");
    const next = undo(definition, approved).state;
    expect([next.status, next.humanCheck?.nodeId, approvers(next, "finance")]).toEqual(["IN_PROGRESS", "finance", [3]]);
    expect(act(definition, next, "finance", 3).status).toBe("APPROVED");
    // A rollback works the check out again from the route.
    const back = rollback(definition, approved, "finance").state;
    expect([back.status, back.humanCheck?.nodeId, approvers(back, "finance")]).toEqual(["IN_PROGRESS", "finance", [3]]);
  });
});
