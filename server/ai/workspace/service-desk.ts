import "server-only";
import { listTickets, viewerCategories, type TicketListFilter } from "@/lib/db/repositories/tickets.repository";
import { listCollabTickets } from "@/lib/db/repositories/collaborating.repository";
import { hodDepartmentIds, listActions, listDecisions, listFollowUps, listMeetings, listPoints, type MeetingScope } from "@/lib/db/repositories/meetings.repository";
import { ticketBoardContext, loadRegister as loadTicketRegister } from "@/server/analytics/modules/tickets/data";
import { meetingBoardContext, loadActionRegister, loadMeetingRegister } from "@/server/analytics/modules/meetings/data";
import { loadTicketFor } from "@/server/tickets/service";
import { loadMeetingFor } from "@/server/meetings/service";
import { quickMeetings, quickTickets } from "@/server/search/quick-more";
import { actionState, FOLLOW_UP_LABEL } from "@/server/meetings/rules";
import { isAdminActor } from "@/server/modules/tasks";
import { plainText } from "@/lib/richtext/text";
import { addDays, capped, href, indiaToday, ist, istDay, limitOf, linksOf, moduleAccess, periodRaw, refuseUnless, scopeLabel, teamIds, ToolRefusal, type Link, type WorkspaceContext } from "@/server/ai/workspace/common";

// v1.119.0 (D-695): Tickets and Meetings for the All modules chat.
// Tickets: "mine" (raised by me) and "assigned" (to me) are the Tickets list's
// own scopes (listTickets: one viewer); "team" is Ticket Analytics' register
// over the reporting tree, narrowed to tickets raised by or assigned to someone
// in it (never the organisation-wide view an IT ticket coordinator has).
// One ticket opens only through loadTicketFor (the ticket page's check).
// Meetings: "mine" is the meetings the person is on (the Meetings list with
// their own scope); "team" is Meeting Analytics' TEAM scope (D-538). One
// meeting opens only through loadMeetingFor; its points and MOM follow the
// meeting page's own sharing rule (shown to participants once shared).
const TICKET_VIEWS = ["open", "overdue", "awaiting", "closed", "raised", "completed", "all"] as const;
const TICKET_PRIORITIES = ["URGENT", "HIGH", "IMPORTANT", "ELEVATED", "NORMAL"];

export async function ticketsList(context: WorkspaceContext, args: Record<string, unknown>): Promise<{ result: unknown; links: Link[] }> {
  refuseUnless(await moduleAccess(context), "tickets");
  const view = (TICKET_VIEWS as readonly string[]).includes(String(args.view)) ? String(args.view) : "open";
  const priority = typeof args.priority === "string" && TICKET_PRIORITIES.includes(args.priority.toUpperCase()) ? args.priority.toUpperCase() : undefined;
  const q = typeof args.search === "string" ? args.search.slice(0, 100) : "";
  const limit = limitOf(args.limit);
  const person = context.person;
  if (args.scope === "team") {
    const ids = await teamIds(context);
    const built = await ticketBoardContext({ id: person.id, roles: person.roles }, { scope: "TEAM", ...periodRaw(args, "this_month"), prio: priority, q });
    // The reporting tree only (D-538), never wider.
    const narrowed = { ...built, ticketScope: { all: false as const, peopleIds: ids, viewerId: person.id, categoryIds: [] } };
    const page = await loadTicketRegister(narrowed, view as never, limit);
    const rows = page.rows.map((row) => ({ number: row.ticketNo, title: row.title, link: href.ticket(row.id), category: row.categoryName, form: row.typeName, raisedBy: row.requesterName, department: row.departmentName, assignee: row.assigneeName, priority: row.priority, status: row.status, raised: ist(row.submittedAt), due: ist(row.dueAt) }));
    const periodNote = ["raised", "completed", "closed", "all"].includes(view) ? built.period.label : "now (the period doesn't apply)";
    return { result: { scope: `tickets raised by or assigned to ${scopeLabel("team", ids)}`, list: view, period: periodNote, ...capped(rows, page.page.total, "tickets") }, links: linksOf(page.rows, (row) => row.ticketNo, (row) => href.ticket(row.id)) };
  }
  const named = await viewerCategories(person.id).catch((): number[] => []);
  const viewer = { id: person.id, isAdmin: isAdminActor(person) || named === "ALL", categoryIds: named === "ALL" ? [] : named };
  const status: TicketListFilter["status"] = view === "open" ? "open" : view === "overdue" ? "overdue" : view === "closed" ? "closed" : view === "awaiting" ? "AWAITING_CONFIRMATION" : null;
  const scope = args.scope === "assigned" ? "assigned" : "mine";
  const { items, total } = await listTickets({ scope, categoryId: null, status, q, page: 1, priority: (priority as never) ?? null }, viewer);
  const shown = items.slice(0, limit);
  const rows = shown.map((item) => ({ number: item.ticketNo, title: item.title, link: href.ticket(item.id), category: item.categoryName, form: item.typeName, raisedBy: item.requesterName, assignee: item.assigneeName, priority: item.priority, status: item.status, raised: ist(item.submittedAt), due: ist(item.dueAt), task: item.taskNo ?? null }));
  return { result: { scope: scope === "assigned" ? "tickets assigned to the person" : "tickets the person raised", list: view, ...capped(rows, total, "tickets") }, links: linksOf(shown, (item) => item.ticketNo, (item) => href.ticket(item.id)) };
}

