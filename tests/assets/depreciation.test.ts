import { describe, expect, it } from "vitest";
import { annualSchedule, bookValueOn, fyOf, projectSchedule, validateParams, type DepParams } from "@/server/assets/depreciation";
import { divRound, formatInr, parseMoney, parseRate, toDecimal } from "@/server/assets/money";

// v1.128.0 (D-779..D-781): book depreciation against hand-calculated examples.
// Every expected figure below was worked out by hand (shown in the comments),
// not by running the code.

const base = (over: Partial<DepParams>): DepParams => ({
  method: "SLM",
  cost: parseMoney("100000")!,
  residual: parseMoney("5000")!,
  lifeMonths: 36,
  wdvRate: null,
  proRata: "MONTH",
  depStart: "2026-04-15",
  openingAccum: 0n,
  openingAsOf: null,
  disposedOn: null,
  fyStartMonth: 4,
  ...over,
});
const rupees = (paise: bigint) => toDecimal(paise);

describe("money", () => {
  it("parses and formats without floats", () => {
    expect(parseMoney("1,23,456.7")).toBe(12345670n);
    expect(parseMoney("0.1")).toBe(10n);
    expect(parseMoney("12.345")).toBeNull();
    expect(parseMoney("abc")).toBeNull();
    expect(toDecimal(12345670n)).toBe("123456.70");
    expect(toDecimal(-5n)).toBe("-0.05");
    expect(formatInr(123456789n)).toBe("₹12,34,567.89");
    expect(parseRate("40")).toBe(400000n);
    expect(parseRate("13.91")).toBe(139100n);
    expect(parseRate("101")).toBeNull();
  });
  it("rounds half away from zero", () => {
    expect(divRound(5n, 2n)).toBe(3n);
    expect(divRound(-5n, 2n)).toBe(-3n);
    expect(divRound(4n, 3n)).toBe(1n);
    // 0.1 + 0.2 style drift cannot happen: 10 + 20 paise is 30 paise.
    expect(parseMoney("0.1")! + parseMoney("0.2")!).toBe(parseMoney("0.3"));
  });
});

describe("financial year (India default April-March, configurable)", () => {
  it("labels months", () => {
    expect(fyOf("2026-04", 4).label).toBe("FY2026-27");
    expect(fyOf("2027-03", 4).label).toBe("FY2026-27");
    expect(fyOf("2027-04", 4).label).toBe("FY2027-28");
    expect(fyOf("2026-12", 1).label).toBe("FY2026");
  });
});

describe("SLM, month pro-rata", () => {
  // Cost 1,00,000; residual 5,000; life 36 months from 15 Apr 2026.
  // Depreciable 95,000.00 = 9,500,000 paise. Cumulative rounding:
  // month 1 = round(9,500,000 x 1/36) = round(263,888.89) = 263,889 paise = 2,638.89.
  // month 2 = round(9,500,000 x 2/36) - 263,889 = 527,778 - 263,889 = 263,889.
  // FY2026-27 (12 months) = round(9,500,000 x 12/36) = round(3,166,666.67) = 3,166,667 = 31,666.67.
  // After 36 months (Mar 2029) the book value is exactly the residual, 5,000.00.
  const rows = projectSchedule(base({}), "2029-05");
  it("charges the month of start in full and spreads evenly", () => {
    expect(rows[0]).toMatchObject({ month: "2026-04", fy: "FY2026-27" });
    expect(rupees(rows[0]!.charge)).toBe("2638.89");
    expect(rupees(rows[1]!.charge)).toBe("2638.89");
    expect(rupees(rows[0]!.closing)).toBe("97361.11");
  });
  it("totals exactly the depreciable amount and stops at the residual", () => {
    const years = annualSchedule(rows);
    expect(years[0]!.fy).toBe("FY2026-27");
    expect(rupees(years[0]!.charge)).toBe("31666.67");
    const march2029 = rows.find((row) => row.month === "2029-03")!;
    expect(rupees(march2029.closing)).toBe("5000.00");
    expect(rupees(march2029.accumulated)).toBe("95000.00");
    expect(rows.find((row) => row.month === "2029-04")!.charge).toBe(0n);
  });
  it("charges nothing in the month of disposal", () => {
    // Disposed 20 Jun 2026: April and May only = 263,889 + 263,889 = 527,778 paise.
    const disposed = projectSchedule(base({ disposedOn: "2026-06-20" }), "2026-07");
    expect(disposed.map((row) => rupees(row.charge))).toEqual(["2638.89", "2638.89", "0.00", "0.00"]);
    // Book value on the disposal date: 1,00,000 - 5,277.78 = 94,722.22.
    expect(rupees(bookValueOn(base({}), "2026-06-20").nbv)).toBe("94722.22");
  });
  it("continues a carried-in opening balance over the remaining life", () => {
    // Cost 1,20,000, residual 0, life 60 from 1 Apr 2024; 48,000 accumulated as of 31 Mar 2026
    // (24 months done). Remaining 36 months, depreciable 72,000 -> 2,000.00 a month.
    const carried = projectSchedule(base({ cost: parseMoney("120000")!, residual: 0n, lifeMonths: 60, depStart: "2024-04-01", openingAccum: parseMoney("48000")!, openingAsOf: "2026-03-31" }), "2026-05");
    expect(carried[0]!.month).toBe("2026-04");
    expect(carried.map((row) => rupees(row.charge))).toEqual(["2000.00", "2000.00"]);
    expect(rupees(carried[1]!.accumulated)).toBe("52000.00");
  });
});

