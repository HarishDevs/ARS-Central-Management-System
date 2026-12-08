import fs from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { dropCustomDraft, purchaseTemplateId, raisePurchase, sessionCookie } from "./db";
import { createProject } from "./work-helpers";

// v1.116.0 (owner, 8 Dec 2026: "redesign the tabs like this", three dark
// mockups; D-683): the rich-text editor's three looks on the real screens.
//   A composer   (a task's comment box): Undo Redo | B I U lists, More formatting;
//                footer Attach, @, Emoji, "Enter to send", round Send.
//   B field      (the custom approval's Details): + Align, chips Normal / Default
//                font / Size / Line spacing; footer Attach, Picture, Table, Link,
//                "Rich text enabled". Enter is a new line.
//   C discussion (the approval's Discussion): B I U list, More formatting; header
//                count pill; "@mention" placeholder; square Send.
// Enter sends in A and C, Shift+Enter adds a line; "More formatting" is a real
// menu (arrow keys, Escape). axe (WCAG 2.2 AA) in light and dark, and a 375 px
// phone. Screenshots for the owner go to V1116_SHOTS when it is set.
test.describe.configure({ mode: "serial" });

const SHOTS = process.env.V1116_SHOTS ?? "";
const stamp = Date.now().toString(36);
let requestPath = "";
let taskPath = "";

async function as(context: BrowserContext, loginId: string, theme: "dark" | "light" = "light") {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId), { name: "ars_theme", value: theme, domain: "localhost", path: "/" }]);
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
// The editor's outer box (RichEditor) carries data-testid and data-variant; the inner .rt-editor has no test id.
const card = (page: Page, variant: "composer" | "field" | "discussion") => page.locator(`[data-testid][data-variant="${variant}"]`).first();

