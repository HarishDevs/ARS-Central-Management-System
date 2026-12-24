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
    // v1.126.0 (D-757): an Executive's Name is its EMPLOYEE CODE (as in the real org); the
    // person's name is Employee_Name__c on the Executive record. Dealer 7 has no MDE/BD.
    Employee__c: "a0E000000000001",
    Employee__r: { Name: "EMP-DEMO-1" },
    Employee_Code__c: "EMP-DEMO-1",
    MDE__c: n === 7 ? null : "a0E000000000002",
    MDE__r: n === 7 ? null : { Name: "EMP-DEMO-2" },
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
const INVOICE_DESCRIBE = { name: "Invoice__c", queryable: true, fields: ["Id", "Name", "Dealer_Distributor__c", "Dealer_TargetInvoice__c", "Invoice_Date__c", "Total_Quantity__c", "Total_Weight_in_MT__c", "Invoice_Amount_Without_GST_LC__c", "Status__c", "PAN_No__c"].map((name) => ({ name, label: name === "PAN_No__c" ? "PAN No" : name, type: "string" })) };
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
// v1.126.0: Site leads, secondary orders, visits, executives and their field history too.
const PERF_DESCRIBES: Record<string, string[]> = {
  Dealer_Target__c: ["Id", "Dealer__c", "Start_Date__c", "Target__c", "Status__c"],
  Order: ["Id", "AccountId", "EffectiveDate", "Type", "Status", "Total_Quantity__c", "Total_Order_Amount__c"],
  Secondary_Order__c: ["Id", "Name", "Site__c", "Dealer_Distributor__c", "Converted_Dealer_Distributor__c", "Executive__c", "MDE__c", "Order_date__c", "Required_Date__c", "Quantity_in_MT__c", "Conversion_Quantity__c", "Conversion_Date__c", "Requested_Dealer_Approval_Date__c", "Approved_Date__c", "Dealer_Rejected_Reason__c", "Order_Type__c", "Total_Price__c", "Status__c", "CreatedDate", "LastModifiedDate"],
  Site_Lead__c: ["Id", "Name", "Site_Name__c", "Dealer__c", "Executive__c", "Created_by__c", "CreatedDate", "LastModifiedDate", "Status__c", "Site_Status__c", "Site_Conversion_Status__c", "Construction_Stage__c", "Total_Estimated_Steel_Requirement_MT__c", "Final_Converted_Qty__c", "Conversion_Date__c", "Next_Required_Quantity__c", "Next_Requirement_Date__c", "Lost_Reason__c", "Contact_Person_Name__c", "Contact_Person_Mobile__c"],
  Visit__c: ["Id", "Name", "Account__c", "Site__c", "Executive__c", "Visit_date__c", "Visit_Type__c", "Visit_Status__c", "Visit_Activity__c", "Next_Followup_Date__c", "Lead_Conversion_Status__c"],
  Employee__c: ["Id", "Name", "Employee_Name__c", "Designation__c", "Password__c", "Session_ID__c"],
  Site_Lead__History: ["Id", "ParentId", "Field", "OldValue", "NewValue", "CreatedDate"],
  Secondary_Order__History: ["Id", "ParentId", "Field", "OldValue", "NewValue", "CreatedDate"],
};
function performanceMonths(soql: string): Record<string, unknown>[] {
  const object = /FROM (\w+)/.exec(soql)?.[1] ?? "";
  if (soql.includes(`IN ('${accountId(8)}')`)) return [];
  // v1.126.0: several accounts (All) add up: each account's sums once.
  const accounts = Math.max(1, (/IN \(([^)]*)\)/.exec(soql)?.[1] ?? "").split(",").length);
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
    const before = rows.length;
    if (object === "Dealer_Target__c") rows.push({ calYear: year, calMonth: month, n: 1, qty: 90 + fy * 5 });
    else if (object === "Order") rows.push({ calYear: year, calMonth: month, n: 3 + (wave % 3), qty: 70 + fy * 4 + wave, amt: (70 + fy * 4 + wave) * 52000 });
    else if (object === "Invoice__c") rows.push({ calYear: year, calMonth: month, n: 4 + (wave % 4), qty: 65 + fy * 4 + wave, amt: (65 + fy * 4 + wave) * 50000 });
    else if (object === "Secondary_Order__c") rows.push({ calYear: year, calMonth: month, n: 5 + (wave % 5) + fy, qty: 12 + fy * 2 + (wave % 6), convQty: 8 + fy + (wave % 4), amt: (12 + fy * 2 + (wave % 6)) * 55000 });
    else if (object === "Site_Lead__c") {
      rows.push({ calYear: year, calMonth: month, n: 4 + (wave % 4), qty: 40 + wave, convQty: 0, grp: "In Progress" });
      rows.push({ calYear: year, calMonth: month, n: 1 + (wave % 3), qty: 15 + wave, convQty: 12 + (wave % 5), grp: "Converted" });
      rows.push({ calYear: year, calMonth: month, n: wave % 2, qty: 5, convQty: 0, grp: "Lost" });
    }
    for (const row of rows.slice(before)) for (const key of ["n", "qty", "convQty", "amt"]) if (typeof row[key] === "number") row[key] = (row[key] as number) * accounts;
  }
  return rows;
}

