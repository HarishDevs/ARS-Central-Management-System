// v1.120.0 (D-707..D-713): Dealer 360, the live read-only view of Salesforce
// Accounts. ONE place that says which Account fields are read and how they are
// grouped, in the order of the Salesforce Account record page (owner's
// screenshot, 23 Dec 2026). API names come from Salesforce's describe of
// Account. Pure: used by the server (query building) and the unit tests.
//
// Rules:
//  - Only fields listed here are ever requested; anything else on Account
//    (Password__c, Session_Id__c, …) is never asked for.
//  - Customer KYC is hidden completely (D-709): KYC_FIELDS are never requested,
//    shown, returned, logged or exported. Email and Phone, the two contact
//    fields of that section, are shown in a small "Contact" section instead.
//  - Lookups (kind "lookup") are shown as the linked record's Name through the
//    relationship (Parent.Name, Region__r.Name, …), never as raw ids.
//  - A field the connected Salesforce user can't read (describe) is skipped.

// v1.126.0 (D-757): "executive" = a lookup to Salesforce's Executive object
// (Employee__c). Only the id is read with the account; the person's NAME
// (Employee_Name__c) is looked up separately (never the record's Name, which is
// the employee code, and never its password / session fields).
export type FieldKind = "text" | "number" | "currency" | "percent" | "date" | "datetime" | "boolean" | "email" | "phone" | "lookup" | "executive";

export interface AccountField {
  name: string; // Salesforce API name
  label: string; // as Salesforce labels it on the page
  kind: FieldKind;
  wide?: boolean; // long text: takes the full row
}

export interface AccountSection {
  key: string;
  title: string;
  fields: AccountField[];
}

// D-709 (owner): Customer KYC, hidden completely. Never in SOQL, a response,
// a log line or an export. SECRET_FIELD (salesforce-query.ts) also matches
// every one of these by name or label (Party Bank Name added in v1.120.0).
export const KYC_FIELDS: readonly string[] = ["Aadhar_Number__c", "PAN_Number__c", "Party_Bank_Name__c", "Party_Bank_Account_Number__c", "Bank_IFSC_Code__c", "Bank_MICR_Number__c"];
export const KYC_LABELS: readonly string[] = ["Aadhaar Number", "Aadhar Number", "PAN Number", "Party Bank Name", "Party Bank Account Number", "Bank IFSC Code", "Bank MICR Number"];

// Never requested either (credentials and a payment identifier). VAN Number
// (a virtual bank account number for collections) is left out as a banking
// identifier until the owner says otherwise (D-710).
export const NEVER_FIELDS: readonly string[] = [...KYC_FIELDS, "Password__c", "Session_Id__c", "VAN_Number__c"];

const f = (name: string, label: string, kind: FieldKind = "text", wide = false): AccountField => ({ name, label, kind, ...(wide ? { wide } : {}) });

