import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { RowDataPacket } from "mysql2/promise";
import { db, sessionCookie, toReviewStep } from "./db";

// v1.121.0 (owner, 23 Dec 2026; D-714..D-718): Super Admin "Roll back to
// step…" and "Undo last decision" in the control panel. A three-step request
// (Manager → HOD → IT) raised by E2E_REQ is approved by Manager and HOD; Sam
// Super rolls it back to step 2 (HOD), the HOD approves again, then the HOD's
// decision is undone. The requester and the approver see it on the request.
// The server checks are in tests/integration/v1121-rollback.int.test.ts.
const tag = Date.now().toString(36).toUpperCase();
const SHOTS = process.env.E2E_SHOTS_DIR ?? null;
const title = `Rollback sample ${tag}`;

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}
async function axe(page: Page) {
  await page.waitForLoadState("networkidle");
  // As v1810 (TD-016): audit from the top, so no control sits half under the sticky top bar
  // (Show more scrolls the page; target-size would count that scroll position).
  await page.evaluate(() => window.scrollTo(0, 0));
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return result.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical").map((violation) => `${violation.id}: ${violation.nodes.slice(0, 3).map((node) => node.target.join(" ")).join(" | ")}`);
}
// Screenshots of the part that matters (a full page repeats the sticky header).
async function shot(part: import("@playwright/test").Locator, name: string) {
  if (SHOTS) await part.screenshot({ path: `${SHOTS}/${name}.png` });
}
const history = (page: Page) => page.locator('section[aria-labelledby="history"]');

async function threeStepTemplate(): Promise<number> {
  const conn = await db();
  try {
    const [rows] = await conn.query<RowDataPacket[]>("SELECT id, login_id FROM users WHERE login_id IN ('E2E_REQ', 'E2E_MGR', 'E2E_HOD', 'E2E_ADMIN')");
    const idOf = (login: string) => Number(rows.find((row) => row.login_id === login)?.id);
    const stages = [
      { kind: "STEP", step: { id: "mgr", label: "Manager", approvers: { kind: "PEOPLE", userIds: [idOf("E2E_MGR")] }, rule: "ALL" } },
      { kind: "STEP", step: { id: "hod", label: "HOD", approvers: { kind: "PEOPLE", userIds: [idOf("E2E_HOD")] }, rule: "ALL" } },
      { kind: "STEP", step: { id: "it", label: "IT check", approvers: { kind: "PEOPLE", userIds: [idOf("E2E_ADMIN")] }, rule: "ALL" } },
    ];
    await conn.query("INSERT INTO approval_templates (user_id, name, spec_json) VALUES (?, 'E2E Rollback', ?) ON DUPLICATE KEY UPDATE spec_json = VALUES(spec_json)", [idOf("E2E_REQ"), JSON.stringify({ stages })]);
    const [found] = await conn.query<RowDataPacket[]>("SELECT id FROM approval_templates WHERE user_id = ? AND name = 'E2E Rollback'", [idOf("E2E_REQ")]);
    return Number(found[0]!.id);
  } finally {
    await conn.end();
  }
}
async function approveAs(page: Page, context: BrowserContext, login: string, requestPath: string) {
  await as(context, login);
  await page.goto(requestPath);
  const buttons = page.getByTestId("decision-buttons");
  await buttons.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(buttons).toHaveCount(0);
}
async function openControl(page: Page, requestPath: string) {
  await page.goto(`/superadmin/control/request/${requestPath.split("/").pop()}`);
  await expect(page.getByTestId("control-item")).toBeVisible();
}

test.describe.configure({ mode: "serial" });

