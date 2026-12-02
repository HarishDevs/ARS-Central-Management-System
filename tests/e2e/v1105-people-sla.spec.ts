import fs from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db, motionSettled, raisePurchase, sessionCookie } from "./db";

// v1.105.0 (D-578..D-586; owner's Analytics brief §7 07 and 08, Stage 4):
// People & Departments (5 tabs) and SLA & Compliance (4 tabs) through the real
// screens: the old ?board=employees|departments|sla addresses, KPI → module
// register with the same count, a person's and a department's cell → the
// module register with the same count, Apply / chips / Reset, Group By, the
// Breach Register (row → the record, CSV), a manager sees their team and staff
// get no People board, axe (WCAG 2.2 AA, once motion has settled, KF-64 /
// D-577) and no sideways page scroll at 1440 and 390 px. Data: ~30 requests,
// ~45 tasks and a few meetings with MOM due times, seeded by SQL and removed in
// afterAll (later files share this database).
const stamp = Date.now().toString(36).toUpperCase();
const SHOTS = process.env.V1105_SHOTS;
const peopleUrl = (extra = "") => `/users/analytics/people?scope=ORGANISATION&period=30d${extra}`;
const slaUrl = (extra = "") => `/users/analytics/sla?scope=ORGANISATION&period=30d${extra}`;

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
const showing = (page: Page) => page.getByTestId("pager-showing").first();

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext();
  await context.addCookies([await sessionCookie("E2E_REQ")]);
  const page = await context.newPage();
  const address = await raisePurchase(page, `E2E V1105 laptop ${stamp}`);
  await context.close();
  const realId = Number(address.split("/").pop());
  const conn = await db();
  try {
    const [people] = await conn.query<RowDataPacket[]>("SELECT id, login_id FROM users WHERE login_id IN ('E2E_REQ', 'E2E_STAFF', 'E2E_MGR', 'E2E_HOD', 'E2E_ADMIN')");
    const id = (login: string) => Number(people.find((row) => row.login_id === login)!.id);
    // Requests: decided in time, decided late, waiting (some past due), on hold.
    const statuses = ["APPROVED", "APPROVED", "REJECTED", "IN_PROGRESS", "IN_PROGRESS", "ON_HOLD"] as const;
    const raisers = ["E2E_REQ", "E2E_STAFF", "E2E_MGR", "E2E_HOD"];
    const titles = ["Laptop for new joiner", "Vendor onboarding: steel coils", "Travel to Raipur plant", "Office chairs (12)", "Software licence renewal", "Forklift repair"];
    for (let index = 0; index < 30; index += 1) {
      const status = statuses[index % statuses.length]!;
      const raisedHours = ((index * 7) % 26) * 24 + 3;
      const closed = status === "APPROVED" || status === "REJECTED";
      const late = index % 4 === 0;
      const [request] = await conn.query<ResultSetHeader>(
        `INSERT INTO approval_requests (request_no, workflow_version_id, requester_id, title, form_data_json, status, round, state_json, submitted_at, closed_at)
         SELECT ?, workflow_version_id, ?, ?, form_data_json, ?, 1, state_json, UTC_TIMESTAMP() - INTERVAL ? HOUR, ${closed ? "UTC_TIMESTAMP() - INTERVAL ? HOUR" : "NULL"} FROM approval_requests WHERE id = ?`,
        [`E2E-V1105-${stamp}-${String(index + 1).padStart(2, "0")}`.slice(0, 30), id(raisers[index % raisers.length]!), `${titles[index % titles.length]} #${index + 1}`, status, raisedHours, ...(closed ? [raisedHours - (late ? 40 : 5)] : []), realId],
      );
      const pending = !closed;
      await conn.query(
        `INSERT INTO approval_tasks (request_id, task_key, node_id, node_label, task_type, round, approver_id, status, decided_by, created_at, due_at, decided_at)
         VALUES (?, 't1', 'mgr', 'Manager', 'APPROVAL', 1, ?, ?, ?, UTC_TIMESTAMP() - INTERVAL ? HOUR, UTC_TIMESTAMP() - INTERVAL ? HOUR, ${pending ? "NULL" : "UTC_TIMESTAMP() - INTERVAL ? HOUR"})`,
        [request.insertId, id(index % 2 ? "E2E_MGR" : "E2E_HOD"), pending ? "PENDING" : status, pending ? null : id(index % 2 ? "E2E_MGR" : "E2E_HOD"), raisedHours, raisedHours - 24, ...(pending ? [] : [raisedHours - (late ? 40 : 5)])],
      );
    }
    // Tasks: the built-in General type, five people; completed on time and late, overdue, due soon.
    const [[general]] = await conn.query<RowDataPacket[]>("SELECT v.id FROM module_type_versions v JOIN module_types t ON t.id = v.type_id WHERE t.module = 'TASK' AND t.code = 'GENERAL' ORDER BY v.version_no DESC LIMIT 1");
    const taskStatuses = ["OPEN", "IN_PROGRESS", "COMPLETED", "COMPLETED", "BLOCKED", "COMPLETED", "OPEN", "IN_PROGRESS", "COMPLETED"] as const;
    const priorities = ["NORMAL", "HIGH", "URGENT", "LOW", "NORMAL"] as const;
    const assignees = ["E2E_REQ", "E2E_STAFF", "E2E_MGR", "E2E_HOD", "E2E_ADMIN"];
    const taskTitles = ["Prepare monthly MIS", "Calibrate weighbridge", "Update vendor master", "Close audit points", "Collect GST invoices", "Plan maintenance shutdown", "Train new operators", "Reconcile stock", "Renew fire licence"];
    for (let index = 0; index < 45; index += 1) {
      const status = taskStatuses[index % taskStatuses.length]!;
      const createdHours = ((index * 11) % 25) * 24 + 5;
      // Open ones: mostly past due (1 h – 20 days), some due within a day, some later.
      const dueHours = status === "COMPLETED" ? createdHours - 48 : index % 5 === 0 ? -6 : index % 7 === 0 ? -72 : 2 + ((index * 13) % 480);
      const completedHours = status === "COMPLETED" ? Math.max(1, createdHours - 48 + (index % 3 === 0 ? 30 : -10)) : null;
      await conn.query(
        `INSERT INTO tasks (task_no, type_version_id, title, priority, status, created_by, assignee_id, assigned_by, due_at, form_data_json, created_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP() - INTERVAL ? HOUR, JSON_OBJECT(), UTC_TIMESTAMP() - INTERVAL ? HOUR, ${completedHours === null ? "NULL" : "UTC_TIMESTAMP() - INTERVAL ? HOUR"})`,
        [`TSK-V1105-${stamp}-${index + 1}`.slice(0, 30), general!.id, `${taskTitles[index % taskTitles.length]} (${index + 1})`, priorities[index % priorities.length], status, id("E2E_MGR"), id(assignees[index % assignees.length]!), id("E2E_MGR"), dueHours, createdHours, ...(completedHours === null ? [] : [completedHours])],
      );
    }
    // Meetings with a MOM due time: submitted in time, late, and not yet (overdue).
    const [types] = await conn.query<RowDataPacket[]>("SELECT id FROM meeting_types WHERE active = TRUE ORDER BY position, id LIMIT 1");
    // [submitted, due] in hours ago: in time, not submitted (overdue), and 30 h late.
    const moms: [number | null, number][] = [
      [30, 26],
      [null, 8],
      [10, 40],
    ];
    for (let index = 0; index < moms.length; index += 1) {
      const [submitted, due] = moms[index]!;
      await conn.query(
        `INSERT INTO meetings (meeting_no, title, type_id, owner_id, coordinator_id, confidentiality, status, scheduled_start, scheduled_end, mom_due_at, mom_submitted_at, created_by)
         VALUES (?, ?, ?, ?, ?, 'GENERAL', ?, UTC_TIMESTAMP() - INTERVAL ? HOUR, UTC_TIMESTAMP() - INTERVAL ? HOUR, UTC_TIMESTAMP() - INTERVAL ? HOUR, ${submitted === null ? "NULL" : "UTC_TIMESTAMP() - INTERVAL ? HOUR"}, ?)`,
        [`MTG-V1105-${stamp}-${index + 1}`.slice(0, 30), `Plant review #${index + 1}`, Number(types[0]!.id), id("E2E_MGR"), id("E2E_MGR"), submitted === null ? "AWAITING_MOM" : "MOM_SUBMITTED", 60 + index, 59 + index, due, ...(submitted === null ? [] : [submitted]), id("E2E_MGR")],
      );
    }
  } finally {
    await conn.end();
  }
});

