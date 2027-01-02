// v1.131.0 (Template Hub, D-844): which files may be uploaded as a template.
// Pure and unit-tested (tests/template-hub/file-check.test.ts). A file is
// accepted only when ALL of these agree: its extension (.pdf, .docx, .doc),
// the type the browser declared, and what the bytes really are:
//   - PDF: starts with "%PDF-" and has an "%%EOF" marker near its end;
//   - DOCX: a ZIP whose central directory lists "[Content_Types].xml" and
//     "word/document.xml", no macros ("vbaProject.bin"), no unsafe entry
//     names, and a sane unpacked size (zip bombs are refused);
//   - DOC: an OLE compound file (D0 CF 11 E0 A1 B1 1A E1) without a VBA
//     macro storage.
// Everything else is refused: empty files, files over the set size,
// executables and scripts (they fail the byte checks), macro-enabled .docm /
// .dotm and any other type. The stored content type is always the server's,
// never the browser's.
import { safeFileName, extensionOf } from "@/server/attachments/files";

export type TemplateExt = "pdf" | "docx" | "doc";

export const TEMPLATE_TYPES: Record<TemplateExt, { contentType: string; label: "PDF" | "Word"; mimes: readonly string[] }> = {
  pdf: { contentType: "application/pdf", label: "PDF", mimes: ["application/pdf", "application/x-pdf"] },
  docx: { contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", label: "Word", mimes: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"] },
  doc: { contentType: "application/msword", label: "Word", mimes: ["application/msword", "application/vnd.ms-word"] },
};

// Browsers send "" or application/octet-stream when the computer doesn't know
// the type (common for .doc on machines without Office). Those say nothing,
// so the bytes decide; any OTHER declared type must match the extension (D-844).
const UNKNOWN_MIMES = new Set(["", "application/octet-stream"]);

export const TEMPLATE_ACCEPT = ".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const DEFAULT_MAX_MB = 20;
// A DOCX that unpacks to more than this is refused (a zip bomb would exhaust the server while previewing).
export const MAX_DOCX_UNPACKED_BYTES = 250 * 1024 * 1024;

export type TemplateFileCheck = { ok: true; name: string; ext: TemplateExt; contentType: string; label: "PDF" | "Word" } | { ok: false; message: string };

export const typeLabel = (ext: string) => (ext === "pdf" ? "PDF" : "Word");

export function checkTemplateFile(file: { name: string; declaredType: string; size: number; bytes: Uint8Array }, maxBytes: number): TemplateFileCheck {
  const name = safeFileName(file.name);
  const ext = extensionOf(name);
  if (ext === "docm" || ext === "dotm") return { ok: false, message: "Macro-enabled Word files (.docm) can't be uploaded. Save it as .docx without macros." };
  if (ext !== "pdf" && ext !== "docx" && ext !== "doc") return { ok: false, message: "Only Word (.doc, .docx) and PDF files can be uploaded." };
  const type = TEMPLATE_TYPES[ext];
  if (file.size === 0 || file.bytes.length === 0) return { ok: false, message: "The file is empty." };
  if (file.size > maxBytes || file.bytes.length > maxBytes) return { ok: false, message: `The file is larger than ${Math.round(maxBytes / (1024 * 1024))} MB.` };
  const declared = (file.declaredType ?? "").trim().toLowerCase().split(";")[0]!.trim();
  if (!UNKNOWN_MIMES.has(declared) && !type.mimes.includes(declared)) return { ok: false, message: `The file says it is "${declared.slice(0, 80)}", which isn't a ${type.label} file.` };
  const bytes = file.bytes;
  const looksProblem = ext === "pdf" ? checkPdf(bytes) : ext === "docx" ? checkDocx(bytes) : checkDoc(bytes);
  if (looksProblem) return { ok: false, message: looksProblem };
  return { ok: true, name, ext, contentType: type.contentType, label: type.label };
}

const startsWith = (bytes: Uint8Array, sig: readonly number[], at = 0) => sig.every((byte, index) => bytes[at + index] === byte);
const ascii = (bytes: Uint8Array, from: number, to: number) => {
  let out = "";
  for (let index = Math.max(0, from); index < Math.min(bytes.length, to); index += 1) out += String.fromCharCode(bytes[index]!);
  return out;
};

