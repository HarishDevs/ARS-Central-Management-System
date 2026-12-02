import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { knownParams, parseAnalyticsQuery } from "@/server/analytics/core/query";
import { cleanViewQuery } from "@/server/analytics/core/views";
import {
  deliveryRate,
  failureRate,
  infoLifecycle,
  INFO_QUERY_SPEC,
  INFO_RVIEW_KEYS,
  INFO_STATE_KEYS,
  INFO_TAB_KEYS,
  INFO_VIEW_KEYS,
  isDeliverySort,
  isEmployeeSort,
  isItemSort,
  isRecipientSort,
  type InfoQuery,
} from "@/server/analytics/modules/information/spec";
import { deliveryViewCondition, infoFilterCondition, itemViewCondition, recipientViewCondition } from "@/lib/db/repositories/analytics-information.repository";
import { INFO_METRICS_V1103 } from "@/server/analytics/dictionary/information";
import { CENTER_METRICS } from "@/server/analytics/center-metrics";

// v1.103.0 (D-558..D-560): Information Analytics on the shared foundation:
// the address (whitelists and tampering), the list conditions, the lifecycle
// rule, the delivery rates (email is never a failure) and the new dictionary
// entries.
const parse = (raw: Record<string, string | undefined>) => parseAnalyticsQuery<InfoQuery>(raw, INFO_QUERY_SPEC);

describe("Information Analytics address (INFO_QUERY_SPEC)", () => {
  it("defaults: Overview, Last 30 days, the records published in the period, page 1 of 10", () => {
    expect(INFO_TAB_KEYS).toEqual(["overview", "ack", "delivery", "register"]);
    expect(INFO_QUERY_SPEC.defaultPeriod).toBe("30d");
    expect(parse({})).toEqual({
      tab: "overview",
      typeId: null,
      senderId: null,
      departmentId: null,
      ackRequired: null,
      list: "items",
      view: "published",
      state: null,
      rview: "eligible",
      basis: "sent",
      infoId: null,
      recipientDepartmentId: null,
      recipientId: null,
      age: "",
      dview: "all",
      channel: null,
      q: "",
      sort: null,
      dir: "asc",
      page: 1,
      size: 10,
    });
  });

  it("reads every filter and drops anything not on the whitelist", () => {
    expect(
      parse({ tab: "register", itype: "4", sender: "9", dept: "0", ackreq: "yes", list: "recipients", view: "low_ack", state: "EXPIRED", rview: "pending_now", basis: "received", info: "77", rdept: "0", rperson: "12", age: "le3", dview: "failed", channel: "WHATSAPP", q: "  circular  ", sort: "age", dir: "desc", page: "3", size: "50" }),
    ).toEqual({
      tab: "register",
      typeId: 4,
      senderId: 9,
      departmentId: 0,
      ackRequired: "yes",
      list: "recipients",
      view: "low_ack",
      state: "EXPIRED",
      rview: "pending_now",
      basis: "received",
      infoId: 77,
      recipientDepartmentId: 0,
      recipientId: 12,
      age: "le3",
      dview: "failed",
      channel: "WHATSAPP",
      q: "circular",
      sort: "age",
      dir: "desc",
      page: 3,
      size: 50,
    });
    const tampered = parse({ tab: "admin", itype: "-1", sender: "0", dept: "1 OR 1=1", ackreq: "maybe", list: "users", view: "deleted", state: "BINNED", rview: "everyone", basis: "all", info: "x", rdept: "-2", channel: "SMS", dview: "secret", sort: "i.id; DROP", size: "5000", page: "-4" });
    expect(tampered).toMatchObject({ tab: "overview", typeId: null, senderId: null, departmentId: null, ackRequired: null, list: "items", view: "published", state: null, rview: "eligible", basis: "sent", infoId: null, recipientDepartmentId: null, channel: null, dview: "all", sort: null, size: 10, page: 1 });
    expect(parse({ q: "x".repeat(300) }).q).toHaveLength(100);
    expect(parse({ age: "le3; DROP TABLE" }).age).toHaveLength(8); // never reaches SQL as text: matched to the buckets
  });

  it("saved views keep the module's own filters only (never the page)", () => {
    expect(cleanViewQuery({ scope: "TEAM", itype: "3", ackreq: "yes", page: "2", board: "information", evil: "1", tab: "register", list: "recipients", basis: "received", q: "policy" }, INFO_QUERY_SPEC)).toEqual({ scope: "TEAM", itype: "3", ackreq: "yes", tab: "register", list: "recipients", basis: "received", q: "policy" });
    for (const param of ["itype", "sender", "dept", "ackreq", "list", "view", "state", "rview", "basis", "info", "rdept", "rperson", "age", "dview", "channel", "q", "sort", "dir", "size"]) expect(knownParams(INFO_QUERY_SPEC)).toContain(param);
  });

  it("each list's sorts are told apart", () => {
    expect(isItemSort("rate")).toBe(true);
    expect(isItemSort("person")).toBe(false);
    expect(isRecipientSort("age")).toBe(true);
    expect(isRecipientSort("rate")).toBe(false);
    expect(isDeliverySort("channel")).toBe(true);
    expect(isEmployeeSort("hours")).toBe(true);
    expect(isEmployeeSort(null)).toBe(false);
  });
});

