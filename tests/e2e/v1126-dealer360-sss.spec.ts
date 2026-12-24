import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { db, sessionCookie } from "./db";
import { E2E_ENV } from "../../playwright.config";
import { accountId, leadId, MOCK_SALESFORCE_PORT } from "./mock-salesforce";

// v1.126.0 (D-753..D-764; owner, 24 Dec 2026: Self / All / sub-account
// selector; "Site Lead wise, Secondary Order wise, Executive …" inside each
// dealer's Dealer 360; read-only, the workflow stays in Salesforce), through the
// real pages against the local Salesforce stand-in (made-up leads, orders,
// visits and executives):
//  - the account selector (search, Self / All / one sub-account), kept in the
//    address and in every tab link; All counts each record once;
//  - Site Leads: tiles, site-status distribution (real values only), filters,
//    search, paging; a site lead's detail (quantities, its orders, visits,
//    timeline) and Open in Salesforce;
//  - Secondary Orders: lifecycle tiles, status filter, drill-down to an order
//    and on to its site lead;
//  - Executive Performance: one row per executive, by name;
//  - never an employee code, a raw id, a contact person's name / mobile, a
//    password or KYC; axe in light, dark and on a phone; nothing sideways.
// E2E_MGR and E2E_STAFF (scope All here); their 30-a-minute Dealer 360 budget is emptied at the start of each test.
// V1126_SHOTS=<folder> saves the screenshots.
test.describe.configure({ mode: "serial" });
const SHOTS = process.env.V1126_SHOTS ?? "";
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const MOCK = `http://127.0.0.1:${MOCK_SALESFORCE_PORT}`;
const NEVER_TEXT = ["Aadhar", "PAN Number", "Party Bank", "IFSC", "MICR", "Fake Kyc Bank", "FAKEK0000Y", "Password", "fake-password", "fake-session", "EMP-DEMO", "0000099999", "Fake Contact Person", "a0E000000000001", "a0E000000000002"];
const DEALER = accountId(1); // the parent: dealers 2–30 are its sub-accounts
const views = (page: Page) => page.getByRole("navigation", { name: "Dealer 360 views" });

function encrypt(plain: string): string {
  const key = Buffer.from(E2E_ENV.ENCRYPTION_KEY, "base64");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}
