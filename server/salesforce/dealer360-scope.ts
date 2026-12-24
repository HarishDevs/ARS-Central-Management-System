import { assertSafe, Dealer360Refused, isAccountId } from "@/server/salesforce/dealer360-soql";
import { MAX_SCOPE_IDS } from "@/server/salesforce/dealer360-performance";

// v1.126.0 (D-754; owner, 24 Dec 2026: "Parent Account will be always at the
// customer and the Shipping Account is the consignee Account. Sub accounts will
// be the shipping accounts may be sub dealer or self … a Dropdown with search
// options to display all the sub accounts associated with this account as a
// Parent Account … additionally 'All' and 'Self' … By default 'Self'").
// Pure. The account page's account selector: Self (this account), All (this
// account and every sub-account: Accounts whose Parent Account is this one) or
// one sub-account. Every figure on every tab is read for the selected
// account(s) only; a record belongs to exactly one account (its consignee), so
// All adds each record once. Kept in the address as ?sub=self|all|<id>.

const USER_ID = /^005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
export type SubChoice = "self" | "all" | string;

export interface SubAccount {
  id: string;
  name: string;
  customerCode: string | null;
  consigneeCode: string | null;
  eligibleLimit: number | null;
  ledgerBalance: number | null;
}

export interface AccountScope {
  sub: SubChoice; // what is selected (an unknown id falls back to "self")
  label: string; // "Self", "All (n accounts)" or the sub-account's name
  ids: string[]; // the account ids every query is read for
  account: SubAccount | null; // the selected sub-account (Eligible Limit / Ledger Balance come from it)
  options: SubAccount[]; // the sub-accounts offered
  capped: boolean; // more sub-accounts than are offered
}

export const MAX_SUB_ACCOUNTS = MAX_SCOPE_IDS - 1;

export function parseSub(value: string | string[] | undefined): SubChoice {
  const one = (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
  if (one === "all") return "all";
  return isAccountId(one) ? one : "self";
}

// The sub-accounts of an account, in name order. Under OWN scope only those the person's Salesforce user owns.
export function buildSubAccountsSoql(id: string, readable: ReadonlySet<string>, ownerId: string | null): string {
  if (!isAccountId(id)) throw new Dealer360Refused("Not an account id.");
  if (ownerId !== null && !USER_ID.test(ownerId)) throw new Dealer360Refused("Unexpected Salesforce user id.");
  if (!readable.has("ParentId")) throw new Dealer360Refused("Sub-accounts can't be read.");
  const columns = ["Id", "Name", ...["Customer_Code__c", "Consignee_Code__c", "Eligible_Limit__c", "Ledger_Balance__c"].filter((name) => readable.has(name))];
  const where = [`ParentId = '${id}'`];
  if (ownerId !== null) where.push(`OwnerId = '${ownerId}'`);
  return assertSafe(`SELECT ${columns.join(", ")} FROM Account WHERE ${where.join(" AND ")} WITH USER_MODE ORDER BY Name ASC, Id ASC LIMIT ${MAX_SUB_ACCOUNTS + 1}`);
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
const numberOf = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

export function subAccountsOf(records: readonly Record<string, unknown>[], parentId: string): { accounts: SubAccount[]; capped: boolean } {
  const accounts = records
    .filter((record) => typeof record.Id === "string" && isAccountId(record.Id) && record.Id !== parentId)
    .map((record) => ({
      id: record.Id as string,
      name: text(record.Name) ?? "Account",
      customerCode: text(record.Customer_Code__c),
      consigneeCode: text(record.Consignee_Code__c),
      eligibleLimit: numberOf(record.Eligible_Limit__c),
      ledgerBalance: numberOf(record.Ledger_Balance__c),
    }))
    .filter((item, index, list) => list.findIndex((other) => other.id === item.id) === index)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return { accounts: accounts.slice(0, MAX_SUB_ACCOUNTS), capped: accounts.length > MAX_SUB_ACCOUNTS };
}

// The selection into the account ids to read. An id that isn't one of the
// offered sub-accounts (someone else's, or a typo) falls back to Self.
export function resolveScope(selfId: string, choice: SubChoice, options: SubAccount[], capped: boolean): AccountScope {
  if (choice === "all") return { sub: "all", label: `All (${options.length + 1} accounts)`, ids: [selfId, ...options.map((item) => item.id)], account: null, options, capped };
  const picked = choice !== "self" ? options.find((item) => item.id === choice) : undefined;
  if (picked) return { sub: picked.id, label: picked.name, ids: [picked.id], account: picked, options, capped };
  return { sub: "self", label: "Self", ids: [selfId], account: null, options, capped };
}

// The query-string part every tab link keeps (Self is the default, so not written).
export const subParam = (sub: SubChoice): string | null => (sub === "self" ? null : sub);
