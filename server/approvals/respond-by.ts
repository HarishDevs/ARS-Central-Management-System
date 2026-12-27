import { formatDateTime, IST_OFFSET_MS } from "@/lib/format/date";
import { addWorkingDays, indiaDate, type WorkingCalendar } from "@/server/workflows/calendar";

// v1.127.0 (D-766, owner 27 Dec 2026): an approver who asks for changes says when
// the requester should respond by: a date AND a time (India time), in the future.
// The dialog fills in the default: the respond-by day of the overdue report
// (N working days after today; N = general.overdue_report_sent_back_days,
// default 2; weekly offs and holidays skipped) at the end of the office day.
// Pure and unit-tested.

// D-767: there is no office-hours setting; the end of the office day is 6:00 pm
// India time (the time meeting action items already use). Q-058 asks the owner.
export const RESPOND_BY_TIME = "18:00";
export const RESPOND_BY_MAX_DAYS = 366;

// "YYYY-MM-DDTHH:mm" in India time (what a date + time field holds).
export function defaultRespondByLocal(now: Date, workingDays: number, calendar: WorkingCalendar): string {
  return `${addWorkingDays(indiaDate(now), Math.max(1, Math.floor(workingDays)), calendar)}T${RESPOND_BY_TIME}`;
}

// The respond-by day of a request sent back before v1.127.0 (no time was
// chosen): the overdue report's day, at the end of the office day.
export function respondByFromDay(day: string): string {
  return `${day}T${RESPOND_BY_TIME}`;
}

// India "YYYY-MM-DDTHH:mm" → the moment (null: not a real date and time).
export function parseIndiaLocal(local: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local.trim());
  if (!match) return null;
  const [y, m, d, hh, mm] = match.slice(1).map(Number) as [number, number, number, number, number];
  if (hh > 23 || mm > 59) return null;
  const utc = Date.UTC(y, m - 1, d, hh, mm) - IST_OFFSET_MS;
  const back = new Date(utc + IST_OFFSET_MS);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) return null;
  return new Date(utc);
}

// The moment as India "YYYY-MM-DDTHH:mm" (for a date + time field).
export function toIndiaLocal(at: Date): string {
  return new Date(at.getTime() + IST_OFFSET_MS).toISOString().slice(0, 16);
}

// Why this respond-by can't be used (null: it can).
export function respondByProblem(at: Date | null, now: Date): string | null {
  if (!at) return "Choose the date and time the requester should respond by.";
  if (at.getTime() <= now.getTime()) return "Choose a date and time in the future.";
  if (at.getTime() - now.getTime() > RESPOND_BY_MAX_DAYS * 86_400_000) return "Choose a date within a year.";
  return null;
}

// "29 Dec 2026, 6:00 pm" (the app's one date-time format).
export const respondByText = (at: Date | string) => formatDateTime(at);
