// v1.113.0 (D-664, owner 7 Dec 2026): who a TEAM report sent to a person (by
// email or WhatsApp) covers, set per person on Admin → Users (users.team_report_scope).
// DIRECT = the people whose reporting manager is them (one level, D-663);
// WHOLE_TEAM = everyone below them at every level (D-538). Default DIRECT.
// Interactive Analytics "My team" does not read it (always the whole line).
// Pure: the user form, the import file, the team reports and their tests.
export const TEAM_REPORT_SCOPES = ["DIRECT", "WHOLE_TEAM"] as const;
export type TeamReportScope = (typeof TEAM_REPORT_SCOPES)[number];
export const DEFAULT_TEAM_REPORT_SCOPE: TeamReportScope = "DIRECT";

export const TEAM_REPORT_SCOPE_LABEL: Record<TeamReportScope, string> = {
  DIRECT: "Direct reports only",
  WHOLE_TEAM: "Whole team (every level)",
};

// The wording a team report uses for its people.
export const TEAM_REPORT_SCOPE_WORDS: Record<TeamReportScope, string> = {
  DIRECT: "your direct reports",
  WHOLE_TEAM: "everyone who reports to you, at every level",
};

export const isTeamReportScope = (value: unknown): value is TeamReportScope => typeof value === "string" && (TEAM_REPORT_SCOPES as readonly string[]).includes(value);

// A typed or imported value: DIRECT / WHOLE_TEAM (any case, spaces or dashes
// for the underscore; "whole" and "direct reports" too). "" = not given (null).
// Anything else: undefined (invalid).
export function parseTeamReportScope(raw: string | null | undefined): TeamReportScope | null | undefined {
  const value = (raw ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (value === "") return null;
  if (value === "DIRECT" || value === "DIRECT_REPORTS" || value === "DIRECT_REPORTS_ONLY") return "DIRECT";
  if (value === "WHOLE_TEAM" || value === "WHOLE" || value === "WHOLE_TEAM_(EVERY_LEVEL)") return "WHOLE_TEAM";
  return undefined;
}

// A database value (ENUM): anything unexpected reads as the default.
export const teamReportScopeOf = (value: unknown): TeamReportScope => (isTeamReportScope(value) ? value : DEFAULT_TEAM_REPORT_SCOPE);
