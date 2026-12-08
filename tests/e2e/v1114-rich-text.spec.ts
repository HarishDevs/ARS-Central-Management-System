import fs from "node:fs";
import path from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { chooseDate, db, raisePurchase, sessionCookie, userIdByLogin } from "./db";

// v1.114.0 (owner, 7 Dec 2026: "in description, comments and wherever long
// text is used it should show all the formatting options while editing, and
// while viewing it should show like that too"). On the real screens:
// formatting written with the toolbar shows formatted (light and dark), a
// hostile value stored behind the app's back stays inert, the decision
// comment keeps its formatting on the approval levels, a ticket description
// is formatted, and on a phone the toolbar folds behind "All formatting
// options". Screenshots for the owner go to SHOTS when it is set.
test.describe.configure({ mode: "serial" });

const SHOTS = process.env.V1114_SHOTS ?? "";
const stamp = Date.now().toString(36);
let requestPath = "";

async function as(context: BrowserContext, loginId: string, theme?: "dark" | "light") {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
  if (theme) await context.addCookies([{ name: "ars_theme", value: theme, domain: "localhost", path: "/" }]);
}
async function shot(page: Page, name: string, locator?: import("@playwright/test").Locator) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  if (locator) await locator.screenshot({ path: path.join(SHOTS, name) });
  else await page.screenshot({ path: path.join(SHOTS, name), fullPage: false });
}
// Any script that runs from stored text would set this or open a dialog.
async function guard(page: Page): Promise<() => Promise<void>> {
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  return async () => {
    expect(dialogs).toEqual([]);
    expect(await page.evaluate(() => (window as unknown as { __xss?: unknown }).__xss)).toBeUndefined();
  };
}

test("a comment written with the toolbar shows formatted on the request", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  await page.setViewportSize({ width: 1366, height: 900 });
  requestPath = await raisePurchase(page, `Rich text ${stamp}`);
  const editor = page.getByRole("textbox", { name: "Add a comment" });
  await editor.click();
  const tools = page.locator("form").filter({ has: editor }).getByRole("toolbar", { name: "Formatting" });
  // v1.116.0 (owner's mockup C, D-683): the Discussion box shows B, I, U, a
  // list and "More formatting" (everything else); tests/e2e/v1116-editor-variants.
  for (const name of [/^Bold/, /^Italic/, /^Underline/, "Bulleted list", "More formatting"]) {
    await expect(tools.getByRole("button", { name }).first()).toBeVisible();
  }
  await editor.pressSequentially("Budget note");
  await editor.press("ControlOrMeta+a");
  await tools.getByRole("button", { name: /^Bold/ }).click();
  await editor.press("End");
  await editor.press("Shift+Enter"); // Enter posts here; Shift+Enter is the new line
  await tools.getByRole("button", { name: "Bulleted list" }).click();
  await editor.pressSequentially("first item");
  await shot(page, "toolbar-light.png", page.locator("form").filter({ has: editor }));
  await page.getByRole("button", { name: "Post comment" }).click();
  const shown = page.locator('[data-testid="rich-text"][data-rich="html"]').filter({ hasText: "first item" });
  await expect(shown.locator("strong")).toHaveText("Budget note");
  await expect(shown.locator("li")).toHaveText("first item");
});

test("a hostile value stored in the database is shown inert", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  const requestId = Number(requestPath.split("/").pop());
  const conn = await db();
  try {
    await conn.query("INSERT INTO request_comments (request_id, author_id, body) VALUES (?, ?, ?)", [
      requestId,
      await userIdByLogin("E2E_REQ"),
      '<p>Safe <strong>words</strong><img src="x" onerror="window.__xss=1"><a href="javascript:window.__xss=2">click</a><script>window.__xss=3</script></p><p style="background:url(javascript:alert(4))" onmouseover="window.__xss=5">hover</p><iframe src="javascript:alert(6)"></iframe>',
    ]);
  } finally {
    await conn.end();
  }
  const check = await guard(page);
  await page.goto(requestPath);
  const shown = page.locator('[data-testid="rich-text"]').filter({ hasText: "Safe words" });
  await expect(shown).toBeVisible();
  await shown.getByText("hover").hover();
  await expect(shown.locator("img, script, iframe")).toHaveCount(0);
  expect(await shown.evaluate((node) => node.innerHTML)).not.toMatch(/onerror|onmouseover|javascript:|url\(/i);
  await check();
});

test("the approver's formatted decision comment keeps its formatting on the levels (dark theme)", async ({ page, context }) => {
  await as(context, "E2E_MGR", "dark");
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(requestPath);
  const comment = page.getByRole("textbox", { name: "Comment", exact: true });
  await comment.click();
  await comment.pressSequentially("Approved within budget");
  await comment.press("ControlOrMeta+a");
  await page.getByTestId("decision-comment").getByRole("button", { name: /^Italic/ }).click();
  await shot(page, "toolbar-dark.png", page.getByTestId("decision-comment"));
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByText(/Approved by Manoj Manager/).first()).toBeVisible();
  await page.reload();
  const formatted = page.locator('[data-testid="rich-text"] em').filter({ hasText: "Approved within budget" }).first();
  await expect(formatted).toBeVisible();
  // Dark theme: the formatted text is light on dark (readable).
  const colour = await page.locator('[data-testid="rich-text"]').filter({ hasText: "Budget note" }).first().evaluate((node) => getComputedStyle(node).color);
  const [r, g, b] = (colour.match(/\d+/g) ?? ["0", "0", "0"]).map(Number);
  expect((r! + g! + b!) / 3).toBeGreaterThan(140);
  await shot(page, "approval-view-dark.png");
  await as(context, "E2E_REQ", "light");
  await page.goto(requestPath);
  await expect(page.locator('[data-testid="rich-text"] em').filter({ hasText: "Approved within budget" }).first()).toBeVisible();
  await shot(page, "approval-view-light.png");
});