async function sql(text: string, params: unknown[] = []) {
  const conn = await db();
  try {
    return (await conn.query(text, params))[0];
  } finally {
    await conn.end();
  }
}
async function as(context: BrowserContext, who: "E2E_MGR" | "E2E_STAFF", theme: "light" | "dark" = "light") {
  await context.clearCookies();
  // This spec opens many pages; start each test with an empty 30-a-minute budget (as the analytics specs do),
  // so it never depends on what other Dealer 360 specs did with the same person just before.
  await sql("DELETE FROM rate_limit_hits WHERE bucket = CONCAT('dealer360:', (SELECT id FROM users WHERE login_id = ?))", [who]);
  await context.addCookies([await sessionCookie(who), { name: "ars_theme", value: theme, domain: "localhost", path: "/" }]);
}
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(SHOTS, name), fullPage: true });
}
async function axe(page: Page) {
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  const result = await new AxeBuilder({ page }).include("main").withTags(AXE_TAGS).analyze();
  expect(result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`)).toEqual([]);
}
async function nothingSecret(page: Page) {
  const text = await page.locator("main").innerText();
  for (const word of NEVER_TEXT) expect(text, word).not.toContain(word);
}
async function soqls(): Promise<string[]> {
  return (await (await fetch(`${MOCK}/soqls`)).json()) as string[];
}

test.beforeAll(async () => {
  await sql("INSERT IGNORE INTO ai_salesforce_connection (id) VALUES (1)");
  await sql("UPDATE ai_salesforce_connection SET status = 'CONNECTED', instance_url = ?, access_token_enc = ?, connected_user_name = 'demo@example.test' WHERE id = 1", [MOCK, encrypt("e2e-fake-access-token")]);
  await sql("UPDATE users SET salesforce_scope = 'ALL' WHERE login_id IN ('E2E_MGR', 'E2E_STAFF')");
});
test.afterAll(async () => {
  await sql("UPDATE users SET salesforce_scope = 'NONE' WHERE login_id IN ('E2E_MGR', 'E2E_STAFF')");
  await sql("UPDATE ai_salesforce_connection SET status = 'DISCONNECTED', instance_url = NULL, access_token_enc = NULL, connected_user_name = NULL WHERE id = 1");
});

test("the account selector: Self by default, searchable sub-accounts, All; kept in the address and in every tab link", async ({ page, context }) => {
  await as(context, "E2E_MGR");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/users/dealer-360/${DEALER}?view=site-leads`);
  const select = page.getByTestId("dealer360-account-select");
  await expect(select).toHaveValue("self");
  await expect(page.getByTestId("dealer360-account-hint")).toContainText("Every figure on every tab is for this choice.");
  await expect(page.getByTestId("d360-lead-kpi-count")).toContainText("6");
  // 29 sub-accounts: the search narrows the list (the native select stays keyboard friendly).
  await expect(select.locator("optgroup option")).toHaveCount(29);
  await page.getByTestId("dealer360-account-search").fill("Dealer 03");
  await expect(select.locator("optgroup option")).toHaveCount(1);
  await expect(select.locator("optgroup option")).toHaveText("Demo Dealer 03 · CN3");
  await select.selectOption(accountId(3));
  await expect(page).toHaveURL(new RegExp(`sub=${accountId(3)}`));
  await expect(page.getByTestId("d360-lead-kpi-count")).toContainText("6");
  await expect(page.getByTestId("d360-leads-table")).toContainText("Demo Dealer 03");
  await expect(page.getByTestId("d360-leads-table")).not.toContainText("Demo Dealer 01");
  // Every tab link keeps the choice.
  for (const name of ["Overview", "Yearly Performance", "Secondary Orders", "All Details"]) await expect(views(page).getByRole("link", { name })).toHaveAttribute("href", new RegExp(`sub=${accountId(3)}`));
  await views(page).getByRole("link", { name: "Overview" }).click();
  await expect(page.getByTestId("kpi-eligible")).toContainText("Demo Dealer 03"); // the sub-account's own Eligible Limit
  // All: the account and every sub-account, each record once (36 leads = 6 dealers × 6).
  await page.getByTestId("dealer360-account-search").fill("");
  await page.getByTestId("dealer360-account-select").selectOption("all");
  await expect(page).toHaveURL(/sub=all/);
  await expect(page.getByTestId("kpi-eligible")).toContainText("Added up over 30 accounts");
  await views(page).getByRole("link", { name: "Site Leads" }).click();
  await expect(page.getByTestId("d360-lead-kpi-count")).toContainText("36");
  await expect(page.getByTestId("d360-leads-pager-summary")).toHaveText("Page 1 of 2 · 36 site leads");
  await page.getByTestId("d360-leads-pager-next").click();
  await expect(page).toHaveURL(/p=2/);
  await expect(page.getByTestId("d360-leads-table-row")).toHaveCount(11);
  // One IN list for the selected accounts, WITH USER_MODE; never a contact person's details.
  const leadQueries = (await soqls()).filter((soql) => soql.includes("FROM Site_Lead__c") && !soql.includes("calYear"));
  expect(leadQueries.length).toBeGreaterThan(0);
  for (const soql of leadQueries) {
    expect(soql).toContain("WITH USER_MODE");
    expect(soql).not.toContain("Contact_Person");
  }
  expect(leadQueries.some((soql) => soql.includes(`Dealer__c IN ('${DEALER}', '${accountId(2)}'`) && soql.includes(`'${accountId(30)}')`))).toBe(true);
});