describe("Lifecycle and delivery rules", () => {
  it("Expired and Scheduled are worked out from the India dates; other states are the stored status", () => {
    const today = "2026-12-02";
    expect(infoLifecycle({ status: "PUBLISHED", effectiveOn: null, expiresOn: null }, today)).toBe("ACTIVE");
    expect(infoLifecycle({ status: "PUBLISHED", effectiveOn: null, expiresOn: "2026-12-02" }, today)).toBe("ACTIVE"); // expires at the end of its day
    expect(infoLifecycle({ status: "PUBLISHED", effectiveOn: null, expiresOn: "2026-12-01" }, today)).toBe("EXPIRED");
    expect(infoLifecycle({ status: "PUBLISHED", effectiveOn: "2026-12-03", expiresOn: null }, today)).toBe("SCHEDULED");
    expect(infoLifecycle({ status: "WITHDRAWN", effectiveOn: null, expiresOn: "2020-01-01" }, today)).toBe("WITHDRAWN");
    expect(infoLifecycle({ status: "DRAFT", effectiveOn: null, expiresOn: null }, today)).toBe("DRAFT");
    expect(INFO_STATE_KEYS).toEqual(["DRAFT", "SCHEDULED", "ACTIVE", "EXPIRED", "WITHDRAWN", "ARCHIVED"]);
  });

  it("email has no delivery rate (Not applicable), never a failure; WhatsApp uses receipts", () => {
    expect(deliveryRate("EMAIL", 10, 0)).toBeNull();
    expect(deliveryRate("WHATSAPP", 10, 7)).toBe(70);
    expect(deliveryRate("WHATSAPP", 0, 0)).toBeNull();
    expect(failureRate(9, 1)).toBe(10);
    expect(failureRate(0, 0)).toBeNull();
    expect(deliveryViewCondition("failed")).toBe("nd.status = 'FAILED'");
    expect(deliveryViewCondition("sent")).not.toContain("FAILED");
    expect(deliveryViewCondition("skipped")).toBe("nd.status = 'SKIPPED'");
  });
});

describe("List conditions", () => {
  const from = new Date("2026-11-01T00:00:00Z");
  const to = new Date("2026-12-01T00:00:00Z");
  it("period lists carry the period; now lists don't; drafts are never published", () => {
    for (const view of INFO_VIEW_KEYS) {
      const condition = itemViewCondition(view, from, to);
      expect(condition.params.length, view).toBe(["published", "ack_required", "withdrawn"].includes(view) ? 2 : 0);
    }
    expect(itemViewCondition("published", from, to).sql).toContain("'PUBLISHED', 'WITHDRAWN', 'ARCHIVED'");
    expect(itemViewCondition("published", from, to).sql).not.toContain("DRAFT");
    for (const view of INFO_RVIEW_KEYS) expect(recipientViewCondition(view, from, to).params.length, view).toBe(view === "pending_now" ? 0 : 2);
    expect(recipientViewCondition("acked", from, to).sql).toContain("acknowledged_at IS NOT NULL");
    expect(recipientViewCondition("pending", from, to).sql).toContain("acknowledged_at IS NULL");
  });

  it("the filters are one narrowing condition with bound values", () => {
    expect(infoFilterCondition({ typeId: null, senderId: null, departmentId: null, ackRequired: null })).toEqual({ sql: "TRUE", params: [] });
    const all = infoFilterCondition({ typeId: 4, senderId: 9, departmentId: 0, ackRequired: "no" });
    expect(all.params).toEqual([4, 9]);
    expect(all.sql).toContain("ic.department_id IS NULL");
    expect(all.sql).toContain("i.ack_required = FALSE");
    expect(infoFilterCondition({ typeId: null, senderId: null, departmentId: 5, ackRequired: "yes" })).toEqual({ sql: "ic.department_id = ? AND i.ack_required = TRUE", params: [5] });
  });
});

describe("Dictionary entries (v1.103.0)", () => {
  it("every new metric states its direction, time basis and drill-down, with a unique key", () => {
    const existing = new Set(CENTER_METRICS.map((metric) => metric.key));
    const keys = INFO_METRICS_V1103.map((metric) => metric.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const metric of INFO_METRICS_V1103) {
      expect(existing.has(metric.key), metric.key).toBe(false);
      expect(metric.board).toBe("Information analytics");
      expect(metric.direction, metric.key).toMatch(/^(up_good|down_good|neutral)$/);
      expect(metric.timeBasis, metric.key).toBeDefined();
      expect(metric.drill, metric.key).toMatch(/^(information:|none)/);
    }
    expect(INFO_METRICS_V1103.find((metric) => metric.key === "i2_email_confirmation")?.reliability).toBe("Unavailable");
    expect(INFO_METRICS_V1103.find((metric) => metric.key === "i2_delivery_failed")?.direction).toBe("down_good");
  });

  it("every metric key the page shows is in the dictionary", () => {
    const page = readFileSync(path.resolve(__dirname, "../../features/analytics/modules/information/InformationAnalytics.tsx"), "utf8");
    const shown = [...page.matchAll(/metric="([a-z0-9_]+)"/g)].map((match) => match[1]!);
    const known = new Set([...CENTER_METRICS, ...INFO_METRICS_V1103].map((metric) => metric.key));
    expect(shown.length).toBeGreaterThan(10);
    for (const key of shown) expect(known.has(key), key).toBe(true);
  });
});
