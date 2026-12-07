import { describe, expect, it } from "vitest";
import { analyticsHref, legacyAnalyticsHref, legacyAnalyticsTarget, APPROVAL_FILTERS } from "@/server/analytics/core/legacy";
import { ANALYTICS_MODULES, boardOfModule, isModuleKey, moduleOfBoard, modulesFor } from "@/server/analytics/core/registry";
import { BOARDS, boardsFor } from "@/server/analytics/center";
import { teamPeople } from "@/server/analytics/core/team";
import { cleanViewQuery, moduleOfViewTarget, viewTarget } from "@/server/analytics/core/views";
import { loadPagedRegister } from "@/server/analytics/core/register";
import { knownParams, parseAnalyticsQuery } from "@/server/analytics/core/query";
import { TICKET_QUERY_SPEC } from "@/server/analytics/modules/tickets/spec";
import { MODULE_QUERY_SPECS } from "@/server/analytics/modules/specs";
import { DICTIONARY, METRIC_V2, AGE_BUCKET_SCHEMES } from "@/server/analytics/dictionary";
import { ALL_METRICS } from "@/server/analytics/metrics";
import { autoMinWidth } from "@/features/analytics/grid/DataGrid";
import { gridRows } from "@/features/analytics/grid/sort-values";
import { PAGE_SIZES as OLD_SIZES, pageInfo as oldPageInfo } from "@/server/tickets/paging";
import { PAGE_SIZES, pageInfo } from "@/server/analytics/core/paging";

// v1.101.0 (D-532..D-541): the shared Analytics foundation's pure parts.

describe("legacy Analytics addresses keep working (D-535, owner's brief rule 15)", () => {
  it("every old board opens its module, keeping every other parameter", () => {
    const filters = { scope: "TEAM", period: "custom", from: "2026-11-01", to: "2026-11-30", compare: "LAST_YEAR" };
    for (const board of BOARDS.map((item) => item.key)) {
      const target = legacyAnalyticsTarget({ board, ...filters });
      expect(isModuleKey(target.module), board).toBe(true);
      expect(target.query).toMatchObject(filters);
      expect(target.query.board).toBeUndefined();
    }
    expect(legacyAnalyticsTarget({ board: "overview" }).module).toBe("executive");
    expect(legacyAnalyticsTarget({ board: "approvals" }).module).toBe("approvals");
    expect(legacyAnalyticsTarget({ board: "tickets", tab: "register", cat: "3", view: "overdue", page: "2" })).toEqual({ module: "tickets", query: { tab: "register", cat: "3", view: "overdue", page: "2" } });
    expect(legacyAnalyticsTarget({ board: "employees", q: "ann", sort: "pending", page: "2" })).toEqual({ module: "people", query: { tab: "employees", q: "ann", sort: "pending", page: "2" } });
    expect(legacyAnalyticsTarget({ board: "departments" })).toEqual({ module: "people", query: { tab: "departments" } });
    expect(legacyAnalyticsTarget({ board: "meetings", mscope: "all" })).toEqual({ module: "meetings", query: { mscope: "all" } });
  });

  it("no board: approval filters open Approvals (the v1.12.0 rule), nothing opens Executive, an unknown board too", () => {
    for (const key of APPROVAL_FILTERS) expect(legacyAnalyticsTarget({ [key]: "1" }).module, key).toBe("approvals");
    expect(legacyAnalyticsTarget({}).module).toBe("executive");
    expect(legacyAnalyticsTarget({ scope: "MINE", period: "7d" })).toEqual({ module: "executive", query: { scope: "MINE", period: "7d" } });
    expect(legacyAnalyticsTarget({ board: "nope" }).module).toBe("executive");
    expect(legacyAnalyticsTarget({ board: "approvals", type: "7", status: "APPROVED", aging: "3to7d" }).query).toEqual({ type: "7", status: "APPROVED", aging: "3to7d" });
  });

  it("builds the module address, users and admin", () => {
    expect(legacyAnalyticsHref("/users/analytics", {})).toBe("/users/analytics/executive");
    expect(legacyAnalyticsHref("/users/analytics", { board: "tickets", scope: "ORGANISATION", cat: "2" })).toBe("/users/analytics/tickets?scope=ORGANISATION&cat=2");
    expect(legacyAnalyticsHref("/admin/insights/analytics", { board: "departments", period: "90d" })).toBe("/admin/insights/analytics/people?period=90d&tab=departments");
    // A link built the old way goes straight to the module (no redirect hop); without board it stays.
    expect(analyticsHref("/users/analytics", { board: "sla", scope: "MINE" })).toBe("/users/analytics/sla?scope=MINE");
    expect(analyticsHref("/users/analytics/sla", { scope: "MINE", period: "" })).toBe("/users/analytics/sla?scope=MINE");
  });
});