test("Site Leads: tiles, site-status distribution (real values), filters and search; a site lead's detail with quantities, orders, visits and timeline", async ({ page, context }) => {
  await as(context, "E2E_MGR");
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/users/dealer-360/${DEALER}?view=site-leads`);
  await expect(page.getByTestId("d360-lead-kpis").locator("> *")).toHaveCount(6);
  await expect(page.getByTestId("d360-lead-kpi-closed")).toContainText("2"); // Site Completed + Site Lost
  await expect(page.getByTestId("d360-lead-kpi-active")).toContainText("4");
  const statuses = page.getByTestId("d360-site-status-list").getByTestId("d360-site-status-list-item");
  const shown = await statuses.allInnerTexts();
  for (const text of shown) expect(text).toMatch(/^(In Progress|Order Created|Order Completed|Site Completed|Site Lost)/);
  // Executives by name in the filter, never a code.
  await expect(page.getByTestId("d360-lead-filters-exec").locator("option")).toContainText(["Any executive", "Sample Executive"]);
  await page.getByTestId("d360-site-status-list").getByRole("link", { name: "Site Lost" }).click();
  await expect(page).toHaveURL(/sstatus=Site\+Lost|sstatus=Site%20Lost/);
  await expect(page.getByTestId("d360-leads-table-row")).toHaveCount(1);
  // Search by number.
  await page.goto(`/users/dealer-360/${DEALER}?view=site-leads&q=SL-DEMO-13`);
  await expect(page.getByTestId("d360-leads-table-row")).toHaveCount(1);
  await expect(page.getByTestId("d360-lead-filters-q")).toHaveValue("SL-DEMO-13");
  await nothingSecret(page);
  await axe(page);
  await page.goto(`/users/dealer-360/${DEALER}?view=site-leads`);
  await shot(page, "1-site-leads-light.png");

  // The detail.
  await page.getByTestId("d360-lead-link").filter({ hasText: "SL-DEMO-13" }).click();
  await expect(page).toHaveURL(new RegExp(`lead=${leadId(1, 3)}`));
  await expect(page.getByTestId("d360-lead-title")).toContainText("SL-DEMO-13");
  await expect(page.getByTestId("d360-lead-quantities").locator("> *")).toHaveCount(5);
  await expect(page.getByTestId("d360-lead-q-required")).toContainText("75 MT");
  await expect(page.getByTestId("d360-lead-q-approved")).toContainText("not in Salesforce");
  await expect(page.getByTestId("d360-lead-orders").getByTestId("d360-orders-table-row")).toHaveCount(2);
  await expect(page.getByTestId("d360-lead-visits-table-row")).toHaveCount(1);
  const timeline = page.getByTestId("d360-lead-timeline");
  await expect(timeline).toContainText("Salesforce field history");
  await expect(timeline).toContainText("Site created");
  await expect(timeline).toContainText("Site: Status changed");
  await expect(timeline).not.toContainText("Executive changed"); // a raw-id change is never shown
  await expect(page.getByTestId("d360-record-salesforce")).toHaveAttribute("href", new RegExp(`/lightning/r/Site_Lead__c/${leadId(1, 3)}/view$`));
  await nothingSecret(page);
  await axe(page);
  await shot(page, "2-site-lead-detail-light.png");
  await page.getByTestId("d360-lead-back").click();
  await expect(page.getByTestId("d360-leads")).toBeVisible();
});

test("Secondary Orders: lifecycle tiles, status filter, drill-down to an order and on to its site lead", async ({ page, context }) => {
  await as(context, "E2E_MGR");
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/users/dealer-360/${DEALER}?view=secondary-orders`);
  await expect(page.getByTestId("d360-order-kpis").locator("> *")).toHaveCount(6);
  await expect(page.getByTestId("d360-order-kpi-count")).toContainText("drafts and cancelled left out");
  await expect(page.getByTestId("d360-order-kpi-approved")).toContainText("not in Salesforce");
  const status = page.getByTestId("d360-order-status-list").getByTestId("d360-order-status-list-item");
  await expect(status.first()).toContainText(/New|Awaiting Dealer Approval|Dealer Approved/);
  await expect(page.getByTestId("d360-orders-table").locator("thead th")).toContainText(["Secondary order", "Site lead", "Status", "Required (MT)", "Converted (MT)", "Approved (MT)", "Pending (MT)"]);
  // Filter by status through the form (Apply).
  await page.getByTestId("d360-order-filters-status").selectOption("Dealer Rejected");
  await page.getByTestId("d360-order-filters-apply").click();
  await expect(page).toHaveURL(/status=Dealer\+Rejected/);
  const rows = page.getByTestId("d360-orders-table-row");
  await expect(rows).not.toHaveCount(0);
  for (const text of await rows.allInnerTexts()) expect(text).toContain("Dealer Rejected");
  await axe(page);
  await shot(page, "3-secondary-orders-light.png");
  // Drill down.
  await page.getByTestId("d360-order-link").first().click();
  await expect(page).toHaveURL(/order=/);
  await expect(page.getByTestId("d360-order-title")).toContainText("Dealer Rejected");
  await expect(page.getByTestId("d360-order-q-converted")).toContainText("not in Salesforce"); // converted by
  await expect(page.getByTestId("d360-order-fields")).toContainText("Stock not available");
  await expect(page.getByTestId("d360-order-timeline")).toContainText("Secondary order created");
  await nothingSecret(page);
  await page.getByTestId("d360-order-site").click();
  await expect(page).toHaveURL(/view=site-leads.*lead=/);
  await expect(page.getByTestId("d360-lead-title")).toContainText("SL-DEMO-1");
  // A site lead's "Open in Secondary Orders" filters the list to it.
  await page.getByTestId("d360-lead-orders-all").click();
  await expect(page.getByTestId("d360-orders-site")).toContainText("SL-DEMO-1");
  await expect(page.getByTestId("d360-orders-table-row")).toHaveCount(2);
});

