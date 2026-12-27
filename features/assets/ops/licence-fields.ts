import type { OpsField } from "@/features/assets/ops/OpsForm";
import { BILLING_CYCLES, BILLING_LABEL, LICENSE_STATUSES, LICENSE_TYPE_LABEL, LICENSE_TYPES } from "@/features/assets/ops/rules";
import type { LicenceRow } from "@/server/assets/licences";
import type { PersonChoice } from "@/features/ui/PersonSelect";

// v1.128.0 (modules 21, 22): the licence / subscription form. No licence keys are stored (Q-061).
export function licenceFields(licence: LicenceRow | null, options: { vendors: { value: string; label: string }[]; departments: { value: string; label: string }[]; people: PersonChoice[] }, money: boolean): OpsField[] {
  return [
    ...(licence ? [{ kind: "hidden" as const, name: "id", value: String(licence.id) }] : []),
    { kind: "select", name: "kind", label: "Kind", value: licence?.kind ?? "LICENSE", options: [{ value: "LICENSE", label: "Licence" }, { value: "SUBSCRIPTION", label: "Subscription" }] },
    { kind: "text", name: "name", label: "Name", value: licence?.name ?? "", maxLength: 150, placeholder: "e.g. Microsoft 365 Business Standard" },
    { kind: "text", name: "publisher", label: "Publisher", value: licence?.publisher ?? "", optional: true, maxLength: 120 },
    { kind: "select", name: "vendorId", label: "Vendor", value: licence?.vendorId ? String(licence.vendorId) : "", empty: "No vendor", options: options.vendors },
    { kind: "select", name: "licenseType", label: "Type", value: licence?.licenseType ?? "PER_USER", options: LICENSE_TYPES.map((value) => ({ value, label: LICENSE_TYPE_LABEL[value] })) },
    { kind: "number", name: "seats", label: "Seats", value: licence ? String(licence.seats) : "1", inputMode: "numeric" },
    ...(money ? [{ kind: "number" as const, name: "cost", label: "Cost (₹)", value: licence?.cost ?? "", optional: true }] : []),
    { kind: "select", name: "billingCycle", label: "Billing", value: licence?.billingCycle ?? "ANNUAL", options: BILLING_CYCLES.map((value) => ({ value, label: BILLING_LABEL[value] })) },
    { kind: "date", name: "startDate", label: "Start", value: licence?.startDate ?? "", optional: true },
    { kind: "date", name: "renewalDate", label: "Renewal / expiry", value: licence?.renewalDate ?? "", optional: true, hint: "Needed for a subscription." },
    { kind: "person", name: "ownerUserId", label: "Owner", value: licence?.ownerUserId ?? null, options: options.people, optional: true },
    { kind: "select", name: "departmentId", label: "Department", value: licence?.departmentId ? String(licence.departmentId) : "", empty: "No department", options: options.departments },
    { kind: "checkbox", name: "autoRenew", label: "Renews automatically", checked: licence?.autoRenew ?? false },
    ...(licence ? [{ kind: "select" as const, name: "status", label: "Status", value: licence.status, options: LICENSE_STATUSES.map((value) => ({ value, label: value.charAt(0) + value.slice(1).toLowerCase() })) }] : []),
    { kind: "textarea", name: "notes", label: "Notes", value: licence?.notes ?? "", optional: true, maxLength: 1000, wide: true, hint: "Don't type licence keys here: keep them in the vendor's portal or the password vault." },
  ];
}
