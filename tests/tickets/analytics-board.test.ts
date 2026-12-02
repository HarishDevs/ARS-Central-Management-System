import { describe, expect, it } from "vitest";
import {
  assigneeLoad,
  boardHref,
  change,
  durationText,
  figuresOf,
  groupFilter,
  groupOf,
  onTimeRate,
  openByStatus,
  pageInfo,
  pageNumbers,
  parseTicketBoardQuery,
  performanceByGroup,
  statusByGroup,
  ticketPeriodInput,
  twelveMonths,
  type BoardTicket,
} from "@/server/tickets/analytics-board";
import { comparisonPeriod, resolvePeriod } from "@/server/analytics/periods";

// v1.99.0 (D-506..D-513, owner's Ticket Analytics brief): the pure rules of the
// redesigned Ticket board: the address, grouping, Total rows (from the
// tickets, never averages of averages), page maths and the period presets.
const NOW = new Date("2026-12-01T06:30:00Z"); // 12:00 IST
const hoursBefore = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
let next = 0;
function ticket(over: Partial<BoardTicket> = {}): BoardTicket {
  next += 1;
  return {
    id: next,
    categoryId: 1,
    categoryName: "IT Software",
    typeId: 10,
    typeName: "Access request",
    priority: "NORMAL",
    status: "NEW",
    closeKind: null,
    departmentId: 5,
    departmentName: "Finance",
    requesterId: 100,
    requesterName: "Asha",
    assigneeId: null,
    assigneeName: null,
    submittedAt: hoursBefore(48),
    firstResponseAt: null,
    resolvedAt: null,
    closedAt: null,
    dueAt: null,
    requiredOn: null,
    reopenCount: 0,
    rating: null,
    ...over,
  };
}

describe("the address (D-506, D-508)", () => {
  it("keeps only valid values; unknown or hostile text is dropped", () => {
    const query = parseTicketBoardQuery({ tab: "register", cat: "3", form: "x1", dept: "0", prio: "URGENT", group: "assignee", assignee: "0", tstatus: "REOPENED", timely: "DELAY", view: "overdue", q: "  printer  ", sort: "ageing", dir: "desc", page: "4", size: "50" });
    expect(query).toMatchObject({ tab: "register", categoryId: 3, typeId: null, departmentId: 0, priority: "URGENT", group: "assignee", assigneeId: 0, status: "REOPENED", timeliness: "DELAY", view: "overdue", q: "printer", sort: "ageing", dir: "desc", page: 4, size: 50 });
    const bad = parseTicketBoardQuery({ tab: "admin", cat: "1 OR 1=1", dept: "-2", prio: "HIGHEST", group: "salary", view: "secret", sort: "k.id; DROP", size: "1000", page: "-5" });
    expect(bad).toMatchObject({ tab: "overview", categoryId: null, departmentId: null, priority: null, group: null, view: "raised", sort: null, size: 10, page: 1 });
    expect(parseTicketBoardQuery({ q: "x".repeat(500) }).q).toHaveLength(100);
  });
  it("the v1.59.2 ?tpriority= link still picks the priority", () => {
    expect(parseTicketBoardQuery({ tpriority: "HIGH" }).priority).toBe("HIGH");
    expect(parseTicketBoardQuery({ tpriority: "ALL" }).priority).toBeNull();
  });
  it("changing the tab drops the list's page, search and sort; empty values are left out", () => {
    const carry = { board: "tickets", tab: "register", q: "vpn", page: "3", sort: "title", cat: "2", prio: "" };
    expect(boardHref("/users/analytics", carry, { tab: "status" })).toBe("/users/analytics?board=tickets&tab=status&cat=2");
    expect(boardHref("/users/analytics", carry, { page: "4" })).toBe("/users/analytics?board=tickets&tab=register&q=vpn&page=4&sort=title&cat=2");
  });
});