export async function ticketDetail(context: WorkspaceContext, args: Record<string, unknown>): Promise<{ result: unknown; links: Link[] }> {
  refuseUnless(await moduleAccess(context), "tickets");
  const number = String(args.number ?? "").trim().toUpperCase().slice(0, 40);
  const notFound = new ToolRefusal(`No ticket ${number} that this person can see. Say it wasn't found or isn't visible to them; never guess its details.`);
  if (number.length < 3) throw notFound;
  const person = { id: context.person.id, roles: context.person.roles };
  const [quick, collab] = await Promise.all([quickTickets(person as never, number, 10), listCollabTickets(person.id, { q: number, sort: { sortBy: null, dir: "asc" }, page: 1 })]);
  const id = quick.find((item) => item.ticketNo.toUpperCase() === number)?.id ?? collab.items.find((item) => item.ticketNo.toUpperCase() === number)?.id;
  if (!id) throw notFound;
  const loaded = await loadTicketFor(id, person); // the ticket page's own check
  if (!loaded) throw notFound;
  const t = loaded.ticket;
  return {
    result: {
      number: t.ticketNo,
      title: t.title,
      link: href.ticket(t.id),
      category: t.categoryName,
      form: t.typeName,
      raisedBy: t.requesterName,
      department: t.departmentName,
      priority: t.priority,
      status: t.status,
      assignee: t.assigneeName,
      coordinator: t.coordinatorName,
      raised: ist(t.submittedAt),
      requiredOn: t.requiredOn,
      due: ist(t.dueAt),
      overdue: Boolean(t.dueAt && t.dueAt.getTime() < Date.now() && !["CLOSED", "AWAITING_CONFIRMATION"].includes(t.status)),
      firstResponse: ist(t.firstResponseAt),
      task: t.taskNo ? { number: t.taskNo, link: t.taskId ? href.task(t.taskId) : null } : null,
      description: t.description ? plainText(t.description).slice(0, 600) : null,
      closeReason: t.closeReason ? plainText(t.closeReason).slice(0, 300) : null,
    },
    links: [{ label: t.ticketNo, href: href.ticket(t.id) }, ...(t.taskNo && t.taskId ? [{ label: t.taskNo, href: href.task(t.taskId) }] : [])],
  };
}

