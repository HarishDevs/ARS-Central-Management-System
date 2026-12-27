// v1.130.0 (D-828): a made-up Salesforce org for the Salesforce-rule tests
// (integration: as a stubbed fetch; e2e: behind tests/e2e/mock-salesforce.ts).
// Never real records: demo orders, demo users and demo executives only. It
// answers the object list, describes, and the SOQL the rules build (the few
// clauses they write), and records every query it received so tests can
// check that no secret field was ever asked for. Every order carries a fake
// password and PAN on purpose: the app must never read them.
export const FAKE_INSTANCE = "https://demo-org.my.salesforce.com";
export const ORDER_OBJECT = "Demo_Order__c";
export const userId = (n: number) => `005DEMO${String(n).padStart(8, "0")}AAA`;
export const executiveId = (n: number) => `a0EDEMO${String(n).padStart(8, "0")}AAA`;
export const orderId = (n: number) => `a0XDEMO${String(n).padStart(8, "0")}AAA`;

const f = (name: string, type: string, extra: Record<string, unknown> = {}) => ({ name, label: name.replace(/__c$/, "").replace(/_/g, " "), type, filterable: type !== "textarea", referenceTo: [], relationshipName: null, picklistValues: [], ...extra });
export const ORDER_DESCRIBE = {
  name: ORDER_OBJECT,
  label: "Demo Order",
  queryable: true,
  fields: [
    f("Id", "id", { label: "Record ID" }),
    f("Name", "string", { label: "Order Number" }),
    f("Stage__c", "picklist", { label: "Stage", picklistValues: [{ value: "New", label: "New", active: true }, { value: "Approved", label: "Approved", active: true }, { value: "Urgent", label: "Urgent", active: true }] }),
    f("Amount__c", "currency", { label: "Amount" }),
    f("Delivery_Date__c", "date", { label: "Delivery Date" }),
    f("Notes__c", "textarea", { label: "Notes" }),
    f("OwnerId", "reference", { label: "Owner ID", referenceTo: ["Group", "User"], relationshipName: "Owner" }),
    f("Executive__c", "reference", { label: "Executive", referenceTo: ["Employee__c"], relationshipName: "Executive__r" }),
    f("Password__c", "string", { label: "Password" }),
    f("PAN_Number__c", "string", { label: "PAN Number" }),
    f("CreatedDate", "datetime", { label: "Created Date" }),
    f("SystemModstamp", "datetime", { label: "System Modstamp" }),
  ],
};
export const EMPLOYEE_DESCRIBE = {
  name: "Employee__c",
  label: "Executive",
  queryable: true,
  fields: [f("Id", "id"), f("Name", "string", { label: "Employee Code" }), f("Email_Address__c", "email", { label: "Email Address" }), f("Employee_Code__c", "string", { label: "Employee Code" }), f("Password__c", "string", { label: "Password" }), f("SystemModstamp", "datetime")],
};
const NO_STAMP_DESCRIBE = { name: "Demo_Static__c", label: "Demo Static", queryable: true, fields: [f("Id", "id"), f("Name", "string")] };
export const OBJECTS = [
  { name: ORDER_OBJECT, label: "Demo Order", queryable: true },
  { name: "Employee__c", label: "Executive", queryable: true },
  { name: "Demo_Static__c", label: "Demo Static", queryable: true },
  { name: "Demo_Order__Share", label: "Share", queryable: true },
];

export interface FakeOrder {
  Id: string;
  Name: string;
  Stage__c: string;
  Amount__c: number;
  Delivery_Date__c: string | null;
  OwnerId: string;
  Owner: { Email: string; Name: string };
  Executive__c: string | null;
  Executive__r: { Name: string; Email_Address__c: string | null; Employee_Code__c: string | null } | null;
  Password__c: string;
  PAN_Number__c: string;
  CreatedDate: string;
  SystemModstamp: string;
}
export function demoOrder(n: number, patch: Partial<FakeOrder> = {}): FakeOrder {
  return {
    Id: orderId(n),
    Name: `DEMO-ORD-${String(n).padStart(3, "0")}`,
    Stage__c: "Approved",
    Amount__c: 1000 * n,
    Delivery_Date__c: "2027-01-15",
    OwnerId: userId(1),
    Owner: { Email: "demo.owner@example.test", Name: "Demo Owner" },
    Executive__c: null,
    Executive__r: null,
    Password__c: "fake-password-never-read",
    PAN_Number__c: "FAKEP0000Z",
    CreatedDate: "2026-12-20T05:30:00.000+0000",
    SystemModstamp: `2026-12-20T05:${String(30 + (n % 29)).padStart(2, "0")}:00.000+0000`,
    ...patch,
  };
}

