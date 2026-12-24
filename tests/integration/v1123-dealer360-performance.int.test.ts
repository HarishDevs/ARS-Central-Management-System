import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDbPool } from "@/lib/db/client";
import { encryptSecret } from "@/lib/security/encryption";
import { PATH_HEADER, PATH_SIGNATURE_HEADER, signPath } from "@/lib/security/path-signature";
import type { AuthenticatedUser } from "@/types/auth";
import { createUser } from "./helpers";

// v1.123.0 (D-728..D-734): the Dealer 360 performance review on the server,
// real MySQL (sessions, page access, limits, audit) and Salesforce mocked
// (global fetch); the API route is called directly (D-432 §4.1):
//  - family=sales reads Dealer Targets, Dispatch Orders (Order, Type = Dispatch
//    Order) and Invoices; family=sss reads Secondary Orders and Site Leads:
//    each ONE aggregate query (GROUP BY calendar year / month), WITH USER_MODE,
//    mapped into five financial years and their months;
//  - OWN adds the owner through each lookup; someone else's account is 404 with
//    no performance query; NONE = 403; a bad family = 400;
//  - cached (asked once in 3 minutes); Refresh (fresh=1) reads again and the
//    5 s cooldown answers from the copy just read;
//  - a source Salesforce hides / one that fails shows as such, the others
//    still answer, and the page is never failed by it;
//  - no KYC field in any query or answer.
// Fake data only. Describes are cached by the connector for 10 minutes and only
// when they succeed, so the "not readable" case runs first.
// v1.126.0 (D-754, D-755, D-758; intentional changes, noted in the work log):
// no Dispatched (Order) source and no amounts; Actual = invoices mapped to a
// Dealer Target (Total Line Items Quantity); the route reads both families for
// the merged Yearly tab and answers the one asked for; ?sub= (Self / All / a
// sub-account) puts the account ids in one IN list.
const state = vi.hoisted(() => ({ session: null as null | { sessionId: string; user: unknown }, headers: new Headers() }));
vi.mock("@/server/auth/session", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/server/auth/session")>()), getCurrentSession: async () => state.session }));
vi.mock("next/headers", () => ({ headers: async () => state.headers, cookies: async () => ({ get: () => undefined }) }));

const route = await import("@/app/api/dealer-360/accounts/[id]/performance/route");
const { clearDealer360CacheForTests } = await import("@/server/salesforce/dealer360");
const { fyWindow } = await import("@/server/salesforce/dealer360-performance");

const OWNER = "005000000000777AAA";
const MINE = "001000000000021AAA";
const THEIRS = "001000000000022AAA";
const SUB = "001000000000023AAA"; // a sub-account of MINE (Parent Account = MINE)
const KYC = ["Aadhar_Number__c", "PAN_Number__c", "Party_Bank_Name__c", "Party_Bank_Account_Number__c", "Bank_IFSC_Code__c", "Bank_MICR_Number__c"];
const KYC_VALUES = ["999988887777", "FAKEP1234Q", "Fake Kyc Bank", "000011112222", "FAKE0001234", "000111222"];
const ACCOUNT_FIELDS = ["Id", "Name", "OwnerId", "ParentId", "Customer_Code__c", "Status__c", ...KYC];
const DESCRIBES: Record<string, string[]> = {
  Dealer_Target__c: ["Id", "Dealer__c", "Start_Date__c", "End_Date__c", "Target__c", "Status__c"],
  Order: ["Id", "AccountId", "EffectiveDate", "Type", "Status", "Total_Quantity__c", "Total_Order_Amount__c"],
  Invoice__c: ["Id", "Dealer_Distributor__c", "Dealer_TargetInvoice__c", "Total_Quantity__c", "Invoice_Date__c", "Total_Weight_in_MT__c", "Invoice_Amount_Without_GST_LC__c", "Status__c", "PAN_No__c", "GST_No__c"],
  Secondary_Order__c: ["Id", "Dealer_Distributor__c", "Converted_Dealer_Distributor__c", "Order_date__c", "Quantity_in_MT__c", "Conversion_Quantity__c", "Total_Price__c", "Status__c"],
  Site_Lead__c: ["Id", "Dealer__c", "CreatedDate", "Status__c", "Total_Estimated_Steel_Requirement_MT__c", "Final_Converted_Qty__c", "Contact_Person_Mobile__c"],
};
const LABELS: Record<string, string> = { Aadhar_Number__c: "Aadhar Number", PAN_Number__c: "PAN Number", Party_Bank_Name__c: "Party Bank Name", Party_Bank_Account_Number__c: "Party Bank Account Number", Bank_IFSC_Code__c: "Bank IFSC Code", Bank_MICR_Number__c: "Bank MICR Number", PAN_No__c: "PAN No" };

const window = fyWindow(new Date());
const thisMonth = (() => {
  const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
  return { year: ist.getUTCFullYear(), month: ist.getUTCMonth() + 1 };
})();
// Made-up sums: every source has this month and April of the previous financial year.
const ROWS: Record<string, Record<string, unknown>[]> = {
  Dealer_Target__c: [
    { calYear: thisMonth.year, calMonth: thisMonth.month, n: 1, qty: 100 },
    { calYear: window.current - 1, calMonth: 4, n: 1, qty: 90 },
  ],
  Order: [
    { calYear: thisMonth.year, calMonth: thisMonth.month, n: 2, qty: 85, amt: 4250000 },
    { calYear: window.current - 1, calMonth: 4, n: 1, qty: 60, amt: 3000000 },
  ],
  Invoice__c: [
    { calYear: thisMonth.year, calMonth: thisMonth.month, n: 3, qty: 80, amt: 4000000 },
    { calYear: window.current - 1, calMonth: 4, n: 2, qty: 50, amt: 2500000 },
  ],
  Secondary_Order__c: [{ calYear: thisMonth.year, calMonth: thisMonth.month, n: 4, qty: 12, convQty: 6 }],
  Site_Lead__c: [
    { calYear: thisMonth.year, calMonth: thisMonth.month, n: 3, qty: 30, convQty: 0, grp: "In Progress" },
    { calYear: thisMonth.year, calMonth: thisMonth.month, n: 1, qty: 10, convQty: 8, grp: "Converted" },
  ],
};

type Mode = { hidden?: string; failing?: string };
const soqls: string[] = [];
function salesforce(mode: Mode = {}) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const describe = (names: string[]) => json({ queryable: true, fields: names.map((name) => ({ name, label: LABELS[name] ?? name, type: "string" })) });
    const object = /\/sobjects\/(\w+)\/describe$/.exec(url.pathname)?.[1];
    if (object === "Account") return describe(ACCOUNT_FIELDS);
    if (object) return object === mode.hidden || !DESCRIBES[object] ? json([{ errorCode: "NOT_FOUND" }], 404) : describe(DESCRIBES[object]!);
    const soql = url.searchParams.get("q") ?? "";
    soqls.push(soql);
    if (soql.startsWith("SELECT Id FROM User")) return json({ totalSize: 1, done: true, records: [{ Id: OWNER }] });
    const from = /FROM (\w+)/.exec(soql)?.[1] ?? "";
    if (from !== "Account") {
      if (from === mode.failing) return json([{ errorCode: "SERVER_ERROR" }], 500);
      const records = ROWS[from] ?? [];
      return json({ totalSize: records.length, done: true, records });
    }
    const all = [
      { attributes: { type: "Account" }, Id: MINE, Name: "Fake Traders", OwnerId: OWNER, Customer_Code__c: "C-0021", Status__c: "Active", ...Object.fromEntries(KYC.map((field, index) => [field, KYC_VALUES[index]])) },
      { attributes: { type: "Account" }, Id: THEIRS, Name: "Other Fake Steel", OwnerId: "005000000000999AAA", Customer_Code__c: "C-0022", Status__c: "Active" },
      { attributes: { type: "Account" }, Id: SUB, Name: "Fake Traders Site", OwnerId: OWNER, ParentId: MINE, Customer_Code__c: "C-0023", Status__c: "Active" },
    ];
    const owned = soql.includes(`OwnerId = '${OWNER}'`) ? all.filter((row) => row.OwnerId === OWNER) : all;
    const parent = /ParentId = '(001\w+)'/.exec(soql)?.[1];
    if (parent) return json({ totalSize: 1, done: true, records: owned.filter((row) => (row as { ParentId?: string }).ParentId === parent) });
    const rows = owned;
    const byId = /\bId = '(001\w+)'/.exec(soql)?.[1];
    return json({ totalSize: rows.length, done: true, records: byId ? rows.filter((row) => row.Id === byId) : rows });
  });
}

