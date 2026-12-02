import { expect, test, type BrowserContext } from "@playwright/test";
import { sessionCookie } from "./db";

// v1.7.0 through the real screens: the builder's form preview, the needed-by
// calendar, bulk reassignment, analytics drill-down and the new KPIs and
// charts, alert options, and a background export.
test.describe.configure({ mode: "serial" });

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}

test("A2 the needed-by calendar opens and moves between months", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  await page.goto("/users/calendar?month=2031-03");
  await expect(page.getByRole("heading", { level: 1, name: "Calendar" })).toBeVisible(); // v1.11.0: one calendar for everything
  await expect(page.getByRole("heading", { name: "March 2031", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Next month" }).click();
  await expect(page.getByRole("heading", { name: "April 2031", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "All I can see" }).click();
  await expect(page).toHaveURL(/show=all/);
});

test("A3 IT opens bulk reassignment from Workload", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.goto("/admin/insights/workload");
  await page.getByRole("link", { name: "Move pending tasks" }).click();
  await expect(page.getByRole("heading", { name: "Move pending tasks" })).toBeVisible();
  await expect(page.getByLabel("Move them to")).toBeVisible();
  await expect(page.getByLabel(/Reason/)).toBeVisible();
});

test("B analytics: new KPIs, comparison, more filters, charts and drill-down", async ({ page, context }) => {
  // D-258: this test reads the whole board at once ("Show all" on the board's pager).
  await context.addInitScript(() => window.localStorage.setItem("ars.fitPages.all", "1"));
  await as(context, "E2E_ADMIN");
  await page.goto("/users/analytics?board=approvals&scope=ORGANISATION&period=90d");
  // v1.102.0 (D-544, D-545, intended change): the same measures on the shared shell, spread
  // over tabs; the filters apply with Apply; a card opens the Request Register (no 500-row cap).
  await expect(page.getByText("Task due today", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Approved first time", { exact: true }).first()).toBeVisible();
  await page.getByTestId("approval-tab-waiting").click();
  await expect(page.getByRole("region", { name: "Where tasks wait, by department and step" })).toBeVisible();
  await page.getByTestId("approval-tab-response").click();
  await expect(page.getByText("Decisions and response times passed", { exact: true }).first()).toBeVisible();
  await page.getByTestId("approval-tab-overview").click();
  await page.getByTestId("af-compare").selectOption("LAST_YEAR");
  await page.getByTestId("af-apply").click();
  await expect(page).toHaveURL(/compare=LAST_YEAR/);
  await expect(page.getByText(/vs same period last year|No earlier figure to compare|Same as the same period last year/).first()).toBeVisible();
  await page.getByTestId("af-status").selectOption("IN_PROGRESS");
  await page.getByTestId("af-apply").click();
  await expect(page).toHaveURL(/status=IN_PROGRESS/);
  // A card opens the register behind it, with the filters carried.
  await page.getByTestId("kpi-open").getByRole("link").first().click();
  await expect(page).toHaveURL(/\/users\/analytics\/approvals\?.*status=IN_PROGRESS.*tab=register&view=open/);
  await expect(page.getByTestId("register-total")).toContainText("right now");
  await page.getByTestId("approval-tab-overview").click();
  await expect(page).toHaveURL(/\/users\/analytics\/approvals\?.*status=IN_PROGRESS/);
});

test("B08 alerts offer severity, channels and quiet hours", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  // v1.108.0 (D-620, D-629): alerts are on the Report Centre's Scheduled tab.
  await page.goto("/users/analytics/reports?tab=scheduled");
  await expect(page.getByLabel("Severity")).toBeVisible();
  await expect(page.getByLabel("Tell me by")).toBeVisible();
  await expect(page.getByLabel("Quiet from")).toBeVisible();
});

test("C02 a large export is made in the background and listed for download", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.goto("/users/analytics/reports?tab=generate&report=request_register&scope=ORGANISATION&period=90d");
  await page.getByText("Large export in the background").click();
  await page.getByRole("button", { name: "Make the export" }).click();
  await expect(page.getByText(/Being made/)).toBeVisible();
  await expect(async () => {
    // v1.108.0 (D-627, D-629): background exports are listed in the Report Centre's History.
    await page.goto("/users/analytics/reports?tab=history");
    await expect(page.getByTestId("history").getByRole("link", { name: "Download" }).first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30000 });
  const download = await page.request.get((await page.getByTestId("history").getByRole("link", { name: "Download" }).first().getAttribute("href"))!);
  expect(download.status()).toBe(200);
  expect(download.headers()["content-disposition"]).toMatch(/attachment; filename="ars-request-register-/);
});
