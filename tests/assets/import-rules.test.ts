import { describe, expect, it } from "vitest";
import { autoMap, cleanMapping, errorReportRows, normaliseHeader, parseDate, parseSpecs, planAssetImport, tagPattern, type ImportSnapshot } from "@/features/assets/ops/import-rules";

// v1.128.0 (spec §13): the pure parts of the Excel import (mapping, row checks, error report).
const snapshot = (over: Partial<ImportSnapshot> = {}): ImportSnapshot => ({
  categories: [
    { id: 1, code: "LAPTOP", name: "Laptop", idPrefix: "LAP", active: true, specFields: [{ key: "cpu", label: "CPU", type: "TEXT", required: true }], depMethod: "SLM", usefulLifeMonths: 36, wdvRatePercent: null, residualPercent: "5.0000", proRata: "MONTH", capitaliseMin: "5000.00" },
    { id: 2, code: "MONITOR", name: "Monitor", idPrefix: "MON", active: true, specFields: [], depMethod: "SLM", usefulLifeMonths: 60, wdvRatePercent: null, residualPercent: "5.0000", proRata: "MONTH", capitaliseMin: "5000.00" },
  ],
  brands: [{ id: 1, name: "Dell", active: true }],
  models: [{ id: 1, name: "Latitude 5440", brandId: 1, active: true }],
  vendors: [{ id: 1, code: "DELL-IN", name: "Dell India", active: true }],
  locations: [{ id: 1, code: "PUNE-P1", active: true }],
  users: [{ id: 7, loginId: "E1001", email: "asha@example.com", name: "Asha", active: true, departmentId: 3 }],
  assets: [{ id: 50, tag: "ARS-MON-00007", categoryId: 2, status: "AVAILABLE", serialKey: "SNEXIST1" }],
  idFormat: "ARS-{PREFIX}-{SEQ5}",
  fyStartMonth: 4,
  mayFinance: true,
  mayInfra: true,
  ...over,
});

const header = ["Asset ID", "Category", "Asset name", "Serial number", "Specifications", "Employee", "Location code", "Purchase date", "Purchase cost"];
// Most row checks run as an importer without the financial view (no cost needed);
// a financial importer must give the cost of a depreciated category, as when registering.
const noFinance = snapshot({ mayFinance: false });
const plan = (rows: string[][], snap = noFinance) => planAssetImport(header, rows.map((cells, index) => ({ line: index + 2, cells })), autoMap(header), snap);

describe("mapping", () => {
  it("matches columns by their names and aliases", () => {
    const mapping = autoMap(header);
    expect(mapping.assetTag).toBe(0);
    expect(mapping.category).toBe(1);
    expect(mapping.name).toBe(2);
    expect(mapping.serialNo).toBe(3);
    expect(mapping.employee).toBe(5);
    expect(mapping.location).toBe(6);
    expect(normaliseHeader("  Serial_No. ")).toBe("serial no");
  });
  it("keeps only column numbers inside the sheet", () => {
    const mapping = cleanMapping({ name: 2, category: "1", serialNo: 99, notes: "x" }, header.length);
    expect(mapping).toMatchObject({ name: 2, category: 1, serialNo: null, notes: null });
  });
});

describe("helpers", () => {
  it("dates in ISO or Indian order; impossible dates refused", () => {
    expect(parseDate("2026-04-01")).toBe("2026-04-01");
    expect(parseDate("01/04/2026")).toBe("2026-04-01");
    expect(parseDate("31-02-2026")).toBeNull();
    expect(parseDate("1890-01-01")).toBeNull();
  });
  it("the Asset ID format as a pattern", () => {
    expect(tagPattern("ARS-{PREFIX}-{SEQ5}", "LAP").test("ARS-LAP-00012")).toBe(true);
    expect(tagPattern("ARS-{PREFIX}-{SEQ5}", "LAP").test("ARS-MON-00012")).toBe(false);
    expect(tagPattern("ARS-{PREFIX}-{SEQ5}", "LAP").test("LAP-1")).toBe(false);
  });
  it("specifications as key=value pairs", () => {
    expect(parseSpecs("CPU = i5; RAM GB=16")).toEqual({ cpu: "i5", ram_gb: "16" });
    expect(parseSpecs("no pairs here")).toBeNull();
  });
});

