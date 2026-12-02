import fs from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { db, motionSettled, raisePurchase, sessionCookie } from "./db";

// v1.107.0 (D-610..D-619; owner's Analytics brief §8, Stage 6): Admin
// Intelligence & AI Analytics through the real screens: the nine pages in one
// tab strip, each at its old address on the shared shell; KPI → register with
// the same count; the overdue register (search, row → request); old dashboard
// links (redirect, from / to); Apply / chips / Reset; Group by; a saved view;
// the export; Workload's Move pending tasks; AI department adoption, cost trend
// and thresholds; a plain user gets 404 everywhere; axe (WCAG 2.2 AA incl.
// target size, once motion has settled) and no sideways page scroll at 1440 and
// 390 px. Data: ~24 requests and their steps, AI chats for four people, seeded
// by SQL and removed in afterAll (later files share this database).
const stamp = Date.now().toString(36).toUpperCase();
const SHOTS = process.env.V1107_SHOTS;
const TABS = [
  ["summary", "/admin/insights"],
  ["utilisation", "/admin/insights/dashboards/utilisation"],
  ["departments", "/admin/insights/dashboards/departments"],
  ["approvers", "/admin/insights/dashboards/approvers"],
  ["raisers", "/admin/insights/dashboards/raisers"],
  ["workload", "/admin/insights/workload"],
  ["ai", "/admin/insights/ai"],
] as const;

async function as(context: BrowserContext, loginId: string) {
  await context.clearCookies();
  await context.addCookies([await sessionCookie(loginId)]);
}
async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}
const kpiNumber = async (page: Page, testid: string) => Number(((await page.getByTestId(testid).locator("a, p.text-stat").first().textContent()) ?? "").replace(/[^\d]/g, ""));
// The total of a register's pager (scope: the register's own test id when the page has other paged tables).
const registerTotal = async (page: Page, scope?: string) => Number(/of ([\d,]+)/.exec((await (scope ? page.getByTestId(scope) : page).getByTestId("pager-showing").first().textContent()) ?? "")?.[1]?.replace(/,/g, "") ?? "0");

