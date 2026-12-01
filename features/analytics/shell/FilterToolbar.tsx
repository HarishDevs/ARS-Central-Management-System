"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { CalendarDays, Filter, FolderTree, Layers, ListFilter, RotateCcw, Users, X, Building2, Flag, UserRound, CircleDot } from "lucide-react";
import { DateRangeField } from "@/features/ui/DateRangeField";

// v1.99.0 (D-506, D-508) → v1.101.0 (D-533; owner's Analytics brief §6 "one
// reusable filter engine"): the filter toolbar of every Analytics module. A
// plain GET form: choosing values changes nothing until Apply (no request per
// selection), then one navigation carries every filter in the address (the
// shared state each tab reads; Back, Forward, links, refresh and saved views
// keep it). Apply goes back to page 1. Reset restores the module's defaults.
// A field can narrow another from the list already on the page (a dependent
// field: e.g. Category narrows Ticket form). On a phone the toolbar folds into
// a bottom sheet behind a Filters button that shows how many filters are in use.
export interface Choice {
  value: string;
  label: string;
  parent?: string; // for a dependent field: the value of the field it depends on
}
export type FilterIcon = "scope" | "period" | "category" | "form" | "department" | "priority" | "group" | "person" | "status";
export interface FilterField {
  id: string; // the element id (and its test id), e.g. "tf-cat"
  name: string; // the address parameter
  label: string;
  icon?: FilterIcon;
  options: Choice[];
  value: string;
  all?: string; // the "any" choice ("All categories"); none = a required choice
  dependsOn?: string; // the name of the field that narrows this one
}

const ICON: Record<FilterIcon, typeof Users> = { scope: Users, period: CalendarDays, category: FolderTree, form: ListFilter, department: Building2, priority: Flag, group: Layers, person: UserRound, status: CircleDot };

