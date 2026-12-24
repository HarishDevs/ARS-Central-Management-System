import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { PERFORMANCE_SOURCES, FAMILY_SOURCES, FY_WINDOW } = await import("@/server/salesforce/dealer360-performance-config");
const { KYC_FIELDS, NEVER_FIELDS } = await import("@/server/salesforce/dealer360-config");
const perf = await import("@/server/salesforce/dealer360-performance");
const model = await import("@/features/dealer360/performance/model");
const { parseView } = await import("@/server/salesforce/dealer360");

// v1.123.0 (D-728..D-734): Dealer 360 performance review, the pure parts.
// Fake numbers only; no Salesforce record is read.
// v1.126.0 (D-755, D-758; intentional changes, noted in the work log): no
// Dispatched (Order) source and no money in the review; Actual = invoices
// mapped to a Dealer Target (Total Line Items Quantity); tabs are yearly /
// monthly (the v1.123.0 addresses map to them); secondary orders sum their
// converted quantity too; account ids may be a list (Self / All / sub-account).
const ACCOUNT = "001000000000011AAA";
const OWNER = "005000000000888AAA";
const DEC_2026 = new Date("2026-12-23T06:00:00Z"); // 23 Dec 2026, India time
const all = (source: (typeof PERFORMANCE_SOURCES)[keyof typeof PERFORMANCE_SOURCES]) =>
  new Set([source.accountCheck ?? source.account, source.date, source.quantity, source.value, source.only?.field, source.excludeStatus?.field, source.groupBy, source.converted?.field, source.converted?.quantity, source.conversion?.quantity].filter((name): name is string => Boolean(name)));

describe("financial-year window (April–March, India time)", () => {
  it("23 Dec 2026: FY 2026-27 is current, December is month 9 (index 8), five years back to FY 2022-23", () => {
    expect(perf.fyWindow(DEC_2026)).toEqual({ current: 2026, first: 2022, monthIndex: 8 });
    expect(FY_WINDOW).toBe(5);
  });
  it("31 Mar 2027 20:00 UTC is already 1 April 2027 in India: a new financial year, April", () => {
    expect(perf.fyWindow(new Date("2027-03-31T20:00:00Z"))).toEqual({ current: 2027, first: 2023, monthIndex: 0 });
    expect(perf.fyWindow(new Date("2027-03-31T18:00:00Z")).current).toBe(2026); // 23:30 IST, still March
  });
  it("29 Feb 2028 (leap year) is February of FY 2027-28 (index 10)", () => {
    expect(perf.fyWindow(new Date("2028-02-29T06:00:00Z"))).toEqual({ current: 2027, first: 2023, monthIndex: 10 });
  });
  it("?fy= only inside the window; anything else is the current year", () => {
    expect(perf.parseFy("2024", DEC_2026)).toBe(2024);
    expect(perf.parseFy("2021", DEC_2026)).toBe(2026);
    expect(perf.parseFy("2027", DEC_2026)).toBe(2026);
    expect(perf.parseFy("abc", DEC_2026)).toBe(2026);
    expect(perf.parseFy(undefined, DEC_2026)).toBe(2026);
    expect(perf.parseFy(["2023", "2024"], DEC_2026)).toBe(2023);
  });
});

