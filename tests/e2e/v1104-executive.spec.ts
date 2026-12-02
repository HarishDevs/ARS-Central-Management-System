import fs from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db, motionSettled, raisePurchase, sessionCookie } from "./db";

// v1.104.0 (D-569..D-575; owner's Analytics brief §7 01, Stage 3 part 3):
// Executive Intelligence through the real screens: four pages, the old
// Overview addresses, KPI → module register with the same count, the critical
// attention panel, the department table (Show people), Management Attention
// (row → the record itself, module filter, server sort and pages, CSV), the
// saveable widget layout for a manager (and none for staff), the line chart's
// last x-axis labels apart and inside the chart, axe once motion has settled
// (KF-64 lesson), and no sideways page scroll at 1440 and 390 px. Data: ~40
// requests, ~40 tasks and a few overdue meetings, seeded by SQL and removed
// again in afterAll (D-555 / D-557: later files share this database).
const stamp = Date.now().toString(36).toUpperCase();
const SHOTS = process.env.V1104_SHOTS;
const exec = (extra = "") => `/users/analytics/executive?scope=ORGANISATION&period=30d${extra}`;
let realTitle = "";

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
const numberOf = async (page: Page, testid: string) => Number(((await page.getByTestId(testid).locator("a, p.text-stat").first().textContent()) ?? "").replace(/[^\d]/g, ""));

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext();
  await context.addCookies([await sessionCookie("E2E_REQ")]);
  const page = await context.newPage();
  realTitle = `E2E V1104 laptop ${stamp}`;
  const address = await raisePurchase(page, realTitle);
  await context.close();
  const realId = Number(address.split("/").pop());
  const conn = await db();
  try {
    const [people] = await conn.query<RowDataPacket[]>("SELECT id, login_id FROM users WHERE login_id IN ('E2E_REQ', 'E2E_STAFF', 'E2E_MGR', 'E2E_HOD', 'E2E_ADMIN')");
    const id = (login: string) => Number(people.find((row) => row.login_id === login)!.id);
    // Requests: clones of the real one, some decided, some waiting (a few past their step's due time).
    const statuses = ["APPROVED", "APPROVED", "REJECTED", "IN_PROGRESS", "IN_PROGRESS", "ON_HOLD", "CHANGES_REQUIRED", "CANCELLED", "APPROVED", "IN_PROGRESS"] as const;
    const raisers = ["E2E_REQ", "E2E_STAFF", "E2E_MGR", "E2E_REQ", "E2E_HOD"];
    const titles = ["Laptop for new joiner", "Vendor onboarding: steel coils", "Travel to Raipur plant", "Office chairs (12)", "Software licence renewal", "Forklift repair", "Safety shoes (40 pairs)", "Printer toner", "Conference room booking", "Generator diesel top-up"];
    for (let index = 0; index < 40; index += 1) {
      const status = statuses[index % statuses.length]!;
      const daysAgo = (index * 7) % 26;
      const closed = ["APPROVED", "REJECTED", "CANCELLED"].includes(status);
      const raisedAt = `UTC_TIMESTAMP() - INTERVAL ${daysAgo * 24 + 3} HOUR`;
      const [request] = await conn.query<ResultSetHeader>(
        `INSERT INTO approval_requests (request_no, workflow_version_id, requester_id, title, form_data_json, status, round, state_json, submitted_at, closed_at)
         SELECT ?, workflow_version_id, ?, ?, form_data_json, ?, 1, state_json, ${raisedAt}, ${closed ? `${raisedAt} + INTERVAL ${6 + (index % 5) * 9} HOUR` : "NULL"} FROM approval_requests WHERE id = ?`,
        [`E2E-V1104-${stamp}-${String(index + 1).padStart(2, "0")}`.slice(0, 30), id(raisers[index % raisers.length]!), `${titles[index % titles.length]} #${index + 1}`, status, realId],
      );
      const pending = status === "IN_PROGRESS" || status === "ON_HOLD";
      await conn.query(
        `INSERT INTO approval_tasks (request_id, task_key, node_id, node_label, task_type, round, approver_id, status, decided_by, created_at, due_at, decided_at)
         VALUES (?, 't1', 'mgr', 'Manager', 'APPROVAL', 1, ?, ?, ?, ${raisedAt}, ${raisedAt} + INTERVAL 24 HOUR, ${pending || status === "CANCELLED" ? "NULL" : `${raisedAt} + INTERVAL 5 HOUR`})`,
        [request.insertId, id("E2E_MGR"), pending ? "PENDING" : status === "REJECTED" ? "REJECTED" : status === "CHANGES_REQUIRED" ? "CHANGES_REQUESTED" : status === "CANCELLED" ? "CANCELLED" : "APPROVED", pending || status === "CANCELLED" ? null : id("E2E_MGR")],
      );
    }
    // Tasks: the built-in General type, five people, some overdue.
    const [[general]] = await conn.query<RowDataPacket[]>("SELECT v.id FROM module_type_versions v JOIN module_types t ON t.id = v.type_id WHERE t.module = 'TASK' AND t.code = 'GENERAL' ORDER BY v.version_no DESC LIMIT 1");
    const taskStatuses = ["OPEN", "IN_PROGRESS", "COMPLETED", "COMPLETED", "BLOCKED", "COMPLETED", "CANCELLED", "IN_PROGRESS"] as const;
    const priorities = ["NORMAL", "HIGH", "URGENT", "LOW", "NORMAL"] as const;
    const assignees = ["E2E_REQ", "E2E_STAFF", "E2E_MGR", "E2E_HOD", "E2E_ADMIN"];
    const taskTitles = ["Prepare monthly MIS", "Calibrate weighbridge", "Update vendor master", "Close audit points", "Collect GST invoices", "Plan maintenance shutdown", "Train new operators", "Reconcile stock"];
    for (let index = 0; index < 40; index += 1) {
      const status = taskStatuses[index % taskStatuses.length]!;
      const createdHours = ((index * 11) % 25) * 24 + 5;
      const dueHours = createdHours - 24 * (2 + (index % 9));
      const completed = status === "COMPLETED" ? `UTC_TIMESTAMP() - INTERVAL ${Math.max(1, dueHours + (index % 3 === 0 ? -30 : 20))} HOUR` : "NULL";
      await conn.query(
        `INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, due_at, form_data_json, created_at, completed_at, cancelled_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP() - INTERVAL ? HOUR, JSON_OBJECT(), UTC_TIMESTAMP() - INTERVAL ? HOUR, ${completed}, ${status === "CANCELLED" ? "UTC_TIMESTAMP() - INTERVAL 2 HOUR" : "NULL"})`,
        [`TSK-V1104-${stamp}-${index + 1}`.slice(0, 30), general!.id, `${taskTitles[index % taskTitles.length]} (${index + 1})`, priorities[index % priorities.length], status, id("E2E_MGR"), id(assignees[index % assignees.length]!), id("E2E_MGR"), dueHours, createdHours],
      );
    }
    // Meetings not conducted after their scheduled end (Management Attention: meeting schedule).
    const [types] = await conn.query<RowDataPacket[]>("SELECT id FROM meeting_types WHERE active = TRUE ORDER BY position, id LIMIT 1");
    for (let index = 0; index < 3; index += 1) {
      await conn.query(
        `INSERT INTO meetings (meeting_no, title, type_id, owner_id, coordinator_id, confidentiality, status, scheduled_start, scheduled_end, created_by)
         VALUES (?, ?, ?, ?, ?, 'GENERAL', 'SCHEDULED', UTC_TIMESTAMP() - INTERVAL ? HOUR, UTC_TIMESTAMP() - INTERVAL ? HOUR, ?)`,
        [`MTG-V1104-${stamp}-${index + 1}`.slice(0, 30), `Weekly production review #${index + 1}`, Number(types[0]!.id), id("E2E_MGR"), id("E2E_MGR"), 30 + index * 48, 29 + index * 48, id("E2E_MGR")],
      );
    }
  } finally {
    await conn.end();
  }
});

