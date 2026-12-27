import { Badge } from "@/features/ui/Display";
import { STATUS_LABEL, STATUS_TONE, isStatus } from "@/server/assets/lifecycle";

// v1.128.0: small shared pieces of the IT Assets screens (server and client safe).

export function AssetStatusBadge({ status, draft = false }: { status: string; draft?: boolean }) {
  if (draft) return <Badge tone="neutral">Draft</Badge>;
  if (!isStatus(status)) return <Badge tone="neutral">{status}</Badge>;
  return <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>;
}

// "123456.70" -> "₹1,23,456.70"; null -> "—". Display only (the value stays a DECIMAL string).
export function inr(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const negative = value.startsWith("-");
  const [whole = "0", fraction = "00"] = value.replace("-", "").split(".");
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}₹${rest ? `${rest},${last3}` : last3}.${fraction.padEnd(2, "0").slice(0, 2)}`;
}

export const CONDITION_LABEL: Record<string, string> = { NEW: "New", GOOD: "Good", FAIR: "Fair", POOR: "Poor", DAMAGED: "Damaged" };

// Shown where a financial or infrastructure value was withheld by the server.
export function Withheld() {
  return <span className="text-ink-faint">Restricted</span>;
}
