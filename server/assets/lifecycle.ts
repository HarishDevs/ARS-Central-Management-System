// v1.128.0 (D-777): the asset lifecycle as an explicit transition table.
// No status is ever set directly: each change names the workflow action that
// makes it, and only the (from, to, action) triples below are allowed. Every
// change is written to asset_events. A Super Admin override (Super Admin
// Control, a reason required) is the only exception, and is recorded as such.
// Pure; tests/assets/lifecycle.test.ts; table copied into the design doc §3.

export const ASSET_STATUSES = ["REQUESTED", "APPROVED", "ORDERED", "RECEIVED", "AVAILABLE", "RESERVED", "ALLOCATED", "UNDER_REPAIR", "DAMAGED", "UNDER_INSPECTION", "MISSING", "RETIRED", "DISPOSED"] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

export const STATUS_LABEL: Record<AssetStatus, string> = {
  REQUESTED: "Requested",
  APPROVED: "Approved",
  ORDERED: "Ordered",
  RECEIVED: "Received",
  AVAILABLE: "Available",
  RESERVED: "Reserved",
  ALLOCATED: "Allocated",
  UNDER_REPAIR: "Under repair",
  DAMAGED: "Damaged",
  UNDER_INSPECTION: "Under inspection",
  MISSING: "Missing",
  RETIRED: "Retired",
  DISPOSED: "Disposed",
};

export const STATUS_TONE: Record<AssetStatus, "neutral" | "info" | "success" | "warning" | "danger"> = {
  REQUESTED: "neutral",
  APPROVED: "neutral",
  ORDERED: "neutral",
  RECEIVED: "info",
  AVAILABLE: "success",
  RESERVED: "info",
  ALLOCATED: "info",
  UNDER_REPAIR: "warning",
  DAMAGED: "danger",
  UNDER_INSPECTION: "warning",
  MISSING: "danger",
  RETIRED: "neutral",
  DISPOSED: "neutral",
};

export type LifecycleAction =
  | "APPROVE_PURCHASE"
  | "ORDER"
  | "RECEIVE"
  | "INSPECT_PASS" // inspection passed: back to stock (or to the holder, if still allocated)
  | "INSPECT_REPAIR" // inspection found a fault: to repair
  | "INSPECT_DAMAGED" // inspection found it beyond use
  | "SEND_FOR_INSPECTION"
  | "RESERVE"
  | "UNRESERVE"
  | "ALLOCATE"
  | "RETURN" // allocation closes; IT inspects before it is available again
  | "REPAIR_START"
  | "REPAIR_CLOSE"
  | "MARK_DAMAGED"
  | "MARK_MISSING"
  | "FOUND"
  | "RETIRE_APPROVED"
  | "WRITE_OFF_APPROVED"
  | "DISPOSE_COMPLETED";

export const ACTION_LABEL: Record<LifecycleAction, string> = {
  APPROVE_PURCHASE: "Purchase approved",
  ORDER: "Ordered",
  RECEIVE: "Received",
  INSPECT_PASS: "Inspection passed",
  INSPECT_REPAIR: "Inspection: needs repair",
  INSPECT_DAMAGED: "Inspection: damaged",
  SEND_FOR_INSPECTION: "Sent for inspection",
  RESERVE: "Reserved",
  UNRESERVE: "Reservation released",
  ALLOCATE: "Allocated",
  RETURN: "Returned",
  REPAIR_START: "Sent for repair",
  REPAIR_CLOSE: "Repair closed",
  MARK_DAMAGED: "Marked damaged",
  MARK_MISSING: "Marked missing",
  FOUND: "Found",
  RETIRE_APPROVED: "Retired (approved)",
  WRITE_OFF_APPROVED: "Written off (approved)",
  DISPOSE_COMPLETED: "Disposed",
};

