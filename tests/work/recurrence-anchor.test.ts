import { describe, expect, it } from "vitest";
import { nextOccurrence, parseRecurrence, ruleToGiveBack, withoutPlannedDay } from "@/server/work/more-rules";

// QA-WF-04 (v1.42.1): a series keeps its day of the month and its planned day.
describe("repeating tasks don't drift", () => {
  it("monthly on the 31st: 31 Jan → 28 Feb → 31 Mar", () => {
    const rule = parseRecurrence({ kind: "MONTHLY", every: 1 })!;
    const feb = nextOccurrence(rule, "2027-01-31", "2027-01-31");
    expect(feb.planned).toBe("2027-02-28");
    const mar = nextOccurrence(parseRecurrence(JSON.parse(JSON.stringify(feb.rule)))!, "2027-02-28", "2027-02-28");
    expect(mar.planned).toBe("2027-03-31");
  });

  it("a holiday move of one occurrence doesn't move the next", () => {
    const rule = parseRecurrence({ kind: "MONTHLY", every: 1 })!;
    const first = nextOccurrence(rule, "2027-02-15", "2027-02-15"); // planned 15 Mar
    expect(first.planned).toBe("2027-03-15");
    // 15 Mar was moved to 16 Mar for a holiday, so the task's due day is the 16th.
    const second = nextOccurrence(first.rule, "2027-03-16", "2027-03-16");
    expect(second.planned).toBe("2027-04-15");
  });

  it("weekly after a holiday move keeps its weekday", () => {
    const rule = parseRecurrence({ kind: "WEEKLY", every: 1, weekdays: [1] })!; // Mondays
    const next = nextOccurrence(rule, "2027-03-01", "2027-03-01");
    expect(next.planned).toBe("2027-03-08");
    expect(nextOccurrence(next.rule, "2027-03-09", "2027-03-09").planned).toBe("2027-03-15");
  });

  it("an old rule without the new fields still works", () => {
    expect(parseRecurrence('{"kind":"DAILY","every":2}')).toMatchObject({ kind: "DAILY", every: 2 });
  });
});