describe("the rules (config)", () => {
  it("v1.126.0: Target = Dealer Targets' Target by start date (drafts out); Actual = invoices mapped to a Dealer Target, Total Line Items Quantity, cancelled out; no amounts", () => {
    const targets = PERFORMANCE_SOURCES.targets;
    expect(targets).toMatchObject({ object: "Dealer_Target__c", account: "Dealer__c", date: "Start_Date__c", quantity: "Target__c" });
    expect(targets.excludeStatus!.values).toEqual(["Draft"]);
    const invoices = PERFORMANCE_SOURCES.invoices;
    expect(invoices).toMatchObject({ object: "Invoice__c", account: "Dealer_TargetInvoice__r.Dealer__c", accountCheck: "Dealer_TargetInvoice__c", date: "Invoice_Date__c", quantity: "Total_Quantity__c", value: null });
    expect(invoices.excludeStatus!.values).toEqual(["Canceled"]);
    expect(Object.keys(PERFORMANCE_SOURCES)).not.toContain("dispatch");
    for (const source of Object.values(PERFORMANCE_SOURCES)) expect(source.value).toBeNull();
  });
  it("SSS direction: secondary orders placed WITH this dealer (Dealer / Distributor), not the converted dealer; site leads by Dealer", () => {
    expect(PERFORMANCE_SOURCES.secondary.account).toBe("Dealer_Distributor__c");
    expect(PERFORMANCE_SOURCES.secondary.account).not.toBe("Converted_Dealer_Distributor__c");
    expect(PERFORMANCE_SOURCES.leads.account).toBe("Dealer__c");
    expect(PERFORMANCE_SOURCES.leads.converted!.values).toEqual(["Converted"]);
  });
  it("families: Sales = targets, invoices; SSS = secondary, leads", () => {
    expect(FAMILY_SOURCES.sales).toEqual(["targets", "invoices"]);
    expect(FAMILY_SOURCES.sss).toEqual(["secondary", "leads"]);
  });
  it("no configured field is KYC, a credential or secret-looking", () => {
    for (const source of Object.values(PERFORMANCE_SOURCES)) for (const name of all(source)) expect(NEVER_FIELDS).not.toContain(name);
  });
  it("views: ?view= parsed, unknown = overview; v1.123.0's addresses still open the merged tabs", () => {
    expect(parseView("monthly")).toBe("monthly");
    expect(parseView("sales-monthly")).toBe("monthly");
    expect(parseView("sss-yearly")).toBe("yearly");
    expect(parseView("site-leads")).toBe("site-leads");
    expect(parseView("nope")).toBe("overview");
    expect(parseView(undefined)).toBe("overview");
  });
});

describe("the aggregate SOQL", () => {
  it("invoices: one GROUP BY query for the five years, the account's Dealer Targets, cancelled out, WITH USER_MODE; ALL has no owner clause", () => {
    const source = PERFORMANCE_SOURCES.invoices;
    const soql = perf.buildPerformanceSoql(source, ACCOUNT, DEC_2026, all(source), null);
    expect(soql).toBe(
      `SELECT CALENDAR_YEAR(Invoice_Date__c) calYear, CALENDAR_MONTH(Invoice_Date__c) calMonth, COUNT(Id) n, SUM(Total_Quantity__c) qty FROM Invoice__c WHERE Dealer_TargetInvoice__r.Dealer__c IN ('${ACCOUNT}') AND Invoice_Date__c >= 2022-04-01 AND Invoice_Date__c <= 2027-03-31 AND Status__c NOT IN ('Canceled') WITH USER_MODE GROUP BY CALENDAR_YEAR(Invoice_Date__c), CALENDAR_MONTH(Invoice_Date__c)`,
    );
  });
  it("targets for Self / All: the account ids as one IN list; OWN adds the Dealer's OwnerId", () => {
    const source = PERFORMANCE_SOURCES.targets;
    const SUB = "001000000000012AAA";
    const soql = perf.buildPerformanceSoql(source, [ACCOUNT, SUB, ACCOUNT], DEC_2026, all(source), OWNER);
    expect(soql).toContain(`FROM Dealer_Target__c WHERE Dealer__c IN ('${ACCOUNT}', '${SUB}')`);
    expect(soql).toContain("Status__c NOT IN ('Draft')");
    expect(soql).toContain(`Dealer__r.OwnerId = '${OWNER}'`);
    expect(soql).toContain("SUM(Target__c) qty");
    expect(soql).not.toContain("amt");
    expect(() => perf.buildPerformanceSoql(source, [], DEC_2026, all(source), null)).toThrow();
  });
  it("secondary orders: required (Quantity in MT) and converted (Conversion Quantity) summed", () => {
    const source = PERFORMANCE_SOURCES.secondary;
    const soql = perf.buildPerformanceSoql(source, ACCOUNT, DEC_2026, all(source), null);
    expect(soql).toContain("SUM(Quantity_in_MT__c) qty, SUM(Conversion_Quantity__c) convQty FROM Secondary_Order__c WHERE Dealer_Distributor__c IN");
    expect(soql).toContain("Status__c NOT IN ('Draft', 'Cancelled', 'Dealer Rejected', 'Order Lost')");
  });
  it("site leads: created date-time in India time (convertTimezone), counted by Status, converted quantity summed", () => {
    const source = PERFORMANCE_SOURCES.leads;
    const soql = perf.buildPerformanceSoql(source, ACCOUNT, DEC_2026, all(source), OWNER);
    expect(soql).toContain("CALENDAR_YEAR(convertTimezone(CreatedDate)) calYear");
    expect(soql).toContain("CreatedDate >= 2022-04-01T00:00:00+05:30 AND CreatedDate <= 2027-03-31T23:59:59+05:30");
    expect(soql).toContain("Status__c grp");
    expect(soql).toContain("SUM(Final_Converted_Qty__c) convQty");
    expect(soql).toContain("GROUP BY CALENDAR_YEAR(convertTimezone(CreatedDate)), CALENDAR_MONTH(convertTimezone(CreatedDate)), Status__c");
    expect(soql).toContain(`Dealer__r.OwnerId = '${OWNER}'`);
  });
  it("a hidden quantity / value / status field is simply left out (the figure shows as —)", () => {
    const source = PERFORMANCE_SOURCES.secondary;
    const soql = perf.buildPerformanceSoql(source, ACCOUNT, DEC_2026, new Set([source.account, source.date]), null);
    expect(soql).not.toContain("qty");
    expect(soql).not.toContain("amt");
    expect(soql).not.toContain("NOT IN");
  });
  it("refuses a bad account id, a bad owner id, or a source without its lookup / date", () => {
    const source = PERFORMANCE_SOURCES.targets;
    expect(() => perf.buildPerformanceSoql(source, "001' OR Id != '", DEC_2026, all(source), null)).toThrow();
    expect(() => perf.buildPerformanceSoql(source, ACCOUNT, DEC_2026, all(source), "005' OR '1'='1")).toThrow();
    expect(() => perf.buildPerformanceSoql(source, ACCOUNT, DEC_2026, new Set(["Target__c"]), null)).toThrow();
    expect(perf.sourceReadable(PERFORMANCE_SOURCES.invoices, new Set(["Invoice_Date__c"]))).toBe(false); // needs the Dealer Target lookup
    expect(perf.sourceReadable(PERFORMANCE_SOURCES.invoices, new Set(["Dealer_TargetInvoice__c", "Invoice_Date__c"]))).toBe(true);
  });
  it("never a KYC field in any built query", () => {
    for (const source of Object.values(PERFORMANCE_SOURCES)) {
      const soql = perf.buildPerformanceSoql(source, ACCOUNT, DEC_2026, new Set([...all(source), ...KYC_FIELDS]), OWNER);
      for (const name of [...KYC_FIELDS, "PAN_No__c", "Billing_PAN__c", "GST_No__c"]) expect(soql).not.toContain(name);
    }
  });
});

