import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { PERFORMANCE_SOURCES, FAMILY_SOURCES, FY_WINDOW } = await import("@/server/salesforce/dealer360-performance-config");
const { KYC_FIELDS, NEVER_FIELDS } = await import("@/server/salesforce/dealer360-config");
const perf = await import("@/server/salesforce/dealer360-performance");
const model = await import("@/features/dealer360/performance/model");
const { parseView, familyOf } = await import("@/server/salesforce/dealer360");

// v1.123.0 (D-728..D-734): Dealer 360 performance review, the pure parts.
// Fake numbers only; no Salesforce record is read.
const ACCOUNT = "001000000000011AAA";
const OWNER = "005000000000888AAA";
const DEC_2026 = new Date("2026-12-23T06:00:00Z"); // 23 Dec 2026, India time
const all = (source: (typeof PERFORMANCE_SOURCES)[keyof typeof PERFORMANCE_SOURCES]) =>
  new Set([source.account, source.date, source.quantity, source.value, source.only?.field, source.excludeStatus?.field, source.groupBy, source.converted?.field, source.converted?.quantity].filter((name): name is string => Boolean(name)));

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
  it("Dispatched = Orders of type Dispatch Order, drafts / waiting / rejected / cancelled / expired left out, by Order Start Date", () => {
    const dispatch = PERFORMANCE_SOURCES.dispatch;
    expect(dispatch.object).toBe("Order");
    expect(dispatch.account).toBe("AccountId");
    expect(dispatch.only).toEqual({ field: "Type", equals: "Dispatch Order" });
    expect(dispatch.date).toBe("EffectiveDate");
    for (const status of ["Draft DO", "Pending Approval", "DO Rejected", "DO Cancelled", "CO Expired"]) expect(dispatch.excludeStatus!.values).toContain(status);
    for (const counted of ["DO Created", "DO Invoiced", "Manager Approved", "Finance Approved", "CL Approved"]) expect(dispatch.excludeStatus!.values).not.toContain(counted);
  });
  it("SSS direction: secondary orders placed WITH this dealer (Dealer / Distributor), not the converted dealer; site leads by Dealer", () => {
    expect(PERFORMANCE_SOURCES.secondary.account).toBe("Dealer_Distributor__c");
    expect(PERFORMANCE_SOURCES.secondary.account).not.toBe("Converted_Dealer_Distributor__c");
    expect(PERFORMANCE_SOURCES.leads.account).toBe("Dealer__c");
    expect(PERFORMANCE_SOURCES.leads.converted!.values).toEqual(["Converted"]);
  });
  it("families: Sales = targets, dispatch, invoices; SSS = secondary, leads", () => {
    expect(FAMILY_SOURCES.sales).toEqual(["targets", "dispatch", "invoices"]);
    expect(FAMILY_SOURCES.sss).toEqual(["secondary", "leads"]);
  });
  it("no configured field is KYC, a credential or secret-looking", () => {
    for (const source of Object.values(PERFORMANCE_SOURCES)) for (const name of all(source)) expect(NEVER_FIELDS).not.toContain(name);
  });
  it("views: ?view= parsed, unknown = overview; the family of each tab", () => {
    expect(parseView("sales-monthly")).toBe("sales-monthly");
    expect(parseView("nope")).toBe("overview");
    expect(parseView(undefined)).toBe("overview");
    expect(familyOf("overview")).toBeNull();
    expect(familyOf("sales-yearly")).toBe("sales");
    expect(familyOf("sss-monthly")).toBe("sss");
  });
});

