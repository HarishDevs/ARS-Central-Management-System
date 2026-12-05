import { FilterToolbar, type Choice } from "@/features/analytics/shell/FilterToolbar";

// v1.99.0 (D-506, D-508, owner's brief §7 and mockups 99–105) → v1.101.0
// (D-533): the Ticket module's fields on the shared FilterToolbar. Same
// parameters, ids and test ids as v1.99.0 (tf-…); Category narrows the Ticket
// form list from the list already on the page.
export type { Choice };

export function TicketFilterBar({
  action,
  keep,
  scopes,
  scope,
  periods,
  period,
  from,
  to,
  categories,
  forms,
  departments,
  priorities,
  groups,
  groupLabel,
  assignees,
  statuses,
  values,
  activeCount,
  resetHref,
  assigneeLabel = "Assignee",
}: {
  action: string;
  keep: Record<string, string | undefined>;
  scopes: Choice[];
  scope: string;
  periods: Choice[];
  period: string;
  from: string;
  to: string;
  categories: Choice[];
  forms: (Choice & { categoryId: string })[];
  departments: Choice[];
  priorities: Choice[];
  groups: Choice[] | null; // null: this tab has no grouping
  groupLabel: string;
  assignees: Choice[] | null; // Register and Time Analysis only
  statuses: Choice[] | null; // Register only
  values: { cat: string; form: string; dept: string; prio: string; group: string; assignee: string; tstatus: string };
  activeCount: number;
  resetHref: string;
  assigneeLabel?: string; // v1.112.0: Time Analysis calls it "IT employee"
}) {
  return (
    <FilterToolbar
      id="ticket-filters"
      label="Ticket analytics filters"
      testid="ticket-filter-bar"
      toggleTestId="ticket-filters-toggle"
      prefix="tf"
      action={action}
      keep={keep}
      scopes={scopes}
      scope={scope}
      periods={periods}
      period={period}
      from={from}
      to={to}
      activeCount={activeCount}
      resetHref={resetHref}
      fields={[
        { id: "tf-cat", name: "cat", label: "Category", icon: "category", options: categories, value: values.cat, all: "All categories" },
        { id: "tf-form", name: "form", label: "Ticket form", icon: "form", options: forms.map((form) => ({ value: form.value, label: form.label, parent: form.categoryId })), value: values.form, all: "All forms", dependsOn: "cat" },
        { id: "tf-dept", name: "dept", label: "Department", options: departments, value: values.dept, all: "All departments" },
        { id: "tf-prio", name: "prio", label: "Priority", options: priorities, value: values.prio, all: "All priorities" },
        ...(groups ? [{ id: "tf-group", name: "group", label: groupLabel, icon: "group" as const, options: groups, value: values.group }] : []),
        ...(assignees ? [{ id: "tf-assignee", name: "assignee", label: assigneeLabel, options: [{ value: "0", label: "Not assigned" }, ...assignees], value: values.assignee, all: "Anyone" }] : []),
        ...(statuses ? [{ id: "tf-status", name: "tstatus", label: "Status", options: statuses, value: values.tstatus, all: "Any status" }] : []),
      ]}
    />
  );
}
