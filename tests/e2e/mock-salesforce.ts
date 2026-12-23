import http from "node:http";
import { ALL_DETAIL_FIELDS, KYC_FIELDS } from "../../server/salesforce/dealer360-config";

// v1.120.0 (D-707..D-713): a local stand-in for Salesforce's REST API for the
// Dealer 360 end-to-end tests (the e2e database points the Salesforce
// connection's instance address here). Made-up sample dealers only, never
// real records. It answers Account's describe, the User match by email, and
// the Account queries Dealer 360 builds (list, count, filter choices, one
// account), reading only the few clauses Dealer 360 writes. Every record
// carries fake KYC values on purpose: the app must never show them.
// GET /soqls lists the queries received (POST /soqls/reset clears them).
export const MOCK_SALESFORCE_PORT = Number(process.env.E2E_SF_MOCK_PORT ?? Number(process.env.E2E_MOCK_PORT ?? 4011) + 1);
export const E2E_SF_OWNER = "005E2E000000001AAA"; // E2E_REQ's Salesforce user
export const E2E_SF_OWNER_EMAIL = "e2e_req@example.test";
const OTHER_OWNER = "005E2E000000002AAA";
const REGIONS = ["North", "South", "East", "West"];
const CATEGORIES = ["Gold", "Silver", "Platinum"];
const CITIES = ["Sample City", "Demo Town", "Example Nagar", "Testpur"];

export const accountId = (n: number) => `001E2E${String(n).padStart(9, "0")}AAA`;

function dealer(n: number): Record<string, unknown> {
  const region = REGIONS[n % REGIONS.length]!;
  const city = CITIES[n % CITIES.length]!;
  return {
    attributes: { type: "Account" },
    Id: accountId(n),
    OwnerId: n <= 5 ? E2E_SF_OWNER : OTHER_OWNER,
    Name: `Demo Dealer ${String(n).padStart(2, "0")}`,
    Customer_Code__c: `DEMO${String(1000 + n)}`,
    Account_Type__c: "1",
    Customer_category__c: CATEGORIES[n % CATEGORIES.length],
    Status__c: n % 7 === 0 ? "Inactive" : "Active",
    ParentId: n > 1 ? accountId(1) : null,
    Parent: n > 1 ? { Name: "Demo Dealer 01" } : null,
    Contact_Name__c: `Sample Contact ${n}`,
    Customer_Credit_Risk__c: "Green",
    No_of_Years_with_ARS__c: 3 + (n % 5),
    SED__c: "0",
    Last_Visit_Detail__c: "a0V000000000001",
    Last_Visit_Detail__r: { Name: `V-DEMO-${n}` },
    Current_Year_Target__c: 1200 + n,
    Current_Year_Actual__c: 900 + n,
    Current_Year_Avg_Monthly_Sales__c: 75.5,
    Previous_Year_Target__c: 1100,
    Previous_Year_Actual__c: 1000,
    Previous_Year_Avg_Monthly_Sales__c: 83.25,
    Year_to_Year_Growth__c: 12.5,
    Current_Month_SSS__c: 40,
    Previous_Month_SSS__c: 38,
    Credit_Limit__c: 2500000,
    Eligibility_Limit__c: 2000000,
    Eligible_Limit__c: 1800000,
    Ledger_Balance__c: 125000,
    Previous_day_Ledger_balance__c: 120000,
    Security_Deposit__c: 50000,
    Payment_Due_Date__c: "2026-12-31",
    ARS_Share__c: 60,
    Other_Business_Share__c: 40,
    Overall_Business_Experience__c: 12,
    Overall_Potential__c: 300,
    Loading_Capacity__c: 25,
    Dealing_Brands_in_TMT__c: "Sample Brand A; Sample Brand B",
    Other_Business__c: "Cement and paints (sample)",
    // v1.122.0: dealer 6 has no location (no map on its Overview).
    Location__Latitude__s: n === 6 ? null : 12.9,
    Location__Longitude__s: n === 6 ? null : 77.5,
    Warehouse_Location__Latitude__s: null,
    Warehouse_Location__Longitude__s: null,
    Geo_Location_Address__c: "1 Sample Road, Sample City",
    Pending_Order_Amount__c: 150000,
    DO_Invoice_Order_Amount__c: 90000,
    Non_Invoiced_DO_Final_Order_Amount__c: 60000,
    Non_Expired_CO_Total__c: 0,
    Email__c: `dealer${n}@example.test`,
    Phone: "+91 00000 0000" + (n % 10),
    Employee__c: "a0E000000000001",
    Employee__r: { Name: "Sample Executive" },
    Employee_Code__c: "EMP-DEMO-1",
    MDE__c: "a0E000000000002",
    MDE__r: { Name: "Sample MDE" },
    Username__c: `demo.dealer${n}`,
    Login_Status__c: "Active",
    Is_First_Login__c: false,
    Last_Login__c: "2026-12-20T05:30:00.000+0000",
    DMS_Last_Login_Date__c: null,
    Last_Authorized_Date__c: null,
    Address_Line_1__c: `${n} Sample Street`,
    Address_Line_2__c: "Demo Layout",
    Address_Line_3__c: null,
    Address_Line_4__c: null,
    City__c: "a0C000000000001",
    City__r: { Name: city },
    District__c: "a0D000000000001",
    District__r: { Name: "Sample District" },
    Region__c: "a0R000000000001",
    Region__r: { Name: region },
    State__c: "KA",
    State_Code__c: "KA",
    Pincode__c: "560000",
    Country__c: "INDIA",
    STD_Code__c: 80,
    Billing_Address__c: null,
    Billing_Address__r: null,
    Shipping_Address__c: null,
    Shipping_Address__r: null,
    Last_Delivery_Address__c: "a0A000000000001",
    Last_Delivery_Address__r: { Name: "ADDR-DEMO-1" },
    ShippingStreet: null,
    ShippingCity: null,
    ShippingState: null,
    ShippingPostalCode: null,
    ShippingCountry: null,
    Consignee_Code__c: `CN${n}`,
    Company_Code__c: "DEMO",
    Code_Type__c: 1,
    // v1.122.0 (D-725): the Overview's Account Profile and derived activity.
    Type: "Customer",
    Created_BY_ERP__c: "ERP DEMO USER",
    Created_Date_ERP__c: "2019-06-01T04:00:00.000+0000",
    Modified_By_ERP__c: "ERP DEMO USER",
    Modified_Date_ERP__c: "2026-12-21T04:00:00.000+0000",
    // Fake KYC values: Dealer 360 must never request or show these.
    Aadhar_Number__c: "000000000000",
    PAN_Number__c: "FAKEK0000Y",
    Party_Bank_Name__c: "Fake Kyc Bank",
    Party_Bank_Account_Number__c: "000000000000000",
    Bank_IFSC_Code__c: "FAKE0000000",
    Bank_MICR_Number__c: "000000000",
  };
}
const DEALERS = Array.from({ length: 30 }, (_, index) => dealer(index + 1));

