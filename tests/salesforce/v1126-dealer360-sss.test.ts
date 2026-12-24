import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const scope = await import("@/server/salesforce/dealer360-scope");
const sss = await import("@/server/salesforce/dealer360-sss");
const config = await import("@/server/salesforce/dealer360-sss-config");
const math = await import("@/server/salesforce/dealer360-performance-math");
const { KYC_FIELDS, NEVER_FIELDS } = await import("@/server/salesforce/dealer360-config");

// v1.126.0 (D-753..D-764): Dealer 360's account selector, Site Leads,
// Secondary Orders and Executive Performance, the pure parts. Fake ids and
// numbers only; no Salesforce record is read.
const SELF = "001000000000011AAA";
const SUB1 = "001000000000012AAA";
const SUB2 = "001000000000013AAA";
const OWNER = "005000000000888AAA";
const EXEC1 = "a0E000000000001AAA";
const EXEC2 = "a0E000000000002AAA";
const LEAD1 = "a0L000000000001AAA";
const DEC_2026 = new Date("2026-12-23T06:00:00Z");
const everything = (fields: readonly { name: string }[], extra: string[] = []) => new Set([...fields.map((field) => field.name), ...extra]);
const leadReadable = everything(config.LEAD_DETAIL_FIELDS, ["CreatedDate"]);
const orderReadable = everything(config.ORDER_DETAIL_FIELDS);
const noFilters = sss.parseSssFilters({}, DEC_2026, "all");

describe("the account selector (D-754)", () => {
  const options = scope.subAccountsOf(
    [
      { Id: SUB2, Name: "Beta Site Account", Consignee_Code__c: "C-2", Eligible_Limit__c: 50, Ledger_Balance__c: -10 },
      { Id: SUB1, Name: "Alpha Site Account", Customer_Code__c: "X-1", Ledger_Balance__c: 20 },
      { Id: SELF, Name: "Itself (never its own sub-account)" },
      { Id: "not-an-id", Name: "Bad" },
    ],
    SELF,
  );
  it("sub-accounts in name order, never the account itself or a bad id", () => {
    expect(options.accounts.map((item) => item.id)).toEqual([SUB1, SUB2]);
    expect(options.accounts[1]).toMatchObject({ consigneeCode: "C-2", eligibleLimit: 50, ledgerBalance: -10 });
    expect(options.capped).toBe(false);
  });
  it("Self by default; All = the account and every sub-account (each once: no double counting); one sub-account; an unknown id falls back to Self", () => {
    expect(scope.parseSub(undefined)).toBe("self");
    expect(scope.resolveScope(SELF, "self", options.accounts, false)).toMatchObject({ sub: "self", label: "Self", ids: [SELF], account: null });
    const all = scope.resolveScope(SELF, "all", options.accounts, false);
    expect(all.ids).toEqual([SELF, SUB1, SUB2]);
    expect(new Set(all.ids).size).toBe(all.ids.length);
    expect(all.label).toBe("All (3 accounts)");
    expect(scope.resolveScope(SELF, SUB2, options.accounts, false)).toMatchObject({ sub: SUB2, ids: [SUB2], label: "Beta Site Account" });
    expect(scope.resolveScope(SELF, "001000000000099AAA", options.accounts, false)).toMatchObject({ sub: "self", ids: [SELF] });
    expect(scope.parseSub("001' OR Id != '")).toBe("self");
  });
  it("the sub-account query: Parent Account = this one, WITH USER_MODE, OWN adds the owner, never KYC", () => {
    const soql = scope.buildSubAccountsSoql(SELF, new Set(["ParentId", "Customer_Code__c", "Consignee_Code__c", "Eligible_Limit__c", "Ledger_Balance__c", ...KYC_FIELDS]), OWNER);
    expect(soql).toContain(`FROM Account WHERE ParentId = '${SELF}'`);
    expect(soql).toContain(`OwnerId = '${OWNER}'`);
    expect(soql).toContain("WITH USER_MODE");
    for (const field of KYC_FIELDS) expect(soql).not.toContain(field);
    expect(() => scope.buildSubAccountsSoql("x", new Set(["ParentId"]), null)).toThrow();
  });
});