describe("period presets (D-507)", () => {
  it("the Ticket board opens on This month; an explicit period wins", () => {
    expect(ticketPeriodInput({}).key).toBe("this_month");
    expect(ticketPeriodInput({ period: "7d" }).key).toBe("7d");
    expect(resolvePeriod(ticketPeriodInput({}), "2026-12-01")).toMatchObject({ from: "2026-12-01", to: "2026-12-01" });
  });
  it("This year is 1 Jan to today; the previous period is equally long and just before", () => {
    const year = resolvePeriod({ key: "this_year" }, "2026-03-10");
    expect(year).toMatchObject({ from: "2026-01-01", to: "2026-03-10", label: "This year" });
    expect(comparisonPeriod(year, "PREVIOUS")).toMatchObject({ from: "2025-10-24", to: "2025-12-31" });
    expect(comparisonPeriod(resolvePeriod({ key: "this_month" }, "2026-12-15"), "PREVIOUS")).toMatchObject({ from: "2026-11-01", to: "2026-11-15" });
  });
  it("twelve calendar months end with the period's month", () => {
    expect(twelveMonths("2026-12-01")).toEqual(["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
    expect(twelveMonths("2026-02-28")[0]).toBe("2025-03");
  });
});

describe("page maths (D-512)", () => {
  it("clamps the page, works out the rows shown and the offset", () => {
    expect(pageInfo(42, 1, 10)).toEqual({ page: 1, pages: 5, offset: 0, first: 1, last: 10, total: 42 });
    expect(pageInfo(42, 5, 10)).toMatchObject({ first: 41, last: 42, offset: 40 });
    expect(pageInfo(42, 99, 10)).toMatchObject({ page: 5 });
    expect(pageInfo(0, 3, 25)).toEqual({ page: 1, pages: 1, offset: 0, first: 0, last: 0, total: 0 });
    expect(pageInfo(100, 2, 100)).toMatchObject({ page: 1, pages: 1 });
  });
  it("page buttons: first, last, two either side, gaps between", () => {
    expect(pageNumbers(1, 1)).toEqual([1]);
    expect(pageNumbers(1, 5)).toEqual([1, 2, 3, "gap", 5]);
    expect(pageNumbers(6, 12)).toEqual([1, "gap", 4, 5, 6, 7, 8, "gap", 12]);
    expect(pageNumbers(12, 12)).toEqual([1, "gap", 10, 11, 12]);
  });
});

describe("figures and Total rows (D-509, D-511)", () => {
  it("averages come from the tickets, not from the group averages", () => {
    // Group A: one ticket, 2 h to first response. Group B: three tickets, 10 h each.
    const a = ticket({ categoryId: 1, categoryName: "A", firstResponseAt: hoursBefore(46) });
    const b = [1, 2, 3].map(() => ticket({ categoryId: 2, categoryName: "B", firstResponseAt: hoursBefore(38) }));
    const result = performanceByGroup([a, ...b], "category");
    expect(result.rows.map((row) => [row.group.label, row.firstResponse])).toEqual([
      ["B", 10],
      ["A", 2],
    ]);
    expect(result.total.firstResponse).toBe(8); // (2 + 30) / 4, not (2 + 10) / 2 = 6
    expect(result.total.raised).toBe(4);
  });
  it("Completed by IT, Closed, Auto closed, Reopened, Rating as before (v1.98.0)", () => {
    const rows = [
      ticket({ status: "AWAITING_CONFIRMATION", resolvedAt: hoursBefore(10), rating: null }),
      ticket({ status: "CLOSED", closeKind: "AUTO", resolvedAt: hoursBefore(20), closedAt: hoursBefore(1), rating: 4 }),
      ticket({ status: "CLOSED", closeKind: "CONFIRMED", resolvedAt: null, closedAt: hoursBefore(30), rating: 5 }),
      ticket({ status: "REOPENED", resolvedAt: hoursBefore(40), reopenCount: 1 }),
    ];
    const figures = figuresOf(rows);
    expect(figures).toMatchObject({ raised: 4, completed: 3, closed: 2, autoClosed: 1, open: 1, reopened: 1, rating: 4.5, rated: 2 });
    expect(figures.resolution).toBeCloseTo((38 + 28 + 18) / 3, 5);
  });
  it("no data is N/A, never 0", () => {
    const figures = figuresOf([ticket()]);
    expect(figures.firstResponse).toBeNull();
    expect(durationText(figures.resolution)).toBe("N/A");
    expect(onTimeRate({ total: 0, onTime: 0, delay: 0, overdue: 0, notDue: 0 })).toBeNull();
    expect(durationText(30)).toBe("1.3 days");
  });
});

describe("Status by group (D-510, D-513)", () => {
  it("groups by department (No department last), the same classification, a Total row and On-time %", () => {
    const rows = [
      ticket({ departmentId: 5, departmentName: "Finance", status: "CLOSED", resolvedAt: hoursBefore(5), closedAt: hoursBefore(1), dueAt: hoursBefore(2) }), // on time
      ticket({ departmentId: 5, departmentName: "Finance", status: "AWAITING_CONFIRMATION", resolvedAt: hoursBefore(1), dueAt: hoursBefore(2) }), // delay
      ticket({ departmentId: 6, departmentName: "Admin", status: "ASSIGNED", dueAt: hoursBefore(2) }), // overdue
      ticket({ departmentId: null, departmentName: null, status: "NEW", requiredOn: "2026-12-05" }), // not due
    ];
    const result = statusByGroup(rows, "department", NOW);
    expect(result.rows.map((row) => [row.group.label, row.total, row.onTime, row.delay, row.overdue, row.notDue])).toEqual([
      ["Admin", 1, 0, 0, 1, 0],
      ["Finance", 2, 1, 1, 0, 0],
      ["No department", 1, 0, 0, 0, 1],
    ]);
    expect(result.total).toMatchObject({ total: 4, onTime: 1, delay: 1, overdue: 1, notDue: 1, onTimeRate: 25 });
    expect(result.rows[1]!.onTimeRate).toBe(50);
  });
  it("every grouping has a drill-down filter", () => {
    const row = ticket({ assigneeId: null, priority: "URGENT", requesterId: 7, typeId: 12 });
    expect(groupFilter("assignee", groupOf(row, "assignee"))).toEqual({ assignee: "0" });
    expect(groupFilter("priority", groupOf(row, "priority"))).toEqual({ prio: "URGENT" });
    expect(groupFilter("requester", groupOf(row, "requester"))).toEqual({ requester: "7" });
    expect(groupFilter("form", groupOf(row, "form"))).toEqual({ form: "12" });
    expect(groupFilter("department", groupOf(ticket({ departmentId: null }), "department"))).toEqual({ dept: "0" });
    // Priorities keep their own order (Critical first), not A–Z.
    const byPriority = statusByGroup([ticket({ priority: "NORMAL" }), ticket({ priority: "URGENT" }), ticket({ priority: "HIGH" })], "priority", NOW);
    expect(byPriority.rows.map((item) => item.group.label)).toEqual(["Critical", "Most Important", "Normal"]);
  });
});

describe("current position (D-512)", () => {
  it("open by status lists every open status, zeros included", () => {
    expect(openByStatus([{ status: "NEW" }, { status: "NEW" }, { status: "REOPENED" }]).map((item) => item.count)).toEqual([2, 0, 0, 0, 1]);
  });
  it("assignee load: Not assigned included, awaiting apart, sorted by overdue then open", () => {
    const rows = assigneeLoad(
      [
        { assigneeId: 1, assigneeName: "Ravi", status: "ASSIGNED", dueAt: hoursBefore(1), requiredOn: null },
        { assigneeId: 1, assigneeName: "Ravi", status: "AWAITING_CONFIRMATION", dueAt: hoursBefore(1), requiredOn: null },
        { assigneeId: 2, assigneeName: "Sita", status: "IN_PROGRESS", dueAt: null, requiredOn: null },
        { assigneeId: 2, assigneeName: "Sita", status: "NEW", dueAt: null, requiredOn: null },
        { assigneeId: null, assigneeName: null, status: "NEW", dueAt: hoursBefore(3), requiredOn: null },
        { assigneeId: null, assigneeName: null, status: "NEW", dueAt: hoursBefore(3), requiredOn: null },
      ],
      NOW,
    );
    expect(rows).toEqual([
      { id: null, name: "Not assigned", open: 2, overdue: 2, awaiting: 0 },
      { id: 1, name: "Ravi", open: 1, overdue: 1, awaiting: 1 },
      { id: 2, name: "Sita", open: 2, overdue: 0, awaiting: 0 },
    ]);
  });
  // v1.103.0 (D-565, TD-058 closed; intended change): overdue now uses the Target date, else the
  // end of the Required date's India day, the same due as Status by group.
  it("assignee load: a ticket with only a past Required date is overdue (TD-058)", () => {
    const now = new Date("2026-11-20T06:30:00Z");
    const rows = assigneeLoad(
      [
        { assigneeId: 3, assigneeName: "Mani", status: "NEW", dueAt: null, requiredOn: "2026-11-17" },
        { assigneeId: 3, assigneeName: "Mani", status: "NEW", dueAt: null, requiredOn: "2026-11-20" },
        { assigneeId: 3, assigneeName: "Mani", status: "AWAITING_CONFIRMATION", dueAt: null, requiredOn: "2026-11-17" },
      ],
      now,
    );
    expect(rows).toEqual([{ id: 3, name: "Mani", open: 2, overdue: 1, awaiting: 1 }]);
  });
  it("comparison: difference and percent; no percent from zero", () => {
    expect(change(89, 21)).toEqual({ diff: 68, percent: 324 });
    expect(change(3, 0)).toEqual({ diff: 3, percent: null });
  });
});
