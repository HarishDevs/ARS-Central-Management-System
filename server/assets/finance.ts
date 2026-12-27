import "server-only";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { AssetError, asResult, getAssetSettings, todayIndia, type AssetResult } from "@/server/assets/core";
import { annualSchedule, bookValueOn, fyOf, monthIndex, monthOf, monthText, parseDay, projectSchedule, type DepParams, type MonthRow, type YearRow } from "@/server/assets/depreciation";
import { parseMoney, parseRate, toDecimal, type Paise } from "@/server/assets/money";
import { can } from "@/server/assets/permissions";
import { raiseAssetApproval } from "@/server/assets/approvals";
import type { AssetActor } from "@/server/assets/context";

// v1.128.0 (spec §10, D-779..D-782): book depreciation periods.
// - Finance computes a month (DRAFT): one REGULAR entry per depreciating
//   asset from the same schedule used for forecasts; if what is already
//   posted differs from the schedule (an asset's cost or settings changed
//   after an approved period, or the first period computed is after the
//   asset started), the difference posts as a separate ADJUSTMENT entry with
//   a note. Approved periods are never recalculated.
// - Months are computed in order: every earlier computed month must be locked.
// - Finance sends the month for approval (approval type ASSET_DEPRECIATION);
//   on approval it is LOCKED for ever (approval-sync.ts).

type AssetDepRow = RowDataPacket & {
  id: number;
  asset_tag: string | null;
  name: string;
  dep_method: "SLM" | "WDV" | "NONE";
  capitalized_cost: string | null;
  residual_value: string | null;
  useful_life_months: number | null;
  wdv_rate_percent: string | null;
  pro_rata: "DAY" | "MONTH";
  dep_start_date: Date | string | null;
  opening_accumulated_dep: string;
  opening_as_of: Date | string | null;
  disposed_at: Date | null;
};

const day = (value: Date | string | null): string | null => (value === null ? null : typeof value === "string" ? value.slice(0, 10) : value.toISOString().slice(0, 10));
const indiaDay = (value: Date | null): string | null => (value === null ? null : todayIndia(value));

export function paramsOf(row: AssetDepRow, fyStartMonth: number): DepParams | null {
  const cost = row.capitalized_cost === null ? null : parseMoney(row.capitalized_cost);
  const start = day(row.dep_start_date);
  if (row.dep_method === "NONE" || cost === null || cost <= 0n || !start) return null;
  return {
    method: row.dep_method,
    cost,
    residual: row.residual_value === null ? 0n : parseMoney(row.residual_value) ?? 0n,
    lifeMonths: Number(row.useful_life_months ?? 0),
    wdvRate: row.wdv_rate_percent === null ? null : parseRate(row.wdv_rate_percent),
    proRata: row.pro_rata,
    depStart: start,
    openingAccum: parseMoney(row.opening_accumulated_dep) ?? 0n,
    openingAsOf: day(row.opening_as_of),
    disposedOn: indiaDay(row.disposed_at),
    fyStartMonth,
  };
}

const DEP_COLUMNS = "id, asset_tag, name, dep_method, capitalized_cost, residual_value, useful_life_months, wdv_rate_percent, pro_rata, dep_start_date, opening_accumulated_dep, opening_as_of, disposed_at";

export async function assetBookValueOn(assetId: number, date: string, db: Queryable = getDbPool()): Promise<Paise | null> {
  const [rows] = await db.query<AssetDepRow[]>(`SELECT ${DEP_COLUMNS} FROM assets WHERE id = ?`, [assetId]);
  const row = rows[0];
  if (!row) return null;
  const settings = await getAssetSettings(db);
  const params = paramsOf(row, settings.fyStartMonth);
  if (!params) {
    const cost = row.capitalized_cost === null ? null : parseMoney(row.capitalized_cost);
    return cost === null ? null : cost - (parseMoney(row.opening_accumulated_dep) ?? 0n);
  }
  if (parseDay(date) < parseDay(params.depStart)) return params.cost - params.openingAccum;
  return bookValueOn({ ...params, disposedOn: null }, date).nbv;
}

export interface AssetSchedule {
  monthly: MonthRow[];
  annual: YearRow[];
  posted: { month: string; kind: string; charge: string; closing: string; accumulated: string; status: string }[];
  params: DepParams | null;
}

