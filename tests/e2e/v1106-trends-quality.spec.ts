import fs from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db, motionSettled, raisePurchase, sessionCookie } from "./db";

// v1.106.0 (D-600..D-609; owner's Analytics brief §7 09 / 10, Stage 5):
// Trends & Forecasts and Data Quality through the real screens: the old
// ?board=trends|quality addresses, three and four tabs, Apply / chips, a month
// cell → the module register with the same count, the comparison periods, the
// forecast's "not enough history" today, the Data Quality board hidden from
// staff, Run checks now, a check → its issues, Assignment & Tracking (assign,
// comment, mark fixed refused while the record is still found, fixed at the
// source, marked fixed, verified by someone else), axe (WCAG 2.2 AA, incl.
// target size) once motion has settled, and no sideways page scroll at 1440
// and 390 px. Data: ~45 tasks and ~30 requests over the last three months,
// seeded by SQL and removed again in afterAll (later files share this database),
// then the checks run once more so no open issue points at a removed record.
const stamp = Date.now().toString(36).toUpperCase();
const SHOTS = process.env.V1106_SHOTS;
const trendsUrl = (extra = "") => `/users/analytics/trends?scope=ORGANISATION&period=30d${extra}`;
const qualityUrl = (extra = "") => `/users/analytics/quality?period=30d${extra}`;
let noDueTask = 0;

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}
async function freshRateWindow(loginId: string) {
  const conn = await db();
  try {
    await conn.query("DELETE FROM rate_limit_hits WHERE bucket = CONCAT('analytics:', (SELECT id FROM users WHERE login_id = ?))", [loginId]);
  } finally {
    await conn.end();
  }
}
async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}
const digits = (text: string | null) => Number((text ?? "").replace(/[^\d]/g, ""));

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext();
  await context.addCookies([await sessionCookie("E2E_REQ")]);
  const page = await context.newPage();
  const address = await raisePurchase(page, `E2E V1106 laptop ${stamp}`);
  await context.close();
  const realId = Number(address.split("/").pop());
  const conn = await db();
  try {
    const [people] = await conn.query<RowDataPacket[]>("SELECT id, login_id FROM users WHERE login_id IN ('E2E_REQ', 'E2E_STAFF', 'E2E_MGR', 'E2E_HOD', 'E2E_ADMIN')");
    const id = (login: string) => Number(people.find((row) => row.login_id === login)!.id);
    const statuses = ["APPROVED", "REJECTED", "IN_PROGRESS", "APPROVED", "CANCELLED", "APPROVED"] as const;
    const titles = ["Laptop for new joiner", "Vendor onboarding: steel coils", "Travel to Raipur plant", "Office chairs (12)", "Software licence renewal", "Forklift repair"];
    for (let index = 0; index < 30; index += 1) {
      const status = statuses[index % statuses.length]!;
      const daysAgo = (index * 3) % 45;
      const raisedAt = `UTC_TIMESTAMP() - INTERVAL ${daysAgo * 24 + 3} HOUR`;
      const closed = ["APPROVED", "REJECTED", "CANCELLED"].includes(status);
      await conn.query<ResultSetHeader>(
        `INSERT INTO approval_requests (request_no, workflow_version_id, requester_id, title, form_data_json, status, round, state_json, submitted_at, closed_at)
         SELECT ?, workflow_version_id, ?, ?, form_data_json, ?, 1, state_json, ${raisedAt}, ${closed ? `${raisedAt} + INTERVAL ${4 + (index % 4) * 10} HOUR` : "NULL"} FROM approval_requests WHERE id = ?`,
        [`E2E-V1106-${stamp}-${String(index + 1).padStart(2, "0")}`.slice(0, 30), id(["E2E_REQ", "E2E_STAFF", "E2E_MGR"][index % 3]!), `${titles[index % titles.length]} #${index + 1}`, status, realId],
      );
    }
    const [[general]] = await conn.query<RowDataPacket[]>("SELECT v.id FROM module_type_versions v JOIN module_types t ON t.id = v.type_id WHERE t.module = 'TASK' AND t.code = 'GENERAL' ORDER BY v.version_no DESC LIMIT 1");
    const taskStatuses = ["OPEN", "COMPLETED", "IN_PROGRESS", "COMPLETED", "COMPLETED", "BLOCKED"] as const;
    const assignees = ["E2E_REQ", "E2E_STAFF", "E2E_MGR", "E2E_HOD", "E2E_ADMIN"];
    const taskTitles = ["Prepare monthly MIS", "Calibrate weighbridge", "Update vendor master", "Close audit points", "Collect GST invoices", "Plan maintenance shutdown"];
    for (let index = 0; index < 45; index += 1) {
      const status = taskStatuses[index % taskStatuses.length]!;
      const createdHours = ((index * 5) % 45) * 24 + 4;
      const [task] = await conn.query<ResultSetHeader>(
        `INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, due_at, form_data_json, created_at, completed_at)
         VALUES (?, ?, ?, 'NORMAL', ?, ?, ?, ?, ${index % 9 === 0 ? "NULL" : "UTC_TIMESTAMP() + INTERVAL 3 DAY"}, JSON_OBJECT(), UTC_TIMESTAMP() - INTERVAL ? HOUR, ${status === "COMPLETED" ? `UTC_TIMESTAMP() - INTERVAL ${Math.max(1, createdHours - 30)} HOUR` : "NULL"})`,
        [`TSK-V1106-${stamp}-${index + 1}`.slice(0, 30), general!.id, `${taskTitles[index % taskTitles.length]} (${index + 1})`, status, id("E2E_MGR"), id(assignees[index % assignees.length]!), id("E2E_MGR"), createdHours],
      );
      if (index === 18) noDueTask = task.insertId; // open, without a due date: a "task_no_due" issue
    }
  } finally {
    await conn.end();
  }
});

