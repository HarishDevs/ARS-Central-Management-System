import type { WorkflowDefinition } from "@/server/engine/types";

// v1.111.0 (D-648, owner 5 Dec 2026: "if I am not an approver I don't need
// this delegatee field at all"). Does a person going out of office need
// someone to approve for them? Pure (unit-tested); the facts are read by
// loadCoverFacts (approvers.repository).
//
// A person is an approver, and so must name a delegate, when ANY of these hold:
// - their designation is ticked Approver (D-085: the app's own rule for who
//   can be chosen as an approver; active, not break-glass);
// - approvals are waiting for them right now (pending tasks on open requests);
// - they are the HOD of an active department (HOD steps route to them);
// - they are the reporting manager of an active person (manager steps);
// - they are in an active approver group;
// - an approval step of a live route names them: a USER source, a ROLE they
//   hold or a DESIGNATION they have, in the published version of an active
//   predefined approval type or the version an open request runs on.
// Anyone else has nothing to approve: their out-of-office is saved with no
// delegate (the dates, the Work-task move and the away-day warning still apply).
export interface CoverFacts {
  designationApprover: boolean;
  pendingApprovals: number;
  isHod: boolean;
  isReportingManager: boolean;
  inApproverGroup: boolean;
  namedInRoute: boolean;
}

export const NO_COVER_FACTS: CoverFacts = { designationApprover: false, pendingApprovals: 0, isHod: false, isReportingManager: false, inApproverGroup: false, namedInRoute: false };

export function needsCover(facts: CoverFacts): boolean {
  return coverReasons(facts).length > 0;
}

// Why the person counts as an approver (unit-tested).
export function coverReasons(facts: CoverFacts): string[] {
  const reasons: string[] = [];
  if (facts.designationApprover) reasons.push("the designation is ticked Approver");
  if (facts.pendingApprovals > 0) reasons.push(`${facts.pendingApprovals} approval${facts.pendingApprovals === 1 ? " is" : "s are"} waiting`);
  if (facts.isHod) reasons.push("department head");
  if (facts.isReportingManager) reasons.push("people report to them");
  if (facts.inApproverGroup) reasons.push("in an approver group");
  if (facts.namedInRoute) reasons.push("named in an approval step");
  return reasons;
}

// Does any approval step (not a work step or an FYI) of these definitions
// route to this person by name, role or designation?
export function routeNamesPerson(definitions: readonly Pick<WorkflowDefinition, "nodes">[], person: { id: number; roleCodes: readonly string[]; designationId: number | null }): boolean {
  for (const definition of definitions) {
    for (const node of definition.nodes ?? []) {
      if (!("approvers" in node) || node.kind !== "APPROVAL" || node.mode === "WORK") continue;
      for (const source of node.approvers ?? []) {
        if (source.type === "USER" && source.userId === person.id) return true;
        if (source.type === "ROLE" && person.roleCodes.includes(source.roleCode)) return true;
        if (source.type === "DESIGNATION" && person.designationId !== null && source.designationId === person.designationId) return true;
      }
    }
  }
  return false;
}
