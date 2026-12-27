import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { withTransaction } from "@/lib/db/transaction";
import { recordAudit } from "@/lib/db/repositories/audit.repository";
import { appBaseUrl } from "@/lib/http/app-url";
import { appendEvent, asResult, type AssetResult } from "@/server/assets/core";
import { can } from "@/server/assets/permissions";
import { isStatus, type AssetStatus } from "@/server/assets/lifecycle";
import { qrText } from "@/features/assets/qr/parse";
import type { AssetActor } from "@/server/assets/context";

// v1.128.0 (spec §9, module 11): QR labels. Every registered asset has its
// own random, stable qr_token (unique in the database), so each label's QR
// is unique; the QR carries <app>/users/it-assets/q/<token> (no Asset ID,
// no person, nothing financial). Labels are for people who register assets.
// Printing is recorded (LABEL_PRINTED in each asset's history) only when the
// person confirms "Mark as printed", not on every view.

export const MAX_LABELS = 240; // 10 A4 sheets of 24

export interface LabelFilter {
  ids?: number[];
  categoryId?: number | null;
  locationId?: number | null;
  status?: AssetStatus | null;
}

export interface LabelItem {
  id: number;
  assetTag: string;
  name: string;
  qr: string;
  lastPrintedAt: Date | null;
}

export function parseIds(value: string | null | undefined): number[] {
  return [...new Set((value ?? "").split(/[,\s]+/).filter((part) => /^\d{1,10}$/.test(part)).map(Number))].filter((id) => id > 0).slice(0, MAX_LABELS);
}

export async function labelAssets(filter: LabelFilter, actor: AssetActor, db: Queryable = getDbPool()): Promise<{ items: LabelItem[]; total: number }> {
  if (!can(actor, "register")) return { items: [], total: 0 };
  const where = ["a.deleted_at IS NULL", "a.is_draft = FALSE", "a.asset_tag IS NOT NULL", "a.status <> 'DISPOSED'"];
  const params: unknown[] = [];
  if (filter.ids?.length) {
    where.push("a.id IN (?)");
    params.push(filter.ids);
  } else {
    if (filter.categoryId) {
      where.push("a.category_id = ?");
      params.push(filter.categoryId);
    }
    if (filter.locationId) {
      where.push("a.location_id = ?");
      params.push(filter.locationId);
    }
    if (filter.status && isStatus(filter.status)) {
      where.push("a.status = ?");
      params.push(filter.status);
    }
  }
  const [[count], [rows]] = await Promise.all([
    db.query<(RowDataPacket & { n: number })[]>(`SELECT COUNT(*) AS n FROM assets a WHERE ${where.join(" AND ")}`, params),
    db.query<(RowDataPacket & { id: number; asset_tag: string; name: string; qr_token: string; printed: Date | null })[]>(
      `SELECT a.id, a.asset_tag, a.name, a.qr_token,
              (SELECT MAX(e.created_at) FROM asset_events e WHERE e.asset_id = a.id AND e.event_type = 'LABEL_PRINTED') AS printed
         FROM assets a WHERE ${where.join(" AND ")} ORDER BY a.asset_tag LIMIT ?`,
      [...params, MAX_LABELS],
    ),
  ]);
  const base = appBaseUrl();
  return { items: rows.map((row) => ({ id: row.id, assetTag: row.asset_tag, name: row.name, qr: qrText(base, row.qr_token), lastPrintedAt: row.printed })), total: Number(count[0]?.n ?? 0) };
}

// "Mark as printed": one LABEL_PRINTED event per asset and one audit row.
export async function markLabelsPrinted(ids: number[], actor: AssetActor): Promise<AssetResult<{ marked: number }>> {
  if (!can(actor, "register")) return { ok: false, code: "FORBIDDEN", message: "You can't print QR labels." };
  const unique = [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0);
  if (!unique.length) return { ok: false, code: "INVALID", message: "There are no labels on this sheet." };
  if (unique.length > MAX_LABELS) return { ok: false, code: "INVALID", message: `Mark at most ${MAX_LABELS} labels at a time.` };
  return asResult(() =>
    withTransaction(async (conn) => {
      const [rows] = await conn.query<(RowDataPacket & { id: number; asset_tag: string })[]>("SELECT id, asset_tag FROM assets WHERE id IN (?) AND deleted_at IS NULL AND is_draft = FALSE AND asset_tag IS NOT NULL", [unique]);
      for (const row of rows) await appendEvent(row.id, { type: "LABEL_PRINTED", summary: `QR label printed by ${actor.name}`, actorId: actor.id, payload: { batch: rows.length } }, conn);
      await recordAudit({ actorUserId: actor.id, action: "ASSET_LABELS_PRINTED", entityType: "ASSET", entityId: null, sessionId: actor.sessionId, ipAddress: actor.ipAddress, metadata: { count: rows.length, assetTags: rows.slice(0, 50).map((row) => row.asset_tag) } }, conn);
      return { marked: rows.length };
    }),
  );
}
