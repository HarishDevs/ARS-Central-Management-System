import "server-only";
import { navAccess, isHiddenHref } from "@/server/authorization/page-access";
import { deskRows } from "@/lib/db/repositories/desk.repository";
import { loadWorkingCalendar } from "@/lib/db/repositories/calendar.repository";
import { getNumberSetting } from "@/server/settings/values";
import { SENT_BACK_DAYS_DEFAULT, sentBackRespondBy } from "@/server/reports/overdue/model";
import { buildDeskMatrix, deskChart, deskCounts, deskDueDay, indiaDayOf, type DeskChart, type DeskChip, type DeskItem, type DeskMatrix } from "@/server/approvals/desk";
import type { AuthenticatedUser } from "@/types/auth";

// v1.115.0 (D-675..D-682): what "Waiting at my end" on Approval Management
// loads for the signed-in person: their Pending, Hold and Changes requested
// items (server/approvals/desk.ts), the matrix for the chosen chip, each
// chip's count and the due-date chart. Replaces the v1.113 scope-based
// pending matrix and its daily history (D-655..D-658, D-666).
export interface PendingOverview {
  chip: DeskChip;
  counts: Record<DeskChip, number>;
  matrix: DeskMatrix;
  chart: DeskChart;
  truncated: boolean;
  // D-680: shown to people who may open Waiting for me (approvers), or anyone with an item.
  visible: boolean;
}

export async function deskItems(user: { id: number; roles?: readonly string[] }, now = new Date()): Promise<{ items: DeskItem[]; truncated: boolean }> {
  const { rows, truncated } = await deskRows({ id: user.id, roles: user.roles ?? [] });
  const sent = rows.filter((row) => row.kind === "changes" && row.sentBackAt);
  let respondBy = new Map<number, string>();
  if (sent.length) {
    const n = await getNumberSetting("general.overdue_report_sent_back_days").catch(() => SENT_BACK_DAYS_DEFAULT);
    const since = sent.reduce((min, row) => (indiaDayOf(row.sentBackAt!) < min ? indiaDayOf(row.sentBackAt!) : min), indiaDayOf(now));
    const calendar = await loadWorkingCalendar(undefined, since);
    // v1.127.0 (D-766): the respond-by the approver chose, else the day worked out as before.
    respondBy = new Map(sent.map((row) => [row.requestId, row.respondByAt ? indiaDayOf(row.respondByAt) : sentBackRespondBy(row.sentBackAt!, n || SENT_BACK_DAYS_DEFAULT, calendar)]));
  }
  const items = rows.map((row) => ({
    kind: row.kind,
    requestId: row.requestId,
    departmentId: row.departmentId,
    departmentName: row.departmentName,
    priority: row.priority,
    dueDay: deskDueDay({ kind: row.kind, stepDueAt: row.stepDueAt, formDueDay: row.formDueDay, respondBy: respondBy.get(row.requestId) ?? null }),
  }));
  return { items, truncated };
}

export async function loadPendingOverview(user: AuthenticatedUser, chip: DeskChip, now = new Date()): Promise<PendingOverview> {
  const [{ items, truncated }, access] = await Promise.all([deskItems(user, now), navAccess(user)]);
  const counts = deskCounts(items);
  return {
    chip,
    counts,
    matrix: buildDeskMatrix(items, chip),
    chart: deskChart(items, now),
    truncated,
    visible: !isHiddenHref("/users/queue", access.hidden) || counts.all > 0,
  };
}
