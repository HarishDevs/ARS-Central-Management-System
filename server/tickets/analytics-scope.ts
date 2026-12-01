import "server-only";
import type { TicketAnalyticsScope } from "@/lib/db/repositories/ticket-analytics.repository";
import { peopleOfDepartments } from "@/lib/db/repositories/meeting-analytics.repository";
import { viewerCategories } from "@/lib/db/repositories/tickets.repository";
import { teamIdsOf, type Scope, type Viewer } from "@/server/analytics/scope";

// v1.56.0 (D-334) → v1.99.0: the tickets a viewer's Analytics scope covers, moved
// out of TicketBoard.tsx unchanged so the page and the export route share it.
// The scope itself always comes from resolveScope (the scopes this viewer has),
// never from the address, so a hand-edited link can't widen it.
//  - Whole organisation (IT), or named for every category in Admin → every ticket.
//  - Team: raised by or assigned to the viewer or anyone below them (all levels).
//  - Department: raised by or assigned to the people of the departments they head.
//  - Otherwise (Me): raised by or assigned to the viewer.
//  Plus, always: every ticket of the forms they coordinate and of the categories they were named for.
export async function ticketScopeFor(scope: Scope, viewer: Viewer): Promise<TicketAnalyticsScope> {
  // v1.57.0 (D-336): the IT team named in Admin → Ticket categories sees every ticket.
  const named = await viewerCategories(viewer.id).catch((): number[] => []);
  if (scope.kind === "ORGANISATION" || named === "ALL") return { all: true };
  const categoryIds = named;
  // D-537: the shared team definition (the viewer and everyone below, all levels).
  if (scope.kind === "TEAM") return { all: false, peopleIds: teamIdsOf(scope, viewer), viewerId: viewer.id, categoryIds };
  if (scope.kind === "DEPARTMENT") return { all: false, peopleIds: [viewer.id, ...(await peopleOfDepartments(scope.departmentIds ?? []))], viewerId: viewer.id, categoryIds };
  return { all: false, peopleIds: [viewer.id], viewerId: viewer.id, categoryIds };
}

export function ticketScopeText(all: boolean, kind: Scope["kind"]): string {
  if (all) return "Every ticket in the organisation.";
  if (kind === "TEAM") return "Tickets raised by or assigned to you or anyone below you in the reporting line (all levels), and every ticket of the forms you coordinate.";
  if (kind === "DEPARTMENT") return "Tickets raised by or assigned to the people of the departments you head, and every ticket of the forms you coordinate.";
  return "Tickets you raised or were assigned, and every ticket of the forms you coordinate.";
}
