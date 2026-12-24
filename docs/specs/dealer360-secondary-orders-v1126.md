# Dealer 360 & Secondary Orders: owner's specification (v1.126.0)

Source: the owner's Word document `changes.docx` (24 Dec 2026), copied here as text. The document also holds nine
screenshots of the live Dealer 360 page with real dealer data; they are **not** copied into the repository (real
customer data). Where the text refers to "this" / "these", the screenshot it sits under is named in brackets.

The document ends mid-sentence ("I want Site Lead wise, Secondary Order wise, Executive"); the rest of the owner's
request (the Site Lead / Secondary Order / Executive analytics, filters, tab order, acceptance criteria) came with
the owner's decisions of 24 Dec 2026 and is recorded below under "Owner's decisions and the working brief".

## The document's text (verbatim)

> Parent Account: Parent Account will be always at the customer and the Shipping Account is the consignee Account

> Sub Account : Sub accounts will be the shipping accounts may be sub dealer or self

> So To consider the Data for Performance use Consignee Code for Details to consider

> [screenshot: the account header card]
>
> In this I want it to be a Filter based, If it is a parent account selected that should display a Dropdown with search options to display all the sub accounts associated with this account as a Parent Account, All the Analytics should be based on the selection in the Dropdown. I want additionally “All” and “Self” in the dropdown, By default “Self” should be selected, They can change and review according to the selected one.

> [screenshot: the six KPI tiles]
>
> Current Year Target : Calculate the Targets from dealer Target Object – Field Name - Target

> Current Year Actual : Calculate the Achieved from Invoice Object mapping Field Name – Dealer Target and Total Line Items Quantity as Qty

> Target Achievement : Actual / Target

> Current Year Avg Monthly Sales : Average of the Whole Months of the selected Year

> Eligible Credit Limit : In Account Object Field Name – Eligible Limit

> Ledger Balance : In Account Object Field Name – Ledger Balance

> [screenshot: the Dealer Performance card]
>
> For Achieved Consider Calculate the Achieved from Invoice Object mapping Field Name – Dealer Target and Total Line Items Quantity as Qty

> [screenshot: the Overview's Account Profile card]
>
> Remove this Account Profile

> [screenshot: the Overview's Assigned Team card: Employee, Employee Code, MDE]
>
> Change the Name of Employee as Assigned Sales Executive & MDE as Assigned MDE/BD Remove Employee Code, Instead Add Assigned Sales Executive Name and Assigned MDE/BD Name from Executive object

> [screenshot: the Overview's Contact and Recent Activity cards]
>
> Bring these 2 inside the All Details tab itself

> [screenshot: Yearly Performance · Sales tiles and chart]
>
> Make these Sales Related Cards as Target Vs Actual only Target is the Target from Target Object and Actual should be from Invoice Object mapping Field Name – Dealer Target and Total Line Items Quantity as Qty, Show Only Quantity not the Value in any Performance

> [screenshot: the By financial year table with ₹ columns]
>
> Remove the Amount (Values) and Give the % for Target Actual, Growth, Compare the Previous and Current Year and add Growth arrow up as positive with Green Color and Down arrow as red color

> [screenshot: Yearly Performance · SSS]
>
> For Secondary Support the Flow is The executives will Coordinate with the Direct Customer or Influencer and Create a site, and for the site Multiple secondary orders may be created with Required Quantity, The secondary orders will be approved by the Dealer, Then the Executive will Convert that secondary order as converted with converted Date and Qty, this is a loop until the created site is closed. And every now and then the executive will visit the Customer(Dealer), Sitelead and Influencers to get the creation and Updation status. So with this Flow I want You to Remodify the Secondary Orders completely

> I want Site Lead wise, Secondary Order wise, Executive


## Owner's decisions and the working brief (24 Dec 2026)

1. **The workflow stays in Salesforce; the CMS shows it.** Site leads, secondary orders, dealer approval, conversion,
   visits and site closure are created and changed in Salesforce. Dealer 360 reads them live, read-only: no Salesforce
   writes, no new Salesforce objects or fields, no CMS-side copies (the 3-minute memory copy and Refresh stay).
   Wherever a note says "capture / record / maintain", it is built as "show from Salesforce" (D-753).
2. **One release** (v1.126.0) with the Dealer 360 changes and the secondary order analytics.
3. **Site Lead / Secondary Order / Executive analytics only inside each dealer's Dealer 360**, scoped to that dealer
   and the Self / All / sub-account choice. No company-wide page.

## Acceptance criteria used for v1.126.0 (derived; the document has no §13, Q-056)

| # | Criterion | Built as |
|---|---|---|
| AC-1 | Parent → sub-accounts → consignee; a searchable Self / All / sub-account selector, default Self, applied to every KPI, chart, table and tab, kept in the URL, no double counting under All | D-754 |
| AC-2 | KPI cards: Current Year Target (Dealer_Target__c.Target__c), Current Year Actual (invoice line-item quantity), Achievement %, Average monthly sales (completed months), Eligible Credit Limit, Ledger Balance | D-755, D-756 |
| AC-3 | Performance in quantity only: Target vs Actual, YoY with growth % (green up / red down / neutral, zero previous handled), monthly current vs previous FY with legend, tooltips and a table; no money in these sections | D-755, D-756, D-758 |
| AC-4 | Account Profile removed; "Assigned Sales Executive" and "Assigned MDE/BD" by real name, no employee codes; Contact Details and Recent Activity in All Details | D-757 |
| AC-5 | Site Leads tab: list + detail (overview, quantity summary required / approved / converted / remaining, its secondary orders, activity timeline, visits & follow-ups) | D-760 (approved: Q-051) |
| AC-6 | Secondary Orders tab: required / approved / converted / pending, dates, status, filters, drill-down | D-761 (approved: Q-051; partial conversions / converted by: Q-052) |
| AC-7 | Executive Performance tab: per executive for this dealer: leads, orders, quantities, conversion %, active / closed sites, visits | D-762 (MDE split: Q-054) |
| AC-8 | Site-status distribution with Salesforce's real picklist values only | D-764 |
| AC-9 | Tab order: Overview, Yearly Performance, Monthly Performance, Site Leads, Secondary Orders, Executive Performance, All Details; Print kept | D-758 |
| AC-10 | Filters (FY, sub-account, executive, MDE/BD, site lead, order status, site status, date range), consistent across sections | D-763 |
| AC-11 | Missing Salesforce fields shown as "not in Salesforce" and listed as questions; pagination; loading / empty / error states; expired Salesforce session handled | D-763; Q-051..Q-055 |
| AC-12 | Read-only, KYC never read, access by the Pico Bot Salesforce scope (Own / All / None), audited | D-753, D-709 |
