import type { QuerySpec } from "@/server/analytics/core/query";
import { PAGE_SIZES } from "@/server/analytics/core/paging";

// v1.103.0 (D-558; owner's Analytics brief §7 "04 Information Analytics",
// Stage 1 audit §3 04): the Information Analytics module's address for the
// shared filter engine. Four tabs. The board-wide filters (information type,
// sender, sender's department, acknowledgement required) narrow every figure;
// the Register tab has three lists:
//  - items: one row per information record (view + lifecycle state);
//  - recipients: one row per person a record reached (the acknowledgement /
//    opened lists, the pending-acknowledgement register and the employee-wise
//    drill of one record), on a basis: "sent" (records the scope sent, the
//    Overview's figures) or "received" (the people in the scope, the
//    Acknowledgement Performance tab's figures; D-559);
//  - deliveries: one row per email / WhatsApp notice of a published record.
// Pure.
export const INFO_TAB_KEYS = ["overview", "ack", "delivery", "register"] as const;
export type InfoTab = (typeof INFO_TAB_KEYS)[number];
export const INFO_TABS: { key: InfoTab; label: string }[] = [
  { key: "overview", label: "Overview" },
  { key: "ack", label: "Acknowledgement Performance" },
  { key: "delivery", label: "Notification Delivery" },
  { key: "register", label: "Information Register" },
];

export const INFO_LIST_KEYS = ["items", "recipients", "deliveries"] as const;
export type InfoList = (typeof INFO_LIST_KEYS)[number];

// Records. Period lists use the record's own date (published, withdrawn);
// "now" lists ignore the period. The lifecycle state narrows any list.
export const INFO_VIEW_KEYS = ["published", "ack_required", "withdrawn", "low_ack", "all"] as const;
export type InfoView = (typeof INFO_VIEW_KEYS)[number];
export const INFO_VIEW_LABEL: Record<InfoView, string> = {
  published: "Published in the period",
  ack_required: "Published in the period, acknowledgement required",
  withdrawn: "Withdrawn in the period",
  low_ack: "Lowest acknowledgement (published 7+ days ago, still live)",
  all: "Every record",
};
export const INFO_PERIOD_VIEWS: readonly InfoView[] = ["published", "ack_required", "withdrawn"];

// Lifecycle now (Expired and Scheduled are worked out from the dates, India time).
export const INFO_STATE_KEYS = ["DRAFT", "SCHEDULED", "ACTIVE", "EXPIRED", "WITHDRAWN", "ARCHIVED"] as const;
export type InfoStateKey = (typeof INFO_STATE_KEYS)[number];
export const INFO_STATE_TEXT: Record<InfoStateKey, string> = {
  DRAFT: "Draft",
  SCHEDULED: "Scheduled (effective date ahead)",
  ACTIVE: "Active",
  EXPIRED: "Expired",
  WITHDRAWN: "Withdrawn",
  ARCHIVED: "Archived",
};

// Recipient lists.
export const INFO_RVIEW_KEYS = ["eligible", "acked", "pending", "pending_now", "acked_period", "reached", "opened"] as const;
export type InfoRecipientView = (typeof INFO_RVIEW_KEYS)[number];
export const INFO_RVIEW_LABEL: Record<InfoRecipientView, string> = {
  eligible: "Asked to acknowledge (records published in the period)",
  acked: "Acknowledged (records published in the period)",
  pending: "Not yet acknowledged (records published in the period)",
  pending_now: "Waiting for acknowledgement now (any publishing date)",
  acked_period: "Acknowledged in the period (any publishing date)",
  reached: "Reached (records published in the period)",
  opened: "Opened in ARS (records published in the period)",
};
export const INFO_RECIPIENT_PERIOD_VIEWS: readonly InfoRecipientView[] = ["eligible", "acked", "pending", "acked_period", "reached", "opened"];
export const INFO_BASIS_KEYS = ["sent", "received"] as const;
export type InfoBasis = (typeof INFO_BASIS_KEYS)[number];

// Delivery lists (notices of records published in the period).
export const INFO_DVIEW_KEYS = ["all", "sent", "delivered", "failed", "skipped", "queued"] as const;
export type InfoDeliveryView = (typeof INFO_DVIEW_KEYS)[number];
export const INFO_DVIEW_LABEL: Record<InfoDeliveryView, string> = {
  all: "Every notice",
  sent: "Sent (handed to the provider)",
  delivered: "Delivered (WhatsApp receipt)",
  failed: "Failed",
  skipped: "Skipped (not sent: preference, Do not disturb, no number…)",
  queued: "Still queued",
};
export const INFO_CHANNEL_KEYS = ["EMAIL", "WHATSAPP"] as const;
export type InfoChannel = (typeof INFO_CHANNEL_KEYS)[number];

