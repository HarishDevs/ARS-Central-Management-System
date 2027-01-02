import { describe, expect, it } from "vitest";
import { decide, resubmit, startInstance } from "@/server/engine/engine";
import type { InstanceState, WorkflowDefinition } from "@/server/engine/types";
import { approval, chain, ctx, makeDirectory, user } from "../helpers/engine-fixtures";
import { describeEvent } from "@/server/approvals/timeline";
import { resubmitOutcome, reviewCycles, type ReviewRow } from "@/server/approvals/review-cycles";
import { isResubmitPolicy, resubmissionLabel, RESUMPTION_HELP, RESUMPTION_LABEL } from "@/lib/approvals/resumption";

// v1.132.0 (D-861..D-866): Approval resumption behaviour per approval type.
// Three sequential levels: L1 (user 2), L2 (user 3), L3 (user 4); requester 1.
const directory = makeDirectory();
const def: WorkflowDefinition = chain(approval("l1", [user(2)]), approval("l2", [user(3)]), approval("l3", [user(4)]));
const pending = (state: InstanceState) => state.tasks.filter((task) => task.status === "PENDING" && task.round === state.round);
const approveNext = (state: InstanceState) => {
  const task = pending(state)[0]!;
  return decide(def, state, { taskId: task.id, actorId: task.approverId, decision: "APPROVE" }, ctx(), directory).state;
};
const askChanges = (state: InstanceState, comment = "Attach the quote") => {
  const task = pending(state)[0]!;
  return decide(def, state, { taskId: task.id, actorId: task.approverId, decision: "REQUEST_CHANGES", comment }, ctx(), directory);
};
// Approved at L1 and L2, changes asked at L3.
const askedAtL3 = () => askChanges(approveNext(approveNext(startInstance(def, ctx(), directory).state))).state;

describe("Restart from first approver (BEGINNING)", () => {
  it("after changes at level 3, every level reviews again from level 1 in a new round; old approvals stay in the history", () => {
    const before = askedAtL3();
    const { state, events } = resubmit(def, before, "BEGINNING", ctx(), directory);
    expect(state.round).toBe(2);
    expect(pending(state).map((task) => task.nodeId)).toEqual(["l1"]);
    expect(state.nodes.l2!.status).toBe("WAITING");
    expect(state.nodes.l3!.status).toBe("WAITING");
    // Round 1 approvals are kept as history, never deleted.
    expect(state.tasks.filter((task) => task.round === 1 && task.status === "APPROVED").map((task) => task.nodeId)).toEqual(["l1", "l2"]);
    expect(events.find((event) => event.type === "RESUBMITTED")).toMatchObject({ round: 2, restartNodeId: "start", changesAskedBy: 4, policy: "BEGINNING" });
    // The first approver gets exactly one new task (no duplicates).
    expect(events.filter((event) => event.type === "TASK_CREATED").map((event) => (event.type === "TASK_CREATED" ? event.approverId : 0))).toEqual([2]);
    // All three approve again to finish.
    let next = state;
    for (let index = 0; index < 3; index += 1) next = approveNext(next);
    expect(next.status).toBe("APPROVED");
  });
});

describe("Resume from requesting approver (REQUESTING_STEP)", () => {
  it("after changes at level 3, levels 1 and 2 stay approved and aren't asked again; level 3 reviews, then it finishes", () => {
    const { state, events } = resubmit(def, askedAtL3(), "REQUESTING_STEP", ctx(), directory);
    expect(state.round).toBe(2);
    expect(state.nodes.l1!.status).toBe("APPROVED");
    expect(state.nodes.l2!.status).toBe("APPROVED");
    expect(pending(state).map((task) => [task.nodeId, task.approverId])).toEqual([["l3", 4]]);
    const created = events.filter((event) => event.type === "TASK_CREATED").map((event) => (event.type === "TASK_CREATED" ? event.approverId : 0));
    expect(created).toEqual([4]); // levels 1 and 2 are not notified again
    expect(events.find((event) => event.type === "RESUBMITTED")).toMatchObject({ restartNodeId: "l3", policy: "REQUESTING_STEP" });
    expect(approveNext(state).status).toBe("APPROVED");
  });

  it("changes after level 2 continue to level 3 after the requesting approver approves", () => {
    const atL2 = askChanges(approveNext(startInstance(def, ctx(), directory).state)).state;
    let state = resubmit(def, atL2, "REQUESTING_STEP", ctx(), directory).state;
    expect(pending(state).map((task) => task.nodeId)).toEqual(["l2"]);
    state = approveNext(state);
    expect(pending(state).map((task) => task.nodeId)).toEqual(["l3"]);
  });
});

