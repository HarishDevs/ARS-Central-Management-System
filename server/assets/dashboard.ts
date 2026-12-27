import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { getAssetSettings, todayIndia } from "@/server/assets/core";
import { can, type AssetViewer } from "@/server/assets/permissions";
import { AGE_BUCKETS, ageBucket, lastMonths, type AgeBucket } from "@/features/assets/dashboard/buckets";

// v1.128.0 (spec §15): the IT Assets dashboard, every number read from the
// database (nothing static). The register is counted as it stands: drafts
// and disposed assets are left out of the totals (drafts are shown apart).
// Money (purchase value, accumulated depreciation, book value, repair costs,
// depreciation charge) is worked out only for people with view_financial:
// for anyone else those queries are never run. Book values come from the
// LOCKED depreciation entries (the same rule as the register's BOOK_SQL).

const LIVE = "a.deleted_at IS NULL AND a.is_draft = FALSE AND a.status <> 'DISPOSED'";
const BOOK_SQL = `COALESCE((SELECT e.closing_value FROM asset_dep_entries e JOIN asset_dep_periods p ON p.id = e.period_id AND p.status = 'LOCKED' WHERE e.asset_id = a.id ORDER BY p.period_month DESC, e.id DESC LIMIT 1), a.capitalized_cost - a.opening_accumulated_dep)`;
const ACCUM_SQL = `COALESCE((SELECT e.accumulated FROM asset_dep_entries e JOIN asset_dep_periods p ON p.id = e.period_id AND p.status = 'LOCKED' WHERE e.asset_id = a.id ORDER BY p.period_month DESC, e.id DESC LIMIT 1), a.opening_accumulated_dep)`;

export interface CountRow {
  id: number | null;
  label: string;
  count: number;
}

export interface AssetDashboard {
  today: string;
  warrantyDays: number;
  amcDays: number;
  total: number;
  drafts: number;
  byStatus: Record<string, number>;
  warrantyExpiring: number;
  amcExpiring: number;
  unverified: number;
  departments: CountRow[];
  locations: CountRow[];
  categories: CountRow[];
  conditions: { key: string; count: number }[];
  ageing: { key: AgeBucket; label: string; count: number }[];
  months: string[];
  purchasedCount: number[];
  // Financial viewers only (null for everyone else: never computed).
  finance: {
    purchaseValue: string;
    accumulatedDep: string;
    netBookValue: string;
    purchasedValue: string[]; // per month, DECIMAL text
    maintenanceCost: string[]; // per month
    depreciationCharge: (string | null)[]; // per month: the locked period's total, null if not locked
  } | null;
}

type Row = RowDataPacket & Record<string, unknown>;
const num = (value: unknown) => Number(value ?? 0);
const dec = (value: unknown) => (value === null || value === undefined ? "0.00" : String(value));
const dateText = (value: unknown): string | null => (value === null || value === undefined ? null : value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));

async function grouped(db: Queryable, idColumn: string, nameSql: string, join: string): Promise<CountRow[]> {
  const [rows] = await db.query<Row[]>(`SELECT ${idColumn} AS id, ${nameSql} AS label, COUNT(*) AS n FROM assets a ${join} WHERE ${LIVE} GROUP BY ${idColumn}, ${nameSql} ORDER BY n DESC, label LIMIT 12`);
  return rows.map((row) => ({ id: row.id === null ? null : Number(row.id), label: String(row.label), count: num(row.n) }));
}

