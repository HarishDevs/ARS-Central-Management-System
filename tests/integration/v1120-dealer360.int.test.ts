import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { NextRequest } from "next/server";
import { getDbPool } from "@/lib/db/client";
import { encryptSecret } from "@/lib/security/encryption";
import { PATH_HEADER, PATH_SIGNATURE_HEADER, signPath } from "@/lib/security/path-signature";
import type { AuthenticatedUser } from "@/types/auth";
import { createUser } from "./helpers";

// v1.120.0 (D-707..D-713): Dealer 360 on the server, against real MySQL
// (sessions, page access, the per-minute limit, the audit log) with Salesforce
// mocked (global fetch). Calls the API route handlers directly (D-432 §4.1):
//  - NONE scope = 403 on both routes; OWN adds OwnerId = the matched
//    Salesforce user; ALL doesn't; an account someone else owns is 404 for OWN;
//  - Customer KYC is never in a built SOQL or a response, even though the
//    mocked describe lists the fields and the mocked record carries values;
//  - not connected = 503 with a friendly message; nothing is written to the
//    database but the audit row of an account view.
// Fake data only.
const state = vi.hoisted(() => ({ session: null as null | { sessionId: string; user: unknown }, headers: new Headers() }));
vi.mock("@/server/auth/session", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/server/auth/session")>()), getCurrentSession: async () => state.session }));
vi.mock("next/headers", () => ({ headers: async () => state.headers, cookies: async () => ({ get: () => undefined }) }));

const listRoute = await import("@/app/api/dealer-360/accounts/route");
const detailRoute = await import("@/app/api/dealer-360/accounts/[id]/route");
const { clearDealer360CacheForTests } = await import("@/server/salesforce/dealer360");

const OWNER = "005000000000777AAA";
const MINE = "001000000000001AAA";
const THEIRS = "001000000000002AAA";
const KYC = ["Aadhar_Number__c", "PAN_Number__c", "Party_Bank_Name__c", "Party_Bank_Account_Number__c", "Bank_IFSC_Code__c", "Bank_MICR_Number__c"];
const KYC_VALUES = ["999988887777", "FAKEP1234Q", "Fake Bank", "000011112222", "FAKE0001234", "000111222"];
const DESCRIBE = ["Id", "Name", "OwnerId", "Customer_Code__c", "Customer_category__c", "Status__c", "Region__c", "City__c", "Employee__c", "ParentId", "Email__c", "Phone", "Current_Year_Target__c", "Password__c", ...KYC];
const LABELS: Record<string, string> = { Aadhar_Number__c: "Aadhar Number", PAN_Number__c: "PAN Number", Party_Bank_Name__c: "Party Bank Name", Party_Bank_Account_Number__c: "Party Bank Account Number", Bank_IFSC_Code__c: "Bank IFSC Code", Bank_MICR_Number__c: "Bank MICR Number", Password__c: "Password" };
const TYPES: Record<string, string> = { Region__c: "reference", City__c: "reference", Employee__c: "reference", ParentId: "reference", OwnerId: "reference" };
const record = (id: string, name: string, owner: string) => ({
  attributes: { type: "Account" },
  Id: id,
  Name: name,
  OwnerId: owner,
  Customer_Code__c: `C-${id.slice(-4)}`,
  Customer_category__c: "Gold",
  Status__c: "Active",
  Region__c: "a0R000000000001",
  Region__r: { Name: "South" },
  City__c: "a0C000000000001",
  City__r: { Name: "Fake City" },
  Employee__r: { Name: "Fake Executive" },
  Email__c: "dealer@example.test",
  Phone: "+91 00000 00000",
  Current_Year_Target__c: 1200,
  // What a careless Salesforce answer might carry: must never come back out.
  ...Object.fromEntries(KYC.map((name, index) => [name, KYC_VALUES[index]])),
});

const soqls: string[] = [];
function salesforce() {
  return vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    if (url.pathname.endsWith("/sobjects/Account/describe")) return json({ queryable: true, fields: DESCRIBE.map((name) => ({ name, label: LABELS[name] ?? name, type: TYPES[name] ?? "string" })) });
    const soql = url.searchParams.get("q") ?? "";
    soqls.push(soql);
    if (soql.startsWith("SELECT Id FROM User")) return json({ totalSize: 1, done: true, records: [{ Id: OWNER }] });
    const own = soql.includes(`OwnerId = '${OWNER}'`);
    const all = [record(MINE, "Fake Traders", OWNER), record(THEIRS, "Other Fake Steel", "005000000000999AAA")];
    const rows = own ? all.filter((row) => row.OwnerId === OWNER) : all;
    if (soql.startsWith("SELECT COUNT()")) return json({ totalSize: rows.length, done: true, records: [] });
    const byId = /Id = '(001\w+)'/.exec(soql)?.[1];
    return json({ totalSize: rows.length, done: true, records: byId ? rows.filter((row) => row.Id === byId) : rows });
  });
}

