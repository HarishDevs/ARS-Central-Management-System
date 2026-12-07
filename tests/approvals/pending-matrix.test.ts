import { describe, expect, it } from "vitest";
import { buildMatrix, comparePriority, endOfIndiaDay, pendingTrend, PRIORITY_HIDDEN, PRIORITY_NONE, stateAt, trendDays, trendStateOfStatus, type TrendRequest } from "@/server/approvals/pending-matrix";
import { matrixScopes, pickMatrixScope, registerHref } from "@/server/approvals/pending-overview";
import type { Scope } from "@/server/analytics/scope";

// v1.113.0 (D-655..D-658): the pending approvals matrix and its daily trend.
describe("buildMatrix", () => {
  it("rows = the owner's four always, then others; columns A–Z with No department last; totals add up", () => {
    const matrix = buildMatrix([
      { departmentId: 2, departmentName: "Purchase", priority: "Critical", count: 3 },
      { departmentId: 1, departmentName: "Accounts", priority: "Critical", count: 1 },
      { departmentId: 1, departmentName: "Accounts", priority: "Normal", count: 4 },
      { departmentId: null, departmentName: null, priority: null, count: 2 },
      { departmentId: 2, departmentName: "Purchase", priority: "High", count: 1 },
      { departmentId: 2, departmentName: "Purchase", priority: PRIORITY_HIDDEN, count: 1 },
      { departmentId: 3, departmentName: "Stores", priority: "Normal", count: 0 },
    ]);
    expect(matrix.rows.map((row) => row.label)).toEqual(["Critical", "Most Important", "Important", "High", "Normal", "Hidden", "No priority"]);
    expect(matrix.columns.map((column) => column.label)).toEqual(["Accounts", "Purchase", "No department"]);
    expect(matrix.rows[0]).toMatchObject({ key: "Critical", total: 4, cells: { "1": 1, "2": 3 } });
    expect(matrix.rows[1]).toMatchObject({ key: "Most Important", total: 0 });
    expect(matrix.rows.at(-1)).toMatchObject({ key: PRIORITY_NONE, total: 2, cells: { none: 2 } });
    expect(matrix.columnTotals).toEqual({ "1": 5, "2": 5, none: 2 });
    expect(matrix.total).toBe(12);
    expect(matrix.rows.reduce((sum, row) => sum + row.total, 0)).toBe(matrix.total);
  });
  it("is empty (total 0) with no pending requests, the four rows still listed", () => {
    const matrix = buildMatrix([]);
    expect(matrix.total).toBe(0);
    expect(matrix.columns).toEqual([]);
    expect(matrix.rows.map((row) => row.key)).toEqual(["Critical", "Most Important", "Important", "Normal"]);
  });
  it("orders unknown labels after the known ones, A–Z", () => {
    expect(["Zed", "Normal", "Alpha", "Critical"].sort(comparePriority)).toEqual(["Critical", "Normal", "Alpha", "Zed"]);
  });
});

