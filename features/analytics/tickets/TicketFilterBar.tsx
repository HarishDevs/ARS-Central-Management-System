"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { CalendarDays, Filter, FolderTree, Layers, ListFilter, RotateCcw, Users, X } from "lucide-react";
import { DateRangeField } from "@/features/ui/DateRangeField";

// v1.99.0 (D-506, D-508, owner's brief §7 and mockups 99–105): the Ticket
// board's one filter bar. A plain GET form: choosing values changes nothing
// until Apply, then one navigation carries every filter in the address (the
// shared state every tab reads; Back, links and refresh keep it). Apply goes
// back to page 1. Category narrows the Ticket form list here in the browser,
// from the list already on the page (no request per selection). On a phone
// the bar folds behind a Filters button (with the number of filters in use).
export interface Choice {
  value: string;
  label: string;
}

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
  assignees: Choice[] | null; // Register only
  statuses: Choice[] | null; // Register only
  values: { cat: string; form: string; dept: string; prio: string; group: string; assignee: string; tstatus: string };
  activeCount: number;
  resetHref: string;
}) {
  const [open, setOpen] = useState(false);
  const [periodKey, setPeriodKey] = useState(period);
  const [category, setCategory] = useState(values.cat);
  const [error, setError] = useState<string | null>(null);
  const shownForms = useMemo(() => (category ? forms.filter((form) => form.categoryId === category) : forms), [category, forms]);
  const formValue = shownForms.some((form) => form.value === values.form) ? values.form : "";

  return (
    <section aria-label="Ticket analytics filters" className="mb-4" data-testid="ticket-filter-bar">
      <div className="mb-2 flex items-center justify-between gap-2 md:hidden">
        <button type="button" className="btn-secondary btn-compact" aria-expanded={open} aria-controls="ticket-filters" onClick={() => setOpen((value) => !value)} data-testid="ticket-filters-toggle">
          <Filter aria-hidden="true" className="h-4 w-4" /> Filters{activeCount ? ` (${activeCount})` : ""}
        </button>
        {activeCount > 0 && (
          <Link href={resetHref} className="link text-label">
            Reset
          </Link>
        )}
      </div>
      <form
        id="ticket-filters"
        method="get"
        action={action}
        className={`card px-4 py-3 ${open ? "block" : "hidden"} md:block`}
        onSubmit={(event) => {
          const data = new FormData(event.currentTarget);
          const start = String(data.get("from") ?? "");
          const end = String(data.get("to") ?? "");
          if (periodKey === "custom" && (!start || !end || end < start)) {
            event.preventDefault();
            setError("Choose a From date and a To date on or after it.");
            return;
          }
          setError(null);
          // Empty choices are left out of the address (shorter links).
          for (const element of [...event.currentTarget.elements]) {
            if ((element instanceof HTMLSelectElement || element instanceof HTMLInputElement) && element.name && element.value === "") element.disabled = true;
          }
          window.setTimeout(() => {
            for (const element of [...(document.getElementById("ticket-filters") as HTMLFormElement | null)?.elements ?? []]) if (element instanceof HTMLSelectElement || element instanceof HTMLInputElement) element.disabled = false;
          }, 0);
        }}
      >
        {Object.entries(keep).map(([name, value]) => (value ? <input key={name} type="hidden" name={name} value={value} /> : null))}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-[repeat(4,minmax(0,1fr))_auto]">
          <Select id="tf-scope" name="scope" label="Scope" icon={<Users aria-hidden="true" className="h-3.5 w-3.5" />} options={scopes} value={scope} />
          <div>
            <label htmlFor="tf-period" className="field-label inline-flex items-center gap-1.5">
              <CalendarDays aria-hidden="true" className="h-3.5 w-3.5" /> Period
            </label>
            <select id="tf-period" name="period" value={periodKey} onChange={(event) => setPeriodKey(event.target.value)} className="field-input field-compact" data-testid="tf-period">
              {periods.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          {periodKey === "custom" && <DateRangeField id="tf-dates" label="From – To" pickerLabel="Custom dates" from={from} to={to} testId="tf-dates" />}
          <div>
            <label htmlFor="tf-cat" className="field-label inline-flex items-center gap-1.5">
              <FolderTree aria-hidden="true" className="h-3.5 w-3.5" /> Category
            </label>
            <select id="tf-cat" name="cat" value={category} onChange={(event) => setCategory(event.target.value)} className="field-input field-compact" data-testid="tf-cat">
              <option value="">All categories</option>
              {categories.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <Select id="tf-form" name="form" label="Ticket form" icon={<ListFilter aria-hidden="true" className="h-3.5 w-3.5" />} options={[{ value: "", label: "All forms" }, ...shownForms]} value={formValue} resetKey={category} />
          <Select id="tf-dept" name="dept" label="Department" options={[{ value: "", label: "All departments" }, ...departments]} value={values.dept} />
          <Select id="tf-prio" name="prio" label="Priority" options={[{ value: "", label: "All priorities" }, ...priorities]} value={values.prio} />
          {groups && <Select id="tf-group" name="group" label={groupLabel} icon={<Layers aria-hidden="true" className="h-3.5 w-3.5" />} options={groups} value={values.group} />}
          {assignees && <Select id="tf-assignee" name="assignee" label="Assignee" options={[{ value: "", label: "Anyone" }, { value: "0", label: "Not assigned" }, ...assignees]} value={values.assignee} />}
          {statuses && <Select id="tf-status" name="tstatus" label="Status" options={[{ value: "", label: "Any status" }, ...statuses]} value={values.tstatus} />}
          <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-1 lg:justify-end">
            <Link href={resetHref} className="btn-secondary btn-compact" data-testid="tf-reset">
              <RotateCcw aria-hidden="true" className="h-4 w-4" /> Reset
            </Link>
            <button type="submit" className="btn-primary btn-compact" data-testid="tf-apply">
              Apply
            </button>
            <button type="button" className="btn-secondary btn-compact md:hidden" onClick={() => setOpen(false)} aria-label="Close filters">
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
        </div>
        {error && (
          <p role="alert" className="mt-2 text-label text-danger-600">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}

function Select({ id, name, label, options, value, icon, resetKey }: { id: string; name: string; label: string; options: Choice[]; value: string; icon?: React.ReactNode; resetKey?: string }) {
  return (
    <div>
      <label htmlFor={id} className="field-label inline-flex items-center gap-1.5">
        {icon}
        {label}
      </label>
      {/* Uncontrolled: the form reads it on Apply. resetKey re-draws it when the list changes. */}
      <select key={resetKey} id={id} name={name} defaultValue={value} className="field-input field-compact" data-testid={id}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}
