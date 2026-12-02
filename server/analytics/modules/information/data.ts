import "server-only";
import {
  ackByDepartment,
  ackByEmployee,
  ackTimes,
  deliveryByChannel,
  deliveryRegister,
  deliveryTrend,
  infoBreakdown,
  infoCounts,
  infoFilterChoices,
  infoItemRegister,
  infoRecipientRegister,
  infoTrend,
  pendingNow,
  personNameInScope,
  recipientCounts,
  type AckPersonRow,
  type AckTimes,
  type ChannelRow,
  type DeliveryRow,
  type DeliveryTrend,
  type InfoCounts,
  type InfoFilter,
  type InfoFilterChoices,
  type InfoGroupRow,
  type InfoItemRow,
  type InfoRecipientRow,
  type InfoTrend,
  type RecipientCounts,
  type RecipientFilter,
} from "@/lib/db/repositories/analytics-information.repository";
import { agingBuckets, type AgeBucket } from "@/server/analytics/center";
import { indiaToday } from "@/server/analytics/periods";
import type { Viewer } from "@/server/analytics/scope";
import { analyticsContext, istEnd, istStart, type AnalyticsContext } from "@/server/analytics/core/context";
import { loadPagedRegister, type RegisterPage } from "@/server/analytics/core/register";
import { getSettingValue } from "@/server/settings/values";
import { INFO_QUERY_SPEC, isDeliverySort, isEmployeeSort, isItemSort, isRecipientSort, type InfoBasis, type InfoDeliveryView, type InfoQuery, type InfoRecipientView, type InfoView } from "@/server/analytics/modules/information/spec";

// v1.103.0 (D-558, D-559): what the Information Analytics module loads, tab by
// tab, on the shared foundation. The context comes from analyticsContext (the
// scope resolved from the viewer's own scopes, whatever the address says; the
// period with the module default, Last 30 days; the address validated by
// INFO_QUERY_SPEC). Only the active tab's loader runs; registers page on the
// server and every list is the exact condition of the figure that opens it.
type Query = Record<string, string | undefined>;

export interface InfoBoardContext extends AnalyticsContext<InfoQuery> {
  filter: InfoFilter;
  from: Date;
  to: Date;
  today: string; // India date
  buckets: AgeBucket[];
  viewer: Viewer;
}

export async function infoBoardContext(viewer: Viewer, raw: Query, now = new Date()): Promise<InfoBoardContext> {
  const base = await analyticsContext<InfoQuery>(viewer, raw, INFO_QUERY_SPEC, now);
  const { query } = base;
  const buckets = agingBuckets(await getSettingValue("analytics.aging_days").catch(() => null));
  return {
    ...base,
    filter: { typeId: query.typeId, senderId: query.senderId, departmentId: query.departmentId, ackRequired: query.ackRequired },
    from: istStart(base.period.from),
    to: istEnd(base.period.to),
    today: indiaToday(now),
    buckets,
    viewer,
  };
}

const previousRange = (context: InfoBoardContext) => [istStart(context.previous.from), istEnd(context.previous.to)] as const;
// The recipient part of the address (the basis, one record, the recipient's department or person, a pending age).
export function recipientFilterOf(context: InfoBoardContext, basis: InfoBasis = context.query.basis): RecipientFilter {
  const { query } = context;
  return { basis, infoId: query.infoId, recipientDepartmentId: query.recipientDepartmentId, recipientId: query.recipientId, age: context.buckets.find((bucket) => bucket.key === query.age) ?? null, buckets: context.buckets };
}
// The board-wide figures never take the register's own narrowing (one record, a person, an age).
const boardRecipients = (context: InfoBoardContext, basis: InfoBasis): RecipientFilter => ({ basis, infoId: null, recipientDepartmentId: null, recipientId: null, age: null, buckets: context.buckets });

// --- Overview (records the scope sent) -----------------------------------------------------
export interface InfoOverview {
  now: InfoCounts;
  then: InfoCounts;
  recipients: RecipientCounts;
  recipientsBefore: RecipientCounts;
  trend: InfoTrend;
  byType: InfoGroupRow[];
  bySender: InfoGroupRow[];
}

export async function loadOverview(context: InfoBoardContext): Promise<InfoOverview> {
  const { scope, viewer, from, to, today, filter, period } = context;
  const [prevFrom, prevTo] = previousRange(context);
  const sent = boardRecipients(context, "sent");
  const [now, then, recipients, recipientsBefore, trend, breakdown] = await Promise.all([
    infoCounts(scope, viewer, from, to, today, filter),
    infoCounts(scope, viewer, prevFrom, prevTo, today, filter),
    recipientCounts(scope, viewer, from, to, filter, sent),
    recipientCounts(scope, viewer, prevFrom, prevTo, filter, sent),
    infoTrend(scope, viewer, period, from, to, filter),
    infoBreakdown(scope, viewer, from, to, filter),
  ]);
  return { now, then, recipients, recipientsBefore, trend, byType: breakdown.byType, bySender: breakdown.bySender };
}

