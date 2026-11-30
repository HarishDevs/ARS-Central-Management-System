"use server";

import { revalidatePath } from "next/cache";
import { requireApiArea } from "@/server/authorization/guards";
import { featureOn } from "@/server/settings/features";
import { getActionContext } from "@/lib/http/request-context";
import { logError } from "@/lib/logging/logger";
import type { ActionResult } from "@/lib/http/action-result";
import type { TaskActor } from "@/server/modules/tasks";
import type { HolidayHit } from "@/server/work/holidays";
import { delegateTask, type DelegateOutcome } from "@/server/work/delegation";
import { MAX_DELEGATES } from "@/server/work/delegation-rules";

// v1.97.0 (D-491..D-500): Delegate a task. The session and the page's access
// are checked here (requireApiArea, the Tasks switch); the service checks the
// person's rights on the task and every person chosen.
const id = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value > 0 && value < 1e10 ? value : typeof value === "string" && /^\d{1,10}$/.test(value) ? Number(value) : null);

export async function delegateAction(input: { taskId: unknown; mode: unknown; people: unknown; note?: unknown; key: unknown; holidayOk?: unknown }): Promise<ActionResult & { value?: DelegateOutcome; holiday?: HolidayHit }> {
  let me: TaskActor;
  try {
    const session = await requireApiArea("users");
    if (!(await featureOn("tasks", session.user))) return { ok: false, message: "Not found." };
    const { ipAddress } = await getActionContext();
    me = { id: session.user.id, name: session.user.name, roles: session.user.roles, modules: session.user.modules, sessionId: session.sessionId, ipAddress };
  } catch {
    return { ok: false, message: "Not found." };
  }
  const taskId = id(input.taskId);
  if (!taskId) return { ok: false, message: "Not found." };
  const people = (Array.isArray(input.people) ? input.people : []).slice(0, MAX_DELEGATES + 1).map((item: unknown) => {
    const row = (item ?? {}) as { userId?: unknown; dueDay?: unknown };
    return { userId: id(row.userId) ?? 0, dueDay: typeof row.dueDay === "string" ? row.dueDay.slice(0, 16) : "" };
  });
  try {
    const result = await delegateTask(
      { taskId, mode: typeof input.mode === "string" ? input.mode : "", people, note: typeof input.note === "string" ? input.note.slice(0, 2000) : "", key: typeof input.key === "string" ? input.key.slice(0, 64) : "", holidayOk: input.holidayOk === true },
      me,
    );
    if (!result.ok) return { ok: false, message: result.message, ...(result.holiday ? { holiday: result.holiday } : {}) };
    revalidatePath("/users/work", "layout");
    revalidatePath("/users/tasks", "layout");
    return { ok: true, message: result.message ?? "Delegated.", value: result.value };
  } catch (error) {
    logError("work action delegate failed", error);
    return { ok: false, message: "Couldn't do that. Please try again." };
  }
}