// v1.119.4 (D-702, owner 22 Dec 2026): a due date a person changed wins over the
// remembered planned day, and the next task is never made for a day that has come.
describe("v1.119.4: edited due dates and late completions", () => {
  const daily = parseRecurrence({ kind: "DAILY", every: 1, planned: "2026-12-10" })!;

  it("owner's example: due 10 Dec, changed to 13 Dec, closed 13 Dec → next 14 Dec", () => {
    expect(nextOccurrence(daily, "2026-12-13", "2026-12-13", { dueChangedByPerson: true }).planned).toBe("2026-12-14");
    // A change saved from v1.119.4 drops the planned day from the rule itself.
    const edited = parseRecurrence(withoutPlannedDay(daily))!;
    expect(edited.planned).toBeUndefined();
    expect(nextOccurrence(edited, "2026-12-13", "2026-12-13").planned).toBe("2026-12-14");
    // Even when the change can't be seen, the next task is never in the past.
    expect(nextOccurrence(daily, "2026-12-13", "2026-12-13").planned).toBe("2026-12-14");
  });

  it("daily, moved to a later day than it was closed: the series goes on from the new date", () => {
    expect(nextOccurrence(daily, "2026-12-20", "2026-12-13", { dueChangedByPerson: true }).planned).toBe("2026-12-21");
    expect(nextOccurrence(daily, "2026-12-20", "2026-12-13").planned).toBe("2026-12-14"); // no person change: the plan
  });

  it("completed late without an edit: daily → the day after completion; every 2 days stays on its rhythm", () => {
    expect(nextOccurrence(daily, "2026-12-10", "2026-12-13").planned).toBe("2026-12-14");
    const two = parseRecurrence({ kind: "DAILY", every: 2, planned: "2026-12-10" })!;
    expect(nextOccurrence(two, "2026-12-10", "2026-12-13").planned).toBe("2026-12-14");
    const three = parseRecurrence({ kind: "DAILY", every: 3, planned: "2026-12-10" })!;
    expect(nextOccurrence(three, "2026-12-10", "2026-12-13").planned).toBe("2026-12-16"); // 13 is the completion day: on to 16
    expect(nextOccurrence(daily, "2026-12-10", "2026-12-10").planned).toBe("2026-12-11"); // on time: unchanged
    expect(nextOccurrence(daily, "2026-12-10", "2026-12-09").planned).toBe("2026-12-11"); // early: unchanged
  });

  it("weekly on Mon and Thu: an edited date, a late completion", () => {
    const weekly = parseRecurrence({ kind: "WEEKLY", every: 1, weekdays: [1, 4], planned: "2026-12-10" })!; // Thu 10 Dec
    // Moved to Mon 21 Dec, closed early on Tue 15 Dec: next Thu 24 Dec.
    expect(nextOccurrence(weekly, "2026-12-21", "2026-12-15", { dueChangedByPerson: true }).planned).toBe("2026-12-24");
    // Not moved, closed late on Tue 15 Dec: Mon 14 has passed, so Thu 17.
    expect(nextOccurrence(weekly, "2026-12-10", "2026-12-15").planned).toBe("2026-12-17");
    // Every 2 weeks on Mondays, closed two weeks late: stays on the fortnight.
    const fortnight = parseRecurrence({ kind: "WEEKLY", every: 2, weekdays: [1], planned: "2026-11-30" })!;
    expect(nextOccurrence(fortnight, "2026-11-30", "2026-12-15").planned).toBe("2026-12-28");
  });

  it("monthly keeps its day of the month after an edit; a late completion goes to the next month", () => {
    const monthly = parseRecurrence({ kind: "MONTHLY", every: 1, anchorDay: 10, planned: "2026-12-10" })!;
    expect(nextOccurrence(monthly, "2026-12-13", "2026-12-13", { dueChangedByPerson: true }).planned).toBe("2027-01-10");
    // Moved into January: the next one is in February, on the 10th.
    expect(nextOccurrence(monthly, "2027-01-05", "2026-12-20", { dueChangedByPerson: true }).planned).toBe("2027-02-10");
    // Not moved, closed on 15 Jan (after 10 Jan): 10 Feb, not a task already overdue.
    expect(nextOccurrence(monthly, "2026-12-10", "2027-01-15").planned).toBe("2027-02-10");
    const yearly = parseRecurrence({ kind: "YEARLY", every: 1, planned: "2025-12-10" })!;
    expect(nextOccurrence(yearly, "2025-12-10", "2026-12-13").planned).toBe("2027-12-10");
  });

  it("the series' own holiday move still doesn't drift (no person change)", () => {
    const monthly = parseRecurrence({ kind: "MONTHLY", every: 1, anchorDay: 15, planned: "2027-03-15" })!;
    expect(nextOccurrence(monthly, "2027-03-16", "2027-03-16").planned).toBe("2027-04-15");
    // Daily planned on a holiday Sunday, the task moved to Monday and closed then: Tuesday, never Monday again.
    const sunday = parseRecurrence({ kind: "DAILY", every: 1, planned: "2026-12-13" })!;
    expect(nextOccurrence(sunday, "2026-12-14", "2026-12-14").planned).toBe("2026-12-15");
  });

  it("AFTER_DONE is unchanged: counted from the completion day", () => {
    const after = parseRecurrence({ kind: "AFTER_DONE", every: 2, planned: "2026-12-10" })!;
    expect(nextOccurrence(after, "2026-12-10", "2026-12-13").planned).toBe("2026-12-15");
    expect(nextOccurrence(after, "2026-12-20", "2026-12-13", { dueChangedByPerson: true }).planned).toBe("2026-12-15");
  });

  it("Undo then complete again: the rule given back plans again, never in the past", () => {
    const edited = parseRecurrence(withoutPlannedDay(daily))!; // the person moved it to 13 Dec
    const first = nextOccurrence(edited, "2026-12-13", "2026-12-13");
    expect(first.planned).toBe("2026-12-14");
    const back = ruleToGiveBack(edited, first.rule)!; // saved with the RECURRED event
    expect(back).toEqual(edited);
    expect(nextOccurrence(back, "2026-12-13", "2026-12-14").planned).toBe("2026-12-15"); // completed again a day later
    // An old event without the saved rule: the next task's rule without its planned day.
    const legacy = ruleToGiveBack(null, first.rule)!;
    expect(legacy.planned).toBeUndefined();
    expect(nextOccurrence(legacy, "2026-12-13", "2026-12-13").planned).toBe("2026-12-14");
  });

  it("withoutPlannedDay drops only the planned day", () => {
    expect(JSON.parse(withoutPlannedDay({ kind: "MONTHLY", every: 1, anchorDay: 31, planned: "2027-02-28" })!)).toEqual({ kind: "MONTHLY", every: 1, anchorDay: 31, weekdays: [] });
    expect(withoutPlannedDay({ kind: "DAILY", every: 1 })).toBeNull();
    expect(withoutPlannedDay(null)).toBeNull();
    expect(withoutPlannedDay("not json")).toBeNull();
  });
});
