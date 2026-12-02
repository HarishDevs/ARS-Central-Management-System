import "server-only";
import type { ModuleExporter } from "@/server/analytics/core/export";
import type { ModuleKey } from "@/server/analytics/core/registry";
import { ticketExporter } from "@/server/analytics/modules/tickets/export";
import { approvalExporter } from "@/server/analytics/modules/approvals/export";
import { taskExporter } from "@/server/analytics/modules/tasks/export";
import { informationExporter } from "@/server/analytics/modules/information/export";
import { meetingExporter } from "@/server/analytics/modules/meetings/export";
import { executiveExporter } from "@/server/analytics/modules/executive/export";
import { peopleExporter } from "@/server/analytics/modules/people/export";
import { slaExporter } from "@/server/analytics/modules/sla/export";
import { trendsExporter } from "@/server/analytics/modules/trends/export";
import { qualityExporter } from "@/server/analytics/modules/quality/export";

// v1.101.0 (D-541): the modules that export through the shared route. The
// Analytics Center's Trends board keeps /api/analytics/export?kind=monthly until
// v1.106 (employees and departments redirect to People since v1.105, TD-075).
export const MODULE_EXPORTERS: Partial<Record<ModuleKey, ModuleExporter>> = {
  tickets: ticketExporter,
  // v1.102.0 (D-549)
  approvals: approvalExporter,
  tasks: taskExporter,
  // v1.103.0 (D-558, D-562)
  information: informationExporter,
  meetings: meetingExporter,
  // v1.104.0 (D-569, D-572)
  executive: executiveExporter,
  // v1.105.0 (D-578, D-582)
  people: peopleExporter,
  sla: slaExporter,
  // v1.106.0 (D-603, D-608)
  trends: trendsExporter,
  quality: qualityExporter,
};
