import "server-only";
import {
  actionAgeingCounts,
  actionRegister,
  meetingFigures,
  meetingFiguresBy,
  meetingFilterChoices,
  meetingRegister,
  meetingStatusCounts,
  ownerRegister,
  type ActionAgeing,
  type ActionRegisterRow,
  type MeetingFigures,
  type MeetingFilter,
  type MeetingFilterChoices,
  type MeetingGroupRow,
  type MeetingRegisterRow,
  type OwnerRow,
} from "@/lib/db/repositories/analytics-meetings.repository";
import type { MeetingAnalyticsScope } from "@/lib/db/repositories/meeting-analytics.repository";
import { isManagementMember } from "@/lib/db/repositories/meetings.repository";
import type { Viewer } from "@/server/analytics/scope";
import { analyticsContext, istEnd, istStart, type AnalyticsContext } from "@/server/analytics/core/context";
import { loadPagedRegister, type RegisterPage } from "@/server/analytics/core/register";
import { meetingScopeFor } from "@/server/analytics/modules/meetings/scope";
import { isActionSort, isMeetingSort, isOwnerSort, MEETING_QUERY_SPEC, meetingQueryOf, type ActionView, type MeetingQuery, type MeetingView } from "@/server/analytics/modules/meetings/spec";

// v1.103.0 (D-562; owner's Analytics brief §7 "05 Meeting Analytics"): what
// the Meeting Analytics module loads, tab by tab, on the shared foundation.
// The context comes from analyticsContext (the scope resolved from the
// viewer's own scopes, whatever the address says; the period with the module
// default, Last 30 days; the address validated by MEETING_QUERY_SPEC), plus
// the meeting scope adapter (meetingScopeFor: the Management group's "all
// meetings" only for its members, the confidential filter kept). Only the
// active tab's loader runs; registers page on the server.
type Query = Record<string, string | undefined>;

export interface MeetingBoardContext extends AnalyticsContext<MeetingQuery> {
  meetingScope: MeetingAnalyticsScope;
  management: boolean; // the viewer is in the Management group (offered "all meetings")
  filter: MeetingFilter;
  from: Date;
  to: Date;
  viewer: Viewer;
}

export async function meetingBoardContext(viewer: Viewer, raw: Query, now = new Date()): Promise<MeetingBoardContext> {
  const base = await analyticsContext<Record<string, unknown>>(viewer, raw, MEETING_QUERY_SPEC, now);
  const query = meetingQueryOf(base.query);
  const [meetingScope, management] = await Promise.all([meetingScopeFor(base.scope, viewer, query.everything), isManagementMember(viewer.id).catch(() => false)]);
  return { ...base, query, meetingScope, management, filter: { typeId: query.typeId, departmentId: query.departmentId, coordinatorId: query.coordinatorId }, from: istStart(base.period.from), to: istEnd(base.period.to), viewer };
}

const previousRange = (context: MeetingBoardContext) => [istStart(context.previous.from), istEnd(context.previous.to)] as const;

// --- Overview ---------------------------------------------------------------------------
export interface MeetingOverview {
  now: MeetingFigures;
  then: MeetingFigures;
  months: MeetingGroupRow[];
  byType: MeetingGroupRow[];
  byDepartment: MeetingGroupRow[];
  status: Record<string, number>;
}

// The twelve India months ending with the period's last month.
export function twelveMonthStart(to: string): string {
  const [year, month] = to.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, month - 12, 1)).toISOString().slice(0, 10);
}

export async function loadOverview(context: MeetingBoardContext): Promise<MeetingOverview> {
  const { meetingScope, filter, from, to } = context;
  const [pFrom, pTo] = previousRange(context);
  const [now, then, months, byType, byDepartment, status] = await Promise.all([
    meetingFigures(meetingScope, filter, from, to),
    meetingFigures(meetingScope, filter, pFrom, pTo),
    meetingFiguresBy(meetingScope, filter, istStart(twelveMonthStart(context.period.to)), to, "month"),
    meetingFiguresBy(meetingScope, filter, from, to, "type"),
    meetingFiguresBy(meetingScope, filter, from, to, "department"),
    meetingStatusCounts(meetingScope, filter, from, to),
  ]);
  return { now, then, months, byType, byDepartment, status };
}

