"use server";

import { revalidatePath } from "next/cache";
import { requireApiArea } from "@/server/authorization/guards";
import { getActionContext } from "@/lib/http/request-context";
import { logError } from "@/lib/logging/logger";
import type { ActionResult } from "@/lib/http/action-result";
import type { AssetResult } from "@/server/assets/core";
import { archiveAssetForControl, forceAssetStatus, type OverrideActor } from "@/server/assets/override";

// v1.128.0: Super Admin → Control → IT Assets. Each action checks the session
// and the /superadmin area here; the service checks the Super Admin role
// again, the reason and the asset's state under its row lock. Anyone else
// gets "Not found."
const NOT_FOUND: ActionResult = { ok: false, message: "Not found." };

async function superAdmin(): Promise<OverrideActor | null> {
  try {
    const session = await requireApiArea("superadmin");
    if (!session.user.roles.includes("SUPER_ADMIN")) return null;
    const { ipAddress } = await getActionContext();
    return { id: session.user.id, roles: session.user.roles, sessionId: session.sessionId, ipAddress };
  } catch {
    return null;
  }
}

const text = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};
const idOf = (value: string) => (/^\d{1,12}$/.test(value) ? Number(value) : null);

async function run(label: string, id: number, work: () => Promise<AssetResult<unknown>>): Promise<ActionResult> {
  try {
    const result = await work();
    if (!result.ok) return { ok: false, message: result.message, fieldErrors: result.fieldErrors };
    revalidatePath(`/superadmin/control/asset/${id}`);
    revalidatePath(`/users/it-assets/${id}`);
    return { ok: true, message: result.message ?? "Done." };
  } catch (error) {
    logError(`super admin control: asset ${label} failed`, error);
    return { ok: false, message: "Couldn't do that. Please try again." };
  }
}

export async function forceAssetStatusAction(_previous: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const me = await superAdmin();
  const id = idOf(text(formData, "id"));
  if (!me || !id) return NOT_FOUND;
  const version = idOf(text(formData, "version"));
  return run("force status", id, () => forceAssetStatus(id, { status: text(formData, "status"), reason: text(formData, "reason"), expectedVersion: version }, me));
}

export async function archiveAssetAction(_previous: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const me = await superAdmin();
  const id = idOf(text(formData, "id"));
  if (!me || !id) return NOT_FOUND;
  const archive = text(formData, "mode") !== "unarchive";
  return run("archive", id, () => archiveAssetForControl(id, text(formData, "reason"), me, archive));
}
