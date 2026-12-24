import type { Dealer360View } from "@/server/salesforce/dealer360";

// v1.126.0 (D-758; the owner's order): seven tabs. Every tab link keeps the
// account selector (?sub=) and the financial year (?fy=), so moving between
// tabs reviews the same account(s) and year (D-754, D-763).
export const VIEW_TABS: { view: Dealer360View; label: string }[] = [
  { view: "overview", label: "Overview" },
  { view: "yearly", label: "Yearly Performance" },
  { view: "monthly", label: "Monthly Performance" },
  { view: "site-leads", label: "Site Leads" },
  { view: "secondary-orders", label: "Secondary Orders" },
  { view: "executives", label: "Executive Performance" },
  { view: "details", label: "All Details" },
];

export function dealer360Href(id: string, view: Dealer360View, keep: { sub?: string | null; fy?: string | number | null } = {}, extra: Record<string, string | number | null | undefined> = {}): string {
  const params = new URLSearchParams();
  if (view !== "overview") params.set("view", view);
  if (keep.sub && keep.sub !== "self") params.set("sub", keep.sub);
  if (keep.fy !== null && keep.fy !== undefined && keep.fy !== "") params.set("fy", String(keep.fy));
  for (const [key, value] of Object.entries(extra)) if (value !== null && value !== undefined && value !== "") params.set(key, String(value));
  return `/users/dealer-360/${id}${params.size ? `?${params.toString()}` : ""}`;
}