describe("the aggregate SOQL", () => {
  it("invoices: one GROUP BY query for the five years, the account, cancelled out, WITH USER_MODE; ALL has no owner clause", () => {
    const source = PERFORMANCE_SOURCES.invoices;
    const soql = perf.buildPerformanceSoql(source, ACCOUNT, DEC_2026, all(source), null);
    expect(soql).toBe(
      `SELECT CALENDAR_YEAR(Invoice_Date__c) calYear, CALENDAR_MONTH(Invoice_Date__c) calMonth, COUNT(Id) n, SUM(Total_Weight_in_MT__c) qty, SUM(Invoice_Amount_Without_GST_LC__c) amt FROM Invoice__c WHERE Dealer_Distributor__c = '${ACCOUNT}' AND Invoice_Date__c >= 2022-04-01 AND Invoice_Date__c <= 2027-03-31 AND Status__c NOT IN ('Canceled') WITH USER_MODE GROUP BY CALENDAR_YEAR(Invoice_Date__c), CALENDAR_MONTH(Invoice_Date__c)`,
    );
  });
  it("dispatch: Type = 'Dispatch Order' and the excluded statuses; OWN adds Account.OwnerId", () => {
    const source = PERFORMANCE_SOURCES.dispatch;
    const soql = perf.buildPerformanceSoql(source, ACCOUNT, DEC_2026, all(source), OWNER);
    expect(soql).toContain("FROM Order WHERE AccountId = ");
    expect(soql).toContain("Type = 'Dispatch Order'");
    expect(soql).toContain("Status NOT IN ('Draft DO', 'Draft CO'");
    expect(soql).toContain(`Account.OwnerId = '${OWNER}'`);
    expect(soql).toContain("SUM(Total_Quantity__c) qty, SUM(Total_Order_Amount__c) amt");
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
    expect(perf.sourceReadable(PERFORMANCE_SOURCES.dispatch, new Set(["AccountId", "EffectiveDate"]))).toBe(false); // needs Type too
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
    expect(current.months[0]).toEqual({ count: 3, quantity: 10.5, value: 500000 });
    expect(current.months[8]).toEqual({ count: 1, quantity: 5, value: 250000 });
    expect(current.total).toEqual({ count: 4, quantity: 15.5, value: 750000 });
  });
  it("March belongs to the financial year that started the April before", () => {
    const previous = figures.years[1]!;
    expect(previous.months[11]).toEqual({ count: 2, quantity: 7, value: 300000 });
    expect(previous.months[0]).toEqual({ count: 1, quantity: 0, value: 0 });
    expect(previous.total.count).toBe(3);
  });
  it("hidden quantity / value fields come back as null, not 0", () => {
    const narrow = perf.figuresOf(invoices, rows, DEC_2026, new Set([invoices.account, invoices.date]));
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

describe("the tabs' rows", () => {
  // Made-up figures: targets 100 a month; invoices 80 a month this year, 50 last year.
  const window = perf.fyWindow(DEC_2026);
  const monthly = (source: keyof typeof PERFORMANCE_SOURCES, perMonth: (fy: number, index: number) => { n: number; qty?: number; amt?: number; grp?: string; convQty?: number }[]) => {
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
      monthly("dispatch", (fy) => (fy >= 2025 ? [{ n: 2, qty: 90, amt: 900 }] : [])),
      monthly("invoices", (fy) => (fy === 2026 ? [{ n: 3, qty: 80, amt: 800 }] : fy === 2025 ? [{ n: 3, qty: 50, amt: 500 }] : [])),
    ],
  };

  it("Yearly · Sales: totals to date, achievement = invoiced ÷ target, growth against the same months last year", () => {
    const [current, previous] = model.salesYearRows(sales);
    expect(current).toMatchObject({ fy: 2026, current: true, target: 900, dispatchQty: 810, dispatchCount: 18, invoiceQty: 720, invoiceValue: 7200, invoiceCount: 27 });
    expect(current!.achievement).toBeCloseTo(80);
    expect(current!.growthQty).toBeCloseTo(((720 - 450) / 450) * 100); // 9 months against 9 months
    expect(previous).toMatchObject({ fy: 2025, current: false, target: 1200, invoiceQty: 600 });
    expect(previous!.growthQty).toBeNull(); // no FY 2024-25 figures: —, never ÷ 0
  });
  it("Monthly · Sales: this month marked, months to come empty in every column, YTD running totals", () => {
    const rows = model.salesMonthRows(sales, 2026);
    expect(rows.filter((row) => row.current).map((row) => row.label)).toEqual(["Dec"]);
    expect(rows[9]).toMatchObject({ label: "Jan", future: true, target: null, invoiceQty: null, ytdInvoiceQty: null, achievement: null, prevInvoiceQty: 50 });
    expect(rows[2]).toMatchObject({ ytdTarget: 300, ytdInvoiceQty: 240 });
    expect(rows[2]!.ytdAchievement).toBeCloseTo(80);
    const last = model.salesMonthRows(sales, 2025);
    expect(last.every((row) => !row.future && !row.current)).toBe(true);
    expect(last[11]).toMatchObject({ ytdTarget: 1200, ytdInvoiceQty: 600 });
  });
  it("a source that couldn't be read shows — (null), the others still count", () => {
    const missing = { ...sales, sources: [sales.sources[0]!, perf.unavailableFigures(PERFORMANCE_SOURCES.dispatch, "NOT_READABLE"), sales.sources[2]!] };
    const [current] = model.salesYearRows(missing);
    expect(current!.dispatchQty).toBeNull();
    expect(current!.invoiceQty).toBe(720);
  });
  it("Yearly and Monthly · SSS: orders, leads, converted % = converted ÷ leads created", () => {
    const sss = {
      family: "sss" as const,
      currentFy: 2026,
      monthIndex: 8,
      unit: "MT",
      years: [2026, 2025],
      sources: [
        monthly("secondary", (fy) => (fy >= 2025 ? [{ n: fy === 2026 ? 4 : 2, qty: 10, amt: 1000 }] : [])),
        monthly("leads", (fy) => (fy === 2026 ? [{ n: 3, qty: 30, grp: "In Progress", convQty: 0 }, { n: 1, qty: 12, grp: "Converted", convQty: 9 }] : [])),
      ],
    };
    const [current, previous] = model.sssYearRows(sss);
    expect(current).toMatchObject({ orders: 36, orderQty: 90, leads: 36, converted: 9, convertedQty: 81 });
    expect(current!.convertedPct).toBeCloseTo(25);
    expect(current!.growthOrders).toBeCloseTo(100); // 36 against 18 in the same 9 months
    expect(current!.statuses).toEqual([
      { status: "In Progress", count: 27 },
      { status: "Converted", count: 9 },
    ]);
    expect(previous!.leads).toBe(0);
    expect(previous!.convertedPct).toBeNull();
    const months = model.sssMonthRows(sss, 2026);
    expect(months[8]).toMatchObject({ current: true, orders: 4, leads: 4, converted: 1, prevOrders: 2, ytdOrders: 36, ytdLeads: 36 });
    expect(months[8]!.convertedPct).toBeCloseTo(25);
    expect(months[11]).toMatchObject({ future: true, orders: null, leads: null, prevOrders: 2 });
  });
});
