import { describe, expect, it } from "vitest";
import { ACCOUNT_SECTIONS, ALL_DETAIL_FIELDS, KYC_FIELDS, KYC_LABELS, LIST_FIELDS, NEVER_FIELDS, relationshipName, selectColumns } from "@/server/salesforce/dealer360-config";
import { assertSafe, buildCountSoql, buildDetailSoql, buildFacetSoql, buildListSoql, containsLiteral, Dealer360Refused, distinctValues, lightningUrl, MAX_PAGE, PAGE_SIZE, parseListQuery, readableFields, valuesOf } from "@/server/salesforce/dealer360-soql";
import { SECRET_FIELD } from "@/server/ai/connectors/salesforce-query";
import { displayValue, EMPTY } from "@/features/dealer360/format";

// v1.120.0 (D-707..D-713): Dealer 360's section config, KYC exclusion and
// scope -> query, as pure functions. Fake ids and values only.
const ACCOUNT = "001000000000001AAA";
const OWNER = "005000000000001AAA";
const everything = new Set(["Id", ...ALL_DETAIL_FIELDS.map((field) => field.name), ...KYC_FIELDS, "Password__c", "Session_Id__c", "VAN_Number__c"]);
const query = (over: Partial<ReturnType<typeof parseListQuery>> = {}) => ({ ...parseListQuery({}), ...over });

describe("section config", () => {
  it("has the owner's sections in Salesforce's order, with Contact in place of Customer KYC", () => {
    expect(ACCOUNT_SECTIONS.map((section) => section.title)).toEqual(["Account Details", "Dealer Performance", "Business", "Geo Location", "Dealer Order Status", "Contact", "Executive Details", "Login details", "Address Information", "Delivery Address", "Consignee Details"]);
    expect(ACCOUNT_SECTIONS.find((section) => section.key === "contact")!.fields.map((field) => field.name)).toEqual(["Email__c", "Phone"]);
  });

  it("lists each field once, with valid API names, and none the secret rule would drop", () => {
    const names = ALL_DETAIL_FIELDS.map((field) => field.name);
    expect(new Set(names).size).toBe(names.length);
    for (const field of ALL_DETAIL_FIELDS) {
      expect(field.name).toMatch(/^[A-Za-z][A-Za-z0-9_]{0,79}$/);
      expect(SECRET_FIELD.test(field.name) || SECRET_FIELD.test(field.label)).toBe(false);
    }
  });

  it("shows the owner's lookups as names through their relationship", () => {
    const lookups = ALL_DETAIL_FIELDS.filter((field) => field.kind === "lookup").map((field) => field.label);
    for (const label of ["Parent Account", "Last Visit Detail", "Region", "District", "City"]) expect(lookups).toContain(label);
    // v1.126.0 (D-757, intentional): the Employee / MDE lookups are "executive" fields: only the id is read with
    // the account and the NAME comes from the Executive object (Employee__r.Name is the employee CODE, never shown).
    const executives = ALL_DETAIL_FIELDS.filter((field) => field.kind === "executive").map((field) => field.label);
    expect(executives).toEqual(["Assigned Sales Executive", "Assigned MDE/BD"]);
    expect(ALL_DETAIL_FIELDS.some((field) => field.name === "Employee_Code__c")).toBe(false);
    expect(relationshipName("ParentId")).toBe("Parent");
    expect(relationshipName("Region__c")).toBe("Region__r");
    expect(selectColumns(LIST_FIELDS)).toEqual(expect.arrayContaining(["Id", "Name", "Region__c", "Region__r.Name", "City__r.Name", "Employee__c"]));
    expect(selectColumns(LIST_FIELDS)).not.toContain("Employee__r.Name");
  });
});

describe("Customer KYC is hidden completely", () => {
  it("no KYC, credential or VAN field is configured anywhere", () => {
    const configured = [...ALL_DETAIL_FIELDS, ...LIST_FIELDS];
    for (const name of NEVER_FIELDS) expect(configured.some((field) => field.name === name)).toBe(false);
    for (const label of KYC_LABELS) expect(configured.some((field) => field.label.toLowerCase() === label.toLowerCase())).toBe(false);
  });

  it("the secret rule matches every KYC field by name and label (Party Bank Name added)", () => {
    for (const name of KYC_FIELDS) expect(SECRET_FIELD.test(name)).toBe(true);
    for (const label of KYC_LABELS) expect(SECRET_FIELD.test(label)).toBe(true);
    expect(SECRET_FIELD.test("Party_Bank_Name__c")).toBe(true);
    expect(SECRET_FIELD.test("Account Name")).toBe(false);
  });

  it("no built query names a KYC field, even when the describe lists them", () => {
    const soqls = [buildListSoql(query({ q: "x" }), everything, null), buildCountSoql(query(), everything, OWNER), buildDetailSoql(ACCOUNT, everything, null), buildFacetSoql(everything, OWNER)!];
    for (const soql of soqls) for (const name of NEVER_FIELDS) expect(soql).not.toContain(name);
  });

  it("assertSafe stops a query naming one; readableFields and valuesOf drop them", () => {
    expect(() => assertSafe("SELECT Id, PAN_Number__c FROM Account")).toThrow(Dealer360Refused);
    expect(readableFields([{ name: "Bank_IFSC_Code__c", label: "Bank IFSC Code", kind: "text" }], everything)).toEqual([]);
    const values = valuesOf({ Name: "Fake Traders", Aadhar_Number__c: "x", PAN_Number__c: "y" }, [...ALL_DETAIL_FIELDS, { name: "PAN_Number__c", label: "PAN Number", kind: "text" }]);
    expect(values).not.toHaveProperty("PAN_Number__c");
    expect(values).not.toHaveProperty("Aadhar_Number__c");
    expect(values.Name).toBe("Fake Traders");
  });
});

