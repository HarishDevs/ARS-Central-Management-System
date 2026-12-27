// v1.128.0 (D-774..D-776): who may do what in IT Assets. Pure; the server
// checks these on every page, action and route (never only by hiding a link).
// Unit-tested in tests/assets/permissions.test.ts; the matrix is copied into
// docs/specs/it-assets-v1128-design.md §5.
//
// Roles are ordinary CMS roles (roles / user_roles), assigned by a Super Admin
// in Admin -> Users. Two more audiences come from data, not roles:
//   - Employee: everyone sees the assets they hold (their own allocations).
//   - HOD: anyone with reportees sees the assets held by their whole reporting
//     tree ("My team = full hierarchy"); no reportees = own data only.

export const ASSET_ROLES = ["ASSET_IT_ADMIN", "ASSET_IT_EXEC", "ASSET_IT_AUDITOR", "ASSET_FINANCE", "ASSET_MANAGEMENT", "ASSET_HR", "ASSET_RO_AUDITOR"] as const;
export type AssetRole = (typeof ASSET_ROLES)[number];
export const ASSET_ROLE_LABEL: Record<AssetRole, string> = {
  ASSET_IT_ADMIN: "IT Admin",
  ASSET_IT_EXEC: "IT Executive",
  ASSET_IT_AUDITOR: "IT Auditor",
  ASSET_FINANCE: "Finance",
  ASSET_MANAGEMENT: "Management",
  ASSET_HR: "HR",
  ASSET_RO_AUDITOR: "Read-only Auditor",
};
export const isAssetRole = (code: string): code is AssetRole => (ASSET_ROLES as readonly string[]).includes(code);

export type AssetCapability =
  | "view_all" // the whole register and every asset's history
  | "view_financial" // costs, depreciation, book values, disposal values, contract and licence costs
  | "view_infra" // hostname, MAC, IP
  | "manage_masters" // categories, brands, models, vendors, locations
  | "manage_settings" // module settings and the approval types
  | "register" // create / edit / submit assets, documents, QR labels
  | "move" // allocate, return, inspect, reserve, transfer requests
  | "maintenance" // maintenance records, warranty and AMC contracts
  | "licences" // licences and subscriptions
  | "audit_manage" // create audits, assign auditors
  | "audit_reconcile" // approve an audit's reconciliation
  | "depreciation" // compute periods and send them for approval; edit an asset's depreciation settings
  | "retire" // ask to retire or write off
  | "dispose" // ask to dispose, complete a disposal
  | "import" // the Excel import centre
  | "reports" // module reports and exports
  | "exit_clearance"; // start and close an employee's exit clearance

type Holder = AssetRole | "SUPER_ADMIN";
const ALL_STAFF: Holder[] = ["SUPER_ADMIN", "ASSET_IT_ADMIN", "ASSET_IT_EXEC", "ASSET_IT_AUDITOR", "ASSET_FINANCE", "ASSET_MANAGEMENT", "ASSET_HR", "ASSET_RO_AUDITOR"];

export const CAPABILITY_MATRIX: Record<AssetCapability, readonly Holder[]> = {
  view_all: ALL_STAFF,
  view_financial: ["SUPER_ADMIN", "ASSET_IT_ADMIN", "ASSET_FINANCE", "ASSET_MANAGEMENT"],
  view_infra: ["SUPER_ADMIN", "ASSET_IT_ADMIN", "ASSET_IT_EXEC", "ASSET_IT_AUDITOR"],
  manage_masters: ["SUPER_ADMIN", "ASSET_IT_ADMIN"],
  manage_settings: ["SUPER_ADMIN", "ASSET_IT_ADMIN"],
  register: ["SUPER_ADMIN", "ASSET_IT_ADMIN", "ASSET_IT_EXEC"],
  move: ["SUPER_ADMIN", "ASSET_IT_ADMIN", "ASSET_IT_EXEC"],
  maintenance: ["SUPER_ADMIN", "ASSET_IT_ADMIN", "ASSET_IT_EXEC"],
  licences: ["SUPER_ADMIN", "ASSET_IT_ADMIN", "ASSET_IT_EXEC"],
  audit_manage: ["SUPER_ADMIN", "ASSET_IT_ADMIN", "ASSET_IT_AUDITOR"],
  audit_reconcile: ["SUPER_ADMIN", "ASSET_IT_ADMIN"],
  depreciation: ["SUPER_ADMIN", "ASSET_FINANCE"],
  retire: ["SUPER_ADMIN", "ASSET_IT_ADMIN"],
  dispose: ["SUPER_ADMIN", "ASSET_IT_ADMIN", "ASSET_FINANCE"],
  import: ["SUPER_ADMIN", "ASSET_IT_ADMIN"],
  reports: ["SUPER_ADMIN", "ASSET_IT_ADMIN", "ASSET_IT_EXEC", "ASSET_IT_AUDITOR", "ASSET_FINANCE", "ASSET_MANAGEMENT", "ASSET_HR", "ASSET_RO_AUDITOR"],
  exit_clearance: ["SUPER_ADMIN", "ASSET_IT_ADMIN", "ASSET_HR"],
};

