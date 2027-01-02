import { plainTextAnywhere } from "@/lib/richtext/text";
import type { TimelineEvent } from "@/lib/db/repositories/approvals.repository";
import { formatDateTime, formatRelative, indiaDay as indiaDayOf } from "@/lib/format/date";

// One plain sentence per timeline event (F-14). Pure and unit-tested.
// Internal bookkeeping events return null and are not shown.
// v1.114.0: a comment, reason or answer written with the full editor shows in
// a timeline line as its words (the line is one sentence; the formatted text
// itself is shown where the comment is).
export function describeEvent(event: TimelineEvent, labelOf: (nodeId: string) => string, nameOf: (userId: number) => string, isWork?: (nodeId: string) => boolean): string | null {
  const line = describeEventText(event, labelOf, nameOf, isWork);
  return line === null ? null : plainTextAnywhere(line).replace(/\s*\n\s*/g, " ");
}

function describeEventText(event: TimelineEvent, labelOf: (nodeId: string) => string, nameOf: (userId: number) => string, isWork?: (nodeId: string) => boolean): string | null {
  switch (event.type) {
    case "SUBMITTED":
      return `Submitted as ${event.requestNo}`;
    case "ATTACHMENTS_ADDED":
      return `${nameOf(event.actorId)} attached ${event.names.join(", ")}`;
    case "ATTACHMENT_DELETED":
      return `${nameOf(event.actorId)} deleted the file ${event.name}`;
    case "TASK_CREATED":
      return `Sent to ${nameOf(event.approverId)} for "${labelOf(event.nodeId)}"`;
    case "TASK_DECIDED": {
      if (event.decision === "REQUEST_CHANGES") return null; // CHANGES_REQUESTED carries the reason
      const verb = event.decision === "APPROVE" ? (isWork?.(event.nodeId) ? "Marked done" : "Approved") : "Rejected";
      const who = event.onBehalfOf ? `${nameOf(event.actorId)} for ${nameOf(event.onBehalfOf)}` : nameOf(event.actorId);
      return `${verb} by ${who} at "${labelOf(event.nodeId)}"`;
    }
    case "NODE_APPROVED":
      return `"${labelOf(event.nodeId)}" complete`;
    case "NODE_SKIPPED":
      return `"${labelOf(event.nodeId)}" skipped (${event.reason === "SKIP_CONDITION" ? "its condition didn't apply" : event.reason === "SKIPPED_BY_IT" ? "by IT" : "nobody to approve"})`;
    case "NODE_BLOCKED":
      return `"${labelOf(event.nodeId)}" is blocked: ${event.reason === "NO_MATCHING_BRANCH" ? "no path matches" : "no eligible approver"}. IT has been told.`;
    case "TASKS_CLOSED":
      return event.status === "NOT_REQUIRED" ? `Other approvers at "${labelOf(event.nodeId)}" no longer needed` : null;
    case "INSTANCE_APPROVED":
      return "Fully approved";
    case "INSTANCE_REJECTED":
      return `Rejected by ${nameOf(event.actorId)}: ${event.comment}`;
    case "CHANGES_REQUESTED":
      // v1.127.0 (D-766): with the respond-by; "the default" where no date could be chosen.
      return `${nameOf(event.actorId)} asked for changes: ${event.comment}${event.respondBy ? ` (respond by ${formatDateTime(event.respondBy)}${event.respondByDefault ? ", the default: no date could be chosen there" : ""})` : ""}`;
    case "PUT_ON_HOLD":
      return `Put on hold by ${nameOf(event.actorId)}${event.reason ? `: ${event.reason}` : ""}`;
    case "RESUMED":
      return `Resumed by ${nameOf(event.actorId)}`;
    case "RESUBMITTED":
      // v1.132.0 (D-864): where it went again, by the request's Approval resumption behaviour.
      return event.policy === "BEGINNING"
        ? `Resubmitted (round ${event.round}): restarted from the first approver`
        : event.policy === "REQUESTING_STEP"
          ? `Resubmitted (round ${event.round}): resumed from "${labelOf(event.restartNodeId)}"; levels already approved stay approved`
          : `Resubmitted (round ${event.round})`;
    case "ROUTE_CHANGED": {
      // DR-09 (owner, 2 Nov 2026): approvers see what the new details changed.
      const quoted = (ids: readonly string[]) => ids.map((id) => `"${labelOf(id)}"`).join(", ");
      const parts = [
        event.added.length ? `now needs ${quoted(event.added)}` : "",
        event.removed.length ? `no longer needs ${quoted(event.removed)}` : "",
        event.approverChanged.length ? `has a new approver for ${quoted(event.approverChanged)}` : "",
      ].filter(Boolean);
      const what = parts.length ? parts.join("; ") : "takes a different path";
      const from = event.fromBeginning ? "it starts again from the beginning" : event.restartNodeIds.length ? `it starts again from ${quoted(event.restartNodeIds)}; earlier approvals stand` : "earlier approvals stand";
      return `Route changed by the new details: it ${what}. ${from.charAt(0).toUpperCase()}${from.slice(1)}.`;
    }
    case "BRANCH_ENDED":
      // DR-01: a branch rejected under a join whose other branches carry on.
      return `"${labelOf(event.nodeId)}" was rejected; the other branches of "${labelOf(event.joinId)}" carry on`;
    case "HUMAN_APPROVAL_ROUTED":
      // DR-02: every level was skipped, so a person still has to approve.
      return event.to === "HOD"
        ? `No level needed an approval, so it was sent to ${event.userIds.map(nameOf).join(", ")} (head of department) to approve`
        : "No level needed an approval and no head of department was found, so IT has been asked to choose who approves";
    case "EXPIRED_REUSED":
      // DR-05: an expired approval amended or followed up, with the reason.
      return `${nameOf(event.actorId)} raised ${event.kind === "AMENDMENT" ? "an amendment" : "a follow-up"} (${event.newRequestNo}) from this expired approval: ${event.reason}`;
    case "TASK_REASSIGNED":
      return event.byApprover
        ? `${nameOf(event.actorId)} passed "${labelOf(event.nodeId)}" to ${nameOf(event.toId)}${event.reason ? `: ${event.reason}` : ""}`
        : `"${labelOf(event.nodeId)}" handed over from ${nameOf(event.fromId)} to ${nameOf(event.toId)} by ${nameOf(event.actorId)}`;
    case "RECALLED":
      return `Recalled by ${nameOf(event.actorId)} to change it: ${event.reason}`;
    case "DETAILS_CHANGED": {
      // v1.59.0 (D-357): an approver changed the details from their step.
      const who = event.onBehalfOf ? `${nameOf(event.actorId)} for ${nameOf(event.onBehalfOf)}` : nameOf(event.actorId);
      const what = [event.fieldLabels.length ? `changed ${event.fieldLabels.join(", ")}` : "", event.levelsChanged ? "changed the levels to come" : ""].filter(Boolean).join(" and ");
      return `${who} ${what} at "${labelOf(event.nodeId)}"${event.fieldLabels.length ? ` (round ${event.round})` : ""}: ${event.reason}`;
    }
    case "INFO_REQUESTED":
      return `${nameOf(event.actorId)} asked a question at "${labelOf(event.nodeId)}": ${event.question}`;
    case "INFO_ANSWERED":
      return `${nameOf(event.actorId)} answered: ${event.answer}`;
    case "CONSULTED":
      return `${nameOf(event.actorId)} asked ${nameOf(event.consulteeId)} for advice: ${event.question}`;
    case "CONSULT_ANSWERED":
      return `${nameOf(event.actorId)} gave advice: ${event.answer}`;
    case "WITHDRAWN":
      return `Withdrawn by ${nameOf(event.actorId)}${event.reason ? `: ${event.reason}` : ""}`;
    case "REOPENED":
      return `Reopened by ${nameOf(event.actorId)} (round ${event.round}): ${event.reason}`;
    case "WORK_ASSIGNED":
      return `"${labelOf(event.nodeId)}": given to ${event.userIds.map(nameOf).join(", ")} as tasks (the request doesn't wait for them)`;
    case "NOTIFIED":
      return event.userIds.length ? `"${labelOf(event.nodeId)}": ${event.userIds.map(nameOf).join(", ")} told for information` : `"${labelOf(event.nodeId)}": nobody to tell`;
    case "BLOCK_RESOLVED": {
      const how =
        event.action === "ASSIGN" ? `given to ${(event.userIds ?? []).map(nameOf).join(", ")}` : event.action === "SKIP" ? "skipped" : event.action === "RETRY" ? "tried again" : "sent down a chosen path";
      return `"${labelOf(event.nodeId)}" ${how} by ${nameOf(event.actorId)}: ${event.reason}`;
    }
    case "DELETED":
      return `Removed by ${nameOf(event.actorId)}: ${event.reason}`;
    case "VERSION_MIGRATED":
      return `Moved from workflow version ${event.fromVersionNo} to version ${event.toVersionNo} by ${nameOf(event.actorId)}`;
    case "COLLABORATORS_ADDED":
      return `${nameOf(event.actorId)} added ${event.userIds.map(nameOf).join(", ")} as collaborator${event.userIds.length === 1 ? "" : "s"}`;
    case "COLLABORATOR_REMOVED":
      return event.userId === event.actorId ? `${nameOf(event.actorId)} stopped following this request` : `${nameOf(event.actorId)} removed ${nameOf(event.userId)} as a collaborator`;
    // v1.94.0 (D-457, D-458): Super Admin's logged overrides and requests raised on someone's behalf.
    case "SUPER_ADMIN_OVERRIDE":
      // v1.121.0: a rollback / undo has its own line (ROLLED_BACK, DECISION_UNDONE).
      // v1.125.0: a restore shows as its ROLLED_BACK line, with the word "restored".
      if (event.action === "ROLLBACK_TO_STEP" || event.action === "UNDO_DECISION") return null;
      return `Changed by Super Admin (${nameOf(event.actorId)}): ${event.summary}. Reason: ${event.reason}`;
    // v1.121.0 (D-718): Super Admin rolled it back to a step / undid the last decision.
    case "ROLLED_BACK":
      return `Rolled back to "${labelOf(event.nodeId)}" by Super Admin (${nameOf(event.actorId)}), round ${event.round}: ${event.reason}. Earlier decisions from that step on are kept, marked rolled back.`;
    case "DECISION_UNDONE": {
      const verb = event.decision === "APPROVE" ? (isWork?.(event.nodeId) ? "mark as done" : "approval") : event.decision === "REJECT" ? "rejection" : "request for changes";
      const who = event.decidedBy !== event.approverId ? `${nameOf(event.decidedBy)} (for ${nameOf(event.approverId)})` : nameOf(event.approverId);
      return `Super Admin (${nameOf(event.actorId)}) undid ${who}'s ${verb} at "${labelOf(event.nodeId)}"; ${nameOf(event.approverId)} decides again (round ${event.round}): ${event.reason}`;
    }
    // v1.124.0 (D-736): the SUPER_ADMIN_OVERRIDE line before it says what was added and why.
    case "STEP_ADDED":
      return null;
    // v1.125.0 (D-743..D-748): the SUPER_ADMIN_OVERRIDE line before each says what changed and why.
    case "STEP_REMOVED":
    case "STEP_RENAMED":
    case "STEP_RULE_CHANGED":
    case "STEP_MOVED":
    case "APPROVER_REMOVED":
      return null;
    case "CREATED_ON_BEHALF":
      return `Created by Super Admin (${nameOf(event.actorId)}) on behalf of ${nameOf(event.onBehalfOf)}`;
    case "BRANCH_TAKEN":
    case "NODE_ACTIVATED":
      return null;
    default:
      return null;
  }
}