// Users given the AI module for this file only (afterAll removes it again).
let grantedAi: number[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext();
  await context.addCookies([await sessionCookie("E2E_REQ")]);
  const page = await context.newPage();
  const address = await raisePurchase(page, `E2E V1107 laptop ${stamp}`);
  await context.close();
  const realId = Number(address.split("/").pop());
  const conn = await db();
  try {
    const [people] = await conn.query<RowDataPacket[]>("SELECT id, login_id FROM users WHERE login_id IN ('E2E_REQ', 'E2E_STAFF', 'E2E_MGR', 'E2E_HOD', 'E2E_ADMIN')");
    const id = (login: string) => Number(people.find((row) => row.login_id === login)!.id);
    const statuses = ["APPROVED", "APPROVED", "REJECTED", "IN_PROGRESS", "IN_PROGRESS", "CANCELLED", "ON_HOLD", "APPROVED"] as const;
    const raisers = ["E2E_REQ", "E2E_STAFF", "E2E_MGR", "E2E_HOD"];
    const titles = ["Laptop for new joiner", "Vendor onboarding: steel coils", "Travel to Raipur plant", "Office chairs (12)", "Software licence renewal", "Forklift repair", "Safety shoes (40 pairs)", "Annual maintenance contract"];
    for (let index = 0; index < 24; index += 1) {
      const status = statuses[index % statuses.length]!;
      const raisedHours = ((index * 5) % 25) * 24 + 4;
      const closed = status !== "IN_PROGRESS" && status !== "ON_HOLD";
      const [request] = await conn.query<ResultSetHeader>(
        `INSERT INTO approval_requests (request_no, workflow_version_id, requester_id, title, form_data_json, status, round, state_json, submitted_at, closed_at)
         SELECT ?, workflow_version_id, ?, ?, form_data_json, ?, 1, state_json, UTC_TIMESTAMP() - INTERVAL ? HOUR, ${closed ? "UTC_TIMESTAMP() - INTERVAL ? HOUR" : "NULL"} FROM approval_requests WHERE id = ?`,
        [`E2E-V1107-${stamp}-${String(index + 1).padStart(2, "0")}`.slice(0, 30), id(raisers[index % raisers.length]!), `${titles[index % titles.length]} #${index + 1}`, status, raisedHours, ...(closed ? [raisedHours - 20] : []), realId],
      );
      const pending = !closed;
      const decided = status === "APPROVED" || status === "REJECTED";
      await conn.query(
        `INSERT INTO approval_tasks (request_id, task_key, node_id, node_label, task_type, round, approver_id, status, decided_by, created_at, due_at, decided_at)
         VALUES (?, 't1', 'mgr', 'Manager', 'APPROVAL', 1, ?, ?, ?, UTC_TIMESTAMP() - INTERVAL ? HOUR, UTC_TIMESTAMP() - INTERVAL ? HOUR, ${decided ? "UTC_TIMESTAMP() - INTERVAL ? HOUR" : "NULL"})`,
        [request.insertId, id(index % 2 ? "E2E_MGR" : "E2E_HOD"), pending ? "PENDING" : decided ? status : "CANCELLED", decided ? id(index % 2 ? "E2E_MGR" : "E2E_HOD") : null, raisedHours, index % 3 === 0 ? raisedHours - 24 : raisedHours - 24 * 30, ...(decided ? [raisedHours - 20] : [])],
      );
    }
    // AI: four people asked Pico Bot today and in the last weeks (answers with tokens, a few failures).
    // v1.107.1: remember who had no AI module, so afterAll takes it away again (later files expect the default modules: v1140 tour, v1503 no-access, v190 sidebar).
    const [missing] = await conn.query<RowDataPacket[]>("SELECT id FROM users WHERE login_id IN ('E2E_REQ', 'E2E_STAFF', 'E2E_MGR', 'E2E_HOD') AND NOT FIND_IN_SET('AI', COALESCE(module_access, ''))");
    grantedAi = missing.map((row) => Number(row.id));
    if (grantedAi.length) await conn.query("UPDATE users SET module_access = CONCAT_WS(',', NULLIF(module_access, ''), 'AI') WHERE id IN (?)", [grantedAi]);
    const errors = [null, null, null, "Claude didn't answer in time", null, "Groq: The provider's rate limit or quota was reached"];
    for (const [index, login] of ["E2E_REQ", "E2E_STAFF", "E2E_MGR", "E2E_HOD"].entries()) {
      const [conversation] = await conn.query<ResultSetHeader>("INSERT INTO ai_conversations (owner_user_id, title, mode, created_at) VALUES (?, ?, 'APPROVAL', UTC_TIMESTAMP() - INTERVAL ? DAY)", [id(login), `E2E V1107 chat ${stamp}`, index * 3]);
      for (let question = 0; question < 3 + index * 2; question += 1) {
        const hoursAgo = (index * 3 + question) * 20 + 2;
        const error = errors[(index + question) % errors.length];
        await conn.query("INSERT INTO ai_messages (conversation_id, role, content, created_at) VALUES (?, 'user', 'How many approvals are waiting?', UTC_TIMESTAMP() - INTERVAL ? HOUR)", [conversation.insertId, hoursAgo]);
        await conn.query(
          "INSERT INTO ai_messages (conversation_id, role, content, provider, model, input_tokens, output_tokens, latency_ms, error, created_at) VALUES (?, 'assistant', 'Seven.', ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP() - INTERVAL ? HOUR)",
          [conversation.insertId, error?.startsWith("Groq") ? "GROQ" : "CLAUDE", error?.startsWith("Groq") ? "llama-3.3" : "claude-sonnet", error ? null : 1200 + question * 150, error ? null : 180 + question * 20, error ? null : 1800 + question * 300, error, hoursAgo],
        );
      }
    }
  } finally {
    await conn.end();
  }
});

test.afterAll(async () => {
  const conn = await db();
  try {
    await conn.query("DELETE FROM analytics_views WHERE target LIKE 'list_admin_%' AND name LIKE 'E2E V1107%'");
    // Opening a request records a recent view (and the app may log events): remove them first.
    for (const table of ["recent_views", "approval_events", "approval_tasks"]) await conn.query(`DELETE x FROM ${table} x JOIN approval_requests r ON r.id = x.request_id WHERE r.request_no LIKE 'E2E-V1107-%'`);
    await conn.query("DELETE FROM approval_requests WHERE request_no LIKE 'E2E-V1107-%'");
    await conn.query("UPDATE approval_tasks t JOIN approval_requests r ON r.id = t.request_id SET t.status = 'CANCELLED' WHERE t.status = 'PENDING' AND r.title LIKE 'E2E V1107 laptop %'");
    await conn.query("UPDATE approval_requests SET deleted_at = UTC_TIMESTAMP(), delete_reason = 'e2e v1107 clean-up' WHERE deleted_at IS NULL AND title LIKE 'E2E V1107 laptop %'");
    await conn.query("DELETE m FROM ai_messages m JOIN ai_conversations c ON c.id = m.conversation_id WHERE c.title LIKE 'E2E V1107 chat %'");
    await conn.query("DELETE FROM ai_conversations WHERE title LIKE 'E2E V1107 chat %'");
    if (grantedAi.length) await conn.query("UPDATE users SET module_access = TRIM(BOTH ',' FROM REPLACE(CONCAT(',', module_access, ','), ',AI,', ',')) WHERE id IN (?)", [grantedAi]);
  } finally {
    await conn.end();
  }
});

