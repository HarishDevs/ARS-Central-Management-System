"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Cloud, Plus, RefreshCw, Trash2 } from "lucide-react";
import { salesforceCheckNowAction, salesforceCountAction, salesforceDescribeAction, salesforceObjectsAction } from "@/app/users/work/automation-actions";
import { useToast } from "@/features/ui/Toast";
import { DateRangePicker } from "@/features/ui/DateRangePicker";
import { indiaDateTimeText, PRIORITY_LABEL, TASK_PRIORITIES } from "@/server/modules/settings";
import { kindOf, opsForKind, placeholders, SF_EVERY_MAX, SF_EVERY_MIN, SF_MAX_CONDITIONS, SF_MAX_FIELD_MAP, SF_MAX_PANEL_FIELDS, SF_MAX_PRIORITY_MAP, SF_OP_LABEL, sfOpNeedsValue, type SalesforceTrigger, type SfCondition, type SfField, type SfOp } from "@/server/salesforce/rules-soql";
import type { FieldInfo } from "@/server/work/automation-rules";

// v1.130.0 (D-822..D-826): the "A Salesforce record matches conditions"
// trigger in the rule builder: the object (those the Salesforce integration
// user can read), conditions typed by each field's type, how often it is
// checked, what a change does, and how a record becomes the task (title and
// description templates with {{Field}} placeholders, due date, priority,
// section, assignee, custom fields, the fields the task's Salesforce panel
// shows). Fields come from Salesforce's live describe; secret, KYC, bank,
// Aadhaar, PAN and password-like fields are never in it. Read-only.
export interface SalesforceInfo {
  offered: boolean;
  canBuild: boolean;
  reason: string | null;
  state: { checkedAt: string | null; nextAt: string | null; lastOkAt: string | null; lastError: string | null; backoffUntil: string | null; lastFound: number; lastCreated: number; failures: number } | null;
  linked: number;
}
interface Props {
  ruleId: number;
  value: SalesforceTrigger;
  onChange: (value: SalesforceTrigger) => void;
  readOnly: boolean;
  fields: SfField[] | null;
  onFields: (fields: SfField[] | null) => void;
  sections: { id: number; name: string }[];
  projectFields: FieldInfo[];
  people: { id: number; label: string }[];
  info: SalesforceInfo;
}
const PRIORITY_OPTIONS = TASK_PRIORITIES.map((code) => ({ value: code, label: PRIORITY_LABEL[code] }));
const byLabel = (a: SfField, b: SfField) => a.label.localeCompare(b.label);
const fieldOption = (field: SfField) => ({ value: field.name, label: `${field.label} (${field.name})` });

