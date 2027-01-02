import "server-only";
import type { NextResponse } from "next/server";
import { apiError, apiSuccess } from "@/lib/http/api-response";
import { logError } from "@/lib/logging/logger";
import { hubApi, type HubViewer } from "@/server/template-hub/context";
import type { HubResult } from "@/server/template-hub/service";

// v1.131.0 (Template Hub): the shared shape of its API routes. Not allowed in
// (signed out, page hidden, switch Off) = 404; a refusal of an action = the
// service's status (403 / 400 / 409) with a message safe to show.
const CODES: Record<number, string> = { 400: "INVALID", 403: "FORBIDDEN", 404: "NOT_FOUND", 409: "CONFLICT" };

export const notFound = () => apiError("NOT_FOUND", "Not found.", 404);

export function answer<T>(result: HubResult<T>): NextResponse {
  if (result.ok) return apiSuccess({ message: result.message, value: result.value });
  return apiError(CODES[result.status] ?? "INVALID", result.message, result.status, result.field ? { reason: result.field } : undefined);
}

export async function withViewer(change: boolean, run: (viewer: HubViewer) => Promise<NextResponse | Response>): Promise<NextResponse | Response> {
  const viewer = await hubApi(change);
  if (!viewer) return notFound();
  try {
    return await run(viewer);
  } catch (error) {
    logError("template hub api failed", error);
    return apiError("SERVER_ERROR", "Something went wrong. Please try again.", 500);
  }
}

export const idFrom = (raw: string): number | null => (/^\d{1,10}$/.test(raw) ? Number(raw) : null);

// A file field of a multipart form, read into memory (the size limit is checked by the service).
export async function fileFrom(form: FormData, field = "file"): Promise<{ name: string; type: string; size: number; bytes: Uint8Array } | null> {
  const value = form.get(field);
  if (!value || typeof value === "string") return null;
  const file = value as File;
  if (file.size === 0 && !file.name) return null;
  return { name: file.name || "file", type: file.type ?? "", size: file.size, bytes: new Uint8Array(await file.arrayBuffer()) };
}

// What an API answer may say about a template: never the storage key.
export function publicTemplate(template: import("@/server/template-hub/service").HubTemplate) {
  return {
    id: template.id,
    departmentId: template.departmentId,
    departmentName: template.departmentName,
    name: template.name,
    description: template.description,
    category: template.category,
    fileName: template.fileName,
    fileType: template.ext === "pdf" ? "PDF" : "Word",
    extension: template.ext,
    size: template.size,
    uploadedBy: template.uploadedByName,
    uploadedAt: template.uploadedAt,
    lastUpdatedBy: template.lastUpdatedByName,
    lastUpdatedAt: template.lastUpdatedAt,
    deletedAt: template.deletedAt,
    deletedBy: template.deletedByName,
  };
}
