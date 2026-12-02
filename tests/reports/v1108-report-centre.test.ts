import { describe, expect, it } from "vitest";
import { readShape, shapeIsPlain, shapeParams, shapeResult, ROW_COUNT_KEY } from "@/server/reports/shape";
import { describeSchedule, nextRunAt, FREQUENCIES } from "@/server/reports/schedule-time";
import { filterFields, humanize } from "@/server/reports/filters";
import { centreHref, legacyReportHref } from "@/features/analytics/reports/links";
import { cleanQuery } from "@/server/reports/run";
import { MODULE_QUERY_SPECS } from "@/server/analytics/modules/specs";
import type { ReportResult } from "@/server/reports/catalogue";

// v1.108.0 (D-620..D-628): the Report Centre's pure parts.
const base: ReportResult = {
  columns: [
    { key: "no", label: "Request", kind: "text" },
    { key: "department", label: "Department", kind: "text" },
    { key: "hours", label: "Hours", kind: "hours" },
    { key: "rate", label: "Rate %", kind: "percent" },
    { key: "count", label: "Items", kind: "number" },
    { key: "at", label: "Raised", kind: "datetime" },
  ],
  rows: [
    ["R-1", "Sales", 2, 50, 3, "2026-12-01T20:00:00.000Z"],
    ["R-2", "Sales", 4, 100, null, "2026-12-01T10:00:00.000Z"],
    ["R-3", "", 6, 0, 5, null],
    ["R-4", "IT", null, null, 1, "2026-12-02T01:00:00.000Z"],
  ],
  truncated: false,
};

describe("column choice (D-622)", () => {
  it("keeps only the report's own keys, in the order asked", () => {
    const shape = readShape({ cols: "count.no.bogus.no", group: "nope", agg: "median" }, base.columns);
    expect(shape).toEqual({ cols: ["count", "no"], group: null, agg: null });
    const out = shapeResult(base, shape);
    expect(out.columns.map((column) => column.key)).toEqual(["count", "no"]);
    expect(out.rows[0]).toEqual([3, "R-1"]);
    expect(out.rows).toHaveLength(4);
  });
  it("no choice leaves the result exactly as the report made it", () => {
    const shape = readShape({}, base.columns);
    expect(shapeIsPlain(shape)).toBe(true);
    expect(shapeResult(base, shape)).toEqual(base);
    expect(readShape({ cols: "no;drop table" }, base.columns).cols).toBeNull();
  });
  it("group by counts the rows per value (blank kept as (blank)), most first", () => {
    const out = shapeResult(base, readShape({ group: "department" }, base.columns));
    expect(out.columns.map((column) => column.key)).toEqual(["department", ROW_COUNT_KEY]);
    expect(out.rows).toEqual([
      ["Sales", 2],
      ["(blank)", 1],
      ["IT", 1],
    ]);
    // every row is counted once: the group total = the report's row count
    expect(out.rows.reduce((sum, row) => sum + Number(row[1]), 0)).toBe(base.rows.length);
  });
  it("sum leaves percentages out and ignores empty cells; average and min / max over the chosen number columns", () => {
    const sum = shapeResult(base, readShape({ group: "department", agg: "sum" }, base.columns));
    expect(sum.columns.map((column) => column.key)).toEqual(["department", ROW_COUNT_KEY, "sum_hours", "sum_count"]);
    expect(sum.rows[0]).toEqual(["Sales", 2, 6, 3]);
    const avg = shapeResult(base, readShape({ group: "department", agg: "avg", cols: "department.rate" }, base.columns));
    expect(avg.columns.map((column) => column.key)).toEqual(["department", ROW_COUNT_KEY, "avg_rate"]);
    expect(avg.rows[0]).toEqual(["Sales", 2, 75]);
    expect(avg.rows.find((row) => row[0] === "IT")).toEqual(["IT", 1, null]);
    const max = shapeResult(base, readShape({ agg: "max" }, base.columns));
    expect(max.rows).toEqual([["All rows", 4, 6, 100, 5]]);
  });
  it("a timestamp groups by its India date", () => {
    const out = shapeResult(base, readShape({ group: "at" }, base.columns));
    // 20:00 UTC on 1 Dec is 01:30 on 2 Dec in India
    expect(out.rows).toEqual(
      expect.arrayContaining([
        ["2026-12-02", 2],
        ["2026-12-01", 1],
        ["(blank)", 1],
      ]),
    );
    expect(out.columns[0]!.kind).toBe("date");
  });
  it("sorts the shaped rows by any of its columns, both ways", () => {
    const out = shapeResult(base, readShape({ group: "department" }, base.columns), { sortBy: "department", dir: "desc" });
    expect(out.rows.map((row) => row[0])).toEqual(["Sales", "IT", "(blank)"]);
    const plain = shapeResult(base, readShape({}, base.columns), { sortBy: "hours", dir: "desc" });
    expect(plain.rows.map((row) => row[0])).toEqual(["R-3", "R-2", "R-1", "R-4"]);
  });
  it("keeps truncated so a total over a cut list says so", () => {
    expect(shapeResult({ ...base, truncated: true }, readShape({ group: "department" }, base.columns)).truncated).toBe(true);
    expect(shapeParams({ cols: ["a", "b"], group: "a", agg: "sum" })).toEqual({ cols: "a.b", group: "a", agg: "sum" });
  });
});