test("B, a long-text field: toolbar, style chips, More formatting menu, footer; Enter is a new line", async ({ page, context }) => {
  for (const theme of ["light", "dark"] as const) {
    await as(context, "E2E_REQ", theme);
    await page.setViewportSize({ width: 1366, height: 900 });
    await dropCustomDraft("E2E_REQ");
    await page.goto(`/users/custom?template=${await purchaseTemplateId()}`);
    const box = card(page, "field");
    const editor = box.getByRole("textbox", { name: "Details", exact: true });
    await editor.click();
    const tools = box.getByRole("toolbar", { name: "Formatting" });
    for (const name of [/^Undo/, /^Redo/, /^Bold/, /^Italic/, /^Underline/, "Bulleted list", "Numbered list", "Align", "More formatting"]) await expect(tools.getByRole("button", { name }).first()).toBeVisible();
    const chips = box.getByTestId("rich-chips");
    for (const name of ["Paragraph style: Normal", "Font: Default font", "Font size: Size", "Line spacing: Line spacing"]) await expect(chips.getByRole("button", { name })).toBeVisible();
    const footer = box.getByTestId("rich-footer");
    for (const name of [/^Attach/, "Picture", "Table", "Link"]) await expect(footer.getByRole("button", { name }).first()).toBeVisible();
    await expect(footer).toContainText("Rich text enabled");
    if (theme === "light") {
      // Enter is a new line in a field (it never submits the form).
      await editor.pressSequentially("Line one");
      await editor.press("Enter");
      await editor.pressSequentially("Line two");
      await expect(editor.locator("p")).toHaveCount(2);
      await expect(page).toHaveURL(/\/users\/custom/);
      // A chip opens its picker; the choice applies and the chip says it.
      await editor.press("ControlOrMeta+a");
      await chips.getByRole("button", { name: "Font: Default font" }).click();
      const fonts = box.getByRole("dialog", { name: "Font" });
      await expect(fonts.getByRole("button", { name: "Georgia" })).toBeVisible();
      await shot("b-chip-font-open-light.png", box);
      await fonts.getByRole("button", { name: "Georgia" }).click();
      await expect(chips.getByRole("button", { name: "Font: Georgia" })).toBeVisible();
      await chips.getByRole("button", { name: "Paragraph style: Normal" }).click();
      await shot("b-chip-style-open-light.png", box);
      await box.getByRole("dialog", { name: "Paragraph style" }).getByRole("button", { name: "Heading 2" }).click();
      await expect(editor.locator("h2").first()).toBeVisible();
      await chips.getByRole("button", { name: "Font size: Size" }).click();
      await box.getByRole("dialog", { name: "Font size" }).getByRole("button", { name: "18", exact: true }).click();
      await expect(chips.getByRole("button", { name: "Font size: 18" })).toBeVisible();
      await chips.getByRole("button", { name: "Line spacing: Line spacing" }).click();
      await box.getByRole("dialog", { name: "Line spacing" }).getByRole("button", { name: "1.5" }).click();
      await expect(chips.getByRole("button", { name: "Line spacing: 1.5" })).toBeVisible();
      // The menu: every other option; arrow keys move, Escape closes and returns focus.
      const more = tools.getByRole("button", { name: "More formatting" });
      await more.click();
      const menu = box.getByRole("menu", { name: "More formatting" });
      await expect(menu).toBeVisible();
      for (const name of ["Strikethrough", "Font colour…", "Highlight colour…", "Checklist", "Quote", "Templates…", "Special characters…", "Emoji…", "HTML source…", "Preview…"]) await expect(menu.getByRole("menuitem", { name })).toBeVisible();
      expect(await menu.getByRole("menuitem").count()).toBeGreaterThan(20);
      await expect(menu.getByRole("menuitem").first()).toBeFocused();
      await shot("b-more-menu-open-light.png", page);
      await page.keyboard.press("ArrowDown");
      await expect(menu.getByRole("menuitem").nth(1)).toBeFocused();
      await page.keyboard.press("End");
      await expect(menu.getByRole("menuitem").last()).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(more).toBeFocused();
      // A menu item with a panel: Back returns to the list.
      await more.click();
      await menu.getByRole("menuitem", { name: "Font colour…" }).click();
      const panel = box.getByRole("dialog", { name: "Font colour…" });
      await expect(panel.getByRole("button", { name: "Colour #c62828" })).toBeVisible();
      await panel.getByRole("button", { name: "Back" }).click();
      await expect(menu).toBeVisible();
      await page.keyboard.press("Escape");
      await axe(page, "[data-testid='step-details']", "B light");
      await shot("b-field-light.png", box);
    } else {
      await axe(page, "[data-testid='step-details']", "B dark");
      await shot("b-field-dark.png", box);
      await tools.getByRole("button", { name: "More formatting" }).click();
      await shot("b-more-menu-open-dark.png", page);
      await page.keyboard.press("Escape");
    }
  }
  await dropCustomDraft("E2E_REQ");
});