export const ACCOUNT_SECTIONS: readonly AccountSection[] = [
  {
    key: "account",
    title: "Account Details",
    fields: [
      f("Name", "Account Name"),
      f("Customer_Code__c", "Customer Code"),
      f("Account_Type__c", "Account Type"),
      f("Customer_category__c", "Customer category"),
      f("Status__c", "Status"),
      f("ParentId", "Parent Account", "lookup"),
      f("Contact_Name__c", "Contact Name"),
      f("Customer_Credit_Risk__c", "Customer Credit Risk"),
      f("No_of_Years_with_ARS__c", "No. of Years with ARS", "number"),
      f("SED__c", "SED"),
      f("Last_Visit_Detail__c", "Last Visit Detail", "lookup"),
      // v1.122.0 (D-725): the Overview's Account Profile and Recent Activity.
      f("Type", "Type"),
      f("Created_BY_ERP__c", "Created By - ERP"),
      f("Created_Date_ERP__c", "Created Date - ERP", "datetime"),
      f("Modified_By_ERP__c", "Modified By - ERP"),
      f("Modified_Date_ERP__c", "Modified Date - ERP", "datetime"),
    ],
  },
  {
    key: "performance",
    title: "Dealer Performance",
    fields: [
      f("Current_Year_Target__c", "Current Year Target", "number"),
      f("Current_Year_Actual__c", "Current Year Actual", "number"),
      f("Current_Year_Avg_Monthly_Sales__c", "Current Year Avg Monthly Sales", "number"),
      f("Previous_Year_Target__c", "Previous Year Target", "number"),
      f("Previous_Year_Actual__c", "Previous Year Actual", "number"),
      f("Previous_Year_Avg_Monthly_Sales__c", "Previous Year Avg Monthly Sales", "number"),
      f("Year_to_Year_Growth__c", "Year to Year Growth", "percent"),
      f("Current_Month_SSS__c", "Current Month SSS", "number"),
      f("Previous_Month_SSS__c", "Previous Month SSS", "number"),
      f("Credit_Limit__c", "Credit Limit", "number"),
      f("Eligibility_Limit__c", "Eligibility Limit", "number"),
      f("Eligible_Limit__c", "Eligible Limit", "number"),
      f("Ledger_Balance__c", "Ledger Balance", "number"),
      f("Previous_day_Ledger_balance__c", "Previous day Ledger balance", "number"),
      f("Security_Deposit__c", "Security Deposit", "number"),
      f("Payment_Due_Date__c", "Payment Due Date", "date"),
    ],
  },
  {
    key: "business",
    title: "Business",
    fields: [
      f("ARS_Share__c", "ARS Share%", "number"),
      f("Other_Business_Share__c", "Other Business Share %", "number"),
      f("Overall_Business_Experience__c", "Overall Business Experience", "number"),
      f("Overall_Potential__c", "Overall Potential", "number"),
      f("Loading_Capacity__c", "Loading Capacity", "number"),
      f("Dealing_Brands_in_TMT__c", "Dealing Brands in TMT", "text", true),
      f("Other_Business__c", "Other Business", "text", true),
    ],
  },
  {
    key: "geo",
    title: "Geo Location",
    fields: [
      f("Location__Latitude__s", "Location (Latitude)", "number"),
      f("Location__Longitude__s", "Location (Longitude)", "number"),
      f("Warehouse_Location__Latitude__s", "Warehouse Location (Latitude)", "number"),
      f("Warehouse_Location__Longitude__s", "Warehouse Location (Longitude)", "number"),
      f("Geo_Location_Address__c", "Geo Location Address", "text", true),
    ],
  },
  {
    key: "orders",
    title: "Dealer Order Status",
    fields: [
      f("Pending_Order_Amount__c", "Pending Order Amount", "currency"),
      f("DO_Invoice_Order_Amount__c", "DO Invoice Order Amount", "currency"),
      f("Non_Invoiced_DO_Final_Order_Amount__c", "Non Invoiced DO Final Order Amount", "currency"),
      f("Non_Expired_CO_Total__c", "Non Expired CO Total", "currency"),
    ],
  },
  // D-709/D-710: in place of Customer KYC (hidden completely), the section's two
  // contact fields. The owner may veto this; KYC itself is never shown.
  {
    key: "contact",
    title: "Contact",
    fields: [f("Email__c", "Email", "email"), f("Phone", "Phone", "phone")],
  },
  {
    key: "executive",
    title: "Executive Details",
    // v1.126.0 (D-757; owner: "Change the Name of Employee as Assigned Sales Executive & MDE as Assigned MDE/BD,
    // Remove Employee Code"): names from the Executive object, no employee code.
    fields: [f("Employee__c", "Assigned Sales Executive", "executive"), f("MDE__c", "Assigned MDE/BD", "executive")],
  },
  {
    key: "login",
    title: "Login details",
    fields: [
      f("Username__c", "Username"),
      f("Login_Status__c", "Login Status"),
      f("Is_First_Login__c", "Is First Login", "boolean"),
      f("Last_Login__c", "Last Login", "datetime"),
      f("DMS_Last_Login_Date__c", "DMS Last Login Date", "datetime"),
      f("Last_Authorized_Date__c", "Last Authorized Date", "datetime"),
    ],
  },
  {
    key: "address",
    title: "Address Information",
    fields: [
      f("Address_Line_1__c", "Address Line 1"),
      f("Address_Line_2__c", "Address Line 2"),
      f("Address_Line_3__c", "Address Line 3"),
      f("Address_Line_4__c", "Address Line 4"),
      f("City__c", "City", "lookup"),
      f("District__c", "District", "lookup"),
      f("Region__c", "Region", "lookup"),
      f("State__c", "State"),
      f("State_Code__c", "State Code"),
      f("Pincode__c", "Pincode"),
      f("Country__c", "Country"),
      f("STD_Code__c", "STD Code", "number"),
      f("Billing_Address__c", "Billing Address", "lookup"),
    ],
  },
  {
    key: "delivery",
    title: "Delivery Address",
    fields: [
      f("Shipping_Address__c", "Shipping Address", "lookup"),
      f("Last_Delivery_Address__c", "Last Delivery Address", "lookup"),
      f("ShippingStreet", "Shipping Street", "text", true),
      f("ShippingCity", "Shipping City"),
      f("ShippingState", "Shipping State/Province"),
      f("ShippingPostalCode", "Shipping Zip/Postal Code"),
      f("ShippingCountry", "Shipping Country"),
    ],
  },
  {
    key: "consignee",
    title: "Consignee Details",
    fields: [f("Consignee_Code__c", "Consignee Code"), f("Company_Code__c", "Company Code"), f("Code_Type__c", "Code Type", "number")],
  },
];

// The list's columns (D-711), with the search and filter fields.
export const LIST_FIELDS: readonly AccountField[] = [
  f("Name", "Account Name"),
  f("Customer_Code__c", "Customer Code"),
  f("Customer_category__c", "Customer category"),
  f("Region__c", "Region", "lookup"),
  f("City__c", "City", "lookup"),
  f("Status__c", "Status"),
  f("Employee__c", "Assigned Sales Executive", "executive"),
];

export const ALL_DETAIL_FIELDS: readonly AccountField[] = ACCOUNT_SECTIONS.flatMap((section) => section.fields);

// A lookup's relationship (the same rule as relationshipOf in salesforce-query.ts):
// Region__c -> Region__r, ParentId -> Parent.
export function relationshipName(field: string): string {
  if (field.endsWith("__c")) return `${field.slice(0, -3)}__r`;
  if (field.endsWith("Id") && field.length > 2) return field.slice(0, -2);
  throw new Error(`${field} isn't a lookup field.`);
}

// The SOQL columns for a set of fields: lookups add their relationship's Name.
export function selectColumns(fields: readonly AccountField[]): string[] {
  const out = new Set<string>(["Id"]);
  for (const field of fields) {
    out.add(field.name);
    if (field.kind === "lookup") out.add(`${relationshipName(field.name)}.Name`);
  }
  return [...out];
}
