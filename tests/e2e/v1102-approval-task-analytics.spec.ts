import fs from "node:fs";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db, raisePurchase, sessionCookie } from "./db";

// v1.102.0 (D-544..D-552; owner's Analytics brief §7 02 and 03, Stage 3 part 1):
// Approval Analytics (5 tabs) and Task Analytics (4 tabs) on the shared
// Analytics shell, through the real screens: tabs, Apply / Reset / chips,
// Back / Forward, KPI → Request / Task Register with the same count, sorting
// across server pages, the old drill-down list redirect (no 500-row cap), the
// export, the DASHBOARD saved views, a requester's scope, and no sideways page
// scroll at 1440 and 390 px. Data: one real request raised through the app,
// plus ~40 requests (cloned from it, so they open) and ~40 tasks seeded by SQL.
const stamp = Date.now().toString(36).toUpperCase();
const SHOTS = process.env.V1102_SHOTS;
const WIDE = "period=custom&from=2026-01-01&to=2030-12-31";
let realTitle = "";
let workflowId = 0;

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}
// Analytics allows 40 page loads a minute per person (C04); this file opens far more on
// purpose, so the admin's window is emptied before each burst (test database only).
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
const approvals = (extra = "") => `/users/analytics/approvals?scope=ORGANISATION&${WIDE}${extra}`;
const tasks = (extra = "") => `/users/analytics/tasks?scope=ORGANISATION&${WIDE}${extra}`;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  // One request raised for real (its state opens on the request page), then clones of it.
  const context = await browser.newContext();
  await context.addCookies([await sessionCookie("E2E_REQ")]);
  const page = await context.newPage();
  realTitle = `E2E V1102 laptop ${stamp}`;
  const address = await raisePurchase(page, realTitle);
  await context.close();
  const realId = Number(address.split("/").pop());
  const conn = await db();
  try {
    const [people] = await conn.query<RowDataPacket[]>("SELECT id, login_id FROM users WHERE login_id IN ('E2E_REQ', 'E2E_STAFF', 'E2E_MGR', 'E2E_HOD', 'E2E_ADMIN')");
    const id = (login: string) => Number(people.find((row) => row.login_id === login)!.id);
    const [[real]] = await conn.query<RowDataPacket[]>("SELECT v.workflow_id FROM approval_requests r JOIN workflow_versions v ON v.id = r.workflow_version_id WHERE r.id = ?", [realId]);
    workflowId = Number(real!.workflow_id);
    const statuses = ["APPROVED", "APPROVED", "REJECTED", "IN_PROGRESS", "IN_PROGRESS", "ON_HOLD", "CHANGES_REQUIRED", "CANCELLED", "APPROVED", "IN_PROGRESS"] as const;
    const raisers = ["E2E_REQ", "E2E_STAFF", "E2E_MGR", "E2E_REQ"];
    const titles = ["Laptop for new joiner", "Vendor onboarding: steel coils", "Travel to Raipur plant", "Office chairs (12)", "Software licence renewal", "Forklift repair", "Safety shoes (40 pairs)", "Printer toner", "Conference room booking", "Generator diesel top-up"];
    for (let index = 0; index < 40; index += 1) {
      const status = statuses[index % statuses.length]!;
      const daysAgo = (index * 7) % 26;
      const closed = ["APPROVED", "REJECTED", "CANCELLED"].includes(status);
      const raisedAt = `UTC_TIMESTAMP() - INTERVAL ${daysAgo * 24 + 3} HOUR`;
      const [request] = await conn.query<ResultSetHeader>(
        `INSERT INTO approval_requests (request_no, workflow_version_id, requester_id, title, form_data_json, status, round, state_json, submitted_at, closed_at)
         SELECT ?, workflow_version_id, ?, ?, form_data_json, ?, ?, state_json, ${raisedAt}, ${closed ? `${raisedAt} + INTERVAL ${6 + (index % 5) * 9} HOUR` : "NULL"} FROM approval_requests WHERE id = ?`,
        [`E2E-V1102-${stamp}-${String(index + 1).padStart(2, "0")}`.slice(0, 30), id(raisers[index % raisers.length]!), `${titles[index % titles.length]} #${index + 1}`, status, index % 9 === 0 ? 2 : 1, realId],
      );
      const requestId = request.insertId;
      // The Manager step (decided, or waiting), then the HOD step for approved ones.
      const decidedHours = 2 + (index % 6) * 7;
      const managerStatus = status === "IN_PROGRESS" || status === "ON_HOLD" ? (index % 2 ? "PENDING" : "APPROVED") : status === "REJECTED" ? "REJECTED" : status === "CHANGES_REQUIRED" ? "CHANGES_REQUESTED" : status === "CANCELLED" ? "CANCELLED" : "APPROVED";
      const decided = !["PENDING", "CANCELLED"].includes(managerStatus);
      await conn.query(
        `INSERT INTO approval_tasks (request_id, task_key, node_id, node_label, task_type, round, approver_id, status, decided_by, created_at, due_at, decided_at)
         VALUES (?, 't1', 'mgr', 'Manager', 'APPROVAL', 1, ?, ?, ?, ${raisedAt}, ${raisedAt} + INTERVAL 24 HOUR, ${decided ? `${raisedAt} + INTERVAL ${decidedHours} HOUR` : "NULL"})`,
        [requestId, id("E2E_MGR"), managerStatus, decided ? id("E2E_MGR") : null],
      );
      const hodStep = status === "APPROVED" || (managerStatus === "APPROVED" && (status === "IN_PROGRESS" || status === "ON_HOLD"));
      if (hodStep) {
        const hodStatus = status === "APPROVED" ? "APPROVED" : "PENDING";
        await conn.query(
          `INSERT INTO approval_tasks (request_id, task_key, node_id, node_label, task_type, round, approver_id, status, decided_by, created_at, due_at, decided_at)
           VALUES (?, 't2', 'hod', 'HOD', 'APPROVAL', 1, ?, ?, ?, ${raisedAt} + INTERVAL ${decidedHours} HOUR, ${raisedAt} + INTERVAL ${decidedHours + 24} HOUR, ${hodStatus === "APPROVED" ? `${raisedAt} + INTERVAL ${decidedHours + 4} HOUR` : "NULL"})`,
          [requestId, id("E2E_HOD"), hodStatus, hodStatus === "APPROVED" ? id("E2E_HOD") : null],
        );
      }
    }
    // Tasks: the built-in General task type, spread over five people.
    const [[general]] = await conn.query<RowDataPacket[]>("SELECT v.id FROM module_type_versions v JOIN module_types t ON t.id = v.type_id WHERE t.module = 'TASK' AND t.code = 'GENERAL' ORDER BY v.version_no DESC LIMIT 1");
    const taskStatuses = ["OPEN", "IN_PROGRESS", "COMPLETED", "COMPLETED", "BLOCKED", "COMPLETED", "CANCELLED", "IN_PROGRESS"] as const;
    const priorities = ["NORMAL", "HIGH", "URGENT", "LOW", "NORMAL"] as const;
    const assignees = ["E2E_REQ", "E2E_STAFF", "E2E_MGR", "E2E_HOD", "E2E_ADMIN"];
    const taskTitles = ["Prepare monthly MIS", "Calibrate weighbridge", "Update vendor master", "Close audit points", "Collect GST invoices", "Plan maintenance shutdown", "Train new operators", "Reconcile stock"];
    for (let index = 0; index < 40; index += 1) {
      const status = taskStatuses[index % taskStatuses.length]!;
      const createdHours = ((index * 11) % 25) * 24 + 5;
      const dueHours = createdHours - 24 * (2 + (index % 9)); // due 2–10 days after creation (some still ahead)
      const completed = status === "COMPLETED" ? `UTC_TIMESTAMP() - INTERVAL ${Math.max(1, dueHours + (index % 3 === 0 ? -30 : 20))} HOUR` : "NULL";
      const [task] = await conn.query<ResultSetHeader>(
        `INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, due_at, form_data_json, created_at, completed_at, cancelled_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP() - INTERVAL ? HOUR, JSON_OBJECT(), UTC_TIMESTAMP() - INTERVAL ? HOUR, ${completed}, ${status === "CANCELLED" ? "UTC_TIMESTAMP() - INTERVAL 2 HOUR" : "NULL"})`,
        [`TSK-V1102-${stamp}-${index + 1}`.slice(0, 30), general!.id, `${taskTitles[index % taskTitles.length]} (${index + 1})`, priorities[index % priorities.length], status, id("E2E_MGR"), id(assignees[index % assignees.length]!), id("E2E_MGR"), dueHours, createdHours],
      );
      if (index % 7 === 0) await conn.query("INSERT INTO task_events (task_id, actor_id, event_type, from_status, to_status, payload_json) VALUES (?, ?, 'REOPEN', 'COMPLETED', 'IN_PROGRESS', NULL)", [task.insertId, id("E2E_MGR")]);
      if (index % 5 === 0) await conn.query("INSERT INTO task_events (task_id, actor_id, event_type, payload_json) VALUES (?, ?, 'EDIT', JSON_OBJECT('dueChanged', TRUE, 'before', JSON_OBJECT('dueAt', '2026-11-20T10:00:00.000Z'), 'after', JSON_OBJECT('dueAt', '2026-11-25T10:00:00.000Z')))", [task.insertId, id("E2E_MGR")]);
    }
  } finally {
    await conn.end();
  }
});