test("on a phone the toolbar keeps its main buttons and the rest is in More formatting", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(requestPath);
  const editor = page.getByRole("textbox", { name: "Add a comment" });
  await editor.scrollIntoViewIfNeeded();
  await editor.click();
  const tools = page.locator("form").filter({ has: editor }).getByRole("toolbar", { name: "Formatting" });
  await expect(tools.getByRole("button", { name: /^Bold/ })).toBeVisible();
  // v1.116.0 (D-683): the "More formatting" menu replaced v1.114's phone-only fold.
  const more = tools.getByRole("button", { name: "More formatting" });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(tools.getByRole("menu", { name: "More formatting" }).getByRole("menuitem", { name: "Font…" })).toBeVisible();
  await shot(page, "toolbar-mobile.png", page.locator("form").filter({ has: editor }));
});

test("a ticket description is formatted when raised and when shown", async ({ page, context }) => {
  const conn = await db();
  try {
    await conn.query("UPDATE users SET module_access = CONCAT_WS(',', NULLIF(module_access, ''), 'TICKET') WHERE login_id LIKE 'E2E%' AND NOT FIND_IN_SET('TICKET', module_access)");
  } finally {
    await conn.end();
  }
  try {
    const formName = `E2E Rich ticket ${stamp}`;
    await as(context, "E2E_SUPER");
    await page.goto("/admin/setup/ticket-forms");
    await page.getByLabel("Name", { exact: true }).fill(formName);
    await page.getByLabel(/^Code/).fill(`E2E_RICH_${stamp.toUpperCase()}`);
    await page.getByRole("button", { name: "Create type" }).click();
    await expect(page).toHaveURL(/\/admin\/setup\/ticket-forms\/\d+/);
    const setup = page.getByTestId("ticket-form-setup");
    // IT Software: the IT Hardware dashboard's counts belong to v1550-tickets.
    await setup.getByLabel("Category").selectOption({ label: "IT Software" });
    await setup.getByRole("combobox", { name: "Coordinators" }).fill("Manoj");
    await setup.getByRole("option", { name: /Manoj Manager/ }).first().click();
    await setup.getByRole("button", { name: "Save" }).click();
    await expect(page.getByTestId("toast-region").getByText(/Saved: IT Software, 1 coordinator/)).toBeVisible();
    await page.getByRole("button", { name: "Save draft" }).click();
    await page.getByRole("button", { name: "Publish version 1" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Publish version 1" }).click();
    await expect(page.getByText(/Version 1 is live. New records use it/)).toBeVisible();

    await as(context, "E2E_REQ");
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto("/users/tickets/new");
    await page.getByRole("link", { name: new RegExp(formName) }).click();
    const form = page.getByTestId("raise-ticket");
    await form.getByLabel(/^Subject/).fill(`Rich ticket ${stamp}`);
    const description = form.getByRole("textbox", { name: /Issue Description/ });
    await description.click();
    const tools = form.getByRole("toolbar", { name: "Formatting" }).first();
    // v1.116.0 (D-683): a long-text field picks the paragraph style from its "Normal" chip.
    await form.getByTestId("rich-chips").first().getByRole("button", { name: "Paragraph style: Normal" }).click();
    await form.getByRole("dialog", { name: "Paragraph style" }).getByRole("button", { name: "Heading 3" }).click();
    await description.pressSequentially("Laptop will not start");
    await description.press("Enter");
    await tools.getByRole("button", { name: "Numbered list" }).click();
    await description.pressSequentially("Pressed the power button");
    await description.press("Enter");
    await description.pressSequentially("Tried another charger");
    await chooseDate(page, form.getByLabel("Required date"), new Date(Date.now() + 330 * 60_000 + 86_400_000).toISOString().slice(0, 10));
    await form.getByRole("button", { name: "Raise ticket" }).click();
    await expect(page).toHaveURL(/\/users\/tickets\/\d+\?raised=1/);
    const shown = page.locator('[data-testid="rich-text"][data-rich="html"]').filter({ hasText: "Laptop will not start" });
    await expect(shown.locator("h3")).toHaveText("Laptop will not start");
    await expect(shown.locator("ol > li")).toHaveCount(2);
    await shot(page, "ticket-view.png");
    // The list shows the words only, never tags.
    await page.goto("/users/tickets");
    await expect(page.locator("main")).not.toContainText("<h3>");
  } finally {
    const reset = await db();
    try {
      await reset.query("UPDATE users SET module_access = TRIM(BOTH ',' FROM REPLACE(CONCAT(',', module_access, ','), ',TICKET,', ',')) WHERE login_id LIKE 'E2E%' AND FIND_IN_SET('TICKET', module_access)");
    } finally {
      await reset.end();
    }
  }
});
