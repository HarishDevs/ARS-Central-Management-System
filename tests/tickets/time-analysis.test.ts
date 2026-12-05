import { describe, expect, it } from "vitest";
import { addWorkingHours, workingHoursBetween, type WorkingCalendar } from "@/server/workflows/calendar";
import {
  AGE_BANDS,
  CLOSE_BANDS,
  bandOf,
  hoursText,
  istSlot,
  median,
  narrowTimes,
  percentile,
  sortTimes,
  summarise,
  summarisePending,
  ticketTimes,
  type TimeEvent,
  type TimeTicketInput,
} from "@/server/tickets/time-analysis";
import { parseTimeQuery, TIME_QUERY_SPEC } from "@/server/analytics/modules/tickets/time";
import { TICKET_QUERY_SPEC, TICKET_TAB_KEYS } from "@/server/analytics/modules/tickets/spec";
import { METRIC_V2 } from "@/server/analytics/dictionary";

// v1.112.0 (D-649..D-654): Ticket Analytics → Time Analysis maths.
// India time: "2026-12-07T10:00:00+05:30" is Monday 7 Dec 2026, 10:00 IST.
const at = (text: string) => new Date(text);
const MON_SAT = new Set(["MON", "TUE", "WED", "THU", "FRI", "SAT"] as const);
const CAL: WorkingCalendar = { workingDays: MON_SAT, holidays: new Set() };
const HOLIDAY: WorkingCalendar = { workingDays: MON_SAT, holidays: new Set(["2026-12-08"]) };

function ticket(over: Partial<TimeTicketInput> = {}): TimeTicketInput {
  return {
    id: 1,
    ticketNo: "IT-0001",
    title: "Printer not working",
    categoryId: 10,
    categoryName: "Hardware",
    typeId: 100,
    typeName: "IT Hardware",
    priority: "NORMAL",
    status: "CLOSED",
    closeKind: "CONFIRMED",
    departmentId: 5,
    departmentName: "Production",
    requesterName: "Sample Requester",
    assigneeId: 7,
    assigneeName: "Sample Engineer",
    submittedAt: at("2026-12-07T10:00:00+05:30"),
    firstResponseAt: at("2026-12-07T10:30:00+05:30"),
    assignedAt: at("2026-12-07T10:30:00+05:30"),
    workStartedAt: at("2026-12-07T11:00:00+05:30"),
    resolvedAt: at("2026-12-07T14:00:00+05:30"),
    closedAt: at("2026-12-07T16:00:00+05:30"),
    reopenCount: 0,
    ...over,
  };
}
const ev = (time: string, action: string, to: string | null): TimeEvent => ({ at: at(time), action, to });
const SIMPLE_EVENTS = [
  ev("2026-12-07T10:00:00+05:30", "RAISED", "NEW"),
  ev("2026-12-07T10:30:00+05:30", "ASSIGNED", "ASSIGNED"),
  ev("2026-12-07T11:00:00+05:30", "WORK_STARTED", "IN_PROGRESS"),
  ev("2026-12-07T14:00:00+05:30", "WORK_COMPLETED", "AWAITING_CONFIRMATION"),
  ev("2026-12-07T16:00:00+05:30", "CONFIRMED", "CLOSED"),
];