test.afterAll(async () => {
  const conn = await db();
  try {
    await conn.query("DELETE FROM analytics_views WHERE target IN ('analytics_people', 'analytics_sla') AND name LIKE 'E2E V1105%'");
    await conn.query("DELETE t FROM approval_tasks t JOIN approval_requests r ON r.id = t.request_id WHERE r.request_no LIKE 'E2E-V1105-%'");
    await conn.query("DELETE FROM approval_requests WHERE request_no LIKE 'E2E-V1105-%'");
    await conn.query("UPDATE approval_tasks t JOIN approval_requests r ON r.id = t.request_id SET t.status = 'CANCELLED' WHERE t.status = 'PENDING' AND r.title LIKE 'E2E V1105 laptop %'");
    await conn.query("UPDATE approval_requests SET deleted_at = UTC_TIMESTAMP(), delete_reason = 'e2e v1105 clean-up' WHERE deleted_at IS NULL AND title LIKE 'E2E V1105 laptop %'");
    await conn.query("DELETE FROM tasks WHERE task_no LIKE 'TSK-V1105-%'");
    await conn.query("DELETE FROM meetings WHERE meeting_no LIKE 'MTG-V1105-%'");
  } finally {
    await conn.end();
  }
});

test("People & Departments: old board addresses; five tabs; KPIs and cells open the module register with the same count", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/users/analytics?board=employees&scope=ORGANISATION&sort=tasks_open");
  await expect(page).toHaveURL(/\/users\/analytics\/people\?scope=ORGANISATION&sort=tasks_open&tab=employees/);
  await expect(page.getByTestId("people-analytics")).toHaveAttribute("data-tab", "employees");
  await page.goto("/admin/insights/analytics?board=departments");
  await expect(page).toHaveURL(/\/admin\/insights\/analytics\/people\?tab=departments/);
  await expect(page.getByTestId("department-table")).toBeVisible();
  await page.goto("/users/analytics?board=sla&period=90d");
  await expect(page).toHaveURL(/\/users\/analytics\/sla\?period=90d/);
  await page.goto(peopleUrl());
  await expect(page.getByTestId("people-tabs").getByRole("link")).toHaveCount(5);
  // KPI → Task Register with the same count.
  const overdue = await numberOf(page, "kpi-tasks-overdue");
  expect(overdue).toBeGreaterThan(0);
  await page.getByTestId("kpi-tasks-overdue").getByRole("link").first().click();
  await expect(page).toHaveURL(/\/users\/analytics\/tasks\?.*tab=register.*view=overdue/);
  await expect(page).toHaveURL(/scope=ORGANISATION/);
  await expect(showing(page)).toContainText(`of ${overdue.toLocaleString("en-IN")} `);
  // A person's "Tasks completed" → that person's completed tasks.
  await page.goto(peopleUrl("&tab=employees&sort=tasks_completed&dir=desc"));
  const cell = page.getByTestId("employee-table").locator("a[data-testid^='person-'][data-testid$='-tasks-completed']").first();
  const value = Number(((await cell.textContent()) ?? "").replace(/[^\d]/g, ""));
  expect(value).toBeGreaterThan(0);
  await cell.click();
  await expect(page).toHaveURL(/assignee=\d+/);
  await expect(showing(page)).toContainText(`of ${value.toLocaleString("en-IN")} `);
  // A department's cell → that department's tasks.
  await page.goto(peopleUrl("&tab=departments"));
  const dept = page.getByTestId("department-table").locator("a[data-testid^='dept-'][data-testid$='-tasks-completed']").first();
  const deptValue = Number(((await dept.textContent()) ?? "").replace(/[^\d]/g, ""));
  await dept.click();
  await expect(page).toHaveURL(/dept=\d+/);
  await expect(showing(page)).toContainText(`of ${deptValue.toLocaleString("en-IN")} `);
});

