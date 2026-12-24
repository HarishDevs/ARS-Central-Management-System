import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { db, sessionCookie } from "./db";
import { E2E_ENV } from "../../playwright.config";
import { accountId, MOCK_SALESFORCE_PORT } from "./mock-salesforce";

// v1.122.0 (D-720..D-727; owner's mockup, 23 Dec 2026): Dealer 360's account
// page as an analysis Overview, through the real pages against the local
// Salesforce stand-in (made-up dealers, invoices and history only):
//  - header card, six KPI tiles (Target Achievement = Actual ÷ Target),
//    Dealer Performance chart (legend, crosshair tooltip, keyboard, table),
//    Credit & Order Position, Account Profile, Business Potential, Assigned
//    Team, Location & Address (OpenStreetMap only with coordinates; the CSP
//    lets the frame load), Contact, Recent Activity (field history, never a
//    KYC change); "All details" keeps every v1.120.0 section;
//  - no KYC anywhere; light, dark and phone pass axe; tiles two to a row and
//    cards one column on a phone, two on a tablet; no sideways scroll.
// E2E_HOD (scope All here) is used, not the v1.120.0 spec's E2E_MGR, so the two
// specs don't share one person's 30-a-minute Salesforce budget.
// OpenStreetMap is stood in for (no outside call) unless screenshots are being
// taken (V1122_SHOTS), when the real map is drawn for the made-up coordinates.
test.describe.configure({ mode: "serial" });
const SHOTS = process.env.V1122_SHOTS ?? "";
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const MOCK = `http://127.0.0.1:${MOCK_SALESFORCE_PORT}`;
const KYC_TEXT = ["Aadhar", "Aadhaar", "PAN Number", "Party Bank", "Bank IFSC", "Bank MICR", "IFSC", "MICR", "Customer KYC", "Fake Kyc Bank", "FAKEK0000Y", "FAKEK1111Y", "FAKE0000000", "Password"];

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
}
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  // The map frame loads lazily: bring it into view once, then the whole page.
  const map = page.getByTestId("dealer360-map");
  if (await map.count()) {
    await map.scrollIntoViewIfNeeded();
    await page.waitForTimeout(2500);
    await page.evaluate(() => window.scrollTo(0, 0));
  }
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
async function standInForMap(page: Page) {
  if (SHOTS) return;
  await page.route("https://www.openstreetmap.org/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>map</title><p>map stand-in</p>" }));
}
const box = async (page: Page, testid: string) => (await page.getByTestId(testid).boundingBox())!;

test.beforeAll(async () => {
  await sql("INSERT IGNORE INTO ai_salesforce_connection (id) VALUES (1)");
  await sql("UPDATE ai_salesforce_connection SET status = 'CONNECTED', instance_url = ?, access_token_enc = ?, connected_user_name = 'demo@example.test' WHERE id = 1", [MOCK, encrypt("e2e-fake-access-token")]);
  await sql("UPDATE users SET salesforce_scope = 'ALL' WHERE login_id = 'E2E_HOD'");
  await fetch(`${MOCK}/soqls/reset`, { method: "POST" });
});
test.afterAll(async () => {
  await sql("UPDATE users SET salesforce_scope = 'NONE' WHERE login_id = 'E2E_HOD'");
  await sql("UPDATE ai_salesforce_connection SET status = 'DISCONNECTED', instance_url = NULL, access_token_enc = NULL, connected_user_name = NULL WHERE id = 1");
});

