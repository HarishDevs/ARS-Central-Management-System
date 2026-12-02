import { PROVIDER_LABEL } from "@/server/ai/providers";
import { approvalRate } from "@/server/dashboards/filters";
import type { AdminTab } from "@/server/analytics/modules/admin/spec";

// v1.107.0 (D-613): one definition per tab of what each sortable column sorts by
// and what the search box searches, read by the page AND its export, so the file
// has the rows in the order on screen. Pure.
type Row = Record<string, unknown>;
const num = (row: Row, key: string) => row[key] as number;

export const providerName = (provider: string) => PROVIDER_LABEL[provider as keyof typeof PROVIDER_LABEL] ?? provider;

export function adminRowValue(tab: AdminTab, value: unknown, column: string): unknown {
  const row = value as Row;
  if (column === "rate") return approvalRate(num(row, "approved"), num(row, "rejected"));
  if (column === "close") return row.avgCloseHours;
  if (column === "last") return tab === "ai" ? row.lastAt : row.lastRaisedAt;
  if (column === "decide") return row.avgDecideHours;
  if (column === "on_time") return row.onTimePercent;
  if (column === "not_needed") return row.notNeeded;
  if (column === "median") return row.medianHours;
  if (column === "oldest") return row.oldestHours;
  if (column.startsWith("band_")) return (row.bands as Record<string, number>)[column.slice(5)];
  return row[column];
}

export function adminSearchOf(tab: AdminTab, value: unknown): string {
  const row = value as Row;
  const parts: unknown[] = [row.name];
  if (tab === "approvers") parts.push(row.designation, row.department);
  if (tab === "raisers" || tab === "workload" || tab === "ai") parts.push(row.department);
  if (tab === "departments") parts.push(...((row.topTypes as { name: string }[] | undefined) ?? []).map((type) => type.name));
  return parts.filter(Boolean).join(" ");
}
