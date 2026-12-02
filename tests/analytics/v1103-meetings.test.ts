import { describe, expect, it } from "vitest";
import { knownParams, parseAnalyticsQuery } from "@/server/analytics/core/query";
import { cleanViewQuery } from "@/server/analytics/core/views";
import {
  ACTION_PERIOD_VIEWS,
  ACTION_VIEW_KEYS,
  ACTION_VIEW_LABEL,
  actionAgeing,
  AGEING_VIEWS,
  isActionSort,
  isMeetingSort,
  isOwnerSort,
  MEETING_PERIOD_VIEWS,
  MEETING_QUERY_SPEC,
  MEETING_TAB_KEYS,
  MEETING_TICKS,
  MEETING_VIEW_KEYS,
  MEETING_VIEW_LABEL,
  meetingQueryOf,
  meetingRate,
} from "@/server/analytics/modules/meetings/spec";
import { actionViewCondition, meetingFilterCondition, meetingViewCondition, tickCondition } from "@/lib/db/repositories/analytics-meetings.repository";
import { MEETING_METRICS_V1103 } from "@/server/analytics/dictionary/meetings";
import { METRIC_V2 } from "@/server/analytics/dictionary";

// v1.103.0 (D-562, D-563): Meeting Analytics on the shared foundation: the
// address (whitelists and tampering, the Management switch), the register's
// list conditions, the action-ageing buckets, and the dictionary entries
// (audit bug 9: meetings had none).
const parse = (raw: Record<string, string | undefined>) => meetingQueryOf(parseAnalyticsQuery<Record<string, unknown>>(raw, MEETING_QUERY_SPEC));

describe("Meeting Analytics address (MEETING_QUERY_SPEC)", () => {
  it("defaults: Overview, Last 30 days, meetings scheduled in the period, page 1 of 10, own scope", () => {
    expect(MEETING_TAB_KEYS).toEqual(["overview", "performance", "actions", "register"]);
    expect(MEETING_QUERY_SPEC.defaultPeriod).toBe("30d");
    expect(parse({})).toEqual({ tab: "overview", everything: false, typeId: null, departmentId: null, coordinatorId: null, status: null, tick: null, list: "meetings", view: "scheduled", actionView: "created", ownerId: null, q: "", sort: null, dir: "asc", page: 1, size: 10 });
  });

  it("reads every filter and drops anything not on the whitelist", () => {
    expect(parse({ tab: "register", mscope: "all", mtype: "3", dept: "0", coord: "9", mstatus: "MOM_RETURNED", tick: "ended_late", list: "actions", view: "most_extended", aview: "overdue_30", owner: "12", q: "  review  ", sort: "due", dir: "desc", page: "2", size: "25" })).toEqual({
      tab: "register",
      everything: true,
      typeId: 3,
      departmentId: 0,
      coordinatorId: 9,
      status: "MOM_RETURNED",
      tick: "ended_late",
      list: "actions",
      view: "most_extended",
      actionView: "overdue_30",
      ownerId: 12,
      q: "review",
      sort: "due",
      dir: "desc",
      page: 2,
      size: 25,
    });
    const tampered = parse({ tab: "x", mscope: "everything", mtype: "-1", dept: "1 OR 1=1", coord: "0", mstatus: "DELETED", tick: "always", list: "users", view: "secret", aview: "all", owner: "abc", sort: "m.id; DROP", size: "999", page: "-1" });
    expect(tampered).toMatchObject({ tab: "overview", everything: false, typeId: null, departmentId: null, coordinatorId: null, status: null, tick: null, list: "meetings", view: "scheduled", actionView: "created", ownerId: null, sort: null, size: 10, page: 1 });
  });

  it("saved views keep only the module's own parameters (never a page number)", () => {
    expect(knownParams(MEETING_QUERY_SPEC)).toEqual(expect.arrayContaining(["mscope", "mtype", "dept", "coord", "list", "view", "aview", "owner", "tick"]));
    expect(cleanViewQuery({ mscope: "all", mtype: "3", page: "4", evil: "x", tab: "register", q: "<script>" }, MEETING_QUERY_SPEC)).toEqual({ mscope: "all", mtype: "3", tab: "register" });
  });

  it("sort keys belong to their own list", () => {
    expect(isMeetingSort("extension")).toBe(true);
    expect(isMeetingSort("due")).toBe(false);
    expect(isActionSort("due")).toBe(true);
    expect(isOwnerSort("to_confirm")).toBe(true);
    expect(isOwnerSort("title")).toBe(false);
  });

  it("every view has a label; period views are every view except 'all'", () => {
    for (const view of MEETING_VIEW_KEYS) expect(MEETING_VIEW_LABEL[view]).toBeTruthy();
    for (const view of ACTION_VIEW_KEYS) expect(ACTION_VIEW_LABEL[view]).toBeTruthy();
    expect(MEETING_PERIOD_VIEWS).not.toContain("all");
    expect(ACTION_PERIOD_VIEWS.every((view) => !view.startsWith("now"))).toBe(true);
  });
});