test("C, the approval Discussion: header count, @mention placeholder, Enter posts, Shift+Enter is a new line", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  await page.setViewportSize({ width: 1366, height: 900 });
  requestPath = await raisePurchase(page, `Editor variants ${stamp}`);
  const section = page.locator("section[aria-labelledby='discussion-title']");
  await expect(section.getByTestId("discussion-count")).toHaveText("No comments yet");
  const box = card(page, "discussion");
  const editor = box.getByRole("textbox", { name: "Add a comment" });
  // The placeholder shows "@mention" in the accent colour.
  await expect(box.getByTestId("rt-placeholder")).toContainText("Add a comment or @mention someone...");
  await expect(box.getByTestId("rt-placeholder").locator("span.text-primary-600")).toHaveText("@mention");
  const tools = box.getByRole("toolbar", { name: "Formatting" });
  for (const name of [/^Bold/, /^Italic/, /^Underline/, "Bulleted list", "More formatting"]) await expect(tools.getByRole("button", { name })).toBeVisible();
  await expect(tools.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
  const footer = box.getByTestId("rich-footer");
  for (const name of [/^Attach/, "Mention someone", "Emoji", "Post comment"]) await expect(footer.getByRole("button", { name })).toBeVisible();
  await axe(page, "section[aria-labelledby='discussion-title']", "C light");
  await shot("c-discussion-light.png", section);

  // Empty: Enter does nothing. Then Shift+Enter makes a second line and Enter posts.
  await editor.click();
  await editor.press("Enter");
  await expect(section.getByTestId("discussion-count")).toHaveText("No comments yet");
  await editor.pressSequentially("First line");
  await editor.press("Shift+Enter");
  await editor.pressSequentially("Second line");
  await expect(editor.locator("p")).toHaveCount(2);
  await editor.press("Enter");
  const posted = page.getByTestId("request-comment").filter({ hasText: "First line" });
  await expect(posted).toBeVisible();
  await expect(posted.locator("p").filter({ hasText: "Second line" })).toHaveCount(1);
  await expect(section.getByTestId("discussion-count")).toHaveText("1 comment");
  await expect(editor).toHaveText("");

  // The Emoji picker and the Send button.
  await footer.getByRole("button", { name: "Emoji" }).click();
  await box.getByRole("dialog", { name: "Emoji" }).getByRole("button", { name: /^Insert/ }).first().click();
  await editor.pressSequentially(" by the button");
  await footer.getByRole("button", { name: "Post comment" }).click();
  await expect(page.getByTestId("request-comment").filter({ hasText: "by the button" })).toBeVisible();
  await expect(section.getByTestId("discussion-count")).toHaveText("2 comments");

  await as(context, "E2E_REQ", "dark");
  await page.goto(requestPath);
  await axe(page, "section[aria-labelledby='discussion-title']", "C dark");
  await shot("c-discussion-dark.png", page.locator("section[aria-labelledby='discussion-title']"));
});

test("A, the comment composer on a task: toolbar, footer, Enter sends, Shift+Enter, Send button", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  await page.setViewportSize({ width: 1366, height: 900 });
  const projectUrl = await createProject(page, `Editor variants ${stamp}`);
  const add = page.getByRole("rowgroup", { name: "To do" }).getByLabel("Add a task");
  await add.fill(`Composer check ${stamp}`);
  await add.press("Enter");
  await page.goto(projectUrl);
  await page.getByTestId("task-row").filter({ hasText: `Composer check ${stamp}` }).getByRole("link").first().click();
  await page.getByTestId("task-pane").getByRole("link", { name: "Open full page" }).click();
  await expect(page).toHaveURL(/\/users\/tasks\/\d+$/);
  taskPath = new URL(page.url()).pathname;

  const box = page.locator("form[aria-label='New comment']").locator("[data-testid='rich-editor'][data-variant='composer']");
  const editor = box.getByRole("textbox", { name: "Add a comment" });
  await expect(editor).toHaveAttribute("aria-keyshortcuts", /Enter/);
  const tools = box.getByRole("toolbar", { name: "Formatting" });
  for (const name of [/^Undo/, /^Redo/, /^Bold/, /^Italic/, /^Underline/, "Bulleted list", "Numbered list", "More formatting"]) await expect(tools.getByRole("button", { name })).toBeVisible();
  const footer = box.getByTestId("rich-footer");
  for (const name of [/^Attach/, "Mention someone", "Emoji", "Comment"]) await expect(footer.getByRole("button", { name, exact: name === "Comment" })).toBeVisible();
  await expect(footer).toContainText("Enter to send");
  await expect(box.locator("p.is-editor-empty").first()).toHaveAttribute("data-placeholder", "Write a comment or use @ to mention someone...");
  await axe(page, "form[aria-label='New comment']", "A light");
  await shot("a-composer-light.png", page.locator("form[aria-label='New comment']"));

  // @ opens the mention list from the footer.
  await editor.click();
  await footer.getByRole("button", { name: "Mention someone" }).click();
  await expect(page.getByRole("listbox", { name: "Mention someone" })).toBeVisible();
  await page.keyboard.press("Escape");
  await editor.press("ControlOrMeta+a");
  await editor.press("Delete");

  await editor.pressSequentially("Composer first");
  await editor.press("Shift+Enter");
  await editor.pressSequentially("composer second");
  await editor.press("Enter");
  const comment = page.getByTestId("comment").filter({ hasText: "Composer first" });
  await expect(comment).toBeVisible();
  await expect(comment.locator("p").filter({ hasText: "composer second" })).toHaveCount(1);
  await expect(editor).toHaveText("");

  await editor.pressSequentially("Sent by the round button");
  await footer.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(page.getByTestId("comment").filter({ hasText: "Sent by the round button" })).toBeVisible();

  // The ⋯ menu on the composer holds the chips' choices too.
  await tools.getByRole("button", { name: "More formatting" }).click();
  for (const name of ["Paragraph style…", "Font…", "Font size…", "Line spacing…", "Alignment…", "Link…", "Table…"]) await expect(box.getByRole("menuitem", { name })).toBeVisible();
  await shot("a-more-menu-open-light.png", page);
  await page.keyboard.press("Escape");

  await as(context, "E2E_REQ", "dark");
  await page.goto(taskPath);
  await axe(page, "form[aria-label='New comment']", "A dark");
  await shot("a-composer-dark.png", page.locator("form[aria-label='New comment']"));
});

