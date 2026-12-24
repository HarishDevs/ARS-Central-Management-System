import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { RowDataPacket } from "mysql2/promise";
import { db, sessionCookie, toReviewStep } from "./db";

// v1.125.0 (owner, 24 Dec 2026; D-743..D-752): Super Admin → Control → a
// request, grouped into Steps / Approvers / Dates / Details / Status / Files &
// comments; every change asks once more with a plain summary. A three-step
// request (Manager → Finance [Harini HOD + Elena Admin, all] → Final [Manoj])
// raised by E2E_REQ is approved by the Manager; Sam Super renames Finance,
// makes it "any one", removes Elena from it, removes the Final step, hides a
// comment, holds and resumes it; Harini's approval then finishes it.
// The server checks are in tests/integration/v1125-sa-modify.int.test.ts.
const tag = Date.now().toString(36).toUpperCase();
const SHOTS = process.env.E2E_SHOTS_DIR ?? null;
const title = `SA modify sample ${tag}`;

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
async function shots(page: Page, part: import("@playwright/test").Locator, name: string) {
  await shot(part, `${name}-light`);
  await page.emulateMedia({ colorScheme: "dark" });
  await shot(part, `${name}-dark`);
  await page.emulateMedia({ colorScheme: "light" });
}

// Its own data (CI shards run on fresh databases).
async function threeStepTemplate(): Promise<number> {
  const conn = await db();
  try {
    const [rows] = await conn.query<RowDataPacket[]>("SELECT id, login_id FROM users WHERE login_id IN ('E2E_REQ', 'E2E_MGR', 'E2E_HOD', 'E2E_ADMIN')");
    const idOf = (login: string) => Number(rows.find((row) => row.login_id === login)?.id);
    const stages = [
      { kind: "STEP", step: { id: "mgr", label: "Manager", approvers: { kind: "PEOPLE", userIds: [idOf("E2E_MGR")] }, rule: "ALL" } },
      { kind: "STEP", step: { id: "fin", label: "Finance", approvers: { kind: "PEOPLE", userIds: [idOf("E2E_HOD"), idOf("E2E_ADMIN")] }, rule: "ALL" } },
      { kind: "STEP", step: { id: "end", label: "Final", approvers: { kind: "PEOPLE", userIds: [idOf("E2E_MGR")] }, rule: "ALL" } },
    ];
    await conn.query("INSERT INTO approval_templates (user_id, name, spec_json) VALUES (?, 'E2E SA modify', ?) ON DUPLICATE KEY UPDATE spec_json = VALUES(spec_json)", [idOf("E2E_REQ"), JSON.stringify({ stages })]);
    const [found] = await conn.query<RowDataPacket[]>("SELECT id FROM approval_templates WHERE user_id = ? AND name = 'E2E SA modify'", [idOf("E2E_REQ")]);
    return Number(found[0]!.id);
  } finally {
    await conn.end();
  }
}
async function addComment(requestId: number, login: string, body: string) {
  const conn = await db();
  try {
    const [rows] = await conn.query<RowDataPacket[]>("SELECT id FROM users WHERE login_id = ?", [login]);
    await conn.query("INSERT INTO request_comments (request_id, author_id, body) VALUES (?, ?, ?)", [requestId, Number(rows[0]!.id), body]);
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
// Open a change, fill it, apply, check the summary it asks with, confirm.
async function apply(page: Page, testId: string, reason: string, fill: (form: import("@playwright/test").Locator) => Promise<void>, expectInSummary: (string | RegExp)[], done: string, shotName?: string) {
  await page.getByTestId(`${testId}-open`).click();
  const form = page.getByTestId(testId);
  await fill(form);
  await form.getByLabel("Reason").fill(reason);
  await form.locator('button[type="submit"]').click();
  const summary = page.getByTestId("control-confirm-summary");
  for (const text of expectInSummary) await expect(summary).toContainText(text);
  await expect(summary).toContainText(`Reason: ${reason}`);
  if (shotName) await shots(page, page.getByRole("alertdialog"), shotName);
  await page.getByRole("alertdialog").getByRole("button", { name: /^Yes, / }).click();
  await expect(page.getByText(done)).toBeVisible();
}

test.describe.configure({ mode: "serial" });

test("the grouped Control page: rename, rule, remove an approver, remove a step, hide a comment, hold and resume", async ({ page, context }) => {
  const templateId = await threeStepTemplate();
  await as(context, "E2E_REQ");
  await page.goto(`/users/custom?template=${templateId}`);
  await page.locator("#c-title").fill(title);
  await toReviewStep(page);
  await page.getByTestId("action-bar").getByRole("button", { name: "Submit request" }).click();
  await page.waitForURL(/\/users\/requests\/\d+\?submitted=1/);
  const requestPath = new URL(page.url()).pathname;
  const requestId = Number(requestPath.split("/").pop());
  await approveAs(page, context, "E2E_MGR", requestPath);
  await addComment(requestId, "E2E_HOD", "Sample note with a phone number 90000 00000");

  await as(context, "E2E_SUPER");
  await page.goto(`/superadmin/control/request/${requestId}`);
  const groups = page.getByTestId("control-groups");
  await expect(groups).toBeVisible();
  for (const name of ["Steps", "Approvers", "Dates", "Details", "Status", "Files & comments"]) await expect(groups.getByRole("heading", { name, exact: true })).toBeVisible();
  await expect(groups).toContainText("Only this request’s route changes.");
  await expect(groups).not.toContainText("\\u20"); // no escape shown as text
  expect(await axe(page)).toEqual([]);
  await shots(page, page.getByTestId("control-item"), "control-grouped");

  // Steps: rename Finance, then "any one of them".
  await apply(
    page,
    "rename-step",
    "Clearer name for the finance team",
    async (form) => {
      await form.getByLabel("Step").selectOption({ label: "Finance (waiting now)" });
      await form.getByLabel("New name").fill("Finance and accounts");
    },
    ["New name: Finance and accounts", 'is called “Finance and accounts” on this request'],
    "Step renamed on this request. The timeline shows it.",
    "rename-confirm",
  );
  await apply(
    page,
    "change-rule",
    "One finance approval is enough here",
    async (form) => {
      await form.getByLabel("Step").selectOption({ label: "Finance and accounts (waiting now)" });
      await form.getByRole("radio", { name: "Any one of them" }).check();
    },
    ["How it decides: Any one of them", "now decides with any one of them (it was all must approve"],
    "The step's rule changed on this request. The timeline shows it.",
  );

  // Approvers: Elena leaves the Finance step (Harini stays).
  await apply(
    page,
    "remove-approver",
    "Elena is on leave this week",
    async (form) => {
      await form.getByRole("button", { name: /Approver to remove/ }).click();
      await page.getByRole("option", { name: /Elena Admin/ }).click();
    },
    [/Approver to remove: Elena Admin/, "is no longer an approver of"],
    "Approver removed from the step. They and the requester are told.",
    "remove-approver-confirm",
  );

  // Steps: the Final step leaves this request's route.
  await apply(
    page,
    "remove-step",
    "Final sign-off is not needed for this amount",
    async (form) => {
      await form.getByLabel("Step").selectOption({ label: "Final (not reached)" });
    },
    ["Step: Final (not reached)", '“Final” leaves this request\'s route'],
    "Step removed from this request's route. The timeline shows it, and the people involved are told.",
    "remove-step-confirm",
  );

  // Files & comments: hide the comment (never deleted).
  await apply(
    page,
    "sa-hide-comment",
    "Personal phone number in a comment",
    async () => {},
    [/Comment: Harini HOD: Sample note/],
    "Comment hidden (never deleted). Its author is told.",
  );

  // Status: hold, then resume.
  await apply(page, "sa-hold", "Waiting for the board meeting", async () => {}, [], "Put on hold. The requester and the approvers are told.");
  await expect(page.getByTestId("control-item").getByText("On hold", { exact: true })).toBeVisible();
  await apply(page, "sa-resume", "The board met; carry on", async () => {}, [], "Resumed. The requester and the approvers are told.");

  // The requester: the changes on the timeline, the hidden comment without its text, the journey without "Final".
  await as(context, "E2E_REQ");
  await page.goto(requestPath);
  // The older entries are under Show more.
  await page.getByTestId("timeline-more").click();
  await expect(page.getByText(/Changed by Super Admin \(Sam Super\): renamed the step "Finance" to "Finance and accounts"/).first()).toBeVisible();
  await expect(page.getByText(/Changed by Super Admin \(Sam Super\): removed the step "Final" from this request's route/).first()).toBeVisible();
  await expect(page.getByTestId("comment-hidden")).toHaveText("Hidden by Super Admin.");
  await expect(page.getByText("Sample note with a phone number")).toHaveCount(0);
  const journey = page.getByTestId("approval-road");
  await expect(journey).toContainText("Finance and accounts");
  await expect(journey).not.toContainText("Final");
  await shots(page, journey, "journey-after-changes");

  // Super Admin still sees the hidden comment's text and why.
  await as(context, "E2E_SUPER");
  await page.goto(requestPath);
  await expect(page.getByTestId("comment-hidden-note")).toContainText("Personal phone number in a comment");

  // Harini's approval is enough now (any one), and there is no Final step: approved.
  await approveAs(page, context, "E2E_HOD", requestPath);
  await as(context, "E2E_REQ");
  await page.goto(requestPath);
  await expect(page.getByTestId("journey-status")).toContainText(/Approved/);
});

test("general pages: Help and the User Guide topics describe the grouped changes", async ({ page, context }) => {
  await page.goto("/privacy");
  await expect(page.getByText(/hidden by the Super Admin/).first()).toBeVisible();
  await as(context, "E2E_MGR");
  await page.goto("/users/help");
  await expect(page.getByText("Changed by Super Admin").first()).toBeVisible();
  await expect(page.getByText("Hidden by Super Admin").first()).toBeVisible();
});
