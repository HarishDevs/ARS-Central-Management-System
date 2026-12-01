import "server-only";
import { peopleOfDepartments, type MeetingAnalyticsScope } from "@/lib/db/repositories/meeting-analytics.repository";
import { isManagementMember } from "@/lib/db/repositories/meetings.repository";
import { teamIdsOf, type Scope, type Viewer } from "@/server/analytics/scope";

// v1.52.0 → v1.101.0 (D-537; Stage 1 audit §6): the meetings a viewer's
// Analytics scope covers, moved out of MeetingBoard.tsx (a UI file) so the
// page, the tests and later the Meeting module share it. Rules unchanged,
// except My team, which is the shared definition (the viewer and everyone
// below them, all levels). The Management group can switch to all meetings;
// confidential MANAGEMENT meetings stay filtered (meetingScopeSql).
export async function meetingScopeFor(scope: Scope, viewer: Viewer, everything: boolean): Promise<MeetingAnalyticsScope> {
  const admin = viewer.roles.includes("IT_ADMIN") || viewer.roles.includes("SUPER_ADMIN");
  const management = await isManagementMember(viewer.id).catch(() => false);
  if (scope.kind === "ORGANISATION" || (management && everything)) return { all: true, seeManagement: true };
  const seeManagement = admin || management;
  // D-537: the shared team definition (the viewer and everyone below, all levels).
  if (scope.kind === "TEAM") return { all: false, peopleIds: teamIdsOf(scope, viewer), departmentIds: [], viewerId: viewer.id, seeManagement };
  if (scope.kind === "DEPARTMENT") {
    const departmentIds = scope.departmentIds ?? [];
    return { all: false, peopleIds: [viewer.id, ...(await peopleOfDepartments(departmentIds))], departmentIds, viewerId: viewer.id, seeManagement };
  }
  return { all: false, peopleIds: [viewer.id], departmentIds: [], viewerId: viewer.id, seeManagement };
}

