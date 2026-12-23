import { beforeEach, describe, expect, it, vi } from "vitest";

// v1.121.0 (D-719): Dealer 360's Refresh. fresh skips the 3-minute copy, reads
// Salesforce and puts the answer in the copy's place (the next ordinary read
// gets it without asking Salesforce); a second Refresh within 5 s is answered
// from that copy (COOLDOWN); a failed Refresh keeps the earlier data (UNAVAILABLE).
const state = vi.hoisted(() => ({ calls: 0, name: "Fake Traders", fail: false }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/repositories/salesforce.repository", () => ({ getConnection: async () => ({ status: "CONNECTED", instanceUrl: "https://fake-org.my.salesforce.com" }) }));
vi.mock("@/lib/db/repositories/audit.repository", () => ({ recordAudit: async () => undefined }));
vi.mock("@/server/security/limits", () => ({ overLimit: async () => false }));
vi.mock("@/server/ai/chat-access", () => ({ salesforceScopeOf: () => "ALL" }));
vi.mock("@/server/ai/connectors/salesforce-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/ai/connectors/salesforce-query")>()),
  describeObject: async () => ["Id", "Name", "Customer_Code__c", "Customer_category__c", "Status__c"].map((name) => ({ name, label: name, type: "string" })),
  salesforceUserIdFor: async () => "005000000000777AAA",
}));
vi.mock("@/server/ai/connectors/salesforce-auth", () => {
  class SalesforceUnavailable extends Error {}
  return {
    API_VERSION: "v60.0",
    SalesforceUnavailable,
    salesforceGet: async (path: string) => {
      state.calls += 1;
      if (state.fail) throw new SalesforceUnavailable("Salesforce is down (test).");
      const soql = decodeURIComponent(path.split("q=")[1] ?? "");
      if (soql.startsWith("SELECT COUNT()")) return { totalSize: 1, records: [] };
      return { totalSize: 1, records: [{ Id: "001000000000001AAA", Name: state.name, Customer_Code__c: "C-0001", Status__c: "Active" }] };
    },
  };
});

const { clearDealer360CacheForTests, getAccount, listAccounts } = await import("@/server/salesforce/dealer360");
const person = (id: number) => ({ id, email: `p${id}@example.test`, roles: ["USER"] });
const ID = "001000000000001AAA";
const query = { q: "", category: null, status: null, region: null, page: 1 };

beforeEach(() => {
  clearDealer360CacheForTests();
  state.calls = 0;
  state.name = "Fake Traders";
  state.fail = false;
  vi.useRealTimers();
});

describe("Refresh bypasses the cache and repopulates it", () => {
  it("detail: an ordinary read is cached; fresh reads Salesforce again and the next ordinary read gets the new copy", async () => {
    const first = await getAccount(person(1), ID);
    expect(first.ok && first.value.name).toBe("Fake Traders");
    expect(first.ok && first.value.refresh).toBeUndefined();
    const calls = state.calls;
    state.name = "Fake Traders Renamed";
    const cached = await getAccount(person(2), ID);
    expect(cached.ok && cached.value.name).toBe("Fake Traders");
    expect(state.calls).toBe(calls);
    const fresh = await getAccount(person(1), ID, { fresh: true });
    expect(fresh.ok && fresh.value.name).toBe("Fake Traders Renamed");
    expect(fresh.ok && fresh.value.refresh).toEqual({ status: "REFRESHED", message: "Updated just now · from Salesforce" });
    expect(state.calls).toBe(calls + 1);
    // Someone else opening it afterwards gets the refreshed copy, without asking Salesforce.
    const after = await getAccount(person(3), ID);
    expect(after.ok && after.value.name).toBe("Fake Traders Renamed");
    expect(state.calls).toBe(calls + 1);
    expect(after.ok && Date.parse(after.value.fetchedAt)).toBe(fresh.ok && Date.parse(fresh.value.fetchedAt));
  });

  it("list: fresh re-reads the rows, the count and the filter choices", async () => {
    await listAccounts(person(1), query);
    const calls = state.calls;
    const fresh = await listAccounts(person(1), query, { fresh: true });
    expect(state.calls - calls).toBe(3);
    expect(fresh.ok && fresh.value.refresh?.status).toBe("REFRESHED");
    expect(fresh.ok && typeof fresh.value.fetchedAt).toBe("string");
  });

  it("a second Refresh within 5 s is the cached copy (COOLDOWN); another person may refresh", async () => {
    await getAccount(person(1), ID, { fresh: true });
    const calls = state.calls;
    const again = await getAccount(person(1), ID, { fresh: true });
    expect(again.ok && again.value.refresh?.status).toBe("COOLDOWN");
    expect(state.calls).toBe(calls);
    const other = await getAccount(person(2), ID, { fresh: true });
    expect(other.ok && other.value.refresh?.status).toBe("REFRESHED");
  });

  it("the cooldown ends after 5 s", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await getAccount(person(1), ID, { fresh: true });
    vi.setSystemTime(Date.now() + 5_001);
    const again = await getAccount(person(1), ID, { fresh: true });
    expect(again.ok && again.value.refresh?.status).toBe("REFRESHED");
  });

  it("Salesforce unreachable on Refresh: the earlier data stays, with a notice; with nothing earlier, the usual error", async () => {
    await getAccount(person(1), ID);
    state.fail = true;
    const fresh = await getAccount(person(2), ID, { fresh: true });
    expect(fresh.ok).toBe(true);
    expect(fresh.ok && fresh.value.name).toBe("Fake Traders");
    expect(fresh.ok && fresh.value.refresh?.status).toBe("UNAVAILABLE");
    expect(fresh.ok && fresh.value.refresh?.message).toMatch(/can't be reached just now, so this is still the data read at/);
    clearDealer360CacheForTests();
    const none = await getAccount(person(3), ID, { fresh: true });
    expect(none).toMatchObject({ ok: false, code: "UNAVAILABLE" });
  });
});