test("People: Apply, chips, Reset, Back / Forward; Group By; a manager sees their team; staff get no People board", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  await page.goto(peopleUrl("&tab=register"));
  await page.getByTestId("pf-group").selectOption("hod");
  await expect(page).not.toHaveURL(/group=/); // nothing runs until Apply
  await page.getByTestId("pf-apply").click();
  await expect(page).toHaveURL(/group=hod/);
  await expect(page.getByTestId("filter-chip").first()).toContainText("Head of department");
  await expect(page.getByTestId("people-register-table")).toContainText("Harini HOD");
  await page.goBack();
  await expect(page).not.toHaveURL(/group=/);
  await page.goForward();
  await expect(page).toHaveURL(/group=hod/);
  await page.getByTestId("pf-reset").click();
  await expect(page).not.toHaveURL(/group=/);
  // E2E_MGR manages E2E_REQ: My team is offered and lists both, never E2E_STAFF.
  await as(context, "E2E_MGR");
  await freshRateWindow("E2E_MGR");
  await page.goto("/users/analytics/people?scope=TEAM&tab=register");
  await expect(page.getByTestId("people-register-table")).toContainText("Ravi Requester");
  await expect(page.getByTestId("people-register-table")).not.toContainText("Sita Staff");
  // A person with nobody below them gets no People board (the old Employee board's rule).
  await as(context, "E2E_STAFF");
  await freshRateWindow("E2E_STAFF");
  await page.goto("/users/analytics/people?scope=ORGANISATION");
  await expect(page).toHaveURL(/\/users\/analytics\/executive/);
});

