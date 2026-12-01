// v1.102.0 (D-544): pure rules of Approval Analytics (no database), so they are
// unit-tested. Decision-time bands for the "Response-time distribution" chart:
// calendar hours from a task reaching the approver to the decision.
export const DECISION_BANDS = [
  { key: "lt4h", label: "Under 4 hours", maxHours: 4 },
  { key: "4to8h", label: "4–8 hours", maxHours: 8 },
  { key: "8to24h", label: "8–24 hours", maxHours: 24 },
  { key: "1to2d", label: "1–2 days", maxHours: 48 },
  { key: "2to3d", label: "2–3 days", maxHours: 72 },
  { key: "3to7d", label: "3–7 days", maxHours: 168 },
  { key: "gt7d", label: "Over 7 days", maxHours: Number.POSITIVE_INFINITY },
] as const;
export type DecisionBandKey = (typeof DECISION_BANDS)[number]["key"];

export function decisionBand(hours: number): DecisionBandKey {
  return (DECISION_BANDS.find((band) => hours < band.maxHours) ?? DECISION_BANDS[DECISION_BANDS.length - 1]!).key;
}

// The old drill-down list (/users/analytics/list?kind=…&sortBy=…&dir=…, v1.7.0
// and v1.58.0) → the Request Register tab of the Approvals module, keeping every
// filter: kind becomes view, the list's column sort becomes the register's.
const OLD_SORT: Record<string, string> = { request: "request", type: "type", raiser: "raiser", status: "status", raised: "raised", closed: "closed" };
export function legacyListQuery(query: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === "" || key === "kind" || key === "sortBy" || key === "board") continue;
    out[key] = value;
  }
  out.tab = "register";
  if (query.kind) out.view = query.kind;
  const sort = query.sortBy ? OLD_SORT[query.sortBy] : undefined;
  if (sort) out.sort = sort;
  else delete out.dir;
  return out;
}