describe("report query cleaning (D-624)", () => {
  it("keeps the module filters, the column choice and the old keys; drops anything else", () => {
    const out = cleanQuery({ scope: "TEAM", period: "30d", tstatus: "OPEN", assignee: "12", view: "overdue", q: "steel pipes", cols: "no.title", group: "status", agg: "sum", evil: "x", sortBy: "no", dir: "desc", page: "3", size: "100", tab: "register" });
    expect(out).toEqual({ scope: "TEAM", period: "30d", tstatus: "OPEN", assignee: "12", view: "overdue", q: "steel pipes", cols: "no.title", group: "status", agg: "sum", sortBy: "no", dir: "desc" });
  });
  it("refuses unsafe values", () => {
    expect(cleanQuery({ q: "<script>", step: "a\u0000b", cols: "no,title", agg: "median", assignee: "1 OR 1=1", group: "a.b" })).toEqual({});
    expect(cleanQuery({ step: "Finance HOD" })).toEqual({ step: "Finance HOD" });
  });
});

describe("Quarterly and Financial-year schedules (D-625)", () => {
  const ist = (iso: string) => new Date(new Date(iso).getTime() - 330 * 60_000); // an India wall-clock time as UTC
  it("offers the five frequencies and no custom", () => {
    expect(FREQUENCIES).toEqual(["DAILY", "WEEKLY", "MONTHLY", "QUARTERLY", "YEARLY"]);
  });
  it("quarterly runs on the chosen day of April, July, October and January", () => {
    const at = { frequency: "QUARTERLY" as const, weekday: null, monthDay: 5, hourIst: 8 };
    expect(nextRunAt(at, ist("2026-12-03T10:00:00Z")).toISOString()).toBe(ist("2027-01-05T08:00:00Z").toISOString());
    expect(nextRunAt(at, ist("2027-01-05T08:00:00Z")).toISOString()).toBe(ist("2027-04-05T08:00:00Z").toISOString());
    expect(nextRunAt(at, ist("2027-01-05T07:59:00Z")).toISOString()).toBe(ist("2027-01-05T08:00:00Z").toISOString());
    expect(nextRunAt(at, ist("2027-04-06T00:00:00Z")).toISOString()).toBe(ist("2027-07-05T08:00:00Z").toISOString());
    expect(nextRunAt(at, ist("2027-08-01T00:00:00Z")).toISOString()).toBe(ist("2027-10-05T08:00:00Z").toISOString());
  });
  it("financial year runs once a year on the chosen month and day (default 1 April)", () => {
    const fy = { frequency: "YEARLY" as const, weekday: null, monthDay: 1, hourIst: 9 };
    expect(nextRunAt(fy, ist("2026-12-03T10:00:00Z")).toISOString()).toBe(ist("2027-04-01T09:00:00Z").toISOString());
    expect(nextRunAt({ ...fy, monthOfYear: 4 }, ist("2027-04-01T09:00:00Z")).toISOString()).toBe(ist("2028-04-01T09:00:00Z").toISOString());
    expect(nextRunAt({ ...fy, monthOfYear: 12, monthDay: 28 }, ist("2026-12-03T10:00:00Z")).toISOString()).toBe(ist("2026-12-28T09:00:00Z").toISOString());
    expect(nextRunAt({ ...fy, monthOfYear: 12, monthDay: 2 }, ist("2026-12-03T10:00:00Z")).toISOString()).toBe(ist("2027-12-02T09:00:00Z").toISOString());
  });
  it("describes them in words", () => {
    expect(describeSchedule({ frequency: "QUARTERLY", weekday: null, monthDay: 5, hourIst: 8 })).toBe("On day 5 of April, July, October and January at 08:00");
    expect(describeSchedule({ frequency: "YEARLY", weekday: null, monthDay: 1, hourIst: 9, monthOfYear: null })).toBe("Each financial year on 1 April at 09:00");
  });
  it("the old frequencies are unchanged", () => {
    expect(nextRunAt({ frequency: "MONTHLY", weekday: null, monthDay: 1, hourIst: 8 }, ist("2026-12-03T10:00:00Z")).toISOString()).toBe(ist("2027-01-01T08:00:00Z").toISOString());
    expect(nextRunAt({ frequency: "DAILY", weekday: null, monthDay: null, hourIst: 8 }, ist("2026-12-03T10:00:00Z")).toISOString()).toBe(ist("2026-12-04T08:00:00Z").toISOString());
  });
});

describe("module filters on Generate (D-624)", () => {
  it("reads the module's own spec: choice lists, departments, people, search; never paging or sorting", () => {
    const fields = filterFields(MODULE_QUERY_SPECS.tasks, { tstatus: "OPEN" });
    const params = fields.map((field) => field.param);
    expect(params).toEqual(expect.arrayContaining(["prio", "dept", "assignee", "tstatus", "timely", "view", "q"]));
    expect(params).not.toEqual(expect.arrayContaining(["sort"]));
    expect(params.some((param) => ["page", "size", "dir", "tab"].includes(param))).toBe(false);
    expect(fields.find((field) => field.param === "dept")!.kind).toBe("department");
    expect(fields.find((field) => field.param === "assignee")!.kind).toBe("person");
    expect(fields.find((field) => field.param === "tstatus")!.value).toBe("OPEN");
    expect(humanize("IN_PROGRESS")).toBe("In progress");
    expect(humanize("overdueNow")).toBe("Overdue now");
    expect(humanize("30")).toBe("30");
  });
});

describe("one address, old ones redirect (D-626)", () => {
  it("old Report Centre addresses keep every parameter", () => {
    expect(legacyReportHref(null, {})).toBe("/users/analytics/reports");
    expect(legacyReportHref("request_register", { period: "90d", scope: "ORGANISATION" })).toBe("/users/analytics/reports?period=90d&scope=ORGANISATION&report=request_register&tab=generate");
    expect(legacyReportHref("Bad-Key", { period: "90d" })).toBe("/users/analytics/reports?period=90d");
    expect(centreHref({ tab: "history", page: "", report: undefined })).toBe("/users/analytics/reports?tab=history");
  });
});
