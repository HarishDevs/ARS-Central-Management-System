import "server-only";
import { randomBytes } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDbPool, type Queryable } from "@/lib/db/client";
import { checkFile, SNIFF_BYTES } from "@/server/attachments/files";
import { discardStaged, readRecordFile, stageFiles } from "@/server/modules/files";

// v1.114.0: pictures put into a long text with the editor. Stored like every
// other upload (UPLOAD_DIR, the type checked by name AND by its first bytes,
// D-072), recorded in rich_images and served at /api/rich-images/<token> to
// signed-in people only. Only PNG, JPG and WEBP (never SVG: it can carry
// script), at most 5 MB, at most RICH_IMAGES_PER_HOUR per person.
export const RICH_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const RICH_IMAGES_PER_HOUR = 60;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
export const RICH_IMAGE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export type RichImageRow = { id: number; token: string; storedPath: string; contentType: string; sizeBytes: number };

export function checkRichImage(file: { name: string; size: number; head: Uint8Array }): { ok: true; name: string; contentType: string } | { ok: false; message: string } {
  if (file.size > RICH_IMAGE_MAX_BYTES) return { ok: false, message: "Use a picture of 5 MB or less." };
  const check = checkFile(file);
  if (!check.ok) return { ok: false, message: check.message };
  if (!IMAGE_TYPES.has(check.contentType)) return { ok: false, message: "Use a PNG, JPG or WEBP picture." };
  return check;
}

export async function saveRichImage(file: File, uploadedBy: number, db: Queryable = getDbPool()): Promise<{ ok: true; src: string } | { ok: false; message: string }> {
  const head = new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer());
  const check = checkRichImage({ name: file.name, size: file.size, head });
  if (!check.ok) return check;
  const [recent] = await db.query<(RowDataPacket & { total: number })[]>("SELECT COUNT(*) AS total FROM rich_images WHERE uploaded_by = ? AND created_at > UTC_TIMESTAMP(3) - INTERVAL 1 HOUR", [uploadedBy]);
  if (Number(recent[0]?.total ?? 0) >= RICH_IMAGES_PER_HOUR) return { ok: false, message: "Too many pictures in the last hour. Try again later." };
  const staged = await stageFiles([{ name: check.name, contentType: check.contentType, bytes: Buffer.from(await file.arrayBuffer()) }]);
  const token = randomBytes(32).toString("base64url");
  try {
    const [result] = await db.query<ResultSetHeader>("INSERT INTO rich_images (token, uploaded_by, stored_path, content_type, size_bytes, sha256) VALUES (?, ?, ?, ?, ?, ?)", [token, uploadedBy, staged[0]!.storedPath, check.contentType, staged[0]!.size, staged[0]!.sha256]);
    if (!result.insertId) throw new Error("rich image not recorded");
  } catch (error) {
    await discardStaged(staged);
    throw error;
  }
  return { ok: true, src: `/api/rich-images/${token}` };
}

export async function findRichImage(token: string, db: Queryable = getDbPool()): Promise<RichImageRow | null> {
  if (!RICH_IMAGE_TOKEN.test(token)) return null;
  const [rows] = await db.query<(RowDataPacket & { id: number; token: string; stored_path: string; content_type: string; size_bytes: number })[]>("SELECT id, token, stored_path, content_type, size_bytes FROM rich_images WHERE token = ?", [token]);
  const row = rows[0];
  return row ? { id: Number(row.id), token: row.token, storedPath: row.stored_path, contentType: row.content_type, sizeBytes: Number(row.size_bytes) } : null;
}

export async function readRichImage(row: RichImageRow): Promise<Buffer | null> {
  return readRecordFile({ storedPath: row.storedPath } as Parameters<typeof readRecordFile>[0]).catch(() => null);
}
