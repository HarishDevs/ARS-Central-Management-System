import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { appBaseUrl } from "@/lib/http/app-url";

// v1.110.0 (D-645): the PDF behind a WhatsApp overdue message, at an
// unguessable address CEOITBox / Meta can fetch without signing in:
// /api/overdue-file/<token>. The token is 256 random bits (base64url, 43
// characters); only its SHA-256 hash is stored. One link = one recipient, one
// day, one kind (their own report or their team's), the PDF bytes as sent; it
// works for LINK_HOURS and is then refused (404) and deleted by the daily job.
// It serves that one PDF and nothing else; there is no list of links.

export const LINK_HOURS = 48;
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const OVERDUE_FILE_PATH = "/api/overdue-file";
export const safeFileName = (name: string) => (name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "report.pdf");
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

export interface NewReportLink {
  userId: number;
  kind: "SELF" | "TEAM";
  day: string;
  fileName: string;
  pdf: Uint8Array;
  snapshotHash: string;
  now?: Date;
  hours?: number;
}

export async function createReportLink(input: NewReportLink, db: Queryable = getDbPool()): Promise<{ token: string; url: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date((input.now ?? new Date()).getTime() + (input.hours ?? LINK_HOURS) * 3_600_000);
  await db.query<ResultSetHeader>(
    "INSERT INTO overdue_report_links (token_hash, user_id, kind, run_day, file_name, pdf, snapshot_hash, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [hashOf(token), input.userId, input.kind, input.day, input.fileName.slice(0, 120), Buffer.from(input.pdf), input.snapshotHash, expiresAt],
  );
  // v1.110.2 (D-647): the address ends with the file name (WhatsApp shows the
  // name from the link; CEOITBox's fileUrl has no file-name field).
  return { token, url: `${appBaseUrl().replace(/\/$/, "")}${OVERDUE_FILE_PATH}/${token}/${safeFileName(input.fileName)}`, expiresAt };
}

// The PDF for a live link, or null (unknown, malformed or expired: the same answer).
export async function readReportLink(token: string, now = new Date(), db: Queryable = getDbPool()): Promise<{ fileName: string; pdf: Uint8Array } | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const [rows] = await db.query<(RowDataPacket & { id: number; file_name: string; pdf: Buffer })[]>("SELECT id, file_name, pdf FROM overdue_report_links WHERE token_hash = ? AND expires_at > ? LIMIT 1", [hashOf(token), now]);
  const row = rows[0];
  if (!row) return null;
  await db.query("UPDATE overdue_report_links SET fetch_count = fetch_count + 1, last_fetched_at = CURRENT_TIMESTAMP WHERE id = ?", [row.id]).catch(() => undefined);
  return { fileName: row.file_name, pdf: new Uint8Array(row.pdf) };
}

export async function purgeExpiredReportLinks(now = new Date(), db: Queryable = getDbPool()): Promise<number> {
  const [result] = await db.query<ResultSetHeader>("DELETE FROM overdue_report_links WHERE expires_at <= ?", [now]);
  return result.affectedRows;
}
