import type { FieldKind } from "@/server/salesforce/dealer360-config";

// v1.126.0 (D-753, D-759..D-764): Dealer 360's Site Leads, Secondary Orders and
// Executive Performance tabs: the ONE place that says which Salesforce fields
// are read and how the secondary-order lifecycle is read from them. Pure.
// Worked out from the org's describe only (24 Dec 2026), no records read.
//
// The owner's flow (24 Dec 2026): an executive creates a SITE (Site_Lead__c)
// with a direct customer or an influencer; the site gets several SECONDARY
// ORDERS (Secondary_Order__c) with a required quantity; the DEALER approves
// them; the executive CONVERTS an order (conversion date and quantity); this
// repeats until the site is closed; executives VISIT (Visit__c) the dealer, the
// site and influencers. All of it is created and changed in Salesforce; Dealer
// 360 only SHOWS it (owner decision 1, D-753): no writes, no new Salesforce
// objects or fields, no copies in the CMS database.
//
// Never read: contact persons' names and mobile numbers, free-text remarks,
// comments, summaries and follow-up remarks (they can hold anyone's personal
// details), prices, and anything SECRET_FIELD matches. Executives are shown by
// NAME (Employee__c.Employee_Name__c), never by employee code.

export interface RecordField {
  name: string; // the field (for a lookup: the id field)
  label: string;
  kind: FieldKind; // "lookup" shows `relation`'s value, "executive" an Executive's name
  relation?: string; // a lookup's display path, e.g. Dealer__r.Name
  needs?: { object: string; field: string }; // a related object's field that must be readable for `relation`
}
const f = (name: string, label: string, kind: FieldKind = "text", relation?: string): RecordField => ({ name, label, kind, ...(relation ? { relation } : {}) });

// ---------- Site leads (Site_Lead__c → Account by Dealer) ----------
export const LEAD = {
  object: "Site_Lead__c",
  history: "Site_Lead__History",
  account: "Dealer__c",
  accountRelation: "Dealer__r",
  date: "CreatedDate", // the period filter: when the site was created (India time)
  dateKind: "datetime" as const,
  required: "Total_Estimated_Steel_Requirement_MT__c",
  converted: "Final_Converted_Qty__c",
  status: "Status__c",
  siteStatus: "Site_Status__c",
  executive: "Executive__c",
  search: ["Name", "Site_Name__c"],
} as const;

export const LEAD_LIST_FIELDS: readonly RecordField[] = [
  f("Name", "Site lead"),
  f("Site_Name__c", "Site name"),
  f("Dealer__c", "Account", "lookup", "Dealer__r.Name"),
  f("Executive__c", "Executive", "executive"),
  f("Status__c", "Status"),
  f("Site_Status__c", "Site status"),
  f("Total_Estimated_Steel_Requirement_MT__c", "Required (MT)", "number"),
  f("Final_Converted_Qty__c", "Converted (MT)", "number"),
  f("CreatedDate", "Created", "datetime"),
  f("Conversion_Date__c", "Conversion date", "date"),
  f("LastModifiedDate", "Last updated", "datetime"),
];
export const LEAD_DETAIL_FIELDS: readonly RecordField[] = [
  ...LEAD_LIST_FIELDS,
  f("Site_Conversion_Status__c", "Site conversion status"),
  f("Sub_Status__c", "Sub status"),
  f("Leadstage__c", "Lead stage"),
  f("ARS_Lead_Stage__c", "ARS lead stage"),
  f("Site_Type__c", "Site type"),
  f("Type_of_Building__c", "Type of building"),
  f("Construction_Stage__c", "Construction stage"),
  f("Immediate_Steel_Requirement_MT__c", "Immediate requirement (MT)", "number"),
  f("Next_Required_Quantity__c", "Next required quantity (MT)", "number"),
  f("Next_Requirement_Date__c", "Next requirement date", "date"),
  f("Required_Grade__c", "Required grade"),
  f("Source__c", "Source"),
  f("Site_Refered_by__c", "Referred by"),
  f("Contact_PersonType__c", "Contact person type"),
  f("City__c", "City", "lookup", "City__r.Name"),
  f("Lost_Reason__c", "Lost reason"),
  f("Created_by__c", "Created by (executive)", "executive"),
  f("Last_Visit_Detail__c", "Last visit", "lookup", "Last_Visit_Detail__r.Name"),
  f("Conversion_Number__c", "Conversion number"),
];
// Changes shown on a site lead's timeline (Salesforce field history, where it is switched on).
export const LEAD_HISTORY_FIELDS: Record<string, string> = {
  created: "Site lead created",
  Status__c: "Status",
  Site_Status__c: "Site status",
  Site_Conversion_Status__c: "Site conversion status",
  Total_Estimated_Steel_Requirement_MT__c: "Required quantity (MT)",
  Final_Converted_Qty__c: "Converted quantity (MT)",
  Conversion_Date__c: "Conversion date",
  Construction_Stage__c: "Construction stage",
};

