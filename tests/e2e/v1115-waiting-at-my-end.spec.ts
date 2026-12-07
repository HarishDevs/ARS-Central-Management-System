import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { RowDataPacket } from "mysql2/promise";
import { db, raisePurchase, sessionCookie, userIdByLogin } from "./db";

// v1.115.0 (owner, 7 Dec 2026; D-675..D-682): "Waiting at my end" on
// Approval Management (Classic → Approvals) for the approver E2E_MGR: chips
// (All, Pending, Hold, Changes requested) with counts in the address; the
// matrix has the requester's department in rows and priority in columns with
// totals; each number opens the list holding exactly those items; the
// due-date chart with Today, overdue shading and Show as a table; dark mode;
// 375 px without sideways scroll. Three requests are raised as E2E_REQ (each
// on its own custom workflow version), one is put on hold and one sent back by
// E2E_MGR, and all are binned afterwards. Names are made up.
const tag = Date.now().toString(36).toUpperCase();
const SHOTS = process.env.E2E_SHOTS_DIR ?? null;
const titles = { pending: `Sample waiting ${tag}`, hold: `Sample held ${tag}`, changes: `Sample sent back ${tag}` };
const requestIds: number[] = [];
let mgrId = 0;
let classicBefore: string | null = null;

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}
async function axe(page: Page) {
  await page.waitForLoadState("networkidle");
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return result.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical").map((violation) => `${violation.id}: ${violation.nodes.slice(0, 3).map((node) => node.target.join(" ")).join(" | ")}`);
}
async function noSidewaysScroll(page: Page) {
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  expect(scroll, "the page scrolls sideways").toBeLessThanOrEqual(client + 1);
}
async function shot(page: Page, name: string, fullPage = true) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage });
}
const idOf = (path: string) => Number(path.split("/").pop());
const numberIn = async (locator: import("@playwright/test").Locator) => Number((await locator.innerText()).replace(/\D/g, ""));

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await as(context, "E2E_REQ");
  for (const title of [titles.pending, titles.hold, titles.changes]) requestIds.push(idOf(await raisePurchase(page, title)));
  await context.close();

  const connection = await db();
  try {
    mgrId = await userIdByLogin("E2E_MGR");
    const [before] = await connection.query<RowDataPacket[]>("SELECT value FROM user_settings WHERE user_id = ? AND setting_key = 'ui.workspace_view'", [mgrId]);
    classicBefore = before[0] ? String(before[0].value) : null;
    await connection.query("INSERT INTO user_settings (user_id, setting_key, value) VALUES (?, 'ui.workspace_view', 'CLASSIC') ON DUPLICATE KEY UPDATE value = 'CLASSIC'", [mgrId]);
    const priority = { key: "priority", label: "Priority", type: "CHOICE", required: false, options: ["Critical", "Most Important", "Important", "Normal"] };
    for (const [id, value] of [
      [requestIds[0]!, "Critical"],
      [requestIds[1]!, "Important"],
      [requestIds[2]!, "Normal"],
    ] as const) {
      const [[request]] = await connection.query<RowDataPacket[]>("SELECT workflow_version_id FROM approval_requests WHERE id = ?", [id]);
      await connection.query("UPDATE workflow_versions SET form_json = JSON_ARRAY_APPEND(COALESCE(form_json, JSON_ARRAY()), '$', CAST(? AS JSON)) WHERE id = ?", [JSON.stringify(priority), request!.workflow_version_id]);
      await connection.query("UPDATE approval_requests SET form_data_json = JSON_SET(form_data_json, '$.priority', ?) WHERE id = ?", [value, id]);
    }
    // The first: due two days ago (overdue in the chart).
    await connection.query("UPDATE approval_tasks SET due_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 DAY) WHERE request_id = ? AND approver_id = ? AND status = 'PENDING'", [requestIds[0], mgrId]);
    // The second: put on hold by E2E_MGR at their step.
    const [[held]] = await connection.query<RowDataPacket[]>("SELECT node_id FROM approval_tasks WHERE request_id = ? AND approver_id = ? AND status = 'PENDING' LIMIT 1", [requestIds[1], mgrId]);
    await connection.query("UPDATE approval_requests SET status = 'ON_HOLD', state_json = JSON_SET(state_json, '$.status', 'ON_HOLD', '$.hold', JSON_OBJECT('nodeId', ?, 'by', ?, 'at', ?)) WHERE id = ?", [held!.node_id, mgrId, new Date().toISOString(), requestIds[1]]);
    // The third: sent back by E2E_MGR yesterday (the requester has not resubmitted).
    await connection.query(
      "UPDATE approval_tasks SET status = 'CHANGES_REQUESTED', decided_by = ?, decided_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY), comment = 'Add the quote' WHERE request_id = ? AND approver_id = ? AND status = 'PENDING'",
      [mgrId, requestIds[2], mgrId],
    );
    await connection.query("UPDATE approval_requests SET status = 'CHANGES_REQUIRED' WHERE id = ?", [requestIds[2]]);
  } finally {
    await connection.end();
  }
});

test.afterAll(async () => {
  const connection = await db();
  try {
    if (requestIds.length) await connection.query("UPDATE approval_requests SET deleted_at = CURRENT_TIMESTAMP WHERE id IN (?)", [requestIds]);
    if (classicBefore === null) await connection.query("DELETE FROM user_settings WHERE user_id = ? AND setting_key = 'ui.workspace_view'", [mgrId]);
    else await connection.query("UPDATE user_settings SET value = ? WHERE user_id = ? AND setting_key = 'ui.workspace_view'", [classicBefore, mgrId]);
  } finally {
    await connection.end();
  }
});

