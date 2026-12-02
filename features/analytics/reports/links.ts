// v1.108.0 (D-620): the Report Centre's one address and its links.
export const REPORT_CENTRE = "/users/analytics/reports";
export const CENTRE_TABS = ["generate", "saved", "scheduled", "history"] as const;
export type CentreTab = (typeof CENTRE_TABS)[number];

export function centreHref(params: Readonly<Record<string, string | undefined | null>>): string {
  const search = new URLSearchParams(Object.entries(params).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "")).toString();
  return search ? `${REPORT_CENTRE}?${search}` : REPORT_CENTRE;
}

// v1.108.0 (D-626): an old Report Centre address (/users/reports[/key],
// /admin/insights/reports[/key]) → the new one, every parameter kept; a report
// key from the path becomes ?report=; an old page with a key opens Generate.
export function legacyReportHref(key: string | null, query: Readonly<Record<string, string | string[] | undefined>>): string {
  const params: Record<string, string> = {};
  for (const [name, value] of Object.entries(query)) {
    const one = Array.isArray(value) ? value[0] : value;
    if (typeof one === "string" && name !== "report") params[name] = one;
  }
  if (key !== null && /^[a-z_]{3,60}$/.test(key)) {
    params.report = key;
    params.tab = "generate";
  }
  return centreHref(params);
}
