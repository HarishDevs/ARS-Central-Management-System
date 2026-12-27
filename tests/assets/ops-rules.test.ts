import { describe, expect, it } from "vitest";
import { checkCategory, checkGstin, checkSpecFields, isMaintenanceOverdue, makesCycle, parseHours, seatsFree, underWarranty, type CategoryForm } from "@/features/assets/ops/rules";

// v1.128.0 (worker B): the pure rules of masters, vendors, maintenance, licences and warranty.
const form = (over: Partial<CategoryForm> = {}): CategoryForm => ({ code: "LAPTOP", name: "Laptop", idPrefix: "LAP", isAccessory: false, isConsumable: false, specFields: "[]", depMethod: "SLM", usefulLifeMonths: "36", wdvRatePercent: "", residualPercent: "5", proRata: "MONTH", capitaliseMin: "5000", lowStockLevel: "", ...over });

describe("category rules", () => {
  it("accepts a sound category and keeps money and rates exact", () => {
    const result = checkCategory(form({ depMethod: "WDV", wdvRatePercent: "40", capitaliseMin: "5,000.50", residualPercent: "5.25" }));
    expect(result.ok).toBe(true);
  });
  it("rejects a bad prefix, a WDV without rate, a residual of 100% and fractional paise", () => {
    const result = checkCategory(form({ idPrefix: "lap!", depMethod: "WDV", wdvRatePercent: "", residualPercent: "100", capitaliseMin: "1.234" }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(Object.keys(result.errors)).toEqual(expect.arrayContaining(["idPrefix", "wdvRatePercent", "residualPercent", "capitaliseMin"]));
  });
  it("prefix is 2 to 8 capitals or digits", () => {
    expect(checkCategory(form({ idPrefix: "L" })).ok).toBe(false);
    expect(checkCategory(form({ idPrefix: "ABCDEFGH" })).ok).toBe(true);
    expect(checkCategory(form({ idPrefix: "ABCDEFGHI" })).ok).toBe(false);
  });
  it("checks the specification fields", () => {
    expect(checkSpecFields([{ key: "cpu", label: "CPU", type: "TEXT", required: true }]).ok).toBe(true);
    expect(checkSpecFields([{ key: "1cpu", label: "CPU", type: "TEXT", required: true }]).ok).toBe(false);
    const lowered = checkSpecFields([{ key: "RAM_GB", label: "RAM", type: "NUMBER", required: false }]);
    expect(lowered.ok && lowered.fields[0]?.key).toBe("ram_gb");
    expect(checkSpecFields([{ key: "a", label: "A", type: "TEXT" }, { key: "a", label: "B", type: "TEXT" }]).ok).toBe(false);
    expect(checkSpecFields([{ key: "kind", label: "Kind", type: "CHOICE", choices: ["Laser"] }]).ok).toBe(false);
    expect(checkSpecFields([{ key: "kind", label: "Kind", type: "CHOICE", choices: ["Laser", "Inkjet"] }]).ok).toBe(true);
  });
});

describe("other rules", () => {
  it("GSTIN format", () => {
    expect(checkGstin("27AAPFU0939F1ZV")).toBeNull();
    expect(checkGstin("27aapfu0939f1zv")).toBeNull();
    expect(checkGstin("12345")).toBeTruthy();
  });
  it("a location can't sit inside itself or its own children", () => {
    const parents = new Map<number, number | null>([[1, null], [2, 1], [3, 2]]);
    expect(makesCycle(1, 3, parents)).toBe(true);
    expect(makesCycle(1, 1, parents)).toBe(true);
    expect(makesCycle(3, 1, parents)).toBe(false);
    expect(makesCycle(null, 3, parents)).toBe(false);
  });
  it("maintenance is overdue past its due date, or after N days without one", () => {
    expect(isMaintenanceOverdue({ status: "OPEN", dueOn: "2026-12-01", createdDay: "2026-11-30" }, "2026-12-02", 7)).toBe(true);
    expect(isMaintenanceOverdue({ status: "CLOSED", dueOn: "2026-12-01", createdDay: "2026-11-30" }, "2026-12-02", 7)).toBe(false);
    expect(isMaintenanceOverdue({ status: "IN_PROGRESS", dueOn: null, createdDay: "2026-12-01" }, "2026-12-05", 7)).toBe(false);
    expect(isMaintenanceOverdue({ status: "IN_PROGRESS", dueOn: null, createdDay: "2026-12-01" }, "2026-12-10", 7)).toBe(true);
  });
  it("hours, seats and warranty", () => {
    expect(parseHours("12.5")).toBe("12.5");
    expect(parseHours("-1")).toBeNull();
    expect(seatsFree(5, 7)).toBe(0);
    expect(underWarranty("2026-12-27", "2027-01-01", [])).toBe(true);
    expect(underWarranty("2026-12-27", "2026-01-01", [{ start: "2026-01-01", end: "2027-03-31" }])).toBe(true);
    expect(underWarranty("2026-12-27", null, [])).toBe(false);
  });
});