test("at 375 px every look fits: the toolbar wraps, nothing runs off the screen, targets stay 24 px", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  await page.setViewportSize({ width: 375, height: 812 });
  const fits = async (box: Locator, label: string) => {
    await box.scrollIntoViewIfNeeded();
    const overflow = await box.evaluate((element) => {
      const right = window.innerWidth;
      return [...element.querySelectorAll<HTMLElement>("button")]
        .filter((button) => button.getClientRects().length > 0)
        .flatMap((button) => {
          const rect = button.getBoundingClientRect();
          const problems: string[] = [];
          if (rect.right > right + 1) problems.push(`${button.getAttribute("aria-label") ?? button.textContent} off screen`);
          if (rect.width < 24 || rect.height < 24) problems.push(`${button.getAttribute("aria-label") ?? button.textContent} ${rect.width}x${rect.height}`);
          return problems;
        });
    });
    expect(overflow, label).toEqual([]);
  };
  await page.goto(requestPath);
  const discussion = card(page, "discussion");
  await fits(discussion, "C phone");
  await shot("c-discussion-phone-375.png", page.locator("section[aria-labelledby='discussion-title']"));
  await page.goto(taskPath);
  // On a phone the task's comment box is the dock above the tab bar (v1.46.0): tap it open.
  await page.getByTestId("m-comment-open").click();
  const composer = page.getByTestId("m-comment-dock").locator("[data-testid='rich-editor'][data-variant='composer']").first();
  await composer.getByRole("textbox", { name: "Add a comment" }).click();
  await expect(composer.getByRole("button", { name: "Send" })).toBeVisible();
  await fits(composer, "A phone");
  await composer.getByRole("button", { name: "More formatting" }).click();
  const menu = composer.getByRole("menu", { name: "More formatting" });
  await expect(menu).toBeVisible();
  const box = await menu.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(376);
  await shot("a-more-menu-phone-375.png", page);
  await page.keyboard.press("Escape");
  await dropCustomDraft("E2E_REQ");
  await page.goto(`/users/custom?template=${await purchaseTemplateId()}`);
  const field = card(page, "field");
  await fits(field, "B phone");
  await shot("b-field-phone-375.png", field);
  await dropCustomDraft("E2E_REQ");
  // v1.116.1 (KF-81): on Create task the description box kept shrinking in the phone panel, so the
  // field's footer (Table, Link) spilled over the settings row below and axe found it obscured.
  await page.goto("/users/tasks/new");
  const description = page.getByTestId("create-description-box");
  await expect(description.getByTestId("rich-footer")).toBeVisible();
  await fits(description, "B on Create task phone");
  await axe(page, "[data-testid='create-description-box']", "B on Create task phone");
});