test.afterAll(async () => {
  const conn = await db();
  try {
    await conn.query("DELETE FROM analytics_views WHERE target = 'DASHBOARD' AND name LIKE 'E2E V1102%'");
    // v1.102.1 (D-555): the e2e database is shared by every later file (queues, Waiting for me,
    // a person's Tasks card): this file's records leave it. Requests go to the Super Admin bin
    // with their waiting tasks closed; tasks are cancelled and binned (both hidden everywhere).
    await conn.query(
      "UPDATE approval_tasks t JOIN approval_requests r ON r.id = t.request_id SET t.status = 'CANCELLED' WHERE t.status = 'PENDING' AND (r.request_no LIKE 'E2E-V1102-%' OR r.title LIKE 'E2E V1102 laptop %')",
    );
    // v1.102.2 (D-557): the cloned requests are removed outright (they have no history rows),
    // so later files that count a person's decisions in SQL (v1912 "Approved by me") see only
    // their own; the one request raised through the app keeps its history and goes to the bin.
    await conn.query("DELETE t FROM approval_tasks t JOIN approval_requests r ON r.id = t.request_id WHERE r.request_no LIKE 'E2E-V1102-%'");
    await conn.query("DELETE FROM approval_requests WHERE request_no LIKE 'E2E-V1102-%'");
    await conn.query("UPDATE approval_requests SET deleted_at = UTC_TIMESTAMP(), delete_reason = 'e2e v1102 clean-up' WHERE deleted_at IS NULL AND title LIKE 'E2E V1102 laptop %'");
    await conn.query("UPDATE tasks SET status = 'CANCELLED', cancelled_at = COALESCE(cancelled_at, UTC_TIMESTAMP()), deleted_at = UTC_TIMESTAMP() WHERE task_no LIKE 'TSK-V1102-%' AND deleted_at IS NULL");
  } finally {
    await conn.end();
  }
});

