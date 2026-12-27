import type { OpsField } from "@/features/assets/ops/OpsForm";
import { VENDOR_SERVICE_LABEL, VENDOR_SERVICES } from "@/features/assets/ops/rules";

// v1.128.0: the vendor form's fields (new and edit).
export function vendorFields(vendor: { id: number; code: string; name: string; services: string[]; contactName: string | null; email: string | null; phone: string | null; gstin: string | null; address: string | null; notes: string | null; active: boolean } | null): OpsField[] {
  return [
    ...(vendor ? [{ kind: "hidden" as const, name: "id", value: String(vendor.id) }] : []),
    { kind: "text", name: "code", label: "Code", value: vendor?.code ?? "", maxLength: 40, mono: true, hint: "Capitals, digits, - or _ (e.g. DELL-IN)." },
    { kind: "text", name: "name", label: "Name", value: vendor?.name ?? "", maxLength: 150 },
    { kind: "checks", name: "services", label: "Services", values: vendor?.services ?? [], options: VENDOR_SERVICES.map((value) => ({ value, label: VENDOR_SERVICE_LABEL[value] })), wide: true },
    { kind: "text", name: "contactName", label: "Contact person", value: vendor?.contactName ?? "", optional: true, maxLength: 120 },
    { kind: "email", name: "email", label: "Email", value: vendor?.email ?? "", optional: true, maxLength: 190 },
    { kind: "tel", name: "phone", label: "Phone", value: vendor?.phone ?? "", optional: true, maxLength: 30 },
    { kind: "text", name: "gstin", label: "GSTIN", value: vendor?.gstin ?? "", optional: true, maxLength: 15, mono: true, hint: "15 characters, e.g. 27AAPFU0939F1ZV." },
    { kind: "textarea", name: "address", label: "Address", value: vendor?.address ?? "", optional: true, maxLength: 500, wide: true },
    { kind: "textarea", name: "notes", label: "Notes", value: vendor?.notes ?? "", optional: true, maxLength: 1000, wide: true },
    ...(vendor ? [{ kind: "checkbox" as const, name: "active", label: "Active", checked: vendor.active, hint: "An inactive vendor can't be chosen for new records." }] : []),
  ];
}
