import { describe, expect, it } from "vitest";
import { parseAnalyticsQuery } from "@/server/analytics/core/query";
import { APPROVAL_QUERY_SPEC, APPROVAL_VIEW_KEYS, type ApprovalQuery } from "@/server/analytics/modules/approvals/spec";
import { decisionBand, DECISION_BANDS, legacyListQuery } from "@/server/analytics/modules/approvals/rules";
import { MODULE_QUERY_SPECS } from "@/server/analytics/modules/specs";
import { DRILL_LABEL } from "@/lib/db/repositories/analytics-more.repository";
import { METRIC_V2 } from "@/server/analytics/dictionary";

// v1.102.0 (D-544, D-545, D-546): Approval Analytics' pure parts.
describe("Approval Analytics address (D-544)", () => {
  it("reads the tab, the register's list parameters and drops anything unknown", () => {
    const query = parseAnalyticsQuery<ApprovalQuery & Record<string, unknown>>({ tab: "register", view: "overdue", q: " PR-12 ", sort: "ageing", dir: "desc", page: "3", size: "50" }, APPROVAL_QUERY_SPEC);
    expect(query).toMatchObject({ tab: "register", view: "overdue", q: "PR-12", sort: "ageing", dir: "desc", page: 3, size: 50 });
    const tampered = parseAnalyticsQuery<ApprovalQuery & Record<string, unknown>>({ tab: "admin", view: "everything", sort: "r.id; DROP", size: "100000", page: "-4", status: "PAID" }, APPROVAL_QUERY_SPEC);
    expect(tampered).toMatchObject({ tab: "overview", view: "raised", sort: null, size: 10, page: 1, status: null });
  });
  it("the module spec is the one saved views and exports read", () => {
    expect(MODULE_QUERY_SPECS.approvals).toBe(APPROVAL_QUERY_SPEC);
  });
  it("every old drill-down kind is a register view (no old link is lost)", () => {
    for (const kind of Object.keys(DRILL_LABEL)) expect(APPROVAL_VIEW_KEYS).toContain(kind);
  });
});

describe("the old drill-down list redirects to the Request Register (D-545)", () => {
  it("keeps every filter, kind → view, the column sort → the register sort", () => {
    expect(legacyListQuery({ kind: "pending", scope: "ORGANISATION", period: "90d", type: "7", department: "3", step: "Finance", sortBy: "raiser", dir: "desc" })).toEqual({ scope: "ORGANISATION", period: "90d", type: "7", department: "3", step: "Finance", tab: "register", view: "pending", sort: "raiser", dir: "desc" });
  });
  it("no kind: the register's default list; an unknown sort is dropped with its direction", () => {
    expect(legacyListQuery({ sortBy: "nope", dir: "desc", board: "approvals" })).toEqual({ tab: "register" });
  });
});

describe("response-time bands (D-544)", () => {
  it("every decision falls in exactly one band, edges go up", () => {
    expect(decisionBand(0)).toBe("lt4h");
    expect(decisionBand(3.99)).toBe("lt4h");
    expect(decisionBand(4)).toBe("4to8h");
    expect(decisionBand(24)).toBe("1to2d");
    expect(decisionBand(167.9)).toBe("3to7d");
    expect(decisionBand(10_000)).toBe("gt7d");
    expect(DECISION_BANDS).toHaveLength(7);
  });
});

describe("dictionary (D-546)", () => {
  it("every metric key the Approval Analytics tiles use exists, with a direction", () => {
    for (const key of ["raised", "approved", "rejected", "withdrawn", "open_requests", "pending_requests", "x_approval_completion", "avg_cycle_hours", "median_cycle_hours", "rework_rate", "avg_decision_hours", "a_median_decision_hours", "on_time_rate", "sla_status", "overdue_tasks", "a_hold_hours", "decisions", "due_today", "due_week", "sent_back", "approval_rate", "first_pass_rate", "withdrawal_rate", "amendments", "stuck", "pending_tasks", "overdue_requests", "blocked"]) {
      expect(METRIC_V2[key], key).toBeDefined();
    }
    expect(METRIC_V2.a_median_decision_hours!.direction).toBe("down_good");
    expect(METRIC_V2.a_hold_hours!.reliability).toBe("Partial");
    expect(METRIC_V2.raised!.drill).toBe("approvals:register:raised");
  });
});