const KYC_LABEL: Record<string, string> = { Aadhar_Number__c: "Aadhar Number", PAN_Number__c: "PAN Number", Party_Bank_Name__c: "Party Bank Name", Party_Bank_Account_Number__c: "Party Bank Account Number", Bank_IFSC_Code__c: "Bank IFSC Code", Bank_MICR_Number__c: "Bank MICR Number" };
const DESCRIBE = {
  name: "Account",
  queryable: true,
  fields: [
    { name: "Id", label: "Account ID", type: "id" },
    { name: "OwnerId", label: "Owner ID", type: "reference" },
    ...ALL_DETAIL_FIELDS.map((field) => ({ name: field.name, label: field.label, type: field.kind === "lookup" ? "reference" : "string" })),
    ...KYC_FIELDS.map((name) => ({ name, label: KYC_LABEL[name] ?? name, type: "string" })),
    { name: "Password__c", label: "Password", type: "string" },
  ],
};

// v1.122.0 (D-721, D-722): the invoice source and Account field history.
const INVOICE_DESCRIBE = { name: "Invoice__c", queryable: true, fields: ["Id", "Name", "Dealer_Distributor__c", "Invoice_Date__c", "Total_Weight_in_MT__c", "Invoice_Amount_Without_GST_LC__c", "Status__c", "PAN_No__c"].map((name) => ({ name, label: name === "PAN_No__c" ? "PAN No" : name, type: "string" })) };
const HISTORY_DESCRIBE = { name: "AccountHistory", queryable: true, fields: ["Id", "AccountId", "Field", "OldValue", "NewValue", "CreatedDate"].map((name) => ({ name, label: name, type: "string" })) };
// Made-up monthly invoice sums: the previous financial year whole, the current one up to this month.
function invoiceMonths(soql: string): Record<string, unknown>[] {
  const from = /Invoice_Date__c >= (\d{4})-04-01/.exec(soql);
  if (!from) return [];
  const previousStart = Number(from[1]);
  const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
  const rows: Record<string, unknown>[] = [];
  for (let index = 0; index < 24; index += 1) {
    const year = previousStart + Math.floor((index + 3) / 12);
    const month = ((index + 3) % 12) + 1;
    if (year > ist.getUTCFullYear() || (year === ist.getUTCFullYear() && month > ist.getUTCMonth() + 1)) break;
    rows.push({ calYear: year, calMonth: month, qty: index < 12 ? 70 + ((index * 7) % 25) : 80 + ((index * 11) % 30) });
  }
  return rows;
}
// v1.123.0 (D-728..D-734): the performance review's objects (describe only the
// fields the app asks for, plus one sensitive-looking field it must never ask
// for) and made-up monthly sums for the five financial years, up to this month.
// Dealer 8 has no figures at all (the empty state).
const PERF_DESCRIBES: Record<string, string[]> = {
  Dealer_Target__c: ["Id", "Dealer__c", "Start_Date__c", "Target__c", "Status__c"],
  Order: ["Id", "AccountId", "EffectiveDate", "Type", "Status", "Total_Quantity__c", "Total_Order_Amount__c"],
  Secondary_Order__c: ["Id", "Dealer_Distributor__c", "Order_date__c", "Quantity_in_MT__c", "Total_Price__c", "Status__c"],
  Site_Lead__c: ["Id", "Dealer__c", "CreatedDate", "Status__c", "Total_Estimated_Steel_Requirement_MT__c", "Final_Converted_Qty__c", "Contact_Person_Mobile__c"],
};
function performanceMonths(soql: string): Record<string, unknown>[] {
  const object = /FROM (\w+)/.exec(soql)?.[1] ?? "";
  if (soql.includes(`'${accountId(8)}'`)) return [];
  const from = /(?:Date__c|EffectiveDate|Order_date__c|CreatedDate) >= (\d{4})-04-01/.exec(soql);
  if (!from) return [];
  const first = Number(from[1]);
  const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
  const rows: Record<string, unknown>[] = [];
  for (let index = 0; index < 60; index += 1) {
    const year = first + Math.floor((index + 3) / 12);
    const month = ((index + 3) % 12) + 1;
    if (year > ist.getUTCFullYear() || (year === ist.getUTCFullYear() && month > ist.getUTCMonth() + 1)) break;
    const fy = Math.floor(index / 12); // 0 = oldest
    const wave = (index * 7) % 13;
    if (object === "Dealer_Target__c") rows.push({ calYear: year, calMonth: month, n: 1, qty: 90 + fy * 5 });
    else if (object === "Order") rows.push({ calYear: year, calMonth: month, n: 3 + (wave % 3), qty: 70 + fy * 4 + wave, amt: (70 + fy * 4 + wave) * 52000 });
    else if (object === "Invoice__c") rows.push({ calYear: year, calMonth: month, n: 4 + (wave % 4), qty: 65 + fy * 4 + wave, amt: (65 + fy * 4 + wave) * 50000 });
    else if (object === "Secondary_Order__c") rows.push({ calYear: year, calMonth: month, n: 5 + (wave % 5) + fy, qty: 12 + fy * 2 + (wave % 6), amt: (12 + fy * 2 + (wave % 6)) * 55000 });
    else if (object === "Site_Lead__c") {
      rows.push({ calYear: year, calMonth: month, n: 4 + (wave % 4), qty: 40 + wave, convQty: 0, grp: "In Progress" });
      rows.push({ calYear: year, calMonth: month, n: 1 + (wave % 3), qty: 15 + wave, convQty: 12 + (wave % 5), grp: "Converted" });
      rows.push({ calYear: year, calMonth: month, n: wave % 2, qty: 5, convQty: 0, grp: "Lost" });
    }
  }
  return rows;
}
const HISTORY = [
  { Field: "Ledger_Balance__c", OldValue: 120000, NewValue: 125000, CreatedDate: "2026-12-20T05:30:00.000+0000" },
  { Field: "PAN_Number__c", OldValue: "FAKEK0000Y", NewValue: "FAKEK1111Y", CreatedDate: "2026-12-19T05:30:00.000+0000" }, // must never be shown
  { Field: "Status__c", OldValue: "Draft", NewValue: "Active", CreatedDate: "2026-11-02T05:30:00.000+0000" },
  { Field: "created", OldValue: null, NewValue: null, CreatedDate: "2019-06-01T05:30:00.000+0000" },
];