describe("module registry (D-532, D-534)", () => {
  it("covers every Analytics Center board exactly once", () => {
    const boards = ANALYTICS_MODULES.flatMap((item) => [...item.boards]);
    expect([...boards].sort()).toEqual(BOARDS.map((item) => item.key).sort());
    for (const board of boards) expect(moduleOfBoard(board)).not.toBeNull();
    // No module key shadows a fixed page under /users/analytics.
    for (const key of ["list", "metrics"]) expect(isModuleKey(key)).toBe(false);
  });

  it("People shows Employees or Departments by tab, falling back to the one allowed", () => {
    expect(boardOfModule("people", undefined)).toBe("employees");
    expect(boardOfModule("people", "departments")).toBe("departments");
    expect(boardOfModule("people", undefined, ["departments"])).toBe("departments");
    expect(boardOfModule("people", "departments", ["employees"])).toBe("employees");
    expect(boardOfModule("tickets", "register")).toBe("tickets");
  });

  it("the sidebar shows the modules of the boards the person may open", () => {
    const modules = { approval: true, task: true, information: false, meeting: false, ticket: true };
    expect(modulesFor(boardsFor({ modules, scopes: ["MINE", "TEAM"], teamHasReports: false }))).toEqual(["executive", "approvals", "tasks", "tickets", "sla", "trends"]);
    expect(modulesFor(boardsFor({ modules, scopes: ["MINE", "TEAM"], teamHasReports: true }))).toContain("people");
    expect(modulesFor(boardsFor({ modules, scopes: ["MINE", "ORGANISATION"] }))).toEqual(["executive", "approvals", "tasks", "tickets", "people", "sla", "trends", "quality"]);
  });
});

