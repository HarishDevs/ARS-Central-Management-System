import "server-only";
import { notFound } from "next/navigation";
import { requireApiArea, requireArea } from "@/server/authorization/guards";
import { requireFeature } from "@/server/settings/feature-guard";
import { featureOn } from "@/server/settings/features";
import { teamOf } from "@/server/work/task-access";
import { getActionContext } from "@/lib/http/request-context";
import { can, isAssetStaff, scopeFor, type AssetCapability, type AssetScope } from "@/server/assets/permissions";
import type { AuthenticatedUser } from "@/types/auth";

// v1.128.0 (D-772, D-775): the one way into IT Assets for pages and actions.
// Every page / action / route calls one of these; they check the session,
// the feature switch and (when given) a capability, and work out the
// viewer's scope: staff see all, everyone else their own assets plus their
// whole reporting tree's (D-579 "My team = full hierarchy").

export interface AssetActor {
  id: number;
  name: string;
  roles: readonly string[];
  sessionId: string | null;
  ipAddress: string | null;
  teamIds: number[];
  scope: AssetScope;
  staff: boolean;
}

async function build(user: AuthenticatedUser, sessionId: string | null, ipAddress: string | null): Promise<AssetActor> {
  const staff = isAssetStaff(user);
  const teamIds = staff ? [] : await teamOf(user.id);
  return { id: user.id, name: user.name, roles: user.roles, sessionId, ipAddress, teamIds, scope: scopeFor(user, teamIds), staff };
}

// Pages: a missing capability is a plain 404 (never confirms what exists).
export async function assetPage(capability?: AssetCapability): Promise<{ user: AuthenticatedUser; actor: AssetActor }> {
  const { user, sessionId } = await requireArea("users");
  await requireFeature("it_assets", user);
  if (capability && !can(user, capability)) notFound();
  return { user, actor: await build(user, sessionId, null) };
}

// Server actions and routes: null = not allowed (the caller answers with a
// plain refusal). The capability is checked again by the service.
export async function assetActionActor(capability?: AssetCapability, options: { change?: boolean } = { change: true }): Promise<AssetActor | null> {
  try {
    const session = await requireApiArea("users", { change: options.change ?? true });
    if (!(await featureOn("it_assets", session.user))) return null;
    if (capability && !can(session.user, capability)) return null;
    const { ipAddress } = await getActionContext().catch(() => ({ ipAddress: null as string | null }));
    return await build(session.user, session.sessionId, ipAddress ?? null);
  } catch {
    return null;
  }
}

// For services called from tests and jobs with a known person.
export async function actorFor(user: { id: number; name: string; roles: readonly string[] }): Promise<AssetActor> {
  const staff = isAssetStaff(user);
  const teamIds = staff ? [] : await teamOf(user.id);
  return { id: user.id, name: user.name, roles: user.roles, sessionId: null, ipAddress: null, teamIds, scope: scopeFor(user, teamIds), staff };
}
