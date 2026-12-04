import { formatDate } from "@/lib/format/date";
import { chainAbove } from "@/server/work/hierarchy";
import { whatsappValue } from "@/server/notifications/templates";
import { buildSnapshot, dedupe, generatedLabel, indiaDay, itemsFor, MODULES, overdueDays, snapshotHash, type OverdueItem, type OverdueModule, type OverdueSnapshot } from "@/server/reports/overdue/model";

// v1.110.0 (D-640..D-642): the WhatsApp side of the daily overdue report.
// Pure and unit-tested. Everything here is built from the SAME items and the
// SAME per-person snapshot as the email (model.ts buildSnapshot), so the
// email, the WhatsApp PDF, the team PDF and /users/overdue always agree.
//
// The team report (D-641): a manager's whole reporting line below them, at
// every level (the "My team" rule, D-538, without the manager: their own items
// are in their own report), listing ONLY the people who have something
// overdue, by name; each person's part is their own report's sections.

export interface TeamMember {
  id: number;
  name: string;
  reportsTo: string | null; // their reporting manager's name
}

export interface TeamPerson {
  id: number;
  name: string;
  reportsTo: string | null;
  counts: Record<OverdueModule, number>;
  total: number;
  snapshot: OverdueSnapshot; // the person's own report (same sections and tables as their email)
}

export interface TeamSnapshot {
  version: 1;
  day: string;
  generatedAt: string;
  generatedLabel: string;
  manager: { id: number; name: string };
  people: TeamPerson[]; // only people with overdue items, by name
  totals: Record<OverdueModule, number>;
  total: number;
  top: { id: number; name: string; total: number } | null; // the person with the most items (ties: by name)
}

const zero = (): Record<OverdueModule, number> => ({ APPROVALS: 0, TASKS: 0, PROJECTS: 0, TICKETS: 0, MEETINGS: 0 });

export interface TeamInput {
  manager: { id: number; name: string };
  members: readonly TeamMember[]; // everyone below the manager (any order; active people only)
  items: readonly OverdueItem[]; // collected for (at least) these members
  now: Date;
  baseUrl: string;
}

// Null when nobody below the manager has anything overdue (nothing is sent).
export function buildTeamSnapshot(input: TeamInput): TeamSnapshot | null {
  const people: TeamPerson[] = [];
  for (const member of input.members) {
    if (member.id === input.manager.id) continue;
    const snapshot = buildSnapshot({ recipient: { id: member.id, name: member.name }, cc: null, items: itemsFor(input.items, member.id), now: input.now, baseUrl: input.baseUrl });
    if (!snapshot) continue;
    const counts = zero();
    for (const section of snapshot.sections) counts[section.module] = section.count;
    people.push({ id: member.id, name: member.name, reportsTo: member.reportsTo, counts, total: snapshot.total, snapshot });
  }
  if (people.length === 0) return null;
  people.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  const totals = zero();
  for (const person of people) for (const mod of MODULES) totals[mod] += person.counts[mod];
  const top = [...people].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name) || a.id - b.id)[0]!;
  return {
    version: 1,
    day: indiaDay(input.now),
    generatedAt: input.now.toISOString(),
    generatedLabel: generatedLabel(input.now),
    manager: input.manager,
    people,
    totals,
    total: people.reduce((sum, person) => sum + person.total, 0),
    top: { id: top.id, name: top.name, total: top.total },
  };
}

export const teamSnapshotHash = (team: TeamSnapshot) => snapshotHash(team as unknown as OverdueSnapshot);
export const teamPdfFileName = (team: TeamSnapshot) => `Team_Overdue_Report_${team.day}.pdf`;

// ---- WhatsApp variables (D-642) ------------------------------------------------------------
// Meta refuses a parameter with a new line or tab, more than four spaces in a
// row, or nothing at all; whatsappValue flattens and fills them. Names are
// cut to 60 characters, so the four or six values together stay under 200
// characters and the approved body (≤ 1,024 with its values) never overflows.
export const NAME_MAX = 60;
export const firstName = (name: string) => (name.trim().split(/\s+/)[0] ?? name).trim() || name;
const name = (value: string) => whatsappValue(value, NAME_MAX);
// "4 Dec 2026" (the report's India day).
export const reportDate = (day: string) => formatDate(day);

// How many India days the oldest item is overdue (0 = it fell due today).
export function oldestOverdueDays(items: readonly OverdueItem[], now: Date): number {
  return dedupe(items).reduce((max, item) => Math.max(max, overdueDays(item.dueAt, now, item.dueIsDay)), 0);
}

// ars_overdue_report_pdf_v1: {{1}} first name, {{2}} date, {{3}} items, {{4}} days the oldest is overdue.
export function individualVariables(snapshot: OverdueSnapshot, items: readonly OverdueItem[], now: Date): string[] {
  return [name(firstName(snapshot.recipient.name)), whatsappValue(reportDate(snapshot.day)), String(snapshot.total), String(oldestOverdueDays(items, now))];
}

// ars_overdue_team_summary_v1: {{1}} manager's first name, {{2}} date, {{3}} people,
// {{4}} items, {{5}} the person with the most items, {{6}} their items.
export function teamVariables(team: TeamSnapshot): string[] {
  return [name(firstName(team.manager.name)), whatsappValue(reportDate(team.day)), String(team.people.length), String(team.total), name(team.top?.name ?? "-"), String(team.top?.total ?? 0)];
}

// The dynamic part of the "View overdue items" button (base https://approval.arssteels.net/{{1}}).
export const SELF_BUTTON = "users/overdue";
export const TEAM_BUTTON = "users/overdue?scope=team";

// Who gets a team summary: every manager above someone with overdue items (all levels).
export function managersAbove(owners: readonly number[], managerOf: ReadonlyMap<number, number | null>): number[] {
  const out = new Set<number>();
  for (const owner of owners) for (const manager of chainAbove(managerOf, owner)) out.add(manager);
  return [...out].sort((a, b) => a - b);
}