export const CAPABILITY_LABEL: Record<AssetCapability, string> = {
  view_all: "See the whole register and history",
  view_financial: "See financial fields",
  view_infra: "See hostname, MAC and IP",
  manage_masters: "Manage masters",
  manage_settings: "Module settings and approval types",
  register: "Register and edit assets, QR labels",
  move: "Allocate, transfer, return, inspect",
  maintenance: "Maintenance, warranty and AMC",
  licences: "Licences and subscriptions",
  audit_manage: "Create and run audits",
  audit_reconcile: "Approve audit reconciliation",
  depreciation: "Depreciation runs and period approval",
  retire: "Retire or write off (with approval)",
  dispose: "Dispose (with approval)",
  import: "Excel import centre",
  reports: "Reports and exports",
  exit_clearance: "Employee exit clearance",
};

export interface AssetViewer {
  id: number;
  roles: readonly string[];
}

export function assetRolesOf(viewer: AssetViewer): AssetRole[] {
  return ASSET_ROLES.filter((role) => viewer.roles.includes(role));
}

export function can(viewer: AssetViewer, capability: AssetCapability): boolean {
  return CAPABILITY_MATRIX[capability].some((holder) => viewer.roles.includes(holder));
}

export const isAssetStaff = (viewer: AssetViewer): boolean => can(viewer, "view_all");

// The rows a viewer may see in the register: everything (staff), or the
// assets held by them and (HOD) by anyone in their whole reporting tree.
export type AssetScope = { kind: "ALL" } | { kind: "PEOPLE"; userIds: number[] };
export function scopeFor(viewer: AssetViewer, teamIds: readonly number[]): AssetScope {
  if (isAssetStaff(viewer)) return { kind: "ALL" };
  return { kind: "PEOPLE", userIds: [viewer.id, ...teamIds.filter((id) => id !== viewer.id)] };
}

export function inScope(scope: AssetScope, custodianUserId: number | null): boolean {
  if (scope.kind === "ALL") return true;
  return custodianUserId !== null && scope.userIds.includes(custodianUserId);
}

// Fields a viewer must not receive, removed on the server before anything
// leaves it (pages, exports, API responses).
export const FINANCIAL_FIELDS = ["purchaseCost", "capitalizedCost", "residualValue", "usefulLifeMonths", "wdvRatePercent", "depMethod", "proRata", "depStartDate", "openingAccumulatedDep", "openingAsOf", "disposalValue", "bookValue", "accumulatedDep", "maintenanceCost"] as const;
export const INFRA_FIELDS = ["hostname", "macAddress", "ipAddress"] as const;

export function redact<T extends object>(viewer: AssetViewer, row: T): T {
  const copy: Record<string, unknown> = { ...(row as Record<string, unknown>) };
  if (!can(viewer, "view_financial")) for (const key of FINANCIAL_FIELDS) if (key in copy) copy[key] = null;
  if (!can(viewer, "view_infra")) for (const key of INFRA_FIELDS) if (key in copy) copy[key] = null;
  return copy as unknown as T;
}