test.afterAll(async ({ browser }) => {
  const conn = await db();
  try {
    await conn.query("DELETE FROM analytics_views WHERE target IN ('analytics_trends', 'analytics_quality') AND name LIKE 'E2E V1106%'");
    await conn.query("DELETE FROM approval_requests WHERE request_no LIKE 'E2E-V1106-%'");
    await conn.query("UPDATE approval_tasks t JOIN approval_requests r ON r.id = t.request_id SET t.status = 'CANCELLED' WHERE t.status = 'PENDING' AND r.title LIKE 'E2E V1106 laptop %'");
    await conn.query("UPDATE approval_requests SET deleted_at = UTC_TIMESTAMP(), delete_reason = 'e2e v1106 clean-up' WHERE deleted_at IS NULL AND title LIKE 'E2E V1106 laptop %'");
    await conn.query("UPDATE tasks SET deleted_at = UTC_TIMESTAMP() WHERE task_no LIKE 'TSK-V1106-%'");
  } finally {
    await conn.end();
  }
  // The issues of the removed records are set fixed by one more check run (the history is append-only).
  const context = await browser.newContext();
  await context.addCookies([await sessionCookie("E2E_ADMIN")]);
  const page = await context.newPage();
  await freshRateWindow("E2E_ADMIN");
  await page.goto(qualityUrl());
  await page.getByTestId("quality-run-checks").click();
  await expect(page.getByTestId("quality-action-message")).toContainText("Checks run");
  await context.close();
});

