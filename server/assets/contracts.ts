import "server-only";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { AssetError, appendEvent, asResult, getAssetSettings, lockAssets, todayIndia, type AssetResult } from "@/server/assets/core";
import { can, type AssetViewer } from "@/server/assets/permissions";
import { parseMoney, toDecimal } from "@/server/assets/money";
import { addDaysIso, CONTRACT_KINDS, isIsoDate } from "@/features/assets/ops/rules";
import type { AssetActor } from "@/server/assets/context";

// v1.128.0 (spec §4 modules 14, 15): the warranty view (each asset's own
// warranty end) and the AMC / extended-warranty contracts that cover one or
// more assets. Everyone on the IT Assets staff sees them; "maintenance"
// changes them; contract costs are financial (view_financial only, removed
// on the server). Adding or removing a covered asset is written to that
// asset's history.

type Row = RowDataPacket & Record<string, unknown>;
const day = (value: unknown): string | null => (value === null || value === undefined ? null : value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));

export interface WarrantyRow {
  id: number;
  assetTag: string | null;
  name: string;
  status: string;
  categoryName: string;
  holderName: string | null;
  warrantyEnd: string;
  vendorName: string | null;
  contractEnd: string | null;
}

export async function listWarranty(viewer: AssetViewer, view: "expiring" | "expired" | "active", db: Queryable = getDbPool()): Promise<{ rows: WarrantyRow[]; days: number }> {
  const settings = await getAssetSettings(db);
  if (!can(viewer, "view_all")) return { rows: [], days: settings.warrantyAlertDays };
  const today = todayIndia();
  const until = addDaysIso(today, settings.warrantyAlertDays);
  const where = view === "expiring" ? "a.warranty_end BETWEEN ? AND ?" : view === "expired" ? "a.warranty_end < ?" : "a.warranty_end >= ?";
  const params = view === "expiring" ? [today, until] : [today];
  const [rows] = await db.query<Row[]>(
    `SELECT a.id, a.asset_tag, a.name, a.status, c.name AS category_name, u.name AS holder_name, a.warranty_end, v.name AS vendor_name,
            (SELECT MAX(k.end_date) FROM asset_contract_items i JOIN asset_contracts k ON k.id = i.contract_id WHERE i.asset_id = a.id AND k.active = TRUE) AS contract_end
       FROM assets a JOIN asset_categories c ON c.id = a.category_id LEFT JOIN users u ON u.id = a.custodian_user_id LEFT JOIN asset_vendors v ON v.id = a.vendor_id
      WHERE a.deleted_at IS NULL AND a.is_draft = FALSE AND a.status NOT IN ('DISPOSED') AND a.warranty_end IS NOT NULL AND ${where}
      ORDER BY a.warranty_end ${view === "expired" ? "DESC" : "ASC"}, a.id LIMIT 1000`,
    params,
  );
  return {
    days: settings.warrantyAlertDays,
    rows: rows.map((row) => ({
      id: Number(row.id),
      assetTag: (row.asset_tag as string | null) ?? null,
      name: String(row.name),
      status: String(row.status),
      categoryName: String(row.category_name),
      holderName: (row.holder_name as string | null) ?? null,
      warrantyEnd: day(row.warranty_end) ?? "",
      vendorName: (row.vendor_name as string | null) ?? null,
      contractEnd: day(row.contract_end),
    })),
  };
}

export interface ContractRow {
  id: number;
  contractNo: string;
  kind: string;
  vendorId: number;
  vendorName: string;
  startDate: string;
  endDate: string;
  cost: string | null; // null when withheld
  coverage: string | null;
  visitsPerYear: number | null;
  active: boolean;
  assetCount: number;
  state: "ACTIVE" | "EXPIRING" | "EXPIRED" | "UPCOMING" | "INACTIVE";
}

function stateOf(row: { active: boolean; startDate: string; endDate: string }, today: string, alertDays: number): ContractRow["state"] {
  if (!row.active) return "INACTIVE";
  if (row.endDate < today) return "EXPIRED";
  if (row.startDate > today) return "UPCOMING";
  return row.endDate <= addDaysIso(today, alertDays) ? "EXPIRING" : "ACTIVE";
}

