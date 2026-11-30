import type { WorkTaskItem } from "@/lib/db/repositories/work.repository";
import type { GridTask } from "@/server/work/grid";

// D-220: a task row for the shared table. `canEdit`: the person may change
// its dates and fields from the table (the server checks again).
export function toGridTask(item: WorkTaskItem, meId: number, canEdit: boolean, sectionId: number | null = item.sectionId, position: number = item.position): GridTask {
  const open = ["OPEN", "IN_PROGRESS", "BLOCKED"].includes(item.status);
  return {
    id: item.id,
    taskNo: item.taskNo,
    title: item.title,
    status: item.status,
    priority: item.priority,
    assigneeId: item.assigneeId,
    assigneeName: item.assigneeName,
    assigneeDepartment: item.assigneeDepartment ?? null,
    createdBy: item.createdBy,
    createdByName: item.createdByName,
    assigneeCode: item.assigneeCode ?? null,
    createdByCode: item.createdByCode ?? null,
    dueAt: item.dueAt?.toISOString() ?? null,
    startsOn: item.startsOn,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt?.toISOString() ?? null,
    parentId: item.parentTaskId,
    completedAt: item.completedAt?.toISOString() ?? null,
    lastComment: item.lastComment ? { text: item.lastComment.text, authorName: item.lastComment.authorName, at: item.lastComment.at.toISOString() } : null,
    likes: item.likes,
    comments: item.comments,
    subtasks: item.subtasks,
    isPeriodic: item.isPeriodic,
    isMilestone: item.isMilestone,
    projects: item.projects,
    tags: item.tags.map((tag) => ({ id: tag.id, name: tag.name })),
    followers: item.followers,
    sectionId,
    position,
    // D-222: an ad hoc task's details are its creator's; periodic: editors and the assignee too.
    // D-269: a request's work step follows the request: only its person ticks it, its details aren't edited here.
    canEdit: item.approval?.workStep ? false : item.isPeriodic ? canEdit || item.assigneeId === meId || item.createdBy === meId : item.createdBy === meId,
    canComplete: item.approval?.workStep ? item.assigneeId === meId && open : (canEdit || item.assigneeId === meId) && (open || item.status === "COMPLETED"),
    // v1.96.0 (D-483, owner: the assignee "can also add or delete collaborators for ... tasks assigned to them").
    canCollaborate: canEdit || item.assigneeId === meId || item.createdBy === meId,
    approval: item.approval ?? null,
  };
}