describe("working hours reuse the approval clock's calendar (D-652, TD-061)", () => {
  it("counts a working day whole, skips the weekly off and holidays", () => {
    expect(workingHoursBetween(at("2026-12-07T10:00:00+05:30"), at("2026-12-08T10:00:00+05:30"), CAL)).toBe(24);
    // Sat 12 Dec 20:00 → Mon 14 Dec 02:00: Sat 4 h + Sunday off + Mon 2 h.
    expect(workingHoursBetween(at("2026-12-12T20:00:00+05:30"), at("2026-12-14T02:00:00+05:30"), CAL)).toBe(6);
    // Mon 7 Dec 22:00 → Wed 9 Dec 01:00 over the holiday on Tue 8 Dec: 2 h + 0 + 1 h.
    expect(workingHoursBetween(at("2026-12-07T22:00:00+05:30"), at("2026-12-09T01:00:00+05:30"), HOLIDAY)).toBe(3);
    // Entirely on a Sunday: no working time (but calendar time exists).
    expect(workingHoursBetween(at("2026-12-13T09:00:00+05:30"), at("2026-12-13T17:00:00+05:30"), CAL)).toBe(0);
  });
  it("is the inverse of addWorkingHours (the approvals engine)", () => {
    const start = at("2026-12-11T15:30:00+05:30");
    for (const end of ["2026-12-12T09:00:00+05:30", "2026-12-14T08:15:00+05:30", "2026-12-16T23:59:00+05:30"]) {
      const hours = workingHoursBetween(start, at(end), HOLIDAY)!;
      expect(addWorkingHours(start, hours, HOLIDAY).toISOString()).toBe(at(end).toISOString());
    }
  });
  it("missing or reversed moments are N/A, never 0", () => {
    expect(workingHoursBetween(null, at("2026-12-07T10:00:00+05:30"), CAL)).toBeNull();
    expect(workingHoursBetween(at("2026-12-08T10:00:00+05:30"), at("2026-12-07T10:00:00+05:30"), CAL)).toBeNull();
    expect(workingHoursBetween(at("2026-12-07T10:00:00+05:30"), at("2026-12-07T12:00:00+05:30"), { workingDays: new Set(), holidays: new Set() })).toBe(2);
  });
});

describe("statistics and bands", () => {
  it("percentiles are linear between ranks (PERCENTILE.INC); median = P50", () => {
    expect(percentile([1, 2, 3, 4], 50)).toBe(2.5);
    expect(percentile([4, 1, 3, 2], 90)).toBeCloseTo(3.7);
    expect(median([5])).toBe(5);
    expect(percentile([], 90)).toBeNull();
  });
  it("a band includes its lower bound", () => {
    expect(bandOf(0.99, CLOSE_BANDS).key).toBe("lt1");
    expect(bandOf(1, CLOSE_BANDS).key).toBe("h1_2");
    expect(bandOf(24, CLOSE_BANDS).key).toBe("d1_2");
    expect(bandOf(48, CLOSE_BANDS).key).toBe("gt2d");
    expect(bandOf(500, CLOSE_BANDS).key).toBe("gt2d");
    expect(bandOf(168, AGE_BANDS).key).toBe("gt7d");
    expect(bandOf(3.9, AGE_BANDS).key).toBe("lt4");
    expect(CLOSE_BANDS.map((band) => band.label)).toEqual(["Under 1 hour", "1–2 hours", "2–4 hours", "4–8 hours", "8–12 hours", "12–24 hours", "1–2 days", "Over 2 days"]);
  });
  it("India-time hour and weekday buckets", () => {
    // Sun 6 Dec 2026 18:45 UTC = Mon 7 Dec 00:15 IST.
    expect(istSlot(at("2026-12-06T18:45:00Z"))).toEqual({ weekday: 1, hour: 0 });
    expect(istSlot(at("2026-12-13T23:59:00+05:30"))).toEqual({ weekday: 7, hour: 23 });
  });
  it("hours read as people read them", () => {
    expect(hoursText(0.5)).toBe("30 min");
    expect(hoursText(4.84)).toBe("4.8 h");
    expect(hoursText(72)).toBe("3.0 days");
    expect(hoursText(null)).toBe("N/A");
  });
});

