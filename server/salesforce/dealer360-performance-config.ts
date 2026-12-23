// v1.123.0 (D-728..D-734): Dealer 360 performance review: the ONE place that
// says which Salesforce objects and fields make the Yearly and Monthly
// performance tabs, and the rules (what counts as dispatched, which direction
// is the dealer's secondary sales). Pure. Worked out from the org's describe
// only (no records read, 23 Dec 2026); the owner can change any rule here
// (Q-046..Q-048), nothing else needs to change.
//
// Every source is summed IN Salesforce (COUNT / SUM grouped by calendar year
// and month), so no order, invoice or lead row ever reaches ARS. The org's
// fiscal year starts in April (Organization.FiscalYearStartMonth = 4,
// Asia/Kolkata), the same Indian financial year the app buckets into.

export type PerformanceKey = "targets" | "dispatch" | "invoices" | "secondary" | "leads";
export type PerformanceFamily = "sales" | "sss";

export interface PerformanceSource {
  key: PerformanceKey;
  label: string; // the series name on the page
  object: string;
  account: string; // the lookup to Account (the dealer)
  accountRelation: string; // for OWN scope: <relation>.OwnerId
  date: string; // the field that puts a record in a month
  dateKind: "date" | "datetime"; // datetime is converted to India time in Salesforce (convertTimezone)
  quantity: string | null; // summed, metric tonnes
  value: string | null; // summed, ₹
  only?: { field: string; equals: string }; // a record type to keep (Order Type = Dispatch Order)
  excludeStatus?: { field: string; values: readonly string[] }; // left out (drafts, cancelled, rejected …)
  groupBy?: string; // a picklist to count by as well (site lead status)
  converted?: { field: string; values: readonly string[]; quantity: string | null }; // site leads won
}

// The number of financial years read (the current one and four before it).
export const FY_WINDOW = 5;

export const PERFORMANCE_SOURCES: Record<PerformanceKey, PerformanceSource> = {
  // Dealer Targets (Dealer_Target__c → Account by Dealer). A target counts in
  // the month of its Start Date; drafts are left out. Unit assumed MT (Q-048).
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
  // Dispatch Orders = Orders of Order Type "Dispatch Order" (DO) for the
  // account, by Order Start Date, that went ahead: drafts, ones waiting for
  // approval, rejected, cancelled and expired are left out (Q-046).
  dispatch: {
    key: "dispatch",
    label: "Dispatched",
    object: "Order",
    account: "AccountId",
    accountRelation: "Account",
    date: "EffectiveDate",
    dateKind: "date",
    quantity: "Total_Quantity__c",
    value: "Total_Order_Amount__c",
    only: { field: "Type", equals: "Dispatch Order" },
    excludeStatus: {
      field: "Status",
      values: ["Draft DO", "Draft CO", "Pending Approval", "Submitted For Approval", "Awaiting CL Approval", "DO Rejected", "CO Rejected", "Manager Rejected", "DO Cancelled", "CO Cancelled", "CO Expired"],
    },
  },
  // Invoices (Invoice__c → Account by Dealer / Distributor), by Invoice Date,
  // cancelled left out; the same quantity as the Overview chart (D-721) and
  // the value without GST and loading charges (Q-048).
  invoices: {
    key: "invoices",
    label: "Invoiced",
    object: "Invoice__c",
    account: "Dealer_Distributor__c",
    accountRelation: "Dealer_Distributor__r",
    date: "Invoice_Date__c",
    dateKind: "date",
    quantity: "Total_Weight_in_MT__c",
    value: "Invoice_Amount_Without_GST_LC__c",
    excludeStatus: { field: "Status__c", values: ["Canceled"] },
  },
  // Secondary sales: secondary orders placed with this dealer (the dealer is
  // the Dealer / Distributor who supplies the site or sub-dealer), by Order
  // date; drafts, cancelled, dealer-rejected and lost orders left out (Q-047).
  secondary: {
    key: "secondary",
    label: "Secondary orders",
    object: "Secondary_Order__c",
    account: "Dealer_Distributor__c",
    accountRelation: "Dealer_Distributor__r",
    date: "Order_date__c",
    dateKind: "date",
    quantity: "Quantity_in_MT__c",
    value: "Total_Price__c",
    excludeStatus: { field: "Status__c", values: ["Draft", "Cancelled", "Dealer Rejected", "Order Lost"] },
  },
  // Site leads tagged to this dealer (Site_Lead__c → Account by Dealer), by
  // when the lead was created (India time), counted by Status; Converted =
  // Status "Converted" (converted % = converted ÷ leads created) (Q-047).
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

export const FAMILY_SOURCES: Record<PerformanceFamily, readonly PerformanceKey[]> = {
  sales: ["targets", "dispatch", "invoices"],
  sss: ["secondary", "leads"],
};

export const PERFORMANCE_UNIT = "MT";
