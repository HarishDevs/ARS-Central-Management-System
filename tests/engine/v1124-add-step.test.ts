import { describe, expect, it } from "vitest";
import { addStepAnchors, decide, overrideAddApprover, overrideAddStep, overrideReopen, overrideRollback, overrideUndoDecision, putOnHold, rollbackTargets, startInstance, validateWorkflow } from "@/server/engine";
import { EngineError, type Decision, type InstanceState, type WorkflowDefinition } from "@/server/engine/types";
import { approval, chain, ctx, edge, end, join, makeDirectory, split, start, user } from "../helpers/engine-fixtures";

// v1.124.0 (D-735..D-739): Super Admin "Add a step" on one request's own route,
// and the "Add an approver" fix for a blocked step. Pure: a definition and state
// in, a new definition (the request's copy), state and events out.
const directory = makeDirectory();
const SA = 99;
const why = "Finance must see this one";
const pending = (state: InstanceState, nodeId: string) => state.tasks.filter((task) => task.nodeId === nodeId && task.status === "PENDING");
const approvers = (state: InstanceState, nodeId: string) => pending(state, nodeId).map((task) => task.approverId).sort((a, b) => a - b);
function act(definition: WorkflowDefinition, state: InstanceState, nodeId: string, approverId: number, choice: Decision = "APPROVE"): InstanceState {
  const task = pending(state, nodeId).find((item) => item.approverId === approverId);
  if (!task) throw new Error(`no pending task for ${approverId} at ${nodeId}`);
  return decide(definition, state, { taskId: task.id, actorId: approverId, decision: choice, ...(choice === "APPROVE" ? {} : { comment: "Not this way" }) }, ctx(), directory).state;
}
let n = 0;
const add = (definition: WorkflowDefinition, state: InstanceState, input: { position: "BEFORE" | "AFTER"; anchor: string; people?: number[]; completion?: "ALL" | "ANY_ONE"; label?: string; actorId?: number; reason?: string }) =>
  overrideAddStep(
    definition,
    state,
    { newNodeId: `sa${++n}`, edgeId: `se${n}`, label: input.label ?? "Finance check", approverIds: input.people ?? [20], completion: input.completion ?? "ALL", position: input.position, anchorNodeId: input.anchor, actorId: input.actorId ?? SA, reason: input.reason ?? why },
    ctx(),
    directory,
  );

// start → first (7) → second (8) → third (9) → end
const seq = chain(approval("first", [user(7)]), approval("second", [user(8)]), approval("third", [user(9)]));
const begin = (definition: WorkflowDefinition) => startInstance(definition, ctx(), directory).state;

