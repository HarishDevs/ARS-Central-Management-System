import "server-only";
import { countInfo, listInfo } from "@/lib/db/repositories/info.repository";
import { countUnreadByCategory, listDelegationsInvolving, listInbox } from "@/lib/db/repositories/collab.repository";
import { listHolidays } from "@/lib/db/repositories/calendar.repository";
import { listCollabTasks, listCollabTickets } from "@/lib/db/repositories/collaborating.repository";
import { listRequests } from "@/lib/db/repositories/request-lists.repository";
import { infoListSql, parseInfoFilters } from "@/server/modules/info-lists";
import { appPath } from "@/server/notifications/categories";
import { loadEntries } from "@/server/calendar/entries";
import { parseView, type Kind } from "@/server/calendar/views";
import { calendarKindAllowed } from "@/server/modules/modules";
import { collectOverdue } from "@/server/reports/overdue/collect";
import { itemsFor, type OverdueItem, type OverdueModule } from "@/server/reports/overdue/model";
import { loadTeamMembers } from "@/server/reports/overdue/service";
import { collabAccess } from "@/server/collaborating/service";
import { parseListFilters } from "@/server/requests/list-filters";
import { addDays, capped, href, indiaToday, ist, istDay, limitOf, linksOf, moduleAccess, refuseUnless, scopeLabel, teamIds, ToolRefusal, type Link, type ModuleAccess, type WorkspaceContext } from "@/server/ai/workspace/common";

// v1.119.0 (D-695): the person-centred parts of the All modules chat.
// Information and Inbox are the person's own (there is no team inbox).
// Calendar: the person's own calendar (loadEntries, the kinds their modules
// cover), holidays, and who is out of office (their own leave, and with
// scope team, the leave of people in their reporting tree).
// Overdue items: the Overdue items page's collector (collectOverdue), for the
// person or for their whole tree (loadTeamMembers WHOLE_TEAM, D-538), shown
// only for modules the person can open.
// Collaborating: the Collaborating tabs this person has (collabAccess).

export async function informationInbox(context: WorkspaceContext, args: Record<string, unknown>): Promise<{ result: unknown; links: Link[]; modules: string[] }> {
  const access = await moduleAccess(context);
  if (!access.information && !access.inbox) refuseUnless(access, "information");
  const userId = context.person.id;
  const limit = Math.min(10, limitOf(args.limit));
  const out: Record<string, unknown> = { scope: "the person's own information and inbox (there is no team inbox)" };
  const links: Link[] = [];
  if (access.information) {
    const today = indiaToday();
    const tab = async (name: "unread" | "to_ack") => {
      const sql = infoListSql(parseInfoFilters({ tab: name }, "INBOX"), "INBOX", userId, today, []);
      const [list, total] = await Promise.all([listInfo(sql.where, sql.params, sql.orderBy, limit, 0, userId), countInfo(sql.where, sql.params, userId)]);
      links.push(...linksOf(list.rows, (row) => row.infoNo, (row) => href.information(row.id)));
      return capped(list.rows.map((row) => ({ number: row.infoNo, title: row.title, link: href.information(row.id), from: row.createdByName, type: row.typeName, priority: row.priority, published: ist(row.publishedAt), expires: row.expiresOn, needsAcknowledgement: row.ackRequired })), total, "items");
    };
    const [unread, toAcknowledge] = await Promise.all([tab("unread"), tab("to_ack")]);
    out.information = { unread, toAcknowledge };
  } else out.information = "not available to this person";
  if (access.inbox) {
    const [byCategory, latest] = await Promise.all([countUnreadByCategory(userId), listInbox(userId, limit, undefined, undefined, null, "activity", true)]);
    // Notices of a module Pico Bot may not read for this person (Approvals / Tasks without their data chat) are left out.
    const readable = (category: string) => (category !== "APPROVAL" || access.approvals) && (category !== "TASK" || access.tasks) && (category !== "INFORMATION" || access.information);
    const visible = Object.fromEntries(Object.entries(byCategory).filter(([category]) => readable(category)));
    out.inboxUnread = { byCategory: visible, total: Object.values(visible).reduce((sum, value) => sum + Number(value), 0), latest: latest.filter((item) => readable(item.category)).map((item) => ({ title: item.title, message: item.message.slice(0, 200), at: ist(item.createdAt), link: appPath(item.deepLink) })) };
  }
  return { result: out, links, modules: [...(access.information ? ["Information"] : []), ...(access.inbox ? ["Inbox"] : [])] };
}

