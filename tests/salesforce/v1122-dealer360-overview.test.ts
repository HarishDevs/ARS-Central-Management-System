import { describe, expect, it } from "vitest";
import { ALL_DETAIL_FIELDS, KYC_FIELDS, NEVER_FIELDS } from "@/server/salesforce/dealer360-config";
import { Dealer360Refused } from "@/server/salesforce/dealer360-soql";
import {
  achievementPercent,
  bucketByFinancialYear,
  buildHistorySoql,
  buildMonthlySoql,
  coordinatesOf,
  creditUsedPercent,
  derivedEvents,
  fyIndex,
  fyLabel,
  fyStartYear,
  googleMapsUrl,
  historyEvents,
  historyFields,
  INVOICE_SOURCE,
  invoiceSourceReadable,
  istYearMonth,
  monthTotalsOf,
  osmEmbedUrl,
  relatedRecordUrl,
  yearGrowth,
} from "@/server/salesforce/dealer360-analysis";
import { niceMax } from "@/features/dealer360/overview/PerformanceChart";
import { displayValue } from "@/features/dealer360/format";

// v1.122.0 (D-720..D-727): the Dealer 360 Overview's maths and queries, pure.
// Fake ids and values only.
const ACCOUNT = "001000000000001AAA";
const OWNER = "005000000000001AAA";
const DEC_2026 = new Date("2026-12-23T06:00:00Z"); // FY 2026-27, the 9th month (December)
const INVOICE_READABLE = new Set(["Id", "Dealer_Distributor__c", "Invoice_Date__c", "Total_Weight_in_MT__c", "Status__c"]);
const everything = new Set(["Id", ...ALL_DETAIL_FIELDS.map((field) => field.name), ...NEVER_FIELDS]);

describe("KPI maths", () => {
  it("Target Achievement = Actual ÷ Target, never dividing by zero or with a value missing", () => {
    expect(achievementPercent(900, 1200)).toBe(75);
    expect(achievementPercent(1500, 1200)).toBe(125);
    expect(achievementPercent(0, 1200)).toBe(0);
    expect(achievementPercent(900, 0)).toBeNull();
    expect(achievementPercent(900, -5)).toBeNull();
    expect(achievementPercent(null, 1200)).toBeNull();
    expect(achievementPercent(900, null)).toBeNull();
  });

  it("Year to Year Growth: the field when present, else computed from the actuals and marked computed", () => {
    expect(yearGrowth(12.5, 900, 1000)).toEqual({ value: 12.5, computed: false });
    expect(yearGrowth(0, 900, 1000)).toEqual({ value: 0, computed: false });
    expect(yearGrowth(null, 1100, 1000)).toEqual({ value: 10, computed: true });
    expect(yearGrowth(null, 900, 1000)).toEqual({ value: -10, computed: true });
    expect(yearGrowth(null, 900, 0)).toBeNull();
    expect(yearGrowth(null, null, 1000)).toBeNull();
    expect(yearGrowth(null, 900, null)).toBeNull();
  });

  it("credit used = ledger ÷ credit limit; negative ledger counts as 0; no limit = nothing", () => {
    expect(creditUsedPercent(125000, 2500000)).toBe(5);
    expect(creditUsedPercent(3000000, 2500000)).toBe(120);
    expect(creditUsedPercent(-500, 2500000)).toBe(0);
    expect(creditUsedPercent(100, 0)).toBeNull();
    expect(creditUsedPercent(null, 100)).toBeNull();
  });

  it("the chart's axis top is round and covers the data", () => {
    expect(niceMax(0)).toBe(4);
    expect(niceMax(95)).toBeGreaterThanOrEqual(95);
    expect(niceMax(95)).toBe(100);
    expect(niceMax(1234)).toBe(2000);
    for (const value of [1, 7, 33, 480, 99999]) expect(niceMax(value)).toBeGreaterThanOrEqual(value);
  });
});

