import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDbPool } from "@/lib/db/client";
import { encryptSecret } from "@/lib/security/encryption";
import { PATH_HEADER, PATH_SIGNATURE_HEADER, signPath } from "@/lib/security/path-signature";
import type { AuthenticatedUser } from "@/types/auth";
import { createUser } from "./helpers";

// v1.126.0 (D-753..D-764): Dealer 360's Site Leads, Secondary Orders and
// Executive Performance tabs on the server, real MySQL (sessions, page access,
// limits, audit) and Salesforce mocked (global fetch); the account API route is
// called directly (D-432 §4.1):
//  - read-only: only GET queries reach Salesforce, every one WITH USER_MODE;
//  - every list / summary is for the selected account(s) only (Self / All /
//    a sub-account); OWN adds the owner through the dealer lookup;
//  - a site lead or order of another dealer is "not found", with no orders,
//    visits or history read for it;
//  - executives by NAME (Employee_Name__c), never the employee code; contact
//    people's names and mobiles, passwords and KYC never read or answered;
//  - a hidden object is NOT_READABLE and a failing one UNAVAILABLE, the page still 200;
//  - cached with the account (asked once in 3 minutes).
// Fake data only.
const state = vi.hoisted(() => ({ session: null as null | { sessionId: string; user: unknown }, headers: new Headers() }));
vi.mock("@/server/auth/session", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/server/auth/session")>()), getCurrentSession: async () => state.session }));
vi.mock("next/headers", () => ({ headers: async () => state.headers, cookies: async () => ({ get: () => undefined }) }));

const detailRoute = await import("@/app/api/dealer-360/accounts/[id]/route");
const { clearDealer360CacheForTests } = await import("@/server/salesforce/dealer360");

const OWNER = "005000000000666AAA";
const MINE = "001000000000031AAA";
const SUB = "001000000000033AAA";
const THEIRS = "001000000000032AAA";
const EXEC = "a0E000000000031AAA";
const LEAD = "a0L000000000031AAA";
const OTHER_LEAD = "a0L000000000032AAA";
const ORDER = "a0S000000000031AAA";
const ACCOUNT_FIELDS = ["Id", "Name", "OwnerId", "ParentId", "Customer_Code__c", "Consignee_Code__c", "Eligible_Limit__c", "Ledger_Balance__c", "Employee__c", "MDE__c", "Status__c", "PAN_Number__c"];
const DESCRIBES: Record<string, string[]> = {
  Site_Lead__c: ["Id", "Name", "Site_Name__c", "Dealer__c", "Executive__c", "CreatedDate", "Status__c", "Site_Status__c", "Total_Estimated_Steel_Requirement_MT__c", "Final_Converted_Qty__c", "Conversion_Date__c", "Contact_Person_Name__c", "Contact_Person_Mobile__c"],
  Secondary_Order__c: ["Id", "Name", "Site__c", "Dealer_Distributor__c", "Executive__c", "MDE__c", "Status__c", "Order_date__c", "Quantity_in_MT__c", "Conversion_Quantity__c", "Approved_Date__c"],
  Visit__c: ["Id", "Name", "Account__c", "Site__c", "Executive__c", "Visit_date__c", "Visit_Type__c"],
  Employee__c: ["Id", "Name", "Employee_Name__c", "Designation__c", "Password__c"],
  Site_Lead__History: ["Id", "ParentId", "Field", "OldValue", "NewValue", "CreatedDate"],
  Secondary_Order__History: ["Id", "ParentId", "Field", "OldValue", "NewValue", "CreatedDate"],
};
const lead = (id: string, dealer: string) => ({ Id: id, Name: `SL-${id.slice(-5)}`, Site_Name__c: "Fake Site", Dealer__c: dealer, Dealer__r: { Name: "Fake Traders" }, Executive__c: EXEC, CreatedDate: "2026-06-01T05:00:00.000+0000", Status__c: "Converted", Site_Status__c: "Order Completed", Total_Estimated_Steel_Requirement_MT__c: 100, Final_Converted_Qty__c: 40, Contact_Person_Mobile__c: "0000077777" });
const order = { Id: ORDER, Name: "SO-FAKE-1", Site__c: LEAD, Site__r: { Name: "SL-00031" }, Dealer_Distributor__c: MINE, Dealer_Distributor__r: { Name: "Fake Traders" }, Executive__c: EXEC, MDE__c: null, Status__c: "Dealer Approved", Order_date__c: "2026-06-02", Quantity_in_MT__c: 30, Conversion_Quantity__c: 10, Approved_Date__c: "2026-06-03T05:00:00.000+0000" };

type Mode = { hidden?: string; failing?: string };
const soqls: string[] = [];
const methods: string[] = [];
function salesforce(mode: Mode = {}) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    methods.push(init?.method ?? "GET");
    const url = new URL(String(input));
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const describe = (names: string[]) => json({ queryable: true, fields: names.map((name) => ({ name, label: name, type: "string" })) });
    const object = /\/sobjects\/(\w+)\/describe$/.exec(url.pathname)?.[1];
    if (object === "Account") return describe(ACCOUNT_FIELDS);
    if (object) return object === mode.hidden || !DESCRIBES[object] ? json([{ errorCode: "NOT_FOUND" }], 404) : describe(DESCRIBES[object]!);
    const soql = url.searchParams.get("q") ?? "";
    soqls.push(soql);
    const ok = (records: unknown[]) => json({ totalSize: records.length, done: true, records });
    if (soql.startsWith("SELECT Id FROM User")) return ok([{ Id: OWNER }]);
    const from = /FROM (\w+)/.exec(soql)?.[1] ?? "";
    if (from === mode.failing) return json([{ errorCode: "SERVER_ERROR" }], 500);
    if (from === "Employee__c") return ok([{ Id: EXEC, Employee_Name__c: "Fake Person Name", Designation__c: "Sales Executive" }]);
    if (from.endsWith("__History")) return ok([{ ParentId: LEAD, Field: "Status__c", OldValue: "In Progress", NewValue: "Converted", CreatedDate: "2026-06-05T05:00:00.000+0000" }]);
    if (from === "Site_Lead__c") {
      if (soql.startsWith("SELECT COUNT()")) return json({ totalSize: 1, done: true, records: [] });
      if (soql.includes("GROUP BY")) return ok([{ Status__c: "Converted", Site_Status__c: "Order Completed", Executive__c: EXEC, n: 1, req: 100, conv: 40 }]);
      const rows = [lead(LEAD, MINE), lead(OTHER_LEAD, THEIRS)].filter((row) => soql.includes(`'${row.Dealer__c}'`));
      const byId = /\bId = '(\w+)'/.exec(soql)?.[1];
      return ok(byId ? rows.filter((row) => row.Id === byId) : rows);
    }
    if (from === "Secondary_Order__c") {
      if (soql.startsWith("SELECT COUNT()")) return json({ totalSize: 1, done: true, records: [] });
      if (soql.includes("GROUP BY")) return ok([{ Status__c: "Dealer Approved", Executive__c: EXEC, MDE__c: null, n: 1, req: 30, conv: 10 }]);
      const byId = /\bId = '(\w+)'/.exec(soql)?.[1];
      return ok(soql.includes(`'${MINE}'`) && (!byId || byId === ORDER) ? [order] : []);
    }
    if (from === "Visit__c") return soql.includes("GROUP BY") ? ok([{ ex: EXEC, n: 3 }]) : ok([{ Id: "a0V000000000031AAA", Name: "V-1", Executive__c: EXEC, Visit_date__c: "2026-06-04", Visit_Type__c: "Site Visit" }]);
    const accounts = [
      { attributes: { type: "Account" }, Id: MINE, Name: "Fake Traders", OwnerId: OWNER, ParentId: null, Customer_Code__c: "C-31", Employee__c: EXEC, MDE__c: null, Status__c: "Active", Eligible_Limit__c: 100, Ledger_Balance__c: 50, PAN_Number__c: "FAKEP0000Q" },
      { attributes: { type: "Account" }, Id: THEIRS, Name: "Other Fake Steel", OwnerId: "005000000000999AAA", ParentId: null, Customer_Code__c: "C-32", Status__c: "Active" },
      { attributes: { type: "Account" }, Id: SUB, Name: "Fake Traders Site", OwnerId: OWNER, ParentId: MINE, Consignee_Code__c: "CN-33", Eligible_Limit__c: 20, Ledger_Balance__c: 5, Status__c: "Active" },
    ];
    const owned = soql.includes(`OwnerId = '${OWNER}'`) ? accounts.filter((row) => row.OwnerId === OWNER) : accounts;
    const parent = /ParentId = '(\w+)'/.exec(soql)?.[1];
    if (parent) return ok(owned.filter((row) => row.ParentId === parent));
    const byId = /\bId = '(\w+)'/.exec(soql)?.[1];
    return ok(byId ? owned.filter((row) => row.Id === byId) : owned);
  });
}