test("Approval Analytics: five tabs; each KPI opens the Request Register with the same count", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(approvals());
  await expect(page.getByTestId("analytics-shell")).toHaveAttribute("data-module", "approvals");
  await expect(page.getByTestId("approval-tabs").getByRole("link")).toHaveCount(5);
  await expect(page.getByTestId("approval-reports-link")).toBeVisible(); // Admin "Reports and alerts" kept
  for (const [kpi, view] of [["kpi-raised", "raised"], ["kpi-approved", "approved"], ["kpi-open", "open"], ["kpi-waiting", "pending"], ["kpi-rework", "reworked"]] as const) {
    await page.goto(approvals());
    const shown = await numberOf(page, kpi);
    const link = page.getByTestId(kpi).getByRole("link").first();
    if (!(await link.count())) continue;
    await link.click();
    await expect(page).toHaveURL(new RegExp(`tab=register${view === "raised" ? "" : `.*view=${view}`}`));
    if (kpi === "kpi-rework") continue; // a rate: the register lists the reworked requests behind it
    await expect(page.getByTestId("register-total")).toContainText(`${shown.toLocaleString("en-IN")} request`);
  }
  for (const tab of ["response", "waiting", "approvers"]) {
    await page.goto(approvals());
    await page.getByTestId(`approval-tab-${tab}`).click();
    await expect(page.getByTestId("approval-analytics")).toHaveAttribute("data-tab", tab);
  }
  await expect(page.getByTestId("approver-table")).toContainText("Manoj Manager");
});