describe("filters from the address (D-763)", () => {
  it("financial year, all dates, a date range (wins), ids checked, page bounded", () => {
    expect(sss.parseSssFilters({ fy: "2025" }, DEC_2026).period).toEqual({ kind: "fy", fy: 2025 });
    expect(sss.parseSssFilters({ fy: "2015" }, DEC_2026).period).toEqual({ kind: "all" });
    expect(sss.parseSssFilters({}, DEC_2026, "fy").period).toEqual({ kind: "fy", fy: 2026 });
    expect(sss.parseSssFilters({ fy: "all" }, DEC_2026, "fy").period).toEqual({ kind: "all" });
    expect(sss.parseSssFilters({ fy: "2025", from: "2026-05-01", to: "2026-04-01" }, DEC_2026).period).toEqual({ kind: "range", from: "2026-05-01", to: "2026-05-01" });
    expect(sss.parseSssFilters({ from: "2026-13-45" }, DEC_2026).period).toEqual({ kind: "all" });
    const parsed = sss.parseSssFilters({ exec: EXEC1, mde: "none", site: "x' OR '1'='1", status: "Dealer Approved", p: "999999" }, DEC_2026);
    expect(parsed).toMatchObject({ executive: EXEC1, mde: "none", site: null, status: "Dealer Approved" });
    expect(parsed.page).toBe(81); // 2000 ÷ 25 + 1
  });
});