describe("pending trend (events → state at the end of each India day)", () => {
  const now = new Date("2026-12-07T06:30:00Z"); // 7 Dec 2026, 12:00 India
  const at = (iso: string) => new Date(iso);
  it("days: the last N India days ending today; end of day is 23:59:59.999 IST", () => {
    expect(trendDays(now, 3)).toEqual(["2026-12-05", "2026-12-06", "2026-12-07"]);
    expect(endOfIndiaDay("2026-12-05").toISOString()).toBe("2026-12-05T18:29:59.999Z");
  });
  it("open from raised; sent back is not pending; resubmitted is; approved closes; reopened opens", () => {
    const request: TrendRequest = {
      id: 1,
      submittedAt: at("2026-12-01T04:00:00Z"),
      priority: "Critical",
      events: [
        { type: "RESUBMITTED", at: at("2026-12-03T05:00:00Z") },
        { type: "CHANGES_REQUESTED", at: at("2026-12-02T05:00:00Z") },
        { type: "PUT_ON_HOLD", at: at("2026-12-03T06:00:00Z") },
        { type: "INSTANCE_APPROVED", at: at("2026-12-04T05:00:00Z") },
        { type: "REOPENED", at: at("2026-12-06T05:00:00Z") },
      ],
    };
    const sorted = { ...request, events: [...request.events].sort((a, b) => a.at.getTime() - b.at.getTime()) };
    expect(stateAt(sorted, at("2026-11-30T00:00:00Z"))).toBeNull();
    expect(stateAt(sorted, endOfIndiaDay("2026-12-01"))).toBe("OPEN");
    expect(stateAt(sorted, endOfIndiaDay("2026-12-02"))).toBe("BACK");
    expect(stateAt(sorted, endOfIndiaDay("2026-12-03"))).toBe("OPEN"); // on hold is still pending
    expect(stateAt(sorted, endOfIndiaDay("2026-12-04"))).toBe("CLOSED");
    expect(stateAt(sorted, endOfIndiaDay("2026-12-06"))).toBe("OPEN");
    const trend = pendingTrend([request], now, 7);
    expect(trend.map((point) => point.total)).toEqual([1, 0, 1, 0, 0, 1, 1]);
    expect(trend[0]).toMatchObject({ day: "2026-12-01", byPriority: { Critical: 1 } });
  });
  it("counts by priority; rejected and withdrawn close; recalled is with the requester; today is taken at now", () => {
    const requests: TrendRequest[] = [
      { id: 1, submittedAt: at("2026-12-05T04:00:00Z"), priority: "Normal", events: [{ type: "INSTANCE_REJECTED", at: at("2026-12-06T04:00:00Z") }] },
      { id: 2, submittedAt: at("2026-12-05T04:00:00Z"), priority: null, events: [{ type: "WITHDRAWN", at: at("2026-12-07T08:00:00Z") }] }, // after now: still pending today
      { id: 3, submittedAt: at("2026-12-06T04:00:00Z"), priority: "Normal", events: [{ type: "RECALLED", at: at("2026-12-06T05:00:00Z") }] },
      { id: 4, submittedAt: at("2026-12-07T07:00:00Z"), priority: "Normal", events: [] }, // raised after now
    ];
    const trend = pendingTrend(requests, now, 3);
    expect(trend.map((point) => point.total)).toEqual([2, 1, 1]);
    expect(trend[0]!.byPriority).toEqual({ Normal: 1, [PRIORITY_NONE]: 1 });
    expect(trend[2]!.byPriority).toEqual({ [PRIORITY_NONE]: 1 });
  });
  it("today is the request as it is now (= the matrix); closed with no closing event counts closed from closed_at", () => {
    const requests: TrendRequest[] = [
      // a Super Admin override closed it on 6 Dec: no INSTANCE_* event, but closed_at
      { id: 1, submittedAt: at("2026-12-04T04:00:00Z"), priority: "Normal", events: [], current: "CLOSED", closedAt: at("2026-12-06T05:00:00Z") },
      // sent back now, though the event replay says open
      { id: 2, submittedAt: at("2026-12-04T04:00:00Z"), priority: "Normal", events: [], current: "BACK", closedAt: null },
      { id: 3, submittedAt: at("2026-12-04T04:00:00Z"), priority: "Critical", events: [], current: "OPEN", closedAt: null },
    ];
    expect(pendingTrend(requests, now, 4).map((point) => point.total)).toEqual([3, 3, 2, 1]);
    expect(trendStateOfStatus("ON_HOLD")).toBe("OPEN");
    expect(trendStateOfStatus("CHANGES_REQUIRED")).toBe("BACK");
    expect(trendStateOfStatus("CANCELLED")).toBe("CLOSED");
  });
});

describe("matrix scope and links", () => {
  const scopes: Scope[] = [
    { kind: "MINE", label: "My requests" },
    { kind: "APPROVALS", label: "My approvals" },
    { kind: "TASKS", label: "My tasks" },
    { kind: "TEAM", label: "My team", teamIds: [1], hasReports: false },
  ];
  it("request scopes only, widest first; My team only with someone below; the address can't widen", () => {
    expect(matrixScopes(scopes).map((scope) => scope.kind)).toEqual(["APPROVALS", "MINE"]);
    expect(pickMatrixScope(scopes, undefined).kind).toBe("APPROVALS");
    expect(pickMatrixScope(scopes, "ORGANISATION").kind).toBe("APPROVALS");
    expect(pickMatrixScope(scopes, "TASKS").kind).toBe("APPROVALS");
    expect(pickMatrixScope(scopes, "MINE").kind).toBe("MINE");
    const admin: Scope[] = [...scopes, { kind: "ORGANISATION", label: "Whole organisation" }, { kind: "DEPARTMENT", label: "My department", departmentIds: [3] }];
    expect(pickMatrixScope(admin, undefined).kind).toBe("ORGANISATION");
  });
  it("a cell opens the Request Register with view, scope, department and priority", () => {
    expect(registerHref("TEAM", "3", "Most Important")).toBe("/users/analytics/approvals?scope=TEAM&tab=register&view=pending_all&department=3&priority=Most+Important");
    expect(registerHref("ORGANISATION", null, null)).toBe("/users/analytics/approvals?scope=ORGANISATION&tab=register&view=pending_all");
  });
});