const KIND_ACCESS: Record<Kind, (access: ModuleAccess) => boolean> = {
  approval: (access) => access.approvals,
  needed: (access) => access.approvals,
  task: (access) => access.tasks,
  info: (access) => access.information,
  meeting: () => true, // D-333: meetings the person is on show whatever their modules
  personal: () => true,
  asset: () => false, // v1.128.0: IT Assets dates stay on the calendar page; Pico Bot does not read them
};

export async function calendarEvents(context: WorkspaceContext, args: Record<string, unknown>): Promise<{ result: unknown; links: Link[] }> {
  const access = await moduleAccess(context);
  refuseUnless(access, "calendar");
  const today = indiaToday();
  const iso = (value: unknown) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null);
  const from = iso(args.from) ?? today;
  let to = iso(args.to) ?? addDays(from, 6);
  if (to < from) throw new ToolRefusal("'to' is before 'from'.");
  let cut = false;
  if (Date.parse(to) - Date.parse(from) > 30 * 86_400_000) {
    to = addDays(from, 30);
    cut = true;
  }
  const days: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  const base = parseView({ view: "day", date: from });
  const person = { id: context.person.id, roles: context.person.roles };
  const kinds = base.kinds.filter((kind) => calendarKindAllowed(context.person, kind) && KIND_ACCESS[kind](access));
  // Google Calendar is never read for Pico Bot (privacy policy): not connected, and any Google entry dropped.
  const entries = (await loadEntries(person, { ...base, from, to, days, kinds }, false)).filter((entry) => entry.source !== "GOOGLE");
  const shown = entries.slice(0, 40);
  const holidays = (await listHolidays()).filter((holiday) => holiday.date >= from && holiday.date <= to);
  // Out of office (delegations): the person's own, and with scope team their tree's (at most 40 people).
  const people = args.scope === "team" ? await teamIds(context) : [context.person.id];
  const looked = people.slice(0, 40);
  const leave = (await Promise.all(looked.map((id) => listDelegationsInvolving(id))))
    .flat()
    .filter((item, index, list) => looked.includes(item.userId) && list.findIndex((other) => other.id === item.id) === index)
    .filter((item) => (item.state === "ACTIVE" || item.state === "UPCOMING" || item.state === "PAST") && item.startsOn <= to && item.endsOn >= from)
    .map((item) => ({ who: item.userName, from: item.startsOn, to: item.endsOn, coveredBy: item.delegateName }));
  return {
    result: {
      from,
      to,
      ...(cut ? { note: "At most 31 days are read at once; the range was shortened." } : {}),
      entries: capped(shown.map((entry) => ({ day: entry.day, time: entry.time, end: entry.endTime ?? null, kind: entry.kind, title: entry.title, number: entry.ref, link: entry.href })), entries.length, "calendar entries"),
      holidays,
      outOfOffice: { scope: args.scope === "team" ? scopeLabel("team", people) : "the person", ...(people.length > looked.length ? { note: `Only the first ${looked.length} of ${people.length} people were checked.` } : {}), people: leave },
    },
    links: linksOf(shown.filter((entry) => entry.ref && entry.href.startsWith("/")), (entry) => entry.ref!, (entry) => entry.href),
  };
}

const OVERDUE_ACCESS: Record<OverdueModule, keyof ModuleAccess> = { APPROVALS: "approvals", SENT_BACK: "approvals", TASKS: "tasks", PROJECTS: "projects", TICKETS: "tickets", MEETINGS: "meetings" };
const OVERDUE_TITLE: Record<OverdueModule, string> = { APPROVALS: "Approvals waiting", SENT_BACK: "Sent back for changes", TASKS: "Tasks", PROJECTS: "Project tasks", TICKETS: "Tickets", MEETINGS: "Meetings" };

