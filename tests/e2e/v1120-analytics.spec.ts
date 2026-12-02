import { expect, test, type BrowserContext } from "@playwright/test";
import { sessionCookie } from "./db";

// v1.12.0 Analytics Center through the real screens: the boards as tabs of
// one page, shared filters that carry over, unavailable metrics stated as
// such, per-person and per-department tables, exports with the same scope,
// and role limits.
async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}

const BOARD_CHECKS: [string, RegExp | string][] = [
  // v1.102.0 (D-544, D-547, intended change): Approval and Task Analytics are on the
  // shared shell; their Overview tabs open first (delivery moved to its own tab).
  ["Approval analytics", "Waiting for approvers"],
  ["Task analytics", "Completion rate"],
  // v1.103.0 (D-558, intended change): Information Analytics is on the shared shell; its Overview tab opens first.
  ["Information analytics", "Needing acknowledgement"],
  // v1.105.0 (D-578, D-582, intended change): People & Departments and SLA & Compliance are on the shared shell.
  ["People & Departments", /Employee performance: \d+ people/],
  ["Department performance", /Department performance: \d+ departments/],
  ["SLA & Compliance", "Overall compliance"],
  // v1.106.0 (D-600, D-609, intended change): Trends & Forecasts is on the shared shell; Historical Performance opens first.
  ["Trends & forecasts", "History available"],
  ["Data quality", "Where to fix"],
  // v1.104.0 (D-576, intended change): the Executive overview is Executive Intelligence on the shared shell.
  ["Executive Intelligence", "Critical attention"],
];

// D-258: a board comes in pages that fit the window; look through them.
async function seeOnSomePage(page: import("@playwright/test").Page, text: string | RegExp) {
  const target = page.getByText(text).first();
  const pager = page.getByTestId("fit-pages");
  if ((await pager.count()) === 0) return expect(target).toBeVisible();
  const pages = pager.getByRole("button").filter({ hasNotText: /^[←→]$/ });
  const total = await pages.count();
  for (let index = 0; index < total; index += 1) {
    await pages.nth(index).click();
    if (await target.isVisible()) return;
  }
  await expect(target).toBeVisible();
}

test("IT opens every dashboard from the one Analytics page; the period carries over", async ({ page, context }) => {
  // D-258: this test reads whole boards ("Show all" on the board's pager).
  await context.addInitScript(() => window.localStorage.setItem("ars.fitPages.all", "1"));
  await as(context, "E2E_ADMIN");
  await page.goto("/users/analytics");
  // v1.12.1: dashboards and scopes are dropdowns.
  const boards = page.getByLabel("Dashboard", { exact: true });
  await expect(boards.locator("option")).toHaveCount(11); // v1.56.0 added Ticket analytics
  await expect(boards).toHaveValue("overview");
  await seeOnSomePage(page, "Tasks created");
  // v1.104.0 (D-576, intended change): Analytics opens on Executive Intelligence (the shared filter bar, Apply).
  await seeOnSomePage(page, "Critical attention");
  await expect(page.getByTestId("center-refreshed")).toContainText("As of");
  await page.getByTestId("ef-period").selectOption("last_quarter");
  await page.getByTestId("ef-apply").click();
  await expect(page).toHaveURL(/period=last_quarter/);
  await seeOnSomePage(page, /Previous quarter/);
  for (const [tab, check] of BOARD_CHECKS) {
    await page.getByLabel("Dashboard", { exact: true }).selectOption({ label: tab });
    await expect(page).toHaveURL(/period=last_quarter/);
    await expect(page.getByLabel("Dashboard", { exact: true }).locator("option:checked")).toHaveText(tab);
    await seeOnSomePage(page, check);
    // D-206: "Opening…" ends once the dashboard has arrived.
    await expect(page.getByText("Opening…")).toHaveCount(0);
  }
});