// --- Meeting Performance -------------------------------------------------------------------
export interface MeetingPerformance {
  now: MeetingFigures;
  then: MeetingFigures;
  byCoordinator: MeetingGroupRow[];
  byType: MeetingGroupRow[];
  byDepartment: MeetingGroupRow[];
}
export async function loadPerformance(context: MeetingBoardContext): Promise<MeetingPerformance> {
  const { meetingScope, filter, from, to } = context;
  const [pFrom, pTo] = previousRange(context);
  const [now, then, byCoordinator, byType, byDepartment] = await Promise.all([
    meetingFigures(meetingScope, filter, from, to),
    meetingFigures(meetingScope, filter, pFrom, pTo),
    meetingFiguresBy(meetingScope, filter, from, to, "coordinator"),
    meetingFiguresBy(meetingScope, filter, from, to, "type"),
    meetingFiguresBy(meetingScope, filter, from, to, "department"),
  ]);
  return { now, then, byCoordinator, byType, byDepartment };
}

// --- Attendance & Actions ---------------------------------------------------------------------
export interface MeetingActions {
  now: MeetingFigures;
  then: MeetingFigures;
  ageing: ActionAgeing;
  owners: RegisterPage<OwnerRow>;
}
export async function loadOwners(context: MeetingBoardContext, size: number = context.query.size, page: number = context.query.page): Promise<RegisterPage<OwnerRow>> {
  const { query } = context;
  const sort = isOwnerSort(query.sort) ? query.sort : null;
  return loadPagedRegister((offset, limit) => ownerRegister(context.meetingScope, { filter: context.filter, q: query.q, sort, dir: query.dir, offset, limit }), page, size);
}
export async function loadActions(context: MeetingBoardContext): Promise<MeetingActions> {
  const { meetingScope, filter, from, to } = context;
  const [pFrom, pTo] = previousRange(context);
  const [now, then, ageing, owners] = await Promise.all([meetingFigures(meetingScope, filter, from, to), meetingFigures(meetingScope, filter, pFrom, pTo), actionAgeingCounts(meetingScope, filter), loadOwners(context)]);
  return { now, then, ageing, owners };
}

// --- Registers ------------------------------------------------------------------------------------
export async function loadMeetingRegister(context: MeetingBoardContext, view: MeetingView = context.query.view, size: number = context.query.size, page: number = context.query.page): Promise<RegisterPage<MeetingRegisterRow>> {
  const { query } = context;
  const sort = isMeetingSort(query.sort) ? query.sort : null;
  return loadPagedRegister(
    (offset, limit) => meetingRegister(context.meetingScope, { view, from: context.from, to: context.to, filter: context.filter, status: query.status, tick: query.tick, q: query.q, sort, dir: query.dir, offset, limit }),
    page,
    size,
  );
}

export async function loadActionRegister(context: MeetingBoardContext, view: ActionView = context.query.actionView, size: number = context.query.size, page: number = context.query.page): Promise<RegisterPage<ActionRegisterRow>> {
  const { query } = context;
  const sort = isActionSort(query.sort) ? query.sort : null;
  return loadPagedRegister(
    (offset, limit) => actionRegister(context.meetingScope, { view, from: context.from, to: context.to, filter: context.filter, ownerId: query.ownerId, q: query.q, sort, dir: query.dir, offset, limit }, context.now),
    page,
    size,
  );
}

export async function loadChoices(context: MeetingBoardContext): Promise<MeetingFilterChoices> {
  return meetingFilterChoices(context.meetingScope);
}