describe("Indian financial year (April to March, India time)", () => {
  it("April is month 0 and March month 11; a year starts in April", () => {
    expect([4, 5, 12, 1, 3].map(fyIndex)).toEqual([0, 1, 8, 9, 11]);
    expect(fyStartYear(2026, 4)).toBe(2026);
    expect(fyStartYear(2027, 3)).toBe(2026);
    expect(fyStartYear(2027, 1)).toBe(2026);
    expect(fyLabel(2026)).toBe("FY 2026-27");
    expect(fyLabel(2099)).toBe("FY 2099-00");
  });

  it("uses India time: 31 March 20:00 UTC is already 1 April in India", () => {
    expect(istYearMonth(new Date("2027-03-31T20:00:00Z"))).toEqual({ year: 2027, month: 4 });
    expect(istYearMonth(new Date("2027-03-31T18:00:00Z"))).toEqual({ year: 2027, month: 3 });
  });

  it("buckets months into the two years; empty past months are 0, months to come are null", () => {
    const series = bucketByFinancialYear(
      [
        { year: 2026, month: 4, quantity: 10 },
        { year: 2026, month: 12, quantity: 5.5 },
        { year: 2027, month: 1, quantity: 99 }, // future in FY 2026-27: not shown
        { year: 2025, month: 4, quantity: 8 },
        { year: 2026, month: 3, quantity: 7 }, // March 2026 = FY 2025-26, last month
        { year: 2025, month: 3, quantity: 1000 }, // FY 2024-25: ignored
        { year: 2026, month: 13, quantity: 1 }, // nonsense: ignored
      ],
      DEC_2026,
    );
    expect(series.labels).toEqual(["Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec", "Jan", "Feb", "Mar"]);
    expect(series.currentLabel).toBe("FY 2026-27");
    expect(series.previousLabel).toBe("FY 2025-26");
    expect(series.current).toEqual([10, 0, 0, 0, 0, 0, 0, 0, 5.5, null, null, null]);
    expect(series.previous).toEqual([8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 7]);
    expect(series.currentTotal).toBe(15.5);
    expect(series.previousTotal).toBe(15);
    expect(series.previousSamePeriod).toBe(8); // April to December of the previous year
  });

  it("in April only April of the current year is open; in March all twelve", () => {
    expect(bucketByFinancialYear([], new Date("2026-04-02T00:00:00Z")).current.filter((value) => value !== null)).toHaveLength(1);
    expect(bucketByFinancialYear([], new Date("2027-03-15T00:00:00Z")).current.filter((value) => value !== null)).toHaveLength(12);
  });

  it("reads Salesforce's aggregate rows (a month with no quantity counts 0)", () => {
    expect(monthTotalsOf([{ calYear: 2026, calMonth: 5, qty: 12.25 }, { calYear: 2026, calMonth: 6, qty: null }, { calYear: "x", calMonth: 1, qty: 1 }])).toEqual([
      { year: 2026, month: 5, quantity: 12.25 },
      { year: 2026, month: 6, quantity: 0 },
    ]);
  });
});

describe("the monthly invoice query", () => {
  it("sums this account's invoices of the two years by month, in Salesforce, cancelled ones left out", () => {
    const soql = buildMonthlySoql(ACCOUNT, DEC_2026, INVOICE_READABLE, null);
    expect(soql).toBe(
      `SELECT CALENDAR_YEAR(Invoice_Date__c) calYear, CALENDAR_MONTH(Invoice_Date__c) calMonth, SUM(Total_Weight_in_MT__c) qty FROM Invoice__c WHERE Dealer_Distributor__c = '${ACCOUNT}' AND Invoice_Date__c >= 2025-04-01 AND Invoice_Date__c <= 2027-03-31 AND Status__c != 'Canceled' WITH USER_MODE GROUP BY CALENDAR_YEAR(Invoice_Date__c), CALENDAR_MONTH(Invoice_Date__c)`,
    );
  });

  it("OWN scope adds the account's owner; a status Salesforce hides isn't filtered on", () => {
    expect(buildMonthlySoql(ACCOUNT, DEC_2026, INVOICE_READABLE, OWNER)).toContain(`AND Dealer_Distributor__r.OwnerId = '${OWNER}'`);
    const noStatus = new Set([...INVOICE_READABLE].filter((name) => name !== "Status__c"));
    expect(buildMonthlySoql(ACCOUNT, DEC_2026, noStatus, null)).not.toContain("Status__c");
  });

  it("reads only dates and a quantity: never PAN, GST, e-mail or bank fields of an invoice, never KYC", () => {
    const soql = buildMonthlySoql(ACCOUNT, DEC_2026, INVOICE_READABLE, OWNER);
    for (const name of [...KYC_FIELDS, "PAN_No__c", "Billing_PAN__c", "Shipping_PAN__c", "GST_No__c", "Billing_Email__c", "Password__c"]) expect(soql).not.toContain(name);
    expect(soql).toContain("WITH USER_MODE");
  });

  it("refuses a bad account id or owner id (nothing is pasted into SOQL)", () => {
    expect(() => buildMonthlySoql("001' OR Id != '", DEC_2026, INVOICE_READABLE, null)).toThrow(Dealer360Refused);
    expect(() => buildMonthlySoql(ACCOUNT, DEC_2026, INVOICE_READABLE, "005' OR 1=1")).toThrow(Dealer360Refused);
  });

  it("needs the account link, the date and the quantity to be readable", () => {
    expect(invoiceSourceReadable(INVOICE_READABLE)).toBe(true);
    for (const missing of [INVOICE_SOURCE.account, INVOICE_SOURCE.date, INVOICE_SOURCE.quantity]) expect(invoiceSourceReadable(new Set([...INVOICE_READABLE].filter((name) => name !== missing)))).toBe(false);
  });
});

