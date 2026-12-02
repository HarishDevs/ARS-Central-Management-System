import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import { getDbPool } from "@/lib/db/client";
import type { ExportFormat } from "@/server/reports/export";

// v1.108.0 (D-627; owner's brief §9 P6 "Execution History: name, requested by,
// date, status, record count, format, download, error"; Stage 1 audit §3 "12":
// "export_jobs + report_runs, a unified view is DERIVABLE"): ONE query over the
// three places a report run is already recorded, nothing new stored:
//   generated = a direct download from the Report Centre (audit REPORT_EXPORTED,
//               not background; the audit keeps format and row count, never data);
//   exported  = a background export (export_jobs);
//   scheduled = a scheduled run (report_runs of the person's own schedules).
// Each person sees only their own history (as My exports and Recent deliveries
// did). Newest first, server-paged.
export type HistorySource = "GENERATED" | "EXPORTED" | "SCHEDULED";
export type HistoryStatus = "DONE" | "WORKING" | "FAILED" | "SKIPPED" | "EXPIRED";

export interface HistoryEntry {
  source: HistorySource;
  id: number;
  reportKey: string;
  format: ExportFormat | null;
  status: HistoryStatus;
  rows: number | null;
  message: string | null;
  at: Date;
  downloadable: boolean; // a finished background export still kept
}

const C = (expr: string) => `CONVERT(${expr} USING utf8mb4) COLLATE utf8mb4_unicode_ci`;
const UNION = `
  SELECT 'EXPORTED' AS source, e.id AS ref_id, ${C("e.report_key")} AS report_key, ${C("e.format")} AS format, ${C("e.status")} AS status, e.row_count AS row_count, ${C("e.message")} AS message, e.created_at AS at,
         (e.status = 'DONE' AND e.expires_at > CURRENT_TIMESTAMP) AS downloadable
    FROM export_jobs e WHERE e.user_id = ?
  UNION ALL
  SELECT 'SCHEDULED', r.id, ${C("s.report_key")}, ${C("s.format")}, ${C("r.status")}, r.row_count, ${C("r.message")}, r.started_at, 0
    FROM report_runs r JOIN report_schedules s ON s.id = r.schedule_id WHERE s.user_id = ?
  UNION ALL
  SELECT 'GENERATED', a.id, ${C("a.entity_id")}, ${C("JSON_UNQUOTE(JSON_EXTRACT(a.metadata_json, '$.format'))")}, ${C("a.result")},
         CAST(JSON_UNQUOTE(JSON_EXTRACT(a.metadata_json, '$.rows')) AS UNSIGNED), NULL, a.occurred_at, 0
    FROM audit_logs a
   WHERE a.actor_user_id = ? AND a.action = 'REPORT_EXPORTED'
     AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(a.metadata_json, '$.background')), 'false') <> 'true'`;

export function historyStatus(source: HistorySource, raw: string): HistoryStatus {
  if (source === "GENERATED") return raw === "SUCCESS" ? "DONE" : "FAILED";
  if (raw === "DONE" || raw === "SENT") return "DONE";
  if (raw === "QUEUED" || raw === "RUNNING") return "WORKING";
  if (raw === "SKIPPED") return "SKIPPED";
  if (raw === "EXPIRED") return "EXPIRED";
  return "FAILED";
}

const FORMATS = new Set(["csv", "xlsx", "pdf"]);

export async function listHistory(userId: number, page: number, size: number): Promise<{ entries: HistoryEntry[]; total: number }> {
  const db = getDbPool();
  const [[count]] = await db.query<RowDataPacket[]>(`SELECT COUNT(*) AS n FROM (${UNION}) h`, [userId, userId, userId]);
  const total = Number(count?.n ?? 0);
  const [rows] = await db.query<RowDataPacket[]>(`SELECT * FROM (${UNION}) h ORDER BY h.at DESC, h.ref_id DESC LIMIT ? OFFSET ?`, [userId, userId, userId, size, Math.max(0, (page - 1) * size)]);
  return {
    total,
    entries: rows.map((row) => {
      const source = row.source as HistorySource;
      return {
        source,
        id: Number(row.ref_id),
        reportKey: String(row.report_key ?? ""),
        format: FORMATS.has(String(row.format)) ? (row.format as ExportFormat) : null,
        status: historyStatus(source, String(row.status)),
        rows: row.row_count === null || row.row_count === undefined ? null : Number(row.row_count),
        message: row.message ?? null,
        at: new Date(row.at),
        downloadable: Number(row.downloadable) === 1,
      };
    }),
  };
}
