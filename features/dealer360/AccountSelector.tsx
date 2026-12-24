"use client";

import { useId, useMemo, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Spinner } from "@/features/ui/Spinner";

// v1.126.0 (D-754; owner: "a Dropdown with search options to display all the
// sub accounts … additionally 'All' and 'Self' … By default 'Self'"): the
// account selector on every tab. A native select (keyboard and screen-reader
// friendly) with a search box above it when there are more than a few
// sub-accounts; choosing reloads the tab for that choice (?sub=), keeping the
// tab and the financial year, and leaving a list's page / open record.
export interface SelectorOption {
  id: string;
  name: string;
  code: string | null; // consignee code (else customer code)
}

export function AccountSelector({ sub, options, capped }: { sub: string; options: SelectorOption[]; capped: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, start] = useTransition();
  const [search, setSearch] = useState("");
  const selectId = useId();
  const searchId = useId();
  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    const list = term ? options.filter((item) => `${item.name} ${item.code ?? ""}`.toLowerCase().includes(term)) : options;
    // The selected sub-account always stays in the list.
    return sub !== "self" && sub !== "all" && !list.some((item) => item.id === sub) ? [...options.filter((item) => item.id === sub), ...list] : list;
  }, [options, search, sub]);

  const choose = (value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value === "self") next.delete("sub");
    else next.set("sub", value);
    for (const key of ["p", "lead", "order", "site", "fresh"]) next.delete(key);
    start(() => router.push(`${pathname}${next.size ? `?${next.toString()}` : ""}`, { scroll: false }));
  };

  return (
    <div className="d360-noprint mb-4 flex flex-wrap items-end gap-x-4 gap-y-2" data-testid="dealer360-account-selector">
      {options.length > 6 && (
        <div className="flex flex-col gap-1">
          <label htmlFor={searchId} className="text-caption text-ink-muted">
            Search sub-accounts
          </label>
          <input id={searchId} type="search" className="field-input field-compact w-56" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name or code" autoComplete="off" data-testid="dealer360-account-search" />
        </div>
      )}
      <div className="flex flex-col gap-1">
        <label htmlFor={selectId} className="text-caption text-ink-muted">
          Accounts
        </label>
        <select id={selectId} className="field-input field-compact w-auto max-w-full" value={sub} onChange={(event) => choose(event.target.value)} disabled={pending} aria-describedby={`${selectId}-hint`} data-testid="dealer360-account-select">
          <option value="self">Self (this account)</option>
          <option value="all">All (this account and {options.length} sub-account{options.length === 1 ? "" : "s"})</option>
          {shown.length > 0 && (
            <optgroup label="Sub-accounts">
              {shown.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                  {item.code ? ` · ${item.code}` : ""}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </div>
      <p id={`${selectId}-hint`} className="pb-2 text-caption text-ink-muted" data-testid="dealer360-account-hint">
        {pending ? <Spinner label="Loading" /> : null}
        {options.length === 0 ? "No sub-accounts in Salesforce: Self and All are the same." : `Every figure on every tab is for this choice.${search && shown.length === 0 ? " No sub-account matches the search." : ""}${capped ? " Only the first 199 sub-accounts are listed." : ""}`}
      </p>
    </div>
  );
}
