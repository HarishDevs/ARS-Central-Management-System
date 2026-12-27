import { describe, expect, it } from "vitest";
import { ageBucket, lastMonths, monthsBetween, rupees } from "@/features/assets/dashboard/buckets";

// v1.128.0 (WORKER A1): the dashboard's pure helpers.
describe("lastMonths", () => {
  it("lists twelve months up to today's, oldest first, across a year end", () => {
    const months = lastMonths("2026-03-15", 12);
    expect(months).toHaveLength(12);
    expect(months[0]).toBe("2025-04");
    expect(months[11]).toBe("2026-03");
    expect(months).toContain("2025-12");
    expect(months).toContain("2026-01");
  });
  it("handles January and a short count", () => {
    expect(lastMonths("2027-01-01", 3)).toEqual(["2026-11", "2026-12", "2027-01"]);
  });
});

describe("ageBucket", () => {
  const today = "2026-12-27";
  it("puts assets in whole-year buckets by purchase date", () => {
    expect(ageBucket("2026-01-01", today)).toBe("lt1");
    expect(ageBucket("2025-12-28", today)).toBe("lt1"); // one day short of a year
    expect(ageBucket("2025-12-27", today)).toBe("1to2");
    expect(ageBucket("2024-06-30", today)).toBe("2to3");
    expect(ageBucket("2023-12-27", today)).toBe("3to5");
    expect(ageBucket("2021-12-28", today)).toBe("3to5");
    expect(ageBucket("2021-12-27", today)).toBe("5plus");
  });
  it("is unknown without a real date, and a future date counts as new", () => {
    expect(ageBucket(null, today)).toBe("unknown");
    expect(ageBucket("27/12/2026", today)).toBe("unknown");
    expect(ageBucket("2027-02-01", today)).toBe("lt1");
  });
  it("counts whole months only", () => {
    expect(monthsBetween("2026-01-31", "2026-02-28")).toBe(0);
    expect(monthsBetween("2026-01-15", "2026-02-15")).toBe(1);
  });
});

describe("rupees (chart drawing only)", () => {
  it("rounds DECIMAL text to whole rupees, half up", () => {
    expect(rupees("123456.78")).toBe(123457);
    expect(rupees("123456.49")).toBe(123456);
    expect(rupees("10.5")).toBe(11);
    expect(rupees("0.00")).toBe(0);
    expect(rupees("-20.50")).toBe(-21);
  });
  it("treats empty or odd values as zero", () => {
    expect(rupees(null)).toBe(0);
    expect(rupees("")).toBe(0);
    expect(rupees("abc")).toBe(0);
  });
});
