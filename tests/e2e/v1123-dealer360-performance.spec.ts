import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { db, sessionCookie } from "./db";
import { E2E_ENV } from "../../playwright.config";
import { accountId, MOCK_SALESFORCE_PORT } from "./mock-salesforce";

// v1.123.0 (D-728..D-734; owner, 23 Dec 2026: "Dealer 360 should be like a
// dashboard … separate the 360 into Yearly Performance (Sales …), Yearly
// Performance (SSS …), Monthly Performance Sales, Monthly Performance SSS"),
// through the real pages against the local Salesforce stand-in (made-up sums):
//  - the tab bar (?view=, aria-current, keyboard), each review tab's KPI tiles,
//    chart (legend, hover + keyboard tooltip, Show as a table) and review table;
//  - the financial-year selector and the measure switch (kept in the address),
//    this month highlighted and months to come empty;
//  - Print / Save as PDF: the print stylesheet shows the review header and
//    hides the app around it;
//  - no KYC; axe in light, dark and on a phone; no sideways scroll on a phone;
//  - a dealer with no figures shows "—", never an error.
// E2E_ADMIN (scope All here) is used so this spec has its own 30-a-minute budget.
// V1123_SHOTS=<folder> saves the screenshots and a PDF of the print view.
test.describe.configure({ mode: "serial" });
const SHOTS = process.env.V1123_SHOTS ?? "";
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const MOCK = `http://127.0.0.1:${MOCK_SALESFORCE_PORT}`;
const KYC_TEXT = ["Aadhar", "Aadhaar", "PAN Number", "Party Bank", "Bank IFSC", "Bank MICR", "IFSC", "MICR", "Customer KYC", "Fake Kyc Bank", "FAKEK0000Y", "Password", "Contact_Person_Mobile"];
const DEALER = accountId(5);
const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
const CURRENT_FY = ist.getUTCMonth() + 1 >= 4 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
const MONTH_INDEX = (ist.getUTCMonth() + 1 + 8) % 12;
const fyName = (fy: number) => `FY ${fy}-${String((fy + 1) % 100).padStart(2, "0")}`;
const MONTHS = ["Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec", "Jan", "Feb", "Mar"];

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
async function as(context: BrowserContext, theme: "light" | "dark" = "light") {
  await context.clearCookies();
  await context.addCookies([await sessionCookie("E2E_ADMIN"), { name: "ars_theme", value: theme, domain: "localhost", path: "/" }]);
}
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(SHOTS, name), fullPage: true });
}
async function axe(page: Page) {
  // CI-SHARD-1: scan from the top of the page. Wherever a click left the page scrolled, a control
  // could sit half under the sticky top bar and view tabs, and axe's target-size counts only the
  // strip still showing (CI run 51380770065: the "All details" summary, 11 px under the tabs).
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  const result = await new AxeBuilder({ page }).include("main").withTags(AXE_TAGS).analyze();
  expect(result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`)).toEqual([]);
}
async function noKycOnPage(page: Page) {
  const text = await page.locator("main").innerText();
  for (const word of KYC_TEXT) expect(text, word).not.toContain(word);
}
async function soqls(): Promise<string[]> {
  return (await (await fetch(`${MOCK}/soqls`)).json()) as string[];
}
// Hover the middle of a chart's n-th category band and read the tooltip.
async function hoverCategory(page: Page, testid: string, index: number, count: number) {
  const svg = page.getByTestId(testid).locator("svg[role=img]");
  const area = (await svg.boundingBox())!;
  const plotLeft = area.x + (area.width * 52) / Math.max(area.width, 1); // ≈ the y-axis gutter
  const band = (area.x + area.width - 12 - plotLeft) / count;
  await page.mouse.move(plotLeft + band * index + band / 2, area.y + area.height / 2);
  return page.getByTestId(testid).getByTestId("d360-chart-tooltip");
}

test.beforeAll(async () => {
  await sql("INSERT IGNORE INTO ai_salesforce_connection (id) VALUES (1)");
  await sql("UPDATE ai_salesforce_connection SET status = 'CONNECTED', instance_url = ?, access_token_enc = ?, connected_user_name = 'demo@example.test' WHERE id = 1", [MOCK, encrypt("e2e-fake-access-token")]);
  await sql("UPDATE users SET salesforce_scope = 'ALL' WHERE login_id = 'E2E_ADMIN'");
  await fetch(`${MOCK}/soqls/reset`, { method: "POST" });
});
test.afterAll(async () => {
  await sql("UPDATE users SET salesforce_scope = 'NONE' WHERE login_id = 'E2E_ADMIN'");
  await sql("UPDATE ai_salesforce_connection SET status = 'DISCONNECTED', instance_url = NULL, access_token_enc = NULL, connected_user_name = NULL WHERE id = 1");
});

test("tab bar: five views, Overview first and current; a tab opens its ?view= and is marked current", async ({ page, context }) => {
  await as(context);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/users/dealer-360/${DEALER}`);
  const tabs = page.getByRole("navigation", { name: "Dealer 360 views" });
  await expect(tabs.getByRole("link")).toHaveText(["Overview", "Yearly Performance · Sales", "Yearly Performance · SSS", "Monthly Performance · Sales", "Monthly Performance · SSS"]);
  await expect(tabs.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("dealer360-kpis")).toBeVisible(); // v1.122.0's Overview is unchanged
  // Keyboard: Tab reaches the tab links; Enter opens one.
  await tabs.getByRole("link", { name: "Overview" }).focus();
  await page.keyboard.press("Tab");
  await expect(tabs.getByRole("link", { name: "Yearly Performance · Sales" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/view=sales-yearly/);
  await expect(tabs.getByRole("link", { name: "Yearly Performance · Sales" })).toHaveAttribute("aria-current", "page");
  await expect(page).toHaveTitle(/^Demo Dealer 05 · Yearly Performance · Sales · Dealer 360/);
  await expect(page.getByTestId("dealer360-view-sales-yearly")).toBeVisible();
  // The header (Refresh, Last updated) stays on every tab.
  await expect(page.getByTestId("dealer360-refresh")).toBeVisible();
  await expect(page.getByTestId("dealer360-last-updated")).toBeVisible();
  // Sticky under the top bar.
  await page.mouse.wheel(0, 900);
  await expect(tabs).toBeInViewport();
});

test("Yearly · Sales: KPI tiles, grouped columns per financial year (legend, tooltip, keyboard, table), measure switch, FY selector, review table; axe; no KYC", async ({ page, context }) => {
  await as(context);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/users/dealer-360/${DEALER}?view=sales-yearly`);
  const view = page.getByTestId("dealer360-view-sales-yearly");
  await expect(view.getByTestId("d360-kpis").locator("> *")).toHaveCount(5);
  await expect(page.getByTestId("d360-kpi-target")).toContainText(/Target · FY \d{4}-\d{2}/);
  await expect(page.getByTestId("d360-kpi-target")).toContainText(/[\d,.]+ MT/);
  await expect(page.getByTestId("d360-kpi-invoice")).toContainText(/₹[\d,]+ · \d+ invoices/);
  await expect(page.getByTestId("d360-kpi-achievement")).toContainText(/\d+(\.\d)?%/);
  await expect(page.getByTestId("d360-kpi-growth")).toContainText(/[+−]?\d+(\.\d)?%/);
  // One aggregate query per source, summed in Salesforce, scoped to the account (sent when the first test opened this tab; since then the 3-minute copy).
  const sent = (await soqls()).filter((soql) => soql.includes("COUNT(Id) n") && soql.includes(`'${DEALER}'`));
  expect(sent.map((soql) => /FROM (\w+)/.exec(soql)?.[1]).sort()).toEqual(["Dealer_Target__c", "Invoice__c", "Order"]);
  for (const soql of sent) expect(soql).toContain(`'${DEALER}'`);
  // The chart: Target, Dispatched, Invoiced for five financial years.
  const chart = page.getByTestId("d360-chart-sales-yearly");
  await expect(chart.getByTestId("d360-legend-item")).toHaveText(["Target", "Dispatched", "Invoiced", "Selected year"]);
  await expect(chart.getByTestId("d360-chart-category")).toHaveCount(5);
  await expect(chart.getByTestId("d360-chart-category").last()).toHaveText(`${fyName(CURRENT_FY)} (to date)`);
  await expect(chart.getByTestId("d360-chart-bar")).toHaveCount(15);
  await expect(chart.getByTestId("d360-chart-highlight")).toHaveCount(1);
  const tip = await hoverCategory(page, "d360-chart-sales-yearly", 4, 5);
  await expect(tip).toBeVisible();
  await expect(tip.locator("p")).toHaveCount(4); // the year + three series
  await expect(tip).toContainText("Selected year");
  await page.mouse.move(0, 0);
  await expect(tip).toHaveCount(0);
  await chart.locator("svg[role=img]").focus();
  await page.keyboard.press("Home");
  await expect(chart.getByTestId("d360-chart-tooltip")).toContainText(fyName(CURRENT_FY - 4));
  await page.keyboard.press("ArrowRight");
  await expect(chart.getByTestId("d360-chart-tooltip")).toContainText(fyName(CURRENT_FY - 3));
  await page.keyboard.press("Escape");
  await chart.getByTestId("d360-chart-table-toggle").click();
  await expect(chart.getByTestId("d360-chart-table").locator("tbody tr")).toHaveCount(5);
  await expect(chart.getByTestId("d360-chart-table").locator("thead th")).toHaveText(["Financial year", "Target", "Dispatched", "Invoiced"]);
  // The review table: one row per year, the selected one marked in words.
  const table = page.getByTestId("d360-table-sales-yearly");
  await expect(table.getByTestId("d360-table-sales-yearly-row")).toHaveCount(5);
  await expect(table.locator("tr[data-current=true] th")).toContainText(`${fyName(CURRENT_FY)}(selected · to date)`);
  await expect(table.locator("thead th")).toContainText(["Financial year", "Target (MT)", "Dispatched (MT)", "Dispatched (₹)", "Dispatch orders", "Invoiced (MT)", "Invoiced (₹)", "Invoices", "Achievement", "Growth (MT)", "Growth (₹)"]);
  await axe(page);
  await noKycOnPage(page);
  await shot(page, "1-yearly-sales-light.png");

  // Value: no dual axis — the chart switches to ₹ and shows Dispatched and Invoiced only.
  await page.getByTestId("d360-measure").getByText("Value (₹)").click();
  await expect(page).toHaveURL(/measure=value/);
  await expect(chart.getByTestId("d360-legend-item")).toHaveText(["Dispatched", "Invoiced", "Selected year"]);
  await expect(chart.getByTestId("d360-chart-bar")).toHaveCount(10);
  // FY selector: the previous year, kept in the address; the highlight moves.
  await page.getByTestId("d360-fy").selectOption(String(CURRENT_FY - 1));
  await expect(page).toHaveURL(new RegExp(`fy=${CURRENT_FY - 1}`));
  await expect(page.getByTestId("d360-kpi-target")).toContainText(fyName(CURRENT_FY - 1));
  await expect(table.locator("tr[data-current=true] th")).toContainText(`${fyName(CURRENT_FY - 1)}(selected)`);
  // A shared link opens the same view, year and measure; no Salesforce call for the switch itself.
  const before = (await soqls()).length;
  await page.reload();
  await expect(page.getByTestId("d360-fy")).toHaveValue(String(CURRENT_FY - 1));
  await expect(page.getByTestId("d360-measure").getByRole("radio", { name: "Value (₹)" })).toBeChecked();
  expect((await soqls()).length).toBe(before); // served from the 3-minute copy
});

test("Monthly · Sales: April–March, this month highlighted, months to come empty, previous year as a dashed line, YTD table; Print / Save as PDF", async ({ page, context }) => {
  await as(context);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/users/dealer-360/${DEALER}?view=sales-monthly`);
  const chart = page.getByTestId("d360-chart-sales-monthly");
  await expect(chart.getByTestId("d360-legend-item")).toHaveText(["Target", "Dispatched", "Invoiced", `Invoiced, ${fyName(CURRENT_FY - 1)}`, "This month"]);
  await expect(chart.getByTestId("d360-chart-category")).toHaveText(MONTHS);
  await expect(chart.getByTestId("d360-chart-highlight")).toHaveCount(1);
  await expect(chart.getByTestId("d360-chart-bar")).toHaveCount(3 * (MONTH_INDEX + 1)); // none for months to come
  const rows = page.getByTestId("d360-table-sales-monthly").getByTestId("d360-table-sales-monthly-row");
  await expect(rows).toHaveCount(12);
  await expect(rows.nth(MONTH_INDEX).locator("th")).toContainText("(this month)");
  if (MONTH_INDEX < 11) {
    const future = rows.nth(11).locator("td");
    await expect(future.nth(0)).toHaveText("—"); // target
    await expect(future.nth(2)).toHaveText("—"); // invoiced
    await expect(future.last()).not.toHaveText("—"); // last year's March is known
    const tip = await hoverCategory(page, "d360-chart-sales-monthly", 11, 12);
    await expect(tip).toContainText("Mar");
    await expect(tip).toContainText(`Invoiced, ${fyName(CURRENT_FY - 1)}`);
  }
  await expect(page.getByTestId("d360-kpi-achievement")).toContainText(/Achievement to date/);
  await axe(page);
  await noKycOnPage(page);
  await shot(page, "3-monthly-sales-light.png");

  // A past year: no highlight, all twelve months filled.
  await page.getByTestId("d360-fy").selectOption(String(CURRENT_FY - 2));
  await expect(chart.getByTestId("d360-chart-highlight")).toHaveCount(0);
  await expect(chart.getByTestId("d360-chart-bar")).toHaveCount(36);
  await page.getByTestId("d360-fy").selectOption(String(CURRENT_FY));

  // Print / Save as PDF: the button calls the browser's print; the print view shows the review header, not the app.
  await page.evaluate(() => {
    (window as unknown as { printed: number }).printed = 0;
    window.print = () => {
      (window as unknown as { printed: number }).printed += 1;
    };
  });
  await page.getByTestId("d360-print").click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
  await expect(page.getByTestId("d360-print-header")).toBeHidden();
  await page.emulateMedia({ media: "print" });
  const header = page.getByTestId("d360-print-header");
  await expect(header).toBeVisible();
  await expect(header).toContainText("Demo Dealer 05");
  await expect(header).toContainText("Customer code: DEMO1005");
  await expect(header).toContainText(`${fyName(CURRENT_FY)} (April–March)`);
  await expect(header).toContainText("Generated");
  await expect(header).toContainText("Data from Salesforce");
  await expect(page.getByTestId("dealer360-tabs")).toBeHidden();
  await expect(page.getByTestId("d360-filters")).toBeHidden();
  await expect(page.getByTestId("dealer360-header")).toBeHidden();
  await expect(page.locator("header").first()).toBeHidden();
  await expect(chart.locator("svg[role=img]")).toBeVisible();
  await expect(page.getByTestId("d360-table-sales-monthly")).toBeVisible();
  if (SHOTS) {
    await shot(page, "7-print-preview.png");
    await page.pdf({ path: path.join(SHOTS, "7-print-monthly-sales.pdf"), format: "A4", landscape: true, printBackground: true });
  }
  await page.emulateMedia({ media: "screen" });
});

