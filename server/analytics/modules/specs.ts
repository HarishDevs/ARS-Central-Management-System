import type { QuerySpec } from "@/server/analytics/core/query";
import type { ModuleKey } from "@/server/analytics/core/registry";
import { TICKET_QUERY_SPEC } from "@/server/analytics/modules/tickets/spec";
import { APPROVAL_QUERY_SPEC } from "@/server/analytics/modules/approvals/spec";
import { TASK_QUERY_SPEC } from "@/server/analytics/modules/tasks/spec";
import { INFO_QUERY_SPEC } from "@/server/analytics/modules/information/spec";
import { MEETING_QUERY_SPEC } from "@/server/analytics/modules/meetings/spec";
import { EXECUTIVE_QUERY_SPEC } from "@/server/analytics/modules/executive/spec";

// v1.101.0 (D-533): the address spec of each module on the shared filter
// engine. Modules still rendered by the Analytics Center boards (their own
// readers) use a minimal spec for saved views: scope, period and comparison,
// plus their board-specific parameters.
const CENTER_SPEC = (extra: QuerySpec["fields"] = {}): QuerySpec => ({ defaultPeriod: "30d", fields: extra });

export const MODULE_QUERY_SPECS: Record<ModuleKey, QuerySpec> = {
  // v1.104.0 (D-569): on the shared filter engine.
  executive: EXECUTIVE_QUERY_SPEC,
  // v1.102.0 (D-544, D-547): on the shared filter engine.
  approvals: APPROVAL_QUERY_SPEC,
  tasks: TASK_QUERY_SPEC,
  // v1.103.0 (D-558, D-562): on the shared filter engine (meetings keeps mscope=all).
  information: INFO_QUERY_SPEC,
  meetings: MEETING_QUERY_SPEC,
  tickets: TICKET_QUERY_SPEC,
  people: CENTER_SPEC({ q: { kind: "text", param: "q", max: 60 }, sort: { kind: "enum", param: "sort", values: ["name", "pending", "overdue", "tasks_open", "tasks_overdue", "acks_pending"] } }),
  sla: CENTER_SPEC(),
  trends: CENTER_SPEC(),
  quality: CENTER_SPEC(),
};
