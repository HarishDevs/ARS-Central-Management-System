import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDbPool } from "@/lib/db/client";
import { encryptSecret } from "@/lib/security/encryption";
import { PATH_HEADER, PATH_SIGNATURE_HEADER, signPath } from "@/lib/security/path-signature";
import type { AuthenticatedUser } from "@/types/auth";
import { createUser } from "./helpers";

// v1.122.0 (D-720..D-727): the Dealer 360 Overview's extra reads on the server,
// real MySQL (sessions, page access, limits, audit) and Salesforce mocked
// (global fetch); the API route is called directly (D-432 §4.1):
//  - the monthly invoice sums (Invoice__c by Dealer / Distributor, grouped by
//    month in Salesforce) and the Account field history come back in the answer;
//  - OWN scope adds the account's owner to the invoice query; someone else's
//    account is 404 and no invoice or history query is sent for it; NONE = 403;
//  - no KYC field in any query and no KYC label or value in any answer, even
//    though the mocked history and describe offer them;
//  - invoices or history not readable / failing never break the page: the
//    chart falls back to the yearly figures and the activity to the account's dates;
//  - both reads are cached with the account (asked once in 3 minutes).
// Fake data only. Describes are cached by the connector for 10 minutes and only
// when they succeed, so the "not readable" cases run first.
// v1.126.0 (D-755, D-757; intentional changes, noted in the work log): the
// Overview's month-by-month chart is now the Target vs Actual figures (Actual =
// invoices mapped to a Dealer Target, Total Line Items Quantity; one aggregate
// query per source, in `performance`), not a separate invoice read; Recent
// Activity (the Account field history) is read on the All Details tab only.
const state = vi.hoisted(() => ({ session: null as null | { sessionId: string; user: unknown }, headers: new Headers() }));
vi.mock("@/server/auth/session", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/server/auth/session")>()), getCurrentSession: async () => state.session }));
vi.mock("next/headers", () => ({ headers: async () => state.headers, cookies: async () => ({ get: () => undefined }) }));

const detailRoute = await import("@/app/api/dealer-360/accounts/[id]/route");
const { clearDealer360CacheForTests } = await import("@/server/salesforce/dealer360");

const OWNER = "005000000000888AAA";
const MINE = "001000000000011AAA";
const THEIRS = "001000000000012AAA";
const KYC = ["Aadhar_Number__c", "PAN_Number__c", "Party_Bank_Name__c", "Party_Bank_Account_Number__c", "Bank_IFSC_Code__c", "Bank_MICR_Number__c"];
const KYC_VALUES = ["999988887777", "FAKEP1234Q", "Fake Kyc Bank", "000011112222", "FAKE0001234", "000111222"];
const ACCOUNT_FIELDS = ["Id", "Name", "OwnerId", "ParentId", "Customer_Code__c", "Status__c", "Customer_category__c", "Current_Year_Target__c", "Current_Year_Actual__c", "Previous_Year_Actual__c", "Ledger_Balance__c", "Credit_Limit__c", "Location__Latitude__s", "Location__Longitude__s", "Modified_Date_ERP__c", "Created_Date_ERP__c", "Email__c", "Phone", "Password__c", ...KYC];
const LABELS: Record<string, string> = { Aadhar_Number__c: "Aadhar Number", PAN_Number__c: "PAN Number", Party_Bank_Name__c: "Party Bank Name", Party_Bank_Account_Number__c: "Party Bank Account Number", Bank_IFSC_Code__c: "Bank IFSC Code", Bank_MICR_Number__c: "Bank MICR Number", Password__c: "Password" };
const INVOICE_FIELDS = ["Id", "Name", "Dealer_Distributor__c", "Dealer_TargetInvoice__c", "Invoice_Date__c", "Total_Quantity__c", "Total_Weight_in_MT__c", "Status__c", "PAN_No__c", "Billing_PAN__c", "GST_No__c"];
const TARGET_FIELDS = ["Id", "Dealer__c", "Start_Date__c", "Target__c", "Status__c"];
const HISTORY_FIELDS = ["Id", "AccountId", "Field", "OldValue", "NewValue", "CreatedDate"];

const record = (id: string, name: string, owner: string) => ({
  attributes: { type: "Account" },
  Id: id,
  Name: name,
  OwnerId: owner,
  ParentId: null,
  Customer_Code__c: `C-${id.slice(-4)}`,
  Status__c: "Active",
  Customer_category__c: "Sub-Dealer",
  Current_Year_Target__c: 1200,
  Current_Year_Actual__c: 900,
  Previous_Year_Actual__c: 1000,
  Ledger_Balance__c: 125000,
  Credit_Limit__c: 2500000,
  Location__Latitude__s: 12.9,
  Location__Longitude__s: 77.5,
  Modified_Date_ERP__c: "2026-12-21T04:00:00.000+0000",
  Created_Date_ERP__c: "2019-06-01T04:00:00.000+0000",
  Email__c: "dealer@example.test",
  Phone: "+91 00000 00000",
  ...Object.fromEntries(KYC.map((field, index) => [field, KYC_VALUES[index]])),
});

type Mode = { invoices: "ok" | "missing" | "fail"; history: "ok" | "missing" | "fail" };
const soqls: string[] = [];
function salesforce(mode: Mode) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const describe = (names: string[]) => json({ queryable: true, fields: names.map((name) => ({ name, label: LABELS[name] ?? name, type: "string" })) });
    if (url.pathname.endsWith("/sobjects/Account/describe")) return describe(ACCOUNT_FIELDS);
    if (url.pathname.endsWith("/sobjects/Invoice__c/describe")) return mode.invoices === "missing" ? json([{ errorCode: "NOT_FOUND" }], 404) : describe(INVOICE_FIELDS);
    if (url.pathname.endsWith("/sobjects/AccountHistory/describe")) return mode.history === "missing" ? json([{ errorCode: "NOT_FOUND" }], 404) : describe(HISTORY_FIELDS);
    if (url.pathname.endsWith("/sobjects/Dealer_Target__c/describe")) return describe(TARGET_FIELDS);
    if (url.pathname.includes("/sobjects/")) return json([{ errorCode: "NOT_FOUND" }], 404); // secondary orders, site leads: not in this test
    const soql = url.searchParams.get("q") ?? "";
    soqls.push(soql);
    if (soql.startsWith("SELECT Id FROM User")) return json({ totalSize: 1, done: true, records: [{ Id: OWNER }] });
    if (soql.includes("FROM Invoice__c")) {
      if (mode.invoices === "fail") return json([{ errorCode: "SERVER_ERROR" }], 500);
      return json({ totalSize: 3, done: true, records: [{ calYear: 2026, calMonth: 4, n: 2, qty: 10 }, { calYear: 2026, calMonth: 12, n: 1, qty: 5.5 }, { calYear: 2025, calMonth: 5, n: 1, qty: 8 }] });
    }
    if (soql.includes("FROM Dealer_Target__c")) {
      return json({ totalSize: 1, done: true, records: [{ calYear: 2026, calMonth: 4, n: 1, qty: 20 }] });
    }
    if (soql.includes("FROM AccountHistory")) {
      if (mode.history === "fail") return json([{ errorCode: "SERVER_ERROR" }], 500);
      // A careless answer could carry a KYC change: it must never come back out.
      return json({ totalSize: 3, done: true, records: [{ Field: "Ledger_Balance__c", OldValue: 1000, NewValue: 2500, CreatedDate: "2026-12-20T05:30:00.000+0000" }, { Field: "PAN_Number__c", OldValue: KYC_VALUES[1], NewValue: "FAKEP9999Q", CreatedDate: "2026-12-19T05:30:00.000+0000" }, { Field: "created", CreatedDate: "2019-06-01T05:30:00.000+0000" }] });
    }
    const all = [record(MINE, "Fake Traders", OWNER), record(THEIRS, "Other Fake Steel", "005000000000999AAA")];
    const own = soql.includes(`OwnerId = '${OWNER}'`);
    const rows = own ? all.filter((row) => row.OwnerId === OWNER) : all;
    const byId = /Id = '(001\w+)'/.exec(soql)?.[1];
    return json({ totalSize: rows.length, done: true, records: byId ? rows.filter((row) => row.Id === byId) : rows });
  });
}

