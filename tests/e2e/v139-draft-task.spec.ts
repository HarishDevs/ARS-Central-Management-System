import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { db, sessionCookie, userIdByLogin, fillDue, motionSettled } from "./db";

// D-238 (owner's Asana screenshots): the Draft task's toolbar: + (more),
// Formatting, Emoji, @mention, Attach a file or paste an image, the due date
// and repeat, collaborators beside Create task, and "/" for the menu. The
// panel is taller than wide and grows a step at a time with the screen.
const stamp = Date.now().toString(36);

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}
async function openDraft(page: Page) {
  const create = page.getByTestId("create-menu");
  await expect(async () => {
    if ((await create.getByRole("button", { name: "Create" }).getAttribute("aria-expanded")) !== "true") await create.getByRole("button", { name: "Create" }).click();
    await expect(create.getByRole("menuitem", { name: /^Task/ })).toBeVisible({ timeout: 1000 });
  }).toPass();
  await create.getByRole("menuitem", { name: /^Task/ }).click();
  const dialog = page.getByTestId("create-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}
async function query<T>(sql: string, params: unknown[]): Promise<T[]> {
  const conn = await db();
  try {
    const [rows] = await conn.query(sql, params);
    return rows as T[];
  } finally {
    await conn.end();
  }
}

// D-259 supersedes D-238's shape on computers: below 1024 px the panel sits at
// the bottom, taller than wide; on a computer it is a centred card with the
// task details and the task settings side by side, inside the window.
test("Create task: a tall panel on smaller screens, a centred two-column card on a computer", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  await page.setViewportSize({ width: 900, height: 800 });
  await page.goto("/users/work/my-tasks");
  const draft = await openDraft(page);
  await motionSettled(page);
  const small = (await draft.boundingBox())!;
  expect(small.height).toBeGreaterThan(small.width);
  expect(small.height).toBeLessThanOrEqual(800 - 32 + 1);
  await page.getByTestId("create-dialog").getByRole("button", { name: "Close" }).click();
  for (const viewport of [
    { width: 1366, height: 900 },
    { width: 1700, height: 1000 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto("/users/work/my-tasks");
    const dialog = await openDraft(page);
    await motionSettled(page); // v1.89.0 (D-424): measured once the window has finished opening
    const box = (await dialog.boundingBox())!;
    expect(box.width).toBeGreaterThan(box.height * 0.9);
    expect(Math.abs(box.x + box.width / 2 - viewport.width / 2)).toBeLessThanOrEqual(2);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    await expect(page.getByTestId("create-dialog").getByRole("complementary", { name: "Task settings" })).toBeVisible();
    await page.getByTestId("create-dialog").getByRole("button", { name: "Close" }).click();
  }
});

test("formatting, / menu, emoji, @mention, a file and a collaborator reach the task", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto("/users/work/my-tasks");
  const dialog = await openDraft(page);
  const title = `Draft tools ${stamp}`;
  await dialog.getByLabel("Task name").fill(title);
  // v1.54.7 (owner): the description is formatted as you type, like an email:
  // its own toolbar (lists, bold…, emoji, @mention).
  const description = dialog.getByRole("textbox", { name: "Description" });
  const tools = dialog.getByTestId("create-description-editor").getByRole("toolbar", { name: "Formatting" });
  await description.click();
  // v1.54.9 (owner): Bold, Italic, Underline show; "+" opens the rest.
  for (const name of [/^Bold/, /^Italic/, /^Underline/]) await expect(tools.getByRole("button", { name })).toBeVisible();
  // v1.116.0 (owner's mockup B, D-683): a long-text field shows the main
  // buttons, the style chips and "More formatting" for the rest.
  await expect(tools.getByRole("button", { name: "Bulleted list" })).toBeVisible();
  await expect(tools.getByRole("button", { name: "More formatting" })).toBeVisible();
  await expect(dialog.getByTestId("create-description-editor").getByTestId("rich-chips")).toBeVisible();
  await tools.getByRole("button", { name: "Bulleted list" }).click();
  await description.pressSequentially("Steps count the coils");
  await expect(description.locator("li")).toContainText("Steps count the coils");
  await description.press("Enter");
  await description.press("Enter"); // out of the list
  await tools.getByRole("button", { name: /^Bold/ }).click();
  await description.pressSequentially("bold text");
  await tools.getByRole("button", { name: /^Bold/ }).click();
  await expect(description.locator("b, strong").first()).toHaveText("bold text");

  // Emoji.
  await tools.getByRole("button", { name: "More formatting" }).click();
  await dialog.getByRole("menuitem", { name: "Emoji…" }).click();
  await dialog.getByRole("dialog", { name: "Emoji…" }).getByRole("button", { name: /^Insert/ }).first().click();

  // Typing @ and a name offers people; the pick becomes a mention.
  await description.pressSequentially(" ask @Manoj");
  await dialog.getByRole("listbox", { name: "Mention someone" }).getByRole("option", { name: /Manoj Manager/ }).first().click();
  await expect(description).toContainText("@Manoj Manager");

  await fillDue(dialog);
  // Attach a file (an image pasted is staged the same way).
  await dialog.getByLabel("Choose files to attach").setInputFiles({ name: `note-${stamp}.txt`, mimeType: "text/plain", buffer: Buffer.from("Coil count sheet") });
  await expect(dialog.getByTestId("draft-files")).toContainText(`note-${stamp}.txt`);

  // A collaborator.
  await dialog.getByRole("button", { name: "Add collaborators" }).click();
  await dialog.getByRole("combobox", { name: "Search people to add as collaborators" }).fill("Sam");
  await dialog.getByRole("option", { name: /Sam Super/ }).click();
  // v1.46.0 (owner): choosing a person closes the list.
  await expect(dialog.getByTestId("collaborators-editor")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Edit collaborators (1)" })).toBeVisible();
  await page.screenshot({ path: "test-results/draft-task-toolbar.png" });

  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect(page).toHaveURL(/\/users\/work\/my-tasks\?task=\d+/);
  const id = Number(new URL(page.url()).searchParams.get("task"));

  // The description keeps its formatting and the mention, shown as data.
  const pane = page.getByTestId("task-pane");
  await expect(pane.getByTestId("rich-text").locator("li")).toContainText("Steps count the coils");
  await expect(pane.getByTestId("rich-text").locator("strong")).toHaveText("bold text");
  await expect(pane.getByTestId("rich-text")).toContainText("@Manoj Manager");
  await expect(pane.getByTestId("rich-text")).not.toContainText("user:");

  // Mentioned and chosen people follow the task; the file is on it.
  const [manoj, sam] = await Promise.all([userIdByLogin("E2E_MGR"), userIdByLogin("E2E_SUPER")]);
  await expect.poll(async () => (await query<{ user_id: number }>("SELECT user_id FROM task_followers WHERE task_id = ?", [id])).map((row) => row.user_id).sort()).toEqual(expect.arrayContaining([manoj, sam]));
  await expect.poll(async () => (await query<{ n: number }>("SELECT COUNT(*) AS n FROM record_files WHERE entity_type = 'TASK' AND entity_id = ?", [id]))[0]?.n).toBe(1);
  await page.goto(`/users/tasks/${id}`);
  await expect(page.getByText(`note-${stamp}.txt`).first()).toBeVisible();
});

test("the + menu and the file limits", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto("/users/work/my-tasks");
  const dialog = await openDraft(page);
  await dialog.getByRole("button", { name: "More" }).click();
  const more = dialog.getByRole("menu", { name: "More" });
  // v1.48.2 (owner): no "Task with a form" way out of the window any more.
  await expect(more.getByRole("menuitem", { name: "Task with a form" })).toHaveCount(0);
  await more.getByRole("menuitem", { name: "Set a due date" }).click();
  await expect(dialog.getByRole("textbox", { name: "Due date", exact: true })).toBeVisible();
  const six = Array.from({ length: 11 }, (_, index) => ({ name: `f${index}-${stamp}.txt`, mimeType: "text/plain", buffer: Buffer.from(`file ${index}`) }));
  await dialog.getByLabel("Choose files to attach").setInputFiles(six);
  await expect(dialog.getByRole("alert")).toContainText("Attach at most 10 files.");
  await expect(dialog.getByTestId("draft-files").getByRole("listitem")).toHaveCount(10);
});
