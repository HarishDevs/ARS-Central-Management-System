import { describe, expect, it } from "vitest";
import { toGridTask } from "@/server/work/grid-rows";
import type { WorkTaskItem } from "@/lib/db/repositories/work.repository";

// v1.96.0 (D-483, owner 30 Nov 2026: the assignee "can also add or delete
// colaborators for ... tasks assigned to them"): the table's Collaborators
// cell opens for the task's assignee and creator and project editors, even on
// an ad hoc task whose details only its creator changes. The server decides.
const item = (over: Partial<WorkTaskItem> = {}) =>
  ({
    id: 1,
    taskNo: "T-1",
    title: "Task",
    status: "OPEN",
    priority: "NORMAL",
    assigneeId: 7,
    assigneeName: "Asha",
    createdBy: 3,
    createdByName: "Ravi",
    dueAt: null,
    startsOn: null,
    createdAt: new Date("2026-11-30T00:00:00Z"),
    updatedAt: null,
    parentTaskId: null,
    completedAt: null,
    lastComment: null,
    likes: 0,
    comments: 0,
    subtasks: 0,
    isPeriodic: false,
    isMilestone: false,
    projects: [],
    tags: [],
    followers: [],
    sectionId: null,
    position: 0,
    ...over,
  }) as unknown as WorkTaskItem;

describe("Collaborators cell rights (D-483)", () => {
  it("the assignee of an ad hoc task: may change collaborators, not the details", () => {
    const row = toGridTask(item(), 7, false);
    expect(row.canEdit).toBe(false);
    expect(row.canCollaborate).toBe(true);
  });
  it("the creator and a project editor may; someone else may not", () => {
    expect(toGridTask(item(), 3, false).canCollaborate).toBe(true);
    expect(toGridTask(item(), 9, true).canCollaborate).toBe(true);
    expect(toGridTask(item(), 9, false).canCollaborate).toBe(false);
  });
});