type Rule = readonly [from: AssetStatus, to: AssetStatus, action: LifecycleAction];
export const TRANSITIONS: readonly Rule[] = [
  ["REQUESTED", "APPROVED", "APPROVE_PURCHASE"],
  ["APPROVED", "ORDERED", "ORDER"],
  ["ORDERED", "RECEIVED", "RECEIVE"],
  ["RECEIVED", "UNDER_INSPECTION", "SEND_FOR_INSPECTION"],
  ["RECEIVED", "AVAILABLE", "INSPECT_PASS"],
  ["UNDER_INSPECTION", "AVAILABLE", "INSPECT_PASS"],
  ["UNDER_INSPECTION", "ALLOCATED", "INSPECT_PASS"], // only while an allocation is still open (after a repair)
  ["UNDER_INSPECTION", "UNDER_REPAIR", "INSPECT_REPAIR"],
  ["UNDER_INSPECTION", "DAMAGED", "INSPECT_DAMAGED"],
  ["AVAILABLE", "RESERVED", "RESERVE"],
  ["RESERVED", "AVAILABLE", "UNRESERVE"],
  ["AVAILABLE", "ALLOCATED", "ALLOCATE"],
  ["RESERVED", "ALLOCATED", "ALLOCATE"],
  ["ALLOCATED", "UNDER_INSPECTION", "RETURN"],
  ["ALLOCATED", "UNDER_INSPECTION", "SEND_FOR_INSPECTION"],
  ["AVAILABLE", "UNDER_INSPECTION", "SEND_FOR_INSPECTION"],
  ["UNDER_REPAIR", "UNDER_INSPECTION", "RETURN"], // the holder gives it back while it is away
  ["AVAILABLE", "UNDER_REPAIR", "REPAIR_START"],
  ["ALLOCATED", "UNDER_REPAIR", "REPAIR_START"], // the holder keeps the allocation
  ["DAMAGED", "UNDER_REPAIR", "REPAIR_START"],
  ["UNDER_REPAIR", "UNDER_INSPECTION", "REPAIR_CLOSE"],
  ["UNDER_REPAIR", "DAMAGED", "MARK_DAMAGED"],
  ["AVAILABLE", "DAMAGED", "MARK_DAMAGED"],
  ["ALLOCATED", "DAMAGED", "MARK_DAMAGED"],
  ["AVAILABLE", "MISSING", "MARK_MISSING"],
  ["ALLOCATED", "MISSING", "MARK_MISSING"],
  ["RESERVED", "MISSING", "MARK_MISSING"],
  ["MISSING", "UNDER_INSPECTION", "FOUND"],
  ["AVAILABLE", "RETIRED", "RETIRE_APPROVED"],
  ["DAMAGED", "RETIRED", "RETIRE_APPROVED"],
  ["MISSING", "RETIRED", "WRITE_OFF_APPROVED"],
  ["RETIRED", "DISPOSED", "DISPOSE_COMPLETED"],
];

export const isStatus = (value: string): value is AssetStatus => (ASSET_STATUSES as readonly string[]).includes(value);

export function canTransition(from: AssetStatus, to: AssetStatus, action: LifecycleAction): boolean {
  return TRANSITIONS.some(([f, t, a]) => f === from && t === to && a === action);
}

// Where an action takes an asset from a status (null: not allowed from there).
// INSPECT_PASS from UNDER_INSPECTION depends on whether an allocation is open.
export function nextStatus(from: AssetStatus, action: LifecycleAction, hasOpenAllocation = false): AssetStatus | null {
  const options = TRANSITIONS.filter(([f, , a]) => f === from && a === action).map(([, t]) => t);
  if (!options.length) return null;
  if (from === "UNDER_INSPECTION" && action === "INSPECT_PASS") return hasOpenAllocation ? "ALLOCATED" : "AVAILABLE";
  return options[0] ?? null;
}

export function actionsFrom(from: AssetStatus): LifecycleAction[] {
  return [...new Set(TRANSITIONS.filter(([f]) => f === from).map(([, , a]) => a))];
}

// Terminal and "can't be allocated" states.
export const FINAL_STATUSES: readonly AssetStatus[] = ["DISPOSED"];
export const ALLOCATABLE: readonly AssetStatus[] = ["AVAILABLE", "RESERVED"];
export const IN_SERVICE: readonly AssetStatus[] = ["AVAILABLE", "RESERVED", "ALLOCATED", "UNDER_REPAIR", "UNDER_INSPECTION", "DAMAGED", "MISSING", "RECEIVED"];