describe("row checks", () => {
  it("a sound new row with a verified employee and location is planned for creation and allocation", () => {
    const result = plan([["", "LAPTOP", "Asha laptop", "SN-1", "cpu=i5", "E1001", "PUNE-P1", "2026-04-01", "65,000"]], snapshot());
    expect(result.counts).toMatchObject({ total: 1, create: 1, error: 0, flagged: 0 });
    const row = result.rows[0]!;
    expect(row.assignTo).toBe(7);
    expect(row.locationVerified).toBe(true);
    expect(row.values.purchase_cost).toBe("65000.00");
  });
  it("a duplicate serial in the file and against the register is an error; never dropped silently", () => {
    const result = plan([
      ["", "LAPTOP", "One", "SN-9", "cpu=i5", "", "", "", ""],
      ["", "LAPTOP", "Two", "sn 9", "cpu=i5", "", "", "", ""],
      ["", "MONITOR", "Three", "SN-EXIST-1", "", "", "", "", ""],
    ]);
    expect(result.rows.map((row) => row.action)).toEqual(["create", "error", "error"]);
    expect(result.rows[1]!.problems[0]!.message).toMatch(/also on row 2/);
    expect(result.rows[2]!.problems[0]!.message).toMatch(/already registered/);
    expect(result.counts.total).toBe(3);
  });
  it("an unknown employee or location: imported without assignment, flagged for verification", () => {
    const result = plan([["", "LAPTOP", "Who", "SN-2", "cpu=i5", "nobody", "NOWHERE", "", ""]]);
    const row = result.rows[0]!;
    expect(row.problems).toEqual([]);
    expect(row.action).toBe("create");
    expect(row.assignTo).toBeNull();
    expect(row.locationVerified).toBe(false);
    expect(row.flags.length).toBeGreaterThan(0);
  });
  it("Asset IDs: an existing one updates (same category), a new one must follow the format", () => {
    const result = plan([
      ["ARS-MON-00007", "MONITOR", "Renamed", "", "", "", "", "", ""],
      ["ARS-LAP-00900", "LAPTOP", "Kept tag", "SN-3", "cpu=i7", "", "", "", ""],
      ["LAP-X", "LAPTOP", "Bad tag", "SN-4", "cpu=i7", "", "", "", ""],
      ["ARS-MON-00007", "LAPTOP", "Wrong category", "", "cpu=i7", "", "", "", ""],
    ]);
    expect(result.rows.map((row) => row.action)).toEqual(["update", "create", "error", "error"]);
    expect(result.rows[0]!.existingId).toBe(50);
    expect(result.rows[0]!.provided).toContain("name");
    expect(result.rows[1]!.assetTag).toBe("ARS-LAP-00900");
  });
  it("required category, name and specifications; bad money and dates", () => {
    const result = plan([
      ["", "", "No category", "", "", "", "", "", ""],
      ["", "LAPTOP", "No cpu", "SN-5", "", "", "", "", ""],
      ["", "MONITOR", "Bad money", "", "", "", "", "31/31/2026", "12.345"],
    ]);
    const finance = plan([["", "MONITOR", "Bad money", "", "", "", "", "31/31/2026", "12.345"], ["", "LAPTOP", "No cost", "SN-9", "cpu=i5", "", "", "", ""]], snapshot());
    expect(result.rows.slice(0, 2).every((row) => row.action === "error")).toBe(true);
    expect(result.rows[2]!.problems.map((p) => p.field)).toContain("purchaseDate");
    expect(finance.rows[0]!.problems.map((p) => p.field)).toEqual(expect.arrayContaining(["purchaseDate", "purchaseCost"]));
    expect(finance.rows[1]!.problems[0]!.message).toMatch(/give the purchase or capitalised cost/);
  });
  it("financial columns are ignored for an importer without the financial view", () => {
    const result = plan([["", "MONITOR", "Mon", "SN-6", "", "", "", "", "9999"]]);
    expect(result.rows[0]!.values.purchase_cost).toBeUndefined();
  });
  it("the error report lists every invalid and flagged row with its problems", () => {
    const result = plan([
      ["", "LAPTOP", "Good", "SN-7", "cpu=i5", "E1001", "PUNE-P1", "", ""],
      ["", "NOPE", "Bad", "", "", "", "", "", ""],
      ["", "MONITOR", "Flagged", "SN-8", "", "ghost", "", "", ""],
    ]);
    const report = errorReportRows(header, result);
    expect(report.header.slice(0, 3)).toEqual(["Row", "Result", "Problems"]);
    expect(report.rows.map((row) => row[0])).toEqual(["3", "4"]);
    expect(report.rows[0]![1]).toBe("Not imported");
  });
});