test("the nine Insights pages in one tab strip; each tab keeps its address on the shared shell", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.goto("/admin/insights");
  const tabs = page.getByTestId("hub-tabs");
  for (const name of ["Summary", "Utilisation", "Department-wise", "Approver-wise", "Raiser-wise", "Analytics", "Workload", "Reports & Alerts", "AI Analytics"]) await expect(tabs.getByRole("link", { name, exact: true })).toBeVisible();
  for (const [tab, path] of TABS) {
    await page.goto(path);
    await expect(page.getByTestId("admin-intelligence")).toHaveAttribute("data-tab", tab);
    await expect(page.getByTestId("analytics-shell")).toBeVisible();
  }
  // The old Dashboards address still opens Utilisation.
  await page.goto("/admin/insights/dashboards");
  await expect(page).toHaveURL(/\/admin\/insights\/dashboards\/utilisation$/);
});

test("Summary: KPI → the Request Register with the same count; the overdue register searches and opens the request", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.goto("/admin/insights?period=30d");
  const open = await kpiNumber(page, "kpi-open");
  expect(open).toBeGreaterThan(0);
  const overdue = await kpiNumber(page, "kpi-overdue");
  expect(await registerTotal(page, "overdue-register")).toBe(overdue);
  await page.getByTestId("admin-search").fill(`E2E-V1107-${stamp}`);
  await page.getByTestId("admin-search").press("Enter");
  await expect(page).toHaveURL(/q=E2E-V1107/);
  const link = page.getByTestId("overdue-request").first();
  await expect(link).toContainText(`E2E-V1107-${stamp}`);
  await link.click();
  await expect(page).toHaveURL(/\/users\/requests\/\d+/);
  await page.goto("/admin/insights?period=30d");
  await page.getByTestId("kpi-open").locator("a").click();
  await expect(page).toHaveURL(/\/admin\/insights\/analytics\/approvals\?.*view=open/);
  expect(await registerTotal(page, "approval-register")).toBe(open);
});

test("Utilisation: raised → the register's exact records; Apply, chips, Reset; old from / to links; Group by Status", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.goto("/admin/insights/dashboards/utilisation");
  const raised = await kpiNumber(page, "kpi-raised");
  expect(raised).toBeGreaterThan(0);
  await page.getByTestId("kpi-raised").locator("a").click();
  await expect(page).toHaveURL(/\/admin\/insights\/analytics\/approvals\?.*period=this_fy.*view=raised/);
  expect(await registerTotal(page, "approval-register")).toBe(raised);
  await page.goto("/admin/insights/dashboards/utilisation");
  await page.getByTestId("adf-period").selectOption("90d");
  await page.getByTestId("ai-group").selectOption("status");
  await page.getByTestId("adf-apply").click();
  await expect(page).toHaveURL(/period=90d/);
  await expect(page).toHaveURL(/group=status/);
  await expect(page.getByTestId("filter-chip").filter({ hasText: "Grouped by: Status" })).toBeVisible();
  await expect(page.getByTestId("admin-register").locator("thead")).toContainText("Status");
  await page.getByTestId("filter-chip").filter({ hasText: "Grouped by" }).click();
  await expect(page).not.toHaveURL(/group=/);
  await page.getByTestId("adf-reset").click();
  await expect(page).toHaveURL(/\/admin\/insights\/dashboards\/utilisation$/);
  // An old link (v1.58 dashboards): from / to and an old column sort.
  await page.goto("/admin/insights/dashboards/approvers?from=2026-04-01&to=2026-12-01&sortBy=c1&dir=desc");
  await expect(page.getByTestId("adf-period")).toHaveValue("custom");
  await expect(page.getByTestId("admin-register").locator("th[aria-sort='descending']")).toContainText("Given");
});