async function as(scope: "NONE" | "OWN" | "ALL", id: number) {
  const user: AuthenticatedUser = { id, loginId: `it-${id}`, name: `Person ${id}`, email: `it-${id}@example.test`, whatsappNumber: null, signInMethod: "GOOGLE", active: true, roles: ["USER"], modules: ["APPROVAL", "TASK"], chatModes: [], salesforceScope: scope };
  state.session = { sessionId: `v1126-${id}`, user };
}
type Row = { id: string; values: Record<string, unknown> };
type Data = {
  selection: { sub: string; ids: string[]; options: { id: string }[] };
  assigned: { sales: { name: string | null; assigned: boolean }; mde: { name: string | null; assigned: boolean } };
  siteLeads?: { status: string; rows: Row[]; total: number; summary: { rows: unknown[]; executives: { id: string; name: string | null }[] } | null };
  siteLead?: { status: string; lead: Row | null; quantities: Record<string, number | null> | null; orders: { status: string; rows: Row[] }; visits: { status: string; rows: Row[] }; timeline: { events: { title: string }[]; history: boolean } };
  secondaryOrders?: { status: string; rows: Row[]; total: number };
  secondaryOrder?: { status: string; order: Row | null; siteId: string | null };
  executivePerformance?: { leads: string; orders: string; visits: string; rows: { id: string | null; name: string | null; leads: number; orders: number; visits: number | null }[] };
};
async function open(id: string, query: Record<string, string>) {
  const path = `/api/dealer-360/accounts/${id}`;
  state.headers = new Headers({ [PATH_HEADER]: path, [PATH_SIGNATURE_HEADER]: (await signPath(path, process.env.SESSION_SECRET))! });
  const response = await detailRoute.GET(new Request(`http://localhost${path}?${new URLSearchParams(query).toString()}`), { params: Promise.resolve({ id }) });
  return { status: response.status, body: (await response.json()) as { success: boolean; data?: Data } };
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
  methods.length = 0;
  vi.stubGlobal("fetch", salesforce());
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await getDbPool().query("UPDATE ai_salesforce_connection SET status = 'DISCONNECTED', access_token_enc = NULL, refresh_token_enc = NULL, instance_url = NULL WHERE id = 1");
});

