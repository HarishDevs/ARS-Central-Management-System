import "server-only";
import { resolveScope, type Scope, type Viewer } from "@/server/analytics/scope";
import { comparisonPeriod, indiaToday, resolvePeriod, type CompareMode, type Period } from "@/server/analytics/periods";
import { parseAnalyticsQuery, periodInput, type QuerySpec } from "@/server/analytics/core/query";

// v1.101.0 (D-532; Stage 1 audit §4.1, from v1.99.0's ticketBoardContext): what
// every Analytics module page, export and saved view starts from. The scope is
// always resolved here from the scopes this viewer has (resolveScope, cached per
// request), whatever the address says; the period comes from the module's
// default when none is named; every other parameter is validated by the
// module's spec before it reaches SQL. A module adds its own scope adapter on
// top (tickets: ticketScopeFor; meetings, people… as they move over).
type Query = Record<string, string | undefined>;
const IST = 330 * 60_000;
export const istStart = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - IST);
export const istEnd = (day: string) => new Date(istStart(day).getTime() + 86_400_000);

export interface AnalyticsContext<Q> {
  scope: Scope;
  scopes: Scope[];
  period: Period;
  previous: Period;
  compare: CompareMode;
  query: Q;
  now: Date;
}

export async function analyticsContext<Q>(viewer: Viewer, raw: Query, spec: QuerySpec, now = new Date()): Promise<AnalyticsContext<Q>> {
  const { scope, scopes } = await resolveScope(raw.scope, viewer);
  const period = resolvePeriod(periodInput(raw, spec), indiaToday(now));
  const compare: CompareMode = raw.compare === "LAST_YEAR" ? "LAST_YEAR" : "PREVIOUS";
  const previous = comparisonPeriod(period, compare);
  return { scope, scopes, period, previous, compare, query: parseAnalyticsQuery<Q>(raw, spec), now };
}
