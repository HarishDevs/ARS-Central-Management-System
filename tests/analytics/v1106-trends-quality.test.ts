import { describe, expect, it } from "vitest";
import { forecastNext } from "@/server/analytics/center";
import { legacyAnalyticsHref } from "@/server/analytics/core/legacy";
import { parseAnalyticsQuery } from "@/server/analytics/core/query";
import { cleanViewQuery } from "@/server/analytics/core/views";
import { METRIC_V2 } from "@/server/analytics/dictionary";
import { MODULE_EXPORTERS } from "@/server/analytics/modules/exporters";
import { MODULE_QUERY_SPECS } from "@/server/analytics/modules/specs";
import { qualityCheckSql } from "@/lib/db/repositories/analytics-center.repository";
import { averageMiss, backTest, changeOf, comparisonWindows, confidenceOf, forecastFrom, historyWindowEnds, monthRange, nextMonth, TRENDS_QUERY_SPEC, type TrendsQuery } from "@/server/analytics/modules/trends/spec";
import { canAct, CHECK_SEVERITY, cleanNote, ISSUE_ACTIONS, ISSUE_STATUSES, QUALITY_CHECK_KEYS, QUALITY_QUERY_SPEC, recordPath, statusesOf, type QualityQuery } from "@/server/analytics/modules/quality/spec";
import { resolvePeriod } from "@/server/analytics/periods";

// v1.106.0 (D-600..D-609): the pure rules of Trends & Forecasts and Data Quality.
const months = (from: string, count: number) => {
  const out = [from];
  while (out.length < count) out.push(nextMonth(out[out.length - 1]!));
  return out;
};