describe("answers into financial years and months", () => {
  const invoices = PERFORMANCE_SOURCES.invoices;
  const rows = perf.aggregateRowsOf([
    { calYear: 2026, calMonth: 4, n: 3, qty: 10.5, amt: 500000 },
    { calYear: 2026, calMonth: 12, n: 1, qty: 5, amt: 250000 },
    { calYear: 2027, calMonth: 2, n: 1, qty: 9, amt: 1 }, // a month to come (future-dated): not shown
    { calYear: 2027, calMonth: 3, n: 1, qty: 2, amt: 1 }, // also to come
    { calYear: 2026, calMonth: 3, n: 2, qty: 7, amt: 300000 }, // March 2026 = FY 2025-26, index 11
    { calYear: 2025, calMonth: 4, n: 1, qty: null, amt: null }, // a group with nothing summed counts as 0
    { calYear: 2019, calMonth: 6, n: 4, qty: 100, amt: 1 }, // outside the window: ignored
    { calYear: "x", calMonth: 1, n: 1 }, // not a month: dropped
  ]);
  const figures = perf.figuresOf(invoices, rows, DEC_2026, all(invoices));

  it("newest year first, five of them; months to come are null (empty, never 0)", () => {
    expect(figures.years.map((year) => year.label)).toEqual(["FY 2026-27", "FY 2025-26", "FY 2024-25", "FY 2023-24", "FY 2022-23"]);
    const current = figures.years[0]!;
    expect(current.months.slice(9)).toEqual([null, null, null]); // Jan, Feb, Mar 2027
    expect(current.months[0]).toEqual({ count: 3, quantity: 10.5, value: null }); // v1.126.0: quantity only
    expect(current.months[8]).toEqual({ count: 1, quantity: 5, value: null });
    expect(current.total).toEqual({ count: 4, quantity: 15.5, value: null });
  });
  it("March belongs to the financial year that started the April before", () => {
    const previous = figures.years[1]!;
    expect(previous.months[11]).toEqual({ count: 2, quantity: 7, value: null });
    expect(previous.months[0]).toEqual({ count: 1, quantity: 0, value: null });
    expect(previous.total.count).toBe(3);
  });
  it("hidden quantity / value fields come back as null, not 0", () => {
    const narrow = perf.figuresOf(invoices, rows, DEC_2026, new Set([invoices.accountCheck!, invoices.date]));
    expect(narrow.hasQuantity).toBe(false);
    expect(narrow.years[0]!.total).toEqual({ count: 4, quantity: null, value: null });
  });
  it("site leads: counted by status, converted = the Converted status, with its quantity", () => {
    const leads = PERFORMANCE_SOURCES.leads;
    const leadRows = perf.aggregateRowsOf([
      { calYear: 2026, calMonth: 5, n: 4, qty: 40, convQty: 0, grp: "In Progress" },
      { calYear: 2026, calMonth: 5, n: 2, qty: 25, convQty: 18, grp: "Converted" },
      { calYear: 2026, calMonth: 6, n: 1, qty: 5, convQty: 0, grp: "Lost" },
    ]);
    const year = perf.figuresOf(leads, leadRows, DEC_2026, all(leads)).years[0]!;
    expect(year.total).toEqual({ count: 7, quantity: 70, value: null, converted: 2, convertedQuantity: 18 });
    expect(year.months[1]).toEqual({ count: 6, quantity: 65, value: null, converted: 2, convertedQuantity: 18 });
    expect(year.groups).toEqual({ "In Progress": 4, Converted: 2, Lost: 1 });
  });
  it("the year selector: current back to the oldest year with any figure", () => {
    expect(perf.availableYears([figures], DEC_2026)).toEqual([2026, 2025]);
    expect(perf.availableYears([perf.unavailableFigures(invoices, "UNAVAILABLE")], DEC_2026)).toEqual([2026]);
  });
});

