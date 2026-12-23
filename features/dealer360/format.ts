import { formatDate, formatDateTime } from "@/lib/format/date";
import type { FieldKind } from "@/server/salesforce/dealer360-config";
import type { FieldValue } from "@/server/salesforce/dealer360-soql";

// v1.120.0 (D-711): how Dealer 360 shows a Salesforce value. Empty is "—".
// Numbers in the Indian grouping (12,34,567.5), amounts with ₹, dates and
// times in India time. Pure.
export const EMPTY = "—";
const number = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });

// Salesforce writes date-times as 2026-12-01T10:15:00.000+0000.
const isoOf = (text: string) => text.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");

export function displayValue(value: FieldValue, kind: FieldKind): string {
  if (value === null || value === "") return EMPTY;
  switch (kind) {
    case "boolean":
      return value === true || value === "true" ? "Yes" : "No";
    case "number":
      return typeof value === "number" ? number.format(value) : String(value);
    case "currency":
      return typeof value === "number" ? money.format(value) : String(value);
    case "percent":
      return typeof value === "number" ? `${number.format(value)}%` : String(value);
    case "date":
      return formatDate(String(value), { empty: EMPTY }) || EMPTY;
    case "datetime":
      return formatDateTime(isoOf(String(value)), { empty: EMPTY }) || EMPTY;
    default:
      return String(value);
  }
}
