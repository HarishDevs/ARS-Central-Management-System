import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { scopeSql } from "@/lib/db/repositories/assets.repository";
import { scopeFor } from "@/server/assets/permissions";
import { STATUS_LABEL, isStatus } from "@/server/assets/lifecycle";
import { teamOf } from "@/server/work/task-access";

// v1.128.0: Ctrl+K finds IT assets by Asset ID, name or serial number, with
// the register's own scope: IT Assets staff see all; everyone else the
// assets they hold and those held by their whole reporting tree. Drafts and
// deleted assets are never listed. The caller checks the feature switch.
export type QuickAsset = { id: number; assetTag: string; name: string; status: string };

export async function quickAssets(actor: { id: number; roles: readonly string[] }, q: string, limit = 5, db: Queryable = getDbPool()): Promise<QuickAsset[]> {
  const text = q.trim().slice(0, 100);
  if (text.length < 2) return [];
  const scope = scopeFor(actor, await teamOf(actor.id, db));
  const scoped = scopeSql(scope);
  const like = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const [rows] = await db.query<(RowDataPacket & { id: number; asset_tag: string; name: string; status: string })[]>(
    `SELECT a.id, a.asset_tag, a.name, a.status FROM assets a
      WHERE a.deleted_at IS NULL AND a.is_draft = FALSE AND a.asset_tag IS NOT NULL AND ${scoped.sql}
        AND (a.asset_tag LIKE ? OR a.name LIKE ? OR a.serial_no LIKE ?)
      ORDER BY (a.asset_tag = ?) DESC, a.status = 'DISPOSED', a.id DESC LIMIT ?`,
    [...scoped.params, like, like, like, text.toUpperCase(), Math.min(Math.max(limit, 1), 20)],
  );
  return rows.map((row) => ({ id: Number(row.id), assetTag: String(row.asset_tag), name: String(row.name), status: isStatus(row.status) ? STATUS_LABEL[row.status] : String(row.status) }));
}
