import fs from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { RowDataPacket } from "mysql2/promise";
import { db, motionSettled, sessionCookie, userIdByLogin } from "./db";

// v1.108.0 (D-620..D-628; owner's Analytics brief §9, Stage 7): the Report
// Centre through the real screens: the sidebar entry and the way back (the
// v1.101.1 lesson, D-543), no entry and a 404 for a requester, the old
// addresses redirecting, Generate → Columns (untick, move, group) → Preview
// (count, CSV download), Saved (save, duplicate, edit → update, delete asks
// first: Cancel keeps it, Delete removes it), Scheduled (a quarterly schedule;
// Financial year offered, no "custom"), History (a background export listed),
// axe WCAG 2.2 AA once motion has settled, and no sideways page scroll at 1440
// and 390 px (screenshots of every tab when V1108_SHOTS is set). Data: three
// tasks seeded by SQL; every row this file makes (tasks, saved reports,
// schedules, exports) is removed in afterAll (D-555 / D-557).
const stamp = `RC${Date.now().toString(36).toUpperCase()}`;
const SHOTS = process.env.V1108_SHOTS;
const centre = (query = "") => `/users/analytics/reports${query ? `?${query}` : ""}`;
const generateUrl = () => centre(`tab=generate&report=task_analytics_register&scope=ORGANISATION&period=30d&q=${stamp}`);

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}
async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

test.beforeAll(async () => {
  const conn = await db();
  try {
    const [[general]] = await conn.query<RowDataPacket[]>("SELECT v.id FROM module_type_versions v JOIN module_types t ON t.id = v.type_id WHERE t.module = 'TASK' AND t.code = 'GENERAL' ORDER BY v.version_no DESC LIMIT 1");
    const admin = await userIdByLogin("E2E_ADMIN");
    const people = [await userIdByLogin("E2E_STAFF"), await userIdByLogin("E2E_STAFF"), await userIdByLogin("E2E_MGR")];
    for (const [index, assignee] of people.entries()) {
      await conn.query(
        "INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, due_at, form_data_json, created_at) VALUES (?, ?, ?, 'NORMAL', 'OPEN', ?, ?, ?, UTC_TIMESTAMP() + INTERVAL 2 DAY, JSON_OBJECT(), UTC_TIMESTAMP() - INTERVAL 2 HOUR)",
        [`TSK-${stamp}-${index + 1}`.slice(0, 30), general!.id, `${stamp} report task ${index + 1}`, admin, assignee, admin],
      );
    }
  } finally {
    await conn.end();
  }
});

test.afterAll(async () => {
  const conn = await db();
  try {
    const admin = await userIdByLogin("E2E_ADMIN");
    const [schedules] = await conn.query<RowDataPacket[]>("SELECT id FROM report_schedules WHERE user_id = ? AND JSON_UNQUOTE(JSON_EXTRACT(query_json, '$.q')) = ?", [admin, stamp]);
    const scheduleIds = schedules.map((row) => Number(row.id));
    if (scheduleIds.length) {
      await conn.query("DELETE FROM report_runs WHERE schedule_id IN (?)", [scheduleIds]);
      await conn.query("DELETE FROM report_schedules WHERE id IN (?)", [scheduleIds]);
    }
    await conn.query("DELETE FROM export_jobs WHERE user_id = ? AND JSON_UNQUOTE(JSON_EXTRACT(query_json, '$.q')) = ?", [admin, stamp]);
    await conn.query("DELETE FROM analytics_views WHERE user_id = ? AND name LIKE ?", [admin, `${stamp}%`]);
    await conn.query("DELETE FROM tasks WHERE task_no LIKE ?", [`TSK-${stamp}-%`]);
  } finally {
    await conn.end();
  }
});