// Sorts: each list sorts by its own columns.
export const INFO_ITEM_SORTS = ["number", "title", "type", "sender", "published", "recipients", "acked", "pending", "rate", "state", "expires"] as const;
export type InfoItemSort = (typeof INFO_ITEM_SORTS)[number];
export const INFO_RECIPIENT_SORTS = ["number", "person", "department", "published", "read", "acknowledged", "age"] as const;
export type InfoRecipientSort = (typeof INFO_RECIPIENT_SORTS)[number];
export const INFO_DELIVERY_SORTS = ["number", "person", "channel", "status", "created"] as const;
export type InfoDeliverySort = (typeof INFO_DELIVERY_SORTS)[number];
export const INFO_EMPLOYEE_SORTS = ["name", "department", "eligible", "acked", "pending", "rate", "hours"] as const;
export type InfoEmployeeSort = (typeof INFO_EMPLOYEE_SORTS)[number];
const SORT_KEYS = [...new Set<string>([...INFO_ITEM_SORTS, ...INFO_RECIPIENT_SORTS, ...INFO_DELIVERY_SORTS, ...INFO_EMPLOYEE_SORTS])];

export interface InfoQuery {
  tab: InfoTab;
  typeId: number | null;
  senderId: number | null;
  departmentId: number | null; // the sender's department; 0 = none
  ackRequired: "yes" | "no" | null;
  list: InfoList;
  view: InfoView;
  state: InfoStateKey | null;
  rview: InfoRecipientView;
  basis: InfoBasis;
  infoId: number | null; // the employee-wise drill of one record
  recipientDepartmentId: number | null; // 0 = none
  recipientId: number | null;
  age: string; // a pending-age bucket key (checked against the buckets in the loader)
  dview: InfoDeliveryView;
  channel: InfoChannel | null;
  q: string;
  sort: string | null;
  dir: "asc" | "desc";
  page: number;
  size: number;
}

export const INFO_QUERY_SPEC: QuerySpec = {
  defaultPeriod: "30d",
  fields: {
    tab: { kind: "enum", param: "tab", values: INFO_TAB_KEYS, fallback: "overview" },
    typeId: { kind: "id", param: "itype" },
    senderId: { kind: "id", param: "sender" },
    departmentId: { kind: "id", param: "dept", allowZero: true },
    ackRequired: { kind: "enum", param: "ackreq", values: ["yes", "no"] },
    list: { kind: "enum", param: "list", values: INFO_LIST_KEYS, fallback: "items" },
    view: { kind: "enum", param: "view", values: INFO_VIEW_KEYS, fallback: "published" },
    state: { kind: "enum", param: "state", values: INFO_STATE_KEYS },
    rview: { kind: "enum", param: "rview", values: INFO_RVIEW_KEYS, fallback: "eligible" },
    basis: { kind: "enum", param: "basis", values: INFO_BASIS_KEYS, fallback: "sent" },
    infoId: { kind: "id", param: "info" },
    recipientDepartmentId: { kind: "id", param: "rdept", allowZero: true },
    recipientId: { kind: "id", param: "rperson" },
    age: { kind: "text", param: "age", max: 8 },
    dview: { kind: "enum", param: "dview", values: INFO_DVIEW_KEYS, fallback: "all" },
    channel: { kind: "enum", param: "channel", values: INFO_CHANNEL_KEYS },
    q: { kind: "text", param: "q", max: 100 },
    sort: { kind: "enum", param: "sort", values: SORT_KEYS },
    dir: { kind: "dir", param: "dir" },
    page: { kind: "page", param: "page", max: 100_000 },
    size: { kind: "size", param: "size", sizes: PAGE_SIZES, fallback: 10 },
  },
};

export const isItemSort = (value: string | null): value is InfoItemSort => (INFO_ITEM_SORTS as readonly string[]).includes(value ?? "");
export const isRecipientSort = (value: string | null): value is InfoRecipientSort => (INFO_RECIPIENT_SORTS as readonly string[]).includes(value ?? "");
export const isDeliverySort = (value: string | null): value is InfoDeliverySort => (INFO_DELIVERY_SORTS as readonly string[]).includes(value ?? "");
export const isEmployeeSort = (value: string | null): value is InfoEmployeeSort => (INFO_EMPLOYEE_SORTS as readonly string[]).includes(value ?? "");

// The lifecycle state of a record now (India date `today`, YYYY-MM-DD). Pure;
// the SQL (STATE_SQL in analytics-information.repository.ts) is the same rule.
export function infoLifecycle(item: { status: string; effectiveOn: string | null; expiresOn: string | null }, today: string): InfoStateKey {
  if (item.status === "PUBLISHED") {
    if (item.expiresOn && item.expiresOn < today) return "EXPIRED";
    if (item.effectiveOn && item.effectiveOn > today) return "SCHEDULED";
    return "ACTIVE";
  }
  return item.status as InfoStateKey;
}

// Delivery rate of a channel: WhatsApp has provider receipts; email has none,
// so its delivery rate is Not applicable (null), never a failure (D-560).
export function deliveryRate(channel: string, sent: number, delivered: number): number | null {
  if (channel !== "WHATSAPP" || sent <= 0) return null;
  return Math.round((delivered / sent) * 1000) / 10;
}
// Failure rate: failed ÷ (sent + failed): attempts that reached a provider or failed. Queued and skipped are not attempts.
export function failureRate(sent: number, failed: number): number | null {
  const attempts = sent + failed;
  return attempts > 0 ? Math.round((failed / attempts) * 1000) / 10 : null;
}