export async function overdueItems(context: WorkspaceContext, args: Record<string, unknown>): Promise<{ result: unknown; links: Link[] }> {
  const access = await moduleAccess(context);
  refuseUnless(access, "overdue");
  const now = new Date();
  const team = args.scope === "team";
  const me = context.person.id;
  let items: { item: OverdueItem; who: string | null }[];
  let ids = [me];
  if (team) {
    // The Overdue page's My team (D-641), at every level (D-538), plus the person's own.
    const members = await loadTeamMembers(me, undefined, undefined, "WHOLE_TEAM");
    ids = [me, ...members.map((member) => member.id)];
    const names = new Map(members.map((member) => [member.id, member.name]));
    const all = await collectOverdue(now, ids);
    items = ids.flatMap((id) => itemsFor(all, id).map((item) => ({ item, who: id === me ? "you" : (names.get(id) ?? null) })));
  } else items = itemsFor(await collectOverdue(now, [me]), me).map((item) => ({ item, who: null }));
  const allowed = items.filter(({ item }) => access[OVERDUE_ACCESS[item.module]]);
  const byModule: Record<string, number> = {};
  for (const { item } of allowed) byModule[OVERDUE_TITLE[item.module]] = (byModule[OVERDUE_TITLE[item.module]] ?? 0) + 1;
  const wanted = typeof args.module === "string" ? args.module.toUpperCase() : null;
  const filtered = wanted ? allowed.filter(({ item }) => item.module === wanted || (wanted === "APPROVALS" && item.module === "SENT_BACK")) : allowed;
  const sorted = [...filtered].sort((a, b) => a.item.dueAt.getTime() - b.item.dueAt.getTime());
  const shown = sorted.slice(0, limitOf(args.limit));
  const rows = shown.map(({ item, who }) => ({
    module: OVERDUE_TITLE[item.module],
    number: item.ref,
    title: item.title,
    link: item.path,
    overdueSince: item.dueIsDay ? istDay(item.dueAt) : ist(item.dueAt),
    daysOverdue: Math.max(0, Math.floor((now.getTime() - item.dueAt.getTime()) / 86_400_000)),
    status: item.status,
    ...(team ? { person: who } : {}),
    ...(item.assignee ? { responsible: item.assignee } : {}),
    ...(item.project ? { project: item.project.name } : {}),
    ...(item.priority ? { priority: item.priority } : {}),
  }));
  const hidden = (Object.keys(OVERDUE_ACCESS) as OverdueModule[]).filter((module) => !access[OVERDUE_ACCESS[module]]).map((module) => OVERDUE_TITLE[module]);
  return {
    result: { scope: team ? `overdue items of ${scopeLabel("team", ids)} (active people)` : "the person's own overdue items", total: allowed.length, byModule, ...(hidden.length ? { notRead: `Not read (no access): ${[...new Set(hidden)].join(", ")}` } : {}), list: capped(rows, filtered.length, "overdue items (oldest first)") },
    links: linksOf(shown, ({ item }) => item.ref, ({ item }) => item.path),
  };
}

export async function collaboratingItems(context: WorkspaceContext, args: Record<string, unknown>): Promise<{ result: unknown; links: Link[] }> {
  const access = await moduleAccess(context);
  refuseUnless(access, "collaborating");
  const person = context.person;
  const { tabs, counts } = await collabAccess({ id: person.id, roles: [...person.roles], modules: [...person.modules] } as never);
  const limit = Math.min(10, limitOf(args.limit));
  const shownCounts = Object.fromEntries(Object.entries(counts).filter(([tab]) => (tab === "approvals" ? access.approvals : tab === "tasks" ? access.tasks : access.tickets)));
  const out: Record<string, unknown> = { scope: "items other people shared with the person (as a collaborator)", counts: shownCounts };
  const links: Link[] = [];
  if (tabs.includes("approvals") && access.approvals) {
    const list = await listRequests("COLLAB", person.id, parseListFilters({}, "COLLAB"));
    const shown = list.items.slice(0, limit);
    links.push(...linksOf(shown, (item) => item.requestNo, (item) => href.request(item.id)));
    out.approvals = capped(shown.map((item) => ({ number: item.requestNo, title: item.title, link: href.request(item.id), raisedBy: item.requesterName, status: item.status, waitingWith: item.pendingWith ?? null })), list.total, "requests");
  }
  if (tabs.includes("tasks") && access.tasks) {
    const list = await listCollabTasks(person.id, { q: "", sort: { sortBy: null, dir: "asc" }, page: 1 });
    const shown = list.items.slice(0, limit);
    links.push(...linksOf(shown, (item) => item.taskNo, (item) => href.task(item.id)));
    out.tasks = capped(shown.map((item) => ({ number: item.taskNo, title: item.title, link: href.task(item.id), status: item.status, assignee: item.assigneeName, due: ist(item.dueAt) })), list.total, "tasks");
  }
  if (tabs.includes("tickets") && access.tickets) {
    const list = await listCollabTickets(person.id, { q: "", sort: { sortBy: null, dir: "asc" }, page: 1 });
    const shown = list.items.slice(0, limit);
    links.push(...linksOf(shown, (item) => item.ticketNo, (item) => href.ticket(item.id)));
    out.tickets = capped(shown.map((item) => ({ number: item.ticketNo, title: item.title, link: href.ticket(item.id), status: item.status, assignee: item.assigneeName })), list.total, "tickets");
  }
  return { result: out, links };
}