// ---- the org -------------------------------------------------------------------------------
export class FakeOrg {
  orders: FakeOrder[] = [];
  received: string[] = [];
  failNext: { status: number; body: unknown } | null = null;
  failAlways: { status: number; body: unknown } | null = null;

  answer(pathAndQuery: string): { status: number; body: unknown } {
    if (this.failAlways) return this.failAlways;
    if (this.failNext) {
      const fail = this.failNext;
      this.failNext = null;
      return fail;
    }
    const url = new URL(pathAndQuery, "https://fake.local");
    const path = url.pathname;
    if (/\/sobjects$/.test(path)) return { status: 200, body: { sobjects: OBJECTS } };
    const described = /\/sobjects\/(\w+)\/describe$/.exec(path)?.[1];
    if (described) {
      const body = described === ORDER_OBJECT ? ORDER_DESCRIBE : described === "Employee__c" ? EMPLOYEE_DESCRIBE : described === "Demo_Static__c" ? NO_STAMP_DESCRIBE : null;
      return body ? { status: 200, body } : { status: 404, body: [{ errorCode: "NOT_FOUND", message: "The requested resource does not exist" }] };
    }
    if (/\/limits$/.test(path)) return { status: 200, body: { DailyApiRequests: { Max: 100000, Remaining: 99999 } } };
    if (/\/query$/.test(path)) {
      const soql = url.searchParams.get("q") ?? "";
      this.received.push(soql);
      return { status: 200, body: this.query(soql) };
    }
    return { status: 404, body: [{ errorCode: "NOT_FOUND", message: "Not in the fake org." }] };
  }

  query(soql: string): { totalSize: number; done: boolean; records: Record<string, unknown>[] } {
    if (!soql.includes(`FROM ${ORDER_OBJECT}`)) return { totalSize: 0, done: true, records: [] };
    let rows = [...this.orders];
    const iso = (value: string) => new Date(value.replace(/([+-]\d{2})(\d{2})$/, "$1:$2")).getTime();
    const id = /WHERE Id = '(\w+)'/.exec(soql)?.[1];
    if (id) rows = rows.filter((row) => row.Id === id);
    for (const match of soql.matchAll(/\b(\w+__c) = '((?:\\.|[^'\\])*)'/g)) rows = rows.filter((row) => String((row as unknown as Record<string, unknown>)[match[1]!]) === match[2]!.replace(/\\(.)/g, "$1"));
    for (const match of soql.matchAll(/\b(\w+__c) > (-?\d+(?:\.\d+)?)\b(?!-)/g)) rows = rows.filter((row) => Number((row as unknown as Record<string, unknown>)[match[1]!]) > Number(match[2]));
    const since = /AND SystemModstamp > (\S+Z)(?: |$)/.exec(soql) ?? /WHERE SystemModstamp > (\S+Z)(?: |$)/.exec(soql);
    if (since && !since[0].includes("OR")) rows = rows.filter((row) => iso(row.SystemModstamp) > iso(since[1]!));
    const keyset = /\(SystemModstamp > (\S+Z) OR \(SystemModstamp = \S+Z AND Id > '(\w+)'\)\)/.exec(soql);
    if (keyset) {
      const at = iso(keyset[1]!);
      rows = rows.filter((row) => iso(row.SystemModstamp) > at || (iso(row.SystemModstamp) === at && row.Id > keyset[2]!));
    }
    if (soql.startsWith("SELECT COUNT()")) return { totalSize: rows.length, done: true, records: [] };
    rows.sort((a, b) => iso(a.SystemModstamp) - iso(b.SystemModstamp) || a.Id.localeCompare(b.Id));
    const limit = Number(/LIMIT (\d+)/.exec(soql)?.[1] ?? 2000);
    const select = (/^SELECT (.*?) FROM/.exec(soql)?.[1] ?? "Id").split(",").map((item) => item.trim());
    const records = rows.slice(0, limit).map((row) => {
      const out: Record<string, unknown> = { attributes: { type: ORDER_OBJECT } };
      const source = row as unknown as Record<string, unknown>;
      for (const item of select) {
        const [top, sub] = item.split(".");
        if (!sub) out[top!] = source[top!] ?? null;
        else {
          const related = source[top!] as Record<string, unknown> | null;
          if (related === null || related === undefined) out[top!] = null;
          else out[top!] = { ...((out[top!] as Record<string, unknown>) ?? {}), [sub]: related[sub] ?? null };
        }
      }
      return out;
    });
    return { totalSize: rows.length, done: true, records };
  }

  // A fetch stand-in for `${FAKE_INSTANCE}/services/data/...`.
  fetch = (async (input: RequestInfo | URL): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (!url.startsWith(FAKE_INSTANCE)) return new Response(JSON.stringify([{ errorCode: "NOT_FOUND" }]), { status: 404 });
    const { status, body } = this.answer(url.slice(FAKE_INSTANCE.length));
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}