describe("the queries: WITH USER_MODE, the selected accounts only, safe values, never KYC or contact details", () => {
  const leadFields = sss.readableRecordFields(config.LEAD_LIST_FIELDS, leadReadable);
  const orderFields = sss.readableRecordFields(config.ORDER_LIST_FIELDS, orderReadable);
  it("site leads: Dealer IN the ids, newest first, paged, owner under OWN; search escaped", () => {
    const filters = { ...noFilters, q: "50% o'Brien", page: 3, siteStatus: "Site Lost" };
    const soql = sss.buildLeadListSoql([SELF, SUB1], filters, leadFields, leadReadable, OWNER);
    expect(soql).toContain(`FROM Site_Lead__c WHERE Dealer__c IN ('${SELF}', '${SUB1}') AND Dealer__r.OwnerId = '${OWNER}'`);
    expect(soql).toContain("Site_Status__c = 'Site Lost'");
    expect(soql).toContain("WITH USER_MODE ORDER BY CreatedDate DESC, Id DESC LIMIT 25 OFFSET 50");
    expect(soql).toContain("o\\'Brien");
    expect(soql).toContain("50\\%");
    for (const banned of ["Contact_Person", "Mobile", "Address", "Remarks", ...KYC_FIELDS]) expect(soql).not.toContain(banned);
  });
  it("a financial year filter uses India time on a date-time field", () => {
    const soql = sss.buildLeadCountSoql([SELF], { ...noFilters, period: { kind: "fy", fy: 2026 } }, leadReadable, null);
    expect(soql).toContain("CreatedDate >= 2026-04-01T00:00:00+05:30 AND CreatedDate <= 2027-03-31T23:59:59+05:30");
  });
  it("summaries group by status / site status / executive, without the status filters (every status is shown)", () => {
    const soql = sss.buildLeadSummarySoql([SELF], { ...noFilters, status: "Lost", executive: "none" }, leadReadable, null);
    expect(soql).toContain("GROUP BY Status__c, Site_Status__c, Executive__c");
    expect(soql).toContain("Executive__c = null");
    expect(soql).not.toContain("'Lost'");
    const orders = sss.buildOrderSummarySoql([SELF], { ...noFilters, mde: EXEC2 }, orderReadable, null);
    expect(orders).toContain("SUM(Quantity_in_MT__c) req, SUM(Conversion_Quantity__c) conv FROM Secondary_Order__c WHERE Dealer_Distributor__c IN");
    expect(orders).toContain(`MDE__c = '${EXEC2}'`);
    expect(orders).toContain("GROUP BY Status__c, Executive__c, MDE__c");
  });
  it("secondary orders: by order date, a site lead filter, a detail only inside the dealer's accounts", () => {
    const soql = sss.buildOrderListSoql([SELF], { ...noFilters, site: LEAD1, status: "Dealer Rejected" }, orderFields, orderReadable, null);
    expect(soql).toContain(`Site__c = '${LEAD1}'`);
    expect(soql).toContain("Status__c = 'Dealer Rejected'");
    expect(soql).toContain("ORDER BY Order_date__c DESC, Id DESC LIMIT 25");
    expect(soql).toContain("Site__r.Name");
    const detail = sss.buildOrderDetailSoql("a0S000000000001AAA", [SELF, SUB1], orderFields, OWNER);
    expect(detail).toContain(`Dealer_Distributor__c IN ('${SELF}', '${SUB1}')`);
    expect(detail).toContain(`Dealer_Distributor__r.OwnerId = '${OWNER}'`);
    expect(() => sss.buildOrderDetailSoql("x' OR Id != '", [SELF], orderFields, null)).toThrow();
    expect(() => sss.buildLeadDetailSoql(LEAD1, ["bad"], leadFields, null)).toThrow();
  });
  it("visits: to the accounts or to their sites, counted per executive; history: only configured fields", () => {
    const visits = sss.buildVisitSummarySoql([SELF], { kind: "fy", fy: 2026 }, new Set(["Account__c", "Site__c", "Executive__c", "Visit_date__c"]));
    expect(visits).toBe(`SELECT Executive__c ex, COUNT(Id) n FROM Visit__c WHERE (Account__c IN ('${SELF}') OR Site__r.Dealer__c IN ('${SELF}')) AND Visit_date__c >= 2026-04-01 AND Visit_date__c <= 2027-03-31 WITH USER_MODE GROUP BY Executive__c`);
    const history = sss.buildHistorySoql("Site_Lead__History", [LEAD1], config.LEAD_HISTORY_FIELDS);
    expect(history).toContain(`ParentId IN ('${LEAD1}') AND Field IN ('created', 'Status__c'`);
    expect(history).toContain("LIMIT 50");
  });
  it("executive names: Employee_Name__c only (never the employee code in Name, never Password / Session)", () => {
    const soql = sss.buildExecutiveNamesSoql([EXEC1, EXEC2, EXEC1], new Set(["Employee_Name__c", "Designation__c", "Password__c"]));
    expect(soql).toBe(`SELECT Id, Employee_Name__c, Designation__c FROM Employee__c WHERE Id IN ('${EXEC1}', '${EXEC2}') WITH USER_MODE LIMIT 200`);
    expect(() => sss.buildExecutiveNamesSoql([EXEC1], new Set(["Name"]))).toThrow();
  });
  it("no configured field is KYC, a credential, a contact person's name / mobile or secret-looking", () => {
    const configured = [...config.LEAD_DETAIL_FIELDS, ...config.ORDER_DETAIL_FIELDS, ...config.VISIT_FIELDS];
    for (const field of configured) {
      expect(NEVER_FIELDS).not.toContain(field.name);
      expect(field.name).not.toMatch(/Contact_Person_(Name|Mobile)|Mobile|Phone|Email|Password|Session/i);
    }
  });
});