test.afterAll(async () => {
  const conn = await db();
  try {
    await conn.query("DELETE FROM analytics_views WHERE target = 'analytics_executive' AND name LIKE 'E2E V1104%'");
    await conn.query("DELETE FROM home_layouts WHERE scope = 'executive' AND user_id IN (SELECT id FROM users WHERE login_id LIKE 'E2E%')");
    await conn.query("DELETE t FROM approval_tasks t JOIN approval_requests r ON r.id = t.request_id WHERE r.request_no LIKE 'E2E-V1104-%'");
    await conn.query("DELETE FROM approval_requests WHERE request_no LIKE 'E2E-V1104-%'");
    await conn.query("UPDATE approval_tasks t JOIN approval_requests r ON r.id = t.request_id SET t.status = 'CANCELLED' WHERE t.status = 'PENDING' AND r.title LIKE 'E2E V1104 laptop %'");
    await conn.query("UPDATE approval_requests SET deleted_at = UTC_TIMESTAMP(), delete_reason = 'e2e v1104 clean-up' WHERE deleted_at IS NULL AND title LIKE 'E2E V1104 laptop %'");
    await conn.query("DELETE FROM tasks WHERE task_no LIKE 'TSK-V1104-%'");
    await conn.query("DELETE FROM meetings WHERE meeting_no LIKE 'MTG-V1104-%'");
  } finally {
    await conn.end();
  }
});