function checkPdf(bytes: Uint8Array): string | null {
  if (!startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "This isn't a real PDF file.";
  // A PDF ends with %%EOF (some writers add a few bytes after it).
  if (!ascii(bytes, bytes.length - 2048, bytes.length).includes("%%EOF")) return "This PDF looks damaged (it has no end marker). Save it again and upload the new copy.";
  return null;
}

const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;
function utf16(text: string): number[] {
  const out: number[] = [];
  for (const char of text) out.push(char.charCodeAt(0), 0);
  return out;
}
const VBA_PROJECT = Uint8Array.from(utf16("_VBA_PROJECT"));
function indexOfBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let index = 0; index <= haystack.length - needle.length; index += 1) {
    for (let offset = 0; offset < needle.length; offset += 1) if (haystack[index + offset] !== needle[offset]) continue outer;
    return index;
  }
  return -1;
}

function checkDoc(bytes: Uint8Array): string | null {
  if (bytes.length < 512 || !startsWith(bytes, OLE)) return "This isn't a real Word (.doc) file.";
  // The directory of an OLE file names its storages in UTF-16. A Word file
  // with macros has a "Macros" storage holding a "_VBA_PROJECT" stream.
  if (indexOfBytes(bytes, VBA_PROJECT) >= 0) return "This Word file contains macros, which can't be uploaded. Save it without macros (as .docx) and try again.";
  return null;
}

// ---- DOCX: read the ZIP central directory (no unpacking) ----------------------
export interface ZipEntry {
  name: string;
  compressed: number;
  size: number;
}

// The entries of a ZIP, or null when it isn't a well-formed ZIP.
export function zipEntries(bytes: Uint8Array): ZipEntry[] | null {
  if (bytes.length < 22 || !startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // End of central directory: signature 50 4B 05 06 within the last 64 KB + 22 bytes.
  let eocd = -1;
  for (let index = bytes.length - 22; index >= Math.max(0, bytes.length - 65_557); index -= 1) {
    if (view.getUint32(index, true) === 0x06054b50) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = view.getUint16(eocd + 10, true);
  const dirSize = view.getUint32(eocd + 12, true);
  const dirOffset = view.getUint32(eocd + 16, true);
  if (count === 0 || count === 0xffff || dirOffset === 0xffffffff || dirOffset + dirSize > eocd) return null; // empty or ZIP64: refused
  const entries: ZipEntry[] = [];
  let at = dirOffset;
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > eocd || view.getUint32(at, true) !== 0x02014b50) return null;
    const compressed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const localOffset = view.getUint32(at + 42, true);
    if (at + 46 + nameLength > eocd || localOffset + 30 > bytes.length) return null;
    const name = new TextDecoder("utf-8").decode(bytes.subarray(at + 46, at + 46 + nameLength));
    entries.push({ name, compressed, size });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function checkDocx(bytes: Uint8Array): string | null {
  const entries = zipEntries(bytes);
  if (!entries) return "This isn't a real Word (.docx) file.";
  const names = new Set(entries.map((entry) => entry.name));
  if (!names.has("[Content_Types].xml") || !names.has("word/document.xml")) return "This isn't a real Word (.docx) file.";
  if (entries.some((entry) => /(^|\/)vbaProject\.bin$/i.test(entry.name) || /vbaData\.xml$/i.test(entry.name))) return "This Word file contains macros, which can't be uploaded. Save it without macros and try again.";
  if (entries.some((entry) => entry.name.startsWith("/") || entry.name.includes("\\") || entry.name.split("/").includes(".."))) return "This Word file looks damaged. Save it again and upload the new copy.";
  const unpacked = entries.reduce((sum, entry) => sum + entry.size, 0);
  if (unpacked > MAX_DOCX_UNPACKED_BYTES || entries.some((entry) => entry.compressed > 0 && entry.size / entry.compressed > 200 && entry.size > 10 * 1024 * 1024)) return "This Word file unpacks to an unusually large size and can't be uploaded.";
  return null;
}

// The download name: the template's name + the file's extension, without
// characters that are unsafe in a file name (the header encodes the rest).
export function downloadName(templateName: string, ext: string): string {
  const base =
    templateName
      .replace(/[\\/]/g, "-")
      .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^\.+|\.+$/g, "")
      .slice(0, 140)
      .trim() || "template";
  return `${base}.${ext}`;
}

// A search term for LIKE: %, _ and \ are matched literally.
export function likeTerm(q: string): string {
  return `%${q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}