test("roll back to step 2 of 3, then undo the last decision; requester and approver see it", async ({ page, context }) => {
  const templateId = await threeStepTemplate();
  await as(context, "E2E_REQ");
  await page.goto(`/users/custom?template=${templateId}`);
  await page.locator("#c-title").fill(title);
  await toReviewStep(page);
  await page.getByTestId("action-bar").getByRole("button", { name: "Submit request" }).click();
  await page.waitForURL(/\/users\/requests\/\d+\?submitted=1/);
  const requestPath = new URL(page.url()).pathname;
  await approveAs(page, context, "E2E_MGR", requestPath);
  await approveAs(page, context, "E2E_HOD", requestPath);

  // Super Admin: the steps reached, in route order, with who decided; what was set off.
  await as(context, "E2E_SUPER");
  await openControl(page, requestPath);
  await page.getByTestId("rollback-open").click();
  const form = page.getByTestId("rollback");
  const steps = form.getByTestId("rollback-step");
  await expect(steps).toHaveCount(3);
  await expect(steps.nth(0)).toContainText("1. Manager");
  await expect(steps.nth(0)).toContainText("Approved by Manoj Manager");
  await expect(steps.nth(1)).toContainText("2. HOD");
  await expect(steps.nth(1)).toContainText("Approved by Harini HOD");
  await expect(steps.nth(2)).toContainText("3. IT check");
  await expect(steps.nth(2)).toContainText("Waiting now");
  await expect(form.getByTestId("rollback-impact")).toContainText("A rollback undoes none of this");
  await form.getByRole("radio", { name: /2\. HOD/ }).check();
  await form.getByLabel("Reason").fill("HOD must check the revised quote");
  expect(await axe(page)).toEqual([]);
  await shot(form, "rollback-dialog-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await shot(form, "rollback-dialog-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await form.getByRole("button", { name: "Roll back" }).click();
  // v1.125.0 (D-752): it asks once more, with the step chosen and the reason.
  await expect(page.getByTestId("control-confirm-summary")).toContainText("Roll back to: 2. HOD");
  await expect(page.getByTestId("control-confirm-summary")).toContainText("Reason: HOD must check the revised quote");
  await page.getByRole("alertdialog").getByRole("button", { name: "Yes, roll back" }).click();
  await expect(page.getByText("Rolled back. The timeline shows it, and the people involved are told.")).toBeVisible();

  // The requester: the rollback line with the round; the HOD's earlier approval marked rolled back.
  await as(context, "E2E_REQ");
  await page.goto(requestPath);
  await expect(page.getByText(/Rolled back to "HOD" by Super Admin \(Sam Super\), round 2: HOD must check the revised quote/).first()).toBeVisible();
  // The older entries are under Show more: the HOD's earlier approval is tagged.
  await page.getByTestId("timeline-more").click();
  await expect(page.locator('[data-rolled-back="true"]').first()).toBeVisible();
  await expect(page.locator('[data-rolled-back="true"]').filter({ hasText: "Harini HOD" }).first()).toContainText("Rolled back");
  await expect(page.locator('[data-rolled-back="true"]').filter({ hasText: "Manoj Manager" })).toHaveCount(0);
  expect(await axe(page)).toEqual([]);
  await expect(page.getByText("Rolled back by Super Admin; the details didn't change.")).toBeVisible();
  await page.locator('[data-rolled-back="true"]').first().scrollIntoViewIfNeeded();
  await shot(history(page), "rollback-timeline-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await page.getByTestId("timeline-more").click();
  await expect(page.locator('[data-rolled-back="true"]').first()).toBeVisible();
  await page.locator('[data-rolled-back="true"]').first().scrollIntoViewIfNeeded();
  await shot(history(page), "rollback-timeline-dark");
  await page.emulateMedia({ colorScheme: "light" });

  // The HOD is asked again, and approves again.
  await approveAs(page, context, "E2E_HOD", requestPath);

  // Undo last decision: shows whose decision it undoes.
  await as(context, "E2E_SUPER");
  await openControl(page, requestPath);
  await page.getByTestId("undo-decision-open").click();
  const undo = page.getByTestId("undo-decision");
  await expect(undo.getByTestId("undo-decision-summary")).toContainText("Approved by Harini HOD");
  await expect(undo.getByTestId("undo-decision-summary")).toContainText("HOD");
  await undo.getByLabel("Reason").fill("Approved before the quote arrived");
  await shot(undo, "undo-dialog-light");
  await undo.getByRole("button", { name: "Undo decision" }).click();
  await expect(page.getByTestId("control-confirm-summary")).toContainText("Approved by Harini HOD");
  await page.getByRole("alertdialog").getByRole("button", { name: "Yes, undo decision" }).click();
  await expect(page.getByText("Decision undone. The approver is asked again, and the timeline shows it.")).toBeVisible();

  // The approver sees it waiting for them again, with the reason on the timeline.
  await as(context, "E2E_HOD");
  await page.goto(requestPath);
  await expect(page.getByTestId("decision-buttons").getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  await expect(page.getByText(/Super Admin \(Sam Super\) undid Harini HOD's approval at "HOD"; Harini HOD decides again \(round 2\): Approved before the quote arrived/).first()).toBeVisible();
  await shot(history(page), "undo-timeline-light");
});