async function as(scope: "NONE" | "OWN" | "ALL", id: number, roles: AuthenticatedUser["roles"] = ["USER"]) {
  const user: AuthenticatedUser = { id, loginId: `it-${id}`, name: `Person ${id}`, email: `it-${id}@example.test`, whatsappNumber: null, signInMethod: "GOOGLE", active: true, roles, modules: ["APPROVAL", "TASK"], chatModes: [], salesforceScope: scope };
  state.session = { sessionId: `v1120-${id}`, user };
}
async function at(path: string) {
  state.headers = new Headers({ [PATH_HEADER]: path, [PATH_SIGNATURE_HEADER]: (await signPath(path, process.env.SESSION_SECRET))! });
}
async function list(query = "") {
  await at("/api/dealer-360/accounts");
  const response = await listRoute.GET(new NextRequest(`http://localhost/api/dealer-360/accounts${query}`));
  return { status: response.status, body: (await response.json()) as { success: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } }, text: "" };
}
async function detail(id: string) {
  await at(`/api/dealer-360/accounts/${id}`);
  const response = await detailRoute.GET(new Request(`http://localhost/api/dealer-360/accounts/${id}`), { params: Promise.resolve({ id }) });
  return { status: response.status, body: (await response.json()) as { success: boolean; data?: { name: string; salesforceUrl: string | null; sections: { key: string; fields: { name: string; label: string; value: unknown }[] }[] }; error?: { code: string } } };
}