describe("the review maths: never ÷ 0, missing → null (—)", () => {
  it("achievement = achieved ÷ target × 100", () => {
    expect(perf.achievement(75, 100)).toBe(75);
    expect(perf.achievement(120, 100)).toBe(120);
    expect(perf.achievement(10, 0)).toBeNull();
    expect(perf.achievement(10, -5)).toBeNull();
    expect(perf.achievement(null, 100)).toBeNull();
    expect(perf.achievement(10, null)).toBeNull();
    expect(perf.achievement(0, 100)).toBe(0);
  });
  it("growth = (now − before) ÷ before × 100", () => {
    expect(perf.growth(110, 100)).toBeCloseTo(10);
    expect(perf.growth(80, 100)).toBeCloseTo(-20);
    expect(perf.growth(50, 0)).toBeNull();
    expect(perf.growth(null, 100)).toBeNull();
    expect(perf.growth(5, undefined)).toBeNull();
  });
  it("running totals stop at a month to come; sumTo for like-for-like", () => {
    expect(perf.cumulative([1, 2.5, 0, null, null])).toEqual([1, 3.5, 3.5, null, null]);
    expect(perf.sumTo([1, 2, 3, null], 1)).toBe(3);
  });
  it("formatting: — for missing, signed growth, rupees without paise", () => {
    expect(model.fmtPct(null)).toBe("—");
    expect(model.fmtGrowth(12.345)).toBe("+12.3%");
    expect(model.fmtGrowth(-4)).toBe("−4%");
    expect(model.fmtMoney(1234567)).toBe("₹12,34,567");
    expect(model.fmtQty(undefined)).toBe("—");
  });
});