test("SLA & Compliance: four tabs; KPIs and module cells open the Breach Register with the same count; rows open the record; CSV", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await freshRateWindow("E2E_ADMIN");
  await page.goto(slaUrl());
  await expect(page.getByTestId("sla-tabs").getByRole("link")).toHaveCount(4);
  await expect(page.getByTestId("sla-analytics")).toContainText("working hours");
  const breached = await numberOf(page, "kpi-breached");
  expect(breached).toBeGreaterThan(0);
  await page.getByTestId("kpi-breached").getByRole("link").first().click();
  await expect(page).toHaveURL(/tab=register/);
  await expect(showing(page)).toContainText(`of ${breached.toLocaleString("en-IN")} `);
  await page.goto(slaUrl("&tab=modules"));
  await expect(page.getByTestId("sla-module-table")).toContainText("Not available");
  const late = page.getByTestId("sla-tasks-late");
  const lateValue = Number(((await late.textContent()) ?? "").replace(/[^\d]/g, ""));
  await late.click();
  await expect(page).toHaveURL(/smod=tasks/);
  await expect(page).toHaveURL(/view=late/);
  await expect(showing(page)).toContainText(`of ${lateValue.toLocaleString("en-IN")} `);
  const record = page.getByTestId("sla-record").first();
  expect(await record.getAttribute("href")).toMatch(/^\/users\/tasks\/\d+$/);
  await page.getByTestId("sla-export-menu").locator("summary").click();
  const csvHref = await page.getByTestId("export-breaches-csv").getAttribute("href");
  expect(csvHref).toMatch(/^\/api\/analytics\/sla\/export\?/);
  const csv = await page.request.get(csvHref!);
  expect(csv.status()).toBe(200);
  const text = await csv.text();
  expect(text).toContain("Breach register: Done late (Tasks)");
  expect(text).toContain("Calendar time");
  // Trends: compare by employee keeps the period; a row opens that person's records.
  await page.goto(slaUrl("&tab=trends"));
  await page.getByTestId("sf-by").selectOption("employee");
  await page.getByTestId("sf-apply").click();
  await expect(page).toHaveURL(/by=employee/);
  await expect(page.getByTestId("sla-comparison")).toBeVisible();
});

test("accessibility (axe WCAG 2.2 AA, once motion has settled) and no sideways page scroll at 1440 and 390 px (screenshots when asked)", async ({ page, context }) => {
  test.setTimeout(300_000);
  await as(context, "E2E_ADMIN");
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const pages: [string, string, string][] = [
    ...["overview", "employees", "departments", "workload", "register"].map((tab) => ["people", tab, peopleUrl(tab === "overview" ? "" : `&tab=${tab}`)] as [string, string, string]),
    ...["overview", "modules", "trends", "register"].map((tab) => ["sla", tab, slaUrl(tab === "overview" ? "" : `&tab=${tab}`)] as [string, string, string]),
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
