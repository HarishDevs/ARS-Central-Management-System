import "server-only";
import { listProjectTasks, listStatusUpdates, listSubtasks, listVisibleProjects, projectCounts, projectFor, quickWork } from "@/lib/db/repositories/work.repository";
import { listVisiblePortfolios } from "@/lib/db/repositories/portfolios.repository";
import { listTaskEvents } from "@/lib/db/repositories/tasks.repository";
import { taskBoardContext, loadRegister as loadTaskRegister } from "@/server/analytics/modules/tasks/data";
import type { TaskView } from "@/server/analytics/modules/tasks/spec";
import { workViewer } from "@/server/work/task-access";
import { loadTaskFor } from "@/server/modules/tasks";
import { plainText } from "@/lib/richtext/text";
import { capped, href, ist, istDay, limitOf, linksOf, moduleAccess, periodRaw, refuseUnless, scopeIds, scopeLabel, ToolRefusal, type AiScope, type Link, type WorkspaceContext } from "@/server/ai/workspace/common";

// v1.119.0 (D-695): Tasks, Projects and Portfolios for the All modules chat.
// Task lists are Task Analytics' register (taskBoardContext + loadRegister):
// "mine" = tasks given to the person (the TASKS scope, D-262), "team" = tasks
// given to anyone in their reporting tree (TEAM, D-538). One task opens only
// through loadTaskFor (the task page's own check). Projects and portfolios are
// the lists the Projects pages show (listVisibleProjects, listVisiblePortfolios,
// projectFor), which already include projects of the person's team.
export const TASK_LIST_VIEWS = ["open", "overdue", "due_today", "due_week", "blocked", "no_due", "created", "completed", "cancelled", "reopened", "all"] as const;
const TASK_PERIOD_VIEWS = new Set<string>(["created", "completed", "cancelled", "reopened"]);
const PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"];

export async function tasksList(context: WorkspaceContext, args: Record<string, unknown>): Promise<{ result: unknown; links: Link[] }> {
  refuseUnless(await moduleAccess(context), "tasks");
  const scope: AiScope = args.scope === "team" ? "team" : "mine";
  const view = (TASK_LIST_VIEWS as readonly string[]).includes(String(args.view)) ? (String(args.view) as TaskView) : "open";
  const priority = typeof args.priority === "string" && PRIORITIES.includes(args.priority.toUpperCase()) ? args.priority.toUpperCase() : undefined;
  const wanted = scope === "team" ? "TEAM" : "TASKS";
  const built = await taskBoardContext({ id: context.person.id, roles: context.person.roles }, { scope: wanted, ...periodRaw(args, "30d"), prio: priority, q: typeof args.search === "string" ? args.search.slice(0, 100) : undefined });
  const ids = await scopeIds(context, scope);
  const who = scope === "team" ? `tasks given to ${scopeLabel(scope, ids)}` : "tasks given to the person";
  // "My tasks" exists only for someone who has been given tasks; never let a fallback scope widen it.
  if (built.scope.kind !== wanted) return { result: { scope: who, list: view, ...capped([], 0, "tasks") }, links: [] };
  const page = await loadTaskRegister(built, view, limitOf(args.limit), 1);
  const rows = page.rows.map((row) => ({
    number: row.taskNo,
    title: row.title,
    link: href.task(row.id),
    assignee: row.assignee,
    department: row.department,
    project: row.project,
    priority: row.priority,
    status: row.status,
    created: istDay(row.createdAt),
    due: ist(row.dueAt),
    completed: ist(row.completedAt),
    daysOverdue: row.overdueHours === null ? null : Math.floor(row.overdueHours / 24),
  }));
  return { result: { scope: who, list: view, period: TASK_PERIOD_VIEWS.has(view) ? built.period.label : "now (the period doesn't apply)", ...capped(rows, page.page.total, "tasks") }, links: linksOf(page.rows, (row) => row.taskNo, (row) => href.task(row.id)) };
}

export async function taskDetail(context: WorkspaceContext, args: Record<string, unknown>): Promise<{ result: unknown; links: Link[] }> {
  refuseUnless(await moduleAccess(context), "tasks");
  const number = String(args.number ?? "").trim().toUpperCase().slice(0, 40);
  const notFound = new ToolRefusal(`No task ${number} that this person can see. Say it wasn't found or isn't visible to them; never guess its details.`);
  if (number.length < 3) throw notFound;
  const viewer = await workViewer(context.person);
  const hit = (await quickWork(viewer, number)).tasks.find((task) => task.taskNo.toUpperCase() === number);
  if (!hit) throw notFound;
  const loaded = await loadTaskFor(hit.id, context.person);
  if (!loaded) throw notFound;
  const task = loaded.task;
  const [subtasks, events] = await Promise.all([listSubtasks(task.id), listTaskEvents(task.id)]);
  return {
    result: {
      number: task.taskNo,
      title: task.title,
      link: href.task(task.id),
      type: task.typeName,
      status: task.status,
      priority: task.priority,
      assignee: task.assigneeName,
      createdBy: task.createdByName,
      assignedBy: task.assignedByName,
      due: ist(task.dueAt),
      overdue: Boolean(task.dueAt && task.dueAt.getTime() < Date.now() && ["OPEN", "IN_PROGRESS", "BLOCKED"].includes(task.status)),
      completed: ist(task.completedAt),
      description: task.description ? plainText(task.description).slice(0, 600) : null,
      relatedRequest: task.relatedRequestNo,
      subtasks: subtasks.slice(0, 20).map((item) => ({ number: item.taskNo, title: item.title, status: item.status, assignee: item.assigneeName, due: ist(item.dueAt), link: href.task(item.id) })),
      subtaskCount: subtasks.length,
      recentHistory: events.slice(-10).map((event) => ({ at: ist(event.createdAt), who: event.actorName, what: event.eventType, ...(event.toStatus ? { to: event.toStatus } : {}) })),
    },
    links: [{ label: task.taskNo, href: href.task(task.id) }, ...linksOf(subtasks.slice(0, 20), (item) => item.taskNo, (item) => href.task(item.id))],
  };
}

