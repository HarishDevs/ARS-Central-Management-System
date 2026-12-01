import "server-only";
import type { ModuleExporter } from "@/server/analytics/core/export";
import type { ModuleKey } from "@/server/analytics/core/registry";
import { ticketExporter } from "@/server/analytics/modules/tickets/export";

// v1.101.0 (D-541): the modules that export through the shared route. The
// Analytics Center boards keep /api/analytics/export (employees, departments,
// monthly) until they move onto the shared shell (People v1.105, Trends v1.106).
export const MODULE_EXPORTERS: Partial<Record<ModuleKey, ModuleExporter>> = {
  tickets: ticketExporter,
};
