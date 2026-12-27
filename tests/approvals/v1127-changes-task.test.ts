import { describe, expect, it } from "vitest";
import { decide, startInstance } from "@/server/engine/engine";
import { messagesForEvents } from "@/server/approvals/messages";
import { describeEvent } from "@/server/approvals/timeline";
import { closingNote, changesTaskLink, CHANGES_TASK_KEY } from "@/server/approvals/changes-task";
import { defaultRespondByLocal, parseIndiaLocal, respondByFromDay, respondByProblem, toIndiaLocal, RESPOND_BY_TIME } from "@/server/approvals/respond-by";
import type { EngineEvent } from "@/server/engine/types";
import type { TimelineEvent } from "@/lib/db/repositories/approvals.repository";
import type { WorkingCalendar } from "@/server/workflows/calendar";
import { approval, chain, ctx, makeDirectory, user } from "../helpers/engine-fixtures";

// v1.127.0 (D-765..D-769): the requester's "Make changes" task and the
// respond-by date and time an approver gives with "Ask for changes". Pure parts:
// the respond-by rules, the engine keeping it, the message and timeline text,
// how the task closes, and the task's link key.
const MON_SAT = new Set(["MON", "TUE", "WED", "THU", "FRI", "SAT"]) as WorkingCalendar["workingDays"];
const calendar = { workingDays: MON_SAT, holidays: new Set<string>() } as WorkingCalendar;

describe("respond-by", () => {
  it("defaults to N working days at the end of the office day (6:00 pm India), skipping Sundays and holidays", () => {
    // Friday 25 Dec 2026, 10:00 India → 2 working days → Monday 28 Dec (Sunday skipped).
    const friday = parseIndiaLocal("2026-12-25T10:00")!;
    expect(RESPOND_BY_TIME).toBe("18:00");
    expect(defaultRespondByLocal(friday, 2, calendar)).toBe("2026-12-28T18:00");
    const withHoliday = { ...calendar, holidays: new Set(["2026-12-28"]) } as WorkingCalendar;
    expect(defaultRespondByLocal(friday, 2, withHoliday)).toBe("2026-12-29T18:00");
    expect(respondByFromDay("2026-12-29")).toBe("2026-12-29T18:00");
  });
  it("India date + time ↔ the moment, and impossible values are refused", () => {
    const at = parseIndiaLocal("2026-12-29T18:00")!;
    expect(at.toISOString()).toBe("2026-12-29T12:30:00.000Z");
    expect(toIndiaLocal(at)).toBe("2026-12-29T18:00");
    expect(parseIndiaLocal("2026-02-30T10:00")).toBeNull();
    expect(parseIndiaLocal("2026-12-29T24:00")).toBeNull();
    expect(parseIndiaLocal("")).toBeNull();
  });
  it("must be given, in the future and within a year", () => {
    const now = parseIndiaLocal("2026-12-27T12:00")!;
    expect(respondByProblem(null, now)).toMatch(/Choose the date and time/);
    expect(respondByProblem(parseIndiaLocal("2026-12-27T11:59"), now)).toMatch(/future/);
    expect(respondByProblem(now, now)).toMatch(/future/);
    expect(respondByProblem(parseIndiaLocal("2028-01-01T10:00"), now)).toMatch(/within a year/);
    expect(respondByProblem(parseIndiaLocal("2026-12-29T18:00"), now)).toBeNull();
  });
});

describe("the engine keeps the respond-by with the send-back", () => {
  const directory = makeDirectory();
  const definition = chain(approval("ed", [user(7)]));
  it("on the state and the CHANGES_REQUESTED event; the default is marked", () => {
    const { state } = startInstance(definition, ctx(), directory);
    const task = state.tasks[0]!;
    const chosen = decide(definition, state, { taskId: task.id, actorId: 7, decision: "REQUEST_CHANGES", comment: "Attach the quote", respondBy: "2026-12-29T12:30:00.000Z" }, ctx(), directory);
    expect(chosen.state.changesRequested).toMatchObject({ by: 7, respondBy: "2026-12-29T12:30:00.000Z" });
    expect(chosen.state.changesRequested!.respondByDefault).toBeUndefined();
    expect(chosen.events.find((event) => event.type === "CHANGES_REQUESTED")).toMatchObject({ respondBy: "2026-12-29T12:30:00.000Z" });
    const fallback = decide(definition, state, { taskId: task.id, actorId: 7, decision: "REQUEST_CHANGES", comment: "Attach the quote", respondBy: "2026-12-29T12:30:00.000Z", respondByDefault: true }, ctx(), directory);
    expect(fallback.state.changesRequested!.respondByDefault).toBe(true);
    expect(fallback.events.find((event) => event.type === "CHANGES_REQUESTED")).toMatchObject({ respondByDefault: true });
  });
  it("an approval ignores it", () => {
    const { state } = startInstance(definition, ctx(), directory);
    const approved = decide(definition, state, { taskId: state.tasks[0]!.id, actorId: 7, decision: "APPROVE", respondBy: "2026-12-29T12:30:00.000Z" }, ctx(), directory);
    expect(approved.state.changesRequested).toBeUndefined();
  });
});

