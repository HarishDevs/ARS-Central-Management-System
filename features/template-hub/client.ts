"use client";

import { SESSION_ENDED } from "@/features/ui/form";

// v1.131.0 (Template Hub): the browser side of its API calls. Every answer is
// the app's envelope ({ success, data } or { success: false, error }); a
// refusal's message is safe to show as it is.
export interface HubCall {
  ok: boolean;
  message: string;
  field?: string;
  value?: unknown;
}

export async function hubCall(url: string, init: { method: "POST" | "PATCH" | "DELETE"; json?: unknown; form?: FormData }): Promise<HubCall> {
  try {
    const response = await fetch(url, {
      method: init.method,
      headers: init.json !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: init.form ?? (init.json !== undefined ? JSON.stringify(init.json) : undefined),
      credentials: "same-origin",
    });
    if (response.status === 401) return { ok: false, message: SESSION_ENDED };
    if (response.status === 413) return { ok: false, message: "The file is too large to send." };
    const body = (await response.json().catch(() => null)) as { success?: boolean; data?: { message?: string; value?: unknown }; error?: { message?: string; reason?: string } } | null;
    if (body?.success) return { ok: true, message: body.data?.message ?? "Done.", value: body.data?.value };
    if (response.status === 404) return { ok: false, message: body?.error?.message && body.error.message !== "Not found." ? body.error.message : "This template is no longer available. Reload the page." };
    return { ok: false, message: body?.error?.message ?? "Something went wrong. Please try again.", field: body?.error?.reason };
  } catch {
    return { ok: false, message: "Couldn't reach the server. Check the connection and try again." };
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