test("Approval Analytics: Apply, chips, Reset, Back and Forward; the old list redirects to the register", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  await page.goto(approvals());
  await page.getByTestId("af-status").selectOption("IN_PROGRESS");
  await expect(page).not.toHaveURL(/status=IN_PROGRESS/); // nothing runs until Apply
  await page.getByTestId("af-apply").click();
  await expect(page).toHaveURL(/status=IN_PROGRESS/);
  await expect(page.getByTestId("filter-chip").filter({ hasText: "Status now: In progress" })).toBeVisible();
  await page.goBack();
  await expect(page).not.toHaveURL(/status=IN_PROGRESS/);
  await page.goForward();
  await expect(page).toHaveURL(/status=IN_PROGRESS/);
  await page.getByTestId("af-reset").click();
  await expect(page).not.toHaveURL(/status=/);
  // The v1.7.0 list address (≤ 500 rows) → the Request Register, filters kept.
  await page.goto(`/users/analytics/list?kind=open&scope=ORGANISATION&${WIDE}&type=${workflowId}&sortBy=raised&dir=desc`);
  await expect(page).toHaveURL(/\/users\/analytics\/approvals\?/);
  for (const part of [`type=${workflowId}`, "tab=register", "view=open", "sort=raised", "dir=desc", "scope=ORGANISATION"]) expect(page.url()).toContain(part);
  await expect(page.getByTestId("register-total")).toContainText("right now");
  await page.goto("/admin/insights/analytics/list?kind=raised");
  await expect(page).toHaveURL(/\/admin\/insights\/analytics\/approvals\?tab=register&view=raised/);
});

test("Request Register: server pages, sorting across pages, search, a row opens the request, export", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  await page.goto(approvals("&type=-1&tab=register&view=all"));
  // 40 seeded + the real one (more when a retried worker seeded again).
  const showing = (await page.getByTestId("pager-showing").textContent()) ?? "";
  expect(Number(/of ([\d,]+) requests/.exec(showing)?.[1]?.replace(/,/g, "") ?? 0)).toBeGreaterThanOrEqual(41);
  await page.getByTestId("approval-register-table").getByRole("link", { name: /^Ageing/ }).click();
  await expect(page).toHaveURL(/sort=ageing/);
  await page.getByTestId("pager-link").filter({ hasText: "2" }).first().click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.getByTestId("register-row")).toHaveCount(10);
  await page.getByTestId("register-search").fill(realTitle);
  await page.getByTestId("approval-register").getByRole("button", { name: "Search" }).click();
  await expect(page.getByTestId("register-row")).toHaveCount(1);
  const exportLink = page.getByTestId("export-register-csv");
  const href = await exportLink.getAttribute("href");
  expect(href).toMatch(/^\/api\/analytics\/approvals\/export\?/);
  const csv = await page.request.get(href!);
  expect(csv.status()).toBe(200);
  expect(await csv.text()).toContain(realTitle);
  await page.getByTestId("register-row").getByRole("link", { name: realTitle }).click();
  await expect(page).toHaveURL(/\/users\/requests\/\d+/);
  await expect(page.getByRole("heading", { name: realTitle })).toBeVisible();
});

