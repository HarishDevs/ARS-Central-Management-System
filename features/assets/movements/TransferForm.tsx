"use client";

import { useState } from "react";
import { transferAction } from "@/app/users/it-assets/actions-moves";
import { Field, Select } from "@/features/ui/Field";
import { PersonSelect, type PersonChoice } from "@/features/ui/PersonSelect";
import { ResultMessage, SubmitButton, useActionForm } from "@/features/ui/form";

// v1.128.0 (spec §8): ask to move an asset to another person and/or
// department and/or location. The "previous vs new assignment" comparison is
// shown before sending; the change happens only once the transfer is
// approved in the approval engine (IT asset transfer type).
export interface TransferAsset {
  id: number;
  label: string;
  status: string;
  holderId: number | null;
  holderName: string | null;
  departmentId: number | null;
  departmentName: string | null;
  locationId: number | null;
  locationName: string | null;
}

export function TransferForm({ asset, people, departments, locations }: { asset: TransferAsset; people: PersonChoice[]; departments: { id: number; name: string }[]; locations: { id: number; name: string }[] }) {
  const { result, pending, formRef, onSubmit } = useActionForm(transferAction, { resetOnSuccess: true });
  const [toUser, setToUser] = useState<number | null>(null);
  const [toDepartment, setToDepartment] = useState("");
  const [toLocation, setToLocation] = useState("");
  const fieldErrors = result && !result.ok ? result.fieldErrors : undefined;
  const personName = (id: number | null) => (id ? (people.find((person) => person.id === id)?.label ?? "—") : null);
  const nameOf = (list: { id: number; name: string }[], value: string) => (value ? (list.find((item) => String(item.id) === value)?.name ?? "—") : null);
  const rows = [
    { label: "Holder", before: asset.holderName ?? "Nobody (in stock)", after: personName(toUser) },
    { label: "Department", before: asset.departmentName ?? "—", after: nameOf(departments, toDepartment) },
    { label: "Location", before: asset.locationName ?? "—", after: nameOf(locations, toLocation) },
  ];
  const changes = rows.filter((row) => row.after !== null).length;
  return (
    <form
      ref={formRef}
      onSubmit={onSubmit}
      onReset={() => {
        setToUser(null);
        setToDepartment("");
        setToLocation("");
      }}
      className="space-y-5"
      data-testid="transfer-form"
      aria-label={`Transfer ${asset.label}`}
    >
      <input type="hidden" name="assetId" value={asset.id} />
      <div className="grid gap-4 md:grid-cols-3">
        <Field label="To employee" optional error={fieldErrors?.toUserId}>
          {(control) => <PersonSelect id={control.id} name="toUserId" options={people.filter((person) => person.id !== asset.holderId)} value={toUser} onChange={setToUser} emptyLabel="No change" placeholder="No change" ariaInvalid={Boolean(control["aria-invalid"])} ariaDescribedBy={control["aria-describedby"]} testId="transfer-person" />}
        </Field>
        <Field label="To department" optional>
          {(control) => (
            <Select {...control} name="toDepartmentId" value={toDepartment} onChange={(event) => setToDepartment(event.target.value)}>
              <option value="">No change</option>
              {departments
                .filter((item) => item.id !== asset.departmentId)
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <Field label="To location" optional>
          {(control) => (
            <Select {...control} name="toLocationId" value={toLocation} onChange={(event) => setToLocation(event.target.value)}>
              <option value="">No change</option>
              {locations
                .filter((item) => item.id !== asset.locationId)
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
            </Select>
          )}
        </Field>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[28rem] text-label" data-testid="transfer-comparison">
          <caption className="mb-2 text-left font-semibold">Previous vs new assignment</caption>
          <thead>
            <tr className="border-b border-line text-left text-ink-muted">
              <th scope="col" className="py-2 pr-4 font-medium">
                &nbsp;
              </th>
              <th scope="col" className="py-2 pr-4 font-medium">
                Now
              </th>
              <th scope="col" className="py-2 font-medium">
                After the transfer
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label} className="border-b border-line last:border-0">
                <th scope="row" className="py-2 pr-4 text-left font-medium">
                  {row.label}
                </th>
                <td className="py-2 pr-4">{row.before}</td>
                <td className={`py-2 ${row.after ? "font-semibold text-primary-700" : "text-ink-muted"}`}>{row.after ?? "No change"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Field label="Reason" error={fieldErrors?.reason}>
        {(control) => <textarea {...control} name="reason" rows={2} required minLength={5} maxLength={1000} className="field-input" placeholder="E.g. moved to the Chennai plant" />}
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pending={pending}>Send for approval</SubmitButton>
        <span className="text-caption text-ink-muted">{changes === 0 ? "Choose at least one change." : `${changes} change${changes === 1 ? "" : "s"}; applied when approved.`}</span>
      </div>
      <ResultMessage result={result} inline />
    </form>
  );
}