describe("the tabs' rows (v1.126.0: quantity only)", () => {
  // Made-up figures: targets 100 a month; invoices 80 a month this year, 50 last year.
  const window = perf.fyWindow(DEC_2026);
  const monthly = (source: keyof typeof PERFORMANCE_SOURCES, perMonth: (fy: number, index: number) => { n: number; qty?: number; grp?: string; convQty?: number }[]) => {
    const records: Record<string, unknown>[] = [];
    for (let fy = window.first; fy <= window.current; fy += 1)
      for (let index = 0; index < 12; index += 1) {
        const month = ((index + 3) % 12) + 1;
        const year = index < 9 ? fy : fy + 1;
        for (const part of perMonth(fy, index)) records.push({ calYear: year, calMonth: month, ...part });
      }
    const config = PERFORMANCE_SOURCES[source];
    return perf.figuresOf(config, perf.aggregateRowsOf(records), DEC_2026, all(config));
  };
  const sales = {
    family: "sales" as const,
    currentFy: 2026,
    monthIndex: 8,
    unit: "MT",
    years: [2026, 2025],
    sources: [
      monthly("targets", (fy) => (fy >= 2025 ? [{ n: 1, qty: 100 }] : [])),
      monthly("invoices", (fy) => (fy === 2026 ? [{ n: 3, qty: 80 }] : fy === 2025 ? [{ n: 3, qty: 50 }] : [])),
    ],
  };

  it("Yearly: totals to date, achievement = actual ÷ target, average of the whole months, growth against the same months last year", () => {
    const [current, previous] = model.salesYearRows(sales);
    expect(current).toMatchObject({ fy: 2026, current: true, target: 900, actual: 720, invoices: 27, wholeMonths: 8, previousActual: 450 });
    expect(current!.achievement).toBeCloseTo(80);
    expect(current!.averageMonthly).toBeCloseTo(80); // Apr–Nov (8 whole months) ÷ 8; December (running) not counted
    expect(current!.growth).toBeCloseTo(((720 - 450) / 450) * 100); // 9 months against 9 months
    expect(previous).toMatchObject({ fy: 2025, current: false, target: 1200, actual: 600, wholeMonths: 12, averageMonthly: 50 });
    expect(previous!.growth).toBeNull(); // no FY 2024-25 figures: —, never ÷ 0
  });
  it("Monthly: this month marked, months to come empty in every column, YTD running totals, previous year's month", () => {
    const rows = model.salesMonthRows(sales, 2026);
    expect(rows.filter((row) => row.current).map((row) => row.label)).toEqual(["Dec"]);
    expect(rows[9]).toMatchObject({ label: "Jan", future: true, target: null, actual: null, ytdActual: null, achievement: null, prevActual: 50, growth: null });
    expect(rows[2]).toMatchObject({ ytdTarget: 300, ytdActual: 240, prevActual: 50 });
    expect(rows[2]!.growth).toBeCloseTo(60);
    expect(rows[2]!.ytdAchievement).toBeCloseTo(80);
    const last = model.salesMonthRows(sales, 2025);
    expect(last.every((row) => !row.future && !row.current)).toBe(true);
    expect(last[11]).toMatchObject({ ytdTarget: 1200, ytdActual: 600 });
  });
  it("a source that couldn't be read shows — (null), the others still count", () => {
    const missing = { ...sales, sources: [sales.sources[0]!, perf.unavailableFigures(PERFORMANCE_SOURCES.invoices, "NOT_READABLE")] };
    const [current] = model.salesYearRows(missing);
    expect(current!.actual).toBeNull();
    expect(current!.achievement).toBeNull();
    expect(current!.target).toBe(900);
  });
  it("Secondary sales: required vs converted, conversion %, leads and converted leads, statuses", () => {
    const sss = {
      family: "sss" as const,
      currentFy: 2026,
      monthIndex: 8,
      unit: "MT",
      years: [2026, 2025],
      sources: [
        monthly("secondary", (fy) => (fy >= 2025 ? [{ n: fy === 2026 ? 4 : 2, qty: 10, convQty: fy === 2026 ? 5 : 0 }] : [])),
        monthly("leads", (fy) => (fy === 2026 ? [{ n: 3, qty: 30, grp: "In Progress", convQty: 0 }, { n: 1, qty: 12, grp: "Converted", convQty: 9 }] : [])),
      ],
    };
    const [current, previous] = model.sssYearRows(sss);
    expect(current).toMatchObject({ orders: 36, required: 90, converted: 45, leads: 36, convertedLeads: 9 });
    expect(current!.conversionPct).toBeCloseTo(50);
    expect(current!.convertedLeadsPct).toBeCloseTo(25);
    expect(current!.growthRequired).toBeCloseTo(0); // 90 against 90 in the same 9 months
    expect(current!.statuses).toEqual([
      { status: "In Progress", count: 27 },
      { status: "Converted", count: 9 },
    ]);
    expect(previous!.leads).toBe(0);
    expect(previous!.convertedLeadsPct).toBeNull();
    const months = model.sssMonthRows(sss, 2026);
    expect(months[8]).toMatchObject({ current: true, orders: 4, required: 10, converted: 5, leads: 4, convertedLeads: 1, prevRequired: 10, ytdRequired: 90, ytdConverted: 45 });
    expect(months[11]).toMatchObject({ future: true, orders: null, leads: null, prevRequired: 10 });
    const overview = model.overviewFigures(sales, sss);
    expect(overview).toMatchObject({ fy: 2026, target: 900, actual: 720, wholeMonths: 8, previousActual: 600, previousAverageMonthly: 50, thisMonthSss: 10, lastMonthSss: 10 });
  });
});
