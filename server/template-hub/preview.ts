import "server-only";
import { sanitizeRichHtml } from "@/lib/richtext/sanitize";
import { logError } from "@/lib/logging/logger";

// v1.131.0 (Template Hub, D-850): a Word (.docx) template shown as HTML, made
// on this server (the document never goes to an outside service). `mammoth`
// (BSD-2-Clause) reads the document's text, headings, lists, tables and
// emphasis; images are left out (the preview says so) and external files are
// never read. Its HTML then goes through the app's one allowlist sanitiser
// (lib/richtext/sanitize.ts), like every rich text the app shows. Legacy .doc
// and any document that can't be read get null: the page shows the fixed
// "Preview is unavailable…" message and the Download button.
const TIMEOUT_MS = 15_000;
const CACHE_LIMIT = 24;
const MAX_HTML = 590_000; // the sanitiser reads at most 600 000 characters
const cache = new Map<string, DocxPreview | null>(); // by the file's sha256 (a replaced file is a new key)

export interface DocxPreview {
  html: string;
  truncated: boolean;
}

export async function docxPreview(sha256: string, bytes: Buffer): Promise<DocxPreview | null> {
  const cached = cache.get(sha256);
  if (cached !== undefined) return cached;
  let preview: DocxPreview | null = null;
  try {
    const mammoth = (await import("mammoth")).default;
    const converted = mammoth.convertToHtml(
      { buffer: bytes },
      {
        externalFileAccess: false,
        // No images: they would arrive as data: addresses, which the sanitiser (and the page's CSP) refuse.
        convertImage: mammoth.images.imgElement(async () => ({ src: "" })),
      },
    );
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("docx preview timed out")), TIMEOUT_MS);
    });
    const result = await Promise.race([converted, timeout]).finally(() => clearTimeout(timer));
    const raw = result.value ?? "";
    const truncated = raw.length > MAX_HTML;
    const clean = sanitizeRichHtml(truncated ? raw.slice(0, MAX_HTML) : raw);
    preview = clean ? { html: clean, truncated } : null;
  } catch (error) {
    logError("template hub: docx preview failed", error, { sha256 });
    preview = null;
  }
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
  cache.set(sha256, preview);
  return preview;
}

export const PREVIEW_UNAVAILABLE = "Preview is unavailable for this document. Please download the file to view it.";