async function personScope(context: WorkspaceContext): Promise<MeetingScope> {
  // "Mine" is the person's own meetings even for IT or Management (whose list scope is everything).
  return { kind: "PERSON", userId: context.person.id, hodDepartmentIds: await hodDepartmentIds(context.person.id) };
}

export async function meetingsList(context: WorkspaceContext, args: Record<string, unknown>): Promise<{ result: unknown; links: Link[] }> {
  refuseUnless(await moduleAccess(context), "meetings");
  const when = args.when === "past" || args.when === "all" ? args.when : "upcoming";
  const limit = limitOf(args.limit);
  const q = typeof args.search === "string" ? args.search.slice(0, 100) : "";
  if (args.scope === "team") {
    const ids = await teamIds(context);
    const today = indiaToday();
    const period = when === "upcoming" ? { period: "custom", from: today, to: addDays(today, 30) } : when === "past" ? { period: "custom", from: addDays(today, -60), to: addDays(today, -1) } : periodRaw(args, "30d");
    const built = await meetingBoardContext({ id: context.person.id, roles: context.person.roles }, { scope: "TEAM", ...(period as Record<string, string>), q });
    const page = await loadMeetingRegister(built, "scheduled", limit, 1);
    const rows = page.rows.map((row) => ({ number: row.meetingNo, title: row.title, link: href.meeting(row.id), type: row.type, coordinator: row.coordinator, department: row.department, status: row.status, start: ist(row.scheduledStart), end: ist(row.scheduledEnd), participants: row.participants, attendancePercent: row.attendance, actionItems: row.actions }));
    return { result: { scope: `meetings of ${scopeLabel("team", ids)}`, when, period: `${built.period.from} to ${built.period.to}`, ...capped(rows, page.page.total, "meetings") }, links: linksOf(page.rows, (row) => row.meetingNo, (row) => href.meeting(row.id)) };
  }
  const { rows: found, total } = await listMeetings(await personScope(context), { tab: when, userId: context.person.id, q, typeId: null, departmentId: null, status: null, from: null, to: null, page: 1, pageSize: limit });
  const rows = found.map((row) => ({ number: row.meetingNo, title: row.title, link: href.meeting(row.id), type: row.typeName, owner: row.ownerName, coordinator: row.coordinatorName, status: row.status, start: ist(row.scheduledStart), end: ist(row.scheduledEnd), mode: row.mode, openActionItems: row.openActions, participants: row.participants }));
  return { result: { scope: "meetings the person is on", when, ...capped(rows, total, "meetings") }, links: linksOf(found, (row) => row.meetingNo, (row) => href.meeting(row.id)) };
}

export async function meetingActionItems(context: WorkspaceContext, args: Record<string, unknown>): Promise<{ result: unknown; links: Link[] }> {
  refuseUnless(await moduleAccess(context), "meetings");
  const status = args.status === "overdue" || args.status === "all" ? args.status : "open";
  const limit = limitOf(args.limit);
  if (args.scope === "team") {
    const ids = await teamIds(context);
    const built = await meetingBoardContext({ id: context.person.id, roles: context.person.roles }, { scope: "TEAM" });
    const page = await loadActionRegister(built, status === "overdue" ? "now_overdue" : status === "open" ? "now_open" : "now", limit, 1);
    const rows = page.rows.map((row) => ({ action: row.title, owner: row.owner, department: row.department, meeting: row.meetingNo, meetingTitle: row.meetingTitle, link: href.meeting(row.meetingId), due: ist(row.dueAt), state: FOLLOW_UP_LABEL[row.state] ?? row.state, daysOverdue: row.overdueDays }));
    return { result: { scope: `action items of meetings of ${scopeLabel("team", ids)}`, status, ...capped(rows, page.page.total, "action items") }, links: linksOf(page.rows, (row) => row.meetingNo, (row) => href.meeting(row.meetingId)) };
  }
  const all = await listFollowUps(await personScope(context), { ownerOnly: context.person.id, q: "", limit: 500 });
  const now = new Date();
  const states = all.map((row) => ({ row, state: actionState({ taskStatus: row.taskStatus, dueAt: row.taskDueAt, confirmedAt: row.confirmedAt }, now) }));
  const wanted = states.filter(({ state }) => (status === "all" ? true : status === "overdue" ? state === "OVERDUE" : state === "OPEN" || state === "OVERDUE" || state === "NO_TASK"));
  const shown = wanted.slice(0, limit);
  const rows = shown.map(({ row, state }) => ({ action: row.title, meeting: row.meetingNo, meetingTitle: row.meetingTitle, link: href.meeting(row.meetingId), due: ist(row.taskDueAt) ?? row.dueOn, state: FOLLOW_UP_LABEL[state], task: row.taskNo }));
  return { result: { scope: "action items the person owns (approved MOMs)", status, ...capped(rows, wanted.length, "action items") }, links: linksOf(shown.map(({ row }) => row), (row) => row.meetingNo, (row) => href.meeting(row.meetingId)) };
}