const unescape = (text: string) => text.replace(/\\(.)/g, "$1");
const quoted = (soql: string, pattern: RegExp) => {
  const match = pattern.exec(soql);
  return match ? unescape(match[1]!) : null;
};

function select(soql: string): Record<string, unknown>[] {
  let rows = DEALERS;
  const owner = /OwnerId = '(\w+)'/.exec(soql)?.[1];
  if (owner) rows = rows.filter((row) => row.OwnerId === owner);
  const id = /\bId = '(\w+)'/.exec(soql)?.[1];
  if (id) rows = rows.filter((row) => row.Id === id);
  const like = quoted(soql, /LIKE '%((?:\\.|[^'\\])*)%'/);
  if (like) {
    const term = like.toLowerCase();
    rows = rows.filter((row) => [row.Name, row.Customer_Code__c, (row.City__r as { Name: string }).Name].some((value) => String(value).toLowerCase().includes(term)));
  }
  const category = quoted(soql, /Customer_category__c = '((?:\\.|[^'\\])*)'/);
  if (category) rows = rows.filter((row) => row.Customer_category__c === category);
  const status = quoted(soql, /Status__c = '((?:\\.|[^'\\])*)'/);
  if (status) rows = rows.filter((row) => row.Status__c === status);
  const region = quoted(soql, /Region__r\.Name = '((?:\\.|[^'\\])*)'/);
  if (region) rows = rows.filter((row) => (row.Region__r as { Name: string }).Name === region);
  return rows;
}