describe("a ticket's times (D-650, D-651)", () => {
  it("stages of a simple ticket; confirmation outside the IT time", () => {
    const t = ticketTimes(ticket(), SIMPLE_EVENTS, CAL);
    expect(t.completed).toBe(true);
    expect(t.toComplete).toEqual({ calendar: 4, working: 4 });
    expect(t.response?.calendar).toBe(0.5);
    expect(t.assignment?.calendar).toBe(0);
    expect(t.pickup?.calendar).toBe(0.5);
    expect(t.itWork?.calendar).toBe(3);
    expect(t.confirmation?.calendar).toBe(2);
    expect(t.total?.calendar).toBe(6);
    expect(t.rounds).toBe(1);
    expect(t.firstCompletedAt?.toISOString()).toBe(t.finishedAt?.toISOString());
  });

  it("reopened: end to end to the latest completion, IT work summed over rounds, first vs latest closure", () => {
    const events = [
      ...SIMPLE_EVENTS.slice(0, 4),
      ev("2026-12-07T15:00:00+05:30", "REOPENED", "REOPENED"),
      ev("2026-12-07T15:30:00+05:30", "REASSIGNED_AFTER_REOPEN", "ASSIGNED"),
      ev("2026-12-07T16:00:00+05:30", "WORK_STARTED", "IN_PROGRESS"),
      ev("2026-12-07T17:00:00+05:30", "WORK_COMPLETED", "AWAITING_CONFIRMATION"),
      ev("2026-12-07T18:00:00+05:30", "CONFIRMED", "CLOSED"),
    ];
    const t = ticketTimes(ticket({ reopenCount: 1, workStartedAt: at("2026-12-07T16:00:00+05:30"), assignedAt: at("2026-12-07T15:30:00+05:30"), resolvedAt: at("2026-12-07T17:00:00+05:30"), closedAt: at("2026-12-07T18:00:00+05:30") }), events, CAL);
    expect(t.rounds).toBe(2);
    expect(t.toComplete?.calendar).toBe(7); // 10:00 → 17:00, the latest completion
    expect(t.itWork?.calendar).toBe(4); // 3 h + 1 h, not the hour with the requester
    expect(t.firstCompletedAt?.toISOString()).toBe(at("2026-12-07T14:00:00+05:30").toISOString());
    expect(t.finishedAt?.toISOString()).toBe(at("2026-12-07T17:00:00+05:30").toISOString());
    expect(t.firstAssignedAt?.toISOString()).toBe(at("2026-12-07T10:30:00+05:30").toISOString()); // the first, not the latest
    expect(t.pickup?.calendar).toBe(0.5);
  });

  it("missing moments are N/A, never 0 or invented", () => {
    const t = ticketTimes(ticket({ status: "NEW", firstResponseAt: null, assignedAt: null, workStartedAt: null, resolvedAt: null, closedAt: null, assigneeId: null, assigneeName: null }), [ev("2026-12-07T10:00:00+05:30", "RAISED", "NEW")], CAL);
    expect(t.completed).toBe(false);
    for (const stage of [t.toComplete, t.response, t.assignment, t.pickup, t.itWork, t.confirmation, t.total]) expect(stage).toBeNull();
  });

  it("awaiting confirmation: completed by IT, no confirmation or total yet", () => {
    const t = ticketTimes(ticket({ status: "AWAITING_CONFIRMATION", closedAt: null, closeKind: null }), SIMPLE_EVENTS.slice(0, 4), CAL);
    expect(t.completed).toBe(true);
    expect(t.toComplete?.calendar).toBe(4);
    expect(t.confirmation).toBeNull();
    expect(t.total).toBeNull();
  });

  it("older tickets without events use the columns, but never mix rounds of a reopened ticket", () => {
    const plain = ticketTimes(ticket(), [], CAL);
    expect(plain.itWork?.calendar).toBe(3);
    expect(plain.pickup?.calendar).toBe(0.5);
    const reopened = ticketTimes(ticket({ reopenCount: 1 }), [], CAL);
    expect(reopened.itWork).toBeNull();
    expect(reopened.pickup).toBeNull();
    expect(reopened.toComplete?.calendar).toBe(4); // raised → latest completion still known
  });

  it("an event missing on a never-reopened ticket: the column fills that gap", () => {
    const t = ticketTimes(ticket(), [ev("2026-12-07T10:00:00+05:30", "RAISED", "NEW")], CAL);
    expect(t.pickup?.calendar).toBe(0.5);
    expect(t.itWork?.calendar).toBe(3);
  });

  it("a span over a weekend: calendar and working hours differ", () => {
    // Raised Sat 12 Dec 18:00, completed Mon 14 Dec 10:00: 40 calendar h, 6 + 10 = 16 working h.
    const t = ticketTimes(ticket({ submittedAt: at("2026-12-12T18:00:00+05:30"), firstResponseAt: null, assignedAt: null, workStartedAt: null, resolvedAt: at("2026-12-14T10:00:00+05:30"), closedAt: at("2026-12-14T12:00:00+05:30") }), [], CAL);
    expect(t.toComplete).toEqual({ calendar: 40, working: 16 });
  });
});

