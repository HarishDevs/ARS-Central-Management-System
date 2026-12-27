import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { featureOn } from "@/server/settings/features";
import { can } from "@/server/assets/permissions";

// v1.128.0: the "IT Assets" source of the CMS calendar (reuse of the
// calendar, not a second one). Only while the IT Assets switch is on.
//   - everyone: the expected return date of each asset they hold now;
//   - IT Assets staff (can view_all): warranty ends, AMC / extended-warranty
//     contract ends, licence and subscription renewals, maintenance due
//     dates and audit due dates.
// Every query is bounded to the requested India dates (DATE columns) and
// capped. Titles carry no costs. Not synced to Google Calendar (the sync
// reads server/calendar/sources.ts only).

export type AssetCalendarType = "RETURN" | "WARRANTY" | "CONTRACT" | "LICENCE" | "MAINTENANCE" | "AUDIT";
export interface AssetCalendarEntry {
  key: string; // e.g. ASSET_WARRANTY:12
  type: AssetCalendarType;
  day: string; // YYYY-MM-DD (India)
  ref: string | null;
  title: string;
  href: string;
}

const CAP = 200;
type Row = RowDataPacket & Record<string, unknown>;
// DATE columns come back as UTC midnight (the pool uses timezone "Z").
const day = (value: unknown): string => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));

// Pure: one row to an entry.
export function assetCalendarEntry(type: AssetCalendarType, row: { id: number; day: string; ref: string | null; name: string; targetId?: number }): AssetCalendarEntry {
  const words: Record<AssetCalendarType, string> = {
    RETURN: "Return due",
    WARRANTY: "Warranty ends",
    CONTRACT: "Contract ends",
    LICENCE: "Renewal due",
    MAINTENANCE: "Maintenance due",
    AUDIT: "Audit due",
  };
  const path: Record<AssetCalendarType, string> = {
    RETURN: "",
    WARRANTY: "",
    CONTRACT: "contracts/",
    LICENCE: "licences/",
    MAINTENANCE: "maintenance/",
    AUDIT: "audits/",
  };
  return { key: `ASSET_${type}:${row.id}`, type, day: row.day, ref: row.ref, title: `${words[type]}: ${row.name}`.slice(0, 200), href: `/users/it-assets/${path[type]}${row.targetId ?? row.id}` };
}

export async function assetCalendarEntries(user: { id: number; roles: readonly string[] }, range: { from: string; to: string }, db: Queryable = getDbPool()): Promise<AssetCalendarEntry[]> {
  if (!(await featureOn("it_assets", user))) return [];
  const out: AssetCalendarEntry[] = [];
  const between = [range.from, range.to];

  // Everyone: assets they hold, by expected return date.
  const [returns] = await db.query<Row[]>(
    `SELECT al.id, al.asset_id, al.expected_return_on, a.asset_tag, a.name FROM asset_allocations al JOIN assets a ON a.id = al.asset_id
      WHERE al.user_id = ? AND al.end_at IS NULL AND a.deleted_at IS NULL AND al.expected_return_on BETWEEN ? AND ?
      ORDER BY al.expected_return_on LIMIT ${CAP}`,
    [user.id, ...between],
  );
  for (const row of returns) out.push(assetCalendarEntry("RETURN", { id: Number(row.id), day: day(row.expected_return_on), ref: row.asset_tag ? String(row.asset_tag) : null, name: String(row.name), targetId: Number(row.asset_id) }));

  if (!can(user, "view_all")) return out;

  const [warranties] = await db.query<Row[]>(
    `SELECT id, warranty_end, asset_tag, name FROM assets
      WHERE deleted_at IS NULL AND is_draft = FALSE AND archived_at IS NULL AND status NOT IN ('RETIRED', 'DISPOSED') AND warranty_end BETWEEN ? AND ?
      ORDER BY warranty_end LIMIT ${CAP}`,
    between,
  );
  for (const row of warranties) out.push(assetCalendarEntry("WARRANTY", { id: Number(row.id), day: day(row.warranty_end), ref: row.asset_tag ? String(row.asset_tag) : null, name: String(row.name) }));

  const [contracts] = await db.query<Row[]>(
    `SELECT c.id, c.end_date, c.contract_no, c.kind, v.name AS vendor_name FROM asset_contracts c JOIN asset_vendors v ON v.id = c.vendor_id
      WHERE c.active = TRUE AND c.end_date BETWEEN ? AND ? ORDER BY c.end_date LIMIT ${CAP}`,
    between,
  );
  for (const row of contracts) out.push(assetCalendarEntry("CONTRACT", { id: Number(row.id), day: day(row.end_date), ref: String(row.contract_no), name: `${row.kind === "AMC" ? "AMC" : "Extended warranty"}, ${String(row.vendor_name)}` }));

  const [licences] = await db.query<Row[]>(
    `SELECT id, renewal_date, license_no, name FROM asset_licenses WHERE status = 'ACTIVE' AND renewal_date BETWEEN ? AND ? ORDER BY renewal_date LIMIT ${CAP}`,
    between,
  );
  for (const row of licences) out.push(assetCalendarEntry("LICENCE", { id: Number(row.id), day: day(row.renewal_date), ref: String(row.license_no), name: String(row.name) }));

  const [maintenance] = await db.query<Row[]>(
    `SELECT m.id, m.due_on, m.maint_no, a.asset_tag, a.name FROM asset_maintenance m JOIN assets a ON a.id = m.asset_id
      WHERE m.status IN ('OPEN', 'IN_PROGRESS') AND m.due_on BETWEEN ? AND ? ORDER BY m.due_on LIMIT ${CAP}`,
    between,
  );
  for (const row of maintenance) out.push(assetCalendarEntry("MAINTENANCE", { id: Number(row.id), day: day(row.due_on), ref: String(row.maint_no), name: `${row.asset_tag ? `${String(row.asset_tag)} ` : ""}${String(row.name)}` }));

  const [audits] = await db.query<Row[]>(
    `SELECT id, due_on, audit_no, title FROM asset_audits WHERE status IN ('PLANNED', 'IN_PROGRESS') AND due_on BETWEEN ? AND ? ORDER BY due_on LIMIT ${CAP}`,
    between,
  );
  for (const row of audits) out.push(assetCalendarEntry("AUDIT", { id: Number(row.id), day: day(row.due_on), ref: String(row.audit_no), name: String(row.title) }));

  return out;
}