const CONTRACT_SQL = `SELECT k.*, v.name AS vendor_name, (SELECT COUNT(*) FROM asset_contract_items i WHERE i.contract_id = k.id) AS asset_count FROM asset_contracts k JOIN asset_vendors v ON v.id = k.vendor_id`;

function toContract(row: Row, mayMoney: boolean, today: string, alertDays: number): ContractRow {
  const base = { active: Boolean(row.active), startDate: day(row.start_date) ?? "", endDate: day(row.end_date) ?? "" };
  return {
    id: Number(row.id),
    contractNo: String(row.contract_no),
    kind: String(row.kind),
    vendorId: Number(row.vendor_id),
    vendorName: String(row.vendor_name),
    ...base,
    cost: mayMoney ? String(row.cost) : null,
    coverage: (row.coverage as string | null) ?? null,
    visitsPerYear: row.visits_per_year === null ? null : Number(row.visits_per_year),
    assetCount: Number(row.asset_count ?? 0),
    state: stateOf(base, today, alertDays),
  };
}

export async function listContracts(viewer: AssetViewer, filter: { state?: string; vendorId?: number | null } = {}, db: Queryable = getDbPool()): Promise<ContractRow[]> {
  if (!can(viewer, "view_all")) return [];
  const settings = await getAssetSettings(db);
  const today = todayIndia();
  const params: unknown[] = [];
  const parts = ["1 = 1"];
  if (filter.vendorId) {
    parts.push("k.vendor_id = ?");
    params.push(filter.vendorId);
  }
  const [rows] = await db.query<Row[]>(`${CONTRACT_SQL} WHERE ${parts.join(" AND ")} ORDER BY k.end_date ASC, k.id LIMIT 1000`, params);
  const list = rows.map((row) => toContract(row, can(viewer, "view_financial"), today, settings.amcAlertDays));
  return filter.state && filter.state !== "ALL" ? list.filter((row) => row.state === filter.state) : list;
}

export interface ContractDetail extends ContractRow {
  items: { assetId: number; assetTag: string | null; name: string; status: string; warrantyEnd: string | null; addedAt: Date }[];
}

export async function getContract(id: number, viewer: AssetViewer, db: Queryable = getDbPool()): Promise<ContractDetail | null> {
  if (!can(viewer, "view_all")) return null;
  const settings = await getAssetSettings(db);
  const [rows] = await db.query<Row[]>(`${CONTRACT_SQL} WHERE k.id = ?`, [id]);
  if (!rows[0]) return null;
  const [items] = await db.query<Row[]>(
    "SELECT a.id, a.asset_tag, a.name, a.status, a.warranty_end, i.added_at FROM asset_contract_items i JOIN assets a ON a.id = i.asset_id WHERE i.contract_id = ? AND a.deleted_at IS NULL ORDER BY a.asset_tag",
    [id],
  );
  return {
    ...toContract(rows[0], can(viewer, "view_financial"), todayIndia(), settings.amcAlertDays),
    items: items.map((row) => ({ assetId: Number(row.id), assetTag: (row.asset_tag as string | null) ?? null, name: String(row.name), status: String(row.status), warrantyEnd: day(row.warranty_end), addedAt: row.added_at as Date })),
  };
}

export interface ContractInput {
  contractNo: string;
  kind: string;
  vendorId: number | null;
  startDate: string;
  endDate: string;
  cost: string;
  coverage: string;
  visitsPerYear: string;
  active: boolean;
}

