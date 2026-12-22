import "server-only";
import { getManagerMap } from "@/lib/db/repositories/admin-users.repository";
import { teamPeople } from "@/server/analytics/core/team";
import { hasModule } from "@/server/modules/modules";
import { featureOn } from "@/server/settings/features";
import { isHiddenHref, navAccess } from "@/server/authorization/page-access";
import type { ChatMode } from "@/server/ai/chat-access";
import type { ModuleCode } from "@/types/auth";

// v1.119.0 (D-694, D-695; owner 22 Dec 2026: "Pico Bot to work for all the
// Modules as combined in a single go"): what every All modules tool shares.
// - Access: a module is read only when the person can open it now (their
//   module access, the module's switch, the Super Admin's page rules, and for
//   Approvals, Tasks and Information also their Pico Bot data chats). A module
//   they can't open is never queried; the tool says so instead.
// - Scope: "mine" is the person's own records; "team" is the person and
//   everyone below them in the reporting line, at every level (D-538, the
//   shared teamPeople); with nobody below them it is their own records only.
// - Rows are capped and every list says when it was cut off.
// Nothing here writes, and no tool runs SQL of its own: each reads through the
// module's existing service, repository or the Analytics scope engine.
export type AiScope = "mine" | "team";
export const ROW_CAP = 15;
export const MAX_ROWS = 25;

export type WorkspaceModule = "approvals" | "tasks" | "projects" | "tickets" | "meetings" | "information" | "inbox" | "calendar" | "overdue" | "collaborating" | "analytics";
export const MODULE_TITLE: Record<WorkspaceModule, string> = {
  approvals: "Approvals",
  tasks: "Tasks",
  projects: "Projects",
  tickets: "Tickets",
  meetings: "Meetings",
  information: "Information",
  inbox: "Inbox",
  calendar: "Calendar",
  overdue: "Overdue items",
  collaborating: "Collaborating",
  analytics: "Analytics",
};

export interface WorkspacePerson {
  id: number;
  roles: readonly string[];
  modules: readonly ModuleCode[];
}

export interface WorkspaceContext {
  person: WorkspacePerson;
  dataModes: readonly ChatMode[];
  cache?: Map<string, Promise<unknown>>;
}

export type ModuleAccess = Record<WorkspaceModule, boolean>;

// Pure: the module rules, given what was read (unit-tested).
export function accessFrom(
  person: WorkspacePerson,
  dataModes: readonly ChatMode[],
  read: { hidden: (href: string) => boolean; tasksOn: boolean; informationOn: boolean; analyticsOn: boolean },
): ModuleAccess {
  const has = (module: ModuleCode) => hasModule(person, module);
  const approvals = has("APPROVAL") && dataModes.includes("APPROVAL") && !read.hidden("/users/requests");
  const tasks = has("TASK") && dataModes.includes("TASK") && read.tasksOn && !read.hidden("/users/tasks");
  return {
    approvals,
    tasks,
    // D-308: a project holds tasks, so Projects needs the Task module and its switch too.
    projects: has("PROJECT") && has("TASK") && read.tasksOn && !read.hidden("/users/work/projects"),
    tickets: has("TICKET") && !read.hidden("/users/tickets"),
    meetings: has("MEETING") && !read.hidden("/users/meetings"),
    information: has("INFORMATION") && dataModes.includes("INFORMATION") && read.informationOn && !read.hidden("/users/information"),
    // Common to every module (D-307); each reads only the sections of modules above.
    inbox: !read.hidden("/users/inbox"),
    calendar: !read.hidden("/users/calendar"),
    overdue: !read.hidden("/users/overdue"),
    collaborating: !read.hidden("/users/collaborating"),
    analytics: read.analyticsOn && !read.hidden("/users/analytics"),
  };
}

function memo<T>(context: WorkspaceContext, key: string, load: () => Promise<T>): Promise<T> {
  if (!context.cache) return load();
  const found = context.cache.get(key) as Promise<T> | undefined;
  if (found) return found;
  const promise = load();
  context.cache.set(key, promise);
  return promise;
}

// Read once per answer (the tools of one answer share the cache).
export function moduleAccess(context: WorkspaceContext): Promise<ModuleAccess> {
  return memo(context, "access", async () => {
    const person = { ...context.person, roles: [...context.person.roles], modules: [...context.person.modules] };
    const [nav, tasksOn, informationOn, analyticsOn] = await Promise.all([navAccess(person as never), featureOn("tasks", person), featureOn("information", person), featureOn("analytics", person)]);
    return accessFrom(context.person, context.dataModes, { hidden: (href) => isHiddenHref(href, nav.hidden), tasksOn, informationOn, analyticsOn });
  });
}