async function as(scope: "NONE" | "OWN" | "ALL", id: number) {
  const user: AuthenticatedUser = { id, loginId: `it-${id}`, name: `Person ${id}`, email: `it-${id}@example.test`, whatsappNumber: null, signInMethod: "GOOGLE", active: true, roles: ["USER"], modules: ["APPROVAL", "TASK"], chatModes: [], salesforceScope: scope };
  state.session = { sessionId: `v1122-${id}`, user };
}
type Sources = { key: string; status: string; years: { fy: number; months: ({ quantity: number | null } | null)[] }[] }[];
type Body = { success: boolean; data?: { values: Record<string, unknown>; performance?: { sales: { sources: Sources } }; insights: { activity: { source: string; events: { title: string; detail?: string }[] }; links: Record<string, unknown> } }; error?: { code: string } };
async function detail(id: string, fresh = false, view: "overview" | "details" = "overview") {
  const path = `/api/dealer-360/accounts/${id}`;
  state.headers = new Headers({ [PATH_HEADER]: path, [PATH_SIGNATURE_HEADER]: (await signPath(path, process.env.SESSION_SECRET))! });
  const query = new URLSearchParams({ view, ...(fresh ? { fresh: "1" } : {}) });
  const response = await detailRoute.GET(new Request(`http://localhost${path}?${query.toString()}`), { params: Promise.resolve({ id }) });
  return { status: response.status, body: (await response.json()) as Body };
}

