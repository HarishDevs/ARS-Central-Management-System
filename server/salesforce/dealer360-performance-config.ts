// v1.123.0 (D-728..D-734), v1.126.0 (D-755, D-758, D-759): Dealer 360 performance review: the ONE place that
// says which Salesforce objects and fields make the Yearly and Monthly
// performance tabs, and the rules (which invoices count as the Actual, which
// direction is the dealer's secondary sales). Quantity only since v1.126.0
// (Dispatch Orders and every ₹ value removed; Q-045..Q-048 closed by
// D-755 / D-759). Pure. Worked out from the org's describe only (no records
// read, 23 and 24 Dec 2026); the owner can change any rule here, nothing else
// needs to change.
//
// Every source is summed IN Salesforce (COUNT / SUM grouped by calendar year
// and month), so no order, invoice or lead row ever reaches ARS. The org's
// fiscal year starts in April (Organization.FiscalYearStartMonth = 4,
// Asia/Kolkata), the same Indian financial year the app buckets into.

export type PerformanceKey = "targets" | "invoices" | "secondary" | "leads";
export type PerformanceFamily = "sales" | "sss";

export interface PerformanceSource {
  key: PerformanceKey;
  label: string; // the series name on the page
  object: string;
  account: string; // the path to the dealer Account (a lookup, or a lookup through another lookup)
  accountCheck?: string; // v1.126.0: the field that must be readable for `account` (its first lookup), when `account` is a path
  accountRelation: string; // for OWN scope: <relation>.OwnerId
  date: string; // the field that puts a record in a month
  dateKind: "date" | "datetime"; // datetime is converted to India time in Salesforce (convertTimezone)
  quantity: string | null; // summed, metric tonnes
  value: string | null; // summed, ₹ (v1.126.0: none of the review sources reads a value any more, D-758)
  only?: { field: string; equals: string }; // a record type to keep
  excludeStatus?: { field: string; values: readonly string[] }; // left out (drafts, cancelled, rejected …)
  groupBy?: string; // a picklist to count by as well (site lead status)
  converted?: { field: string; values: readonly string[]; quantity: string | null }; // site leads won
  conversion?: { quantity: string }; // v1.126.0: a converted quantity summed on every record (secondary orders)
}

// The number of financial years read (the current one and four before it).
export const FY_WINDOW = 5;

export const PERFORMANCE_SOURCES: Record<PerformanceKey, PerformanceSource> = {
  // Dealer Targets (Dealer_Target__c → Account by Dealer, the consignee). The
  // owner (24 Dec 2026): "Calculate the Targets from dealer Target Object – Field
  // Name - Target". A target counts in the month of its Start Date; drafts are
  // left out; Target__c is in MT (D-755, closes Q-048).
  targets: {
    key: "targets",
    label: "Target",
    object: "Dealer_Target__c",
    account: "Dealer__c",
    accountRelation: "Dealer__r",
    date: "Start_Date__c",
    dateKind: "date",
    quantity: "Target__c",
    value: null,
    excludeStatus: { field: "Status__c", values: ["Draft"] },
  },
  // Actual (D-755; owner: "Calculate the Achieved from Invoice Object mapping
  // Field Name – Dealer Target and Total Line Items Quantity as Qty"): invoices
  // mapped to a Dealer Target (Invoice__c.Dealer_TargetInvoice__c, labelled
  // "Dealer Target") of the selected account(s), summing Total Line Items
  // Quantity (Total_Quantity__c), by Invoice Date, cancelled left out. One
  // invoice maps to one target and one target to one dealer, so "All" never
  // counts an invoice twice. Supersedes D-721 / D-729's Total Weight in MT by
  // Dealer / Distributor (closes Q-045).
  invoices: {
    key: "invoices",
    label: "Actual",
    object: "Invoice__c",
    account: "Dealer_TargetInvoice__r.Dealer__c",
    accountCheck: "Dealer_TargetInvoice__c",
    accountRelation: "Dealer_TargetInvoice__r.Dealer__r",
    date: "Invoice_Date__c",
    dateKind: "date",
    quantity: "Total_Quantity__c",
    value: null,
    excludeStatus: { field: "Status__c", values: ["Canceled"] },
  },
  // Secondary orders placed with this dealer (the dealer approves them: the
  // owner's flow, so the Dealer / Distributor side, closes Q-047), by Order
  // date; drafts, cancelled, dealer-rejected and lost orders left out. Required
  // quantity = Quantity in MT; converted = Conversion Quantity (D-759).
  secondary: {
    key: "secondary",
    label: "Secondary orders",
    object: "Secondary_Order__c",
    account: "Dealer_Distributor__c",
    accountRelation: "Dealer_Distributor__r",
    date: "Order_date__c",
    dateKind: "date",
    quantity: "Quantity_in_MT__c",
    value: null,
    excludeStatus: { field: "Status__c", values: ["Draft", "Cancelled", "Dealer Rejected", "Order Lost"] },
    conversion: { quantity: "Conversion_Quantity__c" },
  },
  // Site leads tagged to this dealer (Site_Lead__c → Account by Dealer), by
  // when the lead was created (India time), counted by Status; Converted =
  // Status "Converted" (converted % = converted ÷ leads created).
  leads: {
    key: "leads",
    label: "Site leads",
    object: "Site_Lead__c",
    account: "Dealer__c",
    accountRelation: "Dealer__r",
    date: "CreatedDate",
    dateKind: "datetime",
    quantity: "Total_Estimated_Steel_Requirement_MT__c",
    value: null,
    groupBy: "Status__c",
    converted: { field: "Status__c", values: ["Converted"], quantity: "Final_Converted_Qty__c" },
  },
};

// v1.126.0 (D-758): Sales = Target vs Actual only (no dispatch, no ₹).
export const FAMILY_SOURCES: Record<PerformanceFamily, readonly PerformanceKey[]> = {
  sales: ["targets", "invoices"],
  sss: ["secondary", "leads"],
};

export const PERFORMANCE_UNIT = "MT";
