import { describe, expect, it } from "vitest";
import { axisLabels } from "@/features/analytics/charts/axis";
import { lineSegments } from "@/features/analytics/Charts";
import { parseAnalyticsQuery } from "@/server/analytics/core/query";
import { legacyAnalyticsHref } from "@/server/analytics/core/legacy";
import { viewTarget } from "@/server/analytics/core/views";
import { metricOf } from "@/server/analytics/dictionary";
import { MODULE_QUERY_SPECS } from "@/server/analytics/modules/specs";
import {
  canSaveExecutiveLayout,
  cleanExecutiveLayout,
  DEFAULT_EXECUTIVE_LAYOUT,
  delayBandOf,
  departmentsShown,
  EXECUTIVE_QUERY_SPEC,
  EXECUTIVE_WIDGET_KINDS,
  executiveLayoutOf,
  growth,
  monthHasHistory,
  monthsEnding,
  share,
  type ExecutiveQuery,
} from "@/server/analytics/modules/executive/spec";
import { ageDays, attentionRow, countAttention, filterAttention, sortAttention, withoutDelegateCopies, type AttentionRow } from "@/server/analytics/modules/executive/rules";
import type { OverdueItem } from "@/server/reports/overdue/model";

// v1.104.0 (D-569..D-575): the pure parts of Executive Intelligence.
describe("the Executive address (shared filter engine)", () => {
  it("validates every parameter; unknown values are dropped", () => {
    const q = parseAnalyticsQuery<ExecutiveQuery>({ tab: "attention", amod: "TASKS", delay: "over30", rank: "overdue", expand: "12", q: "  late  ", sort: "delay", dir: "desc", page: "3", size: "25" }, EXECUTIVE_QUERY_SPEC);
    expect(q).toEqual({ tab: "attention", module: "TASKS", delay: "over30", rank: "overdue", expand: 12, q: "late", sort: "delay", dir: "desc", page: 3, size: 25 });
    const bad = parseAnalyticsQuery<ExecutiveQuery>({ tab: "x", amod: "HR'; DROP", delay: "1", rank: "?", expand: "-1", sort: "id", size: "7" }, EXECUTIVE_QUERY_SPEC);
    expect(bad).toMatchObject({ tab: "overview", module: null, delay: null, rank: "task_completion", expand: null, sort: null, size: 10, page: 1 });
    expect(parseAnalyticsQuery<ExecutiveQuery>({ expand: "0" }, EXECUTIVE_QUERY_SPEC).expand).toBe(0); // no department
    expect(MODULE_QUERY_SPECS.executive).toBe(EXECUTIVE_QUERY_SPEC);
    expect(viewTarget("executive")).toBe("analytics_executive");
  });

  it("old Overview links keep working (?board=overview and a bare /users/analytics)", () => {
    expect(legacyAnalyticsHref("/users/analytics", { board: "overview", scope: "TEAM", period: "90d" })).toBe("/users/analytics/executive?scope=TEAM&period=90d");
    expect(legacyAnalyticsHref("/admin/insights/analytics", { board: "overview" })).toBe("/admin/insights/analytics/executive");
    expect(legacyAnalyticsHref("/users/analytics", {})).toBe("/users/analytics/executive");
  });

  it("department figures only where the old Overview showed them", () => {
    expect(departmentsShown("ORGANISATION")).toBe(true);
    expect(departmentsShown("DEPARTMENT")).toBe(true);
    for (const kind of ["MINE", "APPROVALS", "TASKS", "TEAM"]) expect(departmentsShown(kind)).toBe(false);
  });
});