test("the sidebar entry opens the Report Centre and the breadcrumb leads back; a requester has no entry and gets a 404", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.goto("/users/analytics/executive");
  const entry = page.getByRole("link", { name: "Report Centre", exact: true }).first();
  await expect(entry).toBeVisible();
  await entry.click();
  await expect(page).toHaveURL(/\/users\/analytics\/reports$/);
  await expect(page.getByTestId("report-centre")).toHaveAttribute("data-tab", "generate");
  await expect(page.getByTestId("report-tab-generate")).toHaveAttribute("aria-current", "page");
  await page.getByRole("navigation", { name: /breadcrumb/i }).getByRole("link", { name: "Analytics" }).click();
  await expect(page).toHaveURL(/\/users\/analytics\/executive/);

  await as(context, "E2E_REQ");
  await page.goto("/users/analytics/executive");
  await expect(page.getByRole("link", { name: "Report Centre", exact: true })).toHaveCount(0);
  const response = await page.goto(centre());
  expect(response?.status()).toBe(404);
});

test("old Report Centre addresses redirect, filters kept", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.goto("/users/reports");
  await expect(page).toHaveURL(/\/users\/analytics\/reports$/);
  await page.goto("/users/reports/request_register?period=90d");
  await expect(page).toHaveURL(/\/users\/analytics\/reports\?period=90d&report=request_register&tab=generate$/);
  await expect(page.getByTestId("report-name")).toHaveText("Request register");
  await page.goto("/admin/insights/reports");
  await expect(page).toHaveURL(/\/users\/analytics\/reports$/);
  await page.goto("/admin/insights/reports/task_register?period=7d");
  await expect(page).toHaveURL(/report=task_register/);
  await expect(page.getByTestId("report-name")).toHaveText("Task register");
});

test("Generate → Columns → Preview: pick, filter, untick, move, group; download the same rows", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.goto(centre("tab=generate"));
  await page.getByTestId("pick-task_analytics_register").click();
  await expect(page.getByTestId("report-name")).toHaveText("Task register (Task Analytics)");
  // Step 2: filters (the module's own: search).
  const filters = page.getByTestId("report-filters");
  await filters.getByLabel("Whose").selectOption("ORGANISATION");
  await filters.getByLabel("Search", { exact: true }).fill(stamp);
  await page.getByTestId("apply-filters").click();
  await expect(page).toHaveURL(new RegExp(`q=${stamp}`));
  await expect(page.getByTestId("preview-total")).toHaveText(/^3\b/);
  await expect(page.getByTestId("preview-scroller").locator("tbody tr")).toHaveCount(3);
  // Step 3: untick Task, move Assignee to the top, group by Assignee.
  const picker = page.getByTestId("column-picker");
  await picker.getByLabel("Task", { exact: true }).uncheck();
  for (let i = 0; i < 3; i += 1) await picker.getByRole("button", { name: "Move Assignee up" }).click();
  await picker.getByLabel("Group by").selectOption({ label: "Assignee" });
  await page.getByTestId("apply-columns").click();
  await expect(page).toHaveURL(/group=assignee/);
  await expect(page).toHaveURL(/cols=assignee\./);
  const head = page.getByTestId("preview-scroller").locator("thead th");
  await expect(head.first()).toContainText("Assignee");
  await expect(head.nth(1)).toContainText("Rows");
  const rows = page.getByTestId("preview-scroller").locator("tbody tr");
  await expect(rows).toHaveCount(2);
  const counts = (await rows.locator("td:nth-child(2)").allInnerTexts()).map(Number).sort();
  expect(counts).toEqual([1, 2]);
  await expect(page.getByTestId("preview-shape")).toContainText("grouped by Assignee");
  // CSV = the preview's rows.
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("report-downloads").getByRole("link", { name: "CSV" }).click()]);
  const csv = fs.readFileSync((await download.path())!, "utf8");
  expect(csv.split(/\r?\n/)[0]).toContain("Assignee,Rows");
  expect(csv.trim().split(/\r?\n/)).toHaveLength(3);
});

