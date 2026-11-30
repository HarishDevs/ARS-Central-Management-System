import { expect, test, type BrowserContext } from "@playwright/test";
import { db, raisePurchase, sessionCookie, userIdByLogin } from "./db";
import { pickPerson } from "./people";
import { createProject } from "./work-helpers";

// v1.96.0 (30 Nov 2026), through the real screens. Owner: "approvers, assignee
// can also add or delete colaborators for approvals or tasks assigned to them"
// (D-481..D-484). The request's approver sees Add people and Remove on the
// Collaborators card; a collaborator who approves nothing only sees Stop
// following. A task's assignee adds and removes collaborators in Share.
test.describe.configure({ mode: "serial" });

const stamp = Date.now().toString(36);
const requestTitle = `Approver adds ${stamp}`;
const taskTitle = `Assignee adds ${stamp}`;
let requestId = 0;
let taskId = 0;

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId, { tourDone: true })]);
}
async function query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const conn = await db();
  try {
    const [rows] = await conn.query(sql, params);
    return rows as T[];
  } finally {
    await conn.end();
  }
}

test("set-up: E2E_REQ raises a two-level purchase (Manoj Manager first)", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  const path = await raisePurchase(page, requestTitle);
  requestId = Number(path.split("/").pop());
  expect(requestId).toBeGreaterThan(0);
});

test("the current approver adds a collaborator on the request page; the timeline names him", async ({ page, context }) => {
  await as(context, "E2E_MGR");
  await page.goto(`/users/requests/${requestId}`);
  const card = page.getByTestId("request-collaborators");
  await expect(card.getByText("Nobody yet.")).toBeVisible();
  await card.getByRole("combobox").fill("Sita");
  await page.getByRole("option", { name: /Sita Staff/ }).first().click();
  await card.getByRole("button", { name: "Add" }).click();
  await expect(page.getByText(/Added 1 collaborator; they have been told\./).first()).toBeVisible();
  await expect(card.getByText("Sita Staff", { exact: true })).toBeVisible();
  await expect(card).toContainText("added by Manoj Manager");
  await page.reload();
  await expect(page.getByRole("region", { name: "Timeline" }).getByText("Manoj Manager added Sita Staff as collaborator", { exact: true }).first()).toBeVisible();
  // Adding a collaborator changed nobody's step.
  const steps = await query<{ n: number }>("SELECT COUNT(*) AS n FROM approval_tasks WHERE request_id = ? AND approver_id = ?", [requestId, await userIdByLogin("E2E_STAFF")]);
  expect(Number(steps[0]!.n)).toBe(0);
});

test("a collaborator who approves nothing sees no Add or Remove, only Stop following", async ({ page, context }) => {
  await as(context, "E2E_STAFF");
  await page.goto(`/users/requests/${requestId}`);
  const card = page.getByTestId("request-collaborators");
  await expect(card.getByText("Sita Staff", { exact: true })).toBeVisible();
  await expect(card.getByRole("combobox")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Add" })).toHaveCount(0);
  await expect(card.getByRole("button", { name: /^Remove / })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Stop following this request" })).toBeVisible();
});

test("the approver removes the collaborator again", async ({ page, context }) => {
  await as(context, "E2E_MGR");
  await page.goto(`/users/requests/${requestId}`);
  const card = page.getByTestId("request-collaborators");
  await card.getByRole("button", { name: "Remove Sita Staff" }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).last().click();
  await expect(card.getByText("Nobody yet.")).toBeVisible();
});

test("a task's assignee adds and removes a collaborator in Share", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  await createProject(page, `Assignee collab ${stamp}`);
  const add = page.getByRole("rowgroup", { name: "To do" }).getByLabel("Add a task");
  await add.fill(taskTitle);
  await add.press("Enter");
  await expect(page.getByTestId("task-row").filter({ hasText: taskTitle }).first()).toBeVisible();
  taskId = (await query<{ id: number }>("SELECT id FROM tasks WHERE title = ?", [taskTitle]))[0]!.id;
  // Assigned to Manoj Manager (who is not on the project).
  await query("UPDATE tasks SET assignee_id = ? WHERE id = ?", [await userIdByLogin("E2E_MGR"), taskId]);

  await as(context, "E2E_MGR");
  await page.goto(`/users/tasks/${taskId}`);
  await page.getByTestId("share-task").first().click();
  const dialog = page.getByTestId("share-dialog");
  await expect(dialog.getByRole("heading", { name: "Add collaborators" })).toBeVisible();
  await pickPerson(page, dialog.getByRole("button", { name: /^Add a collaborator/ }), "Sita Staff");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  const list = dialog.getByRole("list", { name: "Collaborators" });
  await expect(list).toContainText("Sita Staff");
  await list.getByRole("listitem").filter({ hasText: "Sita Staff" }).getByRole("button", { name: "Remove" }).click();
  await expect(list).not.toContainText("Sita Staff");
});
