import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { cache } from "react";
import { getDbPool } from "@/lib/db/client";
import { getManagerMap } from "@/lib/db/repositories/admin-users.repository";
import { directTeamPeople, teamPeople } from "@/server/analytics/core/team";
import type { TeamReportScope } from "@/server/admin/team-report-scope";

// Who may see which numbers (Addendum A role analytics, D-122). Checked on
// the server for every query; the page only offers the scopes returned here.
// - MINE: requests the person raised (everyone).
// - APPROVALS: tasks given to the person or decided by them.
// - TEAM (v1.101.0, D-538, owner): the person and everyone below them in the
//   reporting line, at every level, in every module (scope.teamIds,
//   server/analytics/core/team.ts). Offered to everyone: with nobody below
//   them it is their own records only (hasReports false).
// - DEPARTMENT: requests raised by people in departments the person is HOD of.
// - ORGANISATION: everything (IT team and Super Admin).
// - TASKS (D-262, owner): the tasks given to the person (Task Management);
//   approval and information numbers don't apply to it.
export type ScopeKind = "MINE" | "APPROVALS" | "TASKS" | "TEAM" | "DEPARTMENT" | "ORGANISATION";

export interface Scope {
  kind: ScopeKind;
  label: string;
  departmentIds?: number[];
  // TEAM only (D-538): the viewer first, then everyone below them, all levels.
  teamIds?: number[];
  hasReports?: boolean;
}

export interface Viewer {
  id: number;
  roles: readonly string[];
  // v1.113.0 (D-664): only for a report SENT to the viewer (a scheduled report,
  // an alert): their "Team reports cover" setting. DIRECT narrows My team to
  // them and their direct reports. Absent (every page): the whole line (D-538).
  teamReach?: TeamReportScope;
}

export const isAdmin = (viewer: Viewer) => viewer.roles.includes("IT_ADMIN") || viewer.roles.includes("SUPER_ADMIN");

export async function availableScopes(viewer: Viewer): Promise<Scope[]> {
  return scopesOf(viewer.id, viewer.roles.join(","), viewer.teamReach === "DIRECT" ? "DIRECT" : "WHOLE_TEAM");
}

// One lookup per person per request (React cache): every loader of a page
// resolves the scope, and the team needs the whole reporting map.
const scopesOf = cache(async (viewerId: number, roles: string, reach: TeamReportScope): Promise<Scope[]> => {
  const viewer: Viewer = { id: viewerId, roles: roles ? roles.split(",") : [] };
  const db = getDbPool();
  const scopes: Scope[] = [{ kind: "MINE", label: "My requests" }];
  const [[tasks]] = await db.query<RowDataPacket[]>("SELECT EXISTS(SELECT 1 FROM approval_tasks WHERE approver_id = ? OR decided_by = ?) AS has_tasks", [viewer.id, viewer.id]);
  if (Number(tasks?.has_tasks)) scopes.push({ kind: "APPROVALS", label: "My approvals" });
  const [[work]] = await db.query<RowDataPacket[]>("SELECT EXISTS(SELECT 1 FROM tasks WHERE assignee_id = ? AND deleted_at IS NULL) AS has_work", [viewer.id]);
  if (Number(work?.has_work)) scopes.push({ kind: "TASKS", label: "My tasks" });
  // D-538 (owner): My team for everyone; the whole reporting line below, or just the person.
  // v1.113.0 (D-664): a sent report to someone whose setting is DIRECT: them and their direct reports.
  const managerOf = await getManagerMap(db);
  const teamIds = reach === "DIRECT" ? directTeamPeople(managerOf, viewer.id) : teamPeople(managerOf, viewer.id);
  scopes.push({ kind: "TEAM", label: reach === "DIRECT" ? "My team (direct reports)" : "My team", teamIds, hasReports: teamIds.length > 1 });
  const [departments] = await db.query<(RowDataPacket & { id: number })[]>("SELECT id FROM departments WHERE hod_user_id = ? AND active = TRUE", [viewer.id]);
  if (departments.length) scopes.push({ kind: "DEPARTMENT", label: departments.length === 1 ? "My department" : "My departments", departmentIds: departments.map((row) => row.id) });
  if (isAdmin(viewer)) scopes.push({ kind: "ORGANISATION", label: "Whole organisation" });
  return scopes;
});

// The TEAM scope's people (D-538): never empty (at least the viewer).
export const teamIdsOf = (scope: Scope, viewer: Viewer): number[] => (scope.teamIds?.length ? scope.teamIds : [viewer.id]);

// The SQL condition on r (request) and rq (raiser) for a request-level scope.
export function requestScopeSql(scope: Scope, viewer: Viewer): { sql: string; params: unknown[] } {
  switch (scope.kind) {
    case "MINE":
      return { sql: "r.requester_id = ?", params: [viewer.id] };
    case "APPROVALS":
      return { sql: "EXISTS (SELECT 1 FROM approval_tasks st WHERE st.request_id = r.id AND (st.approver_id = ? OR st.decided_by = ?))", params: [viewer.id, viewer.id] };
    case "TEAM":
      return { sql: "r.requester_id IN (?)", params: [teamIdsOf(scope, viewer)] };
    case "DEPARTMENT":
      return scope.departmentIds?.length ? { sql: "rq.department_id IN (?)", params: [scope.departmentIds] } : { sql: "FALSE", params: [] };
    case "ORGANISATION":
      return { sql: "TRUE", params: [] };
    case "TASKS":
      return { sql: "FALSE", params: [] };
  }
}

// The condition on t (task) for task-level numbers. In APPROVALS scope only
// the person's own tasks count; elsewhere every task on the scoped requests.
// For pending work, only the task holder counts (pendingOnly).
export function taskScopeSql(scope: Scope, viewer: Viewer, pendingOnly = false): { sql: string; params: unknown[] } {
  if (scope.kind === "APPROVALS") return pendingOnly ? { sql: "t.approver_id = ?", params: [viewer.id] } : { sql: "(t.approver_id = ? OR t.decided_by = ?)", params: [viewer.id, viewer.id] };
  return requestScopeSql(scope, viewer);
}

export async function resolveScope(kind: string | undefined, viewer: Viewer): Promise<{ scope: Scope; scopes: Scope[] }> {
  const scopes = await availableScopes(viewer);
  const fallback = scopes.find((scope) => scope.kind === "ORGANISATION") ?? scopes.find((scope) => scope.kind === "DEPARTMENT") ?? scopes.find((scope) => scope.kind === "APPROVALS") ?? scopes[0]!;
  return { scope: scopes.find((scope) => scope.kind === kind) ?? fallback, scopes };
}

// v1.101.0 (D-538): reports and their schedules keep needing a real team, as
// before (a person with nobody below them has the same rows under My requests).
export const reportScopes = (scopes: readonly Scope[]): Scope[] => scopes.filter((scope) => !(scope.kind === "TEAM" && scope.hasReports === false));
