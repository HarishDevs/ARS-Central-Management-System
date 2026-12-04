import fs from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { RowDataPacket } from "mysql2/promise";
import { db, motionSettled, sessionCookie } from "./db";

// v1.109.0 (D-630..D-637; owner's Analytics brief §19, Stage 8: final QA):
//  1. the redirect audit: every old Analytics, Insights and Report Centre
//     address (bookmarks, emails, saved links, the pre-v1.101 ?board= links and
//     the old export routes) lands somewhere sensible, never a 404 or an error,
//     now that the Analytics Center (CenterScreen / AnalyticsScreen) is gone;
//  2. every Analytics page (the 10 modules, the Report Centre and the 7 Admin
//     Insights pages) at 1920, 1440, 1024, 768 and 390 px: no sideways page
//     scroll and axe WCAG 2.2 AA (target size ≥ 24 px included), run once
//     motion has settled (KF-64); a screenshot of each when V1109_SHOTS is set;
//  3. every tab of every module at 1440 and 390: it opens, no sideways scroll,
//     axe at 1440;
//  4. the new "… in the Report Centre" Export item (TD-108) for IT only.
// No records are seeded (the pages run on whatever the database has). The IT
// Admin is given Ticketing for the file (the e2e people start without it) and
// it is taken back in afterAll (D-555 / D-557: later files share the database).
// Each sign-in starts a fresh Analytics rate window (40 page loads a minute per
// person, C04), as the module specs do, so a page is never the "wait a minute" one.
const SHOTS = process.env.V1109_SHOTS;
const WIDTHS = [1920, 1440, 1024, 768, 390] as const;
const MODULES = ["executive", "approvals", "tasks", "information", "meetings", "tickets", "people", "sla", "trends", "quality"] as const;
const PAGES: { name: string; path: string }[] = [
  ...MODULES.map((module) => ({ name: module, path: `/users/analytics/${module}` })),
  { name: "report-centre", path: "/users/analytics/reports" },
  { name: "admin-summary", path: "/admin/insights" },
  { name: "admin-utilisation", path: "/admin/insights/dashboards/utilisation" },
  { name: "admin-departments", path: "/admin/insights/dashboards/departments" },
  { name: "admin-approvers", path: "/admin/insights/dashboards/approvers" },
  { name: "admin-raisers", path: "/admin/insights/dashboards/raisers" },
  { name: "admin-workload", path: "/admin/insights/workload" },
  { name: "admin-ai", path: "/admin/insights/ai" },
];
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const granted: number[] = [];
test.beforeAll(async () => {
  const conn = await db();
  try {
    const [missing] = await conn.query<RowDataPacket[]>("SELECT id FROM users WHERE login_id = 'E2E_ADMIN' AND NOT FIND_IN_SET('TICKET', COALESCE(module_access, ''))");
    granted.push(...missing.map((row) => Number(row.id)));
    if (granted.length) await conn.query("UPDATE users SET module_access = CONCAT_WS(',', NULLIF(module_access, ''), 'TICKET') WHERE id IN (?)", [granted]);
  } finally {
    await conn.end();
  }
});
test.afterAll(async () => {
  const conn = await db();
  try {
    if (granted.length) await conn.query("UPDATE users SET module_access = TRIM(BOTH ',' FROM REPLACE(CONCAT(',', module_access, ','), ',TICKET,', ',')) WHERE id IN (?)", [granted]);
    await conn.query("DELETE FROM rate_limit_hits WHERE bucket IN (SELECT CONCAT('analytics:', id) FROM users WHERE login_id IN ('E2E_ADMIN', 'E2E_REQ', 'E2E_MGR'))");
  } finally {
    await conn.end();
  }
});

