import { describe, expect, it } from "vitest";
import { parseAnalyticsQuery } from "@/server/analytics/core/query";
import { legacyAnalyticsHref, legacyAnalyticsTarget } from "@/server/analytics/core/legacy";
import { boardOfModule } from "@/server/analytics/core/registry";
import { cleanViewQuery } from "@/server/analytics/core/views";
import { MODULE_QUERY_SPECS } from "@/server/analytics/modules/specs";
import { METRIC_V2 } from "@/server/analytics/dictionary";
import { PEOPLE_QUERY_SPEC, departmentsShown, type PeopleQuery } from "@/server/analytics/modules/people/spec";
import { SLA_QUERY_SPEC, SLA_VIEW_STATES, priorityLabel, type SlaQuery } from "@/server/analytics/modules/sla/spec";
import { activeInPeriod, ackRate, bandOf, completionRate, concentration, emptyFigures, groupPeople, hasOpenWork, onTimeRate, pageOf, searchGroups, sortGroups, type PersonRow } from "@/server/analytics/modules/people/rules";
import { compliance, durationText, recordPath, severityOf, severitySql, SLA_TIME_BASIS } from "@/server/analytics/modules/sla/rules";

// v1.105.0 (D-578..D-586): the pure parts of People & Departments and SLA &
// Compliance: their addresses, the old board links, grouping (sums and rates
// from summed numerators, never averages of rates), sorting, the workload
// measures, and the SLA rules (severity, compliance, time basis).
const person = (id: number, name: string, extra: Partial<PersonRow> = {}, figures: Partial<ReturnType<typeof emptyFigures>> = {}): PersonRow => ({
  id,
  name,
  loginId: name.toLowerCase(),
  active: true,
  departmentId: 1,
  department: "Stores",
  designation: "Executive",
  managerId: 9,
  manager: "Mona",
  hodId: 8,
  hod: "Hari",
  ...extra,
  figures: { ...emptyFigures(), ...figures },
});

describe("People & Departments address", () => {
  const parse = (raw: Record<string, string>) => parseAnalyticsQuery<PeopleQuery>(raw, PEOPLE_QUERY_SPEC);
  it("validates every value; unknown values fall back", () => {
    expect(parse({})).toMatchObject({ tab: "overview", group: "employee", departmentId: null, rank: "tasks_open", sort: null, size: 25, page: 1 });
    expect(parse({ tab: "register", group: "hod", dept: "0", rank: "tickets_open", sort: "tasks_overdue", dir: "desc", size: "50" })).toMatchObject({ tab: "register", group: "hod", departmentId: 0, rank: "tickets_open", sort: "tasks_overdue", dir: "desc", size: 50 });
    expect(parse({ tab: "x", group: "salary", dept: "-1", sort: "score; DROP", size: "7" })).toMatchObject({ tab: "overview", group: "employee", departmentId: null, sort: null, size: 25 });
    expect(parse({ q: "x".repeat(300) }).q).toHaveLength(100);
  });
  it("department figures only for My department(s) and Whole organisation", () => {
    expect(["ORGANISATION", "DEPARTMENT", "TEAM", "MINE"].map(departmentsShown)).toEqual([true, true, false, false]);
  });
  it("old ?board=employees|departments|sla links land on the new tabs; the board decision is unchanged", () => {
    expect(legacyAnalyticsHref("/users/analytics", { board: "employees", period: "90d" })).toBe("/users/analytics/people?period=90d&tab=employees");
    expect(legacyAnalyticsHref("/admin/insights/analytics", { board: "departments" })).toBe("/admin/insights/analytics/people?tab=departments");
    expect(legacyAnalyticsTarget({ board: "sla", scope: "TEAM" })).toEqual({ module: "sla", query: { scope: "TEAM" } });
    expect(boardOfModule("people", "register")).toBe("employees");
    expect(boardOfModule("people", "departments", ["employees"])).toBe("employees");
  });
  it("saved views keep the module's own parameters", () => {
    expect(cleanViewQuery({ tab: "register", group: "manager", dept: "4", q: "ann", page: "3", evil: "<x>" }, MODULE_QUERY_SPECS.people)).toEqual({ tab: "register", group: "manager", dept: "4", q: "ann" });
    expect(cleanViewQuery({ tab: "register", smod: "tasks", view: "late", sev: "high", by: "employee" }, MODULE_QUERY_SPECS.sla)).toEqual({ tab: "register", smod: "tasks", view: "late", sev: "high", by: "employee" });
  });
});

