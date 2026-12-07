import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { RowDataPacket } from "mysql2/promise";
import { db, raisePurchase, sessionCookie, userIdByLogin } from "./db";

// v1.113.0 (owner, 7 Dec 2026):
// - D-655..D-658: Approval Management (Classic) shows pending approvals by
//   priority (rows) and the raiser's department (columns) with totals; every
//   number opens the Request Register with exactly those requests; a 30-day
//   trend; empty-free here (a seeded Critical request), dark mode, phone.
// - D-659: a Link (URL) field is a safe link (new tab, noopener noreferrer);
//   a javascript: value stays plain text.
// - D-660..D-662: a request sent back for changes and not answered for more
//   than 2 working days is in the requester's overdue report (own section).
// The requests are raised from the E2E Purchase template (each its own
// custom workflow version, so adding fields to that version touches nothing
// else) and binned afterwards. Names and addresses are made up.
const tag = Date.now().toString(36).toUpperCase();
const SHOTS = process.env.E2E_SHOTS_DIR ?? null;
const titles = { matrix: `Sample pending matrix ${tag}`, sent: `Sample sent back ${tag}` };
const requestIds: number[] = [];
let superId = 0;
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

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  // Raise both requests as E2E_REQ through the app, as a person would.
  const context = await browser.newContext();
  const page = await context.newPage();
  await as(context, "E2E_REQ");
  requestIds.push(idOf(await raisePurchase(page, titles.matrix)));
  requestIds.push(idOf(await raisePurchase(page, titles.sent)));
  await context.close();

  const connection = await db();
  try {
    superId = await userIdByLogin("E2E_SUPER");
    const [before] = await connection.query<RowDataPacket[]>("SELECT value FROM user_settings WHERE user_id = ? AND setting_key = 'ui.workspace_view'", [superId]);
    classicBefore = before[0] ? String(before[0].value) : null;
    await connection.query("INSERT INTO user_settings (user_id, setting_key, value) VALUES (?, 'ui.workspace_view', 'CLASSIC') ON DUPLICATE KEY UPDATE value = 'CLASSIC'", [superId]);
    // A priority, a link and a would-be script link on the first request's own form version.
    const fields = [
      { key: "priority", label: "Priority", type: "CHOICE", required: false, options: ["Critical", "Most Important", "Important", "Normal"] },
      { key: "website", label: "Supplier website", type: "URL", required: false },
      { key: "evil", label: "Other link", type: "URL", required: false },
    ];
    for (const [id, values] of [
      [requestIds[0]!, { priority: "Critical", website: "https://example.com/spec", evil: "javascript:alert(1)" }],
      [requestIds[1]!, {}],
    ] as const) {
      const [[request]] = await connection.query<RowDataPacket[]>("SELECT workflow_version_id FROM approval_requests WHERE id = ?", [id]);
      await connection.query("UPDATE workflow_versions SET form_json = JSON_MERGE_PRESERVE(COALESCE(form_json, JSON_ARRAY()), CAST(? AS JSON)) WHERE id = ?", [JSON.stringify(fields), request!.workflow_version_id]);
      await connection.query("UPDATE approval_requests SET form_data_json = JSON_MERGE_PATCH(form_data_json, CAST(? AS JSON)) WHERE id = ?", [JSON.stringify(values), id]);
    }
    // The second request: sent back by E2E_MGR ten days ago (well past 2 working days).
    const mgr = await userIdByLogin("E2E_MGR");
    const at = new Date(Date.now() - 10 * 86_400_000).toISOString();
    await connection.query(
      "UPDATE approval_requests SET status = 'CHANGES_REQUIRED', state_json = JSON_SET(COALESCE(state_json, JSON_OBJECT()), '$.changesRequested', JSON_OBJECT('at', ?, 'by', ?, 'nodeId', 'mgr')) WHERE id = ?",
      [at, mgr, requestIds[1]],
    );
  } finally {
    await connection.end();
  }
});

test.afterAll(async () => {
  const connection = await db();
  try {
    if (requestIds.length) await connection.query("UPDATE approval_requests SET deleted_at = CURRENT_TIMESTAMP WHERE id IN (?)", [requestIds]);
    if (classicBefore === null) await connection.query("DELETE FROM user_settings WHERE user_id = ? AND setting_key = 'ui.workspace_view'", [superId]);
    else await connection.query("UPDATE user_settings SET value = ? WHERE user_id = ? AND setting_key = 'ui.workspace_view'", [classicBefore, superId]);
  } finally {
    await connection.end();
  }
});