describe("the lifecycle maths (D-759): drafts and cancelled out; approved derived from status (Q-051); pending = open orders' required − converted", () => {
  const rows = sss.summaryRowsOf(
    [
      { Status__c: "New", Executive__c: EXEC1, n: 2, req: 20, conv: 0 },
      { Status__c: "Awaiting Dealer Approval", Executive__c: EXEC1, n: 1, req: 5, conv: 0 },
      { Status__c: "Dealer Approved", Executive__c: EXEC1, n: 1, req: 10, conv: 4 },
      { Status__c: "Converted", Executive__c: EXEC2, n: 1, req: 8, conv: 8 },
      { Status__c: "Dealer Rejected", Executive__c: EXEC2, n: 1, req: 6, conv: 0 },
      { Status__c: "Order Lost", Executive__c: null, n: 1, req: 3, conv: 0 },
      { Status__c: "Site Complete", Executive__c: EXEC2, n: 1, req: 7, conv: 5 },
      { Status__c: "Draft", Executive__c: EXEC1, n: 9, req: 90, conv: 0 },
      { Status__c: "Cancelled", Executive__c: EXEC1, n: 9, req: 90, conv: 0 },
    ],
    "order",
  );
  it("totals", () => {
    const t = sss.orderTotals(rows);
    expect(t).toMatchObject({ orders: 8, required: 59, awaitingCount: 3, awaitingQty: 25, approvedCount: 3, approvedQty: 25, converted: 17, rejectedCount: 1, lostCount: 1 });
    expect(t.pending).toBe(20 + 5 + 6 + 0); // New 20, Awaiting 5, Dealer Approved 10−4, Converted 8−8; rejected / lost / site complete not pending
    expect(t.conversionPct).toBeCloseTo((17 / 59) * 100);
    expect(sss.orderTotals([]).conversionPct).toBeNull();
  });
  it("one order's approved / pending", () => {
    expect(sss.orderQuantities("Dealer Approved", 10, 4)).toEqual({ approved: 10, pending: 6 });
    expect(sss.orderQuantities("New", 10, null)).toEqual({ approved: 0, pending: 10 });
    expect(sss.orderQuantities("Dealer Rejected", 10, 0)).toEqual({ approved: 0, pending: 0 });
    expect(sss.orderQuantities("Draft", 10, 0)).toEqual({ approved: null, pending: null });
  });
  it("the status distribution follows the lifecycle order and shows only statuses Salesforce returned", () => {
    const list = sss.orderStatusDistribution(rows);
    expect(list.map((item) => item.value)).toEqual(["New", "Awaiting Dealer Approval", "Dealer Approved", "Converted", "Site Complete", "Dealer Rejected", "Order Lost", "Cancelled", "Draft"]);
    expect(list.every((item) => item.count > 0)).toBe(true);
  });
  it("site leads: converted leads, active vs closed sites (Site Completed / Site Lost) by the real site status values", () => {
    const leads = sss.summaryRowsOf(
      [
        { Status__c: "In Progress", Site_Status__c: "In Progress", Executive__c: EXEC1, n: 3, req: 30, conv: 0 },
        { Status__c: "Converted", Site_Status__c: "Order Completed", Executive__c: EXEC1, n: 1, req: 10, conv: 9 },
        { Status__c: "Lost", Site_Status__c: "Site Lost", Executive__c: EXEC2, n: 2, req: 5, conv: 0 },
        { Status__c: "Converted", Site_Status__c: "Site Completed", Executive__c: EXEC2, n: 1, req: 4, conv: 4 },
      ],
      "lead",
    );
    expect(sss.leadTotals(leads)).toMatchObject({ leads: 7, convertedLeads: 2, activeSites: 4, closedSites: 3, required: 49, converted: 13 });
    expect(sss.distribution(leads, "siteStatus").map((item) => item.value)).toEqual(["In Progress", "Site Lost", "Order Completed", "Site Completed"]);
    const names = new Map([[EXEC1, { name: "Asha Example", designation: "Sales Executive" }]]);
    const exec = sss.executiveRows(leads, rows, new Map([[EXEC1, 4], [null, 1]]), names);
    const first = exec.find((row) => row.id === EXEC1)!;
    expect(first).toMatchObject({ name: "Asha Example", designation: "Sales Executive", leads: 4, convertedLeads: 1, activeSites: 4, closedSites: 0, orders: 4, required: 35, approved: 10, converted: 4, visits: 4 });
    expect(exec.find((row) => row.id === EXEC2)).toMatchObject({ name: null, leads: 3, closedSites: 3, visits: 0 });
    expect(exec[exec.length - 1]!.id).toBeNull(); // "Not assigned" last
  });
});

