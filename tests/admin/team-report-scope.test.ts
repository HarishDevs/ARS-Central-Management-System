import { describe, expect, it } from "vitest";
import { DEFAULT_TEAM_REPORT_SCOPE, parseTeamReportScope, TEAM_REPORT_SCOPE_LABEL, TEAM_REPORT_SCOPE_WORDS, teamReportScopeOf } from "@/server/admin/team-report-scope";
import { parseUserForm } from "@/server/admin/user-input";
import { directReports, teamBelow } from "@/server/work/hierarchy";
import { directTeamPeople, teamPeople } from "@/server/analytics/core/team";

// v1.113.0 (D-664, owner 7 Dec 2026): "Team reports cover" per person:
// DIRECT (default) or WHOLE_TEAM; the parser behind the form and the import
// file, and the two memberships it picks between.
describe("team report scope", () => {
  it("defaults to DIRECT; labels and report wording", () => {
    expect(DEFAULT_TEAM_REPORT_SCOPE).toBe("DIRECT");
    expect(TEAM_REPORT_SCOPE_LABEL).toEqual({ DIRECT: "Direct reports only", WHOLE_TEAM: "Whole team (every level)" });
    expect(TEAM_REPORT_SCOPE_WORDS.DIRECT).toBe("your direct reports");
    expect(TEAM_REPORT_SCOPE_WORDS.WHOLE_TEAM).toBe("everyone who reports to you, at every level");
    expect(teamReportScopeOf("WHOLE_TEAM")).toBe("WHOLE_TEAM");
    expect(teamReportScopeOf(null)).toBe("DIRECT");
    expect(teamReportScopeOf("SOMETHING")).toBe("DIRECT");
  });
  it("parses typed and imported values; empty = not given; anything else invalid", () => {
    for (const raw of ["DIRECT", "direct", " Direct reports ", "direct-reports-only"]) expect(parseTeamReportScope(raw)).toBe("DIRECT");
    for (const raw of ["WHOLE_TEAM", "whole team", "Whole-Team", "whole"]) expect(parseTeamReportScope(raw)).toBe("WHOLE_TEAM");
    expect(parseTeamReportScope("")).toBeNull();
    expect(parseTeamReportScope(undefined)).toBeNull();
    expect(parseTeamReportScope("EVERYONE")).toBeUndefined();
  });
  it("the user form: sent = saved; missing = keep (null); invalid = a field error", () => {
    const base = { loginId: "ravi.k", name: "Ravi Kumar", email: "ravi@example.com", signInMethod: "GOOGLE" };
    const sent = parseUserForm({ ...base, teamReportScope: "WHOLE_TEAM" }, ["USER"]);
    expect(sent.ok && sent.value.teamReportScope).toBe("WHOLE_TEAM");
    const missing = parseUserForm(base, ["USER"]);
    expect(missing.ok && missing.value.teamReportScope).toBeNull();
    const bad = parseUserForm({ ...base, teamReportScope: "ALL" }, ["USER"]);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.fieldErrors.teamReportScope).toMatch(/Direct reports only or Whole team/);
  });
  it("DIRECT = one level; WHOLE_TEAM = every level (a skip-level person only in WHOLE_TEAM)", () => {
    const managerOf = new Map<number, number | null>([
      [2, 1],
      [3, 1],
      [4, 2], // skip-level for 1
      [5, 4],
      [1, null],
    ]);
    expect(directReports(managerOf, 1)).toEqual([2, 3]);
    expect(teamBelow(managerOf, 1).sort()).toEqual([2, 3, 4, 5]);
    // a sent report's My team (D-664) vs the pages' My team (D-538)
    expect(directTeamPeople(managerOf, 1)).toEqual([1, 2, 3]);
    expect(teamPeople(managerOf, 1).sort()).toEqual([1, 2, 3, 4, 5]);
  });
});