test("Yearly · SSS: secondary orders, site leads and converted per year, leads by status, review table; Count / Quantity", async ({ page, context }) => {
  await as(context);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await fetch(`${MOCK}/soqls/reset`, { method: "POST" });
  await page.goto(`/users/dealer-360/${DEALER}?view=sss-yearly`);
  const sent = (await soqls()).filter((soql) => soql.includes("COUNT(Id) n"));
  expect(sent.map((soql) => /FROM (\w+)/.exec(soql)?.[1]).sort()).toEqual(["Secondary_Order__c", "Site_Lead__c"]);
  expect(sent.find((soql) => soql.includes("Secondary_Order__c"))).toContain(`Dealer_Distributor__c = '${DEALER}'`);
  await expect(page.getByTestId("d360-kpi-orders")).toContainText(/Secondary orders · FY/);
  await expect(page.getByTestId("d360-kpi-converted")).toContainText(/% of leads/);
  const chart = page.getByTestId("d360-chart-sss-yearly");
  await expect(chart.getByTestId("d360-legend-item")).toHaveText(["Secondary orders", "Site leads", "Converted site leads", "Selected year"]);
  await expect(chart.getByTestId("d360-chart-bar")).toHaveCount(15);
  await expect(page.getByTestId("d360-status-list").locator("li")).toHaveCount(3);
  await expect(page.getByTestId("d360-status-list").locator("li").first()).toContainText("In Progress");
  await expect(page.getByTestId("d360-table-sss-yearly").getByTestId("d360-table-sss-yearly-row")).toHaveCount(5);
  await page.getByTestId("d360-measure").getByText("Quantity (MT)").click();
  await expect(chart.getByTestId("d360-legend-item").first()).toHaveText("Secondary orders");
  await expect(chart.getByTestId("d360-legend-item").nth(1)).toHaveText("Site leads (estimated need)");
  await expect(chart.locator("li").last()).toHaveText("MT");
  await axe(page);
  await noKycOnPage(page);
  await page.getByTestId("d360-measure").getByText("Count").click();
  await shot(page, "2-yearly-sss-light.png");
});

