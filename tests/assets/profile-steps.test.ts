import { describe, expect, it } from "vitest";
import { manualSteps } from "@/features/assets/profile/steps";
import type { LifecycleAction } from "@/server/assets/lifecycle";

// v1.128.0 (WORKER A1): the profile offers only the manual steps the lifecycle allows from the current status.
// The same list as MANUAL_ACTIONS in server/assets/movements.ts (server-only there).
const MANUAL: LifecycleAction[] = ["APPROVE_PURCHASE", "ORDER", "RECEIVE", "SEND_FOR_INSPECTION", "RESERVE", "UNRESERVE", "MARK_DAMAGED", "MARK_MISSING", "FOUND"];

describe("manualSteps", () => {
  it("offers reserve, inspection, damaged and missing from AVAILABLE (never allocate, repair or retire)", () => {
    const actions = manualSteps("AVAILABLE", MANUAL).map((step) => step.action);
    expect(actions.sort()).toEqual(["MARK_DAMAGED", "MARK_MISSING", "RESERVE", "SEND_FOR_INSPECTION"].sort());
  });
  it("follows the purchase pipeline", () => {
    expect(manualSteps("REQUESTED", MANUAL).map((step) => step.action)).toEqual(["APPROVE_PURCHASE"]);
    expect(manualSteps("ORDERED", MANUAL).map((step) => step.action)).toEqual(["RECEIVE"]);
  });
  it("offers only FOUND for a missing asset and nothing for disposed or drafts", () => {
    expect(manualSteps("MISSING", MANUAL).map((step) => step.action)).toEqual(["FOUND"]);
    expect(manualSteps("DISPOSED", MANUAL)).toEqual([]);
    expect(manualSteps("AVAILABLE", MANUAL, true)).toEqual([]);
  });
  it("asks for a note on damaged and missing", () => {
    const steps = manualSteps("ALLOCATED", MANUAL);
    expect(steps.find((step) => step.action === "MARK_MISSING")?.needsNote).toBe(true);
    expect(steps.find((step) => step.action === "SEND_FOR_INSPECTION")?.needsNote).toBe(false);
  });
});