export async function assetDashboard(viewer: AssetViewer, db: Queryable = getDbPool()): Promise<AssetDashboard> {
  const settings = await getAssetSettings(db);
  const today = todayIndia();
  const months = lastMonths(today, 12);
  const first = `${months[0]}-01`;
  const financial = can(viewer, "view_financial");

  const [[statusRows], [draftRows], [warrantyRows], [amcRows], [unverifiedRows], departments, locations, categories, [conditionRows], [purchaseRows], [ageRows]] = await Promise.all([
    db.query<Row[]>(`SELECT a.status, COUNT(*) AS n FROM assets a WHERE a.deleted_at IS NULL AND a.is_draft = FALSE GROUP BY a.status`),
    db.query<Row[]>("SELECT COUNT(*) AS n FROM assets a WHERE a.deleted_at IS NULL AND a.is_draft = TRUE"),
    db.query<Row[]>(`SELECT COUNT(*) AS n FROM assets a WHERE ${LIVE} AND a.status <> 'RETIRED' AND a.warranty_end BETWEEN UTC_DATE() AND DATE_ADD(UTC_DATE(), INTERVAL ? DAY)`, [settings.warrantyAlertDays]),
    db.query<Row[]>("SELECT COUNT(*) AS n FROM asset_contracts WHERE active = TRUE AND end_date BETWEEN UTC_DATE() AND DATE_ADD(UTC_DATE(), INTERVAL ? DAY)", [settings.amcAlertDays]),
    db.query<Row[]>(`SELECT COUNT(*) AS n FROM assets a WHERE ${LIVE} AND a.location_verified = FALSE`),
    grouped(db, "a.department_id", "COALESCE(d.name, 'No department')", "LEFT JOIN departments d ON d.id = a.department_id"),
    grouped(db, "a.location_id", "COALESCE(l.name, 'No location')", "LEFT JOIN asset_locations l ON l.id = a.location_id"),
    grouped(db, "a.category_id", "c.name", "JOIN asset_categories c ON c.id = a.category_id"),
    db.query<Row[]>(`SELECT a.asset_condition AS k, COUNT(*) AS n FROM assets a WHERE ${LIVE} GROUP BY a.asset_condition`),
    db.query<Row[]>(
      `SELECT DATE_FORMAT(a.purchase_date, '%Y-%m') AS ym, COUNT(*) AS n${financial ? ", COALESCE(SUM(a.purchase_cost), 0) AS v" : ""}
         FROM assets a WHERE a.deleted_at IS NULL AND a.is_draft = FALSE AND a.purchase_date >= ? GROUP BY ym`,
      [first],
    ),
    db.query<Row[]>(`SELECT a.purchase_date AS d, COUNT(*) AS n FROM assets a WHERE ${LIVE} GROUP BY a.purchase_date`),
  ]);

  const byStatus: Record<string, number> = {};
  for (const row of statusRows) byStatus[String(row.status)] = num(row.n);
  const total = Object.entries(byStatus).reduce((sum, [status, n]) => (status === "DISPOSED" ? sum : sum + n), 0);

  const purchaseByMonth = new Map(purchaseRows.map((row) => [String(row.ym), row]));
  const ageCounts = new Map<AgeBucket, number>();
  for (const row of ageRows) {
    const bucket = ageBucket(dateText(row.d), today);
    ageCounts.set(bucket, (ageCounts.get(bucket) ?? 0) + num(row.n));
  }

  let finance: AssetDashboard["finance"] = null;
  if (financial) {
    const [[totals], [maintRows], [depRows]] = await Promise.all([
      db.query<Row[]>(`SELECT COALESCE(SUM(a.purchase_cost), 0) AS pv, COALESCE(SUM(${ACCUM_SQL}), 0) AS acc, COALESCE(SUM(${BOOK_SQL}), 0) AS nbv FROM assets a WHERE ${LIVE}`),
      db.query<Row[]>(
        "SELECT DATE_FORMAT(COALESCE(m.closed_at, m.created_at), '%Y-%m') AS ym, COALESCE(SUM(m.cost), 0) AS v FROM asset_maintenance m WHERE m.status <> 'CANCELLED' AND COALESCE(m.closed_at, m.created_at) >= ? GROUP BY ym",
        [first],
      ),
      db.query<Row[]>("SELECT period_month AS m, total_charge AS v FROM asset_dep_periods WHERE status = 'LOCKED' AND period_month >= ?", [months[0]]),
    ]);
    const maintByMonth = new Map(maintRows.map((row) => [String(row.ym), dec(row.v)]));
    const depByMonth = new Map(depRows.map((row) => [String(row.m), dec(row.v)]));
    finance = {
      purchaseValue: dec(totals[0]?.pv),
      accumulatedDep: dec(totals[0]?.acc),
      netBookValue: dec(totals[0]?.nbv),
      purchasedValue: months.map((month) => dec(purchaseByMonth.get(month)?.v)),
      maintenanceCost: months.map((month) => maintByMonth.get(month) ?? "0.00"),
      depreciationCharge: months.map((month) => depByMonth.get(month) ?? null),
    };
  }

  return {
    today,
    warrantyDays: settings.warrantyAlertDays,
    amcDays: settings.amcAlertDays,
    total,
    drafts: num(draftRows[0]?.n),
    byStatus,
    warrantyExpiring: num(warrantyRows[0]?.n),
    amcExpiring: num(amcRows[0]?.n),
    unverified: num(unverifiedRows[0]?.n),
    departments,
    locations,
    categories,
    conditions: conditionRows.map((row) => ({ key: String(row.k), count: num(row.n) })),
    ageing: AGE_BUCKETS.map((bucket) => ({ key: bucket.key, label: bucket.label, count: ageCounts.get(bucket.key) ?? 0 })),
    months,
    purchasedCount: months.map((month) => num(purchaseByMonth.get(month)?.n)),
    finance,
  };
}
