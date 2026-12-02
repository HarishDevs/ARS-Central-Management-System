"use server";

import { revalidatePath } from "next/cache";
import { requireApiArea } from "@/server/authorization/guards";
import { featureOn } from "@/server/settings/features";
import { logError } from "@/lib/logging/logger";
import { saveExecutiveLayout } from "@/server/analytics/modules/executive/layout";
import type { ExecutiveWidget } from "@/server/analytics/modules/executive/spec";

// v1.104.0 (D-574): save or reset the signed-in person's Executive Trends
// widget layout. The person is the session's (no id from the browser); the
// Analytics page access, the analytics switch and the management rule are
// checked on the server (server/analytics/modules/executive/layout.ts).
type Result = { ok: boolean; message: string; version?: number; layout?: ExecutiveWidget[]; conflict?: boolean };

export async function executiveLayoutAction(input: unknown): Promise<Result> {
  let session;
  try {
    session = await requireApiArea("users", { page: "users.analytics" });
  } catch {
    return { ok: false, message: "Not found." };
  }
  if (!(await featureOn("analytics", session.user).catch(() => false))) return { ok: false, message: "Not found." };
  const value = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  try {
    const result = await saveExecutiveLayout({ id: session.user.id, roles: session.user.roles }, { widgets: value.widgets, version: value.version, reset: value.reset });
    if (result.ok) {
      revalidatePath("/users/analytics/executive");
      revalidatePath("/admin/insights/analytics/executive");
    }
    return result.ok ? { ok: true, message: result.message, version: result.version, layout: result.layout } : { ok: false, message: result.message, conflict: result.conflict };
  } catch (error) {
    logError("executiveLayoutAction failed", error);
    return { ok: false, message: "Couldn't save. Please try again." };
  }
}

// v1.106.0 (D-607, D-608): Data Quality issue actions (assign / reassign,
// comment, mark fixed, verify, reopen) and "Run checks now". The person is the
// session's; the Analytics page access, the analytics switch, the Data Quality
// board rule (Whole organisation view), the move, the version and the live
// re-check are all checked on the server (server/analytics/modules/quality/service.ts).
type QualityResult = { ok: boolean; message: string; version?: number; conflict?: boolean };

// The Analytics page access (requireApiArea, in each action) and the analytics switch.
async function qualitySession(signIn: () => ReturnType<typeof requireApiArea>) {
  try {
    const session = await signIn();
    if (!(await featureOn("analytics", session.user).catch(() => false))) return null;
    return session;
  } catch {
    return null;
  }
}

function revalidateQuality() {
  revalidatePath("/users/analytics/quality");
  revalidatePath("/admin/insights/analytics/quality");
}

export async function qualityIssueAction(input: unknown): Promise<QualityResult> {
  const session = await qualitySession(() => requireApiArea("users", { page: "users.analytics" }));
  if (!session) return { ok: false, message: "Not found." };
  const value = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  try {
    const { performIssueAction } = await import("@/server/analytics/modules/quality/service");
    const result = await performIssueAction({ id: session.user.id, roles: session.user.roles }, { issueId: value.issueId, action: value.action, version: value.version, assigneeId: value.assigneeId, note: value.note }, session.sessionId ?? null);
    if (result.ok) revalidateQuality();
    return result;
  } catch (error) {
    logError("qualityIssueAction failed", error);
    return { ok: false, message: "Couldn't save. Please try again." };
  }
}

export async function qualityRunChecksAction(): Promise<QualityResult> {
  const session = await qualitySession(() => requireApiArea("users", { page: "users.analytics" }));
  if (!session) return { ok: false, message: "Not found." };
  try {
    const { runChecksNow } = await import("@/server/analytics/modules/quality/service");
    const result = await runChecksNow({ id: session.user.id, roles: session.user.roles }, session.sessionId ?? null);
    if (result.ok) revalidateQuality();
    return { ok: result.ok, message: result.message };
  } catch (error) {
    logError("qualityRunChecksAction failed", error);
    return { ok: false, message: "The checks couldn't run. Please try again." };
  }
}