test("transposed matrix: departments in rows, priorities in columns; chips switch the numbers and keep the address", async ({ page, context }) => {
  await as(context, "E2E_MGR");
  await page.setViewportSize({ width: 1366, height: 1000 });
  await page.goto("/users/menu/approvals");
  const block = page.getByTestId("pending-matrix");
  await expect(block.getByRole("heading", { name: "Waiting at my end" })).toBeVisible();
  await expect(page.getByText("Whole organisation")).toHaveCount(0);
  const chips = block.getByTestId("pending-matrix-chips");
  for (const name of ["All", "Pending", "Hold", "Changes requested"]) await expect(chips.getByRole("link", { name: new RegExp(`^${name}`) })).toBeVisible();
  await expect(chips.locator('[data-kind="pending"]')).toHaveAttribute("aria-current", "page");
  const table = block.getByTestId("pending-matrix-table");
  for (const column of ["Department", "Critical", "Most Important", "Important", "Normal", "Total"]) await expect(table.getByRole("columnheader", { name: column, exact: true })).toBeVisible();
  await expect(table.getByRole("rowheader", { name: "Total", exact: true })).toBeVisible();
  const chipCount = async (kind: string) => numberIn(chips.locator(`[data-kind="${kind}"] [data-testid="chip-count"]`));
  const grandTotal = () => table.locator('tr[data-department="total"] td[data-priority="total"]');
  const counts = { all: await chipCount("all"), pending: await chipCount("pending"), hold: await chipCount("hold"), changes: await chipCount("changes") };
  expect(counts.pending).toBeGreaterThanOrEqual(1);
  expect(counts.hold).toBeGreaterThanOrEqual(1);
  expect(counts.changes).toBeGreaterThanOrEqual(1);
  expect(counts.all).toBe(counts.pending + counts.hold + counts.changes);
  expect(await numberIn(grandTotal())).toBe(counts.pending);
  expect(await axe(page)).toEqual([]);
  await shot(page, "matrix-pending");

  for (const kind of ["hold", "changes", "all"] as const) {
    await chips.locator(`[data-kind="${kind}"]`).click();
    await expect(page).toHaveURL(new RegExp(`kind=${kind}`));
    await expect(page.getByTestId("pending-matrix")).toHaveAttribute("data-kind", kind);
    expect(await numberIn(grandTotal())).toBe(counts[kind]);
    await shot(page, `matrix-${kind}`);
  }
  // Under All the numbers are not links (no single list holds the three kinds).
  await expect(table.getByTestId("pending-matrix-link")).toHaveCount(0);
});

test("each number opens the list holding exactly those items", async ({ page, context }) => {
  await as(context, "E2E_MGR");
  await page.goto("/users/menu/approvals");
  const total = () => page.getByTestId("pending-matrix-table").locator('tr[data-department="total"] td[data-priority="total"]');
  const pending = await numberIn(total());
  await total().getByTestId("pending-matrix-link").click();
  await expect(page).toHaveURL(/\/users\/queue\?show=waiting/);
  await expect(page.getByTestId("queue-footer")).toContainText(`${pending.toLocaleString("en-IN")} of`);
  // Narrowed to this run's requests (the list pages at 25).
  await page.goto(`${page.url()}&q=${tag}`);
  await expect(page.getByTestId("queue-list")).toContainText(titles.pending);
  await expect(page.getByTestId("queue-list")).not.toContainText(titles.hold);

  await page.goto("/users/menu/approvals?kind=hold");
  const importantHold = page.getByTestId("pending-matrix-table").locator('tr[data-department="total"] td[data-priority="Important"]');
  await importantHold.getByTestId("pending-matrix-link").click();
  await expect(page).toHaveURL(/show=myhold.*priority=Important/);
  await page.goto(`${page.url()}&q=${tag}`);
  await expect(page.getByTestId("queue-list")).toContainText(titles.hold);
  await expect(page.getByTestId("queue-list")).not.toContainText(titles.pending);

  await page.goto("/users/menu/approvals?kind=changes");
  const changes = await numberIn(total());
  await total().getByTestId("pending-matrix-link").click();
  await expect(page).toHaveURL(/\/users\/queue\/sent-back/);
  await expect(page.getByTestId("sent-back")).toContainText(titles.changes);
  expect(await page.getByTestId("sent-back-row").count()).toBe(changes);
});

test("the due-date chart: Today, overdue days, table view; dark mode; 375 px without sideways scroll", async ({ page, context }) => {
  await as(context, "E2E_MGR");
  await page.setViewportSize({ width: 1366, height: 1000 });
  await page.goto("/users/menu/approvals?kind=all");
  const chart = page.getByTestId("pending-trend");
  await expect(chart.locator("figcaption").getByText("By due date")).toBeVisible();
  await expect(chart.getByTestId("line-rule")).toHaveCount(1);
  await expect(chart.getByTestId("line-band")).toHaveCount(1); // the Critical one is two days overdue
  for (const name of ["Pending", "Hold", "Changes requested"]) await expect(chart.locator("figcaption").getByText(name, { exact: true })).toBeVisible();
  await chart.getByText("Show as a table").click();
  await expect(chart.getByRole("columnheader", { name: "Due on" })).toBeVisible();
  await expect(chart.getByRole("rowheader", { name: /\(today\)/ })).toBeVisible();
  await expect(chart.getByRole("rowheader", { name: /\(overdue\)/ }).first()).toBeVisible();
  await shot(page, "chart-all");

  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/users/menu/approvals?kind=all");
  await expect(page.getByTestId("pending-matrix-table")).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await shot(page, "dark-all");

  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/users/menu/approvals");
  const first = page.getByTestId("pending-matrix-table").getByRole("rowheader").first();
  await expect(first).toBeVisible();
  await expect(first).toHaveCSS("position", "sticky");
  await noSidewaysScroll(page);
  await shot(page, "phone-375");
});