describe("Meeting Analytics rules", () => {
  const now = new Date("2026-12-01T06:30:00Z");
  const day = 86_400_000;
  it("action ageing: five buckets, exactly as v1.52.0", () => {
    expect(AGEING_VIEWS).toEqual(["not_due", "overdue_7", "overdue_30", "overdue_over30", "to_confirm"]);
    expect(actionAgeing({ doneUnconfirmed: true, dueAt: new Date(now.getTime() - 40 * day) }, now)).toBe("to_confirm");
    expect(actionAgeing({ doneUnconfirmed: false, dueAt: null }, now)).toBe("not_due");
    expect(actionAgeing({ doneUnconfirmed: false, dueAt: new Date(now.getTime() + day) }, now)).toBe("not_due");
    expect(actionAgeing({ doneUnconfirmed: false, dueAt: new Date(now.getTime() - 7 * day) }, now)).toBe("overdue_7");
    expect(actionAgeing({ doneUnconfirmed: false, dueAt: new Date(now.getTime() - 7 * day - 1) }, now)).toBe("overdue_30");
    expect(actionAgeing({ doneUnconfirmed: false, dueAt: new Date(now.getTime() - 30 * day) }, now)).toBe("overdue_30");
    expect(actionAgeing({ doneUnconfirmed: false, dueAt: new Date(now.getTime() - 31 * day) }, now)).toBe("overdue_over30");
  });

  it("rates are whole percentages and need a denominator", () => {
    expect(meetingRate(2, 3)).toBe(67);
    expect(meetingRate(0, 0)).toBeNull();
  });

  it("filters only narrow; ticks never include unanswered or cancelled meetings", () => {
    expect(meetingFilterCondition({ typeId: null, departmentId: null, coordinatorId: null })).toEqual({ sql: "TRUE", params: [] });
    expect(meetingFilterCondition({ typeId: 2, departmentId: 0, coordinatorId: 5 })).toEqual({ sql: "m.type_id = ? AND m.department_id IS NULL AND m.coordinator_id = ?", params: [2, 5] });
    for (const tick of MEETING_TICKS) {
      const sql = tickCondition(tick);
      expect(sql).toContain("m.status <> 'CANCELLED'");
      expect(sql).toMatch(tick.endsWith("on_time") ? /= TRUE$/ : /= FALSE$/);
    }
    expect(tickCondition("mom_late")).toContain("m.mom_on_time");
  });

  it("every period view is bounded by the scheduled start; 'all' and the 'now' action lists are not", () => {
    const from = new Date("2026-11-01T00:00:00Z");
    const to = new Date("2026-12-01T00:00:00Z");
    for (const view of MEETING_PERIOD_VIEWS) expect(meetingViewCondition(view, from, to)).toMatchObject({ params: [from, to] });
    expect(meetingViewCondition("all", from, to)).toEqual({ sql: "TRUE", params: [] });
    for (const view of ACTION_PERIOD_VIEWS) expect(actionViewCondition(view, from, to).params).toEqual([from, to]);
    for (const view of ACTION_VIEW_KEYS.filter((key) => !ACTION_PERIOD_VIEWS.includes(key))) {
      const condition = actionViewCondition(view, from, to);
      expect(condition.params).toEqual([]);
      expect(condition.sql).toContain("tk.deleted_at IS NULL");
    }
  });
});

describe("Meeting metrics in the dictionary (audit bug 9)", () => {
  it("every m_* entry has a direction, a time basis and a drill, and is in the v2 dictionary", () => {
    expect(MEETING_METRICS_V1103.length).toBeGreaterThanOrEqual(20);
    for (const metric of MEETING_METRICS_V1103) {
      expect(metric.key).toMatch(/^m_/);
      expect(metric.direction).toBeTruthy();
      expect(metric.timeBasis).toBeTruthy();
      expect(metric.drill).toBeTruthy();
      expect(METRIC_V2[metric.key]?.module).toBe("meetings");
    }
    expect(new Set(MEETING_METRICS_V1103.map((metric) => metric.key)).size).toBe(MEETING_METRICS_V1103.length);
  });
});
