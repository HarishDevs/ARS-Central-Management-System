import type { OpsField } from "@/features/assets/ops/OpsForm";
import { CONTRACT_KIND_LABEL, CONTRACT_KINDS } from "@/features/assets/ops/rules";
import type { ContractRow } from "@/server/assets/contracts";

// v1.128.0: the AMC / extended-warranty contract form (new and edit). Cost only for financial viewers.
export function contractFields(contract: ContractRow | null, vendors: { value: string; label: string }[], money: boolean): OpsField[] {
  return [
    ...(contract ? [{ kind: "hidden" as const, name: "id", value: String(contract.id) }] : []),
    { kind: "text", name: "contractNo", label: "Contract number", value: contract?.contractNo ?? "", maxLength: 60, mono: true },
    { kind: "select", name: "kind", label: "Kind", value: contract?.kind ?? "AMC", options: CONTRACT_KINDS.map((value) => ({ value, label: CONTRACT_KIND_LABEL[value] })) },
    { kind: "select", name: "vendorId", label: "Vendor", value: contract ? String(contract.vendorId) : "", empty: "Choose the vendor", options: vendors },
    { kind: "number", name: "visitsPerYear", label: "Visits per year", value: contract?.visitsPerYear === null || contract?.visitsPerYear === undefined ? "" : String(contract.visitsPerYear), optional: true, inputMode: "numeric" },
    { kind: "date", name: "startDate", label: "Starts", value: contract?.startDate ?? "" },
    { kind: "date", name: "endDate", label: "Ends", value: contract?.endDate ?? "" },
    ...(money ? [{ kind: "number" as const, name: "cost", label: "Cost (₹)", value: contract?.cost ?? "", optional: true }] : []),
    { kind: "textarea", name: "coverage", label: "Coverage", value: contract?.coverage ?? "", optional: true, maxLength: 1000, wide: true, hint: "What is covered: parts, labour, response time." },
    ...(contract ? [{ kind: "checkbox" as const, name: "active", label: "Active", checked: contract.active }] : []),
  ];
}