describe("Add a step: where it can go (D-737)", () => {
  it("lists the steps not decided yet, in route order; decided steps are left out", () => {
    const state = act(seq, begin(seq), "first", 7);
    expect(addStepAnchors(seq, state).map((anchor) => [anchor.nodeId, anchor.status, anchor.before, anchor.after])).toEqual([
      ["second", "ACTIVE", true, true],
      ["third", "WAITING", true, true],
    ]);
  });

  it("on hold: not before the step waiting now (resume first), after it and around later steps yes", () => {
    const firstDone = act(seq, begin(seq), "first", 7);
    const held = putOnHold(firstDone, { taskId: pending(firstDone, "second")[0]!.id, actorId: 8, reason: "Wait" }, ctx(), directory).state;
    expect(held.status).toBe("ON_HOLD");
    expect(addStepAnchors(seq, held).map((anchor) => [anchor.nodeId, anchor.before])).toEqual([
      ["second", false],
      ["third", true],
    ]);
    expect(() => add(seq, held, { position: "BEFORE", anchor: "second" })).toThrow(/Resume it first/);
    const after = add(seq, held, { position: "AFTER", anchor: "second" });
    expect(after.state.status).toBe("ON_HOLD");
    expect(approvers(after.state, "second")).toEqual([8]);
  });

  it("none on a finished request or one sent back for changes", () => {
    const sentBack = act(seq, begin(seq), "first", 7, "REQUEST_CHANGES");
    expect(addStepAnchors(seq, sentBack)).toEqual([]);
    expect(() => add(seq, sentBack, { position: "AFTER", anchor: "second" })).toThrow(/with the requester for changes/);
    const approved = act(seq, act(seq, act(seq, begin(seq), "first", 7), "second", 8), "third", 9);
    expect(() => add(seq, approved, { position: "AFTER", anchor: "third" })).toThrow(/Reopen it first/);
  });

  it("refuses: before or after a decided step, the requester or nobody as approver, no name, no reason, own request", () => {
    const state = act(seq, begin(seq), "first", 7);
    expect(() => add(seq, state, { position: "BEFORE", anchor: "first" })).toThrow(/roll it back first/);
    expect(() => add(seq, state, { position: "AFTER", anchor: "first" })).toThrow(EngineError);
    expect(() => add(seq, state, { position: "AFTER", anchor: "second", people: [1] })).toThrow(/requester can't approve/);
    expect(() => add(seq, state, { position: "AFTER", anchor: "second", people: [] })).toThrow(/at least one approver/);
    expect(() => add(seq, state, { position: "AFTER", anchor: "second", label: " " })).toThrow(/Name the step/);
    expect(() => add(seq, state, { position: "AFTER", anchor: "second", reason: "  " })).toThrow(/reason/);
    expect(() => add(seq, state, { position: "AFTER", anchor: "second", actorId: 1 })).toThrow(/yourself/);
    expect(() => add(seq, state, { position: "AFTER", anchor: "second", people: Array.from({ length: 11 }, (_, index) => 30 + index) })).toThrow(/at most 10/);
    const inactive = makeDirectory({ isActive: (id) => id !== 20 });
    expect(() => overrideAddStep(seq, state, { newNodeId: "x1", edgeId: "y1", label: "Finance", approverIds: [20], completion: "ALL", position: "AFTER", anchorNodeId: "second", actorId: SA, reason: why }, ctx(), inactive)).toThrow(/active/);
  });
});

describe("Add a step: the route and the flow (D-736)", () => {
  it("after the waiting step: nothing waiting changes; the new step comes after it, then the rest", () => {
    const state = act(seq, begin(seq), "first", 7);
    const { state: next, events, definition } = add(seq, state, { position: "AFTER", anchor: "second", people: [20, 21] });
    expect(validateWorkflow(definition).valid).toBe(true);
    expect(definition.nodes.map((node) => node.id)).toEqual(["start", "first", "second", "sa" + n, "third", "end"]);
    // The connection out of "second" keeps its id, now from the new step.
    expect(definition.edges.find((item) => item.to === "third")).toMatchObject({ from: "sa" + n });
    expect(seq.nodes).toHaveLength(5); // the approval type's route is untouched
    expect(approvers(next, "second")).toEqual([8]);
    expect(next.nodes["sa" + n]).toEqual({ status: "WAITING" });
    expect(events).toEqual([expect.objectContaining({ type: "STEP_ADDED", position: "AFTER", anchorNodeId: "second", approverIds: [20, 21], completion: "ALL", waitingNow: false, withdrawnTaskIds: [], setAsideTaskIds: [] })]);
    const id = "sa" + n;
    let flow = act(definition, next, "second", 8);
    expect(approvers(flow, id)).toEqual([20, 21]);
    flow = act(definition, flow, id, 20);
    expect(approvers(flow, id)).toEqual([21]); // all must approve
    flow = act(definition, act(definition, flow, id, 21), "third", 9);
    expect(flow.status).toBe("APPROVED");
  });

  it("before the waiting step: its open approvals are withdrawn, the new step waits now, then it asks its people again", () => {
    const state = act(seq, begin(seq), "first", 7);
    const { state: next, events, definition } = add(seq, state, { position: "BEFORE", anchor: "second", people: [20, 21], completion: "ANY_ONE" });
    const id = "sa" + n;
    expect(definition.edges.find((item) => item.to === id)).toMatchObject({ from: "first" });
    expect(next.nodes.second!.status).toBe("WAITING");
    expect(approvers(next, "second")).toEqual([]);
    expect(approvers(next, id)).toEqual([20, 21]);
    expect(events.map((event) => event.type)).toEqual(["STEP_ADDED", "TASKS_CLOSED", "NODE_ACTIVATED", "TASK_CREATED", "TASK_CREATED"]);
    expect(events[0]).toMatchObject({ waitingNow: true, withdrawnApproverIds: [8] });
    let flow = act(definition, next, id, 21); // any one
    expect(flow.nodes[id]!.status).toBe("APPROVED");
    expect(approvers(flow, "second")).toEqual([8]);
    flow = act(definition, act(definition, flow, "second", 8), "third", 9);
    expect(flow.status).toBe("APPROVED");
  });

  it("before the waiting step: an approval already given on it this round stops counting (kept on record) and is asked again", () => {
    const both = chain(approval("first", [user(7)]), approval("pair", [user(8), user(10)]), approval("third", [user(9)]));
    let state = act(both, begin(both), "first", 7);
    state = act(both, state, "pair", 8); // 1 of 2
    const { state: next, events, definition } = add(both, state, { position: "BEFORE", anchor: "pair" });
    const given = next.tasks.find((task) => task.nodeId === "pair" && task.approverId === 8)!;
    expect(given.status).toBe("CANCELLED");
    expect(given.rolledBack).toMatchObject({ kind: "UNDO", was: "APPROVED", by: SA, reason: why });
    expect(events[0]).toMatchObject({ setAsideTaskIds: [given.id], withdrawnApproverIds: [10] });
    const flow = act(definition, next, "sa" + n, 20);
    expect(approvers(flow, "pair")).toEqual([8, 10]);
  });

  it("before a step not reached yet: only the route changes", () => {
    const state = act(seq, begin(seq), "first", 7);
    const { state: next, events, definition } = add(seq, state, { position: "BEFORE", anchor: "third" });
    expect(events).toHaveLength(1);
    expect(approvers(next, "second")).toEqual([8]);
    const flow = act(definition, next, "second", 8);
    expect(approvers(flow, "sa" + n)).toEqual([20]);
    expect(approvers(flow, "third")).toEqual([]);
  });

  it("before a blocked step: the new step waits now and the blocked step is tried again after it", () => {
    const blocked = chain(approval("first", [user(7)]), approval("nobody", [{ type: "ROLE", roleCode: "NONE" }]), approval("third", [user(9)]));
    const state = act(blocked, begin(blocked), "first", 7);
    expect(state.nodes.nobody!.status).toBe("BLOCKED");
    const { state: next, definition } = add(blocked, state, { position: "BEFORE", anchor: "nobody" });
    expect(next.nodes.nobody!.status).toBe("WAITING");
    const flow = act(definition, next, "sa" + n, 20);
    expect(flow.nodes.nobody!.status).toBe("BLOCKED");
  });

  it("in a parallel branch: before the waiting step of one branch; the join still waits for both", () => {
    const par: WorkflowDefinition = {
      nodes: [start(), split("split"), approval("left", [user(4)]), approval("right", [user(5)]), join("join"), approval("final", [user(9)]), end()],
      edges: [edge("start", "split"), edge("split", "left"), edge("split", "right"), edge("left", "join"), edge("right", "join"), edge("join", "final"), edge("final", "end")],
    };
    const state = begin(par);
    const { state: next, definition } = add(par, state, { position: "AFTER", anchor: "left" });
    const id = "sa" + n;
    let flow = act(definition, next, "left", 4);
    expect(approvers(flow, id)).toEqual([20]);
    flow = act(definition, flow, "right", 5);
    expect(flow.nodes.join!.status).toBe("ACTIVE"); // waiting for the left branch's new step
    flow = act(definition, flow, id, 20);
    expect(approvers(flow, "final")).toEqual([9]);
  });

  it("two steps added one after another; the second can go next to the first", () => {
    const state = act(seq, begin(seq), "first", 7);
    const one = add(seq, state, { position: "AFTER", anchor: "second", label: "Finance" });
    const firstId = "sa" + n;
    const two = add(one.definition, one.state, { position: "AFTER", anchor: firstId, label: "Legal", people: [21] });
    expect(two.definition.nodes.map((node) => node.label)).toEqual(["Start", "first", "second", "Finance", "Legal", "third", "End"]);
    let flow = act(two.definition, two.state, "second", 8);
    flow = act(two.definition, flow, firstId, 20);
    flow = act(two.definition, flow, "sa" + n, 21);
    expect(approvers(flow, "third")).toEqual([9]);
  });

  it("a rejection on the added step ends the request as any step does", () => {
    const state = act(seq, begin(seq), "first", 7);
    const { state: next, definition } = add(seq, state, { position: "BEFORE", anchor: "second" });
    expect(act(definition, next, "sa" + n, 20, "REJECT").status).toBe("REJECTED");
  });
});

describe("Add a step with rollback, undo and reopen (D-738)", () => {
  it("roll back lists the added step once reached and can go back to it; undo undoes a decision on it; reopen keeps it", () => {
    const state = act(seq, begin(seq), "first", 7);
    const { state: next, definition } = add(seq, state, { position: "BEFORE", anchor: "second" });
    const id = "sa" + n;
    const flow = act(definition, next, id, 20);
    expect(rollbackTargets(definition, flow).map((target) => target.nodeId)).toEqual(["first", id, "second"]);
    const back = overrideRollback(definition, flow, { nodeId: id, actorId: SA, reason: why }, ctx(), directory).state;
    expect(approvers(back, id)).toEqual([20]);
    const undone = overrideUndoDecision(definition, flow, { actorId: SA, reason: why }, ctx(), directory).state;
    expect(approvers(undone, id)).toEqual([20]);
    expect(approvers(undone, "second")).toEqual([]);
  });

  it("reopen from the start runs the added step again (it stays on this request's route)", () => {
    const state = act(seq, begin(seq), "first", 7);
    const { state: next, definition } = add(seq, state, { position: "AFTER", anchor: "third" });
    const id = "sa" + n;
    const done = act(definition, act(definition, act(definition, next, "second", 8), "third", 9), id, 20);
    expect(done.status).toBe("APPROVED");
    const reopened = overrideReopen(definition, done, { actorId: SA, reason: why }, ctx(), directory).state;
    const flow = act(definition, act(definition, act(definition, reopened, "first", 7), "second", 8), "third", 9);
    expect(approvers(flow, id)).toEqual([20]);
  });
});

describe("Add an approver: a blocked step (D-735)", () => {
  it("adds the person to a blocked step and unblocks it; refuses someone already on a waiting step", () => {
    const blocked = chain(approval("first", [user(7)]), approval("nobody", [{ type: "ROLE", roleCode: "NONE" }]));
    const state = act(blocked, begin(blocked), "first", 7);
    const { state: next, events } = overrideAddApprover(blocked, state, { nodeId: "nobody", userId: 20, actorId: SA }, ctx(), directory);
    expect(next.nodes.nobody!.status).toBe("ACTIVE");
    expect(approvers(next, "nobody")).toEqual([20]);
    expect(events.map((event) => event.type)).toEqual(["NODE_ACTIVATED", "TASK_CREATED"]);
    expect(act(blocked, next, "nobody", 20).status).toBe("APPROVED");
    const waiting = act(seq, begin(seq), "first", 7);
    expect(() => overrideAddApprover(seq, waiting, { nodeId: "second", userId: 8, actorId: SA }, ctx(), directory)).toThrow(/already on this step/);
    expect(() => overrideAddApprover(seq, waiting, { nodeId: "third", userId: 20, actorId: SA }, ctx(), directory)).toThrow(/waiting now/);
  });
});
