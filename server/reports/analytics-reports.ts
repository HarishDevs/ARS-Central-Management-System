import "server-only";
import type { ReportDefinition, ReportResult } from "@/server/reports/catalogue";
import { ticketRegister } from "@/lib/db/repositories/ticket-analytics.repository";
import { istEnd, istStart, registerFilter, ticketBoardContext } from "@/server/analytics/modules/tickets/data";
import { TICKET_REGISTER_COLUMNS, ticketRegisterCells } from "@/server/analytics/modules/tickets/export";

// v1.103.0 (D-566; Stage 1 audit §8 v1.103.0, bug 8, TD-073): the Ticket
// register of Ticket Analytics as a report, so a register over the 5,000-row
// direct download is made as a background export (up to 50,000 rows for CSV
// and Excel, 5,000 for PDF; server/reports/background.ts). It reads exactly the
// list on screen: the same loader (ticketRegister) with the module's own spec
// (ticketBoardContext validates every filter, the view, the search and the
// sort), the scope chosen in the report (re-resolved for the person when it
// runs), and the report's period. Reports are for IT and the Super Admin only
// (canUseReports), like every report since v1.7.1.
const EVERYONE = ["MINE", "APPROVALS", "TEAM", "DEPARTMENT", "ORGANISATION"] as const;

export function analyticsReports(cap: () => number): ReportDefinition[] {
  return [
    {
      key: "ticket_register",
      group: "Tickets", // v1.108.0 (D-620)
      module: "tickets",
      name: "Ticket register (Analytics)",
      description: "The Ticket Analytics register with its filters, view, search and sort: up to 50,000 rows in the background.",
      scopes: EVERYONE,
      usesPeriod: true,
      run: async (scope, viewer, filter, query = {}): Promise<ReportResult> => {
        const raw: Record<string, string | undefined> = { ...query, scope: scope.kind, period: filter.period.key, from: filter.period.from, to: filter.period.to, tab: "register", page: undefined, size: undefined };
        const context = await ticketBoardContext(viewer, raw);
        const limit = cap();
        const result = await ticketRegister(context.ticketScope, {
          view: context.query.view,
          from: istStart(context.period.from),
          to: istEnd(context.period.to),
          filter: registerFilter(context),
          q: context.query.q,
          sort: context.query.sort,
          dir: context.query.dir,
          offset: 0,
          limit: limit + 1,
          now: context.now,
        });
        return { columns: TICKET_REGISTER_COLUMNS, rows: result.rows.slice(0, limit).map((row) => ticketRegisterCells(row, context.now)), truncated: result.total > limit };
      },
    },
  ];
}
