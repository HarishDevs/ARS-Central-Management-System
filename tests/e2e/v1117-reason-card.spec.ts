import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { dropCustomDraft, phoneLayoutCookie, sessionCookie, toWorkflowStep } from "./db";
import { createProject } from "./work-helpers";

// v1.117.0 (owner's mockup, D-685): every action that asks for a reason shows
// one reason card: a round icon badge, a bold title, a muted subtitle, the
// reason box (rich "reason" layout: Undo Redo | B I U | lists | boxed ⋯; Emoji
// and "n / max" under it; or the plain box where the server keeps plain text)
// and the buttons on the right. A destructive action is the secondary button
// with a danger icon and text; Back is then the primary. Escape (or Back)
// closes the card and puts the focus back on the button that opened it.
// axe (WCAG 2.2 AA, target size included) in light and dark, and a 375 px phone.
// Screenshots for the owner go to V1117_SHOTS when it is set.
test.describe.configure({ mode: "serial" });

const SHOTS = process.env.V1117_SHOTS ?? "";
const stamp = Date.now().toString(36);
let taskPath = "";
let requestPath = "";

async function as(context: BrowserContext, loginId: string, theme: "dark" | "light" = "light", phone = false) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId), { name: "ars_theme", value: theme, domain: "localhost", path: "/" }, ...(phone ? [phoneLayoutCookie()] : [])]);
}
async function shot(name: string, target: Locator | Page) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await target.screenshot({ path: path.join(SHOTS, name), animations: "disabled" });
}
async function axe(page: Page, scope: string, label: string) {
  const result = await new AxeBuilder({ page }).include(scope).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`), label).toEqual([]);
}
async function targets(box: Locator, label: string) {
  const small = await box.evaluate((element) =>
    [...element.querySelectorAll<HTMLElement>("button")]
      .filter((button) => button.getClientRects().length > 0)
      .map((button) => ({ name: button.getAttribute("aria-label") ?? button.textContent?.trim(), rect: button.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width < 24 || rect.height < 24 || rect.right > window.innerWidth + 1)
      .map(({ name, rect }) => `${name} ${Math.round(rect.width)}x${Math.round(rect.height)} right ${Math.round(rect.right)}`),
  );
  expect(small, label).toEqual([]);
}

test("a task's Cancel opens the reason card: header, reason box, counter, Back first, Escape returns the focus", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  await page.setViewportSize({ width: 1366, height: 900 });
  const projectUrl = await createProject(page, `Reason card ${stamp}`);
  const add = page.getByRole("rowgroup", { name: "To do" }).getByLabel("Add a task");
  await add.fill(`Reason check ${stamp}`);
  await add.press("Enter");
  await page.goto(projectUrl);
  await page.getByTestId("task-row").filter({ hasText: `Reason check ${stamp}` }).getByRole("link").first().click();
  await page.getByTestId("task-pane").getByRole("link", { name: "Open full page" }).click();
  await expect(page).toHaveURL(/\/users\/tasks\/\d+$/);
  taskPath = new URL(page.url()).pathname;

  const opener = page.getByRole("button", { name: "Cancel task" });
  await opener.click();
  const card = page.getByTestId("reason-card-cancel");
  await expect(card.getByRole("heading", { name: "Why cancel it?" })).toBeVisible();
  // v1.119.5 (owner, Q-043 → D-703): a task's Cancel reason is optional. This replaces the
  // v1.117 check that it was required (a decided behaviour change, not a weakened test).
  await expect(card).toContainText("Reason (optional)");
  await expect(card).not.toContainText("3 characters or more");
  const box = card.locator("[data-testid='rich-editor'][data-variant='reason']");
  const editor = box.getByRole("textbox", { name: "Why cancel it?" });
  await expect(editor).toBeFocused();
  await expect(editor).not.toHaveAttribute("aria-required", "true");
  const tools = box.getByRole("toolbar", { name: "Formatting" });
  for (const name of [/^Undo/, /^Redo/, /^Bold/, /^Italic/, /^Underline/, "Bulleted list", "Numbered list", "More formatting"]) await expect(tools.getByRole("button", { name })).toBeVisible();
  await expect(tools.getByRole("button", { name: "More formatting" })).toHaveClass(/border/);
  await expect(box.locator(".is-editor-empty")).toHaveAttribute("data-placeholder", "Enter reason for cancellation...");
  const footer = box.getByTestId("rich-footer");
  await expect(footer.getByRole("button", { name: "Emoji" })).toBeVisible();
  await expect(footer.getByTestId("rt-counter")).toHaveText("0 / 2000");
  await editor.pressSequentially("Duplicate");
  await expect(footer.getByTestId("rt-counter")).toHaveText("9 / 2000");
  // Enter is a new line in a reason (nothing is sent).
  await editor.press("Enter");
  await expect(card).toBeVisible();
  // The buttons: the destructive one is secondary with a danger icon; Back (the safe choice) is primary and last.
  const actions = card.getByTestId("reason-actions");
  const names = await actions.getByRole("button").allTextContents();
  expect(names.map((name) => name.trim())).toEqual(["Cancel task", "Back"]);
  await expect(actions.getByRole("button", { name: "Back" })).toHaveClass(/btn-primary/);
  await expect(actions.getByRole("button", { name: "Cancel task" })).toHaveClass(/btn-secondary/);
  await expect(actions.getByRole("button", { name: "Cancel task" })).toHaveClass(/text-danger-600/);
  await targets(card, "task card targets");
  await shot("task-cancel-light.png", card);
  await axe(page, "[data-testid='reason-card-cancel']", "task cancel light");
  // Escape closes it and the focus is back on Cancel task.
  await editor.click();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(opener).toBeFocused();
  // Back does the same.
  await opener.click();
  await page.getByTestId("reason-card-cancel").getByRole("button", { name: "Back" }).click();
  await expect(page.getByTestId("reason-card-cancel")).toHaveCount(0);
  await expect(opener).toBeFocused();

  // Dark: the same card, clean too.
  await as(context, "E2E_REQ", "dark");
  await page.goto(taskPath);
  await page.getByRole("button", { name: "Mark blocked" }).click();
  const block = page.getByTestId("reason-card-block");
  await expect(block.getByRole("heading", { name: "What is blocking it?" })).toBeVisible();
  // Not destructive: Back is secondary and first, the action primary and last.
  expect((await block.getByTestId("reason-actions").getByRole("button").allTextContents()).map((name) => name.trim())).toEqual(["Back", "Mark blocked"]);
  await shot("task-block-dark.png", block);
  await axe(page, "[data-testid='reason-card-block']", "task block dark");
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: "Cancel task" }).click();
  await shot("task-cancel-dark.png", page.getByTestId("reason-card-cancel"));
  await axe(page, "[data-testid='reason-card-cancel']", "task cancel dark");
  await page.getByTestId("reason-card-cancel").getByRole("button", { name: "Back" }).click();
  // Too short: the server's rule stands (3 characters).
  await page.getByRole("button", { name: "Mark blocked" }).click();
  const reason = page.getByTestId("reason-card-block").getByRole("textbox", { name: "What is blocking it?" });
  await reason.pressSequentially("No");
  await page.getByTestId("reason-card-block").getByRole("button", { name: "Mark blocked" }).click();
  await expect(page.getByTestId("reason-card-block")).toContainText(/3 characters or more/);
  await reason.pressSequentially(" vendor quote yet");
  await page.getByTestId("reason-card-block").getByRole("button", { name: "Mark blocked" }).click();
  await expect(page.getByRole("button", { name: "Back in progress" })).toBeVisible();
});

// A custom request from Sam (E2E_STAFF) to Manoj, raised on a computer.
async function raiseForManager(page: Page, context: BrowserContext, title: string) {
  await as(context, "E2E_STAFF");
  await dropCustomDraft("E2E_STAFF");
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto("/users/custom");
  await page.locator("#c-title").fill(title);
  await toWorkflowStep(page);
  const level = page.getByTestId("workflow-level").filter({ visible: true }).last();
  await level.getByLabel("Who approves").selectOption("PEOPLE");
  await level.getByRole("combobox", { name: /People \(search and pick/ }).fill("Manoj");
  await page.getByRole("option", { name: /Manoj Manager/ }).first().click();
  await page.getByTestId("step-next").click();
  await page.getByTestId("action-bar").getByRole("button", { name: "Submit request" }).click();
  await expect(page).toHaveURL(/\/users\/requests\/\d+\?submitted=1/);
  requestPath = new URL(page.url()).pathname;
}

test("an approval's decision in its dialog and its phone drawer: the reason card; the requester's Withdraw card", async ({ page, context }) => {
  await raiseForManager(page, context, `Reason card request ${stamp}`);
  // The requester's Withdraw: a reason card that stays open (a side panel), plain text, 500, Emoji.
  const withdraw = page.getByTestId("reason-card-withdraw");
  await expect(withdraw.getByRole("heading", { name: "Withdraw this request" })).toBeVisible();
  await expect(withdraw.getByTestId("rt-counter")).toHaveText("0 / 500");
  await withdraw.getByRole("textbox", { name: "Reason for withdrawing" }).fill("Raised twice");
  await withdraw.getByRole("button", { name: "Emoji" }).click();
  await withdraw.getByRole("dialog", { name: "Emoji" }).getByRole("button", { name: "Insert 👍" }).click();
  await expect(withdraw.getByRole("textbox", { name: "Reason for withdrawing" })).toHaveValue("Raised twice👍");
  await expect(withdraw.getByTestId("rt-counter")).toHaveText("14 / 500");
  await axe(page, "[data-testid='reason-card-withdraw']", "withdraw light");
  await shot("request-withdraw-light.png", withdraw);

  // The approver: C opens "Ask for changes" as a reason card in a dialog.
  await as(context, "E2E_MGR");
  await page.goto(requestPath);
  await page.locator("body").press("c");
  const dialog = page.getByRole("dialog", { name: "Ask for changes" });
  await expect(dialog).toBeVisible();
  const card = dialog.getByTestId("reason-card-request_changes");
  await expect(card).toContainText("A reason is required.");
  await expect(card.getByTestId("rt-counter")).toHaveText("0 / 2000");
  await expect(card.getByRole("textbox", { name: "Comment" })).toHaveAttribute("aria-required", "true");
  expect((await card.getByTestId("reason-actions").getByRole("button").allTextContents()).map((name) => name.trim())).toEqual(["Back", "Ask for changes"]);
  await targets(dialog, "dialog targets");
  await axe(page, "dialog[open]", "ask for changes light");
  await shot("approval-changes-dialog-light.png", dialog);
  await card.getByRole("button", { name: "Back" }).click();
  await expect(dialog).toBeHidden();

  // On a phone, dark: Reject in the drawer; Reject is the secondary (danger) button, Back the primary.
  await as(context, "E2E_MGR", "dark", true);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(requestPath);
  await page.getByRole("region", { name: "Your decision" }).getByRole("button", { name: "Reject" }).click();
  const drawer = page.getByRole("dialog", { name: "Reject" });
  await expect(drawer).toBeVisible();
  const reject = drawer.getByTestId("reason-card-reject");
  await expect(reject).toContainText("can't be undone");
  await expect(drawer.getByLabel("Comment", { exact: true })).toBeVisible();
  const buttons = reject.getByTestId("reason-actions");
  expect((await buttons.getByRole("button").allTextContents()).map((name) => name.trim())).toEqual(["Reject", "Back"]);
  await expect(buttons.getByRole("button", { name: "Back" })).toHaveClass(/btn-primary/);
  await expect(buttons.getByRole("button", { name: "Reject" })).toHaveClass(/text-danger-600/);
  await targets(drawer, "drawer targets");
  await axe(page, "dialog[open]", "reject drawer dark");
  await shot("approval-reject-drawer-dark-375.png", page);
  // Back closes the drawer; nothing was decided.
  await buttons.getByRole("button", { name: "Back" }).click();
  await expect(drawer).toBeHidden();
  await expect(page.getByRole("region", { name: "Your decision" })).toBeVisible();
});

test("at 375 px the task's reason card fits: toolbar, footer and buttons stay on screen, 24 px targets", async ({ page, context }) => {
  await as(context, "E2E_REQ", "light", true);
  await page.setViewportSize({ width: 375, height: 812 });
  // The blocked task's Cancel card on a phone.
  await page.goto(taskPath);
  // On a phone the actions are in the Task actions sheet.
  await page.getByRole("button", { name: "Task actions" }).click();
  const sheet = page.getByRole("dialog", { name: "Task actions" });
  await sheet.getByRole("button", { name: "Cancel task" }).click();
  const card = sheet.getByTestId("reason-card-cancel");
  await expect(card.getByRole("heading", { name: "Why cancel it?" })).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  await expect(card.getByRole("textbox", { name: "Why cancel it?" })).toBeFocused();
  await targets(card, "cancel card at 375");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await axe(page, "[data-testid='reason-card-cancel']", "cancel light 375");
  await shot("task-cancel-phone-375.png", page);
});

// v1.119.5 (D-703, owner 23 Dec 2026, Q-043 → "make it optional"): Cancel task works with an
// empty box, light and dark; the history shows who cancelled, with no reason line.
// Screenshots for the owner go to V11195_SHOTS when it is set.
test("v1.119.5: Cancel task works with an empty reason box", async ({ page, context }) => {
  const shots = process.env.V11195_SHOTS ?? "";
  const snap = async (name: string, target: Locator) => {
    if (!shots) return;
    fs.mkdirSync(shots, { recursive: true });
    await target.screenshot({ path: path.join(shots, name), animations: "disabled" });
  };
  await page.setViewportSize({ width: 1366, height: 900 });
  // Dark first (look only), then light, where it is cancelled.
  await as(context, "E2E_REQ", "dark");
  await page.goto(taskPath);
  await page.getByRole("button", { name: "Cancel task" }).click();
  let card = page.getByTestId("reason-card-cancel");
  await expect(card).toContainText("Reason (optional)");
  await expect(card.getByTestId("rt-counter")).toHaveText("0 / 2000");
  await expect(card.getByRole("button", { name: "Cancel task" })).toBeEnabled();
  await snap("task-cancel-empty-dark.png", card);
  await axe(page, "[data-testid='reason-card-cancel']", "empty cancel dark");

  await as(context, "E2E_REQ", "light");
  await page.goto(taskPath);
  await page.getByRole("button", { name: "Cancel task" }).click();
  card = page.getByTestId("reason-card-cancel");
  const editor = card.getByRole("textbox", { name: "Why cancel it?" });
  await expect(editor).toBeFocused();
  await expect(card.getByTestId("rt-counter")).toHaveText("0 / 2000");
  const submit = card.getByRole("button", { name: "Cancel task" });
  await expect(submit).toBeEnabled();
  await snap("task-cancel-empty-light.png", card);
  await axe(page, "[data-testid='reason-card-cancel']", "empty cancel light");
  await submit.click();
  await expect(page.getByRole("button", { name: "Cancel task" })).toHaveCount(0);
  await page.goto(taskPath);
  await expect(page.getByText("Cancelled", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel task" })).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(/\bnull\b|\bundefined\b/);
  // Help says so (general pages rule).
  await page.goto("/users/help");
  await expect(page.getByText(/cancelling a task doesn't need a reason/).first()).toBeAttached();
});