export function SalesforceTriggerEditor({ ruleId, value, onChange, readOnly, fields, onFields, sections, projectFields, people, info }: Props) {
  const set = (patch: Partial<SalesforceTrigger>) => onChange({ ...value, ...patch });
  const [objects, setObjects] = useState<{ name: string; label: string }[] | null>(null);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [count, setCount] = useState<string | null>(null);
  const loaded = useRef<string | null>(fields ? value.object : null);

  // The objects list (searched on the server; cached there for 10 minutes).
  useEffect(() => {
    if (readOnly) return;
    let live = true;
    const timer = setTimeout(async () => {
      const result = await salesforceObjectsAction(ruleId, search).catch(() => null);
      if (!live) return;
      if (result?.ok) setObjects(result.value ?? []);
      else setProblem(result?.message ?? "Salesforce couldn't be read just now.");
    }, search ? 300 : 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [ruleId, search, readOnly]);
  // The chosen object's fields.
  useEffect(() => {
    if (!value.object || loaded.current === value.object || readOnly) return;
    let live = true;
    setLoading(true);
    void salesforceDescribeAction(ruleId, value.object)
      .then((result) => {
        if (!live) return;
        loaded.current = value.object;
        if (result.ok && result.value) {
          onFields(result.value.fields);
          setProblem(result.value.watchable ? null : "This object has no last-modified time, so changes can't be watched. Choose another object.");
        } else {
          onFields(null);
          setProblem(result.message ?? "Salesforce couldn't be read just now.");
        }
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [ruleId, value.object, readOnly, onFields]);

  const sorted = useMemo(() => [...(fields ?? [])].sort(byLabel), [fields]);
  const filterable = sorted.filter((field) => field.filterable && kindOf(field.type));
  const dateFields = sorted.filter((field) => field.type === "date" || field.type === "datetime");
  const assigneeFields = sorted.filter((field) => field.type === "reference" || ["string", "email"].includes(field.type));
  const fieldBy = (name: string | null | undefined) => sorted.find((field) => field.name === name);
  const mappable = projectFields.filter((field) => ["TEXT", "NUMBER", "DATE", "SELECT"].includes(field.type));
  const usedPlaceholders = [...placeholders(value.title), ...placeholders(value.description)];

  const checkCount = async () => {
    setCount("Checking…");
    const result = await salesforceCountAction(ruleId, value).catch(() => null);
    setCount(result?.ok ? (result.message ?? "") : (result?.message ?? "Couldn't check."));
  };

  if (!info.offered && !value.object) return <p className="rounded-md bg-warning-50 px-3 py-2 text-label text-warning-600" role="status">{info.reason}</p>;
  return (
    <div className="space-y-4" data-testid="salesforce-trigger">
      <p className="flex items-start gap-2 rounded-md bg-surface-muted px-3 py-2 text-caption text-ink-muted">
        <Cloud aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        Read-only: records are read as the Salesforce integration user and nothing is written back. Each matching record makes exactly one task in this project. Identity, bank and password fields are never offered.
      </p>
      {info.reason && <p className="rounded-md bg-warning-50 px-3 py-2 text-label text-warning-600" role="status" data-testid="salesforce-reason">{info.reason}</p>}

      {/* The object */}
      <fieldset className="space-y-2" disabled={readOnly}>
        <legend className="field-label">Salesforce object</legend>
        {readOnly ? (
          <p className="field-input field-compact" data-testid="sf-object-readonly">{value.object ?? "Not chosen"}</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <label htmlFor="sf-object-search" className="sr-only">Search objects</label>
              <input id="sf-object-search" type="search" className="field-input field-compact" placeholder="Search objects (name or label)" value={search} onChange={(event) => setSearch(event.target.value)} />
            </div>
            <Select
              id="sf-object"
              label="Object"
              hideLabel
              value={value.object ?? ""}
              disabled={readOnly}
              onChange={(object) => {
                onFields(null);
                loaded.current = null;
                setCount(null);
                set({ object: object || null, conditions: [], dueField: null, priorityField: null, priorityMap: [], fieldMap: [], assigneeField: null, panelFields: [] });
              }}
              options={[{ value: "", label: objects ? "Choose an object" : "Loading objects…" }, ...(value.object && !(objects ?? []).some((item) => item.name === value.object) ? [{ value: value.object, label: value.object }] : []), ...(objects ?? []).map((item) => ({ value: item.name, label: `${item.label} (${item.name})` }))]}
            />
          </div>
        )}
        {loading && <p className="text-caption text-ink-muted" role="status">Reading the object&apos;s fields…</p>}
        {problem && <p className="text-caption text-danger-600" role="alert" data-testid="sf-problem">{problem}</p>}
      </fieldset>

      {value.object && fields && (
        <>
          {/* Conditions */}
          <fieldset className="space-y-2 rounded-md border border-line px-3 py-2" data-testid="sf-conditions">
            <legend className="px-1 text-label font-semibold">Records that match</legend>
            <Select id="sf-match" label="Match" value={value.match} disabled={readOnly} onChange={(match) => set({ match: match as "ALL" | "ANY" })} options={[{ value: "ALL", label: "All conditions are true (AND)" }, { value: "ANY", label: "Any condition is true (OR)" }]} />
            {value.conditions.map((condition, index) => (
              <ConditionRow key={index} n={index + 1} condition={condition} fields={filterable} readOnly={readOnly} onChange={(next) => set({ conditions: value.conditions.map((item, at) => (at === index ? next : item)) })} onRemove={() => set({ conditions: value.conditions.filter((_, at) => at !== index) })} />
            ))}
            {value.conditions.length === 0 && <p className="text-caption text-ink-muted">No conditions: every record of the object matches.</p>}
            {!readOnly && value.conditions.length < SF_MAX_CONDITIONS && filterable.length > 0 && (
              <button type="button" className="link text-label" onClick={() => set({ conditions: [...value.conditions, { field: filterable[0]!.name, op: opsForKind(kindOf(filterable[0]!.type)!)[0]!, value: null }] })} data-testid="sf-add-condition">
                + Add condition
              </button>
            )}
          </fieldset>

          {/* When */}
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="mt-6 inline-flex items-center gap-2 text-label">
              <input type="checkbox" checked={value.onlyNew} disabled={readOnly} onChange={(event) => set({ onlyNew: event.target.checked })} data-testid="sf-only-new" /> Only records created or changed after the rule is published
            </label>
            <NumberInput id="sf-every" label={`Check every (minutes, ${SF_EVERY_MIN}–${SF_EVERY_MAX})`} value={value.everyMinutes} min={SF_EVERY_MIN} max={SF_EVERY_MAX} disabled={readOnly} onChange={(everyMinutes) => set({ everyMinutes: everyMinutes ?? 15 })} />
            <Select id="sf-on-change" label="A linked record changes and still matches" value={value.onChange} disabled={readOnly} onChange={(onChange) => set({ onChange: onChange as "NOTHING" | "COMMENT" })} options={[{ value: "NOTHING", label: "Do nothing" }, { value: "COMMENT", label: "Add a comment to its task" }]} />
          </div>
          {!readOnly && (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn-secondary btn-compact inline-flex items-center gap-1" onClick={() => void checkCount()} data-testid="sf-count">
                <RefreshCw aria-hidden="true" className="h-4 w-4" /> How many match now?
              </button>
              {count && <span className="text-caption" role="status" data-testid="sf-count-result">{count}</span>}
            </div>
          )}

          {/* The task */}
          <fieldset className="space-y-3 rounded-md border border-line px-3 py-2" data-testid="sf-mapping">
            <legend className="px-1 text-label font-semibold">The task each record makes</legend>
            <TextInput id="sf-title" label="Title (use {{Field}} for a record's value)" value={value.title} max={200} disabled={readOnly} onChange={(title) => set({ title })} />
            <div>
              <label htmlFor="sf-description" className="field-label">Description (optional; {"{{Field}}"} works here too)</label>
              <textarea id="sf-description" className="field-input min-h-[5rem]" maxLength={4000} value={value.description} disabled={readOnly} onChange={(event) => set({ description: event.target.value })} />
            </div>
            {!readOnly && (
              <Select id="sf-insert" label="Insert a field into the title" value="" disabled={readOnly} onChange={(name) => name && set({ title: `${value.title}${value.title && !value.title.endsWith(" ") ? " " : ""}{{${name}}}`.slice(0, 200) })} options={[{ value: "", label: "Choose a field to insert" }, ...sorted.map(fieldOption)]} />
            )}
            {usedPlaceholders.length > 0 && <p className="text-caption text-ink-muted">Uses: {usedPlaceholders.map((name) => fieldBy(name)?.label ?? `${name} (not readable)`).join(", ")}</p>}
            <div className="grid gap-3 sm:grid-cols-2">
              <Select id="sf-section" label="Section" value={value.sectionId ?? ""} disabled={readOnly} onChange={(section) => set({ sectionId: section ? Number(section) : null })} options={[{ value: "", label: "The first section" }, ...sections.map((section) => ({ value: section.id, label: section.name }))]} />
              <Select id="sf-due-field" label="Due date from" value={value.dueField ?? ""} disabled={readOnly} onChange={(dueField) => set({ dueField: dueField || null })} options={[{ value: "", label: "N working days after the task is made" }, ...dateFields.map(fieldOption)]} />
              <NumberInput id="sf-due-days" label={value.dueField ? "Working days (when the date is empty)" : "Working days after the task is made"} value={value.dueDays ?? 3} min={0} max={365} disabled={readOnly} onChange={(dueDays) => set({ dueDays: dueDays ?? 3 })} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Select id="sf-priority-field" label="Priority from" value={value.priorityField ?? ""} disabled={readOnly} onChange={(priorityField) => set({ priorityField: priorityField || null, priorityMap: [] })} options={[{ value: "", label: "Always the default priority" }, ...sorted.filter((field) => ["picklist", "string", "boolean"].includes(field.type)).map(fieldOption)]} />
              <Select id="sf-priority-default" label="Default priority" value={value.priorityDefault ?? "NORMAL"} disabled={readOnly} onChange={(priorityDefault) => set({ priorityDefault })} options={PRIORITY_OPTIONS} />
            </div>
            {value.priorityField && (
              <div className="space-y-2" data-testid="sf-priority-map">
                {(value.priorityMap ?? []).map((item, index) => {
                  const source = fieldBy(value.priorityField);
                  return (
                    <div key={index} className="flex flex-wrap items-end gap-2">
                      {source?.picklist.length ? (
                        <Select id={`sf-pm-${index}-value`} label={`When ${source.label} is`} value={item.value} disabled={readOnly} onChange={(next) => set({ priorityMap: (value.priorityMap ?? []).map((row, at) => (at === index ? { ...row, value: next } : row)) })} options={[{ value: "", label: "Choose" }, ...source.picklist.map((option) => ({ value: option.value, label: option.label }))]} />
                      ) : (
                        <TextInput id={`sf-pm-${index}-value`} label={`When ${source?.label ?? "the field"} is`} value={item.value} max={200} disabled={readOnly} onChange={(next) => set({ priorityMap: (value.priorityMap ?? []).map((row, at) => (at === index ? { ...row, value: next } : row)) })} />
                      )}
                      <Select id={`sf-pm-${index}-priority`} label="Priority" value={item.priority} disabled={readOnly} onChange={(priority) => set({ priorityMap: (value.priorityMap ?? []).map((row, at) => (at === index ? { ...row, priority } : row)) })} options={PRIORITY_OPTIONS} />
                      {!readOnly && <RemoveButton label={`Remove priority rule ${index + 1}`} onClick={() => set({ priorityMap: (value.priorityMap ?? []).filter((_, at) => at !== index) })} />}
                    </div>
                  );
                })}
                {!readOnly && (value.priorityMap ?? []).length < SF_MAX_PRIORITY_MAP && (
                  <button type="button" className="link text-label" onClick={() => set({ priorityMap: [...(value.priorityMap ?? []), { value: "", priority: "HIGH" }] })}>
                    + Add a value → priority
                  </button>
                )}
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <Select id="sf-assignee-field" label="Assignee from (a user lookup → email; Executive → employee code or email)" value={value.assigneeField ?? ""} disabled={readOnly} onChange={(assigneeField) => set({ assigneeField: assigneeField || null })} options={[{ value: "", label: "Always the person below" }, ...assigneeFields.map(fieldOption)]} />
              <Select id="sf-fallback" label={value.assigneeField ? "If no ARS-CMS user matches, assign to (and flag “Assignee not matched”)" : "Assign to"} value={value.fallbackUserId ?? ""} disabled={readOnly} onChange={(person) => set({ fallbackUserId: person ? Number(person) : null })} options={[{ value: "", label: "The rule's owner" }, ...people.map((person) => ({ value: person.id, label: person.label }))]} />
            </div>
            <div className="space-y-2" data-testid="sf-field-map">
              <p className="field-label">Custom fields from the record</p>
              {(value.fieldMap ?? []).map((item, index) => (
                <div key={index} className="flex flex-wrap items-end gap-2">
                  <Select id={`sf-fm-${index}-target`} label="Project field" value={item.fieldId} disabled={readOnly} onChange={(fieldId) => set({ fieldMap: (value.fieldMap ?? []).map((row, at) => (at === index ? { ...row, fieldId: Number(fieldId) } : row)) })} options={mappable.map((field) => ({ value: field.id, label: field.name }))} />
                  <Select id={`sf-fm-${index}-source`} label="Gets the record's" value={item.sfField} disabled={readOnly} onChange={(sfField) => set({ fieldMap: (value.fieldMap ?? []).map((row, at) => (at === index ? { ...row, sfField } : row)) })} options={sorted.map(fieldOption)} />
                  {!readOnly && <RemoveButton label={`Remove field mapping ${index + 1}`} onClick={() => set({ fieldMap: (value.fieldMap ?? []).filter((_, at) => at !== index) })} />}
                </div>
              ))}
              {(value.fieldMap ?? []).length === 0 && <p className="text-caption text-ink-muted">{mappable.length ? "None mapped." : "This project has no text, number, date or single-choice fields to fill."}</p>}
              {!readOnly && mappable.length > 0 && sorted.length > 0 && (value.fieldMap ?? []).length < SF_MAX_FIELD_MAP && (
                <button type="button" className="link text-label inline-flex items-center gap-1" onClick={() => set({ fieldMap: [...(value.fieldMap ?? []), { fieldId: mappable[0]!.id, sfField: sorted[0]!.name }] })}>
                  <Plus aria-hidden="true" className="h-3.5 w-3.5" /> Map a custom field
                </button>
              )}
            </div>
            <div className="space-y-1" data-testid="sf-panel-fields">
              <p className="field-label">The task&apos;s Salesforce panel shows (at most {SF_MAX_PANEL_FIELDS}; none = Name, status and dates)</p>
              <ul className="flex flex-wrap gap-1" aria-label="Panel fields chosen">
                {(value.panelFields ?? []).map((name) => (
                  <li key={name} className="inline-flex items-center gap-1 rounded-full bg-surface-muted px-2 py-0.5 text-caption">
                    {fieldBy(name)?.label ?? name}
                    {!readOnly && (
                      <button type="button" className="text-ink-muted hover:text-danger-600" aria-label={`Remove ${fieldBy(name)?.label ?? name}`} onClick={() => set({ panelFields: (value.panelFields ?? []).filter((item) => item !== name) })}>
                        ×
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {!readOnly && (value.panelFields ?? []).length < SF_MAX_PANEL_FIELDS && (
                <Select id="sf-panel-add" label="Add a field to the panel" hideLabel value="" disabled={readOnly} onChange={(name) => name && set({ panelFields: [...(value.panelFields ?? []), name] })} options={[{ value: "", label: "Add a field to the panel" }, ...sorted.filter((field) => !(value.panelFields ?? []).includes(field.name)).map(fieldOption)]} />
              )}
            </div>
          </fieldset>
        </>
      )}
      {value.object && !fields && !loading && !problem && <p className="text-caption text-ink-muted">The object&apos;s fields show once Salesforce can be read.</p>}
    </div>
  );
}

// The check state under the builder: last check, next, what it found, errors.
export function SalesforceStatus({ ruleId, info, canCheck }: { ruleId: number; info: SalesforceInfo; canCheck: boolean }) {
  const toast = useToast();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const state = info.state;
  return (
    <section className="card space-y-2 px-5 py-4" aria-labelledby="sf-status-heading" data-testid="sf-status">
      <h2 id="sf-status-heading" className="flex items-center gap-2 font-semibold">
        <Cloud aria-hidden="true" className="h-4 w-4" /> Salesforce checks
      </h2>
      {!state ? (
        <p className="text-label text-ink-muted">Not checked yet: Salesforce is read once the rule is published.</p>
      ) : (
        <dl className="grid gap-x-6 gap-y-1 text-label sm:grid-cols-2">
          <div className="flex gap-2"><dt className="text-ink-muted">Last checked</dt><dd>{state.checkedAt ? indiaDateTimeText(new Date(state.checkedAt)) : "Not yet"}</dd></div>
          <div className="flex gap-2"><dt className="text-ink-muted">Next check</dt><dd>{state.nextAt ? indiaDateTimeText(new Date(state.nextAt)) : "Soon"}</dd></div>
          <div className="flex gap-2"><dt className="text-ink-muted">Last check read</dt><dd>{state.lastFound} record{state.lastFound === 1 ? "" : "s"}, made {state.lastCreated} task{state.lastCreated === 1 ? "" : "s"}</dd></div>
          <div className="flex gap-2"><dt className="text-ink-muted">Tasks made so far</dt><dd data-testid="sf-linked">{info.linked}</dd></div>
        </dl>
      )}
      {state?.lastError && (
        <p className="rounded-md bg-danger-50 px-3 py-2 text-label text-danger-600" role="alert" data-testid="sf-last-error">
          Last check failed: {state.lastError}
          {state.backoffUntil ? ` Trying again after ${indiaDateTimeText(new Date(state.backoffUntil))}.` : ""}
        </p>
      )}
      {canCheck && (
        <button
          type="button"
          className="btn-secondary btn-compact"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const result = await salesforceCheckNowAction(ruleId);
              toast({ tone: result.ok ? "success" : "error", title: result.message || "Done." });
              if (result.ok) router.refresh();
            } finally {
              setBusy(false);
            }
          }}
          data-testid="sf-check-now"
        >
          Check Salesforce now
        </button>
      )}
    </section>
  );
}

function ConditionRow({ n, condition, fields, readOnly, onChange, onRemove }: { n: number; condition: SfCondition; fields: SfField[]; readOnly: boolean; onChange: (condition: SfCondition) => void; onRemove: () => void }) {
  const field = fields.find((item) => item.name === condition.field);
  const kind = field ? kindOf(field.type) : null;
  const ops = kind ? opsForKind(kind) : (["EQ"] as SfOp[]);
  const id = `sf-c${n}`;
  const valueControl = () => {
    if (!sfOpNeedsValue(condition.op)) return null;
    if (condition.op === "NEXT_DAYS" || condition.op === "LAST_DAYS") return <NumberInput id={`${id}-value`} label="Days" value={Number(condition.value) || 7} min={1} max={365} disabled={readOnly} onChange={(days) => onChange({ ...condition, value: String(days ?? 7) })} />;
    if (condition.op === "IN")
      return (
        <div className="min-w-0">
          <label htmlFor={`${id}-values`} className="field-label">Values (one per line)</label>
          <textarea id={`${id}-values`} className="field-input min-h-[3.5rem]" value={(condition.values ?? []).join("\n")} disabled={readOnly} onChange={(event) => onChange({ ...condition, values: event.target.value.split("\n").slice(0, 50).map((line) => line.slice(0, 200)) })} />
        </div>
      );
    if (kind === "boolean") return <Select id={`${id}-value`} label="Value" value={condition.value ?? ""} disabled={readOnly} onChange={(next) => onChange({ ...condition, value: next || null })} options={[{ value: "", label: "Choose" }, { value: "true", label: "Yes (true)" }, { value: "false", label: "No (false)" }]} />;
    if (kind === "date" || kind === "datetime")
      return (
        <div className="min-w-0">
          <label htmlFor={`${id}-value`} className="field-label">Date{kind === "datetime" ? " (India day)" : ""}</label>
          <DateRangePicker mode="single" idBase={`${id}-picker`} triggerId={`${id}-value`} label="Date" dueLabel="Date" disabled={readOnly} value={{ start: "", due: condition.value ?? "" }} onChange={(next) => onChange({ ...condition, value: next.due || null })} placeholder="Choose a date" triggerClass="field-input field-compact flex w-full items-center gap-2 text-left" />
        </div>
      );
    if (field?.picklist.length && condition.op !== "CONTAINS") return <Select id={`${id}-value`} label="Value" value={condition.value ?? ""} disabled={readOnly} onChange={(next) => onChange({ ...condition, value: next || null })} options={[{ value: "", label: "Choose" }, ...field.picklist.map((option) => ({ value: option.value, label: option.label }))]} />;
    return <TextInput id={`${id}-value`} label="Value" value={condition.value ?? ""} max={200} disabled={readOnly} onChange={(next) => onChange({ ...condition, value: next || null })} inputMode={kind === "number" ? "decimal" : undefined} />;
  };
  return (
    <div className="flex flex-wrap items-end gap-2" role="group" aria-label={`Salesforce condition ${n}`} data-testid="sf-condition">
      <Select
        id={`${id}-field`}
        label={`Condition ${n}`}
        value={condition.field}
        disabled={readOnly}
        onChange={(name) => {
          const next = fields.find((item) => item.name === name);
          onChange({ field: name, op: next ? opsForKind(kindOf(next.type)!)[0]! : "EQ", value: null });
        }}
        options={[...(field ? [] : [{ value: condition.field, label: `${condition.field} (not readable)` }]), ...fields.map(fieldOption)]}
      />
      <Select id={`${id}-op`} label="Compare" value={condition.op} disabled={readOnly} onChange={(op) => onChange({ ...condition, op: op as SfOp, value: op === "NEXT_DAYS" || op === "LAST_DAYS" ? "7" : condition.value, values: op === "IN" ? (condition.values ?? []) : undefined })} options={ops.map((op) => ({ value: op, label: SF_OP_LABEL[op] }))} />
      {valueControl()}
      {!readOnly && <RemoveButton label={`Remove condition ${n}`} onClick={onRemove} />}
    </div>
  );
}

// ---- small controls ------------------------------------------------------------------------------
function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="inline-flex h-9 w-9 items-center justify-center rounded-md text-ink-muted hover:bg-surface-muted hover:text-danger-600" onClick={onClick} aria-label={label} title="Remove">
      <Trash2 aria-hidden="true" className="h-4 w-4" />
    </button>
  );
}
function Select({ id, label, value, options, disabled, onChange, hideLabel }: { id: string; label: string; value: string | number; options: { value: string | number; label: string }[]; disabled: boolean; onChange: (value: string) => void; hideLabel?: boolean }) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className={hideLabel ? "sr-only" : "field-label"}>
        {label}
      </label>
      <select id={id} className="field-input field-compact max-w-full" value={String(value)} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => (
          <option key={String(option.value)} value={String(option.value)}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}
function TextInput({ id, label, value, max, disabled, onChange, inputMode }: { id: string; label: string; value: string; max: number; disabled: boolean; onChange: (value: string) => void; inputMode?: "decimal" }) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      <input id={id} className="field-input field-compact" value={value} maxLength={max} disabled={disabled} inputMode={inputMode} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}
function NumberInput({ id, label, value, min, max, disabled, onChange }: { id: string; label: string; value: number; min: number; max: number; disabled: boolean; onChange: (value: number | undefined) => void }) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      <input
        id={id}
        type="number"
        className="field-input field-compact"
        min={min}
        max={max}
        value={value}
        disabled={disabled}
        onChange={(event) => {
          const n = Math.max(min, Math.min(max, Math.round(Number(event.target.value))));
          onChange(Number.isFinite(n) ? n : min);
        }}
      />
    </div>
  );
}
