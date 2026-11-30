import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db, sessionCookie, userIdByLogin } from "./db";

// v1.97.0 (owner 30 Nov 2026, D-491..D-500) through the real task pane: the
// assignee of an ad hoc task (given to them by someone else) sees Add subtask
// and Delegate; delegating to two people makes one subtask each, marked
// Delegated, and the assignee keeps the task; handing a second task over to
// one person changes its assignee and shows "Delegated by"; axe passes on the
// open dialog. Chromium; Firefox runs the same spec (E2E_BROWSER=firefox).
test.describe.configure({ mode: "serial" });

const stamp = Date.now().toString(36);
const SHARE = `Share out ${stamp}`;
const HAND = `Hand over ${stamp}`;
const ids: Record<string, number> = {};

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId, { tourDone: true })]);
}
async function axe(page: Page, include: string) {
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== "running" || animation.effect?.getComputedTiming().iterations === Infinity), undefined, { timeout: 5000 }).catch(() => undefined);
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).include(include).analyze();
  return result.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical").map((violation) => `${violation.id}: ${violation.nodes.slice(0, 3).map((node) => node.target.join(" ")).join(" | ")}`);
}
async function rows<T>(query: string, params: unknown[]): Promise<T[]> {
  const conn = await db();
  try {
    const [found] = await conn.query<RowDataPacket[]>(query, params);
    return found as T[];
  } finally {
    await conn.end();
  }
}
async function pick(page: Page, dialog: ReturnType<Page["getByTestId"]>, name: string) {
  const input = dialog.getByRole("combobox").first();
  await input.fill(name.split(" ")[0]!);
  await page.getByRole("option", { name: new RegExp(name) }).first().click();
}

test.beforeAll(async () => {
  const conn = await db();
  try {
    const staff = await userIdByLogin("E2E_STAFF");
    const from = await userIdByLogin("E2E_REQ");
    const [[version]] = await conn.query<RowDataPacket[]>("SELECT v.id FROM module_type_versions v JOIN module_types m ON m.id = v.type_id WHERE m.module = 'TASK' AND v.status = 'PUBLISHED' ORDER BY v.id LIMIT 1");
    for (const [key, title] of [["share", SHARE], ["hand", HAND]] as const) {
      const [made] = await conn.query<ResultSetHeader>(
        "INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, assigned_at, due_at, form_data_json) VALUES (?, ?, ?, 'NORMAL', 'OPEN', ?, ?, ?, UTC_TIMESTAMP(), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 3 DAY), JSON_OBJECT())",
        [`DG${key}${stamp}`, Number(version!.id), title, from, staff, from],
      );
      ids[key] = made.insertId;
      await conn.query("INSERT IGNORE INTO task_followers (task_id, user_id, source, added_by) VALUES (?, ?, 'ASSIGNEE', ?)", [made.insertId, staff, from]);
    }
  } finally {
    await conn.end();
  }
});

test("the assignee delegates as one subtask each: two subtasks marked Delegated; they keep the task", async ({ page, context }) => {
  await as(context, "E2E_STAFF");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/users/tasks?task=${ids.share}`);
  const pane = page.getByTestId("task-pane");
  await expect(pane).toContainText(SHARE);
  // An ad hoc task given by someone else: its assignee may add subtasks now (D-491).
  await expect(pane.getByTestId("add-subtask")).toBeVisible();
  await pane.getByTestId("delegate-open").click();
  const dialog = page.getByTestId("delegate-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("delegate-mode-subtasks")).toBeChecked();
  await pick(page, dialog, "Manoj Manager");
  await pick(page, dialog, "Harini HOD");
  await expect(dialog.getByTestId("delegate-dates").getByRole("listitem")).toHaveCount(2);
  expect(await axe(page, '[data-testid="delegate-dialog"]')).toEqual([]);
  await dialog.getByLabel("Note (optional)").fill("North and south");
  await dialog.getByTestId("delegate-submit").click();
  await expect(dialog).toBeHidden();
  const subtasks = pane.getByTestId("subtasks");
  await expect(subtasks.getByRole("listitem")).toHaveCount(2);
  await expect(subtasks.getByTestId("subtask-delegated")).toHaveCount(2);
  await expect(subtasks).toContainText("Manoj Manager");
  await expect(subtasks).toContainText("Harini HOD");
  const made = await rows<{ assignee_id: number; delegation_kind: string; created_by: number }>("SELECT assignee_id, delegation_kind, created_by FROM tasks WHERE parent_task_id = ? AND deleted_at IS NULL", [ids.share]);
  expect(made).toHaveLength(2);
  const staff = await userIdByLogin("E2E_STAFF");
  expect(made.every((row) => row.delegation_kind === "SUBTASK" && Number(row.created_by) === staff)).toBe(true);
  const [parent] = await rows<{ assignee_id: number }>("SELECT assignee_id FROM tasks WHERE id = ?", [ids.share]);
  expect(Number(parent!.assignee_id)).toBe(staff);
});

test("the assignee hands a task over to one person: it shows Delegated by them, and they still see it", async ({ page, context }) => {
  await as(context, "E2E_STAFF");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/users/tasks?task=${ids.hand}`);
  const pane = page.getByTestId("task-pane");
  await expect(pane).toContainText(HAND);
  await pane.getByTestId("delegate-open").click();
  const dialog = page.getByTestId("delegate-dialog");
  await dialog.getByTestId("delegate-mode-handover").check();
  await pick(page, dialog, "Manoj Manager");
  await expect(dialog.getByTestId("delegate-dates")).toHaveCount(0);
  await expect(dialog.getByTestId("delegate-submit")).toHaveText("Hand it over");
  await dialog.getByTestId("delegate-submit").click();
  await expect(dialog).toBeHidden();
  await expect(pane).toContainText("Delegated by Sita Staff");
  const [task] = await rows<{ assignee_id: number; delegation_kind: string }>("SELECT assignee_id, delegation_kind FROM tasks WHERE id = ?", [ids.hand]);
  expect(Number(task!.assignee_id)).toBe(await userIdByLogin("E2E_MGR"));
  expect(task!.delegation_kind).toBe("HANDOVER");
  // Sita stays as a collaborator: she still opens it, and can no longer delegate it.
  await page.reload();
  await expect(pane).toContainText(HAND);
  await expect(pane.getByTestId("delegate-open")).toHaveCount(0);
  // The new assignee sees it with the badge and may delegate it onward.
  await as(context, "E2E_MGR");
  await page.goto(`/users/tasks?task=${ids.hand}`);
  await expect(pane).toContainText("Delegated by Sita Staff");
  await expect(pane.getByTestId("delegate-open")).toBeVisible();
});