test("Trends: old address, three tabs, Apply and chips, a month cell opens the task register with the same count", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/users/analytics?board=trends&scope=ORGANISATION&period=90d");
  await expect(page).toHaveURL(/\/users\/analytics\/trends\?scope=ORGANISATION&period=90d/);
  await expect(page.getByTestId("analytics-shell")).toHaveAttribute("data-module", "trends");
  await expect(page.getByTestId("trends-tabs").getByRole("link")).toHaveCount(3);
  await expect(page.getByTestId("history-tasks")).toContainText("of 12 months");
  // 24 months: nothing runs until Apply; then the chip, and the history note.
  await page.getByTestId("trf-months").selectOption("24");
  await expect(page).not.toHaveURL(/months=/);
  await page.getByTestId("trf-apply").click();
  await expect(page).toHaveURL(/months=24/);
  await expect(page.getByTestId("filter-chip").first()).toContainText("24 months");
  await expect(page.getByTestId("trends-availability").getByTestId("analytics-not-enough-history")).toBeVisible();
  await page.goBack();
  await expect(page).not.toHaveURL(/months=/);
  // This month's tasks created → the Task Register for this month, same count.
  const cell = page.locator("[data-testid^='month-'][data-testid$='-tasks-created']").first();
  const value = digits(await cell.textContent());
  expect(value).toBeGreaterThan(0);
  await cell.click();
  await expect(page).toHaveURL(/\/users\/analytics\/tasks\?.*tab=register/);
  await expect(page).toHaveURL(/period=custom/);
  await expect(page.getByTestId("pager-showing").first()).toContainText(`of ${value.toLocaleString("en-IN")} `);
});

test("Trends: comparison periods with changes; forecast says not enough history and names the method", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  await page.goto(trendsUrl("&tab=comparative&basis=month"));
  await expect(page.getByTestId("trends-analytics")).toHaveAttribute("data-tab", "comparative");
  await expect(page.getByTestId("trends-compare-periods")).toContainText("Last month against the month before");
  const now = page.getByTestId("compare-tasks_created-now");
  if (await now.count()) {
    const value = digits(await now.textContent());
    await now.click();
    await expect(page.getByTestId("pager-showing").first()).toContainText(`of ${value.toLocaleString("en-IN")} `);
  }
  await freshRateWindow("E2E_ADMIN");
  await page.goto(trendsUrl("&tab=comparative&compare=LAST_YEAR"));
  await expect(page.getByTestId("trends-compare-table")).toContainText("Not enough historical data available");
  await freshRateWindow("E2E_ADMIN");
  await page.goto(trendsUrl("&tab=forecast"));
  await expect(page.getByTestId("forecast-period")).toContainText("the month in progress");
  await expect(page.getByTestId("forecast-tasks_created")).toHaveText("Not enough historical data available");
  await expect(page.getByTestId("trends-forecast-method")).toContainText("not machine learning");
  await expect(page.getByTestId("trends-backtest").getByTestId("analytics-not-enough-history")).toBeVisible();
});

test("Data Quality: hidden from staff; the old address works for IT; Run checks now; a check opens its issues", async ({ page, context }) => {
  await as(context, "E2E_STAFF");
  await freshRateWindow("E2E_STAFF");
  await page.goto("/users/analytics/quality");
  await expect(page).not.toHaveURL(/\/quality/);
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  await page.goto("/users/analytics?board=quality");
  await expect(page).toHaveURL(/\/users\/analytics\/quality/);
  await expect(page.getByTestId("quality-tabs").getByRole("link")).toHaveCount(4);
  await page.getByTestId("quality-run-checks").click();
  await expect(page.getByTestId("quality-action-message")).toContainText("Checks run");
  await page.reload();
  // Right after a run, the check's records now = its open issues = its register.
  const count = digits(await page.getByTestId("check-count-task_no_due").textContent());
  expect(count).toBeGreaterThan(0);
  await expect(page.getByTestId("check-open-task_no_due")).toHaveText(count.toLocaleString("en-IN"));
  await page.getByTestId("check-open-task_no_due").click();
  await expect(page).toHaveURL(/tab=issues/);
  await expect(page).toHaveURL(/check=task_no_due/);
  await expect(page.getByTestId("pager-showing").first()).toContainText(`of ${count.toLocaleString("en-IN")} `);
});