// --- Acknowledgement Performance (people in the scope: basis "received") --------------------
export interface InfoAck {
  recipients: RecipientCounts;
  recipientsBefore: RecipientCounts;
  times: AckTimes;
  pending: { total: number; aging: Record<string, number> };
  departments: AckPersonRow[];
  employees: RegisterPage<AckPersonRow>;
  lowest: InfoItemRow[];
  pendingList: RegisterPage<InfoRecipientRow>;
}

export async function loadEmployeeRanking(context: InfoBoardContext, size: number = context.query.size, page: number = context.query.page): Promise<RegisterPage<AckPersonRow>> {
  const { query } = context;
  const sort = isEmployeeSort(query.sort) ? query.sort : null;
  return loadPagedRegister((offset, limit) => ackByEmployee(context.scope, context.viewer, { from: context.from, to: context.to, filter: context.filter, recipient: boardRecipients(context, "received"), q: query.q, sort, dir: query.dir, offset, limit }), page, size);
}

export async function loadAck(context: InfoBoardContext): Promise<InfoAck> {
  const { scope, viewer, from, to, filter } = context;
  const [prevFrom, prevTo] = previousRange(context);
  const received = boardRecipients(context, "received");
  const [recipients, recipientsBefore, times, pending, departments, employees, lowest, pendingList] = await Promise.all([
    recipientCounts(scope, viewer, from, to, filter, received),
    recipientCounts(scope, viewer, prevFrom, prevTo, filter, received),
    ackTimes(scope, viewer, from, to, filter, received),
    pendingNow(scope, viewer, filter, received),
    ackByDepartment(scope, viewer, from, to, filter, received),
    loadEmployeeRanking(context),
    infoItemRegister(scope, viewer, { view: "low_ack", state: null, from, to, today: context.today, filter, q: "", sort: null, dir: "asc", offset: 0, limit: 10 }),
    loadRecipientRegister(context, "pending_now", 10, 1, "received", false),
  ]);
  return { recipients, recipientsBefore, times, pending, departments, employees, lowest: lowest.rows, pendingList };
}

// --- Notification Delivery ----------------------------------------------------------------
export interface InfoDelivery {
  channels: ChannelRow[];
  channelsBefore: ChannelRow[];
  trend: DeliveryTrend;
}

export async function loadDelivery(context: InfoBoardContext): Promise<InfoDelivery> {
  const { scope, viewer, from, to, filter, period } = context;
  const [prevFrom, prevTo] = previousRange(context);
  const [channels, channelsBefore, trend] = await Promise.all([deliveryByChannel(scope, viewer, from, to, filter), deliveryByChannel(scope, viewer, prevFrom, prevTo, filter), deliveryTrend(scope, viewer, period, from, to, filter)]);
  return { channels, channelsBefore, trend };
}

// --- Registers (server-side pages) -------------------------------------------------------------
export async function loadItemRegister(context: InfoBoardContext, view: InfoView = context.query.view, size: number = context.query.size, page: number = context.query.page): Promise<RegisterPage<InfoItemRow>> {
  const { query } = context;
  const sort = isItemSort(query.sort) ? query.sort : null;
  return loadPagedRegister((offset, limit) => infoItemRegister(context.scope, context.viewer, { view, state: query.state, from: context.from, to: context.to, today: context.today, filter: context.filter, q: query.q, sort, dir: query.dir, offset, limit }), page, size);
}

export async function loadRecipientRegister(
  context: InfoBoardContext,
  view: InfoRecipientView = context.query.rview,
  size: number = context.query.size,
  page: number = context.query.page,
  basis: InfoBasis = context.query.basis,
  narrowed = true,
): Promise<RegisterPage<InfoRecipientRow>> {
  const { query } = context;
  const sort = narrowed && isRecipientSort(query.sort) ? query.sort : null;
  const recipient = narrowed ? recipientFilterOf(context, basis) : boardRecipients(context, basis);
  return loadPagedRegister(
    (offset, limit) => infoRecipientRegister(context.scope, context.viewer, { view, from: context.from, to: context.to, filter: context.filter, recipient, q: narrowed ? query.q : "", sort, dir: narrowed ? query.dir : "asc", offset, limit }),
    page,
    size,
  );
}

export async function loadDeliveryRegister(context: InfoBoardContext, view: InfoDeliveryView = context.query.dview, size: number = context.query.size, page: number = context.query.page): Promise<RegisterPage<DeliveryRow>> {
  const { query } = context;
  const sort = isDeliverySort(query.sort) ? query.sort : null;
  return loadPagedRegister((offset, limit) => deliveryRegister(context.scope, context.viewer, { view, channel: query.channel, from: context.from, to: context.to, filter: context.filter, q: query.q, sort, dir: query.dir, offset, limit }), page, size);
}

export async function loadChoices(context: InfoBoardContext): Promise<InfoFilterChoices> {
  return infoFilterChoices(context.scope, context.viewer);
}

// The name behind a recipient filter, only when the viewer may see that person.
export async function recipientName(context: InfoBoardContext): Promise<string | null> {
  return context.query.recipientId ? personNameInScope(context.scope, context.viewer, context.query.recipientId) : null;
}
