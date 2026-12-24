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
// v1.126.0 (D-755, D-758; intentional changes, noted in the work log): seven
// tabs; the Sales and SSS tabs are merged into Yearly Performance and Monthly
// Performance, quantity only (no Dispatched, no ₹, no measure switch): Target
// (Dealer Targets) vs Actual (invoices mapped to a Dealer Target), achievement,
// average monthly sales, growth with green ▲ / red ▼, then the secondary
// orders' required vs converted quantity and the site leads.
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

test("tab bar: seven views in the owner's order, Overview first and current; a tab opens its ?view= and is marked current; old addresses still open", async ({ page, context }) => {
  await as(context);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/users/dealer-360/${DEALER}`);
  const tabs = page.getByRole("navigation", { name: "Dealer 360 views" });
  await expect(tabs.getByRole("link")).toHaveText(["Overview", "Yearly Performance", "Monthly Performance", "Site Leads", "Secondary Orders", "Executive Performance", "All Details"]);
  await expect(tabs.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("dealer360-kpis")).toBeVisible();
  // Keyboard: Tab reaches the tab links; Enter opens one.
  await tabs.getByRole("link", { name: "Overview" }).focus();
  await page.keyboard.press("Tab");
  await expect(tabs.getByRole("link", { name: "Yearly Performance" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/view=yearly/);
  await expect(tabs.getByRole("link", { name: "Yearly Performance" })).toHaveAttribute("aria-current", "page");
  await expect(page).toHaveTitle(/^Demo Dealer 05 · Yearly Performance · Dealer 360/);
  await expect(page.getByTestId("dealer360-view-yearly")).toBeVisible();
  // The header (Refresh, Last updated) stays on every tab.
  await expect(page.getByTestId("dealer360-refresh")).toBeVisible();
  await expect(page.getByTestId("dealer360-last-updated")).toBeVisible();
  // Sticky under the top bar.
  await page.mouse.wheel(0, 900);
  await expect(tabs).toBeInViewport();
  // v1.123.0's addresses open the merged tabs.
  await page.goto(`/users/dealer-360/${DEALER}?view=sss-monthly`);
  await expect(page.getByTestId("dealer360-view-monthly")).toBeVisible();
});

test("Yearly Performance: Target vs Actual tiles (MT), grouped columns per financial year (legend, tooltip, keyboard, table), FY selector, review table with growth arrows; secondary sales; no ₹; axe; no KYC", async ({ page, context }) => {
  await as(context);
  await page.setViewportSize({ width: 1920, height: 1080 });
  // Refresh (fresh=1) so this test sees the queries itself (the Overview, maybe opened by another spec, read them already).
  // Only the queries sent from here on are looked at (never reset the stand-in's log: other specs may be running).
  const already = (await soqls()).length;
  await page.goto(`/users/dealer-360/${DEALER}?view=yearly&fresh=1`);
  await expect(page).not.toHaveURL(/fresh=1/);
  const view = page.getByTestId("dealer360-view-yearly");
  await expect(view.getByTestId("d360-kpis").locator("> *")).toHaveCount(5);
  await expect(page.getByTestId("d360-kpi-target")).toContainText(/Target · FY \d{4}-\d{2}/);
  await expect(page.getByTestId("d360-kpi-target")).toContainText(/[\d,.]+ MT/);
  await expect(page.getByTestId("d360-kpi-actual")).toContainText(/[\d,.]+ MT/);
  await expect(page.getByTestId("d360-kpi-actual")).toContainText(/\d+ invoices/);
  await expect(page.getByTestId("d360-kpi-achievement")).toContainText(/\d+(\.\d)?%/);
  await expect(page.getByTestId("d360-kpi-average")).toContainText(/MT/);
  await expect(page.getByTestId("d360-kpi-growth-value")).toHaveAttribute("data-direction", /up|down|flat/);
  await expect(view).not.toContainText("₹");
  await expect(view).not.toContainText("Dispatch");
  // One aggregate query per source, summed in Salesforce, scoped to the account; never Order.
  const sent = (await soqls()).slice(already).filter((soql) => soql.includes("calYear") && soql.includes(`'${DEALER}'`));
  expect([...new Set(sent.map((soql) => /FROM (\w+)/.exec(soql)?.[1]))].sort()).toEqual(["Dealer_Target__c", "Invoice__c", "Secondary_Order__c", "Site_Lead__c"]);
  expect(sent.find((soql) => soql.includes("FROM Invoice__c"))).toContain(`Dealer_TargetInvoice__r.Dealer__c IN ('${DEALER}')`);
  expect((await soqls()).some((soql) => /FROM Order\b/.test(soql))).toBe(false);
  // The chart: Target and Actual for five financial years.
  const chart = page.getByTestId("d360-chart-yearly");
  await expect(chart.getByTestId("d360-legend-item")).toHaveText(["Target", "Actual", "Selected year"]);
  await expect(chart.getByTestId("d360-chart-category")).toHaveCount(5);
  await expect(chart.getByTestId("d360-chart-category").last()).toHaveText(`${fyName(CURRENT_FY)} (to date)`);
  await expect(chart.getByTestId("d360-chart-bar")).toHaveCount(10);
  await expect(chart.getByTestId("d360-chart-highlight")).toHaveCount(1);
  const tip = await hoverCategory(page, "d360-chart-yearly", 4, 5);
  await expect(tip).toBeVisible();
  await expect(tip.locator("p")).toHaveCount(3); // the year + two series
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
  await expect(chart.getByTestId("d360-chart-table").locator("thead th")).toHaveText(["Financial year", "Target", "Actual"]);
  // The review table: one row per year, the selected one marked in words, growth with an arrow.
  const table = page.getByTestId("d360-table-yearly");
  await expect(table.getByTestId("d360-table-yearly-row")).toHaveCount(5);
  await expect(table.locator("tr[data-current=true] th")).toContainText(`${fyName(CURRENT_FY)}(selected · to date)`);
  await expect(table.locator("thead th")).toHaveText(["Financial year", "Target (MT)", "Actual (MT)", "Achievement", "Avg monthly (MT)", "Previous year (MT)", "Growth"]);
  await expect(table.locator("[data-direction=up], [data-direction=down], [data-direction=flat]").first()).toBeVisible();
  // Secondary sales below: required vs converted, site leads by status.
  const sss = page.getByTestId("d360-chart-sss-yearly");
  await expect(sss.getByTestId("d360-legend-item")).toHaveText(["Required", "Converted", "Selected year"]);
  await expect(sss.getByTestId("d360-chart-bar")).toHaveCount(10);
  await expect(page.getByTestId("d360-kpi-orders")).toContainText(/Secondary orders · FY/);
  await expect(page.getByTestId("d360-kpi-converted")).toContainText(/% of required/);
  await expect(page.getByTestId("d360-status-list").locator("li")).toHaveCount(3);
  await expect(page.getByTestId("d360-status-list").locator("li").first()).toContainText("In Progress");
  await expect(page.getByTestId("d360-table-sss-yearly").getByTestId("d360-table-sss-yearly-row")).toHaveCount(5);
  await chart.getByTestId("d360-chart-table-toggle").click();
  await axe(page);
  await noKycOnPage(page);
  await shot(page, "1-yearly-light.png");

  // FY selector: the previous year, kept in the address; the highlight moves.
  await page.getByTestId("d360-fy").selectOption(String(CURRENT_FY - 1));
  await expect(page).toHaveURL(new RegExp(`fy=${CURRENT_FY - 1}`));
  await expect(page.getByTestId("d360-kpi-target")).toContainText(fyName(CURRENT_FY - 1));
  await expect(table.locator("tr[data-current=true] th")).toContainText(`${fyName(CURRENT_FY - 1)}(selected)`);
  // A shared link opens the same view and year; no Salesforce call for the switch itself.
  const before = (await soqls()).length;
  await page.reload();
  await expect(page.getByTestId("d360-fy")).toHaveValue(String(CURRENT_FY - 1));
  expect((await soqls()).length).toBe(before); // served from the 3-minute copy
  // The year is carried to the other tabs.
  await expect(page.getByRole("navigation", { name: "Dealer 360 views" }).getByRole("link", { name: "Monthly Performance" })).toHaveAttribute("href", new RegExp(`fy=${CURRENT_FY - 1}`));
});

test("Monthly Performance: April–March, this month highlighted, months to come empty, previous year as a dashed line, YTD table; Print / Save as PDF", async ({ page, context }) => {
  await as(context);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/users/dealer-360/${DEALER}?view=monthly`);
  const chart = page.getByTestId("d360-chart-monthly");
  await expect(chart.getByTestId("d360-legend-item")).toHaveText(["Target", `Actual, ${fyName(CURRENT_FY)}`, `Actual, ${fyName(CURRENT_FY - 1)}`, "This month"]);
  await expect(chart.getByTestId("d360-chart-category")).toHaveText(MONTHS);
  await expect(chart.getByTestId("d360-chart-highlight")).toHaveCount(1);
  await expect(chart.getByTestId("d360-chart-bar")).toHaveCount(2 * (MONTH_INDEX + 1)); // none for months to come
  const rows = page.getByTestId("d360-table-monthly").getByTestId("d360-table-monthly-row");
  await expect(rows).toHaveCount(12);
  await expect(rows.nth(MONTH_INDEX).locator("th")).toContainText("(this month)");
  if (MONTH_INDEX < 11) {
    const future = rows.nth(11).locator("td");
    await expect(future.nth(0)).toHaveText("—"); // target
    await expect(future.nth(1)).toHaveText("—"); // actual
    const tip = await hoverCategory(page, "d360-chart-monthly", 11, 12);
    await expect(tip).toContainText("Mar");
    await expect(tip).toContainText(`Actual, ${fyName(CURRENT_FY - 1)}`);
  }
  await expect(page.getByTestId("d360-kpi-achievement")).toContainText(/Achievement to date/);
  const sss = page.getByTestId("d360-chart-sss-monthly");
  await expect(sss.getByTestId("d360-legend-item")).toHaveText(["Required", "Converted", `Required, ${fyName(CURRENT_FY - 1)}`, "This month"]);
  await expect(page.getByTestId("d360-table-sss-monthly").getByTestId("d360-table-sss-monthly-row")).toHaveCount(12);
  await expect(page.getByTestId("dealer360-view-monthly")).not.toContainText("₹");
  await axe(page);
  await noKycOnPage(page);
  await shot(page, "3-monthly-light.png");

  // A past year: no highlight, all twelve months filled.
  await page.getByTestId("d360-fy").selectOption(String(CURRENT_FY - 2));
  await expect(chart.getByTestId("d360-chart-highlight")).toHaveCount(0);
  await expect(chart.getByTestId("d360-chart-bar")).toHaveCount(24);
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
  await expect(header).toContainText("Accounts: Self");
  await expect(header).toContainText(`${fyName(CURRENT_FY)} (April–March)`);
  await expect(header).toContainText("Generated");
  await expect(header).toContainText("Data from Salesforce");
  await expect(page.getByTestId("dealer360-tabs")).toBeHidden();
  await expect(page.getByTestId("d360-filters")).toBeHidden();
  await expect(page.getByTestId("dealer360-account-selector")).toBeHidden();
  await expect(page.getByTestId("dealer360-header")).toBeHidden();
  await expect(page.locator("header").first()).toBeHidden();
  await expect(chart.locator("svg[role=img]")).toBeVisible();
  await expect(page.getByTestId("d360-table-monthly")).toBeVisible();
  if (SHOTS) {
    await shot(page, "7-print-preview.png");
    await page.pdf({ path: path.join(SHOTS, "7-print-monthly.pdf"), format: "A4", landscape: true, printBackground: true });
  }
  await page.emulateMedia({ media: "screen" });
});