// ---------- v1.126.0 (D-759..D-764): made-up site leads, secondary orders, visits and executives ----------
// Dealers 1–6 have six site leads each (dealer 8 none: the empty state), two
// secondary orders per lead and one visit per lead, dated in the current
// financial year (India time). Ids are fake; contact mobiles are fake and must never be shown.
const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
const FY_START = istNow.getUTCMonth() + 1 >= 4 ? istNow.getUTCFullYear() : istNow.getUTCFullYear() - 1;
const day = (monthsFromApril: number, d: number) => {
  const month = Math.min(monthsFromApril, Math.max(0, (istNow.getUTCMonth() + 9) % 12)); // never in the future
  const year = month < 9 ? FY_START : FY_START + 1;
  return `${year}-${String(((month + 3) % 12) + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
};
export const EXECUTIVES: Record<string, Record<string, unknown>> = {
  a0E000000000001: { Id: "a0E000000000001", Name: "EMP-DEMO-1", Employee_Name__c: "Sample Executive", Designation__c: "Sales Executive", Password__c: "fake-password", Session_ID__c: "fake-session" },
  a0E000000000002: { Id: "a0E000000000002", Name: "EMP-DEMO-2", Employee_Name__c: "Sample MDE", Designation__c: "MDE", Password__c: "fake-password", Session_ID__c: "fake-session" },
  a0EE2E000000003AAA: { Id: "a0EE2E000000003AAA", Name: "EMP-DEMO-3", Employee_Name__c: "Demo Field Executive", Designation__c: "BD Executive", Password__c: "fake-password", Session_ID__c: "fake-session" },
};
const EXEC_IDS = Object.keys(EXECUTIVES);
const LEAD_STATUS = [
  ["In Progress", "In Progress"],
  ["Allocated", "Order Created"],
  ["Converted", "Order Completed"],
  ["Converted", "Site Completed"],
  ["Lost", "Site Lost"],
  ["In Progress", "Order Created"],
] as const;
const ORDER_STATUS_SEQ = ["New", "Awaiting Dealer Approval", "Dealer Approved", "Converted", "Dealer Rejected", "Invoiced", "Site Complete", "Order Lost", "Converted", "Draft", "Cancelled", "Dealer Approved"];
const pad = (value: number) => String(value).padStart(9, "0");
export const leadId = (n: number, k: number) => `a0LE2E${pad(n * 100 + k)}AAA`;
export const orderId = (n: number, k: number, j: number) => `a0SE2E${pad(n * 1000 + k * 10 + j)}AAA`;
const LEADS: Record<string, unknown>[] = [];
const ORDERS: Record<string, unknown>[] = [];
const VISITS: Record<string, unknown>[] = [];
for (let n = 1; n <= 6; n += 1) {
  const dealerName = `Demo Dealer ${String(n).padStart(2, "0")}`;
  for (let k = 1; k <= 6; k += 1) {
    const [status, siteStatus] = LEAD_STATUS[k - 1]!;
    const exec = EXEC_IDS[(n + k) % 3]!;
    const required = 50 + n * 10 + k * 5;
    const converted = status === "Converted" ? required - 10 : null;
    LEADS.push({
      attributes: { type: "Site_Lead__c" },
      Id: leadId(n, k),
      Name: `SL-DEMO-${n}${k}`,
      Site_Name__c: `Sample Site ${n}-${k}`,
      Dealer__c: accountId(n),
      Dealer__r: { Name: dealerName, OwnerId: n <= 5 ? E2E_SF_OWNER : OTHER_OWNER },
      Executive__c: exec,
      Created_by__c: exec,
      Status__c: status,
      Site_Status__c: siteStatus,
      Site_Conversion_Status__c: status === "Converted" ? "Converted" : status === "Lost" ? "Lost" : "Open",
      Construction_Stage__c: "Foundation",
      Total_Estimated_Steel_Requirement_MT__c: required,
      Final_Converted_Qty__c: converted,
      Conversion_Date__c: converted ? day(k + 1, 20) : null,
      Next_Required_Quantity__c: 12,
      Next_Requirement_Date__c: day(k + 2, 1),
      Lost_Reason__c: status === "Lost" ? "Price" : null,
      CreatedDate: `${day(k - 1, 5)}T05:00:00.000+0000`,
      LastModifiedDate: `${day(k, 6)}T05:00:00.000+0000`,
      Contact_Person_Name__c: "Fake Contact Person",
      Contact_Person_Mobile__c: "0000099999",
    });
    for (let j = 1; j <= 2; j += 1) {
      const orderStatus = ORDER_STATUS_SEQ[(k * 2 + j - 3) % ORDER_STATUS_SEQ.length]!;
      const qty = 10 + k * 3 + j;
      const conv = ["Converted", "Invoiced", "Site Complete"].includes(orderStatus) ? qty - 2 : orderStatus === "Dealer Approved" ? 4 : null;
      ORDERS.push({
        attributes: { type: "Secondary_Order__c" },
        Id: orderId(n, k, j),
        Name: `SO-DEMO-${n}${k}${j}`,
        Site__c: leadId(n, k),
        Site__r: { Name: `SL-DEMO-${n}${k}` },
        Dealer_Distributor__c: accountId(n),
        Dealer_Distributor__r: { Name: dealerName, OwnerId: n <= 5 ? E2E_SF_OWNER : OTHER_OWNER },
        Executive__c: exec,
        MDE__c: j === 1 ? "a0E000000000002" : null,
        Status__c: orderStatus,
        Order_date__c: day(k - 1 + j, 8),
        Required_Date__c: day(k + j, 1),
        Quantity_in_MT__c: qty,
        Requested_Dealer_Approval_Date__c: orderStatus === "New" ? null : `${day(k - 1 + j, 9)}T06:00:00.000+0000`,
        Approved_Date__c: conv !== null ? `${day(k - 1 + j, 10)}T06:00:00.000+0000` : null,
        Conversion_Quantity__c: conv,
        Conversion_Date__c: conv !== null && orderStatus !== "Dealer Approved" ? day(k + j, 12) : null,
        Dealer_Rejected_Reason__c: orderStatus === "Dealer Rejected" ? "Stock not available" : null,
        Order_Type__c: "Secondary",
        CreatedDate: `${day(k - 1 + j, 8)}T05:00:00.000+0000`,
        LastModifiedDate: `${day(k + j, 12)}T05:00:00.000+0000`,
      });
    }
    VISITS.push({
      attributes: { type: "Visit__c" },
      Id: `a0VE2E${pad(n * 100 + k)}AAA`,
      Name: `V-DEMO-${n}${k}`,
      Account__c: accountId(n),
      Site__c: leadId(n, k),
      Site__r: { Dealer__c: accountId(n) },
      Executive__c: exec,
      Visit_date__c: day(k, 15),
      Visit_Type__c: "Site Visit",
      Visit_Status__c: "Completed",
      Visit_Activity__c: "Follow-up",
      Next_Followup_Date__c: day(k + 1, 15),
      Lead_Conversion_Status__c: "Warm",
    });
  }
}
const pick = (record: Record<string, unknown>, field: string): unknown => field.split(".").reduce<unknown>((value, part) => (value && typeof value === "object" ? (value as Record<string, unknown>)[part] : undefined), record);
const idsIn = (soql: string, field: string) => {
  const match = new RegExp(`${field.replace(".", "\\.")} IN \\(([^)]*)\\)`).exec(soql);
  return match ? match[1]!.split(",").map((part) => part.trim().replace(/'/g, "")) : null;
};
const equalsOf = (soql: string, field: string): string | null | undefined => {
  const match = new RegExp(`(?:^|[ (])${field.replace(".", "\\.")} = (null|'((?:\\\\.|[^'\\\\])*)')`).exec(soql);
  if (!match) return undefined;
  return match[1] === "null" ? null : unescape(match[2]!);
};
// Answers a Site_Lead__c / Secondary_Order__c / Visit__c / Employee__c / history query.
function sssQuery(soql: string): { totalSize: number; records: Record<string, unknown>[] } | null {
  const object = /FROM (\w+)/.exec(soql)?.[1] ?? "";
  if (object === "Employee__c") {
    const ids = idsIn(soql, "Id") ?? [];
    const fields = /SELECT (.*) FROM/.exec(soql)![1]!.split(",").map((part) => part.trim());
    const records = ids.map((id) => EXECUTIVES[id]).filter((item): item is Record<string, unknown> => Boolean(item)).map((item) => Object.fromEntries(fields.map((field) => [field, item[field] ?? null])));
    return { totalSize: records.length, records };
  }
  if (object === "Site_Lead__History" || object === "Secondary_Order__History") {
    const parents = idsIn(soql, "ParentId") ?? [];
    const records = parents.flatMap((parent) => [
      { ParentId: parent, Field: "Status__c", OldValue: "In Progress", NewValue: "Converted", CreatedDate: `${day(3, 2)}T07:00:00.000+0000` },
      { ParentId: parent, Field: "Executive__c", OldValue: "a0E000000000001", NewValue: "a0E000000000002", CreatedDate: `${day(3, 3)}T07:00:00.000+0000` }, // a raw id: never shown
    ]);
    return { totalSize: records.length, records };
  }
  const table = object === "Site_Lead__c" ? LEADS : object === "Secondary_Order__c" ? ORDERS : object === "Visit__c" ? VISITS : null;
  if (!table) return null;
  let rows = table;
  const accountField = object === "Site_Lead__c" ? "Dealer__c" : object === "Secondary_Order__c" ? "Dealer_Distributor__c" : null;
  if (accountField) {
    const ids = idsIn(soql, accountField);
    if (ids) rows = rows.filter((row) => ids.includes(String(row[accountField])));
    const owner = /__r\.OwnerId = '(\w+)'/.exec(soql)?.[1];
    if (owner) rows = rows.filter((row) => pick(row, `${accountField.replace("__c", "__r")}.OwnerId`) === owner);
  } else {
    const accounts = idsIn(soql, "Account__c");
    if (accounts) rows = rows.filter((row) => accounts.includes(String(row.Account__c)) || accounts.includes(String(pick(row, "Site__r.Dealer__c"))));
  }
  for (const field of ["Id", "Site__c", "Status__c", "Site_Status__c", "Executive__c", "MDE__c"]) {
    const value = equalsOf(soql, field);
    if (value !== undefined) rows = rows.filter((row) => (value === null ? row[field] === null || row[field] === undefined : row[field] === value));
  }
  for (const [, field, op, raw] of soql.matchAll(/(CreatedDate|Order_date__c|Visit_date__c) (>=|<=) (\S+)/g)) {
    const bound = raw!.slice(0, 10);
    rows = rows.filter((row) => {
      const value = String(row[field!] ?? "").slice(0, 10);
      return value !== "" && (op === ">=" ? value >= bound : value <= bound);
    });
  }
  const like = quoted(soql, /LIKE '%((?:\\.|[^'\\])*)%'/);
  if (like) rows = rows.filter((row) => [row.Name, row.Site_Name__c].some((value) => String(value ?? "").toLowerCase().includes(like.toLowerCase())));
  if (soql.startsWith("SELECT COUNT()")) return { totalSize: rows.length, records: [] };
  const group = /GROUP BY (.*)$/.exec(soql)?.[1]?.split(",").map((part) => part.trim());
  if (group) {
    const reqField = object === "Site_Lead__c" ? "Total_Estimated_Steel_Requirement_MT__c" : "Quantity_in_MT__c";
    const convField = object === "Site_Lead__c" ? "Final_Converted_Qty__c" : "Conversion_Quantity__c";
    const buckets = new Map<string, Record<string, unknown>>();
    for (const row of rows) {
      const key = group.map((field) => String(row[field] ?? "")).join("|");
      const bucket = buckets.get(key) ?? Object.fromEntries([...group.map((field) => [object === "Visit__c" ? "ex" : field, row[field] ?? null]), ["n", 0], ["req", 0], ["conv", 0]]);
      bucket.n = (bucket.n as number) + 1;
      bucket.req = (bucket.req as number) + Number(row[reqField] ?? 0);
      bucket.conv = (bucket.conv as number) + Number(row[convField] ?? 0);
      buckets.set(key, bucket);
    }
    const records = [...buckets.values()];
    return { totalSize: records.length, records };
  }
  const desc = / DESC/.test(/ORDER BY (.*?)(?: LIMIT|$)/.exec(soql)?.[1] ?? "");
  const orderField = /ORDER BY (\w+)/.exec(soql)?.[1];
  if (orderField) rows = [...rows].sort((a, b) => String(a[orderField] ?? "").localeCompare(String(b[orderField] ?? "")) * (desc ? -1 : 1) || String(a.Id).localeCompare(String(b.Id)) * (desc ? -1 : 1));
  const limit = Number(/LIMIT (\d+)/.exec(soql)?.[1] ?? 2000);
  const offset = Number(/OFFSET (\d+)/.exec(soql)?.[1] ?? 0);
  return { totalSize: rows.length, records: rows.slice(offset, offset + limit) };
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
  // v1.126.0 (D-754): the sub-accounts of an account.
  const parent = /ParentId = '(\w+)'/.exec(soql)?.[1];
  if (parent) rows = rows.filter((row) => row.ParentId === parent);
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
      const sssAnswer = sssQuery(soql);
      if (sssAnswer && !soql.includes("calYear")) return send(200, { done: true, ...sssAnswer });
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