// Forecast (whole life, up to 10 years) plus what has actually been posted.
export async function assetSchedule(assetId: number, db: Queryable = getDbPool()): Promise<AssetSchedule> {
  const [rows] = await db.query<AssetDepRow[]>(`SELECT ${DEP_COLUMNS} FROM assets WHERE id = ?`, [assetId]);
  const settings = await getAssetSettings(db);
  const params = rows[0] ? paramsOf(rows[0], settings.fyStartMonth) : null;
  const [posted] = await db.query<(RowDataPacket & { period_month: string; kind: string; charge: string; closing_value: string; accumulated: string; status: string })[]>(
    "SELECT p.period_month, e.kind, e.charge, e.closing_value, e.accumulated, p.status FROM asset_dep_entries e JOIN asset_dep_periods p ON p.id = e.period_id WHERE e.asset_id = ? ORDER BY p.period_month, e.id",
    [assetId],
  );
  let monthly: MonthRow[] = [];
  if (params) {
    const startIndex = monthIndex(monthOf(params.depStart));
    const lifeEnd = params.method === "SLM" ? startIndex + params.lifeMonths : startIndex + 119;
    monthly = projectSchedule(params, monthText(Math.min(lifeEnd, startIndex + 119)));
  }
  return { monthly, annual: annualSchedule(monthly), posted: posted.map((p) => ({ month: p.period_month, kind: p.kind, charge: String(p.charge), closing: String(p.closing_value), accumulated: String(p.accumulated), status: p.status })), params };
}

export interface PeriodRow {
  id: number;
  month: string;
  fy: string;
  status: "DRAFT" | "PENDING_APPROVAL" | "LOCKED" | "REJECTED";
  totalCharge: string;
  assetCount: number;
  requestId: number | null;
  requestNo: string | null;
  computedAt: Date | null;
  computedByName: string | null;
  lockedAt: Date | null;
  rowVersion: number;
}

export async function listPeriods(db: Queryable = getDbPool()): Promise<PeriodRow[]> {
  const [rows] = await db.query<(RowDataPacket & Record<string, unknown>)[]>(
    `SELECT p.*, r.request_no, u.name AS computed_by_name FROM asset_dep_periods p LEFT JOIN approval_requests r ON r.id = p.request_id LEFT JOIN users u ON u.id = p.computed_by ORDER BY p.period_month DESC LIMIT 240`,
  );
  return rows.map((row) => ({
    id: Number(row.id),
    month: String(row.period_month),
    fy: String(row.fy_label),
    status: row.status as PeriodRow["status"],
    totalCharge: String(row.total_charge),
    assetCount: Number(row.asset_count),
    requestId: row.request_id === null ? null : Number(row.request_id),
    requestNo: (row.request_no as string | null) ?? null,
    computedAt: (row.computed_at as Date | null) ?? null,
    computedByName: (row.computed_by_name as string | null) ?? null,
    lockedAt: (row.locked_at as Date | null) ?? null,
    rowVersion: Number(row.row_version),
  }));
}

export interface EntryRow {
  assetId: number;
  assetTag: string | null;
  assetName: string;
  kind: string;
  method: string;
  daysInUse: number;
  opening: string;
  charge: string;
  closing: string;
  accumulated: string;
  note: string | null;
}

export async function periodEntries(periodId: number, db: Queryable = getDbPool()): Promise<EntryRow[]> {
  const [rows] = await db.query<(RowDataPacket & Record<string, unknown>)[]>(
    "SELECT e.*, a.asset_tag, a.name FROM asset_dep_entries e JOIN assets a ON a.id = e.asset_id WHERE e.period_id = ? ORDER BY a.asset_tag, e.kind DESC",
    [periodId],
  );
  return rows.map((row) => ({
    assetId: Number(row.asset_id),
    assetTag: (row.asset_tag as string | null) ?? null,
    assetName: String(row.name),
    kind: String(row.kind),
    method: String(row.method),
    daysInUse: Number(row.days_in_use),
    opening: String(row.opening_value),
    charge: String(row.charge),
    closing: String(row.closing_value),
    accumulated: String(row.accumulated),
    note: (row.note as string | null) ?? null,
  }));
}