let none: number, own: number, all: number, superId: number;
beforeAll(async () => {
  none = await createUser();
  own = await createUser();
  all = await createUser();
  superId = await createUser({ roles: ["USER", "IT_ADMIN", "SUPER_ADMIN"] });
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

describe("Dealer 360 permissions, called directly", () => {
  it("NONE scope: 403 on the list and on an account, and Salesforce is never asked", async () => {
    await as("NONE", none);
    expect((await list()).status).toBe(403);
    expect((await detail(MINE)).status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("no session: 403", async () => {
    state.session = null;
    expect((await list()).status).toBe(403);
  });

  it("OWN scope adds the owner filter (the person's Salesforce user by email) and sees only their accounts", async () => {
    await as("OWN", own);
    const result = await list();
    expect(result.status).toBe(200);
    expect(soqls[0]).toContain(`Email = 'it-${own}@example.test'`);
    const accountSoqls = soqls.filter((soql) => soql.includes("FROM Account"));
    expect(accountSoqls.length).toBeGreaterThan(0);
    for (const soql of accountSoqls) {
      expect(soql).toContain(`OwnerId = '${OWNER}'`);
      expect(soql).toContain("WITH USER_MODE");
    }
    const rows = result.body.data!.rows as { id: string }[];
    expect(rows.map((row) => row.id)).toEqual([MINE]);
    expect(result.body.data!.scope).toBe("OWN");
  });

  it("OWN scope: an account someone else owns is not found (never 'not yours')", async () => {
    await as("OWN", own);
    const result = await detail(THEIRS);
    expect(result.status).toBe(404);
    expect((await detail(MINE)).status).toBe(200);
  });

  it("ALL scope adds no owner filter; the Super Admin is ALL whatever their setting", async () => {
    await as("ALL", all);
    const result = await list("?q=Fake&status=Active&region=South");
    expect(result.status).toBe(200);
    expect((result.body.data!.rows as unknown[]).length).toBe(2);
    for (const soql of soqls) expect(soql).not.toContain("OwnerId");
    soqls.length = 0;
    clearDealer360CacheForTests();
    await as("NONE", superId, ["USER", "IT_ADMIN", "SUPER_ADMIN"]);
    expect((await list()).status).toBe(200);
    for (const soql of soqls) expect(soql).not.toContain("OwnerId");
  });

  it("filters and search are escaped literals, never SOQL from the person", async () => {
    await as("ALL", all);
    await list(`?q=${encodeURIComponent("x' OR Name != '")}&category=${encodeURIComponent("Gold' OR Id != '")}`);
    const soql = soqls.find((item) => item.startsWith("SELECT Id, Name"))!;
    expect(soql).toContain("Name LIKE '%x\\' OR Name != \\'%'");
    expect(soql).toContain("Customer_category__c = 'Gold\\' OR Id != \\''");
  });
});

describe("Customer KYC never leaves Salesforce", () => {
  it("no KYC field is in any built SOQL, nor any KYC label or value in the answers", async () => {
    await as("ALL", all);
    const listed = await list();
    const opened = await detail(MINE);
    expect(opened.status).toBe(200);
    for (const soql of soqls) for (const name of [...KYC, "Password__c"]) expect(soql).not.toContain(name);
    const text = JSON.stringify([listed.body, opened.body]);
    for (const value of [...KYC, ...KYC_VALUES, ...Object.values(LABELS), "Password__c"]) expect(text).not.toContain(value);
  });

  it("the account shows Contact (Email, Phone), lookups as names, and an Open in Salesforce link", async () => {
    await as("ALL", all);
    const { body } = await detail(MINE);
    expect(body.data!.name).toBe("Fake Traders");
    expect(body.data!.salesforceUrl).toBe(`https://fake-org.lightning.force.com/lightning/r/Account/${MINE}/view`);
    const contact = body.data!.sections.find((section) => section.key === "contact")!;
    expect(contact.fields.map((field) => field.label)).toEqual(["Email", "Phone"]);
    const fields = body.data!.sections.flatMap((section) => section.fields);
    expect(fields.find((field) => field.name === "Region__c")!.value).toBe("South");
    // Fields the connected user can't read (not in the describe) are skipped, not shown empty.
    expect(fields.some((field) => field.name === "Ledger_Balance__c")).toBe(false);
    expect(body.data!.sections.some((section) => section.key === "login")).toBe(false);
  });

  it("opening an account is audited with its id only, never its data", async () => {
    await as("ALL", all);
    await detail(MINE);
    const [rows] = await getDbPool().query<RowDataPacket[]>("SELECT entity_type, entity_id, metadata_json FROM audit_logs WHERE actor_user_id = ? AND action = 'DEALER360_ACCOUNT_VIEWED' ORDER BY id DESC LIMIT 1", [all]);
    expect(rows[0]).toMatchObject({ entity_type: "SALESFORCE_ACCOUNT", entity_id: MINE });
    expect(String(rows[0]!.metadata_json)).not.toContain("Fake Traders");
  });
});

describe("Salesforce unavailable, limits and caching", () => {
  it("not connected: 503 with a friendly message; Salesforce isn't called", async () => {
    await getDbPool().query("UPDATE ai_salesforce_connection SET status = 'DISCONNECTED' WHERE id = 1");
    try {
      await as("ALL", all);
      const result = await list();
      expect(result.status).toBe(503);
      expect(result.body.error).toMatchObject({ code: "NOT_CONNECTED" });
      expect(result.body.error!.message).toContain("Salesforce isn't connected");
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      await getDbPool().query("UPDATE ai_salesforce_connection SET status = 'CONNECTED' WHERE id = 1");
    }
  });

  it("a Salesforce outage is a 503 with plain words, not an error page", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 500 })));
    await as("ALL", all);
    const result = await list("?q=outage");
    expect(result.status).toBe(503);
    expect(result.body.error!.message).toMatch(/Salesforce can't be read just now/);
  });

  it("answers are cached for a few minutes: the same page twice asks Salesforce once", async () => {
    await as("ALL", all);
    await list("?q=cache");
    const first = soqls.length;
    await list("?q=cache");
    expect(soqls.length).toBe(first);
  });

  it("more than 30 Salesforce-backed requests a minute from one person: 429", async () => {
    const busy = await createUser();
    await as("ALL", busy);
    let last = 0;
    for (let index = 0; index < 31; index += 1) last = (await list(`?page=1&q=r${index % 2}`)).status;
    expect(last).toBe(429);
  });
});
