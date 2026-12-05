import type { QuerySpec } from "@/server/analytics/core/query";
import { PAGE_SIZES } from "@/server/analytics/core/paging";
import { TICKET_PRIORITIES } from "@/server/modules/settings";
import { TICKET_STATUSES } from "@/server/tickets/rules";

// v1.101.0 (D-533, D-537): the Ticket Analytics module's address, declared for
// the shared filter engine (server/analytics/core/query.ts). The parameter
// names and the validation are exactly v1.99.0's parseTicketBoardQuery (D-506,
// D-508), which now reads through this spec; tests/analytics/ticket-query-parity.test.ts
// proves the two agree on every input.
// v1.112.0 (D-649): + "time" (Time Analysis; its own drill keys are in ./time.ts TIME_QUERY_SPEC).
export const TICKET_TAB_KEYS = ["overview", "status", "performance", "live", "register", "time"] as const;
export const TICKET_GROUP_KEYS = ["department", "category", "form", "requester", "priority", "assignee"] as const;
export const TICKET_TIMELINESS = ["ON_TIME", "DELAY", "OVERDUE", "NOT_DUE"] as const;
// v1.103.0 (D-564): + "closed" (closed in the period, by the closing date; TD-057).
export const TICKET_VIEW_KEYS = ["raised", "completed", "reopened", "open", "overdue", "awaiting", "closed", "all"] as const;
export const TICKET_SORT_KEYS = ["number", "title", "category", "form", "priority", "requester", "department", "assignee", "status", "raised", "target", "completed", "closed", "ageing"] as const;

export const TICKET_QUERY_SPEC: QuerySpec = {
  defaultPeriod: "this_month", // D-507
  fields: {
    tab: { kind: "enum", param: "tab", values: TICKET_TAB_KEYS, fallback: "overview" },
    categoryId: { kind: "id", param: "cat" },
    typeId: { kind: "id", param: "form" },
    departmentId: { kind: "id", param: "dept", allowZero: true }, // 0 = no department
    // v1.59.2's ?tpriority= link still works (D-508).
    priority: { kind: "enum", param: "prio", aliases: ["tpriority"], values: TICKET_PRIORITIES },
    group: { kind: "enum", param: "group", values: TICKET_GROUP_KEYS },
    assigneeId: { kind: "id", param: "assignee", allowZero: true }, // 0 = not assigned
    requesterId: { kind: "id", param: "requester" },
    status: { kind: "enum", param: "tstatus", values: TICKET_STATUSES },
    timeliness: { kind: "enum", param: "timely", values: TICKET_TIMELINESS },
    view: { kind: "enum", param: "view", values: TICKET_VIEW_KEYS, fallback: "raised" },
    q: { kind: "text", param: "q", max: 100 },
    sort: { kind: "enum", param: "sort", values: TICKET_SORT_KEYS },
    dir: { kind: "dir", param: "dir" },
    page: { kind: "page", param: "page", max: 100_000 },
    size: { kind: "size", param: "size", sizes: PAGE_SIZES, fallback: 10 },
  },
};