export async function meetingDetail(context: WorkspaceContext, args: Record<string, unknown>): Promise<{ result: unknown; links: Link[] }> {
  refuseUnless(await moduleAccess(context), "meetings");
  const number = String(args.number ?? "").trim().toUpperCase().slice(0, 40);
  const notFound = new ToolRefusal(`No meeting ${number} that this person can see. Say it wasn't found or isn't visible to them; never guess its details.`);
  if (number.length < 3) throw notFound;
  const person = { id: context.person.id, roles: context.person.roles };
  const hit = (await quickMeetings(person as never, number, 10)).find((item) => item.meetingNo.toUpperCase() === number);
  if (!hit) throw notFound;
  const loaded = await loadMeetingFor(hit.id, person); // the meeting page's own check
  if (!loaded) throw notFound;
  const m = loaded.meeting;
  const coordinator = m.coordinatorId === person.id || loaded.viewer.isAdmin;
  const owner = m.ownerId === person.id;
  // The meeting page's sharing rules (app/users/meetings/[id]/page.tsx).
  const pointsShared = m.pointsStatus === "APPROVED" || m.status !== "SCHEDULED" || coordinator || owner;
  const momShared = m.status === "MOM_APPROVED" || m.status === "CLOSED" || coordinator || owner;
  const [points, decisions, actions] = await Promise.all([pointsShared ? listPoints(m.id) : Promise.resolve([]), momShared ? listDecisions(m.id) : Promise.resolve([]), momShared ? listActions(m.id) : Promise.resolve([])]);
  const now = new Date();
  return {
    result: {
      number: m.meetingNo,
      title: m.title,
      link: href.meeting(m.id),
      type: m.typeName,
      status: m.status,
      owner: m.ownerName,
      coordinator: m.coordinatorName,
      department: m.departmentName,
      start: ist(m.scheduledStart),
      end: ist(m.scheduledEnd),
      held: m.actualStart ? { from: ist(m.actualStart), to: ist(m.actualEnd) } : null,
      mode: m.mode,
      agenda: pointsShared ? points.slice(0, 20).map((point) => ({ point: point.title, presenter: point.presenterName, ...(momShared && point.discussion ? { discussion: plainText(point.discussion).slice(0, 300) } : {}) })) : "not shared yet",
      minutes: momShared ? { decisions: decisions.slice(0, 20).map((text) => plainText(text).slice(0, 300)), actionItems: actions.slice(0, 25).map((action) => ({ action: action.title, owner: action.ownerName, due: ist(action.taskDueAt) ?? action.dueOn, state: FOLLOW_UP_LABEL[actionState({ taskStatus: action.taskStatus, dueAt: action.taskDueAt, confirmedAt: action.confirmedAt }, now)], task: action.taskNo })) } : "the MOM isn't approved or shared yet",
      momDue: istDay(m.momDueAt),
    },
    links: [{ label: m.meetingNo, href: href.meeting(m.id) }],
  };
}