test("D-206: a plain user sees only the dashboards they need; others open the overview", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  await page.goto("/users/analytics");
  const options = await page.getByLabel("Dashboard", { exact: true }).locator("option").allTextContents();
  expect(options).toContain("Executive Intelligence"); // v1.104.0 (D-576, intended change): renamed
  for (const hidden of ["Data quality", "Department performance"]) expect(options).not.toContain(hidden);
  await page.goto("/users/analytics?board=quality");
  await expect(page.getByLabel("Dashboard", { exact: true })).toHaveValue("overview");
  await expect(page.getByText("Where to fix")).toHaveCount(0);
});

test("employees: search, sort and a CSV with the same scope and period", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  // v1.105.0 (D-578, D-581, intended change): the Employee board is People & Departments → Employee Performance
  // (server search and sort; the download is the shared export route; the old CSV link redirects to it).
  await page.goto("/users/analytics?board=employees&scope=ORGANISATION&period=90d");
  await expect(page).toHaveURL(/\/users\/analytics\/people\?.*tab=employees/);
  await expect(page.getByTestId("employee-table")).toBeVisible();
  await page.getByTestId("people-search").fill("E2E");
  await page.getByTestId("people-search").press("Enter");
  await expect(page).toHaveURL(/q=E2E/);
  await page.getByTestId("employee-table").getByRole("link", { name: /^Tasks open/ }).click();
  await expect(page).toHaveURL(/sort=tasks_open/);
  await expect(page).toHaveURL(/period=90d/);
  await page.getByTestId("people-export-menu").locator("summary").click();
  const href = await page.getByTestId("export-employees-csv").getAttribute("href");
  expect(href).toContain("kind=employees");
  const csv = await page.request.get(href!);
  expect(csv.status()).toBe(200);
  const text = await csv.text();
  expect(text).toContain("Scope: Whole organisation");
  expect(text).toContain("Person,User ID,Department (now)");
  expect(csv.headers()["cache-control"]).toContain("no-store");
  // The old CSV link still answers (redirected to the same file).
  const old = await page.request.get("/api/analytics/export?kind=employees&scope=ORGANISATION&period=90d");
  expect(old.status()).toBe(200);
  expect(await old.text()).toContain("Person,User ID,Department (now)");
});

test("a requester gets no people or department dashboards, and other scopes are refused", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  // D-206: Employee and Department analytics are for managers, HODs and IT; a link opens the overview.
  await page.goto("/users/analytics?board=employees&scope=ORGANISATION");
  await expect(page.getByLabel("Whose numbers").locator("option", { hasText: "Whole organisation" })).toHaveCount(0);
  await expect(page.getByLabel("Dashboard", { exact: true })).toHaveValue("overview");
  await expect(page.getByTestId("employee-table")).toHaveCount(0);
  await page.goto("/users/analytics?board=departments");
  await expect(page.getByLabel("Dashboard", { exact: true })).toHaveValue("overview");
  // A hand-made export link can't widen the scope.
  const csv = await page.request.get("/api/analytics/export?kind=departments&scope=ORGANISATION");
  expect(csv.status()).toBe(404);
  const own = await page.request.get("/api/analytics/export?kind=employees&scope=ORGANISATION");
  expect(await own.text()).not.toContain("Scope: Whole organisation");
});

test("choosing whose numbers from the dropdown keeps the dashboard", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.goto("/users/analytics?board=tasks&scope=ORGANISATION");
  // v1.102.0 (D-547, intended change): Task Analytics chooses the scope in its
  // filter toolbar (Scope, then Apply), like every module on the shared shell.
  await page.getByTestId("kf-scope").selectOption("MINE");
  await page.getByTestId("kf-apply").click();
  await expect(page).toHaveURL(/scope=MINE/);
  // v1.101.0 (D-534): the board is the module address now (/users/analytics/tasks), not ?board=tasks.
  await expect(page).toHaveURL(/\/users\/analytics\/tasks\?/);
  // Delivery against due dates is the Delivery Performance tab now.
  await page.getByTestId("task-tab-delivery").click();
  await expect(page.getByTestId("task-delivery-kpis")).toBeVisible();
});

test("older approval links still open Approval analytics", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.goto("/users/analytics?scope=ORGANISATION&status=OPEN");
  await expect(page.getByLabel("Dashboard", { exact: true })).toHaveValue("approvals");
});