async function as(scope: "NONE" | "OWN" | "ALL", id: number) {
  const user: AuthenticatedUser = { id, loginId: `it-${id}`, name: `Person ${id}`, email: `it-${id}@example.test`, whatsappNumber: null, signInMethod: "GOOGLE", active: true, roles: ["USER"], modules: ["APPROVAL", "TASK"], chatModes: [], salesforceScope: scope };
  state.session = { sessionId: `v1123-${id}`, user };
}
type Source = { key: string; status: string; hasQuantity: boolean; hasValue: boolean; years: { fy: number; label: string; months: ({ count: number; quantity: number | null; value: number | null; converted?: number } | null)[]; total: { count: number; quantity: number | null; value: number | null; converted?: number; convertedQuantity?: number | null }; groups?: Record<string, number> }[] };
type Body = { success: boolean; data?: { family: string; sub: string; accounts: string[]; fetchedAt: string; refresh?: { status: string }; performance: { family: string; currentFy: number; monthIndex: number; years: number[]; unit: string; sources: Source[] } }; error?: { code: string } };
async function get(id: string, family: string, fresh = false, sub = "") {
  const path = `/api/dealer-360/accounts/${id}/performance`;
  state.headers = new Headers({ [PATH_HEADER]: path, [PATH_SIGNATURE_HEADER]: (await signPath(path, process.env.SESSION_SECRET))! });
  const response = await route.GET(new Request(`http://localhost${path}?family=${family}${fresh ? "&fresh=1" : ""}${sub ? `&sub=${sub}` : ""}`), { params: Promise.resolve({ id }) });
  return { status: response.status, body: (await response.json()) as Body };
}
const sourceOf = (body: Body, key: string) => body.data!.performance.sources.find((source) => source.key === key)!;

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
  vi.stubGlobal("fetch", salesforce());
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await getDbPool().query("UPDATE ai_salesforce_connection SET status = 'DISCONNECTED', access_token_enc = NULL, refresh_token_enc = NULL, instance_url = NULL WHERE id = 1");
});