// Site status (the site's own picklist): which values mean the site is still
// running and which that it is closed (D-764). Only values Salesforce returns
// are ever shown; a value not listed here counts as active.
export const SITE_CLOSED = ["Site Completed", "Site Lost"] as const;

// ---------- Secondary orders (Secondary_Order__c → Account by Dealer / Distributor) ----------
export const ORDER = {
  object: "Secondary_Order__c",
  history: "Secondary_Order__History",
  account: "Dealer_Distributor__c",
  accountRelation: "Dealer_Distributor__r",
  date: "Order_date__c",
  dateKind: "date" as const,
  required: "Quantity_in_MT__c",
  converted: "Conversion_Quantity__c",
  status: "Status__c",
  executive: "Executive__c",
  mde: "MDE__c",
  site: "Site__c",
  search: ["Name"],
} as const;

export const ORDER_LIST_FIELDS: readonly RecordField[] = [
  f("Name", "Secondary order"),
  f("Site__c", "Site lead", "lookup", "Site__r.Name"),
  f("Dealer_Distributor__c", "Account", "lookup", "Dealer_Distributor__r.Name"),
  f("Executive__c", "Executive", "executive"),
  f("MDE__c", "MDE/BD", "executive"),
  f("Status__c", "Status"),
  f("Order_date__c", "Order date", "date"),
  f("Required_Date__c", "Required by", "date"),
  f("Quantity_in_MT__c", "Required (MT)", "number"),
  f("Requested_Dealer_Approval_Date__c", "Sent for dealer approval", "datetime"),
  f("Approved_Date__c", "Dealer approved", "datetime"),
  f("Conversion_Date__c", "Conversion date", "date"),
  f("Conversion_Quantity__c", "Converted (MT)", "number"),
];
export const ORDER_DETAIL_FIELDS: readonly RecordField[] = [
  ...ORDER_LIST_FIELDS,
  f("Order_Type__c", "Order type"),
  f("Source__c", "Source"),
  f("Dealer_Rejected_Reason__c", "Dealer rejected reason"),
  f("Converted_Dealer_Distributor__c", "Converted dealer / distributor", "lookup", "Converted_Dealer_Distributor__r.Name"),
  f("Item__c", "Item", "lookup", "Item__r.Name"),
  f("CreatedDate", "Created", "datetime"),
  f("LastModifiedDate", "Last updated", "datetime"),
];
export const ORDER_HISTORY_FIELDS: Record<string, string> = {
  created: "Secondary order created",
  Status__c: "Status",
  Quantity_in_MT__c: "Required quantity (MT)",
  Conversion_Quantity__c: "Converted quantity (MT)",
  Conversion_Date__c: "Conversion date",
  Approved_Date__c: "Dealer approved date",
  Required_Date__c: "Required by",
};

// The secondary-order lifecycle as Salesforce's Status picklist records it (D-759).
// Left out of every total: drafts and cancelled orders. Dealer Rejected and Order
// Lost are shown (with their own status) but their quantity is neither approved
// nor pending. Salesforce has no "approved quantity" field (Q-051): an order the
// dealer approved counts its whole required quantity as approved.
export const ORDER_STATUS = {
  excluded: ["Draft", "Cancelled"],
  awaiting: ["New", "Awaiting Dealer Approval"],
  approved: ["Dealer Approved", "Converted", "Invoiced", "Site Complete", "Closed"],
  rejected: ["Dealer Rejected"],
  lost: ["Order Lost"],
  closed: ["Site Complete", "Closed"],
} as const;
// The order of the lifecycle, for the status filter and the status summary.
export const ORDER_STATUS_ORDER = ["New", "Awaiting Dealer Approval", "Dealer Approved", "Converted", "Invoiced", "Site Complete", "Closed", "Dealer Rejected", "Order Lost", "Cancelled", "Draft"] as const;

// ---------- Visits (Visit__c → the dealer as Account, or one of its sites) ----------
export const VISIT = {
  object: "Visit__c",
  account: "Account__c",
  site: "Site__c",
  siteAccount: "Site__r.Dealer__c",
  date: "Visit_date__c",
  executive: "Executive__c",
} as const;
export const VISIT_FIELDS: readonly RecordField[] = [
  f("Name", "Visit"),
  f("Visit_date__c", "Visit date", "date"),
  f("Visit_Type__c", "Visit type"),
  f("Visit_Status__c", "Visit status"),
  f("Visit_Activity__c", "Activity"),
  f("Executive__c", "Executive", "executive"),
  f("Lead_Conversion_Status__c", "Lead temperature"),
  f("Next_Followup_Date__c", "Next follow-up", "date"),
];

// ---------- Executives (Employee__c, labelled "Executive" in Salesforce) ----------
export const EXECUTIVE = { object: "Employee__c", name: "Employee_Name__c", designation: "Designation__c" } as const;

export const LIST_PAGE_SIZE = 25;
export const DETAIL_ORDERS = 100; // a site lead's secondary orders shown at most
export const DETAIL_VISITS = 50;
export const HISTORY_ROWS = 50;
