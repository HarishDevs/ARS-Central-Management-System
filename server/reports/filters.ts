import type { QuerySpec } from "@/server/analytics/core/query";

// v1.108.0 (D-624; owner's brief §9 P1 "Generate: module, report type, date
// range, department, employee, status, module filters"): the filter fields of a
// register report, read from its module's own address spec (the same whitelist
// the Analytics page, its exports and its saved views use). Pure. Shown:
//   - the module's choice lists (enum: status, priority, view, …), with readable
//     words for the codes;
//   - departments and people (id fields the Report Centre can list);
//   - the search text.
// Left out: paging, sorting, the tab, and ids the Report Centre has no list for
// (they still work when they come in the address, and show as a chip).
export type FilterField =
  | { kind: "select"; param: string; label: string; options: { value: string; label: string }[]; value: string }
  | { kind: "department"; param: string; label: string; value: string }
  | { kind: "person"; param: string; label: string; value: string }
  | { kind: "text"; param: string; label: string; value: string; max: number };

const SKIP = new Set(["tab", "sort", "dir", "page", "size", "scope", "period", "from", "to", "compare", "expand"]);
const DEPARTMENT_IDS = new Set(["dept", "department", "rdept"]);
const PERSON_IDS = new Set(["assignee", "approver", "raiser", "requester", "sender", "coord", "owner", "person", "rperson"]);
const LABEL: Record<string, string> = {
  dept: "Department",
  department: "Department",
  rdept: "Recipient's department",
  assignee: "Assignee",
  approver: "Approver",
  raiser: "Raised by",
  requester: "Requester",
  sender: "Sent by",
  coord: "Coordinator",
  owner: "Responsible person",
  person: "Responsible person",
  rperson: "Recipient",
  status: "Status",
  tstatus: "Status",
  mstatus: "Status",
  st: "Status",
  state: "State",
  prio: "Priority",
  view: "View",
  aview: "Action view",
  rview: "Recipient view",
  dview: "Date view",
  timely: "On time",
  sla: "Response time",
  aging: "Open for",
  sev: "Severity",
  check: "Check",
  qmod: "Module",
  smod: "Module",
  amod: "Module",
  delay: "Delay",
  group: "Group by",
  rank: "Rank by",
  by: "By",
  list: "List",
  tick: "Meeting",
  mscope: "Meetings",
  ackreq: "Acknowledgement",
  basis: "Basis",
  channel: "Channel",
  ev: "Event",
  q: "Search",
  step: "Step",
  type: "Approval type",
  age: "Age",
};

// "IN_PROGRESS" → "In progress", "overdue_now" → "Overdue now", "30d" stays.
export function humanize(code: string): string {
  if (!/[A-Za-z]/.test(code)) return code;
  const words = code.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function filterFields(spec: QuerySpec, query: Readonly<Record<string, string | undefined>>): FilterField[] {
  const out: FilterField[] = [];
  for (const field of Object.values(spec.fields)) {
    const param = field.param;
    if (SKIP.has(param)) continue;
    const label = LABEL[param] ?? humanize(param);
    const value = query[param] ?? "";
    if (field.kind === "enum" && field.values.length <= 40) out.push({ kind: "select", param, label, value, options: field.values.map((code) => ({ value: code, label: humanize(code) })) });
    else if (field.kind === "id" && DEPARTMENT_IDS.has(param)) out.push({ kind: "department", param, label, value });
    else if (field.kind === "id" && PERSON_IDS.has(param)) out.push({ kind: "person", param, label, value });
    else if (field.kind === "text" && (param === "q" || param === "step")) out.push({ kind: "text", param, label, value, max: field.max });
  }
  return out;
}

// The params of a spec the filter form shows (the rest of the address is carried as it is).
export const shownParams = (fields: readonly FilterField[]) => new Set(fields.map((field) => field.param));