async function freshRateWindow(loginId: string) {
  const conn = await db();
  try {
    await conn.query("DELETE FROM rate_limit_hits WHERE bucket = CONCAT('analytics:', (SELECT id FROM users WHERE login_id = ?))", [loginId]);
  } finally {
    await conn.end();
  }
}
async function as(context: BrowserContext, loginId: string) {
  await freshRateWindow(loginId);
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}
async function sideways(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}
async function axe(page: Page): Promise<string[]> {
  await motionSettled(page);
  const result = await new AxeBuilder({ page }).include("main").withTags(AXE_TAGS).analyze();
  return result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`);
}
const heightOf = (width: number) => (width <= 390 ? 844 : width <= 768 ? 1024 : 900);

test.describe("redirect audit: every old address lands somewhere sensible (brief rule 15, §19 item 18)", () => {
  // [old address, the path it must land on, parameters it must keep]
  const OLD: [string, string, Record<string, string>?][] = [
    ["/users/analytics", "/users/analytics/executive"],
    ["/users/analytics?board=overview&period=90d", "/users/analytics/executive", { period: "90d" }],
    ["/users/analytics?board=approvals&status=APPROVED&period=90d", "/users/analytics/approvals", { status: "APPROVED", period: "90d" }],
    ["/users/analytics?status=REJECTED", "/users/analytics/approvals", { status: "REJECTED" }],
    ["/users/analytics?board=tasks&compare=LAST_YEAR", "/users/analytics/tasks", { compare: "LAST_YEAR" }],
    ["/users/analytics?board=information", "/users/analytics/information"],
    ["/users/analytics?board=meetings", "/users/analytics/meetings"],
    ["/users/analytics?board=tickets&tab=status", "/users/analytics/tickets", { tab: "status" }],
    ["/users/analytics?board=employees&scope=ORGANISATION", "/users/analytics/people", { tab: "employees" }],
    ["/users/analytics?board=departments", "/users/analytics/people", { tab: "departments" }],
    ["/users/analytics?board=sla", "/users/analytics/sla"],
    ["/users/analytics?board=trends", "/users/analytics/trends"],
    ["/users/analytics?board=quality", "/users/analytics/quality"],
    ["/users/analytics?board=no-such-board", "/users/analytics/executive"],
    ["/users/analytics/tasks?board=sla", "/users/analytics/sla"],
    ["/users/analytics/list?kind=open&period=90d", "/users/analytics/approvals", { tab: "register", view: "open", period: "90d" }],
    ["/admin/insights/analytics", "/admin/insights/analytics/executive"],
    ["/admin/insights/analytics?board=sla", "/admin/insights/analytics/sla"],
    ["/admin/analytics", "/admin/insights/analytics/executive"],
    ["/admin/dashboards", "/admin/insights/dashboards/utilisation"],
    ["/admin/insights/dashboards", "/admin/insights/dashboards/utilisation"],
    ["/admin/workload", "/admin/insights/workload"],
    ["/admin/ai-analytics", "/admin/insights/ai"],
    ["/users/reports", "/users/analytics/reports"],
    ["/users/reports/request_register?period=90d", "/users/analytics/reports", { report: "request_register", period: "90d" }],
    ["/admin/insights/reports", "/users/analytics/reports"],
    ["/admin/reports", "/users/analytics/reports"],
  ];

  test("old page addresses (IT Admin)", async ({ page, context }) => {
    await as(context, "E2E_ADMIN");
    const problems: string[] = [];
    for (const [from, to, keep] of OLD) {
      const response = await page.goto(from);
      const url = new URL(page.url());
      if (!response || response.status() >= 400) problems.push(`${from}: ${response?.status() ?? "no answer"}`);
      if (url.pathname !== to) problems.push(`${from}: landed on ${url.pathname} (expected ${to})`);
      for (const [key, value] of Object.entries(keep ?? {})) if (url.searchParams.get(key) !== value) problems.push(`${from}: ${key}=${url.searchParams.get(key)} (expected ${value})`);
      if (await page.getByText("Application error").count()) problems.push(`${from}: an application error`);
    }
    expect(problems).toEqual([]);
  });

  test("a board the person may not open falls back to Executive (never a 404 or an error)", async ({ page, context }) => {
    await as(context, "E2E_REQ");
    for (const from of ["/users/analytics?board=quality", "/users/analytics?board=departments", "/users/analytics/quality"]) {
      const response = await page.goto(from);
      expect(response!.status(), from).toBeLessThan(400);
      expect(new URL(page.url()).pathname, from).toBe("/users/analytics/executive");
    }
  });

  test("old export addresses answer through the shared export route (TD-075 closed)", async ({ page, context }) => {
    await as(context, "E2E_ADMIN");
    for (const [from, landed] of [
      ["/api/analytics/export?kind=monthly&scope=ORGANISATION", "/api/analytics/trends/export"],
      ["/api/analytics/export?kind=employees&scope=ORGANISATION&period=90d", "/api/analytics/people/export"],
      ["/api/analytics/export?kind=departments&scope=ORGANISATION", "/api/analytics/people/export"],
    ] as const) {
      const response = await page.request.get(from);
      expect(response.status(), from).toBe(200);
      expect(new URL(response.url()).pathname, from).toBe(landed);
      expect(response.headers()["content-type"], from).toContain("text/csv");
    }
    const monthly = await (await page.request.get("/api/analytics/export?kind=monthly&scope=ORGANISATION")).text();
    expect(monthly).toContain("Monthly history: 24 months");
    // The ticket export's v1.99.0 address still answers.
    expect((await page.request.get("/api/analytics/tickets/export?kind=register&format=csv&scope=ORGANISATION")).status()).toBe(200);
  });
});

test.describe("every Analytics page at five widths: no sideways scroll, axe WCAG 2.2 AA (§19 items 1, 13, 14)", () => {
  test.describe.configure({ timeout: 600_000 });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  for (const item of PAGES) {
    test(`${item.name}`, async ({ browser }) => {
      const problems: string[] = [];
      for (const width of WIDTHS) {
        const context = await browser.newContext({ viewport: { width, height: heightOf(width) } });
        await as(context, "E2E_ADMIN");
        const page = await context.newPage();
        const response = await page.goto(item.path, { waitUntil: "networkidle" });
        if (!response || response.status() >= 400) problems.push(`${width}: ${response?.status() ?? "no answer"}`);
        // The page itself, not a fallback to another module.
        if (new URL(page.url()).pathname !== item.path) problems.push(`${width}: landed on ${new URL(page.url()).pathname}`);
        await expect(page.locator("main h1").first()).toBeVisible();
        const over = await sideways(page);
        if (over > 1) problems.push(`${width}: sideways scroll of ${over} px`);
        const violations = await axe(page);
        if (violations.length) problems.push(`${width}: ${violations.join(" | ")}`);
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/${item.name}-${width}.png`, fullPage: true });
        await context.close();
      }
      expect(problems).toEqual([]);
    });
  }
});

