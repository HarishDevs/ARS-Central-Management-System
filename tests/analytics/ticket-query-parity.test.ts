import { describe, expect, it } from "vitest";
import { parseTicketBoardQuery, ticketPeriodInput, boardHref } from "@/server/tickets/analytics-board";
import { parseAnalyticsQuery, periodInput, moduleHref } from "@/server/analytics/core/query";
import { TICKET_QUERY_SPEC } from "@/server/analytics/modules/tickets/spec";
import { TICKET_PRIORITIES } from "@/server/modules/settings";
import { TICKET_STATUSES } from "@/server/tickets/rules";

// v1.101.0 (D-532, D-536): the Ticket board's address is now read by the shared
// filter engine. The oracle below is v1.99.0's parseTicketBoardQuery, copied
// verbatim from origin/main 1693c135 (server/tickets/analytics-board.ts) before
// it was changed; the shared parser must give exactly its result for every input.
type Query = Record<string, string | undefined>;
const V199 = (() => {
  const TICKET_TABS = ["overview", "status", "performance", "live", "register"];
  const GROUP_KEYS = ["department", "category", "form", "requester", "priority", "assignee"];
  const TIMELINESS = ["ON_TIME", "DELAY", "OVERDUE", "NOT_DUE"];
  const VIEWS = ["raised", "completed", "reopened", "open", "overdue", "awaiting", "all"];
  const SORTS = ["number", "title", "category", "form", "priority", "requester", "department", "assignee", "status", "raised", "target", "completed", "closed", "ageing"];
  const PAGE_SIZES = [10, 25, 50, 100];
  const id = (value: string | undefined, allowZero = false): number | null => {
    if (value === undefined || !/^\d{1,12}$/.test(value)) return null;
    const n = Number(value);
    return n > 0 || (allowZero && n === 0) ? n : null;
  };
  const pick = (value: string | undefined, allowed: readonly string[]) => (allowed.includes(value ?? "") ? (value as string) : null);
  return (query: Query) => {
    const size = Number(query.size);
    return {
      tab: pick(query.tab, TICKET_TABS) ?? "overview",
      categoryId: id(query.cat),
      typeId: id(query.form),
      departmentId: id(query.dept, true),
      priority: pick(query.prio ?? query.tpriority, TICKET_PRIORITIES),
      group: pick(query.group, GROUP_KEYS),
      assigneeId: id(query.assignee, true),
      requesterId: id(query.requester),
      status: pick(query.tstatus, TICKET_STATUSES),
      timeliness: pick(query.timely, TIMELINESS),
      view: pick(query.view, VIEWS) ?? "raised",
      q: (query.q ?? "").trim().slice(0, 100),
      sort: pick(query.sort, SORTS),
      dir: query.dir === "desc" ? "desc" : "asc",
      page: Math.max(1, Math.min(100_000, Math.floor(Number(query.page)) || 1)),
      size: PAGE_SIZES.includes(size) ? size : 10,
    };
  };
})();

const VALUES: Record<string, (string | undefined)[]> = {
  tab: [undefined, "", "overview", "status", "performance", "live", "register", "REGISTER", "x"],
  cat: [undefined, "", "0", "1", "42", "-1", "1.5", "abc", "1234567890123", "007"],
  form: [undefined, "3", "0", " 3"],
  dept: [undefined, "0", "5", "-0", "x"],
  prio: [undefined, "", "URGENT", "HIGH", "NORMAL", "urgent"],
  tpriority: [undefined, "HIGH", "bad"],
  group: [undefined, "department", "category", "form", "requester", "priority", "assignee", "team"],
  assignee: [undefined, "0", "9", "none"],
  requester: [undefined, "0", "12"],
  tstatus: [undefined, "NEW", "CLOSED", "AWAITING_CONFIRMATION", "open"],
  timely: [undefined, "ON_TIME", "DELAY", "OVERDUE", "NOT_DUE", "LATE"],
  view: [undefined, "raised", "completed", "reopened", "open", "overdue", "awaiting", "all", "deleted"],
  q: [undefined, "", "  VPN  ", "x".repeat(150), "100%_"],
  sort: [undefined, "number", "ageing", "drop table", "status"],
  dir: [undefined, "asc", "desc", "DESC"],
  page: [undefined, "", "0", "1", "7", "-3", "2.9", "999999", "abc", "Infinity"],
  size: [undefined, "10", "25", "50", "100", "999", "0", "x"],
};

// A deterministic pseudo-random walk over the combinations (2,000 addresses).
function* addresses(count: number): Generator<Query> {
  let seed = 1101;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31);
  for (let index = 0; index < count; index += 1) {
    const query: Query = {};
    for (const [name, values] of Object.entries(VALUES)) {
      const value = values[next() % values.length];
      if (value !== undefined) query[name] = value;
    }
    yield query;
  }
}

describe("Ticket Analytics address parity (shared filter engine vs v1.99.0)", () => {
  it("every field of 2,000 addresses parses exactly as v1.99.0 did", () => {
    for (const query of addresses(2000)) {
      expect(parseTicketBoardQuery(query), JSON.stringify(query)).toEqual(V199(query));
      expect(parseAnalyticsQuery(query, TICKET_QUERY_SPEC)).toEqual(V199(query));
    }
  });

  it("each value on its own, and the empty address", () => {
    expect(parseTicketBoardQuery({})).toEqual(V199({}));
    for (const [name, values] of Object.entries(VALUES)) for (const value of values) expect(parseTicketBoardQuery({ [name]: value }), `${name}=${value}`).toEqual(V199({ [name]: value }));
  });

  it("the period defaults to This month (D-507), as before", () => {
    expect(ticketPeriodInput({})).toEqual({ key: "this_month", from: undefined, to: undefined });
    expect(ticketPeriodInput({ period: "custom", from: "2026-11-01", to: "2026-11-30" })).toEqual(periodInput({ period: "custom", from: "2026-11-01", to: "2026-11-30" }, TICKET_QUERY_SPEC));
  });

  it("links drop the list keys when the tab changes (boardHref = moduleHref)", () => {
    const carry = { tab: "register", page: "3", q: "vpn", sort: "number", dir: "desc", cat: "2" };
    expect(boardHref("/users/analytics/tickets", carry, { tab: "live" })).toBe("/users/analytics/tickets?tab=live&cat=2");
    expect(boardHref("/x", carry, { page: "4" })).toBe(moduleHref("/x", carry, { page: "4" }));
    expect(boardHref("/x", {}, {})).toBe("/x");
  });
});