describe("People rules", () => {
  const rows = [
    person(1, "Asha", {}, { tasksOpen: 4, tasksOverdue: 1, cohortDone: 3, tasksAssigned: 5, cohortCancelled: 1, tasksOnTime: 3, tasksLate: 1, ackEligible: 4, acked: 3 }),
    person(2, "Bala", { departmentId: 2, department: "Finance", hodId: null, hod: null }, { tasksOpen: 10, cohortDone: 0, tasksAssigned: 2, ackEligible: 1, acked: 0 }),
    person(3, "Chitra", { active: false, managerId: null, manager: null }, { tasksOpen: 1, cohortDone: 1, tasksAssigned: 1 }),
  ];
  it("rates are worked out from the summed numerator and denominator, never an average of rates", () => {
    const [stores] = groupPeople(rows, "department");
    expect(stores!.label).toBe("Finance"); // by name
    const store = groupPeople(rows, "department").find((row) => row.id === 1)!;
    expect(store.members).toBe(2);
    expect(store.people).toBe(1); // Chitra is inactive
    expect(store.figures.tasksOpen).toBe(5);
    expect(completionRate(store.figures)).toBe(80); // (3 + 1) ÷ (5 + 1 − 1)
    expect(onTimeRate(rows[0]!.figures)).toBe(75);
    expect(ackRate(rows[0]!.figures)).toBe(75);
    expect(completionRate(rows[1]!.figures)).toBe(0);
    expect(completionRate(emptyFigures())).toBeNull();
  });
  it("HOD and manager groups; people without one are grouped last", () => {
    const hods = groupPeople(rows, "hod");
    expect(hods.map((row) => row.label)).toEqual(["Hari", "No head of department"]);
    const managers = groupPeople(rows, "manager");
    expect(managers[managers.length - 1]!.label).toBe("No reporting manager");
    expect(managers.find((row) => row.id === 9)!.figures.tasksOpen).toBe(14);
  });
  it("sorting: the column, empty values last either way, then the name (stable); search; pages", () => {
    const people = groupPeople(rows, "employee");
    expect(sortGroups(people, "tasks_open", "desc").map((row) => row.id)).toEqual([2, 1, 3]);
    expect(sortGroups(people, "on_time", "asc").map((row) => row.id)).toEqual([1, 2, 3]); // no rate → last
    expect(sortGroups(people, "on_time", "desc").map((row) => row.id)).toEqual([1, 2, 3]);
    expect(searchGroups(people, "finance").map((row) => row.id)).toEqual([2]);
    expect(pageOf(people, 9, 2)).toMatchObject({ page: { page: 2, pages: 2, first: 3, last: 3 } });
  });
  it("open work, activity, workload bands and concentration", () => {
    expect(hasOpenWork(rows[0]!.figures)).toBe(true);
    expect(hasOpenWork(emptyFigures())).toBe(false);
    expect(activeInPeriod({ ...emptyFigures(), acked: 1 })).toBe(true);
    expect([0, 1, 5, 6, 20, 21].map(bandOf)).toEqual(["0", "1-5", "1-5", "6-10", "11-20", "over20"]);
    expect(concentration([10, 4, 1, 0, 0, 0, 1, 1, 1, 1, 1])).toEqual({ share: 85, holders: 8, total: 20 });
    expect(concentration([0, 0])).toEqual({ share: null, holders: 0, total: 0 });
  });
});

describe("SLA rules", () => {
  it("severity from the hours past due: Low ≤ 24 h, Medium ≤ 7 days, High beyond", () => {
    expect([null, -1, 0, 24, 24.1, 168, 169].map(severityOf)).toEqual([null, null, "low", "low", "medium", "medium", "high"]);
    expect(severitySql("m")).toBe("CASE WHEN m IS NULL THEN NULL WHEN m <= 1440 THEN 'low' WHEN m <= 10080 THEN 'medium' ELSE 'high' END");
  });
  it("compliance = met ÷ (met + done late); nothing done = no rate", () => {
    expect(compliance(3, 1)).toBe(75);
    expect(compliance(0, 0)).toBeNull();
    expect(compliance(2, 1)).toBe(66.7);
  });
  it("working hours for approvals, calendar time for the rest; durations; record links", () => {
    expect(SLA_TIME_BASIS).toEqual({ approvals: "working", tasks: "calendar", tickets: "calendar", meetings: "calendar" });
    expect([null, 40, 60, 25 * 60, 48 * 60].map(durationText)).toEqual(["—", "40 min", "1 h", "1 d 1 h", "2 d"]);
    expect(recordPath("approvals", 5)).toBe("/users/requests/5");
    expect(recordPath("tickets", 6)).toBe("/users/tickets/6");
  });
  it("the address and its views", () => {
    const parse = (raw: Record<string, string>) => parseAnalyticsQuery<SlaQuery>(raw, SLA_QUERY_SPEC);
    expect(parse({})).toMatchObject({ tab: "overview", view: "breached", module: null, severity: null, compare: "department", size: 10 });
    expect(parse({ tab: "register", smod: "information", sev: "critical", by: "salary", dept: "0" })).toMatchObject({ tab: "register", module: null, severity: null, compare: "department", departmentId: 0 });
    expect(SLA_VIEW_STATES.breached).toEqual(["LATE", "OVERDUE"]);
    expect(SLA_VIEW_STATES.closed).toEqual(["WITHIN", "LATE"]);
    expect(priorityLabel("tickets", "URGENT")).toBe("Critical");
    expect(priorityLabel("tasks", "URGENT")).toBe("Urgent");
  });
  it("every new figure is in the dictionary with a direction, a time basis and a drill-down", () => {
    for (const key of ["p_headcount", "p_active_period", "p_with_open_work", "p_avg_open_tasks", "p_concentration", "p_on_time_rank", "s_overall_compliance", "s_met", "s_breached", "s_approaching", "s_breach_duration", "s_severity", "s_mom_compliance", "s_info_unavailable"]) {
      const metric = METRIC_V2[key];
      expect(metric, key).toBeDefined();
      expect(metric!.direction, key).toMatch(/up_good|down_good|neutral/);
    }
    expect(METRIC_V2.s_overall_compliance!.direction).toBe("up_good");
    expect(METRIC_V2.s_breached!.direction).toBe("down_good");
    expect(METRIC_V2.s_overall_compliance!.module).toBe("sla");
    expect(METRIC_V2.p_headcount!.module).toBe("people");
    expect(METRIC_V2.s_info_unavailable!.reliability).toBe("Unavailable");
  });
});