// RD-01: what kind of moment each event is, for its icon and colour. The
// words always come from describeEvent; the kind only adds the picture.
export type TimelineKind = "submit" | "file" | "assign" | "approve" | "reject" | "changes" | "step" | "skip" | "block" | "hold" | "resume" | "resubmit" | "handover" | "withdraw" | "done" | "info" | "admin";

export function eventKind(event: TimelineEvent): TimelineKind {
  switch (event.type) {
    case "SUBMITTED":
      return "submit";
    case "ATTACHMENTS_ADDED":
    case "ATTACHMENT_DELETED":
      return "file";
    case "TASK_CREATED":
      return "assign";
    case "TASK_DECIDED":
      return event.decision === "REJECT" ? "reject" : "approve";
    case "NODE_APPROVED":
      return "step";
    case "NODE_SKIPPED":
      return "skip";
    case "NODE_BLOCKED":
      return "block";
    case "INSTANCE_APPROVED":
      return "done";
    case "INSTANCE_REJECTED":
      return "reject";
    case "CHANGES_REQUESTED":
      return "changes";
    case "PUT_ON_HOLD":
      return "hold";
    case "RESUMED":
      return "resume";
    case "RESUBMITTED":
    case "REOPENED":
    case "ROUTE_CHANGED":
      return "resubmit";
    case "BRANCH_ENDED":
      return "reject";
    case "HUMAN_APPROVAL_ROUTED":
      return "assign";
    case "EXPIRED_REUSED":
      return "info";
    case "TASK_REASSIGNED":
      return "handover";
    case "RECALLED":
      return "withdraw";
    case "DETAILS_CHANGED":
      return "resubmit";
    case "INFO_REQUESTED":
      return "hold";
    case "INFO_ANSWERED":
      return "resume";
    case "CONSULTED":
    case "CONSULT_ANSWERED":
      return "info";
    case "WITHDRAWN":
      return "withdraw";
    case "BLOCK_RESOLVED":
    case "DELETED":
    case "VERSION_MIGRATED":
    case "SUPER_ADMIN_OVERRIDE":
    case "ROLLED_BACK":
    case "DECISION_UNDONE":
    case "STEP_ADDED":
    case "STEP_REMOVED":
    case "STEP_RENAMED":
    case "STEP_RULE_CHANGED":
    case "STEP_MOVED":
    case "APPROVER_REMOVED":
      return "admin";
    case "CREATED_ON_BEHALF":
      return "submit";
    case "COLLABORATORS_ADDED":
    case "COLLABORATOR_REMOVED":
      return "info";
    default:
      return "info";
  }
}