let none: number, own: number, all: number;
beforeAll(async () => {
  none = await createUser();
  own = await createUser();
  all = await createUser();
  await getDbPool().query("INSERT IGNORE INTO ai_salesforce_connection (id) VALUES (1)");
  await getDbPool().query("UPDATE ai_salesforce_connection SET status = 'CONNECTED', instance_url = 'https://fake-org.my.salesforce.com', access_token_enc = ? WHERE id = 1", [encryptSecret("fake-access-token")]);
});
beforeEach(() => {
  clearDealer360CacheForTests();
  soqls.length = 0;
  vi.stubGlobal("fetch", salesforce({ invoices: "ok", history: "ok" }));
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await getDbPool().query("UPDATE ai_salesforce_connection SET status = 'DISCONNECTED', access_token_enc = NULL, refresh_token_enc = NULL, instance_url = NULL WHERE id = 1");
});

describe("fallbacks (run first: a failed describe isn't cached)", () => {
  it("invoices and history not readable: Actual NOT_READABLE (Target still read) and the account's own dates; the page still answers 200", async () => {
    vi.stubGlobal("fetch", salesforce({ invoices: "missing", history: "missing" }));
    await as("ALL", all);
    const { status, body } = await detail(MINE);
    expect(status).toBe(200);
    const sources = body.data!.performance!.sales.sources;
    expect(sources.find((source) => source.key === "invoices")!.status).toBe("NOT_READABLE");
    expect(sources.find((source) => source.key === "targets")!.status).toBe("OK");
    const details = (await detail(MINE, false, "details")).body;
    expect(details.data!.insights.activity.source).toBe("DERIVED");
    expect(details.data!.insights.activity.events.map((event) => event.title)).toEqual(["Account updated from ERP", "Account created in ERP"]);
    expect(soqls.some((soql) => soql.includes("Invoice__c") || soql.includes("AccountHistory"))).toBe(false);
  });

  it("invoice and history queries failing: still 200, Actual UNAVAILABLE and derived events", async () => {
    vi.stubGlobal("fetch", salesforce({ invoices: "fail", history: "fail" }));
    await as("ALL", all);
    const { status, body } = await detail(MINE);
    expect(status).toBe(200);
    expect(body.data!.performance!.sales.sources.find((source) => source.key === "invoices")!.status).toBe("UNAVAILABLE");
    const details = await detail(MINE, false, "details");
    expect(details.status).toBe(200);
    expect(details.body.data!.insights.activity.source).toBe("DERIVED");
  });
});

