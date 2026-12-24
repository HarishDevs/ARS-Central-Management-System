import "server-only";
import {
  API_VERSION,
  salesforceGet,
} from "@/server/ai/connectors/salesforce-auth";
import { describeObject } from "@/server/ai/connectors/salesforce-query";
import { displayValue } from "@/features/dealer360/format";
import {
  isAccountId,
  lightningUrl,
  type FieldValue,
} from "@/server/salesforce/dealer360-soql";
import {
  buildHistorySoql,
  derivedEvents,
  historyEvents,
  historyFields,
  relatedRecordUrl,
  type Activity,
} from "@/server/salesforce/dealer360-analysis";

// v1.122.0 (D-720..D-727): the Overview's two extra reads, after the account
// itself was found (so OWN scope is already checked; the invoice query adds
// the owner condition as well). Each is cached with the account (same key,
// same 3 minutes, and Refresh renews it). Neither can break the page: if
// Salesforce refuses or fails, the chart falls back to the yearly figures and
// the activity to the account's own dates.
// v1.126.0 (D-755): the Overview's month-by-month chart now comes from the
// Target vs Actual figures (dealer360-performance), so the invoice read that
// was here (D-721) is gone; Recent Activity is read only on the All Details tab.
export interface Insights {
  activity: Activity;
  links: {
    parent: string | null;
    visit: string | null;
    employee: string | null;
    mde: string | null;
  };
}

type Cache = <T>(key: string, load: () => Promise<T>) => Promise<T>;
const path = (soql: string) =>
  `/services/data/${API_VERSION}/query?q=${encodeURIComponent(soql)}`;
const records = async (soql: string) =>
  ((await salesforceGet(path(soql))) as { records?: Record<string, unknown>[] })
    .records ?? [];

// The fields of an object the connected user may read, or null when it can't
// be read. Kept with the account's cache (also "not readable"), so an object
// Salesforce hides isn't asked about again on every account opened.
const fieldsOf = (cache: Cache, object: string): Promise<string[] | null> =>
  cache(`describe:${object}`, async () => {
    try {
      return (await describeObject(object)).map((field) => field.name);
    } catch {
      return null;
    }
  });

export async function loadInsights(
  input: {
    id: string;
    ownerId: string | null;
    record: Record<string, unknown>;
    values: Record<string, FieldValue>;
    readable: ReadonlySet<string>;
    instanceUrl: string;
    now?: Date;
    lite?: boolean; // v1.123.0 (D-728): links only, no history query (v1.126.0: every tab but All Details)
  },
  cache: Cache,
): Promise<Insights> {
  const { id, record, values, readable, instanceUrl } = input; // ownerId: kept in the input for the callers; the history read is by account id
  const lite = input.lite === true;
  const [activity] = await Promise.all([
    (async (): Promise<Activity> => {
      const derived: Activity = {
        source: "DERIVED",
        events: derivedEvents(values),
      };
      if (lite) return derived;
      try {
        const historyFieldNames = await fieldsOf(cache, "AccountHistory");
        if (!historyFieldNames) return derived;
        const historyReadable = new Set(historyFieldNames);
        if (
          !["Field", "OldValue", "NewValue", "CreatedDate"].every((name) =>
            historyReadable.has(name),
          )
        )
          return derived;
        const fields = historyFields(readable);
        const rows = await cache(`history:${id}`, () =>
          records(buildHistorySoql(id, fields)),
        );
        const events = historyEvents(rows, fields, displayValue);
        return events.length ? { source: "HISTORY", events } : derived;
      } catch {
        return derived; // history off, not readable, or Salesforce busy: the account's own dates
      }
    })(),
  ]);
  const accountUrl = lightningUrl(
    instanceUrl,
    id,
    process.env.E2E_LOCAL_HTTP === "1",
  );
  const parentId =
    typeof record.ParentId === "string" && isAccountId(record.ParentId)
      ? record.ParentId
      : null;
  return {
    activity,
    links: {
      parent:
        parentId && readable.has("ParentId")
          ? `/users/dealer-360/${parentId}`
          : null,
      visit: readable.has("Last_Visit_Detail__c")
        ? relatedRecordUrl(accountUrl, "Visit__c", record.Last_Visit_Detail__c)
        : null,
      // v1.126.0: the Executive object's records (Assigned Sales Executive, Assigned MDE/BD).
      employee: readable.has("Employee__c")
        ? relatedRecordUrl(accountUrl, "Employee__c", record.Employee__c)
        : null,
      mde: readable.has("MDE__c")
        ? relatedRecordUrl(accountUrl, "Employee__c", record.MDE__c)
        : null,
    },
  };
}