test("Saved: save, duplicate, edit and update, delete asks first", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.goto(`${generateUrl()}&group=status`);
  await page.getByTestId("save-view").click();
  await page.getByLabel("View name").fill(`${stamp} open by status`);
  await page.getByRole("button", { name: "Save view" }).click();
  await expect(page.getByText(`Saved "${stamp} open by status".`)).toBeVisible();

  await page.getByTestId("report-tab-saved").click();
  const mine = page.getByTestId("saved-report").filter({ has: page.getByText(`${stamp} open by status`, { exact: true }) });
  await expect(mine).toContainText("own columns");
  await mine.getByRole("button", { name: /Duplicate/ }).click();
  await expect(page.getByText(`Copied as "${stamp} open by status (copy)".`)).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("saved-report").filter({ hasText: `${stamp} open by status (copy)` })).toHaveCount(1);

  // Edit: Generate in edit mode, change the grouping, update under a new name.
  await mine.getByRole("link", { name: /^Edit/ }).click();
  await expect(page.getByTestId("editing-note")).toBeVisible();
  await page.getByTestId("column-picker").getByLabel("Group by").selectOption({ label: "Assignee" });
  await page.getByTestId("apply-columns").click();
  await expect(page).toHaveURL(/edit=\d+/);
  await page.getByLabel("Saved report name").fill(`${stamp} by assignee`);
  await page.getByRole("button", { name: "Update saved report" }).click();
  await expect(page.getByText(`Saved "${stamp} by assignee".`)).toBeVisible();

  // Delete asks first: Cancel keeps it; Delete removes it.
  await page.goto(centre("tab=saved"));
  const edited = page.getByTestId("saved-report").filter({ hasText: `${stamp} by assignee` });
  await edited.getByRole("button", { name: `Delete view ${stamp} by assignee` }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(`Delete "${stamp} by assignee"?`);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(edited).toHaveCount(1);
  await edited.getByRole("button", { name: `Delete view ${stamp} by assignee` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByTestId("saved-report").filter({ hasText: `${stamp} by assignee` })).toHaveCount(0);
  await expect(page.getByTestId("saved-report").filter({ hasText: `${stamp} open by status (copy)` })).toHaveCount(1);
});

test("Scheduled: a quarterly schedule; Financial year offered, no custom; History lists a background export", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.goto(generateUrl());
  await page.getByText("Email this to me regularly").click();
  const often = page.getByLabel("How often");
  const options = await often.locator("option").allInnerTexts();
  expect(options).toEqual(["Every day", "Every week", "Every month", "Every quarter (April, July, October, January)", "Every financial year"]);
  await often.selectOption("YEARLY");
  await expect(page.getByLabel("Month", { exact: true })).toHaveValue("4");
  await often.selectOption("QUARTERLY");
  await page.getByLabel("Day of month").fill("5");
  await page.getByRole("button", { name: "Schedule", exact: true }).click();
  await expect(page.getByText(/^Scheduled\. It is emailed to you/)).toBeVisible();
  await page.getByTestId("report-tab-scheduled").click();
  await expect(page.getByTestId("schedule-row").filter({ hasText: "Task register (Task Analytics)" }).first()).toContainText("On day 5 of April, July, October and January");

  // A background export, then History.
  await page.goto(generateUrl());
  await page.getByText("Large export in the background").click();
  await page.getByRole("button", { name: "Make the export" }).click();
  await expect(page.getByText(/Being made\./)).toBeVisible();
  await page.goto(centre("tab=history"));
  await expect(page.getByTestId("history-row").filter({ hasText: "Task register (Task Analytics)" }).filter({ hasText: "Background export" }).first()).toBeVisible();
});

test("accessibility (axe WCAG 2.2 AA once motion has settled) and no sideways page scroll at 1440 and 390 px (screenshots when asked)", async ({ page, context }) => {
  test.setTimeout(240_000);
  await as(context, "E2E_ADMIN");
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const pages: [string, string][] = [
    ["generate-catalogue", centre("tab=generate")],
    ["generate-report", `${generateUrl()}&group=assignee&agg=count`],
    ["saved", centre("tab=saved")],
    ["scheduled", centre("tab=scheduled")],
    ["history", centre("tab=history")],
  ];
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    for (const [name, url] of pages) {
      await page.goto(url);
      await expect(page.getByTestId("report-centre")).toBeVisible();
      await noSidewaysScroll(page);
      await motionSettled(page);
      const result = await new AxeBuilder({ page }).include("[data-testid='analytics-shell']").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
      expect(result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`), `${name} at ${width}`).toEqual([]);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/report-centre-${name}-${width === 390 ? "phone-390" : "desktop-1440"}.png`, fullPage: true });
    }
  }
});
