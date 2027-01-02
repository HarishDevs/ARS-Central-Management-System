import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { RowDataPacket } from "mysql2/promise";
import { db, sessionCookie, toReviewStep } from "./db";

// v1.124.0 (owner, 24 Dec 2026; D-735..D-741): Super Admin → Control → a
// request. "Add an approver" lists only people the server accepts for the
// chosen step; "Add a step" puts a new approval step on this request's route.
// A two-step request (Manager → Final approval) raised by E2E_REQ is approved by
// the Manager; Sam Super adds "Finance check" (Elena Admin) before the waiting
// "Final approval". Elena sees it in Waiting for me and approves; then the HOD.
// The server checks are in tests/integration/v1124-add-step.int.test.ts.
const tag = Date.now().toString(36).toUpperCase();
const SHOTS = process.env.E2E_SHOTS_DIR ?? null;
const title = `Add step sample ${tag}`;

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}
async function axe(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => window.scrollTo(0, 0));
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return result.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical").map((violation) => `${violation.id}: ${violation.nodes.slice(0, 3).map((node) => node.target.join(" ")).join(" | ")}`);
}
async function shot(part: import("@playwright/test").Locator, name: string) {
  if (SHOTS) await part.screenshot({ path: `${SHOTS}/${name}.png` });
}

