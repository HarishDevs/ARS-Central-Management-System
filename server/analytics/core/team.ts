import { teamBelow } from "@/server/work/hierarchy";

// v1.101.0 (D-538, owner 1 Dec 2026, supersedes the per-module definitions;
// closes Q-xxx "My team" of the Stage 1 audit): "My team" in EVERY Analytics
// module (approvals, tasks, information, people and departments, tickets,
// meetings) is the person and everyone below them in the reporting line, at
// every level: their direct reports, the reports' reports and so on. A loop in
// the reporting data (A reports to B, B to A) never repeats or widens it
// (cycle-safe, server/work/hierarchy.ts teamBelow). A person with nobody below
// them gets their own records only: never empty and never wider.
// Pure; the shared scope engine (server/analytics/scope.ts) loads the manager
// map once per request and stores the result on the TEAM scope (scope.teamIds),
// so every module's SQL reads the same list.
export function teamPeople(managerOf: ReadonlyMap<number, number | null>, viewerId: number): number[] {
  return [viewerId, ...teamBelow(managerOf, viewerId).filter((id) => id !== viewerId)];
}

export const TEAM_RULE =
  "My team: you and everyone below you in the reporting line, at every level (your direct reports, their reports, and so on). With nobody reporting to you, your own records only.";
