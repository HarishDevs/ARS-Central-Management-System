import { describe, expect, it } from "vitest";
import { knownParams, parseAnalyticsQuery } from "@/server/analytics/core/query";
import { cleanViewQuery } from "@/server/analytics/core/views";
import { daysOf, isRegisterSort, isWorkloadSort, PERIOD_VIEWS, TASK_QUERY_SPEC, TASK_TAB_KEYS, TASK_VIEW_KEYS, TASK_VIEW_LABEL, type TaskQuery } from "@/server/analytics/modules/tasks/spec";
import { taskFilterCondition, viewCondition } from "@/lib/db/repositories/analytics-tasks.repository";
import { TASK_METRICS_V1102 } from "@/server/analytics/dictionary/tasks";
import { ALL_METRICS } from "@/server/analytics/metrics";
import { METRIC_V2 } from "@/server/analytics/dictionary";

// v1.102.0 (D-547): Task Analytics on the shared foundation: the address
// (whitelists and tampering), the register's list conditions, the filters as
// one narrowing condition, and the new dictionary entries.
const parse = (raw: Record<string, string | undefined>) => parseAnalyticsQuery<TaskQuery>(raw, TASK_QUERY_SPEC);

describe("Task Analytics address (TASK_QUERY_SPEC)", () => {
  it("defaults: Overview, Last 30 days, Created in the period, page 1 of 10", () => {
    expect(TASK_TAB_KEYS).toEqual(["overview", "delivery", "workload", "register"]);
    expect(TASK_QUERY_SPEC.defaultPeriod).toBe("30d");
    expect(parse({})).toEqual({ tab: "overview", priority: null, typeId: null, departmentId: null, assigneeId: null, status: null, timely: null, view: "created", q: "", sort: null, dir: "asc", page: 1, size: 10 });
  });

  it("reads every filter and drops anything not on the whitelist", () => {
    expect(parse({ tab: "register", prio: "URGENT", ttype: "4", dept: "0", assignee: "12", tstatus: "BLOCKED", timely: "late", view: "overdue", q: "  pump  ", sort: "overdue", dir: "desc", page: "3", size: "50" })).toEqual({
      tab: "register",
      priority: "URGENT",
      typeId: 4,
      departmentId: 0,
      assigneeId: 12,
      status: "BLOCKED",
      timely: "late",
      view: "overdue",
      q: "pump",
      sort: "overdue",
      dir: "desc",
      page: 3,
      size: 50,
    });
    const tampered = parse({ tab: "admin", prio: "CRITICAL", ttype: "-1", dept: "1 OR 1=1", assignee: "0", tstatus: "DELETED", timely: "maybe", view: "deleted", sort: "t.id; DROP", size: "5000", page: "-4" });
    expect(tampered).toMatchObject({ tab: "overview", priority: null, typeId: null, departmentId: null, assigneeId: null, status: null, timely: null, view: "created", sort: null, size: 10, page: 1 });
    expect(parse({ q: "x".repeat(300) }).q).toHaveLength(100);
  });

  it("saved views keep the module's own filters only (never the page or the scope rules)", () => {
    expect(cleanViewQuery({ scope: "TEAM", prio: "HIGH", dept: "3", page: "2", board: "tasks", evil: "1", tab: "register", view: "overdue", q: "pump" }, TASK_QUERY_SPEC)).toEqual({ scope: "TEAM", prio: "HIGH", dept: "3", tab: "register", view: "overdue", q: "pump" });
    for (const param of ["prio", "ttype", "dept", "assignee", "tstatus", "timely", "view", "q", "sort", "dir", "size"]) expect(knownParams(TASK_QUERY_SPEC)).toContain(param);
  });

  it("register and workload sorts are told apart", () => {
    expect(isRegisterSort("overdue")).toBe(true);
    expect(isRegisterSort("rate")).toBe(false);
    expect(isWorkloadSort("rate")).toBe(true);
    expect(isWorkloadSort("title")).toBe(false);
    expect(isWorkloadSort(null)).toBe(false);
  });

  it("days are whole days, blank stays blank", () => {
    expect(daysOf(null)).toBeNull();
    expect(daysOf(0)).toBe(0);
    expect(daysOf(23.9)).toBe(0);
    expect(daysOf(49)).toBe(2);
  });
});

describe("register lists and filters", () => {
  const from = new Date("2026-11-01T00:00:00Z");
  const to = new Date("2026-12-01T00:00:00Z");
  it("every view has a label and a condition; period views take the period", () => {
    for (const view of TASK_VIEW_KEYS) {
      expect(TASK_VIEW_LABEL[view].length).toBeGreaterThan(3);
      const condition = viewCondition(view, from, to);
      expect(condition.sql.length).toBeGreaterThan(3);
      if (PERIOD_VIEWS.includes(view)) expect(condition.params).toEqual([from, to]);
      else expect(condition.params).toEqual([]);
    }
    // "now" lists are the open statuses of taskBoard
    expect(viewCondition("overdue", from, to).sql).toContain("t.status IN ('OPEN', 'IN_PROGRESS', 'BLOCKED')");
    expect(viewCondition("cancelled", from, to).sql).toContain("t.created_at >= ?");
  });

  it("the board's filters become one narrowing condition with bound values", () => {
    expect(taskFilterCondition({ priority: null, typeId: null, departmentId: null, assigneeId: null })).toEqual({ sql: "", params: [] });
    const all = taskFilterCondition({ priority: "HIGH", typeId: 4, departmentId: 7, assigneeId: 12 });
    expect(all.params).toEqual(["HIGH", 4, 7, 12]);
    expect(all.sql).not.toMatch(/HIGH|\b7\b|\b12\b/); // values are never pasted into SQL
    expect(taskFilterCondition({ priority: null, typeId: null, departmentId: 0, assigneeId: null }).sql).toBe("ta.department_id IS NULL");
  });
});

describe("dictionary entries (D-546)", () => {
  it("every new task metric is in the dictionary with direction, time basis and drill", () => {
    expect(TASK_METRICS_V1102.length).toBeGreaterThanOrEqual(10);
    for (const metric of TASK_METRICS_V1102) {
      const v2 = METRIC_V2[metric.key]!;
      expect(v2, metric.key).toBeDefined();
      expect(v2.module).toBe("tasks");
      expect(v2.direction).toBe(metric.direction);
      expect(["working", "calendar", "n/a"]).toContain(v2.timeBasis);
      if (metric.reliability !== "Reliable") expect((metric.limits ?? "").length, metric.key).toBeGreaterThan(20);
    }
    const names = ALL_METRICS.map((metric) => metric.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("on-time figures stay Partial; unassigned work is not applicable", () => {
    for (const key of ["t2_completed_on_time", "t2_completed_late", "t2_on_time_trend", "t2_blocked_hours"]) expect(METRIC_V2[key]!.reliability).toBe("Partial");
    expect(METRIC_V2.t2_unassigned!.reliability).toBe("Unavailable");
    expect(METRIC_V2.t2_reopened_tasks!.direction).toBe("down_good");
    expect(METRIC_V2.t2_reopened_tasks!.drill).toBe("tasks:register:reopened");
  });
});