describe("the page's figures", () => {
  const rows = [
    ticketTimes(ticket({ id: 1, ticketNo: "IT-1" }), SIMPLE_EVENTS, CAL), // 4 h
    ticketTimes(ticket({ id: 2, ticketNo: "IT-2", resolvedAt: at("2026-12-07T10:20:00+05:30"), closedAt: at("2026-12-07T11:00:00+05:30"), priority: "URGENT" }), [], CAL), // 20 min
    ticketTimes(ticket({ id: 3, ticketNo: "IT-3", resolvedAt: at("2026-12-08T22:00:00+05:30"), closedAt: null, status: "AWAITING_CONFIRMATION", assigneeId: 8, assigneeName: "Another Engineer", departmentId: null, departmentName: null, reopenCount: 1 }), [], CAL), // 36 h
    ticketTimes(ticket({ id: 4, ticketNo: "IT-4", status: "IN_PROGRESS", resolvedAt: null, closedAt: null, closeKind: null }), [], CAL), // open
  ];
  const s = summarise(rows);

  it("KPIs, time to complete statistics and within 8 / 24 h", () => {
    expect([s.total, s.completed, s.open]).toEqual([4, 3, 1]);
    expect(s.completedPct).toBe(75);
    expect(s.calendar.count).toBe(3);
    expect(s.calendar.average).toBeCloseTo((4 + 1 / 3 + 36) / 3);
    expect(s.calendar.median).toBe(4);
    expect(s.fastest?.id).toBe(2);
    expect(s.longest?.id).toBe(3);
    expect([s.within8, s.within24]).toEqual([2, 2]);
    expect(s.bands.find((band) => band.key === "lt1")?.count).toBe(1);
    expect(s.bands.find((band) => band.key === "d1_2")?.count).toBe(1);
    expect(s.bands.reduce((sum, band) => sum + band.count, 0)).toBe(3);
  });

  it("groups: department (no department), employee (open, over 8 h, reopened), priority (only those used)", () => {
    expect(s.departments.map((row) => row.name)).toEqual(["No department", "Production"]); // slowest first
    const another = s.employees.find((row) => row.id === 8)!;
    expect([another.total, another.completed, another.over8, another.reopened]).toEqual([1, 1, 1, 1]);
    const engineer = s.employees.find((row) => row.id === 7)!;
    expect([engineer.total, engineer.completed, engineer.open]).toEqual([3, 2, 1]);
    expect(s.priorities.map((row) => row.key)).toEqual(["URGENT", "NORMAL"]);
    expect(s.priorities[0]!.name).toBe("Critical");
  });

  it("busy hours: received by raise moment, completed by completion moment (IST)", () => {
    expect(s.heat.received[0]![10]).toBe(4); // Monday 10:00
    expect(s.heat.completed[1]![22]).toBe(1); // Tuesday 22:00
    expect(s.busiestDay).toEqual({ weekday: 1, count: 4 });
    expect(s.busiestHour).toEqual({ hour: 10, count: 4 });
    expect(s.hourly.completed.reduce((a, b) => a + b, 0)).toBe(3);
  });

  it("working share: Σ working ÷ Σ calendar", () => {
    expect(s.workingShare.workingPct).toBeCloseTo(100); // Mon–Tue, all working days
    expect(s.workingShare.nonWorking).toBeCloseTo(0);
  });

  it("pending now: ageing bands, unassigned, above Normal; awaiting confirmation is not pending", () => {
    const now = at("2026-12-10T10:00:00+05:30");
    const p = summarisePending(
      [
        ticket({ id: 11, status: "NEW", assigneeId: null, submittedAt: at("2026-12-10T08:00:00+05:30"), priority: "URGENT" }),
        ticket({ id: 12, status: "IN_PROGRESS", submittedAt: at("2026-12-01T10:00:00+05:30") }),
        ticket({ id: 13, status: "AWAITING_CONFIRMATION", submittedAt: at("2026-12-01T10:00:00+05:30") }),
      ],
      now,
    );
    expect(p.total).toBe(2);
    expect(p.unassigned).toBe(1);
    expect(p.aboveNormal).toBe(1);
    expect(p.bands.find((band) => band.key === "lt4")?.count).toBe(1);
    expect(p.bands.find((band) => band.key === "gt7d")?.count).toBe(1);
    expect(p.oldest[0]!.id).toBe(12);
  });

  it("the register narrows by view, band, weekday / hour and search, and sorts with N/A last", () => {
    const now = at("2026-12-10T10:00:00+05:30");
    const base = { band: null, weekday: null, hour: null, basis: "received" as const, q: "" };
    expect(narrowTimes(rows, { ...base, view: "completed" }, now).map((row) => row.id)).toEqual([1, 2, 3]);
    expect(narrowTimes(rows, { ...base, view: "over24" }, now).map((row) => row.id)).toEqual([3]);
    expect(narrowTimes(rows, { ...base, view: "within8" }, now).map((row) => row.id)).toEqual([1, 2]);
    expect(narrowTimes(rows, { ...base, view: "completed", band: "lt1" }, now).map((row) => row.id)).toEqual([2]);
    expect(narrowTimes(rows, { ...base, view: "reopened" }, now).map((row) => row.id)).toEqual([3]);
    expect(narrowTimes(rows, { ...base, view: "completed", weekday: 2, hour: 22, basis: "completed" }, now).map((row) => row.id)).toEqual([3]);
    expect(narrowTimes(rows, { ...base, view: "raised", q: "it-4" }, now).map((row) => row.id)).toEqual([4]);
    expect(sortTimes(rows, "calendar", "asc").map((row) => row.id)).toEqual([2, 1, 3, 4]);
    expect(sortTimes(rows, "calendar", "desc").map((row) => row.id)).toEqual([3, 1, 2, 4]);
  });
});