describe("edge cases", () => {
  it("changes asked at level 1: both behaviours go back to level 1", () => {
    const atL1 = askChanges(startInstance(def, ctx(), directory).state).state;
    for (const policy of ["BEGINNING", "REQUESTING_STEP"] as const) {
      const { state } = resubmit(def, atL1, policy, ctx(), directory);
      expect(pending(state).map((task) => [task.nodeId, task.approverId])).toEqual([["l1", 2]]);
    }
  });

  it("several rounds: the latest requesting approver wins (resume)", () => {
    let state = resubmit(def, askedAtL3(), "REQUESTING_STEP", ctx(), directory).state; // round 2 at L3
    state = askChanges(state, "Still missing the quote").state; // L3 asks again
    state = resubmit(def, state, "REQUESTING_STEP", ctx(), directory).state; // round 3 at L3
    expect(state.round).toBe(3);
    expect(pending(state).map((task) => task.nodeId)).toEqual(["l3"]);
    // Round 4: a restart from the beginning, then L1 asks; the resume goes to L1 (the latest asker).
    state = askChanges(state, "Again").state;
    state = resubmit(def, state, "BEGINNING", ctx(), directory).state; // round 4 at L1
    state = askChanges(state, "Wrong vendor").state; // L1 asks
    state = resubmit(def, state, "REQUESTING_STEP", ctx(), directory).state;
    expect(state.round).toBe(5);
    expect(pending(state).map((task) => task.nodeId)).toEqual(["l1"]);
  });

  it("rejection is unchanged: the request ends and nothing resumes", () => {
    let state = approveNext(startInstance(def, ctx(), directory).state);
    const task = pending(state)[0]!;
    state = decide(def, state, { taskId: task.id, actorId: task.approverId, decision: "REJECT", comment: "No budget" }, ctx(), directory).state;
    expect(state.status).toBe("REJECTED");
    expect(() => resubmit(def, state, "BEGINNING", ctx(), directory)).toThrow();
  });

  it("a second resubmit of the same round is refused (no double execution)", () => {
    const once = resubmit(def, askedAtL3(), "BEGINNING", ctx(), directory).state;
    expect(() => resubmit(def, once, "BEGINNING", ctx(), directory)).toThrow();
  });
});