export async function saveContract(id: number | null, input: ContractInput, actor: AssetActor): Promise<AssetResult<{ id: number }>> {
  if (!can(actor, "maintenance")) return { ok: false, code: "FORBIDDEN", message: "You can't change contracts." };
  const errors: Record<string, string> = {};
  const contractNo = input.contractNo.trim();
  if (contractNo.length < 2 || contractNo.length > 60) errors.contractNo = "Use 2 to 60 characters.";
  const kind = input.kind.trim().toUpperCase();
  if (!(CONTRACT_KINDS as readonly string[]).includes(kind)) errors.kind = "Choose AMC or Extended warranty.";
  if (!input.vendorId) errors.vendorId = "Choose the vendor.";
  if (!isIsoDate(input.startDate)) errors.startDate = "Use a real date.";
  if (!isIsoDate(input.endDate)) errors.endDate = "Use a real date.";
  else if (isIsoDate(input.startDate) && input.endDate < input.startDate) errors.endDate = "The contract can't end before it starts.";
  const mayMoney = can(actor, "view_financial");
  let cost: string | null = null;
  if (mayMoney) {
    const value = input.cost.trim() ? parseMoney(input.cost) : 0n;
    if (value === null || value < 0n) errors.cost = "Use an amount like 25000 or 25000.50.";
    else cost = toDecimal(value);
  }
  const visits = input.visitsPerYear.trim();
  if (visits && (!/^\d{1,3}$/.test(visits) || Number(visits) > 365)) errors.visitsPerYear = "Use a whole number up to 365.";
  if (input.coverage.trim().length > 1000) errors.coverage = "Use 1,000 characters or fewer.";
  if (Object.keys(errors).length) return { ok: false, code: "INVALID", message: "Check the highlighted fields.", fieldErrors: errors };
  return asResult(
    () =>
      withTransaction(async (conn) => {
        const [vendor] = await conn.query<Row[]>("SELECT id, active FROM asset_vendors WHERE id = ?", [input.vendorId]);
        if (!vendor[0] || (!vendor[0].active && id === null)) throw new AssetError("INVALID", "Check the highlighted fields.", { vendorId: "Choose an active vendor." });
        const [clash] = await conn.query<Row[]>("SELECT id FROM asset_contracts WHERE vendor_id = ? AND contract_no = ? AND id <> ?", [input.vendorId, contractNo, id ?? 0]);
        if (clash[0]) throw new AssetError("INVALID", "Check the highlighted fields.", { contractNo: "This vendor already has a contract with this number." });
        const columns: Record<string, unknown> = { contract_no: contractNo, kind, vendor_id: input.vendorId, start_date: input.startDate, end_date: input.endDate, coverage: input.coverage.trim() || null, visits_per_year: visits ? Number(visits) : null, active: input.active };
        if (cost !== null) columns.cost = cost;
        const keys = Object.keys(columns);
        // The audit keeps the cost out (the log is read more widely than the figure).
        const logged = { ...columns, cost: cost === null ? undefined : "changed or set" };
        if (id === null) {
          const [result] = await conn.query<ResultSetHeader>(`INSERT INTO asset_contracts (${keys.map((k) => `\`${k}\``).join(", ")}, created_by) VALUES (${keys.map(() => "?").join(", ")}, ?)`, [...keys.map((k) => columns[k]), actor.id]);
          await recordAudit({ actorUserId: actor.id, action: "ASSET_CONTRACT_CREATED", entityType: "ASSET_CONTRACT", entityId: result.insertId, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { after: logged } }, conn);
          return { id: result.insertId };
        }
        const [rows] = await conn.query<Row[]>("SELECT contract_no, kind, vendor_id, start_date, end_date, coverage, visits_per_year, active FROM asset_contracts WHERE id = ? FOR UPDATE", [id]);
        if (!rows[0]) throw new AssetError("NOT_FOUND", "Not found.");
        await conn.query(`UPDATE asset_contracts SET ${keys.map((k) => `\`${k}\` = ?`).join(", ")}, updated_by = ? WHERE id = ?`, [...keys.map((k) => columns[k]), actor.id, id]);
        await recordAudit({ actorUserId: actor.id, action: "ASSET_CONTRACT_UPDATED", entityType: "ASSET_CONTRACT", entityId: id, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { before: { ...rows[0] }, after: logged } }, conn);
        return { id };
      }),
    id === null ? "Contract added." : "Contract saved.",
  );
}

// Covered assets are given by Asset ID (one per line or comma-separated).
export function parseTagList(raw: string): string[] {
  return [...new Set(raw.split(/[\s,;]+/).map((tag) => tag.trim().toUpperCase()).filter(Boolean))].slice(0, 500);
}

export async function addContractAssets(contractId: number, tagsText: string, actor: AssetActor): Promise<AssetResult<{ added: number }>> {
  if (!can(actor, "maintenance")) return { ok: false, code: "FORBIDDEN", message: "You can't change contracts." };
  const tags = parseTagList(tagsText);
  if (!tags.length) return { ok: false, code: "INVALID", message: "Give at least one Asset ID.", fieldErrors: { tags: "Give at least one Asset ID." } };
  return asResult(() =>
    withTransaction(async (conn) => {
      const [contracts] = await conn.query<Row[]>("SELECT id, contract_no, kind, end_date FROM asset_contracts WHERE id = ? FOR UPDATE", [contractId]);
      const contract = contracts[0];
      if (!contract) throw new AssetError("NOT_FOUND", "Not found.");
      const [found] = await conn.query<Row[]>("SELECT id, asset_tag FROM assets WHERE asset_tag IN (?) AND deleted_at IS NULL AND is_draft = FALSE", [tags]);
      const missing = tags.filter((tag) => !found.some((row) => String(row.asset_tag) === tag));
      if (missing.length) throw new AssetError("INVALID", `Not found: ${missing.slice(0, 20).join(", ")}${missing.length > 20 ? "…" : ""}`, { tags: `These Asset IDs weren't found: ${missing.slice(0, 20).join(", ")}` });
      const locked = await lockAssets(found.map((row) => Number(row.id)), conn);
      let added = 0;
      for (const asset of locked.values()) {
        if (asset.status === "DISPOSED") throw new AssetError("STATE", `${asset.assetTag} is disposed: it can't be covered.`);
        const [result] = await conn.query<ResultSetHeader>("INSERT IGNORE INTO asset_contract_items (contract_id, asset_id, added_by) VALUES (?, ?, ?)", [contractId, asset.id, actor.id]);
        if (result.affectedRows === 1) {
          added += 1;
          await appendEvent(asset.id, { type: "CONTRACT_COVERED", summary: `Covered by ${String(contract.kind) === "AMC" ? "AMC" : "extended warranty"} ${String(contract.contract_no)} (to ${day(contract.end_date)})`, actorId: actor.id, payload: { contractId } }, conn);
        }
      }
      await recordAudit({ actorUserId: actor.id, action: "ASSET_CONTRACT_ASSETS_ADDED", entityType: "ASSET_CONTRACT", entityId: contractId, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { added, tags } }, conn);
      return { added };
    }),
  ).then((result) => (result.ok ? { ...result, message: result.value.added ? `${result.value.added} asset${result.value.added === 1 ? "" : "s"} added.` : "Those assets were already covered." } : result));
}