test("dark: Yearly and Monthly (axe); printing from dark uses the light palette", async ({ page, context }) => {
  await as(context, "dark");
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/users/dealer-360/${DEALER}?view=yearly`);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByTestId("d360-chart-yearly")).toBeVisible();
  await axe(page);
  await shot(page, "2-yearly-dark.png");
  await page.goto(`/users/dealer-360/${DEALER}?view=monthly`);
  await expect(page.getByTestId("d360-chart-monthly")).toBeVisible();
  await axe(page);
  await shot(page, "5-monthly-dark.png");
  await page.emulateMedia({ media: "print" });
  const ink = await page.getByTestId("d360-print-header").evaluate((node) => getComputedStyle(node).color);
  expect(ink).toBe("rgb(14, 27, 44)");
  await page.emulateMedia({ media: "screen" });
});

test("phone (375 px): tabs scroll sideways, the page doesn't; filters, tiles, charts and tables fit; axe", async ({ page, context }) => {
  await as(context);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`/users/dealer-360/${DEALER}?view=monthly`);
  const tabs = page.getByTestId("dealer360-tabs");
  await expect(tabs.getByRole("link", { name: "Monthly Performance" })).toHaveAttribute("aria-current", "page");
  expect(await tabs.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await expect(page.getByTestId("d360-chart-monthly").locator("svg[role=img]")).toBeVisible();
  const kpis = page.getByTestId("d360-kpis").locator("> *");
  const [a, b] = [(await kpis.nth(0).boundingBox())!, (await kpis.nth(1).boundingBox())!];
  expect(Math.abs(a.y - b.y)).toBeLessThan(2); // two tiles a row
  await axe(page);
  await shot(page, "6-monthly-phone.png");
});

test("a dealer with no figures: every number shows — or 0, nothing fails; Refresh works", async ({ page, context }) => {
  await as(context);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/users/dealer-360/${accountId(8)}?view=yearly`);
  await expect(page.getByTestId("d360-kpi-orders")).toContainText("0");
  await expect(page.getByTestId("d360-sss-status")).toContainText("No site leads in this year.");
  await expect(page.getByTestId("d360-fy").locator("option")).toHaveCount(1);
  await expect(page.getByTestId("d360-table-sss-yearly").locator("td").nth(0)).toHaveText("0"); // no orders: 0, not —
  await expect(page.getByTestId("d360-table-sss-yearly").locator("td").nth(4)).toHaveText(/^—\s*\(no previous-year figure\)$/); // growth: no previous year, never ÷ 0
  await expect(page.getByTestId("d360-kpi-achievement")).toContainText("—");
  await expect(page.getByTestId("d360-kpi-growth")).toContainText("No previous-year figure");
  await page.getByTestId("dealer360-refresh").click();
  await expect(page.getByTestId("dealer360-refresh-outcome")).toHaveAttribute("data-status", /REFRESHED|COOLDOWN/);
  await expect(page).toHaveURL(/view=yearly/);
});