test("Executive Overview: four pages; old Overview addresses; KPIs open the module register with the same count", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/users/analytics?board=overview&scope=ORGANISATION");
  await expect(page).toHaveURL(/\/users\/analytics\/executive\?scope=ORGANISATION/);
  await expect(page.getByTestId("analytics-shell")).toHaveAttribute("data-module", "executive");
  await expect(page.getByTestId("executive-tabs").getByRole("link")).toHaveCount(4);
  await page.goto("/admin/insights/analytics?board=overview");
  await expect(page).toHaveURL(/\/admin\/insights\/analytics\/executive/);
  for (const [kpi, module] of [["kpi-requests-raised", "approvals"], ["kpi-requests-open", "approvals"], ["kpi-tasks-created", "tasks"], ["kpi-tasks-overdue", "tasks"]] as const) {
    await page.goto(exec());
    const shown = await numberOf(page, kpi);
    expect(shown, kpi).toBeGreaterThan(0);
    await page.getByTestId(kpi).getByRole("link").first().click();
    await expect(page).toHaveURL(new RegExp(`/users/analytics/${module}\\?.*tab=register`));
    await expect(page).toHaveURL(/scope=ORGANISATION/);
    await expect(page.getByTestId("pager-showing").first()).toContainText(`of ${shown.toLocaleString("en-IN")} `);
  }
  // Critical attention: the overdue tasks line opens the same register.
  await page.goto(exec());
  const overdue = await numberOf(page, "kpi-tasks-overdue");
  await expect(page.getByTestId("critical-tasks")).toContainText(`Overdue tasks: ${overdue.toLocaleString("en-IN")}`);
  await page.getByTestId("critical-tasks").getByRole("link").click();
  await expect(page).toHaveURL(/\/users\/analytics\/tasks\?.*view=overdue/);
  // Department table: a task count opens that department's tasks.
  await page.goto(exec());
  const cell = page.getByTestId("executive-department-table").locator("a[data-testid^='dept-'][data-testid$='-tasks-created']").first();
  const value = Number(((await cell.textContent()) ?? "").replace(/[^\d]/g, ""));
  await cell.click();
  await expect(page).toHaveURL(/dept=\d+/);
  await expect(page.getByTestId("pager-showing").first()).toContainText(`of ${value.toLocaleString("en-IN")} `);
});

test("the line chart's last x-axis labels sit apart and inside the chart (1440 and 390)", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  for (const width of [1440, 390]) {
    await freshRateWindow("E2E_ADMIN");
    await page.setViewportSize({ width, height: 900 });
    await page.goto(exec());
    const chart = page.getByTestId("executive-tasks-trend").locator("svg[role='img']");
    const labels = chart.getByTestId("line-axis-label");
    const count = await labels.count();
    expect(count).toBeGreaterThan(2);
    const box = (await chart.boundingBox())!;
    const last = (await labels.nth(count - 1).boundingBox())!;
    const before = (await labels.nth(count - 2).boundingBox())!;
    expect(before.x + before.width, `width ${width}`).toBeLessThan(last.x);
    expect(last.x + last.width, `width ${width}`).toBeLessThanOrEqual(box.x + box.width + 0.5);
  }
});

test("Department Comparison: Apply, chips, Reset, Back / Forward; Show people", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  await page.goto(exec("&tab=departments"));
  await expect(page.getByTestId("executive-analytics")).toHaveAttribute("data-tab", "departments");
  await page.getByTestId("ef-rank").selectOption("overdue");
  await expect(page).not.toHaveURL(/rank=/); // nothing runs until Apply
  await page.getByTestId("ef-apply").click();
  await expect(page).toHaveURL(/rank=overdue/);
  await expect(page.getByTestId("filter-chip").first()).toContainText("Overdue now");
  await page.goBack();
  await expect(page).not.toHaveURL(/rank=/);
  await page.goForward();
  await expect(page).toHaveURL(/rank=overdue/);
  await page.getByTestId("ef-reset").click();
  await expect(page).not.toHaveURL(/rank=/);
  await page.locator("[data-testid^='dept-expand-']").first().click();
  await expect(page).toHaveURL(/expand=\d+/);
  await expect(page.getByTestId("executive-dept-people")).toBeVisible();
});

