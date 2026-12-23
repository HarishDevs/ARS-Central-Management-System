import { describe, expect, it } from "vitest";
import { messagesForEvents } from "@/server/approvals/messages";
import { describeEvent, eventKind, rolledBackRows } from "@/server/approvals/timeline";
import type { EngineEvent } from "@/server/engine/types";
import type { TimelineEvent } from "@/lib/db/repositories/approvals.repository";

// v1.121.0 (D-717, D-718): who is told what after a Super Admin rollback /
// undo, and how the timeline shows it.
const request = { id: 7, requestNo: "PUR-2026-000007", title: "Crane motor", requesterId: 1, requesterName: "Asha" };
const context = { baseUrl: "https://x", adminIds: [99], labelOf: (id: string) => ({ s1: "HOD", s2: "Finance", s3: "MD" })[id] ?? id };
const SA = 50;

const rolledBack = (extra: Partial<Extract<EngineEvent, { type: "ROLLED_BACK" }>> = {}): EngineEvent => ({
  type: "ROLLED_BACK",
  actorId: SA,
  reason: "Approved by mistake",
  nodeId: "s2",
  fromStatus: "APPROVED",
  round: 2,
  resetNodeIds: ["s2", "s3"],
  restartNodeIds: [],
  rolledBackTaskIds: ["s2:1:3", "s3:1:4"],
  rolledBackApproverIds: [3, 4],
  withdrawnTaskIds: [],
  withdrawnApproverIds: [],
  ...extra,
});

describe("rollback notifications", () => {
  it("roll back: requester told; the approver asked again gets one message; a later approver is told their decision no longer counts", () => {
    const events: EngineEvent[] = [
      { type: "SUPER_ADMIN_OVERRIDE", actorId: SA, action: "ROLLBACK_TO_STEP", reason: "Approved by mistake", summary: "rolled back", notifyIds: [] } as EngineEvent,
      rolledBack(),
      { type: "TASK_CREATED", taskId: "s2:2:5", nodeId: "s2", approverId: 3 },
    ];
    const messages = messagesForEvents(events, request, context);
    const by = (userId: number) => messages.filter((message) => message.userId === userId);
    expect(by(1)).toHaveLength(1);
    expect(by(1)[0]).toMatchObject({ eventType: "REQUEST_ROLLED_BACK" });
    expect(by(1)[0]!.message).toContain('rolled back to "Finance" by Super Admin. Reason: Approved by mistake');
    expect(by(3)).toHaveLength(1);
    expect(by(3)[0]).toMatchObject({ eventType: "APPROVAL_NEEDED", title: "Approval needed again" });
    expect(by(4)).toHaveLength(1);
    expect(by(4)[0]).toMatchObject({ eventType: "APPROVAL_ROLLED_BACK" });
    expect(by(SA)).toHaveLength(0);
    expect(messages).toHaveLength(3);
  });

  it("roll back of a request in progress: approvers whose pending approval was withdrawn are told, unless asked again", () => {
    const events: EngineEvent[] = [
      rolledBack({ fromStatus: "IN_PROGRESS", nodeId: "s1", resetNodeIds: ["s1", "s2"], rolledBackTaskIds: ["s1:1:1"], rolledBackApproverIds: [2], withdrawnTaskIds: ["s2:1:2", "s2:1:3"], withdrawnApproverIds: [3, 5] }),
      { type: "TASK_CREATED", taskId: "s1:2:6", nodeId: "s1", approverId: 2 },
      { type: "TASK_CREATED", taskId: "s1:2:7", nodeId: "s1", approverId: 5 },
    ];
    const messages = messagesForEvents(events, request, context);
    expect(messages.filter((message) => message.userId === 3).map((message) => message.eventType)).toEqual(["APPROVAL_ROLLED_BACK"]);
    expect(messages.filter((message) => message.userId === 5).map((message) => message.eventType)).toEqual(["APPROVAL_NEEDED"]);
    expect(messages.filter((message) => message.userId === 2).map((message) => message.title)).toEqual(["Approval needed again"]);
  });

  it("undo: requester told; the undone approver asked again in one message; a proxy decider told separately", () => {
    const events: EngineEvent[] = [
      { type: "DECISION_UNDONE", actorId: SA, reason: "Wrong button", nodeId: "s3", taskId: "s3:1:4", approverId: 4, decidedBy: 8, decision: "APPROVE", decidedAt: "2026-12-23T05:00:00.000Z", fromStatus: "APPROVED", round: 1, newTaskId: "s3:1:9", resetNodeIds: [], reopenedNodeIds: ["s3"], withdrawnTaskIds: [], withdrawnApproverIds: [] },
      { type: "TASK_CREATED", taskId: "s3:1:9", nodeId: "s3", approverId: 4 },
    ];
    const messages = messagesForEvents(events, request, context);
    expect(messages.map((message) => [message.userId, message.eventType])).toEqual([
      [1, "REQUEST_ROLLED_BACK"],
      [4, "APPROVAL_NEEDED"],
      [8, "APPROVAL_ROLLED_BACK"],
    ]);
    expect(messages[0]!.message).toContain('undid the approval at "MD"');
    expect(messages[1]!.message).toContain("Super Admin undid your approval");
  });

  it("the WhatsApp variables match the new templates", () => {
    const messages = messagesForEvents([rolledBack()], request, context);
    for (const message of messages) expect(Object.keys(message.whatsappVariables ?? {}).sort()).toEqual(["link", "reason", "request_no", "step", "title"]);
  });
});

