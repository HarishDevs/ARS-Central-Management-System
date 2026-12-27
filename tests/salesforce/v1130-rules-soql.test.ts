import { describe, expect, it } from "vitest";
import {
  checkSalesforceTrigger,
  conditionClause,
  countSoql,
  dueDayFrom,
  formatValue,
  kindOf,
  NEW_SALESFORCE_TRIGGER,
  opsForKind,
  placeholders,
  pollSoql,
  priorityFor,
  readFields,
  recordUrl,
  renderTemplate,
  salesforceTriggerSchema,
  SfRuleRefused,
  soqlLike,
  soqlString,
  stampLiteral,
  whereClause,
  type SalesforceTrigger,
  type SfCondition,
  type SfField,
} from "@/server/salesforce/rules-soql";
import { toRuleFields } from "@/server/salesforce/rules-describe";
import { checkRule, describeTrigger, EMPTY_DEFINITION, type CheckContext } from "@/server/work/automation-rules";

// v1.130.0 (D-822..D-828): the Salesforce trigger's pure parts: condition →
// SOQL with injection-safe quoting, typed by field type; the poll query (keyset
// cursor, only-new); templates; mapping; the builder's checks. Made-up
// field names and values only (no real Salesforce records).
const field = (name: string, type: string, extra: Partial<SfField> = {}): SfField => ({ name, label: name.replace(/__c$/, "").replace(/_/g, " "), type, filterable: true, referenceTo: [], relationshipName: null, picklist: [], ...extra });
const FIELDS = new Map<string, SfField>(
  [
    field("Id", "id"),
    field("Name", "string"),
    field("Stage__c", "picklist", { picklist: [{ value: "New", label: "New" }, { value: "Won", label: "Won" }] }),
    field("Brands__c", "multipicklist"),
    field("Amount__c", "currency"),
    field("Active__c", "boolean"),
    field("Close_Date__c", "date"),
    field("SystemModstamp", "datetime"),
    field("CreatedDate", "datetime"),
    field("Notes__c", "textarea", { filterable: false }),
    field("OwnerId", "reference", { referenceTo: ["Group", "User"], relationshipName: "Owner" }),
    field("Executive__c", "reference", { referenceTo: ["Employee__c"], relationshipName: "Executive__r" }),
  ].map((item) => [item.name, item]),
);
const clause = (condition: SfCondition) => conditionClause(condition, FIELDS.get(condition.field));
const def = (patch: Partial<SalesforceTrigger> = {}): SalesforceTrigger => ({ ...NEW_SALESFORCE_TRIGGER, object: "Demo_Order__c", title: "Order {{Name}}", ...patch });