describe("history text and the review cycle (pure)", () => {
  const names = new Map([[1, "Riya Requester"], [2, "Arun Approver"], [4, "Meena Manager"]]);
  const nameOf = (id: number) => names.get(id) ?? `User #${id}`;
  const labelOf = (id: string) => ({ l1: "Level 1", l2: "Level 2", l3: "Level 3", start: "Start" })[id] ?? id;

  it("labels the resubmission on the timeline", () => {
    expect(describeEvent({ type: "RESUBMITTED", round: 2, restartNodeId: "start", changesAskedBy: 4, policy: "BEGINNING" }, labelOf, nameOf)).toBe("Resubmitted (round 2): restarted from the first approver");
    expect(describeEvent({ type: "RESUBMITTED", round: 2, restartNodeId: "l3", changesAskedBy: 4, policy: "REQUESTING_STEP" }, labelOf, nameOf)).toBe('Resubmitted (round 2): resumed from "Level 3"; levels already approved stay approved');
    // Before v1.132.0 the behaviour wasn't recorded: the old sentence.
    expect(describeEvent({ type: "RESUBMITTED", round: 2, restartNodeId: "l3", changesAskedBy: 4 }, labelOf, nameOf)).toBe("Resubmitted (round 2)");
  });

  it("groups history by round and lists every change request with its comment", () => {
    const at = (minute: number) => new Date(Date.UTC(2027, 0, 2, 5, minute));
    const rows: ReviewRow[] = [
      { id: 1, createdAt: at(0), payload: { type: "SUBMITTED", requestNo: "CUS-2027-000001" } },
      { id: 2, createdAt: at(1), payload: { type: "CHANGES_REQUESTED", nodeId: "l3", actorId: 4, comment: "Attach the quote" } },
      { id: 3, createdAt: at(2), payload: { type: "RESUBMITTED", round: 2, restartNodeId: "start", changesAskedBy: 4, policy: "BEGINNING" } },
      { id: 4, createdAt: at(3), payload: { type: "CHANGES_REQUESTED", nodeId: "l1", actorId: 2, comment: "Wrong vendor" } },
      { id: 5, createdAt: at(4), payload: { type: "RESUBMITTED", round: 3, restartNodeId: "l1", changesAskedBy: 2, policy: "REQUESTING_STEP" } },
    ];
    const cycles = reviewCycles(rows, nameOf, labelOf, 1);
    expect([...cycles.rounds.entries()]).toEqual([[1, 1], [2, 1], [3, 2], [4, 2], [5, 3]]);
    expect(cycles.resubmissions.map((item) => [item.round, item.label])).toEqual([
      [2, "Restarted from the first approver"],
      [3, "Resumed from Arun Approver"],
    ]);
    expect(cycles.changeRequests.map((item) => [item.round, item.byName, item.stepLabel, item.comment])).toEqual([
      [1, "Meena Manager", "Level 3", "Attach the quote"],
      [2, "Arun Approver", "Level 1", "Wrong vendor"],
    ]);
  });

  it("after the requester recalled it, a resume names the step, not the requester", () => {
    const rows: ReviewRow[] = [{ id: 9, createdAt: new Date(), payload: { type: "RESUBMITTED", round: 2, restartNodeId: "l2", changesAskedBy: 1, policy: "REQUESTING_STEP" } }];
    expect(reviewCycles(rows, nameOf, labelOf, 1).resubmissions[0]!.label).toBe('Resumed from "Level 2"');
  });

  it("tells the requester what a resubmit will do", () => {
    expect(resubmitOutcome("BEGINNING", "Meena Manager", "Level 3")).toContain("restarts from the first approver");
    expect(resubmitOutcome("REQUESTING_STEP", "Meena Manager", "Level 3")).toContain('resumes from Meena Manager ("Level 3")');
    expect(resubmitOutcome("REQUESTING_STEP", null, "Level 2")).toContain('resumes from "Level 2"');
  });

  it("uses the owner's words for the two choices", () => {
    expect(RESUMPTION_LABEL).toEqual({ BEGINNING: "Restart from first approver", REQUESTING_STEP: "Resume from requesting approver" });
    expect(RESUMPTION_HELP.BEGINNING).toContain("the entire approval workflow will restart from the first approver, irrespective of the approval level at which changes were requested.");
    expect(RESUMPTION_HELP.REQUESTING_STEP).toContain("Previously completed approval levels will remain approved.");
    expect(resubmissionLabel(true, "X")).toBe("Restarted from the first approver");
    expect(resubmissionLabel(false, "Meena")).toBe("Resumed from Meena");
    expect(isResubmitPolicy("BEGINNING")).toBe(true);
    expect(isResubmitPolicy("beginning")).toBe(false);
    expect(isResubmitPolicy(null)).toBe(false);
  });
});