const received: string[] = [];

export function startMockSalesforce(): Promise<http.Server> {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (url.pathname === "/soqls") return send(200, received);
    if (url.pathname === "/soqls/reset") {
      received.length = 0;
      return send(200, { ok: true });
    }
    if (url.pathname.endsWith("/sobjects/Account/describe")) return send(200, DESCRIBE);
    if (url.pathname.endsWith("/sobjects/Invoice__c/describe")) return send(200, INVOICE_DESCRIBE);
    if (url.pathname.endsWith("/sobjects/AccountHistory/describe")) return send(200, HISTORY_DESCRIBE);
    const perfObject = /\/sobjects\/(\w+)\/describe$/.exec(url.pathname)?.[1];
    if (perfObject && PERF_DESCRIBES[perfObject]) return send(200, { name: perfObject, queryable: true, fields: PERF_DESCRIBES[perfObject]!.map((name) => ({ name, label: name, type: "string" })) });
    if (url.pathname.endsWith("/query")) {
      const soql = url.searchParams.get("q") ?? "";
      received.push(soql);
      if (soql.startsWith("SELECT Id FROM User")) return send(200, { totalSize: 1, done: true, records: soql.includes(`'${E2E_SF_OWNER_EMAIL}'`) ? [{ Id: E2E_SF_OWNER }] : [] });
      if (soql.includes("COUNT(Id) n")) {
        const records = performanceMonths(soql);
        return send(200, { totalSize: records.length, done: true, records });
      }
      if (soql.includes("FROM Invoice__c")) {
        const records = invoiceMonths(soql);
        return send(200, { totalSize: records.length, done: true, records });
      }
      if (soql.includes("FROM AccountHistory")) return send(200, { totalSize: HISTORY.length, done: true, records: HISTORY });
      const rows = select(soql);
      if (soql.startsWith("SELECT COUNT()")) return send(200, { totalSize: rows.length, done: true, records: [] });
      const limit = Number(/LIMIT (\d+)/.exec(soql)?.[1] ?? 2000);
      const offset = Number(/OFFSET (\d+)/.exec(soql)?.[1] ?? 0);
      const page = soql.includes("ORDER BY Name") ? [...rows].sort((a, b) => String(a.Name).localeCompare(String(b.Name))) : rows;
      return send(200, { totalSize: rows.length, done: true, records: page.slice(offset, offset + limit) });
    }
    send(404, [{ errorCode: "NOT_FOUND", message: "Not in the mock." }]);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(MOCK_SALESFORCE_PORT, "127.0.0.1", () => {
      server.unref();
      resolve(server);
    });
  });
}