export function FilterToolbar({
  id = "analytics-filters",
  label,
  action,
  keep,
  scopes,
  scope,
  periods,
  period,
  from,
  to,
  fields,
  activeCount,
  resetHref,
  testid = "analytics-filter-bar",
  toggleTestId = "filters-toggle",
  prefix = "af",
}: {
  id?: string;
  label: string;
  action: string;
  keep: Record<string, string | undefined>;
  scopes: Choice[];
  scope: string;
  periods: Choice[];
  period: string;
  from: string;
  to: string;
  fields: FilterField[];
  activeCount: number;
  resetHref: string;
  testid?: string;
  toggleTestId?: string;
  prefix?: string; // the id prefix of Scope, Period, Dates, Apply and Reset (tf- on Tickets, as in v1.99.0)
}) {
  const [open, setOpen] = useState(false);
  const [periodKey, setPeriodKey] = useState(period);
  const [error, setError] = useState<string | null>(null);
  // The fields others depend on are controlled (so a dependent list narrows at once).
  const parents = useMemo(() => new Set(fields.map((field) => field.dependsOn).filter((name): name is string => Boolean(name))), [fields]);
  const [parentValues, setParentValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.filter((field) => parents.has(field.name)).map((field) => [field.name, field.value])));

  return (
    <section aria-label={label} className="mb-4" data-testid={testid}>
      <div className="mb-2 flex items-center justify-between gap-2 md:hidden">
        {/* While the sheet is open, the same toggle sits in the sheet's header (it closes it). */}
        {!open && (
          <button type="button" className="btn-secondary btn-compact" aria-expanded={false} aria-controls={id} onClick={() => setOpen(true)} data-testid={toggleTestId}>
            <Filter aria-hidden="true" className="h-4 w-4" /> Filters{activeCount ? ` (${activeCount})` : ""}
          </button>
        )}
        {activeCount > 0 && (
          <Link href={resetHref} className="link text-label">
            Reset
          </Link>
        )}
      </div>
      {/* Phone: a bottom sheet over a dimmed page; tablet and desktop: the bar itself. */}
      {open && <button type="button" aria-label="Close filters" className="fixed inset-0 z-drawer bg-black/30 md:hidden" onClick={() => setOpen(false)} />}
      <form
        id={id}
        method="get"
        action={action}
        className={`card px-4 py-3 ${open ? "fixed inset-x-0 bottom-0 z-dialog max-h-[85vh] overflow-y-auto rounded-b-none md:static md:max-h-none md:overflow-visible md:rounded-b-lg" : "hidden"} md:block`}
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
            for (const element of [...((document.getElementById(id) as HTMLFormElement | null)?.elements ?? [])]) if (element instanceof HTMLSelectElement || element instanceof HTMLInputElement) element.disabled = false;
          }, 0);
        }}
      >
        {open && (
          <div className="mb-3 flex items-center justify-between gap-2 md:hidden">
            <button type="button" className="btn-secondary btn-compact" aria-expanded={true} aria-controls={id} onClick={() => setOpen(false)} data-testid={toggleTestId}>
              <Filter aria-hidden="true" className="h-4 w-4" /> Filters{activeCount ? ` (${activeCount})` : ""}
            </button>
            <span className="text-caption text-ink-muted">Choose, then Apply</span>
          </div>
        )}
        {Object.entries(keep).map(([name, value]) => (value ? <input key={name} type="hidden" name={name} value={value} /> : null))}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-[repeat(4,minmax(0,1fr))_auto]">
          <Select id={`${prefix}-scope`} name="scope" label="Scope" icon="scope" options={scopes} value={scope} />
          <div>
            <label htmlFor={`${prefix}-period`} className="field-label inline-flex items-center gap-1.5">
              <CalendarDays aria-hidden="true" className="h-3.5 w-3.5" /> Period
            </label>
            <select id={`${prefix}-period`} name="period" value={periodKey} onChange={(event) => setPeriodKey(event.target.value)} className="field-input field-compact" data-testid={`${prefix}-period`}>
              {periods.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          {periodKey === "custom" && <DateRangeField id={`${prefix}-dates`} label="From – To" pickerLabel="Custom dates" from={from} to={to} testId={`${prefix}-dates`} />}
          {fields.map((field) => {
            const options = field.dependsOn && parentValues[field.dependsOn] ? field.options.filter((option) => option.parent === parentValues[field.dependsOn!]) : field.options;
            const all = field.all !== undefined ? [{ value: "", label: field.all }] : [];
            if (parents.has(field.name)) {
              return (
                <div key={field.id}>
                  <label htmlFor={field.id} className="field-label inline-flex items-center gap-1.5">
                    <FieldIcon icon={field.icon} />
                    {field.label}
                  </label>
                  <select id={field.id} name={field.name} value={parentValues[field.name] ?? ""} onChange={(event) => setParentValues((values) => ({ ...values, [field.name]: event.target.value }))} className="field-input field-compact" data-testid={field.id}>
                    {[...all, ...options].map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              );
            }
            const value = options.some((option) => option.value === field.value) ? field.value : "";
            return <Select key={field.id} id={field.id} name={field.name} label={field.label} icon={field.icon} options={[...all, ...options]} value={value} resetKey={field.dependsOn ? parentValues[field.dependsOn] : undefined} />;
          })}
          <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-1 lg:justify-end">
            <Link href={resetHref} className="btn-secondary btn-compact" data-testid={`${prefix}-reset`}>
              <RotateCcw aria-hidden="true" className="h-4 w-4" /> Reset
            </Link>
            <button type="submit" className="btn-primary btn-compact" data-testid={`${prefix}-apply`}>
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

function FieldIcon({ icon }: { icon?: FilterIcon }) {
  if (!icon) return null;
  const Icon = ICON[icon];
  return <Icon aria-hidden="true" className="h-3.5 w-3.5" />;
}

function Select({ id, name, label, options, value, icon, resetKey }: { id: string; name: string; label: string; options: Choice[]; value: string; icon?: FilterIcon; resetKey?: string }) {
  return (
    <div>
      <label htmlFor={id} className="field-label inline-flex items-center gap-1.5">
        <FieldIcon icon={icon} />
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