test("Monthly · SSS: two charts (secondary orders; site leads and converted) against last year, YTD table; light, then dark (axe)", async ({ page, context }) => {
  await as(context);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/users/dealer-360/${DEALER}?view=sss-monthly`);
  const orders = page.getByTestId("d360-chart-sss-orders");
  await expect(orders.getByTestId("d360-legend-item")).toHaveText([`Secondary orders, ${fyName(CURRENT_FY)}`, `Secondary orders, ${fyName(CURRENT_FY - 1)}`, "This month"]);
  await expect(orders.getByTestId("d360-chart-bar")).toHaveCount(MONTH_INDEX + 1);
  const leads = page.getByTestId("d360-chart-sss-leads");
  await expect(leads.getByTestId("d360-legend-item")).toHaveText(["Site leads", "Converted", `Site leads, ${fyName(CURRENT_FY - 1)}`, "This month"]);
  await expect(page.getByTestId("d360-table-sss-monthly").getByTestId("d360-table-sss-monthly-row")).toHaveCount(12);
  await axe(page);
  await shot(page, "4-monthly-sss-light.png");

  await as(context, "dark");
  await page.goto(`/users/dealer-360/${DEALER}?view=sales-monthly`);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByTestId("d360-chart-sales-monthly")).toBeVisible();
  await axe(page);
  await shot(page, "5-monthly-sales-dark.png");
  // Printing from dark: the print view uses the light palette.
  await page.emulateMedia({ media: "print" });
  const ink = await page.getByTestId("d360-print-header").evaluate((node) => getComputedStyle(node).color);
  expect(ink).toBe("rgb(14, 27, 44)");
  await page.emulateMedia({ media: "screen" });
});

test("phone (375 px): tabs scroll sideways, the page doesn't; filters, tiles, charts and tables fit; axe", async ({ page, context }) => {
  await as(context);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`/users/dealer-360/${DEALER}?view=sales-monthly`);
  const tabs = page.getByTestId("dealer360-tabs");
  await expect(tabs.getByRole("link", { name: "Monthly Performance · Sales" })).toHaveAttribute("aria-current", "page");
  expect(await tabs.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await expect(page.getByTestId("d360-chart-sales-monthly").locator("svg[role=img]")).toBeVisible();
  const kpis = page.getByTestId("d360-kpis").locator("> *");
  const [a, b] = [(await kpis.nth(0).boundingBox())!, (await kpis.nth(1).boundingBox())!];
  expect(Math.abs(a.y - b.y)).toBeLessThan(2); // two tiles a row
  await axe(page);
  await shot(page, "6-monthly-sales-phone.png");
});

test("a dealer with no figures: every number shows —, nothing fails; another view's Refresh works", async ({ page, context }) => {
  await as(context);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/users/dealer-360/${accountId(8)}?view=sss-yearly`);
  await expect(page.getByTestId("d360-kpi-orders")).toContainText("0");
  await expect(page.getByTestId("d360-sss-status")).toContainText("No site leads in this year.");
  await expect(page.getByTestId("d360-fy").locator("option")).toHaveCount(1);
  await expect(page.getByTestId("d360-table-sss-yearly").locator("td").nth(1)).toHaveText("0"); // nothing sold: 0, not —
  await expect(page.getByTestId("d360-table-sss-yearly").locator("td").nth(3)).toHaveText("—"); // growth: no previous year, never ÷ 0
  await page.goto(`/users/dealer-360/${accountId(8)}?view=sales-yearly`);
  await expect(page.getByTestId("d360-kpi-achievement")).toContainText("—");
  await expect(page.getByTestId("d360-kpi-growth")).toContainText("No previous-year figure");
  await page.getByTestId("dealer360-refresh").click();
  await expect(page.getByTestId("dealer360-refresh-outcome")).toHaveAttribute("data-status", /REFRESHED|COOLDOWN/);
  await expect(page).toHaveURL(/view=sales-yearly/);
});
