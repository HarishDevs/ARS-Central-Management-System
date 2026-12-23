import { describe, expect, it } from "vitest";
import { needsReason, reasonProblem, TASK_ACTIONS } from "@/server/modules/task-rules";

// v1.119.5 (D-703, owner 23 Dec 2026, Q-043 → "make it optional"): cancelling a
// task no longer needs a reason; every other task action keeps its rule.
describe("v1.119.5: a task's Cancel reason is optional", () => {
  it("Cancel accepts a blank, a short and a long reason", () => {
    expect(needsReason("CANCEL")).toBe(false);
    expect(reasonProblem("CANCEL", "")).toBeNull();
    expect(reasonProblem("CANCEL", "   ")).toBeNull();
    expect(reasonProblem("CANCEL", "ok")).toBeNull();
    expect(reasonProblem("CANCEL", "<p></p>")).toBeNull();
    expect(reasonProblem("CANCEL", "Duplicate of the other task, raised twice by mistake.")).toBeNull();
    expect(reasonProblem("CANCEL", "x".repeat(2000))).toBeNull();
    expect(reasonProblem("CANCEL", `<p><strong>${"y".repeat(1990)}</strong></p>`)).toBeNull();
  });

  it("Block, Reopen and Reassign still need 3 characters of words (formatting doesn't count)", () => {
    for (const action of ["BLOCK", "REOPEN", "REASSIGN"] as const) {
      expect(needsReason(action), action).toBe(true);
      expect(reasonProblem(action, ""), action).toMatch(/3 characters or more/);
      expect(reasonProblem(action, "No"), action).toMatch(/3 characters or more/);
      expect(reasonProblem(action, "<p><strong>No</strong></p>"), action).toMatch(/3 characters or more/);
      expect(reasonProblem(action, "Waiting for the vendor"), action).toBeNull();
    }
  });

  it("no other action gained or lost a reason rule", () => {
    const required = TASK_ACTIONS.filter((action) => needsReason(action));
    expect(required).toEqual(["BLOCK", "REOPEN", "REASSIGN"]);
    for (const action of ["START", "UNBLOCK", "COMPLETE", "EDIT", "COMMENT"] as const) expect(reasonProblem(action, ""), action).toBeNull();
  });
});