describe("My team: the whole reporting line, every module (D-538, owner 1 Dec 2026)", () => {
  // 1 ← 2 ← 4, 1 ← 3, 2 ← 5 ← 6; 9 alone; 7 ↔ 8 a loop.
  const managers = new Map<number, number | null>([
    [1, null],
    [2, 1],
    [3, 1],
    [4, 2],
    [5, 2],
    [6, 5],
    [7, 8],
    [8, 7],
    [9, null],
  ]);
  it("a manager sees every level below them, the viewer first", () => {
    expect(teamPeople(managers, 1)[0]).toBe(1);
    expect(teamPeople(managers, 1).sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });
  it("a mid-level manager sees only their own subtree", () => {
    expect(teamPeople(managers, 2).sort()).toEqual([2, 4, 5, 6]);
    expect(teamPeople(managers, 5).sort()).toEqual([5, 6]);
  });
  it("a person with nobody below them: their own records only (never empty, never wider)", () => {
    expect(teamPeople(managers, 9)).toEqual([9]);
    expect(teamPeople(managers, 6)).toEqual([6]);
  });
  it("a loop in the reporting data never repeats or widens the team", () => {
    expect(teamPeople(managers, 7).sort()).toEqual([7, 8]);
    expect(teamPeople(managers, 8).sort()).toEqual([7, 8]);
  });
});

describe("shared filter engine, register and saved views (D-533, D-536)", () => {
  it("unknown values never pass; the module default period applies", () => {
    const parsed = parseAnalyticsQuery<{ sort: string | null; size: number; page: number }>({ sort: "1;drop", size: "7", page: "-1" }, TICKET_QUERY_SPEC);
    expect(parsed).toMatchObject({ sort: null, size: 10, page: 1 });
    expect(knownParams(TICKET_QUERY_SPEC)).toEqual(expect.arrayContaining(["scope", "period", "cat", "form", "dept", "prio", "tpriority", "group", "q"]));
  });

  it("a page past the end shows the last page (the count decides)", async () => {
    const all = Array.from({ length: 23 }, (_, index) => index + 1);
    const fetch = async (offset: number, limit: number) => ({ rows: all.slice(offset, offset + limit), total: all.length });
    expect(await loadPagedRegister(fetch, 9, 10)).toEqual({ rows: [21, 22, 23], page: pageInfo(23, 3, 10) });
    expect((await loadPagedRegister(fetch, 2, 10)).rows).toEqual(all.slice(10, 20));
    expect(await loadPagedRegister(async () => ({ rows: [], total: 0 }), 4, 25)).toEqual({ rows: [], page: pageInfo(0, 1, 25) });
  });

  it("the page maths moved without change (old path re-exports)", () => {
    expect(OLD_SIZES).toBe(PAGE_SIZES);
    expect(oldPageInfo).toBe(pageInfo);
  });

  it("saved views: per-module targets, only the module's own filters, no page", () => {
    expect(viewTarget("tickets")).toBe("analytics_tickets");
    expect(viewTarget("approvals")).toBe("DASHBOARD"); // the existing approval views keep working
    expect(moduleOfViewTarget("analytics_people")).toBe("people");
    expect(moduleOfViewTarget("analytics_approvals")).toBeNull();
    expect(moduleOfViewTarget("analytics_nope")).toBeNull();
    expect(moduleOfViewTarget("list_tasks_mine")).toBeNull();
    expect(cleanViewQuery({ scope: "TEAM", cat: "3", page: "4", board: "tickets", evil: "x", prio: "<script>", q: "VPN access", tab: "register" }, TICKET_QUERY_SPEC)).toEqual({ scope: "TEAM", cat: "3", q: "VPN access", tab: "register" });
    expect(cleanViewQuery({ tab: "departments", q: "ann", sort: "pending", cat: "3" }, MODULE_QUERY_SPECS.people)).toEqual({ tab: "departments", q: "ann", sort: "pending" });
  });
});

describe("metric dictionary v2 (D-539)", () => {
  it("carries all 91 metrics with their v1 fields unchanged, and every v2 field set", () => {
    // v1.102.0 (D-546, intended change): the 91 v1.101 entries come first, unchanged;
    // Approval and Task Analytics add their own after them (110 in all).
    // v1.103.0 (D-558, D-562, D-564, intended change): Information (+16), Meetings (+23)
    // and Tickets (+1, Closed by closing date) add theirs after those: 150 in all.
    // v1.104.0 (D-570, intended change): Executive Intelligence adds 7 (e_*): 157 in all.
    // v1.105.0 (D-581, D-586, intended change): People & Departments adds 10 (p_*), SLA & Compliance 9 (s_*): 176 in all.
    // v1.106.0 (D-600, D-604, intended change): Trends (+11) and Data Quality (+22: one per check, 8 issue figures): 209 in all.
    expect(DICTIONARY.slice(0, 91).map((metric) => metric.key)).toContain("k_rating");
    // v1.112.0 (D-649, intended change): Ticket Analytics → Time Analysis adds 23 (tt_*): 232 in all.
    // v1.113.0 (D-655..D-657, D-661, intended change): + a_pending_matrix, a_pending_trend, overdue_sent_back.
    // v1.115.0 (D-675, intended change): a_pending_matrix and a_pending_trend replaced by a_desk_pending, a_desk_hold, a_desk_changes, a_desk_due.
    expect(DICTIONARY).toHaveLength(237);
    expect(DICTIONARY).toHaveLength(ALL_METRICS.length);
    for (const [index, metric] of ALL_METRICS.entries()) {
      const v2 = DICTIONARY[index]!;
      for (const field of ["key", "name", "meaning", "formula", "includes", "excludes", "timing", "unit", "source", "scopes"] as const) expect(v2[field], `${metric.key}.${field}`).toBe(metric[field]);
      expect(v2.id).toBe(metric.key);
      expect(isModuleKey(v2.module), metric.key).toBe(true);
      expect(["up_good", "down_good", "neutral"]).toContain(v2.direction);
      expect(["working", "calendar", "n/a"]).toContain(v2.timeBasis);
      expect(v2.dateBasis.length).toBeGreaterThan(2);
      expect(v2.since).toMatch(/^2026-\d\d-\d\d$/);
      if (metric.unit === "percent" && metric.formula.includes("÷")) expect(v2.denominator, metric.key).toBeTruthy();
    }
  });

  it("directions: completion up is good, lateness up is bad, volume is neutral", () => {
    expect(METRIC_V2.k_completed!.direction).toBe("up_good");
    expect(METRIC_V2.k_reopened!.direction).toBe("down_good");
    expect(METRIC_V2.k_overdue_now!.direction).toBe("down_good");
    expect(METRIC_V2.k_raised!.direction).toBe("neutral");
    expect(METRIC_V2.raised!.direction).toBe("neutral");
    expect(METRIC_V2.overdue_tasks!.timeBasis).toBe("working"); // approval response times
    expect(METRIC_V2.k_resolution!.timeBasis).toBe("calendar");
    expect(METRIC_V2.k_overdue_now!.drill).toBe("tickets:register:overdue");
  });

  it("the KPI tiles of the Ticket module read existing entries", () => {
    for (const key of ["k_raised", "k_completed", "k_open_now", "k_reopened"]) expect(METRIC_V2[key], key).toBeDefined();
  });

  it("stale text corrected (audit bug 4) and the age-bucket schemes documented (bug 7)", () => {
    expect(METRIC_V2.t_effort!.limits).toContain("task_time_entries");
    expect(METRIC_V2.t_effort!.reliability).toBe("Unavailable"); // still not counted: nothing invented
    expect(AGE_BUCKET_SCHEMES.map((scheme) => scheme.key)).toEqual(["approvals", "setting", "workload", "meeting_actions"]);
  });
});

describe("tables size by their columns (audit bug 1)", () => {
  it("a two-column table needs no 640 px minimum", () => {
    expect(autoMinWidth(2)).toBe("min-w-0");
    expect(autoMinWidth(5)).toBe("min-w-[480px]");
    expect(autoMinWidth(10)).toBe("min-w-[640px]");
  });
  it("plain rows sort by their own number or text", () => {
    const rows = gridRows([
      ["Overdue ≤7 days", 4],
      ["8–30 days", "12%"],
    ]);
    expect(rows[0]!.sort).toEqual(["overdue ≤7 days", 4]);
    expect(rows[1]!.sort).toEqual(["8–30 days", 12]);
  });
});