// v1.126.0 (D-755..D-758; intentional changes, noted in the work log): the KPI
// tiles are Target (Dealer Targets) / Actual (invoices mapped to a target) in
// MT; the chart is Target vs Actual by month with last year's Actual; Account
// Profile is gone; Assigned Team shows names (no employee code); Contact,
// Recent Activity and every field section are on the All Details tab.
test("the Overview: header, KPI tiles, chart with legend, tooltip and table, the cards, map; All Details: contact, activity, sections; no KYC (light, axe)", async ({ page, context }) => {
  await as(context, "E2E_HOD");
  await standInForMap(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/users/dealer-360/${accountId(5)}`);
  await expect(page).toHaveTitle(/^Demo Dealer 05 · Dealer 360 · /);
  await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toContainText("Dealer 360");
  // v1.123.0 (D-728, supersedes D-720's "no tab bar"): the Overview is the first view, and the current one (v1.126.0: of seven).
  await expect(page.getByRole("navigation", { name: "Dealer 360 views" }).getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");

  const header = page.getByTestId("dealer360-header");
  await expect(header.getByRole("heading", { level: 1 })).toHaveText("Demo Dealer 05");
  await expect(header).toContainText("Active");
  await expect(header).toContainText("Platinum"); // the customer category (5 % 3 = 2)
  await expect(page.getByTestId("dealer360-header-meta")).toContainText("Customer Code: DEMO1005");
  await expect(page.getByTestId("dealer360-header-meta").getByRole("link", { name: "Demo Dealer 01" })).toHaveAttribute("href", `/users/dealer-360/${accountId(1)}`);
  await expect(page.getByTestId("dealer360-header-contact").getByRole("link", { name: "dealer5@example.test" })).toHaveAttribute("href", "mailto:dealer5@example.test");
  await expect(page.getByTestId("open-in-salesforce")).toBeVisible();
  // No New Order / New Visit / Actions (read-only).
  for (const name of ["New Order", "New Visit", "Actions"]) await expect(page.getByRole("button", { name })).toHaveCount(0);

  // KPI tiles: quantities in MT from Dealer Targets and invoices (made-up sums), the money from the Account.
  const kpis = page.getByTestId("dealer360-kpis");
  await expect(kpis.locator("> *")).toHaveCount(6);
  await expect(page.getByTestId("kpi-target")).toContainText(/\d MT/);
  await expect(page.getByTestId("kpi-target")).toContainText("Dealer Targets");
  await expect(page.getByTestId("kpi-actual")).toContainText(/\d MT/);
  await expect(page.getByTestId("kpi-achievement")).toContainText(/\d%/);
  await expect(page.getByTestId("kpi-achievement-note")).toHaveText("Actual ÷ Target");
  await expect(page.getByTestId("kpi-avg-note")).toContainText(/whole month|No whole month/);
  await expect(page.getByTestId("kpi-eligible")).toContainText("₹18,00,000");
  await expect(page.getByTestId("kpi-ledger")).toContainText("₹1,25,000");

  // Dealer Performance: Target vs Actual by month (quantity), last year's Actual as a dashed line.
  const perf = page.getByTestId("dealer360-performance");
  await expect(perf).toContainText("quantity (MT)");
  const legend = perf.getByTestId("d360-chart-legend");
  await expect(legend).toContainText("Target");
  await expect(legend).toContainText(/Actual, FY \d{4}-\d{2}/);
  await expect(perf.getByTestId("d360-chart-category")).toHaveText(["Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec", "Jan", "Feb", "Mar"]);
  const chart = page.getByTestId("dealer360-chart").locator("svg[role=img]");
  await chart.focus();
  await page.keyboard.press("End");
  await expect(perf.getByTestId("d360-chart-tooltip")).toContainText("Mar");
  await page.keyboard.press("Home");
  await expect(perf.getByTestId("d360-chart-tooltip")).toContainText("Apr");
  await expect(perf.getByTestId("d360-chart-tooltip")).toContainText("Target");
  // Table view.
  await perf.getByTestId("d360-chart-table-toggle").click();
  await expect(perf.getByTestId("d360-chart-table").locator("tbody tr")).toHaveCount(12);
  await expect(perf.getByTestId("d360-chart-table-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(perf).toContainText("Previous Year Avg Monthly Sales");
  await expect(perf).toContainText("Current Month SSS");
  await expect(page.getByTestId("dealer360-growth")).toContainText("%");
  await expect(page.getByTestId("dealer360-growth")).toHaveAttribute("data-direction", /up|down|flat/);
  await expect(perf).not.toContainText("₹"); // quantity only

  // The cards.
  await expect(page.getByTestId("dealer360-credit")).toContainText("Credit Limit");
  await expect(page.getByTestId("dealer360-credit-used")).toContainText("5%");
  await expect(page.getByTestId("dealer360-profile")).toHaveCount(0); // Account Profile removed (owner)
  await expect(page.getByTestId("dealer360-business")).toContainText("60%");
  const team = page.getByTestId("dealer360-team");
  await expect(page.getByTestId("dealer360-assigned-sales")).toContainText("Assigned Sales Executive");
  await expect(page.getByTestId("dealer360-assigned-sales").getByRole("link", { name: /Sample Executive/ })).toHaveAttribute("href", /\/lightning\/r\/Employee__c\/a0E000000000001\/view$/);
  await expect(page.getByTestId("dealer360-assigned-mde")).toContainText("Assigned MDE/BD");
  await expect(page.getByTestId("dealer360-assigned-mde").getByRole("link", { name: /Sample MDE/ })).toHaveAttribute("href", /\/lightning\/r\/Employee__c\/a0E000000000002\/view$/);
  await expect(team).not.toContainText("EMP-DEMO"); // never the employee code
  await expect(page.getByTestId("dealer360-contact")).toHaveCount(0); // moved to All Details
  await expect(page.getByTestId("dealer360-activity")).toHaveCount(0);

  // Map: OpenStreetMap with a marker; the CSP lets it load; Google Maps link.
  const map = page.getByTestId("dealer360-map");
  await expect(map).toHaveAttribute("src", /^https:\/\/www\.openstreetmap\.org\/export\/embed\.html\?.*marker=12\.900000%2C77\.500000/);
  await expect(map).toHaveAttribute("loading", "lazy");
  if (!SHOTS) await expect(page.frameLocator('[data-testid="dealer360-map"]').getByText("map stand-in")).toBeVisible();
  await expect(page.getByTestId("dealer360-google-maps")).toHaveAttribute("href", "https://www.google.com/maps/search/?api=1&query=12.900000%2C77.500000");
  await expect(page.getByTestId("dealer360-location")).toContainText("OpenStreetMap");

  await noKycOnPage(page);
  await axe(page);
  await perf.getByTestId("d360-chart-table-toggle").click(); // the table folded again for the picture
  await shot(page, "dealer360-overview-desktop-light.png");

  // All Details: Contact and Recent Activity (moved from the Overview), then every field section (open).
  await page.getByRole("navigation", { name: "Dealer 360 views" }).getByRole("link", { name: "All Details" }).click();
  await expect(page).toHaveURL(/view=details/);
  // Read Salesforce now (another spec may have left this tab in the 3-minute copy), so this spec sees the history query itself.
  await page.getByTestId("dealer360-refresh").click();
  // REFRESHED, or COOLDOWN when the tab itself was read from Salesforce in the last 5 s (either way, read in this spec).
  await expect(page.getByTestId("dealer360-refresh-outcome")).toHaveAttribute("data-status", /REFRESHED|COOLDOWN/);
  await expect(page).toHaveURL(/view=details/);
  const contact = page.getByTestId("dealer360-contact");
  await expect(contact.getByRole("link", { name: "dealer5@example.test" })).toHaveAttribute("href", "mailto:dealer5@example.test");
  await expect(contact.getByRole("link", { name: /\+91/ })).toHaveAttribute("href", /^tel:\+91/);
  // Recent Activity: field history, the KYC change never shown.
  const activity = page.getByTestId("dealer360-activity");
  await expect(activity).toContainText("Salesforce field history");
  await expect(activity).toContainText("Ledger Balance changed");
  await expect(activity).toContainText("Status changed");
  await expect(activity).toContainText("Account created in Salesforce");

  // Every v1.120.0 section is still there, open on this tab; the executives by name, never the code.
  const all = page.getByTestId("dealer360-all-details");
  await expect(all).toHaveAttribute("open", "");
  await expect(page.getByTestId("dealer360-sections").locator("summary h2")).toHaveCount(11);
  await expect(page.getByTestId("dealer360-sections")).toContainText("Assigned Sales Executive");
  await expect(page.getByTestId("dealer360-sections")).toContainText("Sample Executive");
  await expect(page.getByTestId("dealer360-sections")).not.toContainText("EMP-DEMO");
  await noKycOnPage(page);
  await axe(page);
});

test("a dealer with no saved location shows no map", async ({ page, context }) => {
  await as(context, "E2E_HOD");
  await page.goto(`/users/dealer-360/${accountId(6)}`);
  await expect(page.getByTestId("dealer360-overview")).toBeVisible();
  await expect(page.getByTestId("dealer360-map")).toHaveCount(0);
  await expect(page.getByTestId("dealer360-google-maps")).toHaveCount(0);
  await expect(page.getByTestId("dealer360-no-map")).toContainText("No location saved");
});

test("dark desktop, tablet and phone: axe, columns, tiles two to a row, no sideways scroll", async ({ page, context }) => {
  await as(context, "E2E_HOD", "dark");
  await standInForMap(page);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/users/dealer-360/${accountId(5)}`);
  await expect(page.getByTestId("dealer360-chart")).toBeVisible();
  // A wide desktop (1920): six tiles in one row; Performance and Credit side by side.
  const [t1, t6] = [await box(page, "kpi-target"), await box(page, "kpi-ledger")];
  expect(Math.abs(t1.y - t6.y)).toBeLessThanOrEqual(1);
  for (const id of ["kpi-eligible", "kpi-ledger"]) {
    const value = page.getByTestId(id).locator("p.text-stat");
    const lines = await value.evaluate((node) => node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight));
    expect(lines, id).toBeLessThan(1.5);
  }
  const [perf, credit] = [await box(page, "dealer360-performance"), await box(page, "dealer360-credit")];
  expect(Math.abs(perf.y - credit.y)).toBeLessThanOrEqual(1);
  expect(credit.x).toBeGreaterThan(perf.x);
  await axe(page);
  await shot(page, "dealer360-overview-desktop-dark.png");
  // A laptop (1280): tiles three to a row, so no figure breaks.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/users/dealer-360/${accountId(5)}`);
  const [l1, l3, l4] = [await box(page, "kpi-target"), await box(page, "kpi-achievement"), await box(page, "kpi-avg")];
  expect(Math.abs(l1.y - l3.y)).toBeLessThanOrEqual(1);
  expect(l4.y).toBeGreaterThan(l1.y);
  // No figure wraps at either width: each tile value is one line.
  for (const id of ["kpi-eligible", "kpi-ledger", "kpi-achievement"]) {
    const value = page.getByTestId(id).locator("p.text-stat");
    const height = await value.evaluate((node) => node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight));
    expect(height, id).toBeLessThan(1.5);
  }

  // Tablet: cards two to a row.
  await page.setViewportSize({ width: 820, height: 1100 });
  await page.goto(`/users/dealer-360/${accountId(5)}`);
  const [credit2, profile2] = [await box(page, "dealer360-credit"), await box(page, "dealer360-business")];
  expect(Math.abs(credit2.y - profile2.y)).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

  // Phone: tiles two to a row, cards one column, nothing sideways.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`/users/dealer-360/${accountId(5)}`);
  const [a, b, c] = [await box(page, "kpi-target"), await box(page, "kpi-actual"), await box(page, "kpi-achievement")];
  expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(1);
  expect(c.y).toBeGreaterThan(a.y);
  const [credit3, profile3] = [await box(page, "dealer360-credit"), await box(page, "dealer360-business")];
  expect(profile3.y).toBeGreaterThan(credit3.y);
  expect(Math.abs(profile3.x - credit3.x)).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await noKycOnPage(page);
  await axe(page);
  await shot(page, "dealer360-overview-phone-dark.png");
});

test("Salesforce never received a query naming a KYC field (account, targets, invoices, history)", async () => {
  const soqls = (await (await fetch(`${MOCK}/soqls`)).json()) as string[];
  expect(soqls.some((soql) => soql.includes("FROM Invoice__c"))).toBe(true);
  expect(soqls.some((soql) => soql.includes("FROM AccountHistory"))).toBe(true);
  for (const soql of soqls) for (const name of ["Aadhar_Number__c", "PAN_Number__c", "Party_Bank_Name__c", "Party_Bank_Account_Number__c", "Bank_IFSC_Code__c", "Bank_MICR_Number__c", "Password__c", "PAN_No__c", "VAN_Number__c"]) expect(soql).not.toContain(name);
});