describe("figures worked out from module figures (never blended, never estimated)", () => {
  it("share, growth, months, history", () => {
    expect(share(1, 3)).toBe(33.3);
    expect(share(1, 0)).toBeNull();
    expect(growth(15, 10)).toBe(50);
    expect(growth(5, 0)).toBeNull(); // no estimate from nothing
    expect(growth(null, 4)).toBeNull();
    expect(monthsEnding("2026-12-02")).toEqual(["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
    expect(monthsEnding("2026-02-15", 3)).toEqual(["2025-12", "2026-01", "2026-02"]);
    expect(monthHasHistory("2026-09", "2026-09-29")).toBe(true);
    expect(monthHasHistory("2026-08", "2026-09-29")).toBe(false);
    expect(delayBandOf(0)).toBe("d7");
    expect(delayBandOf(7)).toBe("d7");
    expect(delayBandOf(8)).toBe("d30");
    expect(delayBandOf(31)).toBe("over30");
  });

  it("the new dictionary entries have a direction, time basis and drill", () => {
    for (const key of ["e_attention_items", "e_delay_days", "e_overdue_share", "e_completion_ratio", "e_module_growth", "e_task_backlog", "e_departments_attention"]) {
      const metric = metricOf(key);
      expect(metric, key).toBeDefined();
      expect(metric!.module).toBe(key === "e_completion_ratio" || key === "e_module_growth" || key === "e_task_backlog" ? "trends" : "executive");
      expect(["up_good", "down_good", "neutral"]).toContain(metric!.direction);
    }
    expect(metricOf("e_attention_items")!.direction).toBe("down_good");
    expect(metricOf("e_task_backlog")!.reliability).toBe("Partial");
    // The old Overview's figures now open the module registers.
    expect(metricOf("x_approvals_completed")!.drill).toBe("approvals:register:decided");
    expect(metricOf("x_tasks_overdue")!.drill).toBe("tasks:register:overdue");
  });
});

describe("saveable widget layout", () => {
  it("keeps known widgets once with a known size; anything else is refused", () => {
    expect(cleanExecutiveLayout([{ kind: "backlog_trend", size: "full" }, { kind: "module_growth", size: "half" }])).toEqual([{ kind: "backlog_trend", size: "full" }, { kind: "module_growth", size: "half" }]);
    expect(cleanExecutiveLayout([])).toEqual([]);
    expect(cleanExecutiveLayout([{ kind: "module_growth", size: "half" }, { kind: "module_growth", size: "full" }])).toBeNull();
    expect(cleanExecutiveLayout([{ kind: "x", size: "half" }])).toBeNull();
    expect(cleanExecutiveLayout([{ kind: "module_growth", size: "huge" }])).toBeNull();
    expect(cleanExecutiveLayout("nope")).toBeNull();
    expect(cleanExecutiveLayout(Array.from({ length: 20 }, () => ({ kind: "module_growth", size: "half" })))).toBeNull();
    expect(executiveLayoutOf(null)).toEqual(DEFAULT_EXECUTIVE_LAYOUT);
    expect(executiveLayoutOf({ bad: true })).toEqual(DEFAULT_EXECUTIVE_LAYOUT);
    expect(DEFAULT_EXECUTIVE_LAYOUT.map((widget) => widget.kind)).toEqual([...EXECUTIVE_WIDGET_KINDS]);
  });

  it("management users only", () => {
    expect(canSaveExecutiveLayout({ scopes: ["MINE", "TEAM"], teamHasReports: false, management: false })).toBe(false);
    expect(canSaveExecutiveLayout({ scopes: ["MINE", "TEAM"], teamHasReports: true, management: false })).toBe(true);
    expect(canSaveExecutiveLayout({ scopes: ["MINE", "DEPARTMENT"], management: false })).toBe(true);
    expect(canSaveExecutiveLayout({ scopes: ["MINE", "ORGANISATION"], management: false })).toBe(true);
    expect(canSaveExecutiveLayout({ scopes: ["MINE"], management: true })).toBe(true);
  });
});

describe("Management Attention rows (pure)", () => {
  const now = new Date("2026-12-02T06:30:00Z"); // 12:00 India
  const people = new Map([
    [1, { name: "Asha", department: "Finance" }],
    [2, { name: "Ravi", department: null }],
    [3, { name: "Mira", department: "Stores" }],
  ]);
  const item = (key: string, extra: Partial<OverdueItem> = {}): OverdueItem => ({ key, module: "TASKS", ownerIds: [1], ref: key, title: `Title ${key}`, dueAt: new Date("2026-11-30T05:00:00Z"), path: `/users/tasks/${key}`, status: "Open", ...extra });

  it("owner and department from the owner; ageing and delay in India days", () => {
    const row = attentionRow(item("T1", { createdAt: new Date("2026-11-20T20:00:00Z"), priority: "URGENT" }), now, people);
    expect(row).toMatchObject({ owner: "Asha", department: "Finance", delayDays: 2, delay: "d7", ageDays: 11, priority: "URGENT", path: "/users/tasks/T1" });
    const meeting = attentionRow(item("M1", { module: "MEETINGS", part: "SCHEDULE", ownerIds: [2, 3] }), now, people);
    expect(meeting.owner).toBe("Ravi, Mira");
    expect(meeting.department).toBeNull();
    expect(meeting.ageDays).toBeNull(); // not recorded: shown as —
    expect(ageDays(new Date("2026-12-01T19:00:00Z"), now)).toBe(0); // 00:30 India on 2 Dec
  });

  it("a delegate's copy is dropped when the approver's own copy is in the scope", () => {
    const own = item("APPROVAL:5", { module: "APPROVALS" });
    const copy = item("APPROVAL:5:d9", { module: "APPROVALS", ownerIds: [9], delegateFor: { userId: 1, name: "Asha" } });
    expect(withoutDelegateCopies([own, copy]).map((x) => x.key)).toEqual(["APPROVAL:5"]);
    expect(withoutDelegateCopies([copy]).map((x) => x.key)).toEqual(["APPROVAL:5:d9"]);
  });

  it("filter, search, a stable sort and the counts", () => {
    const rows: AttentionRow[] = [
      attentionRow(item("A", { dueAt: new Date("2026-10-01T05:00:00Z") }), now, people),
      attentionRow(item("B", { module: "TICKETS", ownerIds: [3], dueAt: new Date("2026-11-20T05:00:00Z") }), now, people),
      attentionRow(item("C", { dueAt: new Date("2026-11-20T05:00:00Z"), priority: "LOW" }), now, people),
      attentionRow(item("D", { module: "APPROVALS", ownerIds: [2], dueAt: new Date("2026-12-02T01:00:00Z") }), now, people),
    ];
    expect(sortAttention(rows, null, "asc").map((row) => row.key)).toEqual(["A", "B", "C", "D"]); // oldest due first, key breaks ties
    expect(sortAttention(rows, "delay", "desc").map((row) => row.key)).toEqual(["A", "C", "B", "D"]);
    expect(sortAttention(rows, "priority", "asc").map((row) => row.key)).toEqual(["C", "A", "B", "D"]); // no priority last, by key
    expect(filterAttention(rows, { module: "TASKS", delay: null, q: "" }).map((row) => row.key)).toEqual(["A", "C"]);
    expect(filterAttention(rows, { module: null, delay: "over30", q: "" }).map((row) => row.key)).toEqual(["A"]);
    expect(filterAttention(rows, { module: null, delay: null, q: "stores" }).map((row) => row.key)).toEqual(["B"]);
    const counts = countAttention(rows);
    expect(counts.total).toBe(4);
    expect(counts.byModule).toMatchObject({ TASKS: 2, TICKETS: 1, APPROVALS: 1, MEETINGS: 0 });
    expect(counts.byDelay).toEqual({ d7: 1, d30: 2, over30: 1 });
  });
});

describe("line chart x axis (D-575: the last labels overlapped and were cut off)", () => {
  it("never puts a label closer to the last than a full step; the ends stay inside", () => {
    for (const count of [1, 2, 3, 7, 8, 9, 12, 13, 30, 31, 45, 62, 90, 365]) {
      const labels = axisLabels(count);
      const indexes = labels.map((label) => label.index);
      expect(indexes[indexes.length - 1], `count ${count}`).toBe(count - 1);
      expect(new Set(indexes).size).toBe(indexes.length);
      expect(labels.length).toBeLessThanOrEqual(9);
      const every = Math.max(1, Math.ceil(count / 8));
      if (indexes.length > 1) expect(indexes[indexes.length - 1]! - indexes[indexes.length - 2]!, `count ${count}`).toBeGreaterThanOrEqual(Math.min(every, count - 1));
      if (count > 1) {
        expect(labels[0]!.anchor).toBe("start");
        expect(labels[labels.length - 1]!.anchor).toBe("end");
      }
    }
    expect(axisLabels(31).map((label) => label.index)).toEqual([0, 4, 8, 12, 16, 20, 24, 30]);
    expect(axisLabels(0)).toEqual([]);
  });

  it("a missing month breaks the line instead of drawing 0", () => {
    expect(lineSegments([null, null, 3, 4, null, 5])).toEqual([[{ index: 2, value: 3 }, { index: 3, value: 4 }], [{ index: 5, value: 5 }]]);
    expect(lineSegments([1, 2])).toHaveLength(1);
    expect(lineSegments([null])).toEqual([]);
  });
});
