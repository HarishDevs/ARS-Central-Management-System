import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { db, sessionCookie } from "./db";
import { E2E_ENV } from "../../playwright.config";
import { accountId, MOCK_SALESFORCE_PORT } from "./mock-salesforce";

// v1.120.0 (D-707..D-713; owner 23 Dec 2026: "since we have connected CMS with
// Salesforce, can we get these data in the CMS"): Dealer 360, the Salesforce
// Accounts screen, through the real pages against the local Salesforce stand-in
// (tests/e2e/mock-salesforce.ts, made-up dealers only):
//  - NONE scope: no sidebar item, the page says no access, the API is 403;
//  - ALL: list (30 accounts, paged by 25), search, filters, the account's
//    sections, Contact (Email, Phone), Open in Salesforce; Customer KYC is
//    nowhere on the page nor in any query Salesforce received;
//  - OWN: only the person's 5 accounts; another's account is "not found";
//  - Ctrl K finds it; light and dark pass axe; a phone shows one column with no sideways scroll.
//  v1.126.0 (D-757, intentional, noted in the work log): the list's last column is "Assigned Sales Executive" (a name); the sections live on the All Details tab, open.
// Screenshots go to V1120_SHOTS when set.
test.describe.configure({ mode: "serial" });
const SHOTS = process.env.V1120_SHOTS ?? "";
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const MOCK = `http://127.0.0.1:${MOCK_SALESFORCE_PORT}`;
const KYC_TEXT = ["Aadhar", "Aadhaar", "PAN Number", "Party Bank", "Bank IFSC", "Bank MICR", "IFSC", "MICR", "Customer KYC", "Fake Kyc Bank", "FAKEK0000Y", "FAKE0000000", "Password"];
const KYC_FIELDS = ["Aadhar_Number__c", "PAN_Number__c", "Party_Bank_Name__c", "Party_Bank_Account_Number__c", "Bank_IFSC_Code__c", "Bank_MICR_Number__c", "Password__c"];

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
async function as(context: BrowserContext, login: string, theme: "light" | "dark" = "light") {
  // CI-SHARD-1: each test starts with a fresh Dealer 360 allowance (30 Salesforce reads a minute a
  // person): a retry of this serial file re-reads within the minute and got "Too many requests".
  await sql("DELETE FROM rate_limit_hits WHERE bucket = CONCAT('dealer360:', (SELECT id FROM users WHERE login_id = ?))", [login]);
  await context.clearCookies();
  await context.addCookies([await sessionCookie(login), { name: "ars_theme", value: theme, domain: "localhost", path: "/" }]);
  // v1.122.0 (D-723): the Overview's OpenStreetMap frame is stood in for (no outside call from the tests).
  await context.route("https://www.openstreetmap.org/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>map</title><p>map stand-in</p>" }));
}
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name), fullPage: true });
}
async function axe(page: Page) {
  // CI-SHARD-1: scan from the top of the page. Wherever a click left the page scrolled, a control
  // could sit half under the sticky top bar and view tabs, and axe's target-size counts only the
  // strip still showing (CI run 51380770065: the "All details" summary, 11 px under the tabs).
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  const result = await new AxeBuilder({ page }).include("main").exclude('[data-testid="dealer360-map"]').withTags(AXE_TAGS).analyze();
  expect(result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`)).toEqual([]);
}
async function noKycOnPage(page: Page) {
  const text = await page.locator("main").innerText();
  for (const word of KYC_TEXT) expect(text, word).not.toContain(word);
}

test.beforeAll(async () => {
  await sql("INSERT IGNORE INTO ai_salesforce_connection (id) VALUES (1)");
  await sql("UPDATE ai_salesforce_connection SET status = 'CONNECTED', instance_url = ?, access_token_enc = ?, connected_user_name = 'demo@example.test' WHERE id = 1", [MOCK, encrypt("e2e-fake-access-token")]);
  await sql("UPDATE users SET salesforce_scope = 'ALL' WHERE login_id = 'E2E_MGR'");
  await sql("UPDATE users SET salesforce_scope = 'OWN' WHERE login_id = 'E2E_REQ'");
  await sql("UPDATE users SET salesforce_scope = 'NONE' WHERE login_id = 'E2E_STAFF'");
  await fetch(`${MOCK}/soqls/reset`, { method: "POST" });
});

test.afterAll(async () => {
  await sql("UPDATE users SET salesforce_scope = 'NONE' WHERE login_id IN ('E2E_MGR', 'E2E_REQ', 'E2E_STAFF')");
  await sql("UPDATE ai_salesforce_connection SET status = 'DISCONNECTED', instance_url = NULL, access_token_enc = NULL, connected_user_name = NULL WHERE id = 1");
});

test("no Salesforce access: no Dealer 360 in the sidebar, the page says so, the API is 403", async ({ page, context }) => {
  await as(context, "E2E_STAFF");
  await page.goto("/users");
  await expect(page.getByTestId("sidebar-scroll").getByRole("link", { name: "Dealer 360" })).toHaveCount(0);
  await page.goto("/users/dealer-360");
  await expect(page.getByTestId("no-access")).toContainText("Salesforce access isn't set up for you");
  expect((await page.request.get("/api/dealer-360/accounts")).status()).toBe(403);
  expect((await page.request.get(`/api/dealer-360/accounts/${accountId(1)}`)).status()).toBe(403);
});

test("all accounts: the list pages, searches and filters; an account shows its sections without KYC (light, axe)", async ({ page, context }) => {
  await as(context, "E2E_MGR");
  await page.goto("/users");
  await page.getByTestId("sidebar-scroll").getByRole("link", { name: "Dealer 360" }).click();
  await expect(page).toHaveURL(/\/users\/dealer-360$/);
  await expect(page).toHaveTitle(/^Dealer 360 · /);
  await expect(page.getByRole("heading", { name: "Dealer 360", level: 1 })).toBeVisible();
  await expect(page.getByTestId("dealer360-count")).toHaveText("30 accounts");
  const table = page.getByTestId("dealer360-table");
  await expect(table.getByRole("columnheader")).toHaveText(["Account Name", "Customer Code", "Customer category", "Region", "City", "Status", "Assigned Sales Executive"]); // v1.126.0 (D-757, intentional): the executive by name
  await expect(table.locator("tbody tr")).toHaveCount(25);
  await axe(page);
  await shot(page, "dealer360-list-light.png");
  await page.getByRole("link", { name: "Older →" }).click();
  await expect(page).toHaveURL(/page=2/);
  await expect(table.locator("tbody tr")).toHaveCount(5);
  // Search by customer code, then filter by region.
  await page.getByLabel("Search", { exact: true }).fill("DEMO1007");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByTestId("dealer360-count")).toHaveText("1 account");
  await expect(table.getByRole("link", { name: "Demo Dealer 07" })).toBeVisible();
  await page.getByTestId("dealer360-filters").getByRole("link", { name: "Clear" }).click();
  await page.getByLabel("Region", { exact: true }).selectOption("South");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/region=South/);
  await expect(page.getByTestId("dealer360-count")).toHaveText("8 accounts");
  await page.getByLabel("Search", { exact: true }).fill("Demo Town");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByTestId("dealer360-count")).toHaveText("8 accounts");
  // The account.
  await table.getByRole("link", { name: "Demo Dealer 05" }).click();
  await expect(page).toHaveURL(new RegExp(`/users/dealer-360/${accountId(5)}$`));
  await expect(page).toHaveTitle(/^Demo Dealer 05 · Dealer 360 · /);
  await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toContainText("Dealer 360");
  // v1.122.0 (D-720): the sections sit under "All details". v1.126.0 (D-757, intentional): on the All Details tab, open.
  await page.getByRole("navigation", { name: "Dealer 360 views" }).getByRole("link", { name: "All Details" }).click();
  await expect(page).toHaveURL(/view=details/);
  const sections = page.getByTestId("dealer360-sections");
  await expect(sections.locator("summary h2")).toHaveText(["Account Details", "Dealer Performance", "Business", "Geo Location", "Dealer Order Status", "Contact", "Executive Details", "Login details", "Address Information", "Delivery Address", "Consignee Details"]);
  const contact = page.getByTestId("dealer360-section-contact");
  await expect(contact.getByRole("link", { name: "dealer5@example.test" })).toHaveAttribute("href", "mailto:dealer5@example.test");
  await expect(page.getByTestId("dealer360-section-account")).toContainText("Parent Account");
  await expect(page.getByTestId("dealer360-section-account")).toContainText("Demo Dealer 01"); // a lookup shown by name
  await expect(page.getByTestId("dealer360-section-executive")).toContainText("Sample MDE");
  await expect(page.getByTestId("dealer360-section-delivery")).toContainText("—"); // empty values
  await expect(page.getByTestId("open-in-salesforce")).toHaveAttribute("href", `${MOCK}/lightning/r/Account/${accountId(5)}/view`);
  await noKycOnPage(page);
  // Sections fold away and open again.
  const perf = page.getByTestId("dealer360-section-performance");
  await perf.locator("summary").click();
  await expect(perf).not.toHaveAttribute("open", "");
  await expect(perf.getByText("Credit Limit")).toBeHidden();
  await perf.locator("summary").click();
  await expect(perf.getByText("Credit Limit")).toBeVisible();
  await axe(page);
  await shot(page, "dealer360-account-light.png");
});

test("own accounts only: 5 of 30; someone else's account is 'not found'", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  await page.goto("/users/dealer-360");
  await expect(page.getByTestId("dealer360-count")).toHaveText("5 accounts");
  await expect(page.getByText("Your accounts")).toBeVisible();
  await page.goto(`/users/dealer-360/${accountId(12)}`);
  await expect(page.getByTestId("dealer360-problem")).toContainText("Account not found");
  const api = await page.request.get(`/api/dealer-360/accounts/${accountId(12)}`);
  expect(api.status()).toBe(404);
});

test("Ctrl K finds Dealer 360", async ({ page, context }) => {
  await as(context, "E2E_MGR");
  await page.goto("/users");
  await page.keyboard.press("Control+k");
  const panel = page.getByTestId("search-panel");
  await panel.getByRole("combobox").fill("Dealer 360");
  await panel.getByRole("option", { name: /Dealer 360/ }).first().click();
  await expect(page).toHaveURL(/\/users\/dealer-360$/);
});

test("dark theme and a phone: readable, one column, no sideways scroll; axe passes", async ({ page, context }) => {
  await as(context, "E2E_MGR", "dark");
  await page.goto("/users/dealer-360");
  await expect(page.getByTestId("dealer360-table")).toBeVisible();
  await axe(page);
  await shot(page, "dealer360-list-dark.png");
  await page.goto(`/users/dealer-360/${accountId(7)}?view=details`); // v1.126.0: the All Details tab
  await expect(page.getByTestId("dealer360-section-account")).toBeVisible();
  await axe(page);
  await shot(page, "dealer360-account-dark.png");
  await page.setViewportSize({ width: 375, height: 812 });
  for (const address of ["/users/dealer-360", `/users/dealer-360/${accountId(7)}?view=details`]) {
    await page.goto(address);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  }
  // One column on a phone: the first two fields of a section sit one above the other.
  const fields = page.getByTestId("dealer360-section-account").locator("dl > div");
  const [first, second] = [(await fields.nth(0).boundingBox())!, (await fields.nth(1).boundingBox())!];
  expect(second.y).toBeGreaterThan(first.y);
  expect(Math.abs(second.x - first.x)).toBeLessThanOrEqual(1);
  await noKycOnPage(page);
  await shot(page, "dealer360-account-phone-dark.png");
  await page.goto("/users/dealer-360");
  await expect(page.getByTestId("dealer360-cards")).toBeVisible();
  await expect(page.getByTestId("dealer360-table")).toBeHidden();
  await shot(page, "dealer360-list-phone-dark.png");
  await as(context, "E2E_MGR", "light");
  await page.goto("/users/dealer-360");
  await shot(page, "dealer360-list-phone-light.png");
});

test("the tour has the Dealer 360 step for someone with Salesforce access, on its page", async ({ page, context }) => {
  test.setTimeout(120_000);
  await context.clearCookies();
  await context.addCookies([await sessionCookie("E2E_MGR", { tourDone: false })]);
  await page.goto("/users?tour=1");
  const title = "Dealer 360 (if you have Salesforce access)";
  for (let step = 0; step < 40; step += 1) {
    const card = page.getByTestId("tour");
    await expect(card).toBeVisible();
    if (await page.getByRole("dialog", { name: title }).isVisible()) break;
    await card.getByRole("button", { name: "Next" }).click();
  }
  await expect(page.getByRole("dialog", { name: title })).toBeVisible();
  await expect(page).toHaveURL(/\/users\/dealer-360$/);
  await page.keyboard.press("Escape");
});

test("general pages: privacy, terms and Help describe Dealer 360", async ({ page, context }) => {
  await page.goto("/privacy");
  await expect(page.getByRole("heading", { name: "Dealer 360 (Salesforce accounts)" })).toBeVisible();
  // v1.127.0 moved the privacy policy's date to 27 December 2026 (the terms stay at 24 December).
  await expect(page.getByText("Effective 27 December 2026")).toBeVisible();
  await page.goto("/terms");
  await expect(page.getByRole("heading", { name: "Dealer 360 (Salesforce accounts)" })).toBeVisible();
  await expect(page.getByText("Effective 24 December 2026")).toBeVisible();
  await as(context, "E2E_MGR");
  await page.goto("/users/help");
  await expect(page.getByText("Dealer 360 (Salesforce accounts)").first()).toBeVisible();
});

// v1.121.0 (D-719): Refresh skips the 3-minute copy and reads Salesforce now;
// "Last updated" always shows when the data was read; a second click within
// 5 s is answered from that copy. Screenshots of the header (fake data).
const V1121_SHOTS = process.env.E2E_SHOTS_DIR ?? "";
const soqlCount = async () => ((await (await fetch(`${MOCK}/soqls`)).json()) as string[]).length;
test("Refresh: reads Salesforce now, shows Updated just now and Last updated; a quick second click waits (list and account)", async ({ page, context }) => {
  for (const theme of ["light", "dark"] as const) {
    await as(context, "E2E_MGR", theme);
    await page.goto(`/users/dealer-360/${accountId(5)}`);
    const refresh = page.getByTestId("dealer360-refresh");
    await expect(refresh).toHaveAttribute("title", "Get the latest from Salesforce");
    await expect(page.getByTestId("dealer360-last-updated")).toContainText("Last updated");
    if (theme === "light") {
      const before = await soqlCount();
      await refresh.click();
      await expect(page.getByTestId("dealer360-refresh-outcome")).toHaveText("Updated just now · from Salesforce");
      await expect(page).not.toHaveURL(/fresh=1/);
      expect(await soqlCount()).toBeGreaterThan(before);
      await axe(page);
      // A second click straight away: answered from the copy just read, with a friendly word.
      const after = await soqlCount();
      await refresh.click();
      await expect(page.getByTestId("dealer360-refresh-outcome")).toHaveAttribute("data-status", "COOLDOWN");
      expect(await soqlCount()).toBe(after);
      await page.waitForTimeout(5_100);
      await refresh.click();
      await expect(page.getByTestId("dealer360-refresh-outcome")).toHaveAttribute("data-status", "REFRESHED");
    } else {
      await page.waitForTimeout(5_100);
      await refresh.click();
      await expect(page.getByTestId("dealer360-refresh-outcome")).toHaveText("Updated just now · from Salesforce");
    }
    if (V1121_SHOTS) await page.screenshot({ path: path.join(V1121_SHOTS, `dealer360-refresh-header-${theme}.png`) });
  }
  // The list: Refresh re-reads the rows, the count and the filter choices.
  await as(context, "E2E_MGR");
  await page.goto("/users/dealer-360");
  await expect(page.getByTestId("dealer360-last-updated")).toBeVisible();
  await page.waitForTimeout(5_100);
  const before = await soqlCount();
  await page.getByTestId("dealer360-refresh").click();
  await expect(page.getByTestId("dealer360-refresh-outcome")).toHaveText("Updated just now · from Salesforce");
  expect(await soqlCount()).toBeGreaterThanOrEqual(before + 3);
  await axe(page);
});

test("Salesforce never received a query naming a KYC field", async () => {
  const soqls = (await (await fetch(`${MOCK}/soqls`)).json()) as string[];
  expect(soqls.length).toBeGreaterThan(0);
  for (const soql of soqls) for (const name of KYC_FIELDS) expect(soql).not.toContain(name);
});