describe("scope -> query", () => {
  it("OWN adds the owner filter; ALL doesn't; both run WITH USER_MODE", () => {
    const own = buildListSoql(query(), everything, OWNER);
    const all = buildListSoql(query(), everything, null);
    expect(own).toContain(`WHERE OwnerId = '${OWNER}'`);
    expect(all).not.toContain("OwnerId");
    expect(own).toContain("WITH USER_MODE");
    expect(buildDetailSoql(ACCOUNT, everything, OWNER)).toContain(`WHERE Id = '${ACCOUNT}' AND OwnerId = '${OWNER}'`);
    expect(buildDetailSoql(ACCOUNT, everything, null)).not.toContain("OwnerId");
  });

  it("refuses an owner or account id that isn't one", () => {
    expect(() => buildListSoql(query(), everything, "005' OR Name != '")).toThrow(Dealer360Refused);
    expect(() => buildDetailSoql("001' OR Id != '", everything, null)).toThrow(Dealer360Refused);
  });

  it("search escapes quotes, backslashes and wildcards; filters are quoted literals", () => {
    expect(containsLiteral("O'Brien 50%_x\\")).toBe("'%O\\'Brien 50\\%\\_x\\\\%'");
    const soql = buildListSoql(query({ q: "a'b", category: "Gold' OR Name != '", status: "Active", region: "South" }), everything, null);
    expect(soql).toContain("(Name LIKE '%a\\'b%' OR Customer_Code__c LIKE '%a\\'b%' OR City__r.Name LIKE '%a\\'b%')");
    expect(soql).toContain("Customer_category__c = 'Gold\\' OR Name != \\''");
    expect(soql).toContain("Status__c = 'Active'");
    expect(soql).toContain("Region__r.Name = 'South'");
  });

  it("skips fields (and their filters) the connected user can't read", () => {
    const readable = new Set(["Id", "Name", "Customer_Code__c"]);
    const soql = buildListSoql(query({ q: "x", region: "South" }), readable, null);
    expect(soql).toMatch(/^SELECT Id, Name, Customer_Code__c FROM Account/);
    expect(soql).not.toContain("Region");
    expect(soql).not.toContain("City__r");
    expect(buildFacetSoql(readable, null)).toBeNull();
  });

  it("pages within Salesforce's OFFSET limit", () => {
    expect(buildListSoql(query({ page: 3 }), everything, null)).toContain(`LIMIT ${PAGE_SIZE} OFFSET ${2 * PAGE_SIZE}`);
    expect(parseListQuery({ page: "99999" }).page).toBe(MAX_PAGE);
    expect(parseListQuery({ page: "-4" }).page).toBe(1);
    expect(parseListQuery({ q: "x".repeat(500) }).q).toHaveLength(80);
  });
});

describe("display and links", () => {
  it("lookups come back as names, empty values as —", () => {
    const values = valuesOf({ Name: "Fake Traders", Region__c: "a0X000000000001", Region__r: { Name: "South" }, Parent: null, Email__c: "" }, ALL_DETAIL_FIELDS);
    expect(values.Region__c).toBe("South");
    expect(values.ParentId).toBeNull();
    expect(values.Email__c).toBeNull();
    expect(displayValue(null, "text")).toBe(EMPTY);
    expect(displayValue(1234567.5, "number")).toBe("12,34,567.5");
    expect(displayValue(true, "boolean")).toBe("Yes");
    expect(displayValue("2026-12-01", "date")).toBe("1 Dec 2026");
    expect(displayValue("2026-12-01T10:15:00.000+0000", "datetime")).toBe("1 Dec 2026, 3:45 pm");
  });

  it("distinct filter choices, sorted", () => {
    expect(distinctValues([{ s: "b" }, { s: "a" }, { s: "b" }, { s: null }, { s: " " }], (record) => record.s)).toEqual(["a", "b"]);
  });

  it("Open in Salesforce uses the org's Lightning address", () => {
    expect(lightningUrl("https://acme.my.salesforce.com", ACCOUNT)).toBe(`https://acme.lightning.force.com/lightning/r/Account/${ACCOUNT}/view`);
    expect(lightningUrl("https://acme--uat.sandbox.my.salesforce.com", ACCOUNT)).toBe(`https://acme--uat.sandbox.lightning.force.com/lightning/r/Account/${ACCOUNT}/view`);
    expect(lightningUrl("https://evil.example.com", ACCOUNT)).toBeNull();
    expect(lightningUrl("http://127.0.0.1:4700", ACCOUNT)).toBeNull();
    expect(lightningUrl("http://127.0.0.1:4700", ACCOUNT, true)).toBe(`http://127.0.0.1:4700/lightning/r/Account/${ACCOUNT}/view`);
    expect(lightningUrl("https://acme.my.salesforce.com", "not-an-id")).toBeNull();
  });
});
