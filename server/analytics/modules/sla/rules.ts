import type { Severity, SlaModule, SlaState } from "@/server/analytics/modules/sla/spec";

// v1.105.0 (D-583..D-585): the SLA & Compliance rules, pure (the SQL, the page,
// the export and the tests all read them).
//
// Approaching (D-584): an open record is "approaching" its due time
//  - approvals: Approval Analytics' own rule (75 % of the response time used,
//    semantics.ts APPROACHING_SHARE; working hours, paused while on hold);
//  - tasks, tickets, meeting MOM: due within the next 24 hours (calendar). No
//    rule existed for them before v1.105; this one is defined here and in the
//    metric dictionary (s_approaching).
export const SLA_APPROACHING_HOURS = 24;

// Severity of a breach (D-585), from how long past the due time it is (or was
// when done): calendar hours for every module (approval due times are set in
// working hours, but the time past due is measured on the clock).
export const SEVERITY_HOURS = { low: 24, medium: 24 * 7 } as const;
export function severityOf(breachHours: number | null): Severity | null {
  if (breachHours === null || breachHours < 0) return null;
  if (breachHours <= SEVERITY_HOURS.low) return "low";
  if (breachHours <= SEVERITY_HOURS.medium) return "medium";
  return "high";
}
// The same rule in SQL, on an expression in minutes.
export const severitySql = (minutes: string) => `CASE WHEN ${minutes} IS NULL THEN NULL WHEN ${minutes} <= ${SEVERITY_HOURS.low * 60} THEN 'low' WHEN ${minutes} <= ${SEVERITY_HOURS.medium * 60} THEN 'medium' ELSE 'high' END`;

// Compliance = met ÷ (met + done late), over the records DONE in each module's
// period basis. Open records past due are breaches too, but have no outcome yet,
// so they are shown beside the rate, not in it. Null when nothing was done.
export function compliance(met: number, late: number): number | null {
  const done = met + late;
  return done > 0 ? Math.round((met / done) * 1000) / 10 : null;
}

// What time an SLA is measured in, per module (owner's brief §7 08: "distinguish
// working-time SLA from calendar time").
export const SLA_TIME_BASIS: Record<SlaModule, "working" | "calendar"> = { approvals: "working", tasks: "calendar", tickets: "calendar", meetings: "calendar" };
export const TIME_BASIS_TEXT = { working: "Working hours (the approval's response time; paused while on hold)", calendar: "Calendar time" } as const;

// The date each module's period counts by (each module's own basis, so a
// figure equals the module's figure).
export const SLA_DATE_BASIS: Record<SlaModule, string> = {
  approvals: "Steps decided in the period (decision date); open steps: now",
  tasks: "Tasks completed in the period (completion date); open tasks: now",
  tickets: "Tickets raised in the period (as Ticket Analytics' status tables)",
  meetings: "Meetings scheduled in the period (MOM due time set)",
};
export const SLA_DUE_TEXT: Record<SlaModule, string> = {
  approvals: "The step's due time (its response time, set in working hours)",
  tasks: "The task's due date (the one it has now)",
  tickets: "The Target date, else the end of the Required date (India day)",
  meetings: "The meeting's MOM due time; done = MOM submitted",
};

export interface StateCounts {
  WITHIN: number;
  LATE: number;
  OVERDUE: number;
  APPROACHING: number;
  ON_TRACK: number;
  PAUSED: number;
}
export const emptyCounts = (): StateCounts => ({ WITHIN: 0, LATE: 0, OVERDUE: 0, APPROACHING: 0, ON_TRACK: 0, PAUSED: 0 });
export const breaches = (counts: StateCounts) => counts.LATE + counts.OVERDUE;
export const totalOf = (counts: StateCounts) => counts.WITHIN + counts.LATE + counts.OVERDUE + counts.APPROACHING + counts.ON_TRACK + counts.PAUSED;
export function addCounts(into: StateCounts, from: StateCounts): StateCounts {
  for (const key of Object.keys(into) as SlaState[]) into[key] += from[key];
  return into;
}

// "3 d 4 h", "5 h", "40 min": a breach duration in calendar time.
export function durationText(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes)) return "—";
  const value = Math.max(0, Math.round(minutes));
  if (value < 60) return `${value} min`;
  const hours = Math.floor(value / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return rest ? `${days} d ${rest} h` : `${days} d`;
}

// The record a breach row opens.
export function recordPath(module: SlaModule, id: number): string {
  switch (module) {
    case "approvals":
      return `/users/requests/${id}`;
    case "tasks":
      return `/users/tasks/${id}`;
    case "tickets":
      return `/users/tickets/${id}`;
    case "meetings":
      return `/users/meetings/${id}`;
  }
}