describe("the tab's address (D-649, D-654)", () => {
  it("Time Analysis is the sixth tab; its drill keys stay out of the board's spec (parity unchanged)", () => {
    expect(TICKET_TAB_KEYS).toEqual(["overview", "status", "performance", "live", "register", "time"]);
    const boardParams = Object.values(TICKET_QUERY_SPEC.fields).map((field) => field.param);
    for (const field of Object.values(TIME_QUERY_SPEC.fields)) expect(boardParams).not.toContain(field.param);
  });
  it("validates every drill key and keeps a band to its own list", () => {
    expect(parseTimeQuery({})).toEqual({ view: "raised", band: null, weekday: null, hour: null, basis: "received", sort: null });
    expect(parseTimeQuery({ tview: "completed", tband: "h2_4", wd: "3", hr: "0", hb: "completed", tsort: "working" })).toEqual({ view: "completed", band: "h2_4", weekday: 3, hour: 0, basis: "completed", sort: "working" });
    expect(parseTimeQuery({ tview: "pending", tband: "h2_4" }).band).toBeNull(); // a close band on the pending list
    expect(parseTimeQuery({ tview: "pending", tband: "d2_7" }).band).toBe("d2_7");
    expect(parseTimeQuery({ tview: "drop table", wd: "8", hr: "24", tsort: "x" })).toEqual({ view: "raised", band: null, weekday: null, hour: null, basis: "received", sort: null });
  });
  it("the dictionary defines every figure, with direction and time basis", () => {
    expect(METRIC_V2.tt_to_complete!.direction).toBe("down_good");
    expect(METRIC_V2.tt_to_complete!.timeBasis).toBe("calendar");
    expect(METRIC_V2.tt_to_complete_working!.timeBasis).toBe("working");
    expect(METRIC_V2.tt_completed!.direction).toBe("up_good");
    expect(METRIC_V2.tt_priority_target!.reliability).toBe("Unavailable");
    expect(METRIC_V2.tt_first_closure!.meaning).toContain("latest");
  });
});