test("the matrix: priority rows × the raiser's department, totals, and each number opens exactly those requests", async ({ page, context }) => {
  await as(context, "E2E_SUPER");
  await page.setViewportSize({ width: 1366, height: 1000 });
  await page.goto("/users/menu/approvals?scope=ORGANISATION");
  const matrix = page.getByTestId("pending-matrix");
  await expect(matrix.getByRole("heading", { name: "Pending approvals by priority and department" })).toBeVisible();
  const table = matrix.getByTestId("pending-matrix-table");
  for (const row of ["Critical", "Most Important", "Important", "Normal", "Total"]) await expect(table.getByRole("rowheader", { name: row, exact: true })).toBeVisible();
  await expect(table.getByRole("columnheader", { name: "Total", exact: true })).toBeVisible();
  await expect(matrix.getByTestId("pending-matrix-scopes").getByRole("link", { name: /organisation/i })).toHaveAttribute("aria-current", "page");

  // The Critical total opens the register with view=pending_all and priority=Critical; its count = the cell.
  const critical = table.locator('tr[data-priority="Critical"] td').last();
  const value = Number((await critical.innerText()).replace(/\D/g, ""));
  expect(value).toBeGreaterThanOrEqual(1);
  const link = critical.getByTestId("pending-matrix-link");
  await expect(link).toHaveAttribute("href", /view=pending_all/);
  await expect(link).toHaveAttribute("href", /priority=Critical/);
  await expect(page.getByTestId("pending-trend")).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await shot(page, "pending-matrix-light");

  await link.click();
  await expect(page).toHaveURL(/tab=register.*view=pending_all|view=pending_all.*tab=register/);
  await expect(page.getByTestId("register-total")).toContainText(`${value} request`);
  await expect(page.getByTestId("approval-register")).toContainText(titles.matrix);
  await expect(page.getByTestId("approval-register")).not.toContainText(titles.sent);

  // The grand total opens every pending request in the scope, and the counts agree.
  await page.goto("/users/menu/approvals?scope=ORGANISATION");
  const total = page.getByTestId("pending-matrix-table").locator('tr[data-priority="total"] td').last();
  const all = Number((await total.innerText()).replace(/\D/g, ""));
  await total.getByTestId("pending-matrix-link").click();
  await expect(page.getByTestId("register-total")).toContainText(`${all} request`);
});

test("the matrix in dark mode and on a phone: the table scrolls inside its box, the priority column stays", async ({ page, context }) => {
  await as(context, "E2E_SUPER");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 1366, height: 1000 });
  await page.goto("/users/menu/approvals?scope=ORGANISATION");
  await expect(page.getByTestId("pending-matrix-table")).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await shot(page, "pending-matrix-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/users/menu/approvals?scope=ORGANISATION");
  const first = page.getByTestId("pending-matrix-table").getByRole("rowheader", { name: "Critical", exact: true });
  await expect(first).toBeVisible();
  await expect(first).toHaveCSS("position", "sticky");
  await noSidewaysScroll(page);
  await shot(page, "pending-matrix-375");
});

test("a Link field is a safe link; a javascript: value stays plain text", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  await page.goto(`/users/requests/${requestIds[0]}`);
  const link = page.getByTestId("field-link").filter({ hasText: "https://example.com/spec" });
  await expect(link).toHaveAttribute("href", "https://example.com/spec");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect(page.getByText("javascript:alert(1)")).toBeVisible();
  expect(await page.locator('a[href^="javascript:" i]').count()).toBe(0);
  await link.scrollIntoViewIfNeeded();
  await shot(page, "link-field", false);
});

test("the requester's overdue report has Sent Back for Changes: who, when, days waiting", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  await page.goto("/users/overdue");
  const report = page.getByTestId("overdue-report");
  const section = report.locator('[data-module="SENT_BACK"]').first();
  await expect(section).toBeVisible();
  await expect(section).toContainText("Sent Back for Changes");
  await expect(section).toContainText(titles.sent);
  await expect(section).toContainText("Days Waiting");
  await expect(section).toContainText(/1\d days|9 days|10 days/);
  expect(await axe(page)).toEqual([]);
  await section.scrollIntoViewIfNeeded();
  await shot(page, "overdue-sent-back");
  const pdf = await page.request.get("/api/overdue-report/pdf");
  expect(pdf.status()).toBe(200);
});