// Posted position of an asset before a month (latest locked entry).
async function postedBefore(assetId: number, month: string, conn: PoolConnection): Promise<{ accumulated: Paise; closing: Paise } | null> {
  const [rows] = await conn.query<(RowDataPacket & { accumulated: string; closing_value: string })[]>(
    "SELECT e.accumulated, e.closing_value FROM asset_dep_entries e JOIN asset_dep_periods p ON p.id = e.period_id WHERE e.asset_id = ? AND p.status = 'LOCKED' AND p.period_month < ? ORDER BY p.period_month DESC, e.id DESC LIMIT 1",
    [assetId, month],
  );
  const row = rows[0];
  return row ? { accumulated: parseMoney(row.accumulated) ?? 0n, closing: parseMoney(row.closing_value) ?? 0n } : null;
}

export async function computePeriod(month: string, actor: AssetActor): Promise<AssetResult<{ periodId: number; assets: number; total: string; adjustments: number }>> {
  if (!can(actor, "depreciation")) return { ok: false, code: "FORBIDDEN", message: "Only Finance computes depreciation." };
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return { ok: false, code: "INVALID", message: "Choose a month.", fieldErrors: { month: "Choose a month." } };
  if (month > monthOf(todayIndia())) return { ok: false, code: "INVALID", message: "A future month can't be computed.", fieldErrors: { month: "Choose this month or an earlier one." } };
  return asResult(() =>
    withTransaction(async (conn) => {
      const settings = await getAssetSettings(conn);
      // Serialise computations: the period row (created if missing) is locked first.
      await conn.query("INSERT IGNORE INTO asset_dep_periods (period_month, fy_label, book) VALUES (?, ?, 'BOOK')", [month, fyOf(month, settings.fyStartMonth).label]);
      const [periods] = await conn.query<(RowDataPacket & { id: number; status: string })[]>("SELECT id, status FROM asset_dep_periods WHERE book = 'BOOK' AND period_month = ? FOR UPDATE", [month]);
      const period = periods[0]!;
      if (period.status === "LOCKED") throw new AssetError("STATE", `${month} is approved and locked: it can't be computed again. Corrections post as adjustments in the next open month.`);
      if (period.status === "PENDING_APPROVAL") throw new AssetError("STATE", `${month} is waiting for approval.`);
      const [earlier] = await conn.query<(RowDataPacket & { period_month: string })[]>("SELECT period_month FROM asset_dep_periods WHERE book = 'BOOK' AND period_month < ? AND status <> 'LOCKED' ORDER BY period_month LIMIT 1", [month]);
      if (earlier[0]) throw new AssetError("STATE", `${earlier[0].period_month} isn't approved yet: months are computed and approved in order.`);
      await conn.query("DELETE FROM asset_dep_entries WHERE period_id = ?", [period.id]); // a DRAFT or REJECTED month's own entries only
      const monthStart = `${month}-01`;
      const [assets] = await conn.query<AssetDepRow[]>(
        `SELECT ${DEP_COLUMNS} FROM assets WHERE is_draft = FALSE AND deleted_at IS NULL AND dep_method <> 'NONE' AND capitalized_cost IS NOT NULL
           AND dep_start_date IS NOT NULL AND dep_start_date < DATE_ADD(?, INTERVAL 1 MONTH) AND (disposed_at IS NULL OR disposed_at >= ?) ORDER BY id`,
        [monthStart, monthStart],
      );
      let total = 0n;
      let count = 0;
      let adjustments = 0;
      for (const row of assets) {
        const params = paramsOf(row, settings.fyStartMonth);
        if (!params) continue;
        const rows = projectSchedule(params, month);
        const current = rows.find((r) => r.month === month);
        if (!current) continue;
        const expectedAccumBefore = current.accumulated - current.charge;
        const posted = (await postedBefore(row.id, month, conn)) ?? { accumulated: params.openingAccum, closing: params.cost - params.openingAccum };
        // Book value is always cost − accumulated: after a cost change the opening follows the new cost (D-781).
        let opening = params.cost - posted.accumulated;
        let accumulated = posted.accumulated;
        const diff = expectedAccumBefore - posted.accumulated;
        if (diff !== 0n) {
          await conn.query<ResultSetHeader>(
            "INSERT INTO asset_dep_entries (period_id, asset_id, kind, method, days_in_use, opening_value, charge, closing_value, accumulated, note) VALUES (?, ?, 'ADJUSTMENT', ?, 0, ?, ?, ?, ?, ?)",
            [period.id, row.id, params.method, toDecimal(opening), toDecimal(diff), toDecimal(opening - diff), toDecimal(accumulated + diff), posted.accumulated === params.openingAccum && !(await hasLocked(row.id, conn)) ? "Catch-up to the schedule (months before the first computed period)" : "Adjustment: the asset's cost or depreciation settings changed after an approved period"],
          );
          opening -= diff;
          accumulated += diff;
          total += diff;
          adjustments += 1;
        }
        if (current.charge === 0n && diff === 0n) continue;
        const closing = opening - current.charge;
        accumulated += current.charge;
        await conn.query<ResultSetHeader>(
          "INSERT INTO asset_dep_entries (period_id, asset_id, kind, method, days_in_use, opening_value, charge, closing_value, accumulated) VALUES (?, ?, 'REGULAR', ?, ?, ?, ?, ?, ?)",
          [period.id, row.id, params.method, current.daysInUse, toDecimal(opening), toDecimal(current.charge), toDecimal(closing), toDecimal(accumulated)],
        );
        total += current.charge;
        count += 1;
      }
      await conn.query("UPDATE asset_dep_periods SET status = 'DRAFT', total_charge = ?, asset_count = ?, computed_by = ?, computed_at = UTC_TIMESTAMP(), request_id = NULL, row_version = row_version + 1 WHERE id = ?", [toDecimal(total), count, actor.id, period.id]);
      await recordAudit({ actorUserId: actor.id, action: "ASSET_DEPRECIATION_COMPUTED", entityType: "ASSET_DEP_PERIOD", entityId: period.id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { month, assets: count, total: toDecimal(total), adjustments } }, conn);
      return { periodId: period.id, assets: count, total: toDecimal(total), adjustments };
    }),
  );
}