describe("the Overview's reads, called directly", () => {
  it("NONE scope: 403 and Salesforce is never asked", async () => {
    await as("NONE", none);
    expect((await detail(MINE)).status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("ALL: Target and Actual by month (Actual = invoices mapped to a Dealer Target), field history on All Details, values for the cards", async () => {
    await as("ALL", all);
    const { status, body } = await detail(MINE);
    expect(status).toBe(200);
    const sources = body.data!.performance!.sales.sources;
    const invoices = sources.find((source) => source.key === "invoices")!;
    expect(invoices.status).toBe("OK");
    expect(invoices.years.find((year) => year.fy === 2025)!.months[1]!.quantity).toBe(8); // May 2025 of FY 2025-26
    const invoice = soqls.find((soql) => soql.includes("FROM Invoice__c"))!;
    expect(invoice).toContain(`Dealer_TargetInvoice__r.Dealer__c IN ('${MINE}')`);
    expect(invoice).toContain("SUM(Total_Quantity__c) qty");
    expect(invoice).toContain("GROUP BY CALENDAR_YEAR(Invoice_Date__c), CALENDAR_MONTH(Invoice_Date__c)");
    expect(invoice).toContain("WITH USER_MODE");
    expect(invoice).not.toContain("OwnerId");
    expect(invoice).not.toContain("Amount");
    expect(soqls.some((soql) => soql.includes("AccountHistory"))).toBe(false); // the Overview doesn't read history
    const activity = (await detail(MINE, false, "details")).body.data!.insights.activity;
    expect(activity.source).toBe("HISTORY");
    expect(activity.events.map((event) => event.title)).toEqual(["Ledger Balance changed", "Account created in Salesforce"]);
    expect(body.data!.values.Current_Year_Target__c).toBe(1200);
    expect(body.data!.values.Location__Latitude__s).toBe(12.9);
  });

  it("OWN: the invoice query also names the owner through the Dealer Target's dealer; someone else's account is 404 with no invoice or history query", async () => {
    await as("OWN", own);
    expect((await detail(MINE)).status).toBe(200);
    expect(soqls.find((soql) => soql.includes("FROM Invoice__c"))).toContain(`Dealer_TargetInvoice__r.Dealer__r.OwnerId = '${OWNER}'`);
    soqls.length = 0;
    expect((await detail(THEIRS)).status).toBe(404);
    expect((await detail(THEIRS, false, "details")).status).toBe(404);
    expect(soqls.some((soql) => soql.includes("Invoice__c") || soql.includes("AccountHistory"))).toBe(false);
  });

  it("no KYC field in any query, no KYC label or value in the answer (history offered one)", async () => {
    await as("ALL", all);
    await detail(MINE);
    const { body } = await detail(MINE, false, "details");
    for (const soql of soqls) for (const name of [...KYC, "Password__c", "PAN_No__c", "Billing_PAN__c", "GST_No__c"]) expect(soql).not.toContain(name);
    const text = JSON.stringify(body);
    for (const value of [...KYC, ...KYC_VALUES, ...Object.values(LABELS), "FAKEP9999Q"]) expect(text).not.toContain(value);
  });

  it("both reads are cached with the account: opening it twice asks Salesforce once", async () => {
    await as("ALL", all);
    await detail(MINE);
    const first = soqls.length;
    expect(first).toBeGreaterThanOrEqual(3); // account, sub-accounts, targets, invoices
    await detail(MINE);
    expect(soqls.length).toBe(first);
  });

  it("Refresh (v1.121.0's ?fresh=1) reads the account, the history and the invoices again and keeps them for the next person", async () => {
    await as("ALL", all);
    await detail(MINE, false, "details");
    const first = soqls.length;
    await detail(MINE, true, "details");
    const refreshed = soqls.slice(first);
    expect(refreshed.some((soql) => soql.includes("FROM Account"))).toBe(true);
    expect(refreshed.some((soql) => soql.includes("FROM AccountHistory"))).toBe(true);
    const after = soqls.length;
    await detail(MINE, false, "details");
    expect(soqls.length).toBe(after); // the refreshed copy is the cache now
    await detail(MINE);
    const beforeOverview = soqls.length;
    await new Promise((resolve) => setTimeout(resolve, 5100)); // past the 5 s Refresh cooldown
    await detail(MINE, true);
    expect(soqls.slice(beforeOverview).some((soql) => soql.includes("FROM Invoice__c"))).toBe(true);
  });
});
