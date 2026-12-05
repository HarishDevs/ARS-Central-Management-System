import { describe, expect, it } from "vitest";
import { coverReasons, NO_COVER_FACTS, needsCover, routeNamesPerson } from "@/server/approvals/needs-cover";
import { checkDelegationInput } from "@/server/approvals/collab";
import type { WorkflowDefinition } from "@/server/engine/types";

// v1.111.0 (D-648, owner 5 Dec 2026): "if I am not an approver I don't need
// this delegatee field at all".
describe("who must name a delegate when going out of office (D-648)", () => {
  it("nobody covers for someone with nothing to approve", () => {
    expect(needsCover(NO_COVER_FACTS)).toBe(false);
    expect(coverReasons(NO_COVER_FACTS)).toEqual([]);
  });

  it("any one approver fact is enough", () => {
    const cases: [Partial<typeof NO_COVER_FACTS>, RegExp][] = [
      [{ designationApprover: true }, /ticked Approver/],
      [{ pendingApprovals: 1 }, /1 approval is waiting/],
      [{ pendingApprovals: 3 }, /3 approvals are waiting/],
      [{ isHod: true }, /department head/],
      [{ isReportingManager: true }, /report to them/],
      [{ inApproverGroup: true }, /approver group/],
      [{ namedInRoute: true }, /approval step/],
    ];
    for (const [fact, reason] of cases) {
      const facts = { ...NO_COVER_FACTS, ...fact };
      expect(needsCover(facts), JSON.stringify(fact)).toBe(true);
      expect(coverReasons(facts)).toHaveLength(1);
      expect(coverReasons(facts)[0]).toMatch(reason);
    }
  });
});

describe("a live route names the person (D-648)", () => {
  const route = (approvers: unknown[], extra: Record<string, unknown> = {}): Pick<WorkflowDefinition, "nodes"> =>
    ({ nodes: [{ id: "start", kind: "START", label: "Start" }, { id: "a", kind: "APPROVAL", label: "Check", approvers, completion: { type: "ALL" }, ...extra }, { id: "end", kind: "END", label: "End" }] }) as never;
  const person = { id: 7, roleCodes: ["USER", "FINANCE"], designationId: 3 };

  it("by name, role or designation in an approval step", () => {
    expect(routeNamesPerson([route([{ type: "USER", userId: 7 }])], person)).toBe(true);
    expect(routeNamesPerson([route([{ type: "ROLE", roleCode: "FINANCE" }])], person)).toBe(true);
    expect(routeNamesPerson([route([{ type: "DESIGNATION", designationId: 3 }])], person)).toBe(true);
  });

  it("not when the step names someone else, or is a work step, or there is no route", () => {
    expect(routeNamesPerson([], person)).toBe(false);
    expect(routeNamesPerson([route([{ type: "USER", userId: 8 }]), route([{ type: "ROLE", roleCode: "IT_ADMIN" }])], person)).toBe(false);
    expect(routeNamesPerson([route([{ type: "DESIGNATION", designationId: 4 }])], person)).toBe(false);
    expect(routeNamesPerson([route([{ type: "DESIGNATION", designationId: 3 }])], { ...person, designationId: null })).toBe(false);
    expect(routeNamesPerson([route([{ type: "USER", userId: 7 }], { mode: "WORK" })], person)).toBe(false);
    // Manager / HOD sources are counted from the reporting line and departments, not here.
    expect(routeNamesPerson([route([{ type: "REQUESTER_MANAGER" }, { type: "REQUESTER_DEPARTMENT_HOD" }])], person)).toBe(false);
  });

  it("a definition with no nodes or no approvers is skipped, never a crash", () => {
    expect(routeNamesPerson([{ nodes: undefined } as never, route(undefined as never)], person)).toBe(false);
  });
});

describe("delegation dates with no delegate (D-648)", () => {
  const base = { userId: 5, delegateId: null, startsOn: "2026-12-10", endsOn: "2026-12-12" };
  it("checks the dates the same way; 'your own delegate' can't arise", () => {
    expect(checkDelegationInput(base, "2026-12-05")).toBeNull();
    expect(checkDelegationInput({ ...base, endsOn: "2026-12-09" }, "2026-12-05")).toMatch(/before/);
    expect(checkDelegationInput({ ...base, startsOn: "", endsOn: "" }, "2026-12-05")).toMatch(/both dates/);
  });
});