async function hasLocked(assetId: number, conn: PoolConnection): Promise<boolean> {
  const [rows] = await conn.query<RowDataPacket[]>("SELECT 1 FROM asset_dep_entries e JOIN asset_dep_periods p ON p.id = e.period_id AND p.status = 'LOCKED' WHERE e.asset_id = ? LIMIT 1", [assetId]);
  return rows.length > 0;
}

export async function submitPeriod(periodId: number, rowVersion: number, actor: AssetActor): Promise<AssetResult<{ requestNo: string }>> {
  if (!can(actor, "depreciation")) return { ok: false, code: "FORBIDDEN", message: "Only Finance sends depreciation for approval." };
  const marked = await asResult(() =>
    withTransaction(async (conn) => {
      const [rows] = await conn.query<(RowDataPacket & { status: string; period_month: string; total_charge: string; asset_count: number; row_version: number })[]>("SELECT status, period_month, total_charge, asset_count, row_version FROM asset_dep_periods WHERE id = ? FOR UPDATE", [periodId]);
      const period = rows[0];
      if (!period) throw new AssetError("NOT_FOUND", "Period not found.");
      if (period.row_version !== rowVersion) throw new AssetError("CONFLICT", "The period was recomputed after you opened it. Check the new figures and try again.");
      if (period.status !== "DRAFT") throw new AssetError("STATE", "Only a computed (draft) month can be sent for approval.");
      await conn.query("UPDATE asset_dep_periods SET status = 'PENDING_APPROVAL', row_version = row_version + 1 WHERE id = ?", [periodId]);
      return period;
    }),
  );
  if (!marked.ok) return marked;
  const period = marked.value;
  const raised = await raiseAssetApproval("DEPRECIATION", periodId, { title: `Book depreciation ${period.period_month}`, asset: `Period ${period.period_month} (${period.asset_count} assets)`, details: `Book depreciation for ${period.period_month}: ${period.asset_count} assets, total ₹${period.total_charge}. Once approved the month is locked.`, amount: String(period.total_charge), path: `/users/it-assets/finance?period=${periodId}` }, actor);
  if (!raised.ok) return { ok: false, code: "STATE", message: raised.message };
  return { ok: true, value: { requestNo: raised.requestNo }, message: `${period.period_month} sent for approval (${raised.requestNo}).` };
}