// Its own data (CI shards run on fresh databases): a two-step template for E2E_REQ.
async function twoStepTemplate(): Promise<number> {
  const conn = await db();
  try {
    const [rows] = await conn.query<RowDataPacket[]>("SELECT id, login_id FROM users WHERE login_id IN ('E2E_REQ', 'E2E_MGR', 'E2E_HOD')");
    const idOf = (login: string) => Number(rows.find((row) => row.login_id === login)?.id);
    const stages = [
      { kind: "STEP", step: { id: "mgr", label: "Manager", approvers: { kind: "PEOPLE", userIds: [idOf("E2E_MGR")] }, rule: "ALL" } },
      { kind: "STEP", step: { id: "fin", label: "Final approval", approvers: { kind: "PEOPLE", userIds: [idOf("E2E_HOD")] }, rule: "ALL" } },
    ];
    await conn.query("INSERT INTO approval_templates (user_id, name, spec_json) VALUES (?, 'E2E Add step', ?) ON DUPLICATE KEY UPDATE spec_json = VALUES(spec_json)", [idOf("E2E_REQ"), JSON.stringify({ stages })]);
    const [found] = await conn.query<RowDataPacket[]>("SELECT id FROM approval_templates WHERE user_id = ? AND name = 'E2E Add step'", [idOf("E2E_REQ")]);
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

test.describe.configure({ mode: "serial" });

test("Add an approver offers only people who can be added; Add a step before the waiting step; the flow carries on", async ({ page, context }) => {
  const templateId = await twoStepTemplate();
  await as(context, "E2E_REQ");
  await page.goto(`/users/custom?template=${templateId}`);
  await page.locator("#c-title").fill(title);
  await toReviewStep(page);
  await page.getByTestId("action-bar").getByRole("button", { name: "Submit request" }).click();
  await page.waitForURL(/\/users\/requests\/\d+\?submitted=1/);
  const requestPath = new URL(page.url()).pathname;
  await approveAs(page, context, "E2E_MGR", requestPath);

  await as(context, "E2E_SUPER");
  await page.goto(`/superadmin/control/request/${requestPath.split("/").pop()}`);
  await expect(page.getByTestId("control-item")).toBeVisible();

  // Add an approver: no one who can't approve (Sita Staff), no one already on the step (Harini HOD), not the requester.
  await page.getByTestId("add-approver-open").click();
  const addApprover = page.getByTestId("add-approver");
  await expect(addApprover.getByTestId("add-approver-hint")).toContainText("Only people who can approve");
  await addApprover.getByRole("button", { name: /Approver to add/ }).click();
  const offered = await page.getByRole("listbox").getByRole("option").allInnerTexts();
  expect(offered.join(" ")).toContain("Elena Admin");
  expect(offered.join(" ")).not.toContain("Sita Staff");
  expect(offered.join(" ")).not.toContain("Harini HOD");
  expect(offered.join(" ")).not.toContain("Ravi Requester");
  await page.keyboard.press("Escape");
  await shot(addApprover, "add-approver-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await shot(addApprover, "add-approver-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await addApprover.getByRole("button", { name: "Cancel" }).click();

  // Add a step: before the waiting "Final approval", with a plain summary first.
  await page.getByTestId("add-step-open").click();
  const addStep = page.getByTestId("add-step");
  await addStep.getByTestId("add-step-name").fill("Finance check");
  await addStep.getByRole("combobox", { name: /^Approvers/ }).fill("Elena");
  await page.getByRole("option", { name: /Elena Admin/ }).click();
  await addStep.getByTestId("add-step-place").selectOption({ label: "Before “Final approval” (waiting now)" });
  await expect(addStep.getByTestId("add-step-summary")).toContainText('"Finance check" goes before "Final approval", which is waiting now');
  await expect(addStep).toContainText("use Roll back to step first");
  await addStep.getByLabel("Reason").fill("Finance must check this amount");
  expect(await axe(page)).toEqual([]);
  await shot(addStep, "add-step-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await shot(addStep, "add-step-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await addStep.getByRole("button", { name: "Add step" }).click();
  // v1.125.0 (D-752): it asks once more, repeating "What happens" and the reason.
  await expect(page.getByTestId("control-confirm-summary")).toContainText('"Finance check" goes before "Final approval"');
  await expect(page.getByTestId("control-confirm-summary")).toContainText("Reason: Finance must check this amount");
  await page.getByRole("alertdialog").getByRole("button", { name: "Yes, add step" }).click();
  await expect(page.getByText("Step added to this request. The timeline shows it, and the people involved are told.")).toBeVisible();
  // Roll back lists the steps reached, the new one included; "Final approval" went back to waiting (not reached now).
  await page.getByTestId("rollback-open").click();
  await expect(page.getByTestId("rollback").getByTestId("rollback-step")).toHaveText([/1\. Manager/, /2\. Finance check.*Waiting now/]);
  await page.getByTestId("rollback").getByRole("button", { name: "Cancel" }).click();

  // The requester sees the new step on the journey and the reason on the timeline.
  await as(context, "E2E_REQ");
  await page.goto(requestPath);
  await expect(page.getByText(/Changed by Super Admin \(Sam Super\): added the step "Finance check" before "Final approval"/).first()).toBeVisible();
  const journey = page.getByTestId("approval-road");
  await expect(journey).toContainText("Finance check");
  await expect(journey).toContainText("Final approval");
  await shot(journey, "journey-added-step-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await shot(journey, "journey-added-step-dark");
  await page.emulateMedia({ colorScheme: "light" });

  // Elena: in Waiting for me; approves. Then the HOD is asked again and approves.
  await as(context, "E2E_ADMIN");
  await page.goto("/users/queue");
  await expect(page.getByTestId("queue-list")).toContainText(title);
  await approveAs(page, context, "E2E_ADMIN", requestPath);
  await approveAs(page, context, "E2E_HOD", requestPath);
  await as(context, "E2E_REQ");
  await page.goto(requestPath);
  await expect(page.getByTestId("journey-status")).toContainText(/Approved/);
});

test("general pages: Help, privacy and terms describe Add a step", async ({ page, context }) => {
  await page.goto("/privacy");
  // v1.127.0 moved the privacy policy's date to 27 December 2026.
  // v1.131.0 (Template Hub) moved the privacy and terms dates to 2 January 2027.
  await expect(page.getByText("Effective 2 January 2027")).toBeVisible();
  await expect(page.getByText(/A request whose steps the Super Admin changed/)).toBeVisible();
  await page.goto("/terms");
  await expect(page.getByText(/adding an approval step to that one request/)).toBeVisible();
  await as(context, "E2E_MGR");
  await page.goto("/users/help");
  await expect(page.getByText("Step added by Super Admin").first()).toBeVisible();
});
