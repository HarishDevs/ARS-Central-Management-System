import { describe, expect, it } from "vitest";
import { buildDeskMatrix, deskChart, deskChipHref, deskCounts, deskDueDay, deskListHref, distinctItems, indiaDayOf, parseDeskChip, DESK_AHEAD_DAYS, DESK_PAST_DAYS, type DeskItem } from "@/server/approvals/desk";
import { comparePriority, PRIORITY_HIDDEN, PRIORITY_NONE } from "@/server/approvals/pending-matrix";
import { parseQueueFilter, queueFilterSql, queueHref } from "@/server/approvals/queue-filters";
import { applySentBack, parseSentBackFilter, type SentBackRow } from "@/server/lists/sent-back";

// v1.115.0 (D-675..D-682): "Waiting at my end": kinds, the transposed matrix,
// links, and due-date bucketing (India days, overdue, no due date).
const item = (over: Partial<DeskItem>): DeskItem => ({ kind: "pending", requestId: 1, departmentId: 1, departmentName: "Accounts", priority: "Critical", dueDay: null, ...over });

describe("chips and kinds", () => {
  it("parses ?kind=; anything else is the default (Pending)", () => {
    expect(parseDeskChip("hold")).toBe("hold");
    expect(parseDeskChip(["changes"])).toBe("changes");
    expect(parseDeskChip("all")).toBe("all");
    expect(parseDeskChip("ORGANISATION")).toBe("pending");
    expect(parseDeskChip(undefined)).toBe("pending");
    expect(deskChipHref("pending")).toBe("/users/menu/approvals");
    expect(deskChipHref("hold")).toBe("/users/menu/approvals?kind=hold");
  });
  it("a request counts once per kind; All = the distinct requests of the three kinds", () => {
    const items = [item({ requestId: 1 }), item({ requestId: 1 }), item({ requestId: 2, kind: "hold" }), item({ requestId: 3, kind: "changes" }), item({ requestId: 4, kind: "changes" })];
    expect(distinctItems(items)).toHaveLength(4);
    expect(deskCounts(items)).toEqual({ all: 4, pending: 1, hold: 1, changes: 2 });
  });
});

describe("buildDeskMatrix (rows = department, columns = priority)", () => {
  const items = [
    item({ requestId: 1, departmentId: 2, departmentName: "Purchase", priority: "Critical" }),
    item({ requestId: 2, departmentId: 1, departmentName: "Accounts", priority: "Normal" }),
    item({ requestId: 3, departmentId: null, departmentName: null, priority: null }),
    item({ requestId: 4, departmentId: 2, departmentName: "Purchase", priority: PRIORITY_HIDDEN }),
    item({ requestId: 5, departmentId: 2, departmentName: "Purchase", priority: "High", kind: "hold" }),
    item({ requestId: 6, departmentId: 1, departmentName: "Accounts", priority: "Critical", kind: "changes" }),
  ];
  it("Pending: the four priorities always, others only when found; departments A–Z, No department last; totals add up", () => {
    const matrix = buildDeskMatrix(items, "pending");
    expect(matrix.columns.map((column) => column.label)).toEqual(["Critical", "Most Important", "Important", "Normal", "Hidden", "No priority"]);
    expect(matrix.rows.map((row) => row.label)).toEqual(["Accounts", "Purchase", "No department"]);
    expect(matrix.rows[1]).toMatchObject({ key: "2", total: 2, cells: { Critical: 1, [PRIORITY_HIDDEN]: 1 } });
    expect(matrix.rows[2]).toMatchObject({ key: "none", total: 1, cells: { [PRIORITY_NONE]: 1 } });
    expect(matrix.columnTotals).toMatchObject({ Critical: 1, Normal: 1, "Most Important": 0 });
    expect(matrix.total).toBe(4);
  });
  it("each chip switches the numbers; All holds all three kinds", () => {
    expect(buildDeskMatrix(items, "hold").total).toBe(1);
    expect(buildDeskMatrix(items, "hold").columns.map((column) => column.key)).toContain("High");
    expect(buildDeskMatrix(items, "changes").rows.map((row) => row.label)).toEqual(["Accounts"]);
    const all = buildDeskMatrix(items, "all");
    expect(all.total).toBe(6);
    expect(all.rows.reduce((sum, row) => sum + row.total, 0)).toBe(Object.values(all.columnTotals).reduce((sum, value) => sum + value, 0));
  });
  it("empty: total 0, no rows, the four columns", () => {
    const matrix = buildDeskMatrix([], "all");
    expect(matrix).toMatchObject({ total: 0, rows: [] });
    expect(matrix.columns.map((column) => column.key)).toEqual(["Critical", "Most Important", "Important", "Normal"]);
  });
  it("orders unknown priorities after the known ones, A–Z", () => {
    expect(["Zed", "Normal", "Alpha", "Critical"].sort(comparePriority)).toEqual(["Critical", "Normal", "Alpha", "Zed"]);
  });
});

