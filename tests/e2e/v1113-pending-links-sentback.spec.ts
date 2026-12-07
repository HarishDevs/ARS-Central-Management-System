import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { RowDataPacket } from "mysql2/promise";
import { db, raisePurchase, sessionCookie, userIdByLogin } from "./db";

// v1.113.0 (owner, 7 Dec 2026):
// - D-655..D-658: the pending approvals matrix was replaced in v1.115.0 by
//   "Waiting at my end" (D-675; tests/e2e/v1115-waiting-at-my-end.spec.ts).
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

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}
async function axe(page: Page) {
  await page.waitForLoadState("networkidle");
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return result.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical").map((violation) => `${violation.id}: ${violation.nodes.slice(0, 3).map((node) => node.target.join(" ")).join(" | ")}`);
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
  } finally {
    await connection.end();
  }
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