test("Executive Performance: one row per executive, by name, with leads, orders, quantities, conversion and visits", async ({ page, context }) => {
  await as(context, "E2E_STAFF");
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/users/dealer-360/${DEALER}?view=executives&fy=all`);
  const table = page.getByTestId("d360-executives-table");
  await expect(table.locator("thead th")).toHaveText(["Executive", "Site leads", "Converted leads", "Active sites", "Closed sites", "Secondary orders", "Required (MT)", "Approved (MT)", "Converted (MT)", "Pending (MT)", "Conversion", "Visits"]);
  await expect(table.getByTestId("d360-executives-table-row")).toHaveCount(3);
  await expect(table).toContainText("Sample Executive");
  await expect(table).toContainText("Demo Field Executive");
  await expect(table).toContainText("(BD Executive)"); // the designation, in words
  const visits = (await soqls()).filter((soql) => soql.includes("FROM Visit__c") && soql.includes("GROUP BY"));
  expect(visits.some((soql) => soql.includes(`Site__r.Dealer__c IN ('${DEALER}')`))).toBe(true);
  await nothingSecret(page);
  await axe(page);
  await shot(page, "4-executives-light.png");
});

test("dark and a phone: every new tab readable, nothing sideways, axe passes", async ({ page, context }) => {
  await as(context, "E2E_STAFF", "dark");
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [view, file] of [["site-leads", "5-site-leads-dark.png"], ["secondary-orders", "6-secondary-orders-dark.png"], ["executives", "7-executives-dark.png"]] as const) {
    await page.goto(`/users/dealer-360/${DEALER}?view=${view}`);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.getByTestId(`dealer360-view-${view}`)).toBeVisible();
    await axe(page);
    await shot(page, file);
  }
  await page.setViewportSize({ width: 375, height: 812 });
  for (const [view, file] of [["site-leads", "8-site-leads-phone.png"], ["secondary-orders", "9-secondary-orders-phone.png"]] as const) {
    await page.goto(`/users/dealer-360/${DEALER}?view=${view}`);
    await expect(page.getByTestId(`dealer360-view-${view}`)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await axe(page);
    await shot(page, file);
  }
  await as(context, "E2E_STAFF", "light");
  await page.goto(`/users/dealer-360/${DEALER}?view=site-leads&lead=${leadId(1, 4)}`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await axe(page);
  await shot(page, "10-site-lead-detail-phone.png");
});

test("a dealer with no site leads or orders: plain empty states, never an error; another dealer's lead is not found", async ({ page, context }) => {
  await as(context, "E2E_STAFF");
  await page.goto(`/users/dealer-360/${accountId(8)}?view=site-leads`);
  await expect(page.getByTestId("d360-leads-empty")).toHaveText("No site leads for these filters.");
  await page.goto(`/users/dealer-360/${accountId(8)}?view=secondary-orders`);
  await expect(page.getByTestId("d360-orders-empty")).toHaveText("No secondary orders for these filters.");
  await page.goto(`/users/dealer-360/${accountId(8)}?view=executives`);
  await expect(page.getByTestId("d360-executives-empty")).toBeVisible();
  // Dealer 2's site lead opened under dealer 8 (no relation): not found.
  await page.goto(`/users/dealer-360/${accountId(8)}?view=site-leads&lead=${leadId(2, 1)}`);
  await expect(page.getByTestId("d360-lead-notice")).toHaveAttribute("data-status", "NOT_FOUND");
});

test("Salesforce never received a write, nor a query naming KYC, a password, a session or a contact person's details", async () => {
  const sent = await soqls();
  expect(sent.some((soql) => soql.includes("FROM Secondary_Order__c"))).toBe(true);
  for (const soql of sent) {
    expect(soql.startsWith("SELECT")).toBe(true);
    for (const name of ["Aadhar_Number__c", "PAN_Number__c", "Party_Bank", "Bank_IFSC_Code__c", "Password__c", "Session_ID__c", "Contact_Person_Name__c", "Contact_Person_Mobile__c"]) expect(soql).not.toContain(name);
  }
});
