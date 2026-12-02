import type { Metric } from "@/server/analytics/metrics";

// v1.103.0 (D-564; owner's brief §7 "06 Ticket Analytics", TD-057 by the owner's
// default): Ticket Analytics keeps "Completed by IT" on the IT completion date
// (D-501) and labels it so, and adds the closing-date count beside it, so the
// figures reconcile with the Ticketing module's own pages (Ticket dashboards,
// coordinator board, lists), which count Closed by the closing date.
const SCOPES = "Everyone with Ticketing, for the tickets they may see (My team: the whole reporting line below them)";

export const TICKET_METRICS_V1103: readonly Metric[] = [
  {
    key: "k2_closed_by_date",
    board: "Ticket analytics",
    reliability: "Reliable",
    name: "Closed (by closing date)",
    meaning:
      "Tickets closed in the period, whenever they were raised: confirmed by the requester, closed automatically, or closed by the Super Admin. This is the date the Ticketing module's pages use; Completed by IT uses the date IT completed the work (D-501), so the two can differ for tickets awaiting confirmation (TD-057).",
    formula: "COUNT(status CLOSED, closed_at in the period)",
    includes: "Tickets raised before the period; auto closed tickets",
    excludes: "Tickets awaiting confirmation (completed by IT, not closed); reopened tickets that are open again; tickets in the Super Admin bin",
    timing: "Period",
    unit: "count",
    source: "tickets.status, closed_at",
    scopes: SCOPES,
    direction: "neutral",
    timeBasis: "n/a",
    drill: "tickets:register:closed",
  },
];