test("Raiser-wise: a person's count opens their requests; Approver-wise groups by department; a saved view opens again", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.goto("/admin/insights/dashboards/raisers?period=30d");
  const cell = page.locator("[data-testid^='raiser-raised-']").first();
  const count = Number((await cell.textContent())!.replace(/[^\d]/g, ""));
  await cell.click();
  await expect(page).toHaveURL(/view=raised.*raiser=\d+|raiser=\d+.*view=raised/);
  expect(await registerTotal(page, "approval-register")).toBe(count);
  await page.goto("/admin/insights/dashboards/approvers?period=30d&group=department");
  await expect(page.getByTestId("admin-register").locator("thead")).toContainText("Department");
  const views = page.getByTestId("saved-view-menu").filter({ visible: true });
  await views.locator(":scope > summary").click();
  await views.getByTestId("save-view").click();
  await views.getByPlaceholder("e.g. Purchase, this quarter").fill(`E2E V1107 approvers ${stamp}`);
  await views.getByRole("button", { name: "Save view" }).click();
  await expect(page.getByText(`Saved "E2E V1107 approvers ${stamp}".`)).toBeVisible();
  await page.goto("/admin/insights/dashboards/approvers?view=none");
  await page.getByTestId("saved-view-menu").filter({ visible: true }).locator(":scope > summary").click();
  await page.getByTestId("saved-view-menu").filter({ visible: true }).getByRole("link", { name: `E2E V1107 approvers ${stamp}` }).click();
  await expect(page).toHaveURL(/group=department/);
});

test("Workload: Move pending tasks and a person's waiting count open the reassignment page; export CSV", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.goto("/admin/insights/workload");
  await expect(page.getByRole("heading", { level: 1, name: "Workload" })).toBeVisible();
  const waiting = page.locator("[data-testid^='workload-waiting-']").first();
  await waiting.click();
  await expect(page).toHaveURL(/\/admin\/insights\/workload\/reassign\?from=\d+/);
  await expect(page.getByRole("heading", { name: "Move pending tasks" })).toBeVisible();
  await page.goto("/admin/insights/workload");
  await page.getByTestId("move-pending").click();
  await expect(page.getByLabel("Move them to")).toBeVisible();
  await page.goto("/admin/insights/workload");
  await page.getByTestId("admin-export-menu").locator("summary").click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("export-people-csv").click()]);
  expect(download.suggestedFilename()).toMatch(/admin-workload-people/);
});

test("AI Analytics: the old figures plus department adoption, cost trend, failure categories and thresholds; the period applies", async ({ page, context }) => {
  await as(context, "E2E_ADMIN");
  await page.goto("/admin/insights/ai");
  await expect(page.getByRole("heading", { level: 1, name: "AI analytics" })).toBeVisible();
  for (const tile of ["Questions asked", "Active users", "Answered", "Average answer time", "Conversations", "Tokens used", "Estimated cost", "Answers using company data"]) await expect(page.getByTestId("ai-kpis")).toContainText(tile);
  for (const part of ["ai-department-adoption", "ai-cost-trend", "ai-providers", "ai-failure-categories", "ai-thresholds", "ai-analytics-people"]) await expect(page.getByTestId(part)).toBeVisible();
  await expect(page.getByTestId("ai-threshold-state")).toHaveAttribute("data-state", /within|near|reached/);
  expect(await registerTotal(page, "ai-analytics-people")).toBe(await kpiNumber(page, "kpi-ai-users"));
  await page.getByTestId("adf-period").selectOption("7d");
  await page.getByTestId("adf-apply").click();
  await expect(page).toHaveURL(/period=7d/);
  await expect(page.getByText(/^Whole organisation · Last 7 days:/)).toBeVisible();
});

test("a plain user gets 404 for every Admin Intelligence page and export", async ({ page, context }) => {
  await as(context, "E2E_REQ");
  for (const [, path] of TABS) expect((await page.goto(path))?.status(), path).toBe(404);
  for (const [tab] of TABS) expect((await page.request.get(`/api/admin/insights/${tab}/export?kind=table`)).status(), tab).toBe(404);
});

test("accessibility (axe WCAG 2.2 AA incl. target size, once motion has settled) and no sideways page scroll at 1440 and 390 px (screenshots when asked)", async ({ page, context }) => {
  test.setTimeout(300_000);
  await as(context, "E2E_ADMIN");
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    for (const [tab, path] of TABS) {
      await page.goto(tab === "summary" || tab === "ai" ? `${path}?period=30d` : path);
      await expect(page.getByTestId("admin-intelligence")).toHaveAttribute("data-tab", tab);
      await noSidewaysScroll(page);
      await motionSettled(page);
      if (width === 1440) {
        const result = await new AxeBuilder({ page }).include("[data-testid='analytics-shell']").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
        expect(result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`), tab).toEqual([]);
      }
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${tab}-${width === 390 ? "phone-390" : "desktop-1440"}.png`, fullPage: true });
    }
  }
});
