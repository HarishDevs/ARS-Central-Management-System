import type { QuerySpec } from "@/server/analytics/core/query";
import type { ModuleKey } from "@/server/analytics/core/registry";
import { TICKET_QUERY_SPEC } from "@/server/analytics/modules/tickets/spec";
import { APPROVAL_QUERY_SPEC } from "@/server/analytics/modules/approvals/spec";
import { TASK_QUERY_SPEC } from "@/server/analytics/modules/tasks/spec";
import { INFO_QUERY_SPEC } from "@/server/analytics/modules/information/spec";
import { MEETING_QUERY_SPEC } from "@/server/analytics/modules/meetings/spec";
import { EXECUTIVE_QUERY_SPEC } from "@/server/analytics/modules/executive/spec";
import { PEOPLE_QUERY_SPEC } from "@/server/analytics/modules/people/spec";
import { SLA_QUERY_SPEC } from "@/server/analytics/modules/sla/spec";
import { TRENDS_QUERY_SPEC } from "@/server/analytics/modules/trends/spec";
import { QUALITY_QUERY_SPEC } from "@/server/analytics/modules/quality/spec";

// v1.101.0 (D-533): the address spec of each module on the shared filter
// engine. v1.106.0 (D-600, D-604): every module is on it now (the Analytics
// Center's minimal CENTER_SPEC is gone with its last boards).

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
  // v1.105.0 (D-578, D-582): on the shared filter engine (TD-076 closed for these two).
  people: PEOPLE_QUERY_SPEC,
  sla: SLA_QUERY_SPEC,
  // v1.106.0 (D-600, D-604): on the shared filter engine (TD-076 closed for these two).
  trends: TRENDS_QUERY_SPEC,
  quality: QUALITY_QUERY_SPEC,
};