test.describe("every tab of every module at 1440 and 390 (§19 items 2, 13, 14, 16)", () => {
  test.describe.configure({ timeout: 600_000 });
  for (const moduleKey of MODULES) {
    test(`${moduleKey} tabs`, async ({ browser }) => {
      const problems: string[] = [];
      for (const width of [1440, 390]) {
        const context = await browser.newContext({ viewport: { width, height: heightOf(width) } });
        await as(context, "E2E_ADMIN");
        const page = await context.newPage();
        await page.goto(`/users/analytics/${moduleKey}`, { waitUntil: "networkidle" });
        const hrefs = [...new Set(await page.locator('main nav[data-testid$="-tabs"] a[href]').evaluateAll((links) => links.map((link) => link.getAttribute("href") ?? "")))].filter(Boolean);
        expect(hrefs.length, `${moduleKey} tabs at ${width}`).toBeGreaterThan(1);
        for (const href of hrefs) {
          const response = await page.goto(href, { waitUntil: "networkidle" });
          if (!response || response.status() >= 400) problems.push(`${width} ${href}: ${response?.status() ?? "no answer"}`);
          if (await page.getByText("Application error").count()) problems.push(`${width} ${href}: an application error`);
          const over = await sideways(page);
          if (over > 1) problems.push(`${width} ${href}: sideways scroll of ${over} px`);
          if (width === 1440) {
            const violations = await axe(page);
            if (violations.length) problems.push(`${href}: ${violations.join(" | ")}`);
          }
          if (SHOTS && width === 1440) await page.screenshot({ path: `${SHOTS}/tab-${href.replace(/^\/users\/analytics\//, "").replace(/[^a-z0-9]+/gi, "-")}-${width}.png`, fullPage: true });
        }
        await context.close();
      }
      expect(problems).toEqual([]);
    });
  }
});

test("TD-108: IT see '… in the Report Centre' in an Export menu and it opens Generate with the page's filters; a manager doesn't", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.goto("/users/analytics/tasks?tab=register&scope=ORGANISATION&period=90d&view=open");
  await page.getByTestId("task-export-menu").locator("summary").click();
  const link = page.getByTestId("export-register-report");
  await expect(link).toBeVisible();
  const href = new URL((await link.getAttribute("href"))!, "http://x");
  expect(href.pathname).toBe("/users/analytics/reports");
  expect(Object.fromEntries(href.searchParams)).toMatchObject({ report: "task_analytics_register", tab: "generate", scope: "ORGANISATION", period: "90d", view: "open" });
  await link.click();
  await expect(page.getByTestId("report-centre")).toHaveAttribute("data-tab", "generate");

  await as(context, "E2E_MGR");
  await page.goto("/users/analytics/tasks?tab=register");
  const menu = page.getByTestId("task-export-menu");
  if (await menu.count()) {
    await menu.locator("summary").click();
    await expect(page.getByTestId("export-register-report")).toHaveCount(0);
  }
});