describe("a site lead's detail (D-760)", () => {
  const lead = sss.rowOf({ Id: LEAD1, Name: "SL-0001", Total_Estimated_Steel_Requirement_MT__c: 100, Final_Converted_Qty__c: 30, CreatedDate: "2026-05-01T04:00:00.000+0000", Conversion_Date__c: "2026-07-01", Status__c: "Converted", Executive__c: EXEC1, Dealer__r: { Name: "Fake Dealer" } }, config.LEAD_DETAIL_FIELDS)!;
  const orders = [
    sss.rowOf({ Id: "a0S000000000001AAA", Name: "SO-1", Status__c: "Converted", Quantity_in_MT__c: 40, Conversion_Quantity__c: 30, Order_date__c: "2026-05-10", Approved_Date__c: "2026-05-12T05:00:00.000+0000", Conversion_Date__c: "2026-06-01" }, config.ORDER_LIST_FIELDS)!,
    sss.rowOf({ Id: "a0S000000000002AAA", Name: "SO-2", Status__c: "New", Quantity_in_MT__c: 20, Order_date__c: "2026-08-01" }, config.ORDER_LIST_FIELDS)!,
    sss.rowOf({ Id: "a0S000000000003AAA", Name: "SO-3", Status__c: "Cancelled", Quantity_in_MT__c: 99 }, config.ORDER_LIST_FIELDS)!,
  ];
  it("lookups show their names; executives are named later (never an id or a code on screen)", () => {
    expect(lead.values.Dealer__c).toBe("Fake Dealer");
    const named = sss.nameExecutives([lead], config.LEAD_DETAIL_FIELDS, new Map([[EXEC1, { name: "Asha Example", designation: null }]]))[0]!;
    expect(named.values.Executive__c).toBe("Asha Example");
    const unnamed = sss.nameExecutives([lead], config.LEAD_DETAIL_FIELDS, new Map())[0]!;
    expect(unnamed.values.Executive__c).toBeNull();
  });
  it("quantity summary: required, ordered, approved, converted, remaining (cancelled left out)", () => {
    expect(sss.leadQuantities(lead, orders)).toEqual({ required: 100, ordered: 60, approved: 40, converted: 30, finalConverted: 30, remaining: 70 });
  });
  it("timeline from the records' dates, newest first; history rows only for configured fields, raw ids dropped", () => {
    const events = sss.sortTimeline([
      ...sss.derivedTimeline(lead, orders, []),
      ...sss.historyTimeline(
        [
          { ParentId: LEAD1, Field: "Status__c", OldValue: "In Progress", NewValue: "Converted", CreatedDate: "2026-07-01T06:00:00.000+0000" },
          { ParentId: LEAD1, Field: "Executive__c", OldValue: EXEC1, NewValue: EXEC2, CreatedDate: "2026-07-02T06:00:00.000+0000" },
          { ParentId: LEAD1, Field: "Site_Status__c", OldValue: EXEC1, NewValue: "Order Created", CreatedDate: "2026-07-03T06:00:00.000+0000" },
        ],
        config.LEAD_HISTORY_FIELDS,
        new Map([[LEAD1, "SL-0001"]]),
        "lead",
      ),
    ]);
    expect(events[0]!.title).toBe("Secondary order created"); // SO-2 on 1 Aug
    expect(events.map((event) => event.title)).toContain("Approved by the dealer");
    expect(events.map((event) => event.title)).toContain("Site: Status changed");
    expect(events.some((event) => event.detail?.includes(EXEC1))).toBe(false);
  });
});

describe("the review maths added in v1.126.0", () => {
  it("average monthly sales over the whole months only (D-756)", () => {
    expect(math.wholeMonthsOf(2026, 2026, 8)).toBe(8); // December: April–November
    expect(math.wholeMonthsOf(2025, 2026, 8)).toBe(12);
    expect(math.wholeMonthsOf(2026, 2026, 0)).toBe(0); // April: no whole month yet
    expect(math.averageOfWholeMonths([10, 20, 30, 999, null, null, null, null, null, null, null, null], 3)).toBe(20);
    expect(math.averageOfWholeMonths([10], 0)).toBeNull();
    expect(math.averageOfWholeMonths([null, null], 2)).toBe(0);
  });
  it("growth direction: up (green), down (red), level, none (no previous figure)", () => {
    expect(math.growthDirection(12)).toBe("up");
    expect(math.growthDirection(-0.5)).toBe("down");
    expect(math.growthDirection(0.01)).toBe("flat");
    expect(math.growthDirection(null)).toBe("none");
  });
});