describe("one message, with the respond-by and the task", () => {
  const request = { id: 7, requestNo: "PUR-2026-000007", title: "Crane motor", requesterId: 1, requesterName: "Asha" };
  const event: EngineEvent = { type: "CHANGES_REQUESTED", nodeId: "ed", actorId: 7, comment: "Attach the quote", respondBy: "2026-12-29T12:30:00.000Z" };
  it("email, in-app and WhatsApp carry the respond-by and the task link; no separate task message", () => {
    const out = messagesForEvents([event], request, { baseUrl: "https://cms.example/", adminIds: [], changesTask: { id: 55, taskNo: "TSK-2026-000055" } });
    expect(out).toHaveLength(1);
    const message = out[0]!;
    expect(message.eventType).toBe("CHANGES_REQUESTED");
    expect(message.userId).toBe(1);
    expect(message.message).toContain("Respond by 29 Dec 2026, 6:00 pm");
    expect(message.message).toContain("TSK-2026-000055: https://cms.example/users/tasks/55");
    expect(message.email!.text).toContain("Respond by: 29 Dec 2026, 6:00 pm");
    expect(message.email!.text).toContain("https://cms.example/users/tasks/55");
    expect(message.whatsappVariables!.reason).toBe("Attach the quote · Respond by 29 Dec 2026, 6:00 pm · Task TSK-2026-000055: https://cms.example/users/tasks/55");
    expect(message.whatsappVariables!.link).toBe("https://cms.example/users/requests/7");
  });
  it("without a task (switch off) and from before v1.127.0 (no respond-by): as before", () => {
    const old: EngineEvent = { type: "CHANGES_REQUESTED", nodeId: "ed", actorId: 7, comment: "Attach the quote" };
    const out = messagesForEvents([old], request, { baseUrl: "https://cms.example", adminIds: [] });
    expect(out[0]!.message).toBe("Changes needed: PUR-2026-000007 · Crane motor. Attach the quote");
    expect(out[0]!.whatsappVariables!.reason).toBe("Attach the quote");
  });
});

describe("the timeline line", () => {
  const row = (payload: EngineEvent): TimelineEvent => payload as unknown as TimelineEvent;
  const nameOf = () => "Ravi";
  it("says when to respond by, and that it was the default where no date could be given", () => {
    expect(describeEvent(row({ type: "CHANGES_REQUESTED", nodeId: "ed", actorId: 7, comment: "Attach the quote", respondBy: "2026-12-29T12:30:00.000Z" }), (id) => id, nameOf)).toBe(
      "Ravi asked for changes: Attach the quote (respond by 29 Dec 2026, 6:00 pm)",
    );
    expect(describeEvent(row({ type: "CHANGES_REQUESTED", nodeId: "ed", actorId: 7, comment: "Attach the quote", respondBy: "2026-12-29T12:30:00.000Z", respondByDefault: true }), (id) => id, nameOf)).toContain(
      "the default: no date could be chosen there",
    );
  });
});

describe("how the task closes", () => {
  const base = { requestNo: "PUR-2026-000007", status: "IN_PROGRESS", deleted: false, requesterId: 1 };
  it("resubmitted by the requester: Done", () => {
    expect(closingNote({ ...base, events: [{ type: "RESUBMITTED", round: 2, restartNodeId: "ed", changesAskedBy: 7 }] })).toEqual({ done: true, note: "Closed: changes resubmitted on PUR-2026-000007" });
  });
  it("withdrawn, cancelled, deleted, by Super Admin, or anything else: cancelled with why", () => {
    expect(closingNote({ ...base, status: "CANCELLED", events: [{ type: "WITHDRAWN", actorId: 1, closedTaskIds: [], approverIds: [] }] })).toEqual({ done: false, note: "Cancelled: PUR-2026-000007 was withdrawn" });
    expect(closingNote({ ...base, status: "CANCELLED", deleted: true, events: [] }).note).toBe("Cancelled: PUR-2026-000007 was deleted");
    const forced = closingNote({
      ...base,
      status: "APPROVED",
      events: [{ type: "SUPER_ADMIN_OVERRIDE", actorId: 50, action: "FORCE_STATUS", reason: "Agreed by phone", summary: "set the status to Approved", notifyIds: [] }, { type: "INSTANCE_APPROVED" }],
    });
    expect(forced).toEqual({ done: false, note: "Cancelled: Super Admin set the status to Approved on PUR-2026-000007 (Agreed by phone). No changes are needed from you now." });
    expect(closingNote({ ...base, status: "REJECTED", events: [] }).note).toBe("Cancelled: PUR-2026-000007 is no longer waiting for your changes (it is rejected)");
  });
});

describe("the task's link", () => {
  it("reads only a complete link", () => {
    expect(changesTaskLink({ [CHANGES_TASK_KEY]: { requestId: 7, round: 1, at: "2026-12-27T06:30:00.000Z" } })).toEqual({ requestId: 7, round: 1, at: "2026-12-27T06:30:00.000Z" });
    expect(changesTaskLink({ [CHANGES_TASK_KEY]: { requestId: 7 } })).toBeNull();
    expect(changesTaskLink({})).toBeNull();
    expect(changesTaskLink(null)).toBeNull();
  });
});