export async function removeContractAsset(contractId: number, assetId: number, actor: AssetActor): Promise<AssetResult> {
  if (!can(actor, "maintenance")) return { ok: false, code: "FORBIDDEN", message: "You can't change contracts." };
  return asResult(
    () =>
      withTransaction(async (conn) => {
        const [contracts] = await conn.query<Row[]>("SELECT id, contract_no FROM asset_contracts WHERE id = ? FOR UPDATE", [contractId]);
        if (!contracts[0]) throw new AssetError("NOT_FOUND", "Not found.");
        const [result] = await conn.query<ResultSetHeader>("DELETE FROM asset_contract_items WHERE contract_id = ? AND asset_id = ?", [contractId, assetId]);
        if (result.affectedRows !== 1) throw new AssetError("NOT_FOUND", "Not found.");
        await appendEvent(assetId, { type: "CONTRACT_REMOVED", summary: `No longer covered by ${String(contracts[0].contract_no)}`, actorId: actor.id, payload: { contractId } }, conn);
        await recordAudit({ actorUserId: actor.id, action: "ASSET_CONTRACT_ASSET_REMOVED", entityType: "ASSET_CONTRACT", entityId: contractId, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { assetId } }, conn);
        return undefined;
      }),
    "Removed from the contract.",
  );
}