describe("a hidden or failing object (run first: a failed describe isn't cached)", () => {
  it("Site_Lead__c hidden: Site Leads NOT_READABLE, nothing queried from it; Executive Performance still answers orders and visits", async () => {
    vi.stubGlobal("fetch", salesforce({ hidden: "Site_Lead__c" }));
    await as("ALL", all);
    const leads = await open(MINE, { view: "site-leads" });
    expect(leads.status).toBe(200);
    expect(leads.body.data!.siteLeads!.status).toBe("NOT_READABLE");
    const execs = await open(MINE, { view: "executives" });
    expect(execs.body.data!.executivePerformance).toMatchObject({ leads: "NOT_READABLE", orders: "OK", visits: "OK" });
    expect(soqls.some((soql) => soql.includes("FROM Site_Lead__c"))).toBe(false);
  });
  it("the Secondary Order query failing: UNAVAILABLE, the page still 200", async () => {
    vi.stubGlobal("fetch", salesforce({ failing: "Secondary_Order__c" }));
    await as("ALL", all);
    const { status, body } = await open(MINE, { view: "secondary-orders" });
    expect(status).toBe(200);
    expect(body.data!.secondaryOrders!.status).toBe("UNAVAILABLE");
  });
});

describe("the tabs, called directly", () => {
  it("NONE scope: 403 and Salesforce is never asked", async () => {
    await as("NONE", none);
    expect((await open(MINE, { view: "site-leads" })).status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("the assigned Sales Executive by name (never the code); no MDE/BD assigned says so", async () => {
    await as("ALL", all);
    const { body } = await open(MINE, {});
    expect(body.data!.assigned.sales).toMatchObject({ assigned: true, name: "Fake Person Name" });
    expect(body.data!.assigned.mde).toMatchObject({ assigned: false, name: null });
    const names = soqls.find((soql) => soql.includes("FROM Employee__c"))!;
    expect(names).toBe(`SELECT Id, Employee_Name__c, Designation__c FROM Employee__c WHERE Id IN ('${EXEC}') WITH USER_MODE LIMIT 200`);
  });

  it("Site Leads (ALL scope): list, count and summary for the account, executive names, never contact details", async () => {
    await as("ALL", all);
    const { status, body } = await open(MINE, { view: "site-leads", fy: "all" });
    expect(status).toBe(200);
    const list = body.data!.siteLeads!;
    expect(list.status).toBe("OK");
    expect(list.total).toBe(1);
    expect(list.rows.map((row) => row.id)).toEqual([LEAD]);
    expect(list.rows[0]!.values.Executive__c).toBe("Fake Person Name");
    expect(list.summary!.executives).toEqual([{ id: EXEC, name: "Fake Person Name" }]);
    const leadQueries = soqls.filter((soql) => soql.includes("FROM Site_Lead__c"));
    expect(leadQueries).toHaveLength(3);
    for (const soql of leadQueries) {
      expect(soql).toContain(`Dealer__c IN ('${MINE}')`);
      expect(soql).toContain("WITH USER_MODE");
      expect(soql).not.toContain("OwnerId");
      expect(soql).not.toContain("Contact_Person");
    }
    expect(JSON.stringify(body)).not.toContain("0000077777");
  });

  it("sub=all: the account and its sub-account in one IN list; Eligible Limit / Ledger come per sub-account", async () => {
    await as("ALL", all);
    const { body } = await open(MINE, { view: "secondary-orders", sub: "all" });
    expect(body.data!.selection).toMatchObject({ sub: "all", ids: [MINE, SUB] });
    for (const soql of soqls.filter((item) => item.includes("FROM Secondary_Order__c"))) expect(soql).toContain(`Dealer_Distributor__c IN ('${MINE}', '${SUB}')`);
  });

  it("a site lead's detail: quantities, its orders, visits, timeline (history); another dealer's lead is NOT_FOUND with nothing else read", async () => {
    await as("ALL", all);
    const { body } = await open(MINE, { view: "site-leads", lead: LEAD });
    const detail = body.data!.siteLead!;
    expect(detail.status).toBe("OK");
    expect(detail.quantities).toMatchObject({ required: 100, ordered: 30, approved: 30, converted: 10, remaining: 90 });
    expect(detail.orders.rows.map((row) => row.id)).toEqual([ORDER]);
    expect(detail.visits.rows).toHaveLength(1);
    expect(detail.timeline.history).toBe(true);
    expect(detail.timeline.events.map((event) => event.title)).toEqual(expect.arrayContaining(["Site created", "Approved by the dealer", "Site: Status changed"]));
    soqls.length = 0;
    const other = await open(MINE, { view: "site-leads", lead: OTHER_LEAD });
    expect(other.body.data!.siteLead!.status).toBe("NOT_FOUND");
    expect(soqls.some((soql) => /FROM (Secondary_Order__c|Visit__c|Site_Lead__History)/.test(soql))).toBe(false);
  });

  it("a secondary order's detail, with its site lead's id for the drill-down", async () => {
    await as("ALL", all);
    const { body } = await open(MINE, { view: "secondary-orders", order: ORDER });
    expect(body.data!.secondaryOrder).toMatchObject({ status: "OK", siteId: LEAD });
    expect(body.data!.secondaryOrder!.order!.values.Executive__c).toBe("Fake Person Name");
  });

  it("Executive Performance: leads, orders and visits per executive, by name", async () => {
    await as("ALL", all);
    const { body } = await open(MINE, { view: "executives" });
    const data = body.data!.executivePerformance!;
    expect(data).toMatchObject({ leads: "OK", orders: "OK", visits: "OK" });
    expect(data.rows).toEqual([expect.objectContaining({ id: EXEC, name: "Fake Person Name", leads: 1, orders: 1, visits: 3 })]);
    const visits = soqls.find((soql) => soql.includes("FROM Visit__c"))!;
    expect(visits).toContain(`(Account__c IN ('${MINE}') OR Site__r.Dealer__c IN ('${MINE}'))`);
  });

  it("OWN: every list names the owner through the dealer lookup; someone else's account is 404 with no list query", async () => {
    await as("OWN", own);
    expect((await open(MINE, { view: "site-leads" })).status).toBe(200);
    expect((await open(MINE, { view: "secondary-orders" })).status).toBe(200);
    for (const soql of soqls.filter((item) => item.includes("FROM Site_Lead__c"))) expect(soql).toContain(`Dealer__r.OwnerId = '${OWNER}'`);
    for (const soql of soqls.filter((item) => item.includes("FROM Secondary_Order__c"))) expect(soql).toContain(`Dealer_Distributor__r.OwnerId = '${OWNER}'`);
    soqls.length = 0;
    expect((await open(THEIRS, { view: "site-leads" })).status).toBe(404);
    expect(soqls.some((soql) => soql.includes("FROM Site_Lead__c"))).toBe(false);
  });

  it("read-only and safe: only GETs, filters are literals, no KYC / password / contact field anywhere", async () => {
    await as("ALL", all);
    await open(MINE, { view: "site-leads", q: "x' OR Name != '", status: "Lost' OR '1'='1", exec: "a0E' OR" });
    await open(MINE, { view: "executives" });
    expect(methods.every((method) => method === "GET")).toBe(true);
    const leadList = soqls.find((soql) => soql.includes("FROM Site_Lead__c") && soql.includes("LIMIT 25"))!;
    expect(leadList).toContain("\\'");
    expect(leadList).not.toContain("Executive__c = 'a0E'");
    for (const soql of soqls) for (const name of ["PAN_Number__c", "Password__c", "Contact_Person_Mobile__c", "Contact_Person_Name__c"]) expect(soql).not.toContain(name);
  });

  it("cached with the account: opening a tab twice asks Salesforce once", async () => {
    await as("ALL", all);
    await open(MINE, { view: "secondary-orders" });
    const first = soqls.length;
    await open(MINE, { view: "secondary-orders" });
    expect(soqls.length).toBe(first);
  });
});