describe("Recent Activity", () => {
  it("history is asked only for fields Dealer 360 shows, never KYC, credentials or VAN", () => {
    const fields = historyFields(everything);
    const soql = buildHistorySoql(ACCOUNT, fields);
    for (const name of NEVER_FIELDS) expect(soql).not.toContain(`'${name}'`);
    expect(soql).toContain("'created'");
    expect(soql).toContain("'Parent'"); // ParentId's history name
    expect(soql).toContain(`AccountId = '${ACCOUNT}'`);
    expect(soql).toMatch(/WITH USER_MODE ORDER BY CreatedDate DESC LIMIT \d+$/);
    expect(() => buildHistorySoql("not-an-id", fields)).toThrow(Dealer360Refused);
    // A field Salesforce hides from the connected user isn't asked for.
    expect(historyFields(new Set(["Name"])).map((field) => field.name)).toEqual(["Name"]);
  });

  it("turns history rows into labelled events (old → new), drops lookup id rows, never shows a KYC row", () => {
    const fields = historyFields(everything);
    const events = historyEvents(
      [
        { Field: "Ledger_Balance__c", OldValue: 1000, NewValue: 2500.5, CreatedDate: "2026-12-20T05:30:00.000+0000" },
        { Field: "PAN_Number__c", OldValue: "FAKEP0000Q", NewValue: "FAKEP1111Q", CreatedDate: "2026-12-19T05:30:00.000+0000" },
        { Field: "Region__c", OldValue: "a0R000000000001AAA", NewValue: "a0R000000000002AAA", CreatedDate: "2026-12-18T05:30:00.000+0000" },
        { Field: "Region__c", OldValue: "North", NewValue: "South", CreatedDate: "2026-12-18T05:30:00.000+0000" },
        { Field: "created", OldValue: null, NewValue: null, CreatedDate: "2020-01-01T05:30:00.000+0000" },
      ],
      fields,
      displayValue,
    );
    expect(events.map((event) => event.title)).toEqual(["Ledger Balance changed", "Region changed", "Account created in Salesforce"]);
    expect(events[0]!.detail).toBe("1,000 → 2,500.5");
    expect(events[0]!.at).toBe("2026-12-20T05:30:00.000+00:00");
    expect(events[1]!.detail).toBe("North → South");
    expect(JSON.stringify(events)).not.toMatch(/FAKEP|PAN/);
  });

  it("at most five events", () => {
    const rows = Array.from({ length: 9 }, (_, index) => ({ Field: "Status__c", OldValue: "Active", NewValue: "Inactive", CreatedDate: `2026-12-${10 + index}T00:00:00.000+0000` }));
    expect(historyEvents(rows, historyFields(everything), displayValue)).toHaveLength(5);
  });

  it("without history: events from the account's own dates, newest first, the visit last", () => {
    const events = derivedEvents({
      Modified_Date_ERP__c: "2026-12-21T04:00:00.000+0000",
      Modified_By_ERP__c: "ERP User",
      Last_Login__c: "2026-12-22T04:00:00.000+0000",
      Login_Status__c: "Active",
      Created_Date_ERP__c: "2019-06-01T04:00:00.000+0000",
      Last_Visit_Detail__c: "V-DEMO-1",
    });
    expect(events.map((event) => event.title)).toEqual(["Dealer last signed in", "Account updated from ERP", "Account created in ERP", "Last visit linked"]);
    expect(events[1]!.detail).toBe("By ERP User");
    expect(events[3]).toEqual({ at: null, title: "Last visit linked", detail: "V-DEMO-1" });
    expect(derivedEvents({})).toEqual([]);
  });
});

describe("map and links", () => {
  it("a map only for a real position", () => {
    expect(coordinatesOf(12.9, 77.5)).toEqual({ lat: 12.9, lon: 77.5 });
    expect(coordinatesOf(null, 77.5)).toBeNull();
    expect(coordinatesOf(0, 0)).toBeNull();
    expect(coordinatesOf(91, 10)).toBeNull();
    expect(coordinatesOf(10, -181)).toBeNull();
    expect(coordinatesOf("12.9", 77.5)).toBeNull();
  });

  it("OpenStreetMap embed with a marker, and a Google Maps link; only the coordinates are sent", () => {
    const url = new URL(osmEmbedUrl({ lat: 12.9, lon: 77.5 }));
    expect(url.origin).toBe("https://www.openstreetmap.org");
    expect(url.pathname).toBe("/export/embed.html");
    expect(url.searchParams.get("marker")).toBe("12.900000,77.500000");
    expect(url.searchParams.get("bbox")).toBe("77.49000,12.89000,77.51000,12.91000");
    expect([...url.searchParams.keys()].sort()).toEqual(["bbox", "layer", "marker"]);
    expect(googleMapsUrl({ lat: 12.9, lon: 77.5 })).toBe("https://www.google.com/maps/search/?api=1&query=12.900000%2C77.500000");
  });

  it("links a related Salesforce record from the account's own (checked) address", () => {
    const account = `https://demo.lightning.force.com/lightning/r/Account/${ACCOUNT}/view`;
    expect(relatedRecordUrl(account, "Visit__c", "a0V000000000001")).toBe("https://demo.lightning.force.com/lightning/r/Visit__c/a0V000000000001/view");
    expect(relatedRecordUrl(account, "Visit__c", "../../evil")).toBeNull();
    expect(relatedRecordUrl(account, "Visit__c", null)).toBeNull();
    expect(relatedRecordUrl(null, "Visit__c", "a0V000000000001")).toBeNull();
    expect(relatedRecordUrl("https://evil.example/x", "Visit__c", "a0V000000000001")).toBeNull();
  });
});
