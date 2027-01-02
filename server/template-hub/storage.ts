import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { uploadRoot } from "@/server/attachments/service";

// v1.131.0 (Template Hub, D-845): template files live outside the public
// folder, under UPLOAD_DIR/template-hub/<department id>/<32 random hex>. The
// name is made here (never the uploaded name), the key is checked to stay
// inside the folder before any read or delete, and no address ever serves a
// path: only the authorised /api/template-hub routes read a file, by template id.
const FOLDER = "template-hub";
const KEY = /^template-hub\/\d{1,10}\/[0-9a-f]{32}$/;

export function templateRoot(): string {
  return path.join(uploadRoot(), FOLDER);
}

function absoluteFor(key: string): string | null {
  if (!KEY.test(key)) return null;
  const root = templateRoot();
  const absolute = path.resolve(uploadRoot(), key);
  return absolute.startsWith(root + path.sep) ? absolute : null;
}

export interface StoredTemplateFile {
  key: string;
  size: number;
  sha256: string;
}

// Writes the bytes under a new name, then reads them back and compares size
// and checksum before the caller switches the database to it (atomic replace:
// the old file stays in use if anything here fails).
export async function storeTemplateFile(departmentId: number, bytes: Uint8Array): Promise<StoredTemplateFile> {
  if (!Number.isInteger(departmentId) || departmentId <= 0) throw new Error("bad department");
  const key = `${FOLDER}/${departmentId}/${randomBytes(16).toString("hex")}`;
  const absolute = absoluteFor(key)!;
  await mkdir(path.dirname(absolute), { recursive: true });
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await writeFile(absolute, bytes, { flag: "wx" });
  try {
    const written = await readFile(absolute);
    if (written.length !== bytes.length || createHash("sha256").update(written).digest("hex") !== sha256) throw new Error("the stored copy does not match");
  } catch (error) {
    await unlink(absolute).catch(() => undefined);
    throw error;
  }
  return { key, size: bytes.length, sha256 };
}

export async function readTemplateFile(key: string): Promise<Buffer | null> {
  const absolute = absoluteFor(key);
  if (!absolute) return null;
  return readFile(absolute).catch(() => null);
}

export async function templateFileExists(key: string): Promise<boolean> {
  const absolute = absoluteFor(key);
  if (!absolute) return false;
  return stat(absolute).then((info) => info.isFile()).catch(() => false);
}

// Missing already = removed (a second clean-up never fails on it).
export async function removeTemplateFile(key: string): Promise<void> {
  const absolute = absoluteFor(key);
  if (!absolute) return;
  await unlink(absolute).catch((error: NodeJS.ErrnoException) => {
    if (error?.code !== "ENOENT") throw error;
  });
}
