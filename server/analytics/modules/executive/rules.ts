import { overdueDays, type OverdueItem } from "@/server/reports/overdue/model";
import { ATTENTION_MODULE_KEYS, delayBandOf, type AttentionModule, type AttentionSort, type DelayBand } from "@/server/analytics/modules/executive/spec";

// v1.104.0 (D-572; owner's brief §7 01 P3 "Management Attention"): the
// operational priority register, made from the overdue records the v1.100
// collector already reads (server/reports/overdue/collect.ts: real fields,
// the Super Admin bin left out). Pure: the rows, the search, the sort and the
// counts, so the paging and the sort are unit-tested; the scope and the
// confidential-meeting rule are applied before (attention.ts).
export interface AttentionRow {
  key: string; // the collector's record key (APPROVAL:<step>, TASK:<id>, TICKET:<id>, MEETING:<id>, POINT:<id>)
  module: AttentionModule;
  part: string | null; // meetings: MOM action, schedule, follow-up
  ref: string;
  title: string;
  department: string | null; // the owner's department today
  owner: string; // the responsible person (both names for a meeting's Coordinator and Owner)
  delegateFor: string | null; // an approval held by a delegate for the approver away
  priority: string | null;
  ageDays: number | null; // India days since the record began (null: not recorded)
  dueAt: Date;
  dueIsDay: boolean;
  delayDays: number; // India calendar days overdue (0 = fell due earlier today)
  delay: DelayBand;
  status: string;
  path: string; // the record itself (/users/…)
}

const DAY_MS = 86_400_000;
const IST_MS = 330 * 60_000;
const indiaDayOf = (moment: Date) => new Date(moment.getTime() + IST_MS).toISOString().slice(0, 10);
export function ageDays(createdAt: Date | undefined, now: Date): number | null {
  if (!createdAt || Number.isNaN(createdAt.getTime())) return null;
  return Math.max(0, Math.round((Date.parse(`${indiaDayOf(now)}T00:00:00Z`) - Date.parse(`${indiaDayOf(createdAt)}T00:00:00Z`)) / DAY_MS));
}

// One approval step held by a delegate is the same record as the approver's:
// keep the approver's own copy when both are in the scope (no double count).
export function withoutDelegateCopies(items: readonly OverdueItem[]): OverdueItem[] {
  const keys = new Set(items.map((item) => item.key));
  return items.filter((item) => !(item.delegateFor && keys.has(item.key.replace(/:d\d+$/, ""))));
}

export function attentionRow(item: OverdueItem, now: Date, people: ReadonlyMap<number, { name: string; department: string | null }>): AttentionRow {
  const owners = item.ownerIds.map((id) => people.get(id)).filter((person): person is { name: string; department: string | null } => Boolean(person));
  const delayDays = overdueDays(item.dueAt, now, item.dueIsDay);
  return {
    key: item.key,
    module: item.module as AttentionModule, // SENT_BACK items are filtered out before (data.ts, D-662)
    part: item.part ?? null,
    ref: item.ref,
    title: item.title,
    department: owners[0]?.department ?? null,
    owner: owners.length ? [...new Set(owners.map((person) => person.name))].join(", ") : (item.assignee ?? item.approver ?? "—"),
    delegateFor: item.delegateFor?.name ?? null,
    priority: item.priority ?? null,
    ageDays: ageDays(item.createdAt, now),
    dueAt: item.dueAt,
    dueIsDay: Boolean(item.dueIsDay),
    delayDays,
    delay: delayBandOf(delayDays),
    status: item.status,
    path: item.path,
  };
}

export interface AttentionFilter {
  module: AttentionModule | null;
  delay: DelayBand | null;
  q: string;
}
export function filterAttention(rows: readonly AttentionRow[], filter: AttentionFilter): AttentionRow[] {
  const needle = filter.q.trim().toLowerCase();
  return rows.filter(
    (row) =>
      (!filter.module || row.module === filter.module) &&
      (!filter.delay || row.delay === filter.delay) &&
      (!needle || [row.ref, row.title, row.owner, row.department ?? "", row.status].some((text) => text.toLowerCase().includes(needle))),
  );
}

const PRIORITY_RANK: Record<string, number> = { URGENT: 4, CRITICAL: 4, HIGH: 3, NORMAL: 2, MEDIUM: 2, LOW: 1 };
const sortValue = (row: AttentionRow, sort: AttentionSort): string | number | null => {
  switch (sort) {
    case "module":
      return ATTENTION_MODULE_KEYS.indexOf(row.module);
    case "record":
      return row.ref.toLowerCase();
    case "department":
      return row.department?.toLowerCase() ?? null;
    case "owner":
      return row.owner.toLowerCase();
    case "priority":
      return row.priority ? (PRIORITY_RANK[row.priority] ?? 0) : null;
    case "ageing":
      return row.ageDays;
    case "due":
      return row.dueAt.getTime();
    case "delay":
      return row.delayDays;
    case "status":
      return row.status.toLowerCase();
  }
};

// Default order: the longest overdue first (earliest due), then the record key.
// Every sort breaks ties on the key, so pages never repeat or skip a record.
// Records without a value (no priority, no start recorded) go last both ways.
export function sortAttention(rows: readonly AttentionRow[], sort: AttentionSort | null, dir: "asc" | "desc"): AttentionRow[] {
  const by = sort ?? "due";
  const sign = sort ? (dir === "desc" ? -1 : 1) : 1;
  return [...rows].sort((a, b) => {
    const left = sortValue(a, by);
    const right = sortValue(b, by);
    if ((left === null) !== (right === null)) return left === null ? 1 : -1;
    if (left !== null && right !== null && left !== right) return (left < right ? -1 : 1) * sign;
    return a.key < b.key ? -sign : a.key > b.key ? sign : 0;
  });
}

export function countAttention(rows: readonly AttentionRow[]): { total: number; byModule: Record<AttentionModule, number>; byDelay: Record<DelayBand, number> } {
  const byModule = Object.fromEntries(ATTENTION_MODULE_KEYS.map((key) => [key, 0])) as Record<AttentionModule, number>;
  const byDelay = { d7: 0, d30: 0, over30: 0 } as Record<DelayBand, number>;
  for (const row of rows) {
    byModule[row.module] += 1;
    byDelay[row.delay] += 1;
  }
  return { total: rows.length, byModule, byDelay };
}
