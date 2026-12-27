import "server-only";
import type { NavItem } from "@/features/shell/SideNav";
import { teamOf } from "@/server/work/task-access";
import { can, type AssetCapability } from "@/server/assets/permissions";

// v1.128.0 (D-772): the IT Assets group of the sidebar. Only links the person
// may open are listed; every page checks again on the server.
const SECTION = "IT Assets";
const STAFF_PAGES: { href: string; label: string; needs: AssetCapability[] }[] = [
  { href: "/users/it-assets", label: "Asset dashboard", needs: ["view_all"] },
  { href: "/users/it-assets/register", label: "Asset register", needs: ["view_all"] },
  { href: "/users/it-assets/register/new", label: "Register an asset", needs: ["register"] },
  { href: "/users/it-assets/movements", label: "Allocate, transfer, return", needs: ["move"] },
  { href: "/users/it-assets/maintenance", label: "Maintenance", needs: ["view_all"] },
  { href: "/users/it-assets/contracts", label: "Warranty & AMC", needs: ["view_all"] },
  { href: "/users/it-assets/vendors", label: "Vendors", needs: ["view_all"] },
  { href: "/users/it-assets/licences", label: "Licences & subscriptions", needs: ["view_all"] },
  { href: "/users/it-assets/audits", label: "Physical audits", needs: ["view_all"] },
  { href: "/users/it-assets/finance", label: "Depreciation", needs: ["view_financial"] },
  { href: "/users/it-assets/disposals", label: "Retire & dispose", needs: ["view_all"] },
  { href: "/users/it-assets/exit", label: "Exit clearance", needs: ["exit_clearance"] },
  { href: "/users/it-assets/labels", label: "QR labels", needs: ["register"] },
  { href: "/users/it-assets/import", label: "Import centre", needs: ["import"] },
  { href: "/users/it-assets/reports", label: "Asset reports", needs: ["reports"] },
  { href: "/users/it-assets/masters", label: "Masters", needs: ["manage_masters"] },
  { href: "/users/it-assets/settings", label: "Asset settings", needs: ["manage_settings"] },
];

export async function assetNav(user: { id: number; roles: readonly string[] }): Promise<NavItem[]> {
  const items: NavItem[] = [{ href: "/users/it-assets/mine", label: "My assets", section: SECTION }];
  if (!can(user, "view_all") && (await teamOf(user.id)).length) items.push({ href: "/users/it-assets/team", label: "My team's assets", section: SECTION });
  items.push({ href: "/users/it-assets/scan", label: "Scan a QR code", section: SECTION });
  for (const page of STAFF_PAGES) if (page.needs.every((capability) => can(user, capability))) items.push({ href: page.href, label: page.label, section: SECTION });
  return items;
}