export async function projectsList(context: WorkspaceContext, args: Record<string, unknown>): Promise<{ result: unknown; links: Link[] }> {
  refuseUnless(await moduleAccess(context), "projects");
  const scope: AiScope = args.scope === "team" ? "team" : "mine";
  const viewer = await workViewer(context.person);
  const q = typeof args.search === "string" ? args.search.slice(0, 80) : undefined;
  const [projects, portfolios] = await Promise.all([listVisibleProjects(viewer, { onlyMine: scope === "mine", q }), listVisiblePortfolios(viewer, { onlyMine: scope === "mine", q, limit: 50 })]);
  const limit = limitOf(args.limit);
  const shown = projects.slice(0, limit);
  return {
    result: {
      scope: scope === "mine" ? "projects the person is a member of" : "every project the person can see (their own, their team's, their department's and organisation-wide ones)",
      projects: capped(
        shown.map((project) => ({ name: project.name, link: href.project(project.id), status: project.currentStatus ?? "no status yet", owner: project.ownerName, department: project.departmentName, openTasks: project.openTasks, doneTasks: project.doneTasks, progressPercent: project.openTasks + project.doneTasks ? Math.round((project.doneTasks / (project.openTasks + project.doneTasks)) * 100) : null })),
        projects.length,
        "projects",
      ),
      portfolios: capped(portfolios.slice(0, 10).map((item) => ({ name: item.name, link: href.portfolio(item.id), status: item.currentStatus ?? "no status yet", owner: item.ownerName, items: item.items })), portfolios.length, "portfolios"),
    },
    links: [...linksOf(shown, (project) => project.name, (project) => href.project(project.id)), ...linksOf(portfolios.slice(0, 10), (item) => item.name, (item) => href.portfolio(item.id))],
  };
}

export async function projectSummary(context: WorkspaceContext, args: Record<string, unknown>): Promise<{ result: unknown; links: Link[] }> {
  refuseUnless(await moduleAccess(context), "projects");
  const viewer = await workViewer(context.person);
  const name = String(args.project ?? "").trim().slice(0, 80);
  const notFound = new ToolRefusal(`No project "${name}" that this person can see. Say so; never guess.`);
  if (!name) throw notFound;
  const candidates = await listVisibleProjects(viewer, { q: name });
  const exact = candidates.find((project) => project.name.toLowerCase() === name.toLowerCase());
  if (!exact && candidates.length > 1) return { result: { ambiguous: true, note: "Several projects match; ask which one.", matches: candidates.slice(0, 10).map((project) => project.name) }, links: [] };
  const pick = exact ?? candidates[0];
  if (!pick) throw notFound;
  const found = await projectFor(pick.id, viewer); // the project page's own gate
  if (!found) throw notFound;
  const [tasks, counts, updates] = await Promise.all([listProjectTasks(pick.id), projectCounts(pick.id), listStatusUpdates(pick.id)]);
  const now = Date.now();
  const open = (status: string) => ["OPEN", "IN_PROGRESS", "BLOCKED"].includes(status);
  const overdue = tasks.filter((task) => open(task.status) && task.dueAt && task.dueAt.getTime() < now);
  const milestones = tasks.filter((task) => task.isMilestone);
  const brief = (task: (typeof tasks)[number]) => ({ number: task.taskNo, title: task.title, status: task.status, assignee: task.assigneeName, due: ist(task.dueAt), link: href.task(task.id) });
  const listed = [...overdue, ...tasks.filter((task) => open(task.status) && !overdue.includes(task))].slice(0, 15);
  const latest = updates[0] as { status?: string; title?: string; createdAt?: Date; authorName?: string } | undefined;
  const p = found.project;
  return {
    result: {
      project: p.name,
      link: href.project(p.id),
      status: p.currentStatus ?? "no status yet",
      owner: p.ownerName,
      department: p.departmentName,
      start: p.startOn,
      due: p.dueOn,
      completed: ist(p.completedAt),
      tasks: { total: tasks.length, open: counts.open, completed: counts.completed, overdue: counts.overdue, progressPercent: counts.open + counts.completed ? Math.round((counts.completed / (counts.open + counts.completed)) * 100) : null },
      milestones: milestones.slice(0, 10).map(brief),
      openTasks: capped(listed.map(brief), tasks.filter((task) => open(task.status)).length, "open tasks (overdue first)"),
      latestStatusUpdate: latest ? { status: latest.status ?? null, title: latest.title ?? null, at: ist(latest.createdAt ?? null), by: latest.authorName ?? null } : null,
      ticketsAndMeetings: "For tickets or meetings about this project, use tickets_list or meetings_list with search set to the project's name.",
    },
    links: [{ label: p.name, href: href.project(p.id) }, ...linksOf([...milestones.slice(0, 10), ...listed], (task) => task.taskNo, (task) => href.task(task.id))],
  };
}