test("Management Attention: rows open the record; module filter; server sort and pages; CSV", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  await page.goto(exec("&tab=attention"));
  const total = await numberOf(page, "attention-total");
  expect(total).toBeGreaterThan(10);
  await expect(page.getByTestId("pager-showing").first()).toContainText(`of ${total.toLocaleString("en-IN")} `);
  await page.getByTestId("attention-tasks").getByRole("link").click();
  await expect(page).toHaveURL(/amod=TASKS/);
  const tasksOnly = await page.getByTestId("register-row").count();
  expect(tasksOnly).toBeGreaterThan(0);
  await page.getByTestId("attention-register").getByRole("link", { name: /^Delay/ }).click();
  await expect(page).toHaveURL(/sort=delay/);
  const href = await page.getByTestId("attention-record").first().getAttribute("href");
  expect(href).toMatch(/^\/users\/tasks\/\d+$/);
  await page.getByTestId("executive-export-menu").locator("summary").click();
  const csvHref = await page.getByTestId("export-attention-csv").getAttribute("href");
  expect(csvHref).toMatch(/^\/api\/analytics\/executive\/export\?/);
  const csv = await page.request.get(csvHref!);
  expect(csv.status()).toBe(200);
  expect(await csv.text()).toContain("Management attention: Tasks");
  await page.goto(exec("&tab=attention"));
  await page.getByTestId("attention-record").first().click();
  // The record opens: a task in the task pane (?task=<id>, the app's own link behaviour), anything else on its page.
  await expect(page).toHaveURL(/\/users\/(tasks|requests|meetings|tickets)\/\d+|[?&]task=\d+/);
});

test("Executive Trends: a manager saves a widget layout (reload keeps it, Reset restores it); staff can't", async ({ page, context }) => {
  await as(context, "E2E_MGR");
  await freshRateWindow("E2E_MGR");
  await page.goto("/users/analytics/executive?tab=trends&scope=TEAM");
  await expect(page.getByTestId("widget-module_growth")).toBeVisible();
  await page.getByTestId("executive-layout-editor").locator("summary").click();
  await page.getByTestId("layout-show-module_growth").uncheck();
  await page.getByTestId("layout-up-backlog_trend").click();
  await page.getByTestId("layout-save").click();
  await expect(page.getByTestId("layout-message")).toContainText("Layout saved");
  await page.reload();
  await expect(page.getByTestId("widget-module_growth")).toHaveCount(0);
  const order = await page.getByTestId("executive-widgets").locator("> div").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-testid")));
  expect(order.indexOf("widget-backlog_trend")).toBeLessThan(order.indexOf("widget-completion_trend"));
  await page.getByTestId("executive-layout-editor").locator("summary").click();
  await page.getByTestId("layout-reset").click();
  await expect(page.getByTestId("layout-message")).toContainText("standard widgets");
  await page.reload();
  await expect(page.getByTestId("widget-module_growth")).toBeVisible();
  // A person with nobody reporting to them sees the standard layout, no Customise.
  await as(context, "E2E_STAFF");
  await freshRateWindow("E2E_STAFF");
  await page.goto("/users/analytics/executive?tab=trends");
  await expect(page.getByTestId("executive-widgets")).toBeVisible();
  await expect(page.getByTestId("executive-layout-editor")).toHaveCount(0);
});

test("accessibility (axe, once motion has settled) and no sideways page scroll at 1440 and 390 px (screenshots when asked)", async ({ page, context }) => {
  test.setTimeout(240_000);
  await as(context, "E2E_ADMIN");
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    for (const tab of ["overview", "departments", "attention", "trends"]) {
      await freshRateWindow("E2E_ADMIN");
      await page.goto(exec(tab === "overview" ? "" : `&tab=${tab}`));
      await expect(page.getByTestId("executive-analytics")).toHaveAttribute("data-tab", tab);
      await noSidewaysScroll(page);
      await motionSettled(page);
      if (width === 1440) {
        const result = await new AxeBuilder({ page }).include("[data-testid='analytics-shell']").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
        expect(result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`), tab).toEqual([]);
      }
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/executive-${tab}-${width === 390 ? "phone-390" : "desktop-1440"}.png`, fullPage: true });
    }
  }
});