export const notAvailable = (access: ModuleAccess) => (Object.keys(access) as WorkspaceModule[]).filter((key) => !access[key]).map((key) => MODULE_TITLE[key]);

// D-538: the person and everyone below them, every level (never empty).
export function teamIds(context: WorkspaceContext): Promise<number[]> {
  return memo(context, "team", async () => teamPeople(await getManagerMap(), context.person.id));
}
export async function scopeIds(context: WorkspaceContext, scope: AiScope): Promise<number[]> {
  return scope === "team" ? teamIds(context) : [context.person.id];
}
export const scopeLabel = (scope: AiScope, ids: readonly number[]) =>
  scope === "team" ? (ids.length > 1 ? `you and the ${ids.length - 1} people below you in the reporting line (every level)` : "only you (nobody reports to you, so My team is your own records)") : "only your own records";

// A refusal the model reads (never data).
export class ToolRefusal extends Error {}
export function refuseUnless(access: ModuleAccess, module: WorkspaceModule): void {
  if (!access[module]) throw new ToolRefusal(`${MODULE_TITLE[module]} isn't available to this person (no access to that module), so it was not read. Say plainly that Pico Bot can't see ${MODULE_TITLE[module]} for them.`);
}

// India time, compact (answers are for people in India).
const pad = (n: number) => String(n).padStart(2, "0");
export function ist(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return typeof value === "string" ? value : null;
  const shifted = new Date(date.getTime() + 330 * 60_000);
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())} ${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
}
export const istDay = (value: Date | string | null | undefined) => ist(value)?.slice(0, 10) ?? null;
export const indiaToday = (now = new Date()) => new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
export const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

// A capped list: how many there are, how many are listed, and when it was cut.
export function capped<T>(rows: readonly T[], total: number, what: string): { total: number; returned: number; truncated?: true; note?: string; rows: T[] } {
  const out = { total, returned: rows.length, rows: [...rows] };
  return total > rows.length ? { ...out, truncated: true, note: `Only the first ${rows.length} of ${total} ${what} are listed. Use total for how many there are, never the list's length.` } : out;
}
export const limitOf = (value: unknown) => Math.min(MAX_ROWS, Math.max(1, Number(value) || ROW_CAP));

// In-app links (opened inside ARS-CMS; the number is what people know it by).
export const href = {
  request: (id: number) => `/users/requests/${id}`,
  task: (id: number) => `/users/tasks/${id}`,
  ticket: (id: number) => `/users/tickets/${id}`,
  meeting: (id: number) => `/users/meetings/${id}`,
  information: (id: number) => `/users/information/${id}`,
  project: (id: number) => `/users/work/projects/${id}`,
  portfolio: (id: number) => `/users/work/portfolios/${id}`,
};
export type Link = { label: string; href: string };
export const linksOf = <T>(rows: readonly T[], label: (row: T) => string, to: (row: T) => string): Link[] => rows.map((row) => ({ label: label(row), href: to(row) }));

// Period words for the Analytics loaders (server/analytics/periods.ts keys).
export const PERIOD_KEYS = ["today", "yesterday", "7d", "30d", "90d", "this_month", "last_month", "this_quarter", "last_quarter", "this_year", "this_fy", "last_fy", "custom"] as const;
export type PeriodKey = (typeof PERIOD_KEYS)[number];
export const periodSchema = { type: ["string", "null"], enum: [...PERIOD_KEYS, null], description: "The period: today, yesterday, 7d, 30d, 90d, this_month, last_month, this_quarter, last_quarter, this_year, this_fy (from 1 April), last_fy, or custom with from/to." };
export const dateSchema = { type: ["string", "null"], description: "A date YYYY-MM-DD (only with period custom, or as stated)." };
export function periodRaw(args: { period?: unknown; from?: unknown; to?: unknown }, fallback?: PeriodKey): Record<string, string | undefined> {
  const key = typeof args.period === "string" ? args.period : fallback;
  const iso = (value: unknown) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined);
  return { period: key, from: key === "custom" ? iso(args.from) : undefined, to: key === "custom" ? iso(args.to) : undefined };
}