describe("Trends: windows and changes", () => {
  it("12 / 24 / 36 months are consecutive twelve-month windows ending with the given day", () => {
    expect(historyWindowEnds("2026-12-02", 12)).toEqual(["2026-12-02"]);
    expect(historyWindowEnds("2026-12-02", 24)).toEqual(["2025-12-31", "2026-12-02"]);
    expect(historyWindowEnds("2026-03-15", 36)).toEqual(["2024-03-31", "2025-03-31", "2026-03-15"]);
  });

  it("change = now − before, and % of before (one decimal); none from 0; null without a figure", () => {
    expect(changeOf(15, 10)).toEqual({ diff: 5, percent: 50 });
    expect(changeOf(10, 15)).toEqual({ diff: -5, percent: -33.3 });
    expect(changeOf(3, 0)).toEqual({ diff: 3, percent: null });
    expect(changeOf(0, 0)).toEqual({ diff: 0, percent: null });
    expect(changeOf(5, null)).toBeNull();
    expect(changeOf(62.5, 50)).toEqual({ diff: 12.5, percent: 25 });
    // Consistency: percent always equals diff ÷ before (rounded).
    for (const [now, before] of [[7, 3], [100, 99], [1, 7], [250, 1000]] as const) {
      const change = changeOf(now, before)!;
      expect(change.percent).toBeCloseTo(Math.round((change.diff / before) * 1000) / 10, 5);
    }
  });

  it("comparison windows: last month, last financial quarter, financial year to date against last year", () => {
    const period = resolvePeriod({ key: "30d" }, "2026-12-02");
    const prev = resolvePeriod({ key: "custom", from: "2026-10-03", to: "2026-11-01" }, "2026-12-02");
    expect(comparisonWindows("period", period, prev, "2026-12-02")).toEqual({ current: period, previous: prev });
    const month = comparisonWindows("month", period, prev, "2026-12-02");
    expect([month.current.from, month.current.to, month.previous.from, month.previous.to]).toEqual(["2026-11-01", "2026-11-30", "2026-10-01", "2026-10-31"]);
    const january = comparisonWindows("month", period, prev, "2027-01-10");
    expect([january.current.from, january.previous.from]).toEqual(["2026-12-01", "2026-11-01"]);
    const quarter = comparisonWindows("quarter", period, prev, "2026-12-02");
    expect([quarter.current.from, quarter.current.to, quarter.previous.from, quarter.previous.to]).toEqual(["2026-07-01", "2026-09-30", "2026-04-01", "2026-06-30"]);
    const q1 = comparisonWindows("quarter", period, prev, "2027-02-10");
    expect([q1.current.from, q1.current.to, q1.previous.from]).toEqual(["2026-10-01", "2026-12-31", "2026-07-01"]);
    const fy = comparisonWindows("fy", period, prev, "2026-12-02");
    expect([fy.current.from, fy.current.to, fy.previous.from, fy.previous.to]).toEqual(["2026-04-01", "2026-12-02", "2025-04-01", "2025-12-02"]);
  });

  it("month ranges and the address spec", () => {
    expect(monthRange("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    const query = parseAnalyticsQuery<TrendsQuery>({ tab: "forecast", months: "48", basis: "fy", dmeasure: "requests_raised" }, TRENDS_QUERY_SPEC);
    expect(query).toEqual({ tab: "forecast", months: "12", basis: "fy", measure: "requests_raised" });
    expect(MODULE_QUERY_SPECS.trends).toBe(TRENDS_QUERY_SPEC);
    expect(cleanViewQuery({ tab: "historical", months: "36", junk: "x", period: "90d" }, TRENDS_QUERY_SPEC)).toEqual({ tab: "historical", months: "36", period: "90d" });
  });
});

describe("Trends: forecasting keeps the straight-line baseline", () => {
  const linear = (n: number) => Array.from({ length: n }, (_, index) => 10 + 2 * index);

  it("forecastFrom = forecastNext on the last 12 complete months, with the months used and a confidence", () => {
    const list = months("2027-01", 14);
    const values = linear(14);
    const forecast = forecastFrom(list, values)!;
    expect({ value: forecast.value, low: forecast.low, high: forecast.high }).toEqual(forecastNext(values.slice(-12))!);
    expect(forecast.value).toBe(38);
    expect([forecast.historyFrom, forecast.historyTo]).toEqual(["2027-03", "2028-02"]);
    expect(forecast.confidence).toBe("High");
  });

  it("no estimate before 12 complete months of data; months before the first record (null) are never used as 0", () => {
    const list = months("2026-01", 20);
    const values: (number | null)[] = [...Array(9).fill(null), ...linear(11)];
    expect(forecastFrom(list, values)).toBeNull();
    expect(forecastFrom(list, [...Array(8).fill(null), ...linear(12)])).not.toBeNull();
    expect(forecastFrom(list.slice(0, 5), [1, 2, 3, 4, 5])).toBeNull();
  });

  it("confidence bands: half the range against the estimate", () => {
    expect(confidenceOf(100, 90, 110)).toBe("High");
    expect(confidenceOf(100, 70, 130)).toBe("Medium");
    expect(confidenceOf(100, 50, 150)).toBe("Low");
    expect(confidenceOf(0, 0, 0)).toBe("High");
  });

  it("back-test: each month with 12 months of history before it, against the actual", () => {
    const list = months("2027-01", 15);
    const values = [...linear(14), 60];
    const rows = backTest(list, values);
    expect(rows.map((row) => row.month)).toEqual(list.slice(12));
    expect(rows[0]).toMatchObject({ forecast: 34, actual: 34, miss: 0, withinRange: true });
    expect(rows[2]).toMatchObject({ actual: 60, withinRange: false });
    expect(averageMiss(rows)).toBeGreaterThan(0);
    expect(averageMiss([])).toBeNull();
    expect(backTest(months("2026-09", 4), [1, 2, 3, 4])).toEqual([]);
  });
});

describe("Data quality: checks, severities, statuses", () => {
  const definitions = qualityCheckSql({ kind: "ORGANISATION", label: "Whole organisation" }, { id: 1, roles: ["IT_ADMIN"] }, "2026-12-02");

  it("the 14 checks keep their keys and order; each has the Stage 1 audit's severity", () => {
    expect(definitions.map((check) => check.key)).toEqual([...QUALITY_CHECK_KEYS]);
    expect(Object.keys(CHECK_SEVERITY).sort()).toEqual([...QUALITY_CHECK_KEYS].sort());
    const by = (severity: string) => QUALITY_CHECK_KEYS.filter((key) => CHECK_SEVERITY[key] === severity).sort();
    expect(by("CRITICAL")).toEqual(["req_inactive_approver", "req_no_pending"]);
    expect(by("HIGH")).toEqual(["info_expired_pending", "info_no_recipients", "req_closed_no_time", "task_inactive_assignee"]);
    expect(by("MEDIUM")).toEqual(["info_ack_before_publish", "info_bad_dates", "info_no_publish_time", "people_no_department", "task_done_no_time", "task_no_department"]);
    expect(by("LOW")).toEqual(["people_no_manager", "task_no_due"]);
  });

  it("every check is in the dictionary under its own label, Lower is better, opening its issues", () => {
    for (const check of definitions) {
      const metric = METRIC_V2[`dq_${check.key}`]!;
      expect(metric, check.key).toBeDefined();
      expect(metric.name).toBe(`Check: ${check.label}`);
      expect(metric.direction).toBe("down_good");
      expect(metric.module).toBe("quality");
      expect(metric.drill).toBe(`quality:issues:check=${check.key}`);
    }
    for (const key of ["dq_open", "dq_severity", "dq_fixed", "dq_verified", "dq_detected", "dq_resolved", "dq_reopened", "dq_unassigned", "tr_change", "tr_history_months", "tr_department_trend", "f_requests", "f_tasks", "f_backlog", "f_confidence", "f_backtest", "f_department_workload"]) expect(METRIC_V2[key], key).toBeDefined();
    expect(METRIC_V2.tr_change!.module).toBe("trends");
  });

  it("moves allowed by status (the server checks them again)", () => {
    const allowed = Object.fromEntries(ISSUE_STATUSES.map((status) => [status, ISSUE_ACTIONS.filter((action) => canAct(action, status))]));
    expect(allowed).toEqual({
      OPEN: ["assign", "comment", "fix"],
      REOPENED: ["assign", "comment", "fix"],
      FIXED: ["assign", "comment", "verify", "reopen"],
      VERIFIED: ["comment", "reopen"],
    });
    expect(statusesOf("unresolved")).toEqual(["OPEN", "REOPENED"]);
    expect(statusesOf("all")).toEqual(ISSUE_STATUSES);
  });

  it("links to the record where it is fixed; notes are cleaned and cut", () => {
    expect(recordPath("request", 4)).toBe("/users/requests/4");
    expect(recordPath("approval_task", 4)).toBe("/users/requests/4");
    expect(recordPath("task", 9)).toBe("/users/tasks/9");
    expect(recordPath("info_recipient", 2)).toBe("/users/information/2");
    expect(recordPath("user", 7)).toBe("/admin/users/7");
    expect(cleanNote("  hi\u0000 there ")).toBe("hi there");
    expect(cleanNote("x".repeat(2000))).toHaveLength(1000);
    expect(cleanNote(5)).toBe("");
  });

  it("the address spec validates every filter (tampered values dropped)", () => {
    const query = parseAnalyticsQuery<QualityQuery>({ tab: "issues", check: "task_no_due; DROP", qmod: "Tasks", sev: "HIGH", st: "nope", dview: "fixed", dept: "0", assignee: "-1", issue: "12", ev: "REOPENED", size: "33" }, QUALITY_QUERY_SPEC);
    expect(query).toMatchObject({ tab: "issues", check: null, module: "Tasks", severity: "HIGH", status: "unresolved", dview: "fixed", departmentId: 0, assigneeId: null, issue: 12, event: "REOPENED", size: 25 });
    expect(MODULE_QUERY_SPECS.quality).toBe(QUALITY_QUERY_SPEC);
  });
});

describe("Old addresses and exports", () => {
  it("?board=trends and ?board=quality keep working (module addresses, every other parameter kept)", () => {
    expect(legacyAnalyticsHref("/users/analytics", { board: "trends", scope: "TEAM", period: "90d" })).toBe("/users/analytics/trends?scope=TEAM&period=90d");
    expect(legacyAnalyticsHref("/admin/insights/analytics", { board: "quality", compare: "LAST_YEAR" })).toBe("/admin/insights/analytics/quality?compare=LAST_YEAR");
  });

  it("both modules export through the shared gate; quality only for the IT team", () => {
    expect(MODULE_EXPORTERS.trends!.kinds).toEqual(["monthly", "comparative", "forecast"]);
    expect(MODULE_EXPORTERS.quality!.kinds).toEqual(["issues", "history"]);
    expect(MODULE_EXPORTERS.quality!.allowed({ roles: ["USER"], modules: [] })).toBe(false);
    expect(MODULE_EXPORTERS.quality!.allowed({ roles: ["USER", "IT_ADMIN"], modules: [] })).toBe(true);
    expect(MODULE_EXPORTERS.trends!.allowed({ roles: ["USER"], modules: [] })).toBe(true);
  });
});