// v1.121.0 (D-718): which timeline rows record a decision Super Admin rolled
// back: the TASK_DECIDED rows of those tasks, and the outcome lines written with
// them (same moment: request approved / rejected / sent back, the step done).
// Rows are oldest first. Pure.
export function rolledBackRows(rows: readonly { id: number; createdAt: Date; payload: TimelineEvent }[]): Set<number> {
  const tasks = new Set<string>();
  for (const row of rows) {
    if (row.payload.type === "ROLLED_BACK") row.payload.rolledBackTaskIds.forEach((id) => tasks.add(id));
    else if (row.payload.type === "DECISION_UNDONE") tasks.add(row.payload.taskId);
    // v1.124.0 (D-737): decisions on the waiting step set aside when a step went before it.
    else if (row.payload.type === "STEP_ADDED") row.payload.setAsideTaskIds.forEach((id) => tasks.add(id));
    // v1.125.0 (D-743, D-745): decisions on a waiting step that was removed or moved later.
    else if (row.payload.type === "STEP_REMOVED" || row.payload.type === "STEP_MOVED") row.payload.setAsideTaskIds.forEach((id) => tasks.add(id));
  }
  const marked = new Set<number>();
  if (tasks.size === 0) return marked;
  const moments = new Map<number, Set<string>>();
  for (const row of rows) {
    if (row.payload.type === "TASK_DECIDED" && tasks.has(row.payload.taskId)) {
      marked.add(row.id);
      const at = row.createdAt.getTime();
      moments.set(at, (moments.get(at) ?? new Set()).add(row.payload.nodeId));
    }
  }
  for (const row of rows) {
    const nodes = moments.get(row.createdAt.getTime());
    if (!nodes) continue;
    const event = row.payload;
    if (event.type === "INSTANCE_APPROVED" || event.type === "INSTANCE_REJECTED" || event.type === "CHANGES_REQUESTED" || (event.type === "NODE_APPROVED" && nodes.has(event.nodeId))) marked.add(row.id);
  }
  return marked;
}

// "2 h ago" style, against a given now (pure). v1.89.0 (D-425): the app's one formatter;
// on a page, <RelativeTime> shows it after mount (the server's text is the absolute date).
export function relativeTime(at: Date, now: Date): string {
  return formatRelative(at, now);
}

// The India date a moment falls on, for grouping by day.
export function indiaDay(at: Date): string {
  return indiaDayOf(at);
}
