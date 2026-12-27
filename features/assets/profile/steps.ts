import { ACTION_LABEL, actionsFrom, type AssetStatus, type LifecycleAction } from "@/server/assets/lifecycle";

// v1.128.0: the manual status steps a profile offers: the hand-made steps
// (MANUAL_ACTIONS in server/assets/movements.ts) that the lifecycle table
// allows from the asset's current status, in the table's order. Pure.
const NEEDS_NOTE: readonly LifecycleAction[] = ["MARK_MISSING", "MARK_DAMAGED"];

export function manualSteps(status: AssetStatus, manual: readonly LifecycleAction[], isDraft = false): { action: LifecycleAction; label: string; needsNote: boolean }[] {
  if (isDraft) return [];
  return actionsFrom(status)
    .filter((action) => manual.includes(action))
    .map((action) => ({ action, label: ACTION_LABEL[action], needsNote: NEEDS_NOTE.includes(action) }));
}