describe("SLM, day pro-rata", () => {
  it("charges by days in use", () => {
    // Cost 36,500, residual 0, life 12 months from 1 Apr 2026: 365 days, 100.00 a day.
    // April (30 days) = 3,000.00; the year = 36,500.00.
    const rows = projectSchedule(base({ cost: parseMoney("36500")!, residual: 0n, lifeMonths: 12, depStart: "2026-04-01", proRata: "DAY" }), "2027-04");
    expect(rupees(rows[0]!.charge)).toBe("3000.00");
    expect(rows[0]!.daysInUse).toBe(30);
    expect(rupees(annualSchedule(rows)[0]!.charge)).toBe("36500.00");
    expect(rows[rows.length - 1]!.charge).toBe(0n);
  });
  it("starts and ends mid-month", () => {
    // From 16 Apr 2026: life to 16 Apr 2027 (365 days). April 2026 = 15 days = 1,500.00; April 2027 = 15 days = 1,500.00.
    const rows = projectSchedule(base({ cost: parseMoney("36500")!, residual: 0n, lifeMonths: 12, depStart: "2026-04-16", proRata: "DAY" }), "2027-05");
    expect(rupees(rows[0]!.charge)).toBe("1500.00");
    expect(rupees(rows.find((row) => row.month === "2027-04")!.charge)).toBe("1500.00");
    expect(rupees(rows[rows.length - 1]!.closing)).toBe("0.00");
  });
});

describe("WDV", () => {
  const wdv = (over: Partial<DepParams>) => base({ method: "WDV", wdvRate: parseRate("40"), depStart: "2026-04-10", ...over });
  it("month pro-rata: a twelfth of the year's opening value x rate", () => {
    // FY2026-27: 1,00,000 x 40% / 12 = 3,333.333 -> 3,333.33 a month; 12 months = 39,999.96; closing 60,000.04.
    // FY2027-28: 60,000.04 x 40% / 12 = 2,000.0013 -> 2,000.00 a month; closing 36,000.04.
    const rows = projectSchedule(wdv({}), "2028-03");
    const years = annualSchedule(rows);
    expect(rupees(rows[0]!.charge)).toBe("3333.33");
    expect(rupees(years[0]!.charge)).toBe("39999.96");
    expect(rupees(years[0]!.closing)).toBe("60000.04");
    expect(rupees(rows[12]!.charge)).toBe("2000.00");
    expect(rupees(years[1]!.closing)).toBe("36000.04");
  });
  it("a mid-year start uses the cost as that year's opening", () => {
    // From 1 Oct 2026: 6 months x 3,333.33 = 19,999.98; closing 80,000.02.
    // FY2027-28: 80,000.02 x 40% / 12 = 2,666.667 -> 2,666.67.
    const rows = projectSchedule(wdv({ depStart: "2026-10-01" }), "2027-04");
    expect(rupees(annualSchedule(rows)[0]!.charge)).toBe("19999.98");
    expect(rupees(rows[6]!.charge)).toBe("2666.67");
  });
  it("day pro-rata: days in use / days in the financial year", () => {
    // From 1 Oct 2026, FY2026-27 has 365 days: October = 1,00,000 x 40% x 31/365 = 3,397.2602 -> 3,397.26.
    const rows = projectSchedule(wdv({ depStart: "2026-10-01", proRata: "DAY" }), "2026-10");
    expect(rupees(rows[0]!.charge)).toBe("3397.26");
  });
  it("never goes below the residual value", () => {
    // Cost 10,000, residual 5,000, 50%: 416.67 a month. After 11 months 4,583.37 is charged,
    // so the 12th month is capped at 5,416.63 - 5,000 = 416.63, then nothing.
    const rows = projectSchedule(wdv({ cost: parseMoney("10000")!, residual: parseMoney("5000")!, wdvRate: parseRate("50"), depStart: "2026-04-01" }), "2027-05");
    expect(rupees(rows[10]!.accumulated)).toBe("4583.37");
    expect(rupees(rows[11]!.charge)).toBe("416.63");
    expect(rupees(rows[11]!.closing)).toBe("5000.00");
    expect(rows[12]!.charge).toBe(0n);
    expect(rows[13]!.charge).toBe(0n);
  });
});

describe("validation", () => {
  it("refuses impossible settings", () => {
    expect(validateParams(base({ residual: parseMoney("200000")! }))).toMatch(/residual/);
    expect(validateParams(base({ lifeMonths: 0 }))).toMatch(/useful life/);
    expect(validateParams(base({ method: "WDV", wdvRate: null }))).toMatch(/WDV rate/);
    expect(validateParams(base({ depStart: "2026-02-30" }))).toMatch(/date/);
    expect(validateParams(base({}))).toBeNull();
    expect(projectSchedule(base({ method: "NONE" }), "2027-01")).toEqual([]);
  });
});