describe("a source Salesforce hides or that fails (run first: a failed describe isn't cached)", () => {
  it("Invoice__c hidden: Actual NOT_READABLE (no invoice query), targets still answer; 200", async () => {
    vi.stubGlobal("fetch", salesforce({ hidden: "Invoice__c" }));
    await as("ALL", all);
    const { status, body } = await get(MINE, "sales");
    expect(status).toBe(200);
    expect(sourceOf(body, "invoices").status).toBe("NOT_READABLE");
    expect(sourceOf(body, "targets").status).toBe("OK");
    expect(soqls.some((soql) => soql.includes("FROM Invoice__c"))).toBe(false);
    expect(soqls.some((soql) => soql.includes("FROM Order"))).toBe(false); // v1.126.0: dispatch is never read
  });

  it("the Site Lead query failing: leads UNAVAILABLE, secondary orders still answer; 200", async () => {
    vi.stubGlobal("fetch", salesforce({ failing: "Site_Lead__c" }));
    await as("ALL", all);
    const { status, body } = await get(MINE, "sss");
    expect(status).toBe(200);
    expect(sourceOf(body, "leads").status).toBe("UNAVAILABLE");
    expect(sourceOf(body, "secondary").status).toBe("OK");
  });
});

describe("the performance API, called directly", () => {
  it("NONE scope: 403 and Salesforce is never asked", async () => {
    await as("NONE", none);
    expect((await get(MINE, "sales")).status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("a family other than sales / sss: 400, nothing read", async () => {
    await as("ALL", all);
    expect((await get(MINE, "kyc")).status).toBe(400);
    expect(soqls.length).toBe(0);
  });

  it("ALL, family=sales: Target and Actual, one aggregate query each, mapped into five financial years and their months", async () => {
    await as("ALL", all);
    const { status, body } = await get(MINE, "sales");
    expect(status).toBe(200);
    const performance = body.data!.performance;
    expect(performance.family).toBe("sales");
    expect(performance.currentFy).toBe(window.current);
    expect(performance.monthIndex).toBe(window.monthIndex);
    expect(performance.unit).toBe("MT");
    expect(performance.years).toEqual([window.current, window.current - 1]);
    expect(performance.sources.map((source) => source.key)).toEqual(["targets", "invoices"]);
    expect(body.data!.sub).toBe("self");
    expect(body.data!.accounts).toEqual([MINE]);
    const invoices = sourceOf(body, "invoices");
    expect(invoices.years).toHaveLength(5);
    expect(invoices.hasValue).toBe(false);
    expect(invoices.years[0]!.total).toEqual({ count: 3, quantity: 80, value: null });
    expect(invoices.years[0]!.months[window.monthIndex]).toEqual({ count: 3, quantity: 80, value: null });
    expect(invoices.years[0]!.months.slice(window.monthIndex + 1).every((month) => month === null)).toBe(true);
    expect(invoices.years[1]!.months[0]).toEqual({ count: 2, quantity: 50, value: null });
    expect(sourceOf(body, "targets").years[0]!.total.quantity).toBe(100);
    expect(sourceOf(body, "targets").hasValue).toBe(false);
    // The merged Yearly tab reads both families: four aggregate queries, none for Order.
    const performanceSoqls = soqls.filter((soql) => soql.includes("calYear"));
    expect(performanceSoqls.map((soql) => /FROM (\w+)/.exec(soql)![1]).sort()).toEqual(["Dealer_Target__c", "Invoice__c", "Secondary_Order__c", "Site_Lead__c"]);
    for (const soql of performanceSoqls) {
      expect(soql).toContain("WITH USER_MODE GROUP BY CALENDAR_YEAR(");
      expect(soql).toContain(`IN ('${MINE}')`);
      expect(soql).not.toContain("OwnerId");
      expect(soql).not.toContain("amt");
    }
    const invoice = performanceSoqls.find((soql) => soql.includes("FROM Invoice__c"))!;
    expect(invoice).toContain("Status__c NOT IN ('Canceled')");
    expect(invoice).toContain(`Dealer_TargetInvoice__r.Dealer__c IN ('${MINE}')`);
    expect(invoice).toContain("SUM(Total_Quantity__c) qty");
    // The Overview's chart and history aren't read for a performance view.
    expect(soqls.some((soql) => soql.includes("AccountHistory"))).toBe(false);
  });

  it("ALL, family=sss: secondary orders by Dealer / Distributor, site leads counted by status and converted", async () => {
    await as("ALL", all);
    const { body } = await get(MINE, "sss");
    const secondary = soqls.find((soql) => soql.includes("FROM Secondary_Order__c"))!;
    expect(secondary).toContain(`Dealer_Distributor__c IN ('${MINE}')`);
    expect(secondary).toContain("SUM(Conversion_Quantity__c) convQty");
    expect(secondary).not.toContain("Converted_Dealer_Distributor__c");
    expect(soqls.find((soql) => soql.includes("FROM Site_Lead__c"))).toContain("convertTimezone(CreatedDate)");
    const leads = sourceOf(body, "leads").years[0]!;
    expect(leads.total).toEqual({ count: 4, quantity: 40, value: null, converted: 1, convertedQuantity: 8 });
    expect(leads.groups).toEqual({ "In Progress": 3, Converted: 1 });
    expect(sourceOf(body, "secondary").years[0]!.total).toMatchObject({ count: 4, quantity: 12, value: null, convertedQuantity: 6 });
  });

  it("OWN: every performance query names the owner through its lookup; someone else's account is 404 with no performance query", async () => {
    await as("OWN", own);
    expect((await get(MINE, "sales")).status).toBe(200);
    expect(soqls.find((soql) => soql.includes("FROM Dealer_Target__c"))).toContain(`Dealer__r.OwnerId = '${OWNER}'`);
    expect(soqls.find((soql) => soql.includes("FROM Invoice__c"))).toContain(`Dealer_TargetInvoice__r.Dealer__r.OwnerId = '${OWNER}'`);
    expect(soqls.find((soql) => soql.includes("FROM Account WHERE ParentId"))).toContain(`OwnerId = '${OWNER}'`);
    soqls.length = 0;
    expect((await get(THEIRS, "sss")).status).toBe(404);
    expect(soqls.some((soql) => /FROM (Secondary_Order__c|Site_Lead__c)/.test(soql))).toBe(false);
  });

  it("no KYC field in any query, no KYC label or value in the answer", async () => {
    await as("ALL", all);
    const sales = await get(MINE, "sales");
    const sss = await get(MINE, "sss");
    for (const soql of soqls) for (const name of [...KYC, "Password__c", "PAN_No__c", "GST_No__c", "Contact_Person_Mobile__c"]) expect(soql).not.toContain(name);
    const text = JSON.stringify([sales.body, sss.body]);
    for (const value of [...KYC, ...KYC_VALUES, ...Object.values(LABELS)]) expect(text).not.toContain(value);
  });

  it("cached: asking twice reads Salesforce once; the opening is audited with the view", async () => {
    await as("ALL", all);
    await get(MINE, "sales");
    const first = soqls.length;
    await get(MINE, "sales");
    expect(soqls.length).toBe(first);
    const [rows] = await getDbPool().query("SELECT metadata_json AS metadata FROM audit_logs WHERE actor_user_id = ? AND action = 'DEALER360_ACCOUNT_VIEWED' ORDER BY id DESC LIMIT 1", [all]);
    expect(JSON.stringify((rows as { metadata: unknown }[])[0]?.metadata)).toContain("yearly");
  });

  it("sub=all: the account and its sub-account in ONE IN list (each once); sub=<sub-account>: only it; an unknown sub is Self", async () => {
    await as("ALL", all);
    const allBody = (await get(MINE, "sales", false, "all")).body;
    expect(allBody.data!.sub).toBe("all");
    expect(allBody.data!.accounts).toEqual([MINE, SUB]);
    expect(soqls.find((soql) => soql.includes("FROM Dealer_Target__c"))).toContain(`Dealer__c IN ('${MINE}', '${SUB}')`);
    soqls.length = 0;
    const one = (await get(MINE, "sss", false, SUB)).body;
    expect(one.data!.accounts).toEqual([SUB]);
    expect(soqls.find((soql) => soql.includes("FROM Secondary_Order__c"))).toContain(`Dealer_Distributor__c IN ('${SUB}')`);
    const unknown = (await get(MINE, "sss", false, THEIRS)).body;
    expect(unknown.data!.sub).toBe("self");
    expect(unknown.data!.accounts).toEqual([MINE]);
  });

  it("Refresh (fresh=1) reads every source again; a second Refresh within 5 s answers from the copy (COOLDOWN)", async () => {
    await as("ALL", all);
    await get(MINE, "sss");
    const first = soqls.length;
    const refreshed = await get(MINE, "sss", true);
    expect(refreshed.body.data!.refresh?.status).toBe("REFRESHED");
    const again = soqls.slice(first);
    expect(again.some((soql) => soql.includes("FROM Secondary_Order__c"))).toBe(true);
    expect(again.some((soql) => soql.includes("FROM Site_Lead__c"))).toBe(true);
    const after = soqls.length;
    const cooling = await get(MINE, "sss", true);
    expect(cooling.body.data!.refresh?.status).toBe("COOLDOWN");
    expect(soqls.length).toBe(after);
  });
});