test("Data Quality: assign, comment, mark fixed (refused while still found), fixed at the source, verified by someone else", async ({ page, context }) => {
  const conn = await db();
  let issueId = 0;
  try {
    const [[row]] = await conn.query<RowDataPacket[]>("SELECT id FROM dq_issues WHERE check_key = 'task_no_due' AND entity_key = ?", [String(noDueTask)]);
    issueId = Number(row!.id);
  } finally {
    await conn.end();
  }
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  await page.goto(qualityUrl(`&tab=tracking&issue=${issueId}`));
  await expect(page.getByTestId("quality-issue-status")).toHaveText(/Open|Reopened/);
  await page.getByTestId("quality-assignee").selectOption({ label: "Elena Admin" });
  await page.getByTestId("quality-assign").click();
  await expect(page.getByTestId("quality-action-message")).toHaveText("Assigned.");
  await expect(page.getByTestId("quality-issue-assignee")).toHaveText("Elena Admin");
  await page.getByTestId("quality-note").fill("Asked the manager for the due date.");
  await page.getByTestId("quality-comment").click();
  await expect(page.getByTestId("quality-issue-history")).toContainText("Asked the manager for the due date.");
  await page.getByTestId("quality-fix").click();
  await expect(page.getByTestId("quality-action-message")).toContainText("still finds this record");
  const conn2 = await db();
  try {
    await conn2.query("UPDATE tasks SET due_at = UTC_TIMESTAMP() + INTERVAL 5 DAY WHERE id = ?", [noDueTask]);
  } finally {
    await conn2.end();
  }
  await page.getByTestId("quality-fix").click();
  await expect(page.getByTestId("quality-issue-status")).toHaveText("Fixed (to verify)");
  await expect(page.getByTestId("quality-verify")).toHaveCount(0); // the fixer doesn't verify
  await as(context, "E2E_SUPER");
  await freshRateWindow("E2E_SUPER");
  await page.goto(qualityUrl(`&tab=tracking&issue=${issueId}`));
  await page.getByTestId("quality-verify").click();
  await expect(page.getByTestId("quality-issue-status")).toHaveText("Verified");
  await expect(page.getByTestId("quality-issue-history")).toContainText("Verified");
});

test("accessibility (axe WCAG 2.2 AA once motion has settled) and no sideways page scroll at 1440 and 390 px (screenshots when asked)", async ({ page, context }) => {
  test.setTimeout(300_000);
  await as(context, "E2E_ADMIN");
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const conn = await db();
  let openIssue = 0;
  try {
    const [[row]] = await conn.query<RowDataPacket[]>("SELECT id FROM dq_issues WHERE status IN ('OPEN', 'REOPENED') ORDER BY FIELD(severity, 'CRITICAL', 'HIGH', 'MEDIUM', 'LOW'), id LIMIT 1");
    openIssue = Number(row?.id ?? 0);
  } finally {
    await conn.end();
  }
  const pages: [string, string, string][] = [
    ["trends", "historical", trendsUrl()],
    ["trends", "comparative", trendsUrl("&tab=comparative&basis=month")],
    ["trends", "forecast", trendsUrl("&tab=forecast")],
    ["quality", "overview", qualityUrl()],
    ["quality", "issues", qualityUrl("&tab=issues&st=all")],
    ["quality", "tracking", qualityUrl(`&tab=tracking${openIssue ? `&issue=${openIssue}` : ""}`)],
    ["quality", "history", qualityUrl("&tab=history")],
  ];
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    for (const [module, tab, url] of pages) {
      await freshRateWindow("E2E_ADMIN");
      await page.goto(url);
      await expect(page.getByTestId(`${module}-analytics`)).toHaveAttribute("data-tab", tab);
      await noSidewaysScroll(page);
      await motionSettled(page);
      if (width === 1440) {
        const result = await new AxeBuilder({ page }).include("[data-testid='analytics-shell']").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
        expect(result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`), `${module} ${tab}`).toEqual([]);
      }
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${module}-${tab}-${width === 390 ? "phone-390" : "desktop-1440"}.png`, fullPage: true });
    }
  }
});