test("Approval Analytics saved views (DASHBOARD) keep their filters", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  // Custom approvals (type -1: the seeded requests are custom) and a filter the old views dropped (D-553).
  await page.goto(approvals("&type=-1&status=IN_PROGRESS&tab=waiting"));
  await page.getByTestId("saved-view-menu").getByText("Saved views", { exact: false }).first().click();
  await page.getByTestId("save-view").click();
  await page.getByLabel("View name").fill(`E2E V1102 waiting ${stamp}`);
  await page.getByRole("button", { name: "Save view" }).click();
  await expect(page.getByText(`Saved "E2E V1102 waiting ${stamp}"`)).toBeVisible();
  await page.goto(approvals());
  await page.getByTestId("saved-view-menu").getByText("Saved views", { exact: false }).first().click();
  await page.getByTestId("saved-view-menu").getByRole("link", { name: `E2E V1102 waiting ${stamp}` }).click();
  await expect(page).toHaveURL(/\/users\/analytics\/approvals\?.*tab=waiting/);
  for (const part of ["type=-1", "status=IN_PROGRESS", "tab=waiting", "scope=ORGANISATION"]) expect(page.url()).toContain(part);
});

test("Task Analytics: four tabs; KPIs open the Task Register with the same count; workload matrix pages", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  await page.goto(tasks());
  await expect(page.getByTestId("analytics-shell")).toHaveAttribute("data-module", "tasks");
  await expect(page.getByTestId("task-tabs").getByRole("link")).toHaveCount(4);
  for (const [kpi, view] of [["kpi-created", "created"], ["kpi-completed", "completed"], ["kpi-open", "open"], ["kpi-overdue", "overdue"]] as const) {
    await page.goto(tasks());
    const shown = await numberOf(page, kpi);
    await page.getByTestId(kpi).getByRole("link").first().click();
    await expect(page).toHaveURL(new RegExp(`tab=register${view === "created" ? "" : `.*view=${view}`}`));
    if (shown) await expect(page.getByTestId("task-register").getByTestId("pager-showing")).toContainText(`of ${shown.toLocaleString("en-IN")} task`);
  }
  await page.goto(tasks("&tab=delivery"));
  await expect(page.getByTestId("task-delivery-partial")).toBeVisible(); // on time uses the current due date: Partial
  await page.goto(tasks("&tab=workload"));
  await expect(page.getByTestId("task-workload-matrix")).toContainText("Manoj Manager");
  await page.getByTestId("kf-prio").selectOption("URGENT");
  await page.getByTestId("kf-apply").click();
  await expect(page).toHaveURL(/prio=URGENT/);
  await expect(page.getByTestId("filter-chip").filter({ hasText: "Priority: Urgent" })).toBeVisible();
  const href = await page.getByTestId("export-workload-csv").getAttribute("href");
  const csv = await page.request.get(href!);
  expect(csv.status()).toBe(200);
});

test("a requester's scope: no Whole organisation, a forged one falls back", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  await page.goto("/users/analytics/approvals?scope=ORGANISATION");
  await expect(page.getByTestId("af-scope").locator("option", { hasText: "Whole organisation" })).toHaveCount(0);
  await expect(page.getByTestId("af-scope")).not.toHaveValue("ORGANISATION");
  await expect(page.getByTestId("af-department")).toHaveCount(0);
  await page.goto("/users/analytics/approvals?scope=MINE&tab=approvers");
  await expect(page.getByTestId("approver-scope-note")).toBeVisible();
});

test("every new tab: no sideways page scroll at 1440 and 390 px (screenshots when asked)", async ({ page, context }) => {
  test.setTimeout(240_000);
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const pages: [string, string][] = [
    ...["overview", "response", "waiting", "approvers", "register"].map((tab): [string, string] => [`approvals-${tab}`, approvals(`&period=30d&tab=${tab}`).replace(`&${WIDE}`, "")]),
    ...["overview", "delivery", "workload", "register"].map((tab): [string, string] => [`tasks-${tab}`, tasks(`&period=30d&tab=${tab}`).replace(`&${WIDE}`, "")]),
  ];
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    for (const [name, address] of pages) {
      await freshRateWindow("E2E_ADMIN");
      await page.goto(address);
      await expect(page.getByTestId("analytics-shell")).toBeVisible();
      await noSidewaysScroll(page);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${width === 390 ? "phone-390" : "desktop-1440"}.png`, fullPage: true });
    }
  }
  // Phone: the filters fold into a sheet behind a Filters button.
  await page.goto(approvals());
  await expect(page.getByTestId("filters-toggle")).toBeVisible();
  await expect(page.getByTestId("af-apply")).toBeHidden();
});
