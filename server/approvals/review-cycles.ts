import type { TimelineEvent } from "@/lib/db/repositories/approvals.repository";
import { resubmissionLabel, type ResubmitPolicy } from "@/lib/approvals/resumption";

// v1.132.0 (D-864): the request page's "Review cycles" card. Pure and
// unit-tested: which review round each history event belongs to, the
// resubmissions (with "Restarted from the first approver" / "Resumed from …"),
// and every change request with its comment. Nothing is stored for it; it is
// read from the append-only history (a round starts at each event that carries
// a higher round number: a resubmission, a Super Admin rollback, a reopen, an
// approver's change of details).
export interface ReviewRow {
  id: number;
  createdAt: Date;
  payload: TimelineEvent;
}

export interface Resubmission {
  round: number;
  at: Date;
  policy: ResubmitPolicy | null; // null: resubmitted before v1.132.0 (not recorded)
  label: string | null;
}

export interface ChangeRequest {
  round: number;
  at: Date;
  byId: number;
  byName: string;
  stepLabel: string;
  comment: string;
}

export interface ReviewCycles {
  rounds: Map<number, number>; // event row id → round
  resubmissions: Resubmission[];
  changeRequests: ChangeRequest[];
}

// requesterId: after the requester recalled it (they "asked" for the changes), a resume names the step, not a person.
export function reviewCycles(rows: readonly ReviewRow[], nameOf: (userId: number) => string, labelOf: (nodeId: string) => string, requesterId?: number): ReviewCycles {
  const rounds = new Map<number, number>();
  const resubmissions: Resubmission[] = [];
  const changeRequests: ChangeRequest[] = [];
  let round = 1;
  for (const row of rows) {
    const payload = row.payload as TimelineEvent & { round?: unknown };
    if (typeof payload.round === "number" && payload.round > round) round = payload.round;
    rounds.set(row.id, round);
    if (row.payload.type === "RESUBMITTED") {
      const event = row.payload;
      const policy = event.policy ?? null;
      resubmissions.push({
        round: event.round,
        at: row.createdAt,
        policy,
        label: policy === null ? null : resubmissionLabel(policy === "BEGINNING", event.changesAskedBy && event.changesAskedBy !== requesterId ? nameOf(event.changesAskedBy) : `"${labelOf(event.restartNodeId)}"`),
      });
    } else if (row.payload.type === "CHANGES_REQUESTED") {
      const event = row.payload;
      changeRequests.push({ round, at: row.createdAt, byId: event.actorId, byName: nameOf(event.actorId), stepLabel: labelOf(event.nodeId), comment: event.comment });
    }
  }
  return { rounds, resubmissions, changeRequests };
}

// What the requester is told before resubmitting (and the approvers see while it waits).
export function resubmitOutcome(policy: ResubmitPolicy, askedByName: string | null, askedStepLabel: string | null): string {
  return policy === "BEGINNING"
    ? "When it is resubmitted, the approval restarts from the first approver. Every level reviews it again; earlier approvals stay in the history."
    : `When it is resubmitted, the approval resumes from ${askedByName ? `${askedByName}${askedStepLabel ? ` ("${askedStepLabel}")` : ""}` : askedStepLabel ? `"${askedStepLabel}"` : "the approver who asked for changes"}. Levels already approved stay approved and aren't asked again.`;
}