describe("links open the list that holds exactly those items", () => {
  it("Pending and Hold → Waiting for me; Changes requested → Sent back for changes", () => {
    expect(deskListHref("pending", "3", "Most Important")).toBe("/users/queue?show=waiting&dept=3&priority=Most+Important");
    expect(deskListHref("hold", "none", null)).toBe("/users/queue?show=myhold&dept=none");
    expect(deskListHref("changes", "3", "__none")).toBe("/users/queue/sent-back?deptId=3&priority=__none");
    expect(deskListHref("changes", null, null)).toBe("/users/queue/sent-back");
  });
  it("Waiting for me reads them back (and only narrows)", () => {
    const filter = parseQueueFilter({ show: "myhold", dept: "none", priority: "Critical" });
    expect(filter).toMatchObject({ show: "myhold", departmentId: null, noDepartment: true, priority: "Critical" });
    expect(queueHref(filter)).toBe("/users/queue?show=myhold&dept=none&priority=Critical");
    const sql = queueFilterSql({ ...filter, roles: [] }, 7);
    expect(sql.where).toContain("r.status = 'ON_HOLD'");
    expect(sql.where).toContain("u.department_id IS NULL");
    expect(sql.params.at(-1)).toBe("Critical");
    expect(queueFilterSql(parseQueueFilter({ show: "waiting", priority: "__none" }), 7).where).toMatch(/r\.status = 'IN_PROGRESS'.*IS NULL/s);
    expect(parseQueueFilter({ show: "everything" }).show).toBe("all");
  });
  it("Sent back for changes filters by department id and priority key", () => {
    const row = (over: Partial<SentBackRow>): SentBackRow => ({ requestId: 1, requestNo: "R-1", title: "T", requesterName: "A", nodeLabel: "S", sentAt: new Date("2026-12-06T05:00:00Z"), reason: null, typeName: "X", forName: null, departmentName: "Accounts", departmentId: 3, priorityKey: "Critical", ...over });
    const rows = [row({}), row({ requestId: 2, departmentId: null, departmentName: null, priorityKey: null }), row({ requestId: 3, priorityKey: "Normal" })];
    const pick = (query: Record<string, string>) => applySentBack(rows, parseSentBackFilter(query), {}, new Date()).map((entry) => entry.requestId);
    expect(pick({ deptId: "3", priority: "Critical" })).toEqual([1]);
    expect(pick({ deptId: "none" })).toEqual([2]);
    expect(pick({ priority: "__none" })).toEqual([2]);
    expect(pick({ deptId: "x;drop" })).toHaveLength(3);
  });
});

describe("due day and the chart (India days)", () => {
  // 7 Dec 2026, 00:10 India (18:40 UTC on 6 Dec): already "today" = 7 Dec in India.
  const now = new Date("2026-12-06T18:40:00Z");
  it("India day of a UTC moment", () => {
    expect(indiaDayOf(now)).toBe("2026-12-07");
    expect(indiaDayOf(new Date("2026-12-06T18:29:59Z"))).toBe("2026-12-06");
  });
  it("Pending / Hold: the request's own Due date first, else the step's due time (India day); Changes: respond-by", () => {
    expect(deskDueDay({ kind: "pending", stepDueAt: new Date("2026-12-08T19:00:00Z"), formDueDay: null })).toBe("2026-12-09");
    expect(deskDueDay({ kind: "hold", stepDueAt: new Date("2026-12-08T19:00:00Z"), formDueDay: "2026-12-20" })).toBe("2026-12-20");
    expect(deskDueDay({ kind: "pending", stepDueAt: null, formDueDay: null })).toBeNull();
    expect(deskDueDay({ kind: "changes", stepDueAt: new Date(), respondBy: "2026-12-09" })).toBe("2026-12-09");
  });
  it("range = oldest overdue day (at most 30 back) .. 14 ahead; overdue days first; outside and no due date go to the notes", () => {
    const chart = deskChart(
      [
        item({ requestId: 1, dueDay: "2026-12-04" }), // overdue 3 days
        item({ requestId: 2, dueDay: "2026-12-07", kind: "hold" }), // today
        item({ requestId: 3, dueDay: "2026-12-09", kind: "changes" }),
        item({ requestId: 4, dueDay: "2026-10-01" }), // more than 30 days overdue
        item({ requestId: 5, dueDay: "2027-01-30" }), // later
        item({ requestId: 6, dueDay: null, kind: "hold" }),
        item({ requestId: 1, dueDay: "2026-12-04" }), // the same request again: once
      ],
      now,
    );
    expect(chart.days[0]).toBe("2026-12-04");
    expect(chart.days.at(-1)).toBe("2026-12-21");
    expect(chart.days).toHaveLength(3 + 1 + DESK_AHEAD_DAYS);
    expect(chart.todayIndex).toBe(3);
    expect(chart.overdueDays).toBe(3);
    expect(chart.values.pending[0]).toBe(1);
    expect(chart.values.hold[3]).toBe(1);
    expect(chart.values.changes[5]).toBe(1);
    expect(chart.olderOverdue).toEqual({ pending: 1, hold: 0, changes: 0 });
    expect(chart.later).toEqual({ pending: 1, hold: 0, changes: 0 });
    expect(chart.noDue).toEqual({ pending: 0, hold: 1, changes: 0 });
  });
  it("nothing overdue: starts today; the 30-day cap holds", () => {
    const fresh = deskChart([item({ dueDay: "2026-12-10" })], now);
    expect(fresh).toMatchObject({ todayIndex: 0, overdueDays: 0 });
    expect(fresh.days).toHaveLength(DESK_AHEAD_DAYS + 1);
    const capped = deskChart([item({ dueDay: "2026-11-07" })], now);
    expect(capped.days[0]).toBe("2026-11-07");
    expect(capped.overdueDays).toBe(DESK_PAST_DAYS);
  });
});