describe("rollback on the timeline", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 23, 5, minute));
  const rows: { id: number; createdAt: Date; payload: TimelineEvent }[] = [
    { id: 1, createdAt: at(0), payload: { type: "TASK_DECIDED", taskId: "s1:1:1", nodeId: "s1", decision: "APPROVE", actorId: 2 } as TimelineEvent },
    { id: 2, createdAt: at(0), payload: { type: "NODE_APPROVED", nodeId: "s1" } as TimelineEvent },
    { id: 3, createdAt: at(1), payload: { type: "TASK_DECIDED", taskId: "s2:1:2", nodeId: "s2", decision: "APPROVE", actorId: 3 } as TimelineEvent },
    { id: 4, createdAt: at(1), payload: { type: "NODE_APPROVED", nodeId: "s2" } as TimelineEvent },
    { id: 5, createdAt: at(1), payload: { type: "INSTANCE_APPROVED" } as TimelineEvent },
    { id: 6, createdAt: at(5), payload: rolledBack({ rolledBackTaskIds: ["s2:1:2"], rolledBackApproverIds: [3] }) as TimelineEvent },
  ];

  it("marks the rolled-back decision and what it caused, not the earlier steps", () => {
    expect([...rolledBackRows(rows)].sort()).toEqual([3, 4, 5]);
    expect(rolledBackRows(rows.slice(0, 5)).size).toBe(0);
  });

  it("describes the rollback and the undo as Super Admin entries", () => {
    const names = (id: number) => ({ 50: "IT Admin", 4: "Meena", 8: "Kiran" })[id] ?? `#${id}`;
    const event = rolledBack() as TimelineEvent;
    expect(describeEvent(event, context.labelOf, names)).toBe('Rolled back to "Finance" by Super Admin (IT Admin), round 2: Approved by mistake. Earlier decisions from that step on are kept, marked rolled back.');
    expect(eventKind(event)).toBe("admin");
    const undo = { type: "DECISION_UNDONE", actorId: SA, reason: "Wrong button", nodeId: "s3", taskId: "s3:1:4", approverId: 4, decidedBy: 8, decision: "REJECT", decidedAt: "x", fromStatus: "REJECTED", round: 1, newTaskId: "s3:1:9", resetNodeIds: [], reopenedNodeIds: ["s3"], withdrawnTaskIds: [], withdrawnApproverIds: [] } as TimelineEvent;
    expect(describeEvent(undo, context.labelOf, names)).toBe('Super Admin (IT Admin) undid Kiran (for Meena)\'s rejection at "MD"; Meena decides again (round 1): Wrong button');
    const override = { type: "SUPER_ADMIN_OVERRIDE", actorId: SA, action: "ROLLBACK_TO_STEP", reason: "x", summary: "y", notifyIds: [] } as TimelineEvent;
    expect(describeEvent(override, context.labelOf, names)).toBeNull();
  });
});
