import type { EngineEvent } from "@/server/engine/types";
import { previewText } from "@/lib/richtext/text";
import { formatDateTime } from "@/lib/format/date";
import type { NotifyInput } from "@/server/notifications/notify";

// Which engine events tell whom what (N-06 onwards). Pure and unit-tested.
// Email and in-app work now; WhatsApp uses the templates in
// server/notifications/templates.ts once each is approved and switched on
// (Q-013), filled from whatsappVariables by key.
export interface RequestSummary {
  id: number;
  requestNo: string;
  title: string;
  requesterId: number;
  requesterName: string;
}

export function requestLink(baseUrl: string, requestId: number): string {
  return `${baseUrl.replace(/\/$/, "")}/users/requests/${requestId}`;
}

export function messagesForEvents(
  events: readonly EngineEvent[],
  request: RequestSummary,
  context: {
    baseUrl: string;
    adminIds: readonly number[];
    labelOf?: (nodeId: string) => string;
    // D-097: a work step's task is "to do", not "to approve".
    isWorkStep?: (nodeId: string) => boolean;
    // v1.6.1: people following the request; told how it ends or comes back.
    collaboratorIds?: readonly number[];
    // v1.127.0 (D-765): the requester's "Make changes" task made in this change
    // (its link goes in the changes-requested message; no separate "task" message).
    changesTask?: { id: number; taskNo: string } | null;
  },
): NotifyInput[] {
  const link = requestLink(context.baseUrl, request.id);
  const ref = `${request.requestNo} · ${request.title}`;
  const out: NotifyInput[] = [];
  const vars = (extra: Record<string, string> = {}) => ({ request_no: request.requestNo, title: request.title, link, ...extra });
  const labelOf = (nodeId: string) => context.labelOf?.(nodeId) ?? nodeId;
  // v1.121.0 (D-717): after a Super Admin rollback / undo, an approver asked
  // again whose own decision was rolled back gets one message saying both.
  const created = events.filter((event): event is Extract<EngineEvent, { type: "TASK_CREATED" }> => event.type === "TASK_CREATED");
  const toldAlready = new Set<string>();
  const askAgain = (userId: number, why: string, reason: string, taskId: string) => {
    toldAlready.add(taskId);
    const node = created.find((event) => event.taskId === taskId)?.nodeId;
    const work = node !== undefined && context.isWorkStep?.(node);
    out.push({
      eventType: work ? "TASK_ASSIGNED" : "APPROVAL_NEEDED",
      userId,
      title: work ? "Task for you again" : "Approval needed again",
      message: `${why}: ${ref}. Reason: ${reason}. It is waiting for you again.`,
      deepLink: link,
      email: {
        subject: `${work ? "Task for you" : "Approval needed"} again: ${request.requestNo}`,
        text: `${why}, so your earlier decision there no longer counts (it stays on record). It is waiting for your ${work ? "work" : "decision"} again.\n\n${ref}\nReason: ${reason}\n\nOpen it here (sign-in required): ${link}`,
      },
      whatsappVariables: work ? vars({ step: labelOf(node), requester_name: request.requesterName }) : vars({ requester_name: request.requesterName }),
    });
  };
  const notNow = (userId: number, step: string, text: string, reason: string) =>
    out.push({
      eventType: "APPROVAL_ROLLED_BACK",
      userId,
      title: "Approval rolled back",
      message: `${text}: ${ref}. Reason: ${reason}`,
      deepLink: link,
      email: { subject: `Rolled back: ${request.requestNo}`, text: `${text}. You will be asked again if it reaches you.\n\n${ref}\nReason: ${reason}\n\n${link}` },
      whatsappVariables: vars({ step, reason }),
    });

  const bySuperAdmin = (action: string) => events.some((event) => event.type === "SUPER_ADMIN_OVERRIDE" && event.action === action);

  for (const event of events) {
    switch (event.type) {
      case "TASK_CREATED":
        if (toldAlready.has(event.taskId)) break;
        if (context.isWorkStep?.(event.nodeId)) {
          const step = context.labelOf?.(event.nodeId) ?? event.nodeId;
          out.push({
            eventType: "TASK_ASSIGNED",
            userId: event.approverId,
            title: "Task for you",
            message: `${step}: ${ref}`,
            deepLink: link,
            email: {
              subject: `Task for you: ${request.requestNo}`,
              text: `There is work for you on this request: ${step}.\n\n${ref}\n\nOpen it, do the work, then mark it done (sign-in required): ${link}`,
            },
            whatsappVariables: vars({ step, requester_name: request.requesterName }),
          });
          break;
        }
        out.push({
          eventType: "APPROVAL_NEEDED",
          userId: event.approverId,
          title: "Approval needed",
          message: `${request.requesterName} needs your approval: ${ref}`,
          deepLink: link,
          email: {
            subject: `Approval needed: ${request.requestNo}`,
            text: `${request.requesterName} needs your approval.\n\n${ref}\n\nOpen it here (sign-in required): ${link}`,
          },
          whatsappVariables: vars({ requester_name: request.requesterName }),
        });
        break;
      case "WITHDRAWN":
        for (const approverId of event.approverIds) {
          out.push({
            eventType: "REQUEST_WITHDRAWN",
            userId: approverId,
            title: "Request withdrawn",
            message: `No longer needed: ${ref} was withdrawn by ${request.requesterName}.`,
            deepLink: link,
            email: { subject: `Withdrawn: ${request.requestNo}`, text: `${request.requesterName} withdrew this request, so your approval is no longer needed.\n\n${ref}${event.reason ? `\nReason: ${event.reason}` : ""}\n\n${link}` },
            whatsappVariables: vars({ requester_name: request.requesterName }),
          });
        }
        break;
      case "REOPENED":
        out.push({
          eventType: "REQUEST_REOPENED",
          userId: request.requesterId,
          title: "Request reopened",
          message: `Reopened for approval again: ${ref}. Reason: ${event.reason}`,
          deepLink: link,
          email: { subject: `Reopened: ${request.requestNo}`, text: `Your approved request was reopened and goes through approval again.\n\n${ref}\nReason: ${event.reason}\n\n${link}` },
          whatsappVariables: vars({ reason: event.reason }),
        });
        break;
      // v1.94.0 (D-457): a Super Admin change; the requester and the people
      // involved hear what changed and why (the event names them).
      case "SUPER_ADMIN_OVERRIDE":
        // v1.121.0: a rollback / undo tells people through its own event below.
        // v1.125.0 (D-749): a restore is a rollback and is told the same way.
        if (event.action === "ROLLBACK_TO_STEP" || event.action === "UNDO_DECISION" || event.action === "RESTORE_TO_PROGRESS") break;
        for (const userId of new Set([request.requesterId, ...event.notifyIds])) {
          if (userId === event.actorId) continue;
          out.push({
            eventType: "REQUEST_DETAILS_CHANGED",
            userId,
            title: "Changed by Super Admin",
            message: `${ref}: ${event.summary}. Reason: ${event.reason}`,
            deepLink: link,
            email: { subject: `Changed by Super Admin: ${request.requestNo}`, text: `Super Admin changed this request: ${event.summary}.

${ref}
Reason: ${event.reason}

${link}` },
            whatsappVariables: vars({ reason: event.reason }),
          });
        }
        break;
      // v1.121.0 (D-717): rolled back to a step by Super Admin. The requester;
      // approvers whose decision no longer counts (asked again now, or later
      // when it reaches them); approvers whose pending approval was withdrawn
      // and who aren't asked again now. Those asked again otherwise get the
      // usual "Approval needed" from TASK_CREATED.
      case "ROLLED_BACK": {
        const step = labelOf(event.nodeId);
        if (request.requesterId !== event.actorId) {
          out.push({
            eventType: "REQUEST_ROLLED_BACK",
            userId: request.requesterId,
            title: "Request rolled back",
            message: `Your request ${request.requestNo} was rolled back to "${step}" by Super Admin. Reason: ${event.reason}`,
            deepLink: link,
            email: { subject: `Rolled back: ${request.requestNo}`, text: `Your request was rolled back to "${step}" by Super Admin (round ${event.round}). The approvals from that step on are asked again; earlier decisions stay on its history.\n\n${ref}\nReason: ${event.reason}\n\n${link}` },
            whatsappVariables: vars({ step, reason: event.reason }),
          });
        }
        const told = new Set<number>([request.requesterId, event.actorId]);
        for (const userId of event.rolledBackApproverIds) {
          if (told.has(userId)) continue;
          told.add(userId);
          const again = created.find((item) => item.approverId === userId && !toldAlready.has(item.taskId));
          if (again) askAgain(userId, `Super Admin rolled ${request.requestNo} back to "${step}"`, event.reason, again.taskId);
          else notNow(userId, step, `Super Admin rolled ${request.requestNo} back to "${step}", so your earlier decision on it no longer counts (it stays on record)`, event.reason);
        }
        for (const userId of event.withdrawnApproverIds) {
          if (told.has(userId) || created.some((item) => item.approverId === userId)) continue;
          told.add(userId);
          notNow(userId, step, `Super Admin rolled ${request.requestNo} back to "${step}", so it no longer waits for you for now`, event.reason);
        }
        break;
      }
      // v1.121.0 (D-717): the last decision undone by Super Admin. The
      // requester; the approver, asked again in one message; approvers whose
      // pending approval it withdrew (they aren't asked again now).
      case "DECISION_UNDONE": {
        const step = labelOf(event.nodeId);
        const verb = event.decision === "APPROVE" ? "approval" : event.decision === "REJECT" ? "rejection" : "request for changes";
        if (request.requesterId !== event.actorId) {
          out.push({
            eventType: "REQUEST_ROLLED_BACK",
            userId: request.requesterId,
            title: "Request rolled back",
            message: `Super Admin undid the ${verb} at "${step}" on your request ${request.requestNo}; it is decided again there. Reason: ${event.reason}`,
            deepLink: link,
            email: { subject: `Rolled back: ${request.requestNo}`, text: `Super Admin undid the ${verb} at "${step}" on your request, so it is waiting at that step again. The earlier decision stays on its history.\n\n${ref}\nReason: ${event.reason}\n\n${link}` },
            whatsappVariables: vars({ step, reason: event.reason }),
          });
        }
        const told = new Set<number>([request.requesterId, event.actorId]);
        if (event.newTaskId && !told.has(event.approverId)) {
          told.add(event.approverId);
          askAgain(event.approverId, `Super Admin undid your ${verb} at "${step}"`, event.reason, event.newTaskId);
        }
        if (event.decidedBy !== event.approverId && !told.has(event.decidedBy)) {
          told.add(event.decidedBy);
          notNow(event.decidedBy, step, `Super Admin undid the ${verb} you gave on behalf of someone at "${step}"`, event.reason);
        }
        for (const userId of event.withdrawnApproverIds) {
          if (told.has(userId) || created.some((item) => item.approverId === userId)) continue;
          told.add(userId);
          notNow(userId, step, `Super Admin undid a decision on ${request.requestNo}, so it no longer waits for you for now`, event.reason);
        }
        break;
      }
      // v1.94.0 (D-458): raised for the requester by Super Admin.
      case "CREATED_ON_BEHALF":
        out.push({
          eventType: "REQUEST_DETAILS_CHANGED",
          userId: event.onBehalfOf,
          title: "Raised on your behalf",
          message: `Super Admin raised ${ref} on your behalf. You are its requester.`,
          deepLink: link,
          email: { subject: `Raised on your behalf: ${request.requestNo}`, text: `Super Admin raised this request on your behalf. You are its requester; it goes through the usual approvals.

${ref}

${link}` },
          whatsappVariables: vars(),
        });
        break;
      case "TASK_REASSIGNED":
        out.push({
          eventType: "APPROVAL_NEEDED",
          userId: event.toId,
          title: "Approval handed to you",
          message: `An approval was handed over to you: ${ref}`,
          deepLink: link,
          email: {
            subject: `Approval needed: ${request.requestNo}`,
            text: event.byApprover
              ? `An approver passed this approval to you${event.reason ? ` (${event.reason})` : ""}.\n\n${ref}\n\nOpen it here (sign-in required): ${link}`
              : `An approval was handed over to you (the previous approver is no longer available).\n\n${ref}\n\nOpen it here (sign-in required): ${link}`,
          },
          whatsappVariables: vars({ requester_name: request.requesterName }),
        });
        break;
      case "RECALLED":
        for (const approverId of event.approverIds) {
          out.push({
            eventType: "REQUEST_RECALLED",
            userId: approverId,
            title: "Request recalled",
            message: `Not needed for now: ${request.requesterName} recalled ${ref} to change it. ${event.reason}`,
            deepLink: link,
            email: { subject: `Recalled: ${request.requestNo}`, text: `${request.requesterName} recalled this request to change it, so your approval isn't needed for now. You'll be asked again if it comes back to you.\n\n${ref}\nReason: ${event.reason}\n\n${link}` },
            whatsappVariables: null,
          });
        }
        break;
      case "DETAILS_CHANGED": {
        // v1.59.0 (D-357): the requester and everyone who already approved are told what changed and why.
        const what = [event.fieldLabels.length ? `changed ${event.fieldLabels.join(", ")}` : "", event.levelsChanged ? "changed the levels to come" : ""].filter(Boolean).join(" and ");
        const step = context.labelOf?.(event.nodeId) ?? event.nodeId;
        for (const userId of [request.requesterId, ...event.earlierApproverIds]) {
          out.push({
            eventType: "REQUEST_DETAILS_CHANGED",
            userId,
            title: "Request details changed",
            message: `The approver at "${step}" ${what}: ${ref}. Reason: ${event.reason}`,
            deepLink: link,
            email: {
              subject: `Details changed: ${request.requestNo}`,
              text: `The approver at "${step}" ${what}.

${ref}
Reason: ${event.reason}

See what changed (sign-in required): ${link}`,
            },
            whatsappVariables: null,
          });
        }
        break;
      }
      case "INFO_REQUESTED":
        out.push({
          eventType: "INFORMATION_REQUESTED",
          userId: request.requesterId,
          title: "A question about your request",
          message: `An approver asked about ${ref}: ${event.question}`,
          deepLink: link,
          email: { subject: `Question about ${request.requestNo}`, text: `An approver needs more information before deciding.\n\n${ref}\nQuestion: ${event.question}\n\nAnswer it here (sign-in required): ${link}` },
          whatsappVariables: null,
        });
        break;
      case "INFO_ANSWERED":
        out.push({
          eventType: "INFORMATION_ANSWERED",
          userId: event.askedBy,
          title: "Your question was answered",
          message: `${request.requesterName} answered about ${ref}: ${previewText(event.answer, 140)}`,
          deepLink: link,
          email: { subject: `Answered: ${request.requestNo}`, text: `${request.requesterName} answered your question. The request is waiting for your decision again.\n\n${ref}\nAnswer: ${event.answer}\n\n${link}` },
          whatsappVariables: null,
        });
        break;
      case "INSTANCE_APPROVED":
        out.push({
          eventType: "REQUEST_APPROVED",
          userId: request.requesterId,
          title: "Request approved",
          message: `Fully approved: ${ref}`,
          deepLink: link,
          email: { subject: `Approved: ${request.requestNo}`, text: `Your request is fully approved.\n\n${ref}\n\n${link}` },
          whatsappVariables: vars(),
        });
        break;
      case "INSTANCE_REJECTED":
        out.push({
          eventType: "REQUEST_REJECTED",
          userId: request.requesterId,
          title: "Request rejected",
          message: `Rejected: ${ref}. Reason: ${event.comment}`,
          deepLink: link,
          email: { subject: `Rejected: ${request.requestNo}`, text: `Your request was rejected.\n\n${ref}\nReason: ${event.comment}\n\n${link}` },
          whatsappVariables: vars({ reason: event.comment }),
        });
        break;
      case "CHANGES_REQUESTED": {
        // v1.127.0 (D-766, D-769): the respond-by date and time, and the requester's task (same message, no second one).
        const by = event.respondBy ? formatDateTime(event.respondBy) : null;
        const task = context.changesTask ? { no: context.changesTask.taskNo, link: `${context.baseUrl.replace(/\/$/, "")}/users/tasks/${context.changesTask.id}` } : null;
        out.push({
          eventType: "CHANGES_REQUESTED",
          userId: request.requesterId,
          title: "Changes requested",
          message: `Changes needed: ${ref}. ${event.comment}${by ? ` Respond by ${by}.` : ""}${task ? ` Your task ${task.no}: ${task.link}` : ""}`,
          deepLink: link,
          email: {
            subject: `Changes needed: ${request.requestNo}`,
            text: `An approver asked for changes before approving.\n\n${ref}\nWhat to change: ${event.comment}${by ? `\nRespond by: ${by}` : ""}\n\nUpdate and resubmit it here: ${link}${task ? `\n\nA task is on your list for this: ${task.no}. You can make the changes and resubmit from the task too: ${task.link}` : ""}`,
          },
          whatsappVariables: vars({ reason: `${event.comment}${by ? ` · Respond by ${by}` : ""}${task ? ` · Task ${task.no}: ${task.link}` : ""}` }),
        });
        break;
      }
      case "PUT_ON_HOLD":
        // v1.125.0 (D-748): Super Admin's hold is told once, as "Changed by Super Admin".
        if (bySuperAdmin("HOLD")) break;
        out.push({
          eventType: "REQUEST_ON_HOLD",
          userId: request.requesterId,
          title: "Request on hold",
          message: `On hold: ${ref}${event.reason ? `. ${event.reason}` : ""}`,
          deepLink: link,
          email: { subject: `On hold: ${request.requestNo}`, text: `An approver put your request on hold.\n\n${ref}${event.reason ? `\nReason: ${event.reason}` : ""}\n\n${link}` },
          whatsappVariables: vars({ reason: event.reason ?? "" }),
        });
        break;
      case "WORK_ASSIGNED": {
        // D-273: background work: a task for each person (Task Management);
        // the request doesn't wait for it.
        for (const userId of event.userIds) {
          out.push({
            eventType: "WORK_TASK_ASSIGNED",
            userId,
            title: "Task for you",
            message: `${event.label}: ${ref}. It's in your My Tasks.`,
            deepLink: link,
            email: {
              subject: `Task for you: ${request.requestNo}`,
              text: `You've been given a task from a request: ${event.label}.

${ref}

It's in My Tasks; tick it done there when it's finished. The request doesn't wait for it.

${link}`,
            },
            whatsappVariables: vars({ step: event.label, note: "" }),
          });
        }
        break;
      }
      case "NOTIFIED": {
        const step = context.labelOf?.(event.nodeId) ?? event.nodeId;
        for (const userId of event.userIds) {
          out.push({
            eventType: "REQUEST_FYI",
            userId,
            title: "For your information",
            message: `${step}: ${ref}${event.note ? `. ${event.note}` : ""}`,
            deepLink: link,
            email: {
              subject: `FYI: ${request.requestNo}`,
              text: `For your information (nothing to do): ${step}.\n\n${ref}${event.note ? `\n${event.note}` : ""}\n\n${link}`,
            },
            whatsappVariables: vars({ step, note: event.note ?? "" }),
          });
        }
        break;
      }
      case "RESUMED": {
        if (bySuperAdmin("RESUME")) break;
        const told = new Set<number>([request.requesterId, ...(event.pendingApproverIds ?? [])]);
        told.delete(event.actorId);
        for (const userId of told) {
          out.push({
            eventType: "REQUEST_RESUMED",
            userId,
            title: "Request resumed",
            message: `Back in progress after a hold: ${ref}`,
            deepLink: link,
            email: { subject: `Resumed: ${request.requestNo}`, text: `This request is no longer on hold and is waiting for approval again.\n\n${ref}\n\n${link}` },
            whatsappVariables: vars(),
          });
        }
        break;
      }
      case "RESUBMITTED":
        // The approvers it now waits for are told by TASK_CREATED; the person
        // who asked for the changes hears that they were made.
        if (event.changesAskedBy && event.changesAskedBy !== request.requesterId) {
          out.push({
            eventType: "REQUEST_RESUBMITTED",
            userId: event.changesAskedBy,
            title: "Changes made",
            // v1.132.0 (D-865): where it went, by the request's Approval resumption behaviour.
            message: `${request.requesterName} made the changes you asked for: ${ref}${event.policy === "BEGINNING" ? ". It restarted from the first approver." : ""}`,
            deepLink: link,
            email: {
              subject: `Resubmitted: ${request.requestNo}`,
              text: `${request.requesterName} made the changes you asked for and resubmitted the request.${event.policy === "BEGINNING" ? " The approval restarted from the first approver; you'll be asked again when it reaches your level." : event.policy === "REQUESTING_STEP" ? " The approval resumed from your step." : ""}\n\n${ref}\n\n${link}`,
            },
            whatsappVariables: vars({ requester_name: request.requesterName }),
          });
        }
        break;
      case "DELETED":
        for (const approverId of event.approverIds) {
          out.push({
            eventType: "REQUEST_WITHDRAWN",
            userId: approverId,
            title: "Request removed",
            message: `No longer needed: ${ref} was removed by IT.`,
            deepLink: null,
            email: { subject: `Removed: ${request.requestNo}`, text: `This request was removed by IT, so your approval is no longer needed.\n\n${ref}\nReason: ${event.reason}` },
            whatsappVariables: vars({ requester_name: request.requesterName }),
          });
        }
        out.push({
          eventType: "REQUEST_DELETED",
          userId: request.requesterId,
          title: "Request removed",
          message: `${ref} was removed by IT. Reason: ${event.reason}`,
          deepLink: null,
          email: { subject: `Removed: ${request.requestNo}`, text: `Your request was removed by IT.\n\n${ref}\nReason: ${event.reason}\n\nAsk IT if you think this is a mistake.` },
          whatsappVariables: vars({ reason: event.reason }),
        });
        break;
      case "BLOCK_RESOLVED": {
        const step = context.labelOf?.(event.nodeId) ?? event.nodeId;
        out.push({
          eventType: "REQUEST_UNBLOCKED",
          userId: request.requesterId,
          title: "Request moving again",
          message: `IT moved ${ref} on at step "${step}".`,
          deepLink: link,
          email: { subject: `Moving again: ${request.requestNo}`, text: `IT fixed the step that was holding up your request ("${step}").\n\n${ref}\nNote from IT: ${event.reason}\n\n${link}` },
          whatsappVariables: vars({ step }),
        });
        break;
      }
      case "NODE_BLOCKED": {
        // Never silently approved: IT must fix the missing approver (G-02).
        const step = context.labelOf?.(event.nodeId) ?? event.nodeId;
        const why = event.reason === "NO_MATCHING_BRANCH" ? "no path matches" : "no eligible approver";
        for (const adminId of context.adminIds) {
          out.push({
            eventType: "REQUEST_BLOCKED",
            userId: adminId,
            title: "Request blocked",
            message: `${ref} is stuck at step "${step}": ${why}.`,
            deepLink: link,
            email: {
              subject: `Blocked: ${request.requestNo}`,
              text: `A request can't move on and needs IT.\n\n${ref}\nStep: ${step}\nReason: ${why}\n\n${link}`,
            },
            whatsappVariables: vars({ step, reason: why }),
          });
        }
        break;
      }
      default:
        break;
    }
  }
  // v1.6.1 collaborators: an FYI when the request ends, is sent back,
  // comes back, or is withdrawn. Never a request to act.
  const followers = (context.collaboratorIds ?? []).filter((id) => id !== request.requesterId);
  if (followers.length) {
    for (const event of events) {
      const what =
        event.type === "INSTANCE_APPROVED" ? "was fully approved"
        : event.type === "INSTANCE_REJECTED" ? `was rejected: ${event.comment}`
        : event.type === "CHANGES_REQUESTED" ? "was sent back to the requester for changes"
        : event.type === "RESUBMITTED" ? "was resubmitted and is with the approvers again"
        : event.type === "WITHDRAWN" ? "was withdrawn by the requester"
        : null;
      if (!what) continue;
      for (const userId of followers) {
        out.push({
          eventType: "COLLABORATOR_UPDATE",
          userId,
          title: "Update on a request you follow",
          message: `${ref} ${what}.`,
          deepLink: link,
          email: { subject: `Update: ${request.requestNo}`, text: `A request you were added to ${what}.\n\n${ref}\nRaised by ${request.requesterName}\n\n${link}` },
          whatsappVariables: null,
        });
      }
    }
  }
  return out;
}