describe("quoting (injection-safe)", () => {
  it("escapes quotes, backslashes and line breaks; drops control characters", () => {
    expect(soqlString("O'Brien")).toBe("'O\\'Brien'");
    expect(soqlString("a\\b")).toBe("'a\\\\b'");
    expect(soqlString('say "hi"')).toBe("'say \\\"hi\\\"'");
    expect(soqlString("line1\nline2\ttab")).toBe("'line1\\nline2\\ttab'");
    expect(soqlString("x\u0000y\u0007")).toBe("'xy'");
  });
  it("a classic injection stays inside one string literal", () => {
    const evil = "x' OR Name != '";
    const text = clause({ field: "Name", op: "EQ", value: evil });
    expect(text).toBe("Name = 'x\\' OR Name != \\''");
    // Every quote in the value is escaped: the literal opens once and closes once.
    expect(text.replace(/\\./g, "").match(/'/g)).toHaveLength(2);
  });
  it("LIKE matches % and _ literally", () => {
    expect(soqlLike("50%_off")).toBe("'%50\\%\\_off%'");
    expect(clause({ field: "Name", op: "CONTAINS", value: "a'b" })).toBe("Name LIKE '%a\\'b%'");
  });
  it("refuses values over 200 characters", () => {
    expect(() => soqlString("x".repeat(201))).toThrow(SfRuleRefused);
  });
});

describe("conditions typed by field type", () => {
  it("kinds and the operators each offers", () => {
    expect(kindOf("currency")).toBe("number");
    expect(kindOf("encryptedstring")).toBeNull();
    expect(kindOf("location")).toBeNull();
    expect(opsForKind("boolean")).toEqual(["EQ"]);
    expect(opsForKind("date")).toContain("NEXT_DAYS");
    expect(opsForKind("multipicklist")).not.toContain("EQ");
  });
  it("text, picklist and list", () => {
    expect(clause({ field: "Stage__c", op: "EQ", value: "Won" })).toBe("Stage__c = 'Won'");
    expect(clause({ field: "Stage__c", op: "NE", value: "New" })).toBe("Stage__c != 'New'");
    expect(clause({ field: "Stage__c", op: "IN", values: ["New", "Won", "New", " "] })).toBe("Stage__c IN ('New', 'Won')");
    expect(clause({ field: "Brands__c", op: "CONTAINS", value: "Brand A" })).toBe("Brands__c INCLUDES ('Brand A')");
  });
  it("numbers are numbers, never strings", () => {
    expect(clause({ field: "Amount__c", op: "GT", value: "100000" })).toBe("Amount__c > 100000");
    expect(clause({ field: "Amount__c", op: "IN", values: ["1", "2.5"] })).toBe("Amount__c IN (1, 2.5)");
    expect(() => clause({ field: "Amount__c", op: "GT", value: "1 OR Id != null" })).toThrow("Enter a number.");
  });
  it("booleans only true / false", () => {
    expect(clause({ field: "Active__c", op: "EQ", value: "true" })).toBe("Active__c = true");
    expect(() => clause({ field: "Active__c", op: "EQ", value: "yes'" })).toThrow(SfRuleRefused);
  });
  it("dates, date-times (an India day) and within N days", () => {
    expect(clause({ field: "Close_Date__c", op: "LT", value: "2026-12-31" })).toBe("Close_Date__c < 2026-12-31");
    expect(() => clause({ field: "Close_Date__c", op: "EQ", value: "2026-12-31' OR" })).toThrow("Choose a date.");
    expect(clause({ field: "CreatedDate", op: "EQ", value: "2026-12-28" })).toBe("(CreatedDate >= 2026-12-27T18:30:00Z AND CreatedDate < 2026-12-28T18:30:00Z)");
    expect(clause({ field: "CreatedDate", op: "GT", value: "2026-12-28" })).toBe("CreatedDate >= 2026-12-28T18:30:00Z");
    expect(clause({ field: "Close_Date__c", op: "NEXT_DAYS", value: "7" })).toBe("(Close_Date__c = TODAY OR Close_Date__c = NEXT_N_DAYS:7)");
    expect(clause({ field: "CreatedDate", op: "LAST_DAYS", value: "30" })).toBe("CreatedDate = LAST_N_DAYS:30");
    expect(() => clause({ field: "CreatedDate", op: "LAST_DAYS", value: "0" })).toThrow(SfRuleRefused);
  });
  it("empty / not empty", () => {
    expect(clause({ field: "OwnerId", op: "EMPTY" })).toBe("OwnerId = null");
    expect(clause({ field: "Name", op: "NOT_EMPTY" })).toBe("Name != null");
  });
  it("refuses unknown, unfilterable and secret fields, and wrong operators", () => {
    expect(() => clause({ field: "PAN_Number__c", op: "EQ", value: "x" })).toThrow("isn't available");
    expect(() => clause({ field: "Notes__c", op: "EQ", value: "x" })).toThrow("can't filter");
    expect(() => clause({ field: "Active__c", op: "GT", value: "true" })).toThrow("doesn't work");
  });
  it("AND / OR", () => {
    const both: SfCondition[] = [
      { field: "Stage__c", op: "EQ", value: "Won" },
      { field: "Amount__c", op: "GT", value: "5" },
    ];
    expect(whereClause(both, "ALL", FIELDS)).toBe("(Stage__c = 'Won' AND Amount__c > 5)");
    expect(whereClause(both, "ANY", FIELDS)).toBe("(Stage__c = 'Won' OR Amount__c > 5)");
    expect(whereClause([], "ALL", FIELDS)).toBeNull();
  });
});

describe("the poll and count queries", () => {
  it("reads only listed fields, newest-change keyset cursor, user mode, a page limit", () => {
    const soql = pollSoql({ object: "Demo_Order__c", select: ["Name", "Owner.Email"], conditions: [{ field: "Stage__c", op: "EQ", value: "Won" }], match: "ALL", stamp: "SystemModstamp", since: "2026-12-28T04:00:00.000Z", after: { stamp: "2026-12-28T05:00:00.000+0000", id: "a0X000000000001AAA" }, limit: 999 }, FIELDS);
    expect(soql).toBe(
      "SELECT Id, SystemModstamp, Name, Owner.Email FROM Demo_Order__c WHERE Stage__c = 'Won' AND SystemModstamp > 2026-12-28T04:00:00.000Z AND (SystemModstamp > 2026-12-28T05:00:00.000Z OR (SystemModstamp = 2026-12-28T05:00:00.000Z AND Id > 'a0X000000000001AAA')) WITH USER_MODE ORDER BY SystemModstamp ASC, Id ASC LIMIT 200",
    );
  });
  it("refuses an unknown field, a bad cursor id or time, an object without a change time", () => {
    const base = { object: "Demo_Order__c", select: [], conditions: [], match: "ALL" as const, stamp: "SystemModstamp" as const, since: null, after: null, limit: 10 };
    expect(() => pollSoql({ ...base, select: ["Password__c"] }, FIELDS)).toThrow("isn't available");
    expect(() => pollSoql({ ...base, select: ["Name; DELETE"] }, FIELDS)).toThrow("Unexpected field name");
    expect(() => pollSoql({ ...base, after: { stamp: "2026-12-28T05:00:00Z", id: "x' OR '1" } }, FIELDS)).toThrow("Unexpected Salesforce id");
    expect(() => pollSoql({ ...base, since: "yesterday" }, FIELDS)).toThrow("Unexpected Salesforce time");
    expect(() => pollSoql({ ...base, object: "Bad Object" }, FIELDS)).toThrow("Choose an object");
    expect(() => pollSoql(base, new Map([["Name", FIELDS.get("Name")!]]))).toThrow("no last-modified time");
  });
  it("count", () => {
    expect(countSoql("Demo_Order__c", [{ field: "Stage__c", op: "EQ", value: "Won" }], "ALL", FIELDS, null)).toBe("SELECT COUNT() FROM Demo_Order__c WHERE Stage__c = 'Won' WITH USER_MODE");
  });
  it("Salesforce's +0000 times become ISO UTC", () => {
    expect(stampLiteral("2026-12-28T05:30:00.000+0000")).toBe("2026-12-28T05:30:00.000Z");
  });
});

describe("templates and mapping", () => {
  const record = { Id: "a0X000000000001AAA", Name: "DEMO-1 <b>x</b>", Amount__c: 125000.5, Active__c: true, Close_Date__c: "2026-12-31", CreatedDate: "2026-12-28T05:30:00.000+0000", Stage__c: "Won", Executive__c: "a0E000000000001AAA", Executive__r: { Name: "EMP-DEMO-1" } };
  it("placeholders, formatted values, a lookup's Name", () => {
    expect(placeholders("{{Name}} / {{ Amount__c }} {{Name}} {{bad name}}")).toEqual(["Name", "Amount__c"]);
    expect(renderTemplate("{{Name}} · {{Amount__c}} · {{Active__c}} · {{Close_Date__c}} · {{CreatedDate}} · {{Executive__c}} · {{Missing__c}}", record, FIELDS, 300)).toBe("DEMO-1 ‹b›x‹/b› · 1,25,000.5 · Yes · 31 Dec 2026 · 28 Dec 2026, 11:00 · EMP-DEMO-1 ·");
    expect(renderTemplate("{{Name}}", record, FIELDS, 4)).toBe("DEMO");
    expect(formatValue({ nested: true }, FIELDS.get("Name"))).toBe("");
  });
  it("the fields a rule reads (lookups add their Name; the assignee's field itself)", () => {
    const read = readFields(def({ title: "{{Name}} {{Executive__c}}", dueField: "Close_Date__c", priorityField: "Stage__c", fieldMap: [{ fieldId: 1, sfField: "Amount__c" }], assigneeField: "OwnerId" }), FIELDS);
    expect(read.sort()).toEqual(["Amount__c", "Close_Date__c", "Executive__c", "Executive__r.Name", "Name", "OwnerId", "Stage__c"].sort());
  });
  it("priority from a value map (else the default), due day from a date or date-time", () => {
    const rule = def({ priorityField: "Stage__c", priorityMap: [{ value: "won", priority: "HIGH" }], priorityDefault: "ELEVATED" });
    expect(priorityFor(rule, record, FIELDS)).toBe("HIGH");
    expect(priorityFor(rule, { ...record, Stage__c: "New" }, FIELDS)).toBe("ELEVATED");
    expect(dueDayFrom(def({ dueField: "Close_Date__c" }), record, FIELDS)).toBe("2026-12-31");
    expect(dueDayFrom(def({ dueField: "CreatedDate" }), { CreatedDate: "2026-12-28T20:00:00.000+0000" }, FIELDS)).toBe("2026-12-29");
    expect(dueDayFrom(def({ dueField: "Close_Date__c" }), { Close_Date__c: null }, FIELDS)).toBeNull();
  });
  it("Open in Salesforce only for a Salesforce address, object and id", () => {
    expect(recordUrl("https://demo.my.salesforce.com", "Demo_Order__c", "a0X000000000001AAA")).toBe("https://demo.my.salesforce.com/lightning/r/Demo_Order__c/a0X000000000001AAA/view");
    expect(recordUrl("https://evil.example.com", "Demo_Order__c", "a0X000000000001AAA")).toBeNull();
    expect(recordUrl("https://demo.my.salesforce.com", "Demo_Order__c", "../x")).toBeNull();
  });
});

describe("the describe's denylist", () => {
  it("never offers secret, identity, bank, KYC or encrypted fields, nor unusable types", () => {
    const fields = toRuleFields([
      { name: "Name", label: "Name", type: "string" },
      { name: "Password__c", label: "Password", type: "string" },
      { name: "Session_ID__c", label: "Session ID", type: "string" },
      { name: "Aadhar_Number__c", label: "Aadhar Number", type: "string" },
      { name: "PAN_Number__c", label: "PAN Number", type: "string" },
      { name: "Party_Bank_Account_Number__c", label: "Party Bank Account Number", type: "string" },
      { name: "Bank_IFSC_Code__c", label: "Bank IFSC Code", type: "string" },
      { name: "Date_Of_Birth__c", label: "Date Of Birth", type: "date" },
      { name: "Secret_Note__c", label: "Note", type: "encryptedstring" },
      { name: "Location__c", label: "Location", type: "location" },
      { name: "Innocent__c", label: "Customer KYC details", type: "string" },
      { name: "Stage__c", label: "Stage", type: "picklist", picklistValues: [{ value: "New", label: "New", active: true }, { value: "Old", label: "Old", active: false }] },
    ]);
    expect(fields.map((item) => item.name)).toEqual(["Name", "Stage__c"]);
    expect(fields[1]!.picklist).toEqual([{ value: "New", label: "New" }]);
  });
});

describe("the builder's checks and the rule vocabulary", () => {
  const ctx: CheckContext = { sectionIds: [11], fields: [{ id: 5, name: "Order value", type: "NUMBER", options: [] }], formIds: [], activePeople: new Set([7]), targetProjects: new Map(), maxSteps: 20, salesforceFields: FIELDS };
  it("the definition parses and a new one starts sensible", () => {
    expect(salesforceTriggerSchema.safeParse(NEW_SALESFORCE_TRIGGER).success).toBe(true);
    expect(salesforceTriggerSchema.safeParse({ ...NEW_SALESFORCE_TRIGGER, everyMinutes: 2 }).success).toBe(false);
    expect(salesforceTriggerSchema.safeParse({ ...NEW_SALESFORCE_TRIGGER, object: "Bad Object" }).success).toBe(false);
    expect(NEW_SALESFORCE_TRIGGER).toMatchObject({ onlyNew: true, everyMinutes: 15, onChange: "NOTHING" });
  });
  it("a Salesforce rule needs no steps, but an object and a title; problems name the field", () => {
    const rule = (salesforce: SalesforceTrigger) => checkRule("SF", { ...EMPTY_DEFINITION, trigger: { type: "SALESFORCE_RECORD", salesforce } }, ctx);
    expect(rule(def())).toEqual([]);
    expect(rule(def({ object: null }))[0]!.message).toBe("Choose the Salesforce object to watch.");
    expect(rule(def({ title: " " }))[0]!.message).toMatch(/title/);
    expect(rule(def({ title: "{{Password__c}}" }))[0]!.message).toBe("{{Password__c}} isn't a readable field of this object.");
    expect(rule(def({ conditions: [{ field: "Amount__c", op: "GT", value: "lots" }] }))[0]!.message).toBe("Enter a number.");
    expect(rule(def({ dueField: "Name" }))[0]!.message).toMatch(/date/);
    expect(rule(def({ sectionId: 99 }))[0]!.message).toMatch(/section/);
    expect(rule(def({ fallbackUserId: 8 }))[0]!.message).toMatch(/active person/);
    expect(rule(def({ fieldMap: [{ fieldId: 6, sfField: "Amount__c" }] }))[0]!.message).toMatch(/Map record fields/);
    expect(rule(def({ assigneeField: "Amount__c" }))[0]!.message).toMatch(/assignee/);
    // Without the describe (not loaded yet), only the basics.
    expect(checkRule("SF", { ...EMPTY_DEFINITION, trigger: { type: "SALESFORCE_RECORD", salesforce: def({ title: "{{Password__c}}" }) } }, { ...ctx, salesforceFields: null })).toEqual([]);
  });
  it("describes the trigger", () => {
    const names = { sections: new Map(), people: new Map(), fields: new Map(), projects: new Map(), forms: new Map() };
    expect(describeTrigger({ type: "SALESFORCE_RECORD", salesforce: def({ conditions: [{ field: "Stage__c", op: "EQ", value: "Won" }], everyMinutes: 30 }) }, names)).toBe("A Salesforce Demo_Order__c record matches 1 condition, checked every 30 minutes");
  });
  it("a check-only problem helper", () => {
    expect(checkSalesforceTrigger(undefined, { sectionIds: [], activePeople: new Set(), projectFields: [], fields: null })).toMatch(/Set up/);
  });
});
