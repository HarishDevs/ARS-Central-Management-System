import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import type { RowDataPacket } from "mysql2/promise";
import { db, raisePurchase, sessionCookie } from "./db";

// v1.127.0 (owner, 27 Dec 2026; D-765..D-770): when an approver asks for
// changes, the requester gets a "Make changes" task. The approver gives a
// respond-by date and time (prefilled: 2 working days, 6:00 pm). The task works
// two ways: (1) the requester edits and resubmits inside the task ("Changes
// requested" panel, the request page's own form), or (2) resubmits on the
// request page; either way the task closes as Done. The requester can't tick it
// done by hand. Its own data (CI shards run on fresh databases): E2E Purchase
// (Manoj Manager → Harini HOD), raised by E2E_REQ.
// The server rules are in tests/integration/v1127-changes-task.int.test.ts.
const tag = Date.now().toString(36).toUpperCase();
const SHOTS = process.env.E2E_SHOTS_DIR ?? null;

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}
async function axe(page: Page) {
  await page.waitForLoadState("networkidle");
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return result.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical").map((violation) => `${violation.id}: ${violation.nodes.slice(0, 3).map((node) => node.target.join(" ")).join(" | ")}`);
}
async function shots(page: Page, part: Locator, name: string) {
  if (!SHOTS) return;
  await part.screenshot({ path: `${SHOTS}/${name}-light.png` });
  await page.emulateMedia({ colorScheme: "dark" });
  await part.screenshot({ path: `${SHOTS}/${name}-dark.png` });
  await page.emulateMedia({ colorScheme: "light" });
}
async function phone(page: Page, name: string) {
  if (!SHOTS) return;
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: `${SHOTS}/${name}-phone.png`, fullPage: true });
  if (size) await page.setViewportSize(size);
}
async function changesTask(requestId: number): Promise<{ id: number; status: string; dueAt: Date }> {
  const conn = await db();
  try {
    const [rows] = await conn.query<RowDataPacket[]>(
      "SELECT id, status, due_at FROM tasks WHERE related_request_id = ? AND JSON_EXTRACT(form_data_json, '$.__approvalChanges') IS NOT NULL ORDER BY id DESC LIMIT 1",
      [requestId],
    );
    return { id: Number(rows[0]!.id), status: String(rows[0]!.status), dueAt: rows[0]!.due_at as Date };
  } finally {
    await conn.end();
  }
}
// Manoj approves; Harini asks for changes with a respond-by of `time` on the prefilled day.
async function toChanges(page: Page, context: BrowserContext, title: string, time?: string): Promise<{ path: string; id: number }> {
  await as(context, "E2E_REQ");
  const path = await raisePurchase(page, title, "85000");
  await as(context, "E2E_MGR");
  await page.goto(path);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByText(/Approved by Manoj Manager/).first()).toBeVisible();
  await as(context, "E2E_HOD");
  await page.goto(path);
  const respondBy = page.getByTestId("respond-by");
  await expect(respondBy).toBeVisible();
  // Prefilled: the default respond-by at 6:00 pm (the end of the office day).
  await expect(respondBy.getByLabel("Respond by time")).toHaveValue("18:00");
  if (time) await respondBy.getByLabel("Respond by time").fill(time);
  await page.getByLabel(/Comment/).first().fill("Attach two quotes from different suppliers");
  await page.getByRole("button", { name: "Ask for changes", exact: true }).click();
  await expect(page.getByText("Changes required", { exact: true }).first()).toBeVisible();
  return { path, id: Number(path.split("/").pop()) };
}

test.describe.configure({ mode: "serial" });

test("way 1: the requester makes the changes inside the task and resubmits; the task closes", async ({ page, context }) => {
  const title = `Changes task sample ${tag}`;
  const request = await toChanges(page, context, title, "16:30");

  // The request page: the respond-by and the task made for the requester.
  await expect(page.getByTestId("changes-respond-by")).toContainText("4:30 pm");
  const link = page.getByTestId("changes-task-link");
  await expect(link).toContainText(/Task TSK-\S+ created for the requester/);
  await shots(page, page.getByTestId("changes-task-link"), "1-request-page-task-link");

  const task = await changesTask(request.id);
  expect(task.status).toBe("OPEN");

  // The requester: My Tasks lists it; the task shows the panel and the form, no Complete.
  await as(context, "E2E_REQ");
  await page.goto("/users/tasks");
  await expect(page.getByText(`Make changes: `).filter({ hasText: title }).first()).toBeVisible();
  await page.goto(`/users/tasks/${task.id}`);
  const panel = page.getByTestId("changes-task-panel");
  await expect(panel).toContainText("Attach two quotes from different suppliers");
  await expect(panel.getByTestId("changes-task-respond-by")).toContainText("4:30 pm");
  await expect(panel.getByTestId("changes-task-closes")).toContainText("Closes when you resubmit.");
  await expect(page.getByRole("button", { name: /^(Complete|Mark (as )?done)/ })).toHaveCount(0);
  expect(await axe(page)).toEqual([]);
  await shots(page, panel, "2-task-changes-panel");
  await phone(page, "2-task-changes-panel");

  // Edit and resubmit from the task.
  const form = panel.getByTestId("changes-task-form");
  await form.getByLabel(/Amount/).fill("82000");
  await shots(page, panel, "3-task-resubmit");
  await form.getByRole("button", { name: "Resubmit for approval" }).click();
  await expect(panel.getByTestId("changes-task-closes")).toContainText("Done: the changes were resubmitted on");
  expect((await changesTask(request.id)).status).toBe("COMPLETED");
  await expect(page.getByText(/Closed: changes resubmitted on/).first()).toBeVisible();
  await shots(page, page.locator("main"), "4-task-auto-closed");
  await phone(page, "4-task-auto-closed");

  // The request is back at the first approver (v1.132.0 default: Restart), round 2, at the new amount.
  await page.goto(request.path);
  await expect(page.getByText("Resubmitted (round 2): restarted from the first approver", { exact: true })).toBeVisible();
  await expect(page.getByTestId("changes-task-link")).toContainText("for the requester's changes: done (resubmitted).");
  await shots(page, page.getByTestId("changes-task-link"), "5-request-page-task-done");
});

test("general pages: privacy and Help describe the Make changes task", async ({ page, context }) => {
  await page.goto("/privacy");
  // v1.131.0 (Template Hub) moved the privacy and terms dates to 2 January 2027.
  await expect(page.getByText("Effective 2 January 2027")).toBeVisible();
  await expect(page.getByText(/Changes asked by an approver/)).toBeVisible();
  await as(context, "E2E_REQ");
  await page.goto("/users/help");
  await expect(page.getByText(/Your "Make changes" task/).first()).toBeVisible();
});

test("way 2: resubmitted on the request page; the task closes as Done", async ({ page, context }) => {
  const request = await toChanges(page, context, `Changes task request page ${tag}`);
  await as(context, "E2E_REQ");
  await page.goto(request.path);
  await expect(page.getByTestId("changes-task-link")).toContainText(/Task TSK-/);
  await phone(page, "6-request-page-task-link");
  await page.getByLabel(/Amount/).fill("81000");
  await page.getByRole("button", { name: "Resubmit", exact: true }).click();
  await expect(page.getByText("Resubmitted (round 2): restarted from the first approver", { exact: true })).toBeVisible();
  const task = await changesTask(request.id);
  expect(task.status).toBe("COMPLETED");
  await page.goto(`/users/tasks/${task.id}`);
  await expect(page.getByTestId("changes-task-closes")).toContainText("Done: the changes were resubmitted on");
});
